import * as _ from "lodash"
import type { Result } from "ts-results"
import { Ok } from "ts-results"
import * as vscode from "vscode"

import type { Kind, MoocDownloadFailure, TmcDownloadFailure } from "../../shared/langsSchema"
import type { BackendKind, BaseError } from "../../shared/lib"
import {
  ActionKeys,
  backendName,
  CourseIdentifier,
  ExerciseIdentifier,
  isExerciseAwaitingUnlock,
  LocalCourseData,
  makeMoocKind,
  makeTmcKind,
  match,
  partition,
} from "../../shared/lib"
import type Langs from "../api/langs"
import type {
  ClosedChapterOfExercise,
  ExerciseDownload,
  ExerciseDownloadProgress,
  ExerciseDownloads,
} from "../api/langs"
import { langsError } from "../api/langsErrors"
import type { OperationWarning, Warned } from "../api/withOperation"
import {
  ChapterLockedError,
  ChapterNotOpenError,
  CourseAccessLostError,
  ExerciseUpdateError,
  UnsupportedExerciseError,
  isSessionLost,
  presentationFor,
} from "../errors"
import type { ActionFeedback, ActionRun, ActionScreen, ActionSpec } from "../ui/actionRegistry"
import { actionRegistry } from "../ui/actionRegistry"
import { downloadFailures } from "../ui/downloadFailures"
import { countOf, Logger, mapConcurrently, proseDateTime } from "../utilities"
import { describeExercises, exerciseName } from "./exerciseNames"
import { forgetExerciseSourceFiles } from "./findExerciseSourceFile"
import { recordKeptCopy } from "./keptCopies"
import type { ReadyActionContext } from "./types"

/** What one backend's download came back with. */
interface DownloadLeg {
  backend: BackendKind
  result: Result<ExerciseDownloads, Error>
}

/**
 * Where a requested download shows its progress: in a cancellable notification, only on the
 * sidebar's progress bar, for one started from a screen that shows each exercise's
 * progress itself, or only in the status bar, for one a setting started.
 */
export type DownloadProgressPlace = "notification" | "coursesView" | "statusBar"

interface DownloadOptions {
  isUpdate?: boolean
  isUnrequested?: boolean
  progressPlace?: DownloadProgressPlace | undefined
}

interface DownloadResults {
  successful: ExerciseIdentifier[]
  failed: ExerciseIdentifier[]
  /** Why the `failed` exercises failed; `undefined` when none did or the user cancelled. */
  failureCause?: Error | undefined
}

/**
 * Downloads given exercises and opens them in the course workspace.
 *
 * Fails as a whole only with a `BottleneckError`, downloading nothing, while any of the
 * exercises is busy with another operation. Every other failure lands in `failed`, with one
 * warning naming the exercises; a cancelled download returns what had completed. Exercises of a
 * course its backend last refused are not asked for: they fail with a `CourseAccessLostError`.
 *
 * @param exerciseIds Exercises to download.
 * @param courseId Course all the exercises belong to, if they share one; lets the mooc bulk
 *   download fetch just that course's slides instead of scanning every enrolled course.
 * @param options `isUpdate` for exercises already on disk, which the warning then says were
 *   not updated; `isUnrequested` for a download the user did not ask for (an automatic
 *   update): progress shows in the status bar and failures get no warning, the caller reports
 *   `failureCause` where it can be withdrawn once the cause is gone; `progressPlace` for a
 *   requested one.

 */
export async function downloadOrUpdateExercises(
  actionContext: ReadyActionContext,
  exerciseIds: ExerciseIdentifier[],
  courseId?: CourseIdentifier,
  options: DownloadOptions = {},
): Promise<Result<DownloadResults & Warned, Error>> {
  Logger.info("Downloading exercises", exerciseIds)
  const accessRefusal = courseAccessRefusal(actionContext, exerciseIds)
  const accessRefused = new Set(accessRefusal?.exerciseIds.map((id) => ExerciseIdentifier.key(id)))
  const lockRefusal = lockedChapterRefusal(
    actionContext,
    exerciseIds.filter((id) => !accessRefused.has(ExerciseIdentifier.key(id))),
  )
  const refusals = [accessRefusal, lockRefusal].filter((refusal) => refusal !== undefined)
  const refused = new Set(
    refusals.flatMap((refusal) => refusal.exerciseIds.map((id) => ExerciseIdentifier.key(id))),
  )
  const requested = exerciseIds.filter((id) => !refused.has(ExerciseIdentifier.key(id)))
  if (requested.length === 0) {
    return Ok(withRefusals({ successful: [], failed: [], warnings: [] }, refusals, options))
  }
  const downloaded = await actionRegistry.start(
    downloadSpec(actionContext, requested, courseId, options),
    async (run) => {
      try {
        return Ok(await download(actionContext, requested, courseId, run, options))
      } catch (error) {
        forgetExerciseSourceFiles()
        throw error
      }
    },
  )
  return downloaded.map((results) => withRefusals(results, refusals, options))
}

/** Whether `key` is a download's or an update's, which holds until its copies are recorded. */
export function isDownloadKey(key: string): boolean {
  return key.startsWith(DOWNLOAD_KEY_PREFIX)
}

const DOWNLOAD_KEY_PREFIX = "download/"

/** Exercises that are not downloaded, and why, in a sentence. */
interface DownloadRefusal {
  exerciseIds: ExerciseIdentifier[]
  error: BaseError
}

/**
 * Exercises of chapters the student has not unlocked yet, which stay off the computer until the
 * chapter opens; see `isChapterAwaitingUnlock`.
 */
function lockedChapterRefusal(
  { startup }: ReadyActionContext,
  exerciseIds: ExerciseIdentifier[],
): DownloadRefusal | undefined {
  const locked = exerciseIds.flatMap((id) => {
    const stored = startup.userData.getExercise(id)
    return stored.ok && isExerciseAwaitingUnlock(stored.val.exercise)
      ? [{ id, exercise: stored.val.exercise }]
      : []
  })
  const [first] = locked
  if (first === undefined) {
    return undefined
  }
  const chapter = first.exercise.kind === "mooc" ? first.exercise.data.chapter : undefined
  const sentence = chapter
    ? `The chapter "${chapter.name}" has not unlocked yet, so its exercises cannot be downloaded.`
    : "Their chapter has not unlocked yet, so these exercises cannot be downloaded."
  return { exerciseIds: locked.map(({ id }) => id), error: new ChapterLockedError(sentence) }
}

function courseAccessRefusal(
  { startup }: ReadyActionContext,
  exerciseIds: ExerciseIdentifier[],
): DownloadRefusal | undefined {
  let firstCourse: LocalCourseData | undefined
  const refused = exerciseIds.filter((id) => {
    const stored = startup.userData.getExercise(id)
    if (stored.err || LocalCourseData.getAccessLoss(stored.val.course) === undefined) {
      return false
    }
    firstCourse ??= stored.val.course
    return true
  })
  if (firstCourse === undefined) {
    return undefined
  }
  const title = LocalCourseData.getCourseTitle(firstCourse)
  const sentence =
    LocalCourseData.getAccessLoss(firstCourse) === "forbidden"
      ? `You no longer have access to ${title}, so its exercises cannot be downloaded.`
      : `${title} no longer exists, so its exercises cannot be downloaded.`
  return { exerciseIds: refused, error: new CourseAccessLostError(sentence) }
}

function withRefusals(
  results: DownloadResults & Warned,
  refusals: DownloadRefusal[],
  options: DownloadOptions,
): DownloadResults & Warned {
  const [first] = refusals
  if (!first) {
    return results
  }
  return {
    successful: results.successful,
    failed: [...results.failed, ...refusals.flatMap((refusal) => refusal.exerciseIds)],
    failureCause: results.failureCause ?? first.error,
    warnings: options.isUnrequested
      ? results.warnings
      : [...results.warnings, ...refusals.map(({ error }) => ({ headline: error.message, error }))],
  }
}

async function download(
  actionContext: ReadyActionContext,
  exerciseIds: ExerciseIdentifier[],
  courseId: CourseIdentifier | undefined,
  run: ActionRun,
  options: DownloadOptions,
): Promise<DownloadResults & Warned> {
  const { authState, settings } = actionContext
  const { langs } = actionContext.startup
  const isLoggedOut = !authState.loggedIn && !authState.isSessionExpired

  const succeeded = new Set<string>()
  const downloadTemplate = !settings.getDownloadOldSubmission()
  const byBackend = partition(exerciseIds)
  const tmcIds = byBackend.tmc.map((id) => id.tmcExerciseId)
  const moocIds = byBackend.mooc.map((id) => id.moocExerciseId)
  const moocCourseId =
    courseId &&
    match(
      courseId,
      () => undefined,
      (mooc) => mooc.moocCourseId,
    )
  const isExam = courseId?.kind === "mooc" && isStoredExam(actionContext, courseId)

  let cancelled = false
  const unrestored: ExerciseIdentifier[] = []
  const fresh: ExerciseDownload[] = []
  const legs = await (async (): Promise<DownloadLeg[]> => {
    // Cancelling kills the CLI download process; already-written exercises stay downloaded.
    let interruptDownload: (() => void) | undefined
    run.signal.addEventListener("abort", () => {
      cancelled = true
      interruptDownload?.()
    })
    const alreadyLocal = await localExerciseKeys(langs)
    // Restoring takes longer than downloading, so it gets its own share of the bar.
    const restoreCount =
      !downloadTemplate && alreadyLocal
        ? exerciseIds.filter(
            (id) => id.kind === "mooc" && !alreadyLocal.has(ExerciseIdentifier.key(id)),
          ).length
        : 0
    const totalSteps = exerciseIds.length + restoreCount
    let restored = 0
    const reportProgress = (): void => run.report((succeeded.size + restored) / totalSteps)
    // A leg that was still starting up when the user cancelled gets killed as
    // soon as the CLI hands back its handle.
    const registerInterrupt = (interrupt: () => void): void => {
      if (cancelled) {
        interrupt()
        return
      }
      interruptDownload = interrupt
    }

    // Each backend reports its own completion fraction, so counting finished
    // exercises is the only measure that keeps rising across both.
    const onDownloaded = (downloaded: ExerciseDownloadProgress): void => {
      succeeded.add(ExerciseIdentifier.key(downloaded.id))
      reportProgress()
      downloadFailures.record([], [downloaded.id])
      // An update holds its exercises to the end, lest a check that began before it ends
      // update them again under a second progress notification.
      if (!options.isUpdate) {
        run.release(ActionKeys.exercise(downloaded.id))
      }
    }

    // One backend after the other, so a cancel stops the second before it starts.
    const finished: DownloadLeg[] = []
    const runLeg = async (
      backend: BackendKind,
      count: number,
      fetchLeg: () => Promise<Result<ExerciseDownloads, Error>>,
    ): Promise<void> => {
      if (count > 0 && !cancelled) {
        finished.push({ backend, result: await fetchLeg() })
        interruptDownload = undefined
      }
    }
    const freshDownloads = (downloads: Result<ExerciseDownloads, Error>): ExerciseDownload[] =>
      alreadyLocal && downloads.ok
        ? downloads.val.downloaded.filter(({ id }) => !alreadyLocal.has(ExerciseIdentifier.key(id)))
        : []
    await runLeg("tmc", tmcIds.length, async () => {
      const downloads = await langs.downloadTmcExercises(
        tmcIds,
        downloadTemplate,
        onDownloaded,
        registerInterrupt,
      )
      fresh.push(...freshDownloads(downloads))
      return downloads
    })
    await runLeg("mooc", moocIds.length, async () => {
      const downloads = await langs.downloadMoocExercises(
        moocIds,
        moocCourseId,
        onDownloaded,
        registerInterrupt,
        isExam,
      )
      const freshMooc = freshDownloads(downloads)
      if (!downloadTemplate && !cancelled) {
        if (freshMooc.length > 1) {
          run.relabel(
            `Restoring your latest submissions of ${countOf(freshMooc.length, "exercise")}`,
          )
        }
        unrestored.push(
          ...(await restoreLatestSubmissions(langs, freshMooc, run.signal, () => {
            restored++
            reportProgress()
          })),
        )
      }
      fresh.push(...freshMooc)
      return downloads
    })
    // Forgotten before recording, so the copies and later opens share fresh answers.
    forgetExerciseSourceFiles()
    if (!options.isUpdate) {
      await recordDownloadedCopies(actionContext, fresh)
    }
    return finished
  })()
  const failedLegs: Error[] = []
  const failures: ExerciseFailure[] = []
  for (const { backend, result } of legs) {
    if (result.err) {
      if (!cancelled) {
        Logger.error(`Failed to download exercises from ${backendName(backend)}`, result.val)
      }
      failedLegs.push(result.val)
      continue
    }
    const { downloaded, skipped, failed, closedChapters } = result.val
    if (skipped.length > 0) {
      Logger.warn(`${skipped.length} downloads were skipped.`)
    }
    for (const { id } of [...downloaded, ...skipped]) {
      succeeded.add(ExerciseIdentifier.key(id))
    }
    for (const [{ id }, reasons, failure] of failed) {
      Logger.error(`Failed to download exercise ${exerciseName(actionContext, id)}: ${reasons}`)
      succeeded.delete(ExerciseIdentifier.key(id))
      failures.push({
        id,
        reasons,
        kind: failure,
        closedChapter: closedChapters.find(
          (chapter) => ExerciseIdentifier.key(chapter.id) === ExerciseIdentifier.key(id),
        ),
      })
    }
  }

  const results = sortResults(exerciseIds, succeeded)
  const verb = options.isUpdate ? "Updated" : "Downloaded"
  run.setDoneLabel(
    results.failed.length === 0
      ? `${verb} ${countOf(results.successful.length, "exercise")}`
      : `${verb} ${countOf(results.successful.length, "exercise")}, ${results.failed.length} failed`,
  )
  // Refused for want of a login the user knows they lack, the exercises were never really tried.
  const isRefusedForLogin =
    isLoggedOut &&
    failures.length === 0 &&
    failedLegs.length > 0 &&
    failedLegs.every((error) => isSessionLost(error))
  downloadFailures.record(isRefusedForLogin ? [] : results.failed, results.successful)
  if (cancelled) {
    // The user chose to stop; what completed is the answer, not an error.
    Logger.info("Exercise download cancelled by the user")
    return { ...results, warnings: [] }
  }
  const warnings: OperationWarning[] = []
  if (unrestored.length > 0) {
    const names = unrestored.map((id) => exerciseName(actionContext, id))
    warnings.push({
      headline: `Downloaded the template of ${describeExercises(names)}: the latest submission could not be restored. Use History to get it.`,
      error: new ExerciseUpdateError("restoring the latest submission failed"),
    })
  }
  if (results.failed.length === 0) {
    return { ...results, warnings }
  }
  const cause = failureCause(failedLegs, failures)
  if (!options.isUnrequested) {
    const names = results.failed.map((id) => exerciseName(actionContext, id))
    warnings.push({
      headline: `Could not ${options.isUpdate ? "update" : "download"} ${describeExercises(names)}.`,
      error: cause,
      failedExercises: results.failed,
    })
  }
  return { ...results, failureCause: cause, warnings }
}

/**
 * The action a download is: a cancellable notification when requested from a command, the
 * sidebar's progress bar when started from there, and only the status bar spinner for one the
 * student did not start.
 */
function downloadSpec(
  actionContext: ReadyActionContext,
  exerciseIds: readonly ExerciseIdentifier[],
  courseId: CourseIdentifier | undefined,
  options: DownloadOptions,
): ActionSpec {
  const [only] = exerciseIds
  const what =
    only && exerciseIds.length === 1
      ? exerciseName(actionContext, only)
      : countOf(exerciseIds.length, "exercise")
  const courseIds = courseId
    ? [courseId]
    : _.uniqBy(
        exerciseIds.flatMap((id) => {
          const stored = actionContext.startup.userData.getExercise(id)
          return stored.ok ? [LocalCourseData.getCourseId(stored.val.course)] : []
        }),
        (id) => CourseIdentifier.key(id),
      )
  const [onlyCourse] = courseIds
  const screen: ActionScreen =
    onlyCourse && courseIds.length === 1
      ? { kind: "courseHome", courseId: onlyCourse }
      : { kind: "coursesView" }
  const isLong = options.isUpdate === true || exerciseIds.length > 1
  const feedback = ((): ActionFeedback => {
    if (options.isUnrequested) {
      return { kind: "background" }
    }
    switch (options.progressPlace) {
      case undefined:
      case "notification":
        return { kind: "notification" }
      case "coursesView":
      case "statusBar":
        return isLong ? { kind: "screen", screen } : { kind: "statusBar" }
    }
  })()
  const holds = exerciseIds.map((id) => ActionKeys.exercise(id))
  return {
    key: `${DOWNLOAD_KEY_PREFIX}${holds.join(",")}`,
    holds,
    operation: "downloading",
    label: `${options.isUpdate ? "Updating" : "Downloading"} ${what}`,
    feedback,
    screen,
    whenRunning: "reject",
    isCancellable: !options.isUnrequested,
  }
}

/**
 * The exercises already in the projects directory, by `ExerciseIdentifier.key`, or `undefined`
 * when they cannot be listed: a download then must not put a submission over what may be the
 * student's work.
 */
async function localExerciseKeys(langs: Langs): Promise<Set<string> | undefined> {
  const local = await langs.listLocalExercises()
  if (local.err) {
    Logger.error("Could not list local exercises; downloading templates only", local.val)
    return undefined
  }
  return new Set(
    local.val.map((exercise) =>
      ExerciseIdentifier.key(
        exercise.backend === "mooc"
          ? makeMoocKind({ moocExerciseId: exercise["exercise-id"] })
          : makeTmcKind({ tmcExerciseId: exercise["exercise-id"] }),
      ),
    ),
  )
}

/** How many exercises' student files are fingerprinted at once after a download. */
const FINGERPRINT_CONCURRENCY = 8

/** Records the files of exercises that were not on disk before as their downloaded copies. */
async function recordDownloadedCopies(
  actionContext: ReadyActionContext,
  downloads: ExerciseDownload[],
): Promise<void> {
  await mapConcurrently(downloads, FINGERPRINT_CONCURRENCY, ({ id, path }) =>
    recordKeptCopy(actionContext, { id, uri: vscode.Uri.file(path) }, "download"),
  )
}

/** How many exercises' latest submissions are looked up and restored at once. */
const RESTORE_CONCURRENCY = 8

/**
 * Puts each newly downloaded mooc exercise's latest graded submission over its template, as
 * the tmc download does itself for `testMyCode.downloadOldSubmission`. Once `signal` aborts,
 * the exercises not yet started stay at their template and count as unrestored.
 *
 * @param onRestored Called as each exercise is done with, restored or not.
 * @returns The exercises left at their template because the restore failed.
 */
async function restoreLatestSubmissions(
  langs: Langs,
  downloads: ExerciseDownload[],
  signal: AbortSignal,
  onRestored: () => void,
): Promise<ExerciseIdentifier[]> {
  const unrestored: ExerciseIdentifier[] = []
  await mapConcurrently(downloads, RESTORE_CONCURRENCY, async (exercise) => {
    if (signal.aborted || (await restoreLatestSubmission(langs, exercise))) {
      unrestored.push(exercise.id)
    }
    onRestored()
  })
  return unrestored
}

/** Restores one exercise's latest graded submission; `true` when that failed. */
async function restoreLatestSubmission(
  langs: Langs,
  { id, path }: ExerciseDownload,
): Promise<boolean> {
  const listed = await langs.getOldSubmissions(id)
  if (listed.err) {
    Logger.error(`Could not list the submissions of ${ExerciseIdentifier.toString(id)}`, listed.val)
    return true
  }
  // `get-exercise-submissions` lists newest first. A backup or paste is not restored: a
  // backup may be code the student chose to discard by resetting.
  const latest = match(
    listed.val,
    () => undefined,
    ({ exerciseId, submissions }) => {
      const graded = submissions.find(({ kind }) => kind === "submission")
      return graded && makeMoocKind({ exerciseId, submissionId: graded.id })
    },
  )
  if (!latest) {
    return false
  }
  const restored = await langs.restoreSubmission(latest, path, false)
  if (restored.err) {
    Logger.error(
      `Could not restore the latest submission of ${ExerciseIdentifier.toString(id)}`,
      restored.val,
    )
  }
  return restored.err
}

/** An exercise tmc-langs did not download: its reasons, and why it failed. */
interface ExerciseFailure {
  id: ExerciseIdentifier
  reasons: string[]
  kind: MoocDownloadFailure | TmcDownloadFailure
  /** Set when `kind` is `closed-chapter`. */
  closedChapter?: ClosedChapterOfExercise | undefined
}

/**
 * What each download failure is presented as: the CLI error kind worded the same, or a cause
 * of its own. tmc.mooc.fi's failures are a subset of courses.mooc.fi's.
 */
const CAUSE_OF_FAILURE: Record<
  MoocDownloadFailure,
  Kind | "closed-chapter" | "broken-package" | "other"
> = {
  "browser-only": "unsupported-exercise",
  "several-editor-tasks": "unsupported-exercise",
  "not-found": "exercise-not-found",
  "server-error": "server-error",
  "connection-error": "connection-error",
  "closed-chapter": "closed-chapter",
  "file-missing": "broken-package",
  "extract-failed": "broken-package",
  other: "other",
}

const BROKEN_PACKAGE_SENTENCE = "This exercise is broken on the server. Tell the course staff."

/**
 * The one error a failed download is reported with.
 *
 * A backend that failed as a whole is the cause worth naming, preferring one whose
 * presentation carries a remedy (e.g. "Log In"); otherwise the per-exercise failures when they
 * all share one cause, with tmc-langs' reasons as the details the log gets.
 */
function failureCause(failedLegs: Error[], failures: ExerciseFailure[]): Error {
  const leg = failedLegs.find((error) => presentationFor(error).actions.length > 0) ?? failedLegs[0]
  if (leg) {
    return leg
  }
  const reasons = [...new Set(failures.flatMap((failure) => failure.reasons).filter(Boolean))]
  const details =
    reasons.length > 0 ? reasons.join("; ") : "The CLI did not report them as downloaded."
  const causes = new Set(failures.map(({ kind }) => CAUSE_OF_FAILURE[kind]))
  const [cause] = causes
  if (causes.size === 1 && cause !== undefined && cause !== "other") {
    const backend = failures[0]?.id.kind
    switch (cause) {
      case "closed-chapter":
        return closedChapterError(failures, details)
      case "broken-package":
        return new ExerciseUpdateError(BROKEN_PACKAGE_SENTENCE, details)
      case "unsupported-exercise":
        if (failures.length > 1) {
          return new UnsupportedExerciseError(
            "These exercises are done on the course page, not in VS Code.",
            details,
          )
        }
        break
    }
    return langsError({ kind: cause }, details, details, backend)
  }
  return new ExerciseUpdateError("Some exercises could not be downloaded. Try again.", details)
}

/** The error for exercises of a chapter not open yet, naming it and when it opens. */
function closedChapterError(failures: ExerciseFailure[], details: string): BaseError {
  const chapter = failures.find((failure) => failure.closedChapter)?.closedChapter
  if (!chapter) {
    return langsError({ kind: "chapter-not-open-yet" }, details, details, failures[0]?.id.kind)
  }
  const when = proseDateTime(chapter.opensAt)
  return new ChapterNotOpenError(
    `The chapter "${chapter.name}" has not opened yet. Its exercises can be downloaded once it opens${when ? ` ${when}` : ""}.`,
    details,
  )
}

function sortResults(exerciseIds: ExerciseIdentifier[], succeeded: Set<string>): DownloadResults {
  const successful: ExerciseIdentifier[] = []
  const failed: ExerciseIdentifier[] = []
  for (const id of exerciseIds) {
    if (succeeded.has(ExerciseIdentifier.key(id))) {
      successful.push(id)
    } else {
      failed.push(id)
    }
  }
  return { successful, failed }
}

function isStoredExam(actionContext: ReadyActionContext, courseId: CourseIdentifier): boolean {
  const stored = actionContext.startup.userData.getCourse(courseId)
  return stored.ok && LocalCourseData.isMoocExam(stored.val)
}
