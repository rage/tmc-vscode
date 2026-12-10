import { Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import { makeMoocKind } from "../../../shared/lib"
import type { ReadyActionContext } from "../../actions/types"
import type WorkspaceManager from "../../api/workspaceManager"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import { runExerciseMenuAction, runPartMenuAction } from "../../commands/sidebarMenu"
import type { UserData } from "../../config/userdata"
import { performSidebarExerciseAction } from "../../ui/sidebar/exerciseActions"
import { registeredSidebar } from "../../ui/sidebar/sidebarView"
import { openWebLink } from "../../utilities/webLink"
import { moocCourseExercise, moocLocalCourse } from "../fixtures/courses"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"

vi.mock("../../utilities/webLink", () => ({ openWebLink: vi.fn(async () => true) }))
vi.mock("../../ui/sidebar/exerciseActions", async (importActual) => ({
  ...(await importActual<typeof import("../../ui/sidebar/exerciseActions")>()),
  performSidebarExerciseAction: vi.fn(async () => {}),
}))
vi.mock("../../actions", () => ({
  downloadCourseExercises: vi.fn(async () => ({ ok: true, val: { warnings: [] } })),
}))
vi.mock("../../ui/sidebar/sidebarView", () => ({ registeredSidebar: vi.fn() }))

const COURSE_ID = idOfMoocCourse("course-uuid")
const PAGE = "https://courses.example/org/o/courses/c/chapter-1/page"
const ON_DISK: WorkspaceExercise = {
  id: idOfMoocExercise("on-disk"),
  courseId: COURSE_ID,
  backend: "mooc",
  courseSlug: "course",
  exerciseSlug: "on-disk",
  status: ExerciseStatus.Open,
  uri: vscode.Uri.file("/tmc/course/on-disk"),
}

function contextOf(options: { loggedIn?: boolean; onDisk?: boolean } = {}) {
  const course = moocLocalCourse({
    id: "course-uuid",
    exercises: [
      moocCourseExercise({
        id: "on-disk",
        name: "on-disk",
        pageUrl: PAGE,
        chapter: { name: "Osa 1", number: 1 },
      }),
      moocCourseExercise({
        id: "missing",
        name: "missing",
        chapter: { name: "Osa 1", number: 1 },
      }),
    ],
  })
  const userData = {
    getCourse: () => Ok(course),
    getExercise: (id: { data: { moocExerciseId: string } }) =>
      Ok({
        course,
        exercise: makeMoocKind(
          moocCourseExercise({
            id: id.data.moocExerciseId,
            name: id.data.moocExerciseId,
            pageUrl: PAGE,
          }),
        ),
      }),
  } as unknown as UserData
  const workspaceManager = {
    getExercise: (id: { data: { moocExerciseId: string } }) =>
      options.onDisk === false || id.data.moocExerciseId !== "on-disk" ? undefined : ON_DISK,
    getExercises: () => [ON_DISK],
  } as unknown as WorkspaceManager
  const [dialog] = createDialogMock()
  const context: ReadyActionContext = {
    ...createMockActionContext({
      loggedIn: options.loggedIn ?? true,
      startup: { userData, workspaceManager },
    }),
    dialog,
  }
  return { context, dialog }
}

const target = { tmcExercise: idOfMoocExercise("on-disk"), webview: "tmc.sidebar" }

suite("runExerciseMenuAction", function () {
  let executeCommand: ReturnType<typeof vi.spyOn>
  let writeText: ReturnType<typeof vi.fn>

  beforeEach(function () {
    executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    writeText = vi.fn(async () => {})
    Object.assign(vscode.env, { clipboard: { writeText } })
    vi.mocked(performSidebarExerciseAction).mockClear()
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })

  test.each([
    ["revealInExplorer", "revealInExplorer"],
    ["revealInOS", "revealFileInOS"],
  ] as const)("%s runs %s on the exercise's folder", async function (action, command) {
    await runExerciseMenuAction(contextOf().context, target, action)

    expect(executeCommand).toHaveBeenCalledExactlyOnceWith(command, ON_DISK.uri)
  })

  test("a file action on an exercise that is not on disk does nothing", async function () {
    await runExerciseMenuAction(contextOf({ onDisk: false }).context, target, "revealInOS")

    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("copies the exercise's page link", async function () {
    const { context } = contextOf()

    await runExerciseMenuAction(context, target, "copyLink")

    expect(writeText).toHaveBeenCalledExactlyOnceWith(`${PAGE}#on-disk`)
  })

  test.each(["open", "runTests", "submit", "download", "reset", "exercisePage"] as const)(
    "%s goes through the sidebar's own action",
    async function (action) {
      const { context } = contextOf()

      await runExerciseMenuAction(context, target, action)

      expect(performSidebarExerciseAction).toHaveBeenCalledExactlyOnceWith(
        context,
        target.tmcExercise,
        action,
      )
    },
  )

  test("ignores a target that names no exercise", async function () {
    await runExerciseMenuAction(contextOf().context, { webview: "tmc.sidebar" }, "runTests")

    expect(executeCommand).not.toHaveBeenCalled()
    expect(performSidebarExerciseAction).not.toHaveBeenCalled()
  })
})

suite("runPartMenuAction", function () {
  const partTarget = { tmcCourse: COURSE_ID, tmcPart: "chapter:1" }

  beforeEach(function () {
    vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    vi.mocked(openWebLink).mockClear()
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })

  test.each([
    ["collapseAll", false],
    ["expandAll", true],
  ] as const)("%s tells the sidebar to set every part open: %s", async function (action, isOpen) {
    const setAllPartsOpen = vi.fn()
    vi.mocked(registeredSidebar).mockReturnValue({ setAllPartsOpen } as never)

    await runPartMenuAction(contextOf().context, undefined, action)

    expect(setAllPartsOpen).toHaveBeenCalledExactlyOnceWith(isOpen)
  })

  test("opens the part's page without the exercise anchor", async function () {
    await runPartMenuAction(contextOf().context, partTarget, "openPage")

    expect(openWebLink).toHaveBeenCalledExactlyOnceWith(PAGE)
  })

  test("downloads the part's exercises that are not on disk", async function () {
    const { downloadCourseExercises } = await import("../../actions")
    const { context } = contextOf()

    await runPartMenuAction(context, partTarget, "downloadAll")

    expect(downloadCourseExercises).toHaveBeenCalledExactlyOnceWith(
      context,
      COURSE_ID,
      [idOfMoocExercise("missing")],
      "coursesView",
    )
  })

  test("ignores a part its course does not have", async function () {
    await runPartMenuAction(
      contextOf().context,
      { tmcCourse: COURSE_ID, tmcPart: "chapter:9" },
      "openPage",
    )

    expect(openWebLink).not.toHaveBeenCalled()
  })
})
