import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import type { CourseIdentifier, LocalCourseData, SidebarState } from "../../../shared/lib"
import {
  CourseIdentifier as CourseIdentifierNs,
  LocalCourseData as LocalCourseDataNs,
} from "../../../shared/lib"
import type { ReadyActionContext } from "../../actions/types"
import type WorkspaceManager from "../../api/workspaceManager"
import type { UserData } from "../../config/userdata"
import { shownCourseHome } from "../../ui/shownCourseHome"
import { SidebarView } from "../../ui/sidebar/sidebarView"
import { SIDEBAR_VIEW_ID } from "../../ui/sidebar/viewId"
import { MOOC_COURSE_ID, moocCourseExercise, moocLocalCourse } from "../fixtures/courses"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createMockMemento } from "../mocks/vscode"

const RENDER_DELAY_MS = 50
const COURSE_ID = idOfMoocCourse(MOOC_COURSE_ID)
const OTHER_COURSE_RAW_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const OTHER_COURSE_ID = idOfMoocCourse(OTHER_COURSE_RAW_ID)

interface PostedMessage {
  type: string
  [key: string]: unknown
}

interface FakeView {
  view: vscode.WebviewView
  posts: PostedMessage[]
  send: (message: unknown) => unknown
  setVisible: (isVisible: boolean) => void
  disposeView: () => void
  show: ReturnType<typeof vi.fn>
}

function createFakeView(): FakeView {
  const listeners = {
    receive: (_message: unknown): unknown => undefined,
    visibility: (): void => {},
    dispose: (): void => {},
  }
  const posts: PostedMessage[] = []
  const show = vi.fn()
  const view = {
    visible: true,
    show,
    webview: {
      options: {},
      html: "",
      cspSource: "self",
      asWebviewUri: (uri: vscode.Uri) => uri,
      postMessage: vi.fn((message: PostedMessage) => {
        posts.push(message)
        return Promise.resolve(true)
      }),
      onDidReceiveMessage: vi.fn((callback: (message: unknown) => unknown) => {
        listeners.receive = callback
        return { dispose: vi.fn() }
      }),
    },
    onDidChangeVisibility: vi.fn((callback: () => void) => {
      listeners.visibility = callback
      return { dispose: vi.fn() }
    }),
    onDidDispose: vi.fn((callback: () => void) => {
      listeners.dispose = callback
      return { dispose: vi.fn() }
    }),
  }
  return {
    view: view as unknown as vscode.WebviewView,
    posts,
    send: (message) => listeners.receive(message),
    setVisible: (isVisible) => {
      view.visible = isVisible
      listeners.visibility()
    },
    disposeView: () => listeners.dispose(),
    show,
  }
}

function course(
  id = MOOC_COURSE_ID,
  overrides: Partial<{ deadline: string }> = {},
): LocalCourseData {
  return moocLocalCourse({
    id,
    name: "mooc-python",
    title: "Ohjelmoinnin perusteet",
    exercises: [
      moocCourseExercise({
        id: "ex-1",
        name: "ex-1",
        chapter: { name: "Osa 1", number: 1 },
        ...(overrides.deadline ? { deadline: overrides.deadline } : {}),
      }),
    ],
  })
}

function readyContext(
  courses: LocalCourseData[],
  workspaceManager: Partial<WorkspaceManager> = {},
): ReadyActionContext {
  return createMockActionContext({
    startup: {
      userData: {
        getCourses: () => courses,
        getCourse: (id: CourseIdentifier) => {
          const found = courses.find((candidate) =>
            CourseIdentifierNs.equals(LocalCourseDataNs.getCourseId(candidate), id),
          )
          return found ? Ok(found) : Err(new Error("No such course."))
        },
        onDidChangeCourses: vi.fn(() => ({ dispose: () => {} })),
      } as unknown as UserData,
      workspaceManager: {
        activeCourse: undefined,
        activeExercise: undefined,
        getExercises: () => [],
        onDidChangeExercises: vi.fn(() => ({ dispose: () => {} })),
        ...workspaceManager,
      } as unknown as WorkspaceManager,
    },
  })
}

const extensionContext = {
  extensionUri: vscode.Uri.file("/ext"),
  extensionPath: "/ext",
  globalStorageUri: vscode.Uri.file("/storage"),
} as unknown as vscode.ExtensionContext

let sidebars: SidebarView[] = []

function createSidebar(): SidebarView {
  const sidebar = SidebarView.register(extensionContext)
  sidebars.push(sidebar)
  return sidebar
}

function stateOf(message: PostedMessage | undefined): SidebarState {
  const state = message?.type === "setPanel" ? message.sidebarState : message?.state
  return state as SidebarState
}

function failureNotices(state: SidebarState): { text: string; serial: number }[] {
  const notices = (state as { notices?: { kind: string; text: string; serial: number }[] }).notices
  return (notices ?? []).filter((notice) => notice.kind === "failure")
}

function setupWithFailures(): { sidebar: SidebarView; fake: FakeView } {
  const sidebar = createSidebar()
  sidebar.setActionContext(
    readyContext([course(), course(OTHER_COURSE_RAW_ID)]),
    createMockMemento(),
  )
  const fake = createFakeView()
  sidebar.resolveWebviewView(fake.view)
  fake.send({ type: "ready" })
  fake.posts.length = 0
  return { sidebar, fake }
}

function fail(courseId: CourseIdentifier, headline: string, error?: Error): void {
  shownCourseHome.failureSink(courseId).show(headline, error, "error")
  vi.advanceTimersByTime(RENDER_DELAY_MS)
}

function lastNotices(fake: FakeView): { text: string; serial: number }[] {
  const last = fake.posts.toReversed().find((post) => post.type === "sidebarState")
  return failureNotices(stateOf(last))
}

function readySidebar(): { sidebar: SidebarView; fake: FakeView } {
  const sidebar = createSidebar()
  sidebar.setActionContext(readyContext([course()]), createMockMemento())
  const fake = createFakeView()
  sidebar.resolveWebviewView(fake.view)
  fake.send({ type: "ready" })
  fake.posts.length = 0
  return { sidebar, fake }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-06-01T12:00:00Z"))
  Object.defineProperty(vscode.window, "registerWebviewViewProvider", {
    value: vi.fn(() => ({ dispose: vi.fn() })),
    configurable: true,
    writable: true,
  })
  for (const [target, name] of [
    [vscode.workspace, "onDidChangeWorkspaceFolders"],
    [vscode.workspace, "onDidChangeConfiguration"],
    [vscode.window, "onDidChangeActiveTextEditor"],
  ] as const) {
    if (typeof (target as unknown as Record<string, unknown>)[name] !== "function") {
      Object.defineProperty(target, name, {
        value: vi.fn(() => ({ dispose: () => {} })),
        configurable: true,
        writable: true,
      })
    }
  }
})

afterEach(() => {
  for (const sidebar of sidebars) {
    sidebar.dispose()
  }
  sidebars = []
  shownCourseHome.set(undefined)
  vi.useRealTimers()
})

describe("SidebarView", () => {
  test("registers its provider under the sidebar view id without retaining context", () => {
    createSidebar()
    expect(vscode.window.registerWebviewViewProvider).toHaveBeenCalledWith(
      SIDEBAR_VIEW_ID,
      expect.anything(),
      { webviewOptions: { retainContextWhenHidden: false } },
    )
  })

  test("resolving a view sets its options and html and fires visibility and whenShown", () => {
    const sidebar = createSidebar()
    const onShown = vi.fn()
    const onVisibility = vi.fn()
    sidebar.onDidChangeVisibility(onVisibility)
    sidebar.whenShown(onShown)
    const fake = createFakeView()
    sidebar.resolveWebviewView(fake.view)
    expect(fake.view.webview.html).not.toBe("")
    expect(fake.view.webview.options.enableScripts).toBe(true)
    expect(onShown).toHaveBeenCalledTimes(1)
    expect(onVisibility).toHaveBeenCalled()
    expect(sidebar.isVisible).toBe(true)
  })

  test("whenShown runs at once when a view is already resolved", () => {
    const sidebar = createSidebar()
    sidebar.resolveWebviewView(createFakeView().view)
    const callback = vi.fn()
    sidebar.whenShown(callback)
    expect(callback).toHaveBeenCalledTimes(1)
  })

  test("is not visible before any view is resolved", () => {
    expect(createSidebar().isVisible).toBe(false)
  })

  test("ready before activation posts a setPanel carrying a state", () => {
    const sidebar = createSidebar()
    const fake = createFakeView()
    sidebar.resolveWebviewView(fake.view)
    fake.send({ type: "ready" })
    expect(fake.posts).toHaveLength(1)
    expect(fake.posts[0]?.type).toBe("setPanel")
    expect(stateOf(fake.posts[0]).screen).toBeDefined()
  })

  test("messages other than ready are ignored before activation", () => {
    const sidebar = createSidebar()
    const fake = createFakeView()
    sidebar.resolveWebviewView(fake.view)
    fake.send({ type: "somethingElse" })
    fake.send("ready")
    fake.send(null)
    expect(fake.posts).toHaveLength(0)
  })

  test("ready after activation dispatches through the message router", async () => {
    const sidebar = createSidebar()
    sidebar.setActionContext(readyContext([course()]), createMockMemento())
    const fake = createFakeView()
    sidebar.resolveWebviewView(fake.view)
    await fake.send({ type: "ready" })
    expect(fake.posts[0]?.type).toBe("setPanel")
  })

  test("refresh debounces a burst into one render and skips identical states", () => {
    const sidebar = createSidebar()
    sidebar.setActionContext(readyContext([course()]), createMockMemento())
    const fake = createFakeView()
    sidebar.resolveWebviewView(fake.view)
    fake.send({ type: "ready" })
    fake.posts.length = 0

    sidebar.refresh()
    sidebar.refresh()
    sidebar.refresh()
    vi.advanceTimersByTime(RENDER_DELAY_MS)
    expect(fake.posts).toEqual([])

    sidebar.dismissFailure(12345)
    vi.advanceTimersByTime(RENDER_DELAY_MS)
    expect(fake.posts).toEqual([])
  })

  test("refresh posts a sidebarState when the state changed", async () => {
    const sidebar = createSidebar()
    sidebar.setActionContext(
      readyContext([course(), course(OTHER_COURSE_RAW_ID)]),
      createMockMemento(),
    )
    const fake = createFakeView()
    sidebar.resolveWebviewView(fake.view)
    fake.send({ type: "ready" })
    fake.posts.length = 0

    await sidebar.pickCourse(OTHER_COURSE_ID)
    vi.advanceTimersByTime(RENDER_DELAY_MS)
    expect(fake.posts.map((post) => post.type)).toEqual(["sidebarState"])
    expect(sidebar.shownCourse).toEqual(OTHER_COURSE_ID)
  })

  test("refresh renders nothing while the document is not ready", () => {
    const sidebar = createSidebar()
    sidebar.setActionContext(readyContext([course()]), createMockMemento())
    const fake = createFakeView()
    sidebar.resolveWebviewView(fake.view)
    sidebar.refresh()
    vi.advanceTimersByTime(RENDER_DELAY_MS)
    expect(fake.posts).toEqual([])
  })

  test("setActionContext subscribes to auth changes and refreshes", () => {
    const sidebar = createSidebar()
    const actionContext = readyContext([course()])
    const fake = createFakeView()
    sidebar.resolveWebviewView(fake.view)
    fake.send({ type: "ready" })
    fake.posts.length = 0
    sidebar.setActionContext(actionContext, createMockMemento())
    expect(actionContext.authState.subscribe).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(RENDER_DELAY_MS)
    expect(fake.posts.map((post) => post.type)).toEqual(["sidebarState"])
  })

  test("setActionContext on a degraded context still refreshes", () => {
    const sidebar = createSidebar()
    const ready = readyContext([])
    sidebar.setActionContext(
      { ...ready, startup: { kind: "degraded", failures: {} } },
      createMockMemento(),
    )
    expect(ready.authState.subscribe).toHaveBeenCalledTimes(1)
    const fake = createFakeView()
    sidebar.resolveWebviewView(fake.view)
    fake.send({ type: "ready" })
    expect(stateOf(fake.posts[0]).screen).toBeDefined()
  })

  describe("failure notices", () => {
    test("a failure becomes a notice with the headline and the error", () => {
      const { fake } = setupWithFailures()
      fail(COURSE_ID, "Could not submit.", new Error("boom"))
      const [notice] = lastNotices(fake)
      expect(notice?.text).toContain("Could not submit.")
      expect(notice?.text).toContain("Boom.")
    })

    test("the same operation on the same course replaces its earlier notice", () => {
      const { fake } = setupWithFailures()
      fail(COURSE_ID, "Could not submit.", new Error("one"))
      fail(COURSE_ID, "Could not submit.", new Error("two"))
      const notices = lastNotices(fake)
      expect(notices).toHaveLength(1)
      expect(notices[0]?.text).toContain("Two.")
    })

    test("a warning without an error shows the headline alone", () => {
      const { fake } = setupWithFailures()
      shownCourseHome.failureSink(COURSE_ID).show("Server is slow.", undefined, "warning")
      vi.advanceTimersByTime(RENDER_DELAY_MS)
      expect(lastNotices(fake).map((notice) => notice.text)).toEqual(["Server is slow."])
    })

    test("keeps only the three newest notices", () => {
      const { fake } = setupWithFailures()
      for (const headline of ["A.", "B.", "C.", "D."]) {
        fail(COURSE_ID, headline)
      }
      const texts = lastNotices(fake).map((notice) => notice.text)
      expect(texts).toHaveLength(3)
      expect(texts.join(" ")).not.toContain("A.")
      expect(texts.join(" ")).toContain("D.")
    })

    test("dismissFailure removes one notice by serial", () => {
      const { sidebar, fake } = setupWithFailures()
      fail(COURSE_ID, "A.")
      fail(COURSE_ID, "B.")
      const [first] = lastNotices(fake)
      sidebar.dismissFailure(first?.serial ?? -1)
      vi.advanceTimersByTime(RENDER_DELAY_MS)
      expect(lastNotices(fake).map((notice) => notice.text)).toEqual(["B."])
    })

    test("a cleared operation drops only its own notice", () => {
      const { fake } = setupWithFailures()
      fail(COURSE_ID, "A.")
      fail(COURSE_ID, "B.")
      shownCourseHome.failureSink(COURSE_ID).clear("A.")
      vi.advanceTimersByTime(RENDER_DELAY_MS)
      expect(lastNotices(fake).map((notice) => notice.text)).toEqual(["B."])
    })
  })

  describe("pickCourse", () => {
    test("persists the pick outside a course workspace", async () => {
      const sidebar = createSidebar()
      const memento = createMockMemento()
      sidebar.setActionContext(readyContext([course()]), memento)
      await sidebar.pickCourse(COURSE_ID)
      expect(memento.get("sidebarPickedCourse")).toEqual(COURSE_ID)
    })

    test("does not persist the pick inside a course workspace", async () => {
      const sidebar = createSidebar()
      const memento = createMockMemento()
      sidebar.setActionContext(readyContext([course()], { activeCourse: "mooc-python" }), memento)
      await sidebar.pickCourse(COURSE_ID)
      expect(memento.get("sidebarPickedCourse")).toBeUndefined()
    })

    test("a stored pick is shown after a reload", () => {
      const memento = createMockMemento()
      void memento.update("sidebarPickedCourse", OTHER_COURSE_ID)
      const sidebar = createSidebar()
      sidebar.setActionContext(readyContext([course(), course(OTHER_COURSE_RAW_ID)]), memento)
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)
      fake.send({ type: "ready" })
      expect(sidebar.shownCourse).toEqual(OTHER_COURSE_ID)
    })

    test("works before a memento is set", async () => {
      await expect(createSidebar().pickCourse(COURSE_ID)).resolves.toBeUndefined()
    })
  })

  describe("view lifecycle", () => {
    test("hiding the view makes it not ready until the new document says ready", () => {
      const sidebar = createSidebar()
      sidebar.setActionContext(readyContext([course()]), createMockMemento())
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)
      fake.send({ type: "ready" })
      fake.setVisible(false)
      expect(sidebar.isVisible).toBe(false)
      fake.posts.length = 0

      sidebar.refresh()
      vi.advanceTimersByTime(RENDER_DELAY_MS)
      expect(fake.posts).toEqual([])

      fake.setVisible(true)
      fake.send({ type: "ready" })
      expect(fake.posts.map((post) => post.type)).toEqual(["setPanel"])
    })

    test("shownCourseHome follows the view's visibility", () => {
      const sidebar = createSidebar()
      sidebar.setActionContext(readyContext([course()]), createMockMemento())
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)
      fake.send({ type: "ready" })
      expect(shownCourseHome.courseId).toEqual(sidebar.shownCourse)
      expect(shownCourseHome.courseId).toBeDefined()
      fake.setVisible(false)
      expect(shownCourseHome.courseId).toBeUndefined()
    })

    test("disposing the view forgets it", () => {
      const sidebar = createSidebar()
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)
      fake.disposeView()
      expect(sidebar.isVisible).toBe(false)
    })

    test("resolving a new view replaces the old one and its listeners", () => {
      const sidebar = createSidebar()
      const first = createFakeView()
      sidebar.resolveWebviewView(first.view)
      const second = createFakeView()
      sidebar.resolveWebviewView(second.view)
      first.disposeView()
      expect(sidebar.isVisible).toBe(true)
      second.send({ type: "ready" })
      expect(second.posts.map((post) => post.type)).toEqual(["setPanel"])
    })

    test("dispose stops pending renders", () => {
      const sidebar = createSidebar()
      sidebar.setActionContext(readyContext([course()]), createMockMemento())
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)
      fake.send({ type: "ready" })
      fake.posts.length = 0
      void sidebar.pickCourse(COURSE_ID)
      sidebar.dispose()
      vi.advanceTimersByTime(RENDER_DELAY_MS * 2)
      expect(fake.posts).toEqual([])
    })
  })

  describe("deadline tick", () => {
    test("renders again when the soonest deadline passes", () => {
      const sidebar = createSidebar()
      const soon = new Date(Date.now() + 10 * 60_000).toISOString()
      sidebar.setActionContext(
        readyContext([course(MOOC_COURSE_ID, { deadline: soon })]),
        createMockMemento(),
      )
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)
      fake.send({ type: "ready" })
      fake.posts.length = 0

      vi.advanceTimersByTime(59_000)
      expect(fake.posts).toEqual([])
      vi.advanceTimersByTime(1_100)
      expect(fake.posts.map((post) => post.type)).toEqual(["sidebarState"])
    })

    test("schedules nothing when no deadline lies ahead", () => {
      const sidebar = createSidebar()
      sidebar.setActionContext(readyContext([course()]), createMockMemento())
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)
      fake.send({ type: "ready" })
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe("reveal", () => {
    test("shows a resolved view without taking focus", async () => {
      const sidebar = createSidebar()
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)
      await sidebar.reveal()
      expect(fake.show).toHaveBeenCalledWith(true)
    })

    test("opens the container when no view is resolved", async () => {
      const execute = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
      await createSidebar().reveal()
      expect(execute).toHaveBeenCalledWith("workbench.view.extension.tmc")
    })

    test("focuses the view when asked, even if resolved", async () => {
      const execute = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
      const sidebar = createSidebar()
      sidebar.resolveWebviewView(createFakeView().view)
      await sidebar.reveal({ isFocused: true })
      expect(execute).toHaveBeenCalledWith(`${SIDEBAR_VIEW_ID}.focus`)
    })
  })

  describe("revealExercise", () => {
    const EXERCISE_ID = idOfMoocExercise("ex-1")

    test("posts the reveal once the render that shows the course has been posted", async () => {
      const { sidebar, fake } = readySidebar()

      const revealing = sidebar.revealExercise(COURSE_ID, EXERCISE_ID)
      await vi.advanceTimersByTimeAsync(RENDER_DELAY_MS)
      await revealing

      expect(fake.posts.map((post) => post.type)).toEqual(["sidebarRevealExercise"])
      expect(fake.posts[0]).toMatchObject({ exerciseId: EXERCISE_ID })
    })

    test("waits for a document that is not ready, then posts it with the first state", async () => {
      const sidebar = createSidebar()
      sidebar.setActionContext(readyContext([course()]), createMockMemento())
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)

      const revealing = sidebar.revealExercise(COURSE_ID, EXERCISE_ID)
      await vi.advanceTimersByTimeAsync(RENDER_DELAY_MS)
      await revealing
      expect(fake.posts).toEqual([])
      fake.send({ type: "ready" })

      expect(fake.posts.map((post) => post.type)).toEqual(["setPanel", "sidebarRevealExercise"])
    })

    test("posts a reveal once", async () => {
      const { sidebar, fake } = readySidebar()

      const revealing = sidebar.revealExercise(COURSE_ID, EXERCISE_ID)
      await vi.advanceTimersByTimeAsync(RENDER_DELAY_MS)
      await revealing
      sidebar.refresh()
      await vi.advanceTimersByTimeAsync(RENDER_DELAY_MS)

      expect(fake.posts.filter((post) => post.type === "sidebarRevealExercise")).toHaveLength(1)
    })
  })

  describe("setAllPartsOpen", () => {
    test("tells the document to open or close every part", () => {
      const sidebar = createSidebar()
      sidebar.setActionContext(readyContext([course()]), createMockMemento())
      const fake = createFakeView()
      sidebar.resolveWebviewView(fake.view)
      fake.send({ type: "ready" })
      fake.posts.length = 0

      sidebar.setAllPartsOpen(false)

      expect(fake.posts).toMatchObject([{ type: "sidebarPartsOpen", isOpen: false }])
    })
  })
})
