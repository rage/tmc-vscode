import type { Result } from "ts-results"
import * as vscode from "vscode"
import { z } from "zod"

import type { LocalExercise } from "../../shared/langsSchema"
import type { ExerciseIdentifier } from "../../shared/lib"
import {
  LocalCourseData,
  LocalCourseExercise,
  makeMoocKind,
  makeTmcKind,
  match,
} from "../../shared/lib"
import type Langs from "../api/langs"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { ExerciseStatus } from "../api/workspaceManager"
import { closedExercisesSettingKey } from "../config/constants"
import { Logger } from "../utilities"
import type { ReadyActionContext } from "./types"

const closedExercisesSettingSchema = z.array(z.string()).nullable()

function readClosedExercises(settings: Record<string, unknown>, key: string): string[] {
  const parsed = closedExercisesSettingSchema.safeParse(settings[key] ?? null)
  if (!parsed.success) {
    Logger.warn(`Ignoring a malformed ${key} setting; its exercises default to open.`)
    return []
  }
  return parsed.data ?? []
}

/** What {@link refreshLocalExercises} reads from the CLI: the exercises on disk and the settings. */
export interface LocalExerciseScan {
  localExercises: Result<LocalExercise[], Error>
  settings: Awaited<ReturnType<Langs["listSettings"]>>
}

/** Reads a {@link LocalExerciseScan}; both reads run, and fail, independently. */
export async function scanLocalExercises(langs: Langs): Promise<LocalExerciseScan> {
  const [localExercises, settings] = await Promise.all([
    langs.listLocalExercises(),
    langs.listSettings(),
  ])
  return { localExercises, settings }
}

/** What a mooc course's stored data says about an exercise's name and place in Explorer. */
export interface ExerciseLayout {
  displayName: string
  order: number
}

/**
 * The Explorer name and order of each of a mooc course's exercises, by exercise id: the open
 * chapters' exercises in material order, then those of chapters not open yet by chapter and
 * number. Exercises the course no longer lists are absent.
 */
export function moocExerciseLayouts(course: LocalCourseData): Map<string, ExerciseLayout> {
  const layouts = new Map<string, ExerciseLayout>()
  if (course.kind !== "mooc") {
    return layouts
  }
  const { exercises, closedChapters = [] } = course.data
  exercises.forEach((exercise, order) => {
    layouts.set(exercise.id, {
      displayName: LocalCourseExercise.getDisplayName(course, makeMoocKind(exercise)),
      order,
    })
  })
  const closed = closedChapters
    .toSorted((a, b) => a.number - b.number)
    .flatMap((chapter) =>
      chapter.exercises
        .filter((exercise) => exercise.name !== "")
        .toSorted((a, b) => (a.exerciseNumber ?? Infinity) - (b.exerciseNumber ?? Infinity)),
    )
  closed.forEach((exercise, rank) => {
    layouts.set(exercise.id, {
      displayName: LocalCourseExercise.getDisplayName(course, makeMoocKind(exercise)),
      order: exercises.length + rank,
    })
  })
  return layouts
}

/**
 * Passes the local exercises of every stored course to WorkspaceManager.
 *
 * @param scan A scan read since the last change on disk or to the settings; read afresh
 * when omitted.
 * @param isExplorerRefresh Whether Explorer takes the stored names and order now; see
 * `WorkspaceManager.setExercises`.
 */
export async function refreshLocalExercises(
  actionContext: ReadyActionContext,
  scan?: LocalExerciseScan,
  isExplorerRefresh = false,
): Promise<Result<void, Error>> {
  const { langs, userData, workspaceManager } = actionContext.startup
  Logger.info("Refreshing local exercises")

  const { localExercises: localExercisesResult, settings: settingsResult } =
    scan ?? (await scanLocalExercises(langs))
  if (localExercisesResult.err) {
    return localExercisesResult
  }
  if (settingsResult.err) {
    Logger.warn(
      "Failed to determine closed status for exercises, keeping the statuses already shown.",
      settingsResult.val,
    )
  }
  const settings = settingsResult.ok ? settingsResult.val : {}

  // TMC by slug, as its projects config records no course id; mooc by id, since a mooc
  // course's on-disk slug is derived locally and need not match its name.
  const localExercisesByCourse = new Map<string, LocalExercise[]>()
  for (const exercise of localExercisesResult.val) {
    const key =
      exercise.backend === "tmc"
        ? `tmc:${exercise["course-slug"]}`
        : `mooc:${exercise["course-id"]}`
    const exercises = localExercisesByCourse.get(key)
    if (exercises) {
      exercises.push(exercise)
    } else {
      localExercisesByCourse.set(key, [exercise])
    }
  }

  const workspaceExercises: WorkspaceExercise[] = []
  for (const course of userData.getCourses()) {
    const courseSlug = LocalCourseData.getCourseName(course)
    const localExercises = localExercisesByCourse.get(
      match(
        course,
        () => `tmc:${courseSlug}`,
        (mooc) => `mooc:${mooc.id}`,
      ),
    )
    if (!localExercises) {
      continue
    }

    const closedExercises = new Set(
      readClosedExercises(settings, closedExercisesSettingKey(course.kind, courseSlug)),
    )

    const courseId = LocalCourseData.getCourseId(course)
    const layouts = moocExerciseLayouts(course)
    workspaceExercises.push(
      ...localExercises.map<WorkspaceExercise>((x) => {
        const id: ExerciseIdentifier =
          x.backend === "tmc"
            ? makeTmcKind({ tmcExerciseId: x["exercise-id"] })
            : makeMoocKind({ moocExerciseId: x["exercise-id"] })
        const isClosed = settingsResult.ok
          ? closedExercises.has(x["exercise-slug"])
          : workspaceManager.getExercise(id)?.status === ExerciseStatus.Closed
        const layout = layouts.get(String(x["exercise-id"]))
        return {
          id,
          courseId,
          backend: x.backend,
          courseSlug,
          exerciseSlug: x["exercise-slug"],
          ...(layout ? layout : {}),
          status: isClosed ? ExerciseStatus.Closed : ExerciseStatus.Open,
          uri: vscode.Uri.file(x["exercise-path"]),
        }
      }),
    )
  }

  return workspaceManager.setExercises(workspaceExercises, settingsResult.ok, isExplorerRefresh)
}
