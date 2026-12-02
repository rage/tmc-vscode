import { Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type Dialog from "../../api/dialog"
import type { FractionProgress } from "../../api/dialog"
import { ActionProgress, FEEDBACK_DELAY_MS } from "../../ui/actionProgress"
import type { ActionFeedback, ActionRun, ActionScreen } from "../../ui/actionRegistry"
import { ActionRegistry } from "../../ui/actionRegistry"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"

const COURSE_ID = idOfMoocCourse("course")
const COURSE_HOME: ActionScreen = { kind: "courseHome", courseId: COURSE_ID }

/** Native progress the renderer opened, with what it reported and whether it was closed. */
interface ShownNotification {
  title: string
  location: unknown
  cancellable: boolean
  reports: FractionProgress[]
  isClosed: boolean
  cancel: () => void
}

suite("ActionProgress", function () {
  let registry: ActionRegistry
  let shown: ShownNotification[]
  let isCourseHomeVisible: boolean
  let screensChanged: vscode.EventEmitter<void>
  let notifications: ActionProgress

  beforeEach(function () {
    vi.useFakeTimers()
    registry = new ActionRegistry()
    shown = []
    isCourseHomeVisible = false
    screensChanged = new vscode.EventEmitter<void>()
    const dialog = {
      progressNotification: vi.fn(
        async (
          title: string,
          task: (
            progress: vscode.Progress<FractionProgress>,
            token: vscode.CancellationToken,
          ) => Promise<unknown>,
          options: { location: unknown; cancellable: boolean },
        ) => {
          const cancellation = new vscode.CancellationTokenSource()
          const notification: ShownNotification = {
            title,
            location: options.location,
            cancellable: options.cancellable,
            reports: [],
            isClosed: false,
            cancel: () => cancellation.cancel(),
          }
          shown.push(notification)
          await task({ report: (value) => notification.reports.push(value) }, cancellation.token)
          notification.isClosed = true
        },
      ),
    } as unknown as Dialog
    notifications = new ActionProgress(dialog, registry)
    notifications.watchScreens({
      isCourseHomeVisible: () => isCourseHomeVisible,
      isResultsVisible: () => false,
      isCoursesViewVisible: () => false,
      onDidChange: screensChanged.event,
    })
  })

  afterEach(function () {
    notifications.dispose()
    vi.useRealTimers()
  })

  /** Starts an action that runs until `finish` is called. */
  function startJob(options: {
    label: string
    screen?: ActionScreen
    feedback?: ActionFeedback
    isCancellable?: boolean
  }): {
    job: ActionRun
    finish: () => Promise<void>
  } {
    const done = Promise.withResolvers<void>()
    let started: ActionRun | undefined
    const running = registry.start(
      {
        key: options.label,
        label: options.label,
        feedback:
          options.feedback ??
          (options.screen ? { kind: "screen", screen: options.screen } : { kind: "statusBar" }),
        whenRunning: "reject",
        isCancellable: options.isCancellable ?? false,
      },
      async (job) => {
        started = job
        await Promise.race([
          done.promise,
          new Promise((resolve) => {
            job.signal.addEventListener("abort", resolve)
          }),
        ])
        return Ok.EMPTY
      },
    )
    if (!started) {
      throw new Error("the job did not start")
    }
    return {
      job: started,
      finish: async () => {
        done.resolve()
        await running
        await vi.advanceTimersByTimeAsync(0)
      },
    }
  }

  const UPDATE = { label: "Updating 2 exercises", screen: COURSE_HOME }

  test("notifies a long job's progress once its screen has been out of sight a moment", async function () {
    const { job, finish } = startJob(UPDATE)
    await vi.advanceTimersByTimeAsync(500)
    expect(shown).toEqual([])

    await vi.advanceTimersByTimeAsync(500)
    job.report(0.5)
    await finish()

    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ title: "Updating 2 exercises", isClosed: true })
    expect(shown[0]?.reports.at(-1)).toEqual({ message: "Updating 2 exercises", fraction: 0.5 })
  })

  test("notifies nothing of a job that ends within that moment", async function () {
    const { finish } = startJob(UPDATE)
    await vi.advanceTimersByTimeAsync(500)
    await finish()
    await vi.advanceTimersByTimeAsync(1000)

    expect(shown).toEqual([])
  })

  test("leaves a status bar action to the status bar", async function () {
    const { finish } = startJob({ label: "Refreshing courses", feedback: { kind: "background" } })
    await vi.advanceTimersByTimeAsync(1000)
    await finish()

    expect(shown).toEqual([])
  })

  test("keeps quiet while the screen showing the job is in sight", async function () {
    isCourseHomeVisible = true
    const { finish } = startJob(UPDATE)
    await vi.advanceTimersByTimeAsync(1000)
    await finish()

    expect(shown).toEqual([])
  })

  test("takes the notification away when the screen comes back, and shows it when it goes", async function () {
    const { finish } = startJob(UPDATE)
    await vi.advanceTimersByTimeAsync(1000)

    isCourseHomeVisible = true
    screensChanged.fire()
    await vi.advanceTimersByTimeAsync(0)
    expect(shown.map((notification) => notification.isClosed)).toEqual([true])

    isCourseHomeVisible = false
    screensChanged.fire()
    await vi.advanceTimersByTimeAsync(1000)
    expect(shown.map((notification) => notification.isClosed)).toEqual([true, false])
    await finish()
  })

  test("follows a job's new label", async function () {
    const exerciseId = idOfMoocExercise("loops")
    const exerciseUri = vscode.Uri.file("/exercises/loops")
    const { job, finish } = startJob({
      label: "Submitting loops",
      screen: { kind: "results", exerciseId, exerciseUri },
    })
    await vi.advanceTimersByTimeAsync(1000)

    job.relabel("Waiting for grading of loops")
    await finish()

    expect(shown[0]?.reports.at(-1)?.message).toBe("Waiting for grading of loops")
  })

  test("shows a notification action's progress once it has run a moment", async function () {
    const { finish } = startJob({ label: "Logging out", feedback: { kind: "notification" } })
    await vi.advanceTimersByTimeAsync(FEEDBACK_DELAY_MS - 1)
    expect(shown).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    await finish()

    expect(shown).toMatchObject([{ title: "Logging out", isClosed: true }])
  })

  test("draws a view action on the view's progress bar", async function () {
    const { finish } = startJob({
      label: "Fetching",
      feedback: { kind: "view", viewId: "tmcView" },
    })
    await vi.advanceTimersByTimeAsync(FEEDBACK_DELAY_MS)
    await finish()

    expect(shown).toMatchObject([{ location: { viewId: "tmcView" } }])
  })

  test("keeps native progress out of the way while the action asks something", async function () {
    const question = Promise.withResolvers<boolean>()
    const { job, finish } = startJob({ label: "Resetting", feedback: { kind: "notification" } })
    const asked = job.ask(question.promise)
    await vi.advanceTimersByTimeAsync(FEEDBACK_DELAY_MS)
    expect(shown).toEqual([])

    question.resolve(true)
    await asked
    await vi.advanceTimersByTimeAsync(FEEDBACK_DELAY_MS)
    expect(shown).toHaveLength(1)
    await finish()
  })

  test("cancels a cancellable action from its notification", async function () {
    const { finish } = startJob({
      label: "Downloading",
      feedback: { kind: "notification" },
      isCancellable: true,
    })
    await vi.advanceTimersByTimeAsync(FEEDBACK_DELAY_MS)

    shown[0]?.cancel()
    await vi.advanceTimersByTimeAsync(0)

    expect(shown).toMatchObject([{ cancellable: true, isClosed: true }])
    expect(registry.running).toEqual([])
    await finish()
  })
})
