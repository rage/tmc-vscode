import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import type {
  CourseIdentifier,
  ExerciseIdentifier,
  Panel,
  SidebarAction,
  SidebarExerciseAction,
} from "../../../shared/lib"
import type { ReadyActionContext } from "../../actions/types"
import type WorkspaceManager from "../../api/workspaceManager"
import type { UserData } from "../../config/userdata"
import { messageHandlers } from "../../panels/handlers"
import { sidebarHandlers } from "../../panels/handlers/sidebar"
import type { PanelHost } from "../../panels/router"
import { dispatch } from "../../panels/router"
import { runCourseAction, runExerciseAction } from "../../ui/courseActions"
import { registeredSidebar } from "../../ui/sidebar/sidebarView"
import { tmcCourseExercise, tmcLocalCourse } from "../fixtures/courses"
import { idOfTmcCourse, idOfTmcExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"

vi.mock("../../ui/courseActions", () => ({
  runCourseAction: vi.fn(async () => {}),
  runExerciseAction: vi.fn(async () => {}),
}))

const sidebar = vi.hoisted(() => ({
  shownCourse: undefined as CourseIdentifier | undefined,
  pickCourse: vi.fn(async () => {}),
  dismissFailure: vi.fn(),
}))
vi.mock("../../ui/sidebar/sidebarView", () => ({ registeredSidebar: vi.fn(() => sidebar) }))

const SHOWN_COURSE = idOfTmcCourse(42)
const OTHER_COURSE = idOfTmcCourse(43)
/** In course 42; like every exercise but 2, on disk. */
const ON_DISK = idOfTmcExercise(1)
/** In course 42, not downloaded. */
const NOT_DOWNLOADED = idOfTmcExercise(2)
/** In course 43, on disk. */
const OTHER_COURSE_EXERCISE = idOfTmcExercise(9)
const ON_DISK_URI = vscode.Uri.file("/exercises/hello")
const SIDEBAR: Extract<Panel, { type: "Sidebar" }> = { id: 11, type: "Sidebar" }

function host(route: Panel | undefined = SIDEBAR): PanelHost {
  return {
    name: "sidebar",
    route,
    isVisible: true,
    cliFolder: "/cli",
    post: vi.fn(),
    closeSidePanel: vi.fn(),
    close: vi.fn(),
    showBeside: vi.fn(),
  }
}

function exerciseNumber(id: ExerciseIdentifier): number | undefined {
  return id.kind === "tmc" ? id.data.tmcExerciseId : undefined
}

/** Courses 42 and 43; this window is the workspace of `openCourse`, if any. */
function context(openCourse?: CourseIdentifier): ReadyActionContext {
  return createMockActionContext({
    startup: {
      userData: {
        getCourse: (id: CourseIdentifier) =>
          id.kind === "tmc" && (id.data.courseId === 42 || id.data.courseId === 43)
            ? Ok(tmcLocalCourse({ id: id.data.courseId, name: `course-${id.data.courseId}` }))
            : Err(new Error("No such course.")),
        getExercise: (id: ExerciseIdentifier) => {
          const number = exerciseNumber(id)
          if (number === 1 || number === 2) {
            return Ok({
              course: tmcLocalCourse({ id: 42 }),
              exercise: tmcCourseExercise({ id: number }),
            })
          }
          return number === 9
            ? Ok({ course: tmcLocalCourse({ id: 43 }), exercise: tmcCourseExercise({ id: 9 }) })
            : Err(new Error("No such exercise."))
        },
      } as unknown as UserData,
      workspaceManager: {
        activeCourse: openCourse?.kind === "tmc" ? `course-${openCourse.data.courseId}` : undefined,
        activeCourseBackend: openCourse?.kind,
        // Everything but exercise 2, so only the id check keeps a command from running.
        getExercise: (id: ExerciseIdentifier) =>
          exerciseNumber(id) === 2 ? undefined : { id, uri: ON_DISK_URI },
      } as unknown as WorkspaceManager,
    },
  })
}

async function act(
  action: SidebarAction,
  actionContext = context(),
  shown: Panel | undefined = SIDEBAR,
): Promise<void> {
  await sidebarHandlers.sidebarAction.handle(
    {
      type: "sidebarAction",
      sourcePanel: { id: SIDEBAR.id, type: "Sidebar" },
      actionId: 1,
      action,
    },
    { host: host(shown), actionContext },
  )
}

function exerciseAction(
  exerciseId: ExerciseIdentifier,
  action: SidebarExerciseAction,
): SidebarAction {
  return { kind: "exercise", exerciseId, action }
}

let executeCommand: ReturnType<typeof vi.spyOn>

beforeEach(function () {
  vi.clearAllMocks()
  sidebar.shownCourse = SHOWN_COURSE
  executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
})

suite("ids the sidebar does not show", function () {
  test("an exercise of another course does nothing", async function () {
    await act(exerciseAction(OTHER_COURSE_EXERCISE, "runTests"))
    await act(exerciseAction(OTHER_COURSE_EXERCISE, "open"))

    expect(executeCommand).not.toHaveBeenCalled()
    expect(runExerciseAction).not.toHaveBeenCalled()
  })

  test("an exercise no course has does nothing", async function () {
    await act(exerciseAction(idOfTmcExercise(404), "submit"))

    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("a course that is not added does nothing", async function () {
    const unknown = idOfTmcCourse(404)

    await act({ kind: "course", courseId: unknown, action: "removeCourse" })
    await act({ kind: "selectCourse", courseId: unknown })
    await act({ kind: "enrollAgain", courseId: unknown })

    expect(runCourseAction).not.toHaveBeenCalled()
    expect(sidebar.pickCourse).not.toHaveBeenCalled()
    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("an action from a sidebar document that has been replaced does nothing", async function () {
    await act(exerciseAction(ON_DISK, "runTests"), context(), { id: 99, type: "Sidebar" })

    expect(executeCommand).not.toHaveBeenCalled()
  })
})

suite("exercise actions", function () {
  test.each([
    ["runTests", "tmc.testExercise"],
    ["submit", "tmc.submitExercise"],
    ["nextExercise", "tmc.openNextExercise"],
    ["showResults", "tmc.showExerciseResults"],
    ["getHelp", "tmc.pasteExercise"],
    ["modelSolution", "tmc.showModelSolution"],
    ["submissionSize", "tmc.showSubmissionSize"],
  ] as const)("%s runs %s on the exercise's folder", async function (action, command) {
    await act(exerciseAction(ON_DISK, action))

    expect(executeCommand).toHaveBeenCalledExactlyOnceWith(command, ON_DISK_URI)
  })

  test.each([
    ["open", "open"],
    ["download", "download"],
    ["reset", "reset"],
    ["submissionHistory", "downloadOldSubmission"],
  ] as const)("%s runs the course home's %s", async function (action, homeAction) {
    const actionContext = context()

    await act(exerciseAction(NOT_DOWNLOADED, action), actionContext)

    expect(runExerciseAction).toHaveBeenCalledExactlyOnceWith(
      actionContext,
      SHOWN_COURSE,
      NOT_DOWNLOADED,
      homeAction,
      expect.objectContaining({ isVisible: expect.any(Function) }),
    )
  })

  test("logInToSubmit opens the login", async function () {
    await act(exerciseAction(ON_DISK, "logInToSubmit"))

    expect(executeCommand).toHaveBeenCalledExactlyOnceWith("tmc.showMoocLogin")
  })

  test("a command on an exercise not on disk runs nothing", async function () {
    await act(exerciseAction(NOT_DOWNLOADED, "runTests"))

    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("exercisePage opens nothing for a tmc exercise, which has no page", async function () {
    const openExternal = vi.fn(async () => true)
    vscode.env.openExternal = openExternal

    await act(exerciseAction(ON_DISK, "exercisePage"))

    expect(openExternal).not.toHaveBeenCalled()
  })
})

suite("course actions", function () {
  test("run the course home's action on the course", async function () {
    const actionContext = context()

    await act(
      { kind: "course", courseId: SHOWN_COURSE, action: "closeCompletedExercises" },
      actionContext,
    )

    expect(runCourseAction).toHaveBeenCalledExactlyOnceWith(
      actionContext,
      SHOWN_COURSE,
      "closeCompletedExercises",
      expect.objectContaining({ isVisible: expect.any(Function) }),
    )
  })

  test("enrollAgain opens the course's enrollment", async function () {
    await act({ kind: "enrollAgain", courseId: OTHER_COURSE })

    expect(executeCommand).toHaveBeenCalledExactlyOnceWith("tmc.enrollOnCourse", OTHER_COURSE)
  })
})

suite("selectCourse", function () {
  test("outside any course workspace shows the course here", async function () {
    await act({ kind: "selectCourse", courseId: OTHER_COURSE })

    expect(sidebar.pickCourse).toHaveBeenCalledExactlyOnceWith(OTHER_COURSE)
    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("inside another course's workspace opens the picked course's workspace", async function () {
    await act({ kind: "selectCourse", courseId: OTHER_COURSE }, context(SHOWN_COURSE))

    expect(sidebar.pickCourse).toHaveBeenCalledExactlyOnceWith(OTHER_COURSE)
    expect(executeCommand).toHaveBeenCalledExactlyOnceWith("tmc.openCourseWorkspace", OTHER_COURSE)
  })

  test("inside the course's own workspace opens nothing", async function () {
    await act({ kind: "selectCourse", courseId: SHOWN_COURSE }, context(SHOWN_COURSE))

    expect(executeCommand).not.toHaveBeenCalled()
  })
})

test.each([
  ["logIn", "tmc.showMoocLogin"],
  ["logOut", "tmc.logout"],
  ["addCourse", "tmc.showAddCourse"],
  ["refresh", "tmcTreeView.refreshCourses"],
  ["trustWorkspace", "tmc.trustCourseWorkspace"],
  ["openSettings", "tmc.settings"],
] as const)("%s runs %s", async function (kind, command) {
  await act({ kind })

  expect(executeCommand).toHaveBeenCalledExactlyOnceWith(command)
  expect(registeredSidebar).not.toHaveBeenCalled()
})

test("dismissFailure takes back that failure notice", async function () {
  await act({ kind: "dismissFailure", serial: 5 })

  expect(sidebar.dismissFailure).toHaveBeenCalledExactlyOnceWith(5)
})

suite("acknowledgment", function () {
  test("every sidebar action is settled back to the sidebar document that sent it", async function () {
    const shownHost = host()

    await dispatch(
      { ...messageHandlers, ready: { requiresReady: false, handle: () => {} } },
      {
        type: "sidebarAction",
        sourcePanel: { id: SIDEBAR.id, type: "Sidebar" },
        actionId: 4,
        action: exerciseAction(ON_DISK, "runTests"),
      },
      { host: shownHost, actionContext: context() },
    )

    expect(shownHost.post).toHaveBeenCalledWith({
      type: "actionSettled",
      target: { id: SIDEBAR.id, type: "Sidebar" },
      actionId: 4,
    })
  })

  test("an action that fails is settled too", async function () {
    const shownHost = host()
    executeCommand.mockRejectedValue(new Error("boom"))

    await dispatch(
      { ...messageHandlers, ready: { requiresReady: false, handle: () => {} } },
      {
        type: "sidebarAction",
        sourcePanel: { id: SIDEBAR.id, type: "Sidebar" },
        actionId: 6,
        action: { kind: "logIn" },
      },
      { host: shownHost, actionContext: context() },
    )

    expect(shownHost.post).toHaveBeenCalledWith(
      expect.objectContaining({ type: "actionSettled", actionId: 6 }),
    )
  })

  test("a runCommand from the sidebar is settled when it carries an action id", async function () {
    const shownHost = host()

    await dispatch(
      { ...messageHandlers, ready: { requiresReady: false, handle: () => {} } },
      {
        type: "runCommand",
        command: "tmc.logs",
        sourcePanel: { id: SIDEBAR.id, type: "Sidebar" },
        actionId: 8,
      },
      { host: shownHost, actionContext: context() },
    )

    expect(shownHost.post).toHaveBeenCalledWith(
      expect.objectContaining({ type: "actionSettled", actionId: 8 }),
    )
  })
})
