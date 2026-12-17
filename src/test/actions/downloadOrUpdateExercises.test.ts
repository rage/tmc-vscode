import { first, last, uniq } from "lodash"
import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"
import { onTestFinished, vi } from "vitest"
import * as vscode from "vscode"

import type { MoocDownloadFailure } from "../../../shared/langsSchema"
import type { ExerciseStatus } from "../../../shared/lib"
import { ActionKeys, ExerciseIdentifier } from "../../../shared/lib"
import { downloadOrUpdateExercises, findKeptCopy } from "../../actions"
import type { ReadyActionContext } from "../../actions/types"
import type Dialog from "../../api/dialog"
import type Langs from "../../api/langs"
import type {
  ClosedChapterOfExercise,
  ExerciseDownload,
  ExerciseDownloadProgress,
  ExerciseDownloads,
} from "../../api/langs"
import type { Warned } from "../../api/withOperation"
import type Settings from "../../config/settings"
import * as errors from "../../errors"
import {
  BottleneckError,
  ChapterLockedError,
  CourseAccessLostError,
  InvalidTokenError,
} from "../../errors"
import type { RunningAction } from "../../ui/actionRegistry"
import { actionRegistry } from "../../ui/actionRegistry"
import { downloadFailures } from "../../ui/downloadFailures"
import {
  moocCourseExercise,
  moocLocalCourse,
  tmcCourseExercise,
  tmcLocalCourse,
} from "../fixtures/courses"
import { idOfMoocExercise, idOfTmcCourse, idOfTmcExercise } from "../fixtures/identifiers"
import { createMockActionContext, createMockAuthState } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"
import type { SettingsMockValues } from "../mocks/settings"
import { createSettingsMock } from "../mocks/settings"
import type { TMCMockValues } from "../mocks/tmc"
import { createTMCMock } from "../mocks/tmc"
import { exerciseLookupOver } from "../mocks/userdata"
import { makeTmpDirs } from "../utils"

const helloWorld: ExerciseDownload = {
  id: idOfTmcExercise(1),
  path: "/tmc/vscode/test-python-course/hello_world",
}

const otherWorld: ExerciseDownload = {
  id: idOfTmcExercise(2),
  path: "/tmc/vscode/test-python-course/other_world",
}

// Fixed id shared by all tests, since they all operate within a single course.
const TEST_COURSE_ID = idOfTmcCourse(0)

const storedCourse = tmcLocalCourse({
  id: 0,
  exercises: [
    tmcCourseExercise({ id: 1, name: "hello_world" }),
    tmcCourseExercise({ id: 2, name: "other_world" }),
  ],
  availablePoints: 2,
})

const createDownloadResult = (
  downloaded: ExerciseDownload[],
  skipped: ExerciseDownload[],
  failed: [ExerciseDownload, string[], MoocDownloadFailure?][] = [],
  closedChapters: ClosedChapterOfExercise[] = [],
): Result<ExerciseDownloads, Error> =>
  Ok({
    downloaded,
    failed: failed.map(([download, reasons, failure]) => [download, reasons, failure ?? "other"]),
    skipped,
    closedChapters,
  })

/** What a fake download is handed: every id it was asked for, whichever backend. */
type FakeDownload = (
  ids: ExerciseIdentifier[],
  onDownloaded: (progress: ExerciseDownloadProgress) => void,
  onInterruptHandle?: (interrupt: () => void) => void,
) => Promise<Result<ExerciseDownloads, Error>>

/** Routes both of `langs`' backend downloads to `download`. */
function fakeDownloads(langs: Langs, download: FakeDownload): void {
  langs.downloadTmcExercises = vi.fn<Langs["downloadTmcExercises"]>(
    async (ids, _template, onDownloaded, onHandle) =>
      download(
        ids.map((id) => idOfTmcExercise(id)),
        onDownloaded,
        onHandle,
      ),
  )
  langs.downloadMoocExercises = vi.fn<Langs["downloadMoocExercises"]>(
    async (ids, _courseId, onDownloaded, onHandle) =>
      download(
        ids.map((id) => idOfMoocExercise(id)),
        onDownloaded,
        onHandle,
      ),
  )
}

suite("downloadOrUpdateExercises action", function () {
  let dialogMock: Dialog
  let settingsMock: Settings
  let settingsMockValues: SettingsMockValues
  let tmcMock: Langs
  let tmcMockValues: TMCMockValues
  let recorded: [ExerciseIdentifier, ExerciseStatus][][]
  let subscriptions: vscode.Disposable[]

  const actionContext = (): ReadyActionContext => ({
    ...createMockActionContext({
      startup: {
        langs: tmcMock,
        userData: {
          getCourses: () => [storedCourse],
          getCourse: () => Ok(storedCourse),
          getExercise: exerciseLookupOver([storedCourse]),
        } as never,
      },
    }),
    dialog: dialogMock,
    settings: settingsMock,
  })

  beforeEach(function () {
    ;[dialogMock] = createDialogMock()
    ;[settingsMock, settingsMockValues] = createSettingsMock()
    ;[tmcMock, tmcMockValues] = createTMCMock()
    recorded = []
    const snapshot = (): void => {
      recorded.push(WATCHED_IDS.map((id) => [id, shownStatus(id)]))
    }
    subscriptions = [actionRegistry.onDidChange(snapshot), downloadFailures.onDidChange(snapshot)]
  })

  afterEach(function () {
    subscriptions.forEach((subscription) => subscription.dispose())
    vi.restoreAllMocks()
    downloadFailures.clear()
  })

  test("should return empty results if no exercises are given", async function () {
    const result = await downloadResults(actionContext(), [], TEST_COURSE_ID)
    expect(result.successful.length).toBe(0)
    expect(result.failed.length).toBe(0)
  })

  test("refuses the exercises of a course its backend refused, downloading the rest", async function () {
    const lostCourse = tmcLocalCourse({
      id: 7,
      title: "Lost Course",
      exercises: [tmcCourseExercise({ id: 70, name: "lost_one" })],
      accessLoss: { reason: "notFound", checkedAt: 0 },
    })
    tmcMockValues.downloadTmcExercises = createDownloadResult([helloWorld], [])
    const context: ReadyActionContext = {
      ...actionContext(),
      startup: {
        ...actionContext().startup,
        userData: {
          getCourses: () => [storedCourse, lostCourse],
          getCourse: () => Ok(storedCourse),
          getExercise: exerciseLookupOver([storedCourse, lostCourse]),
        } as never,
      },
    }

    const result = (
      await downloadOrUpdateExercises(context, [idOfTmcExercise(1), idOfTmcExercise(70)])
    ).unwrap()

    expect(vi.mocked(tmcMock.downloadTmcExercises).mock.calls[0]?.[0]).toEqual([1])
    expect(result.successful).toEqual([idOfTmcExercise(1)])
    expect(result.failed).toEqual([idOfTmcExercise(70)])
    expect(result.failureCause).toBeInstanceOf(CourseAccessLostError)
    expect(result.warnings.map((w) => w.headline)).toEqual([
      "Lost Course no longer exists, so its exercises cannot be downloaded.",
    ])
  })

  test("refuses the exercises of a chapter the student has not unlocked, downloading the rest", async function () {
    const lockedCourse = moocLocalCourse({
      exercises: [
        moocCourseExercise({
          id: "locked-one",
          name: "locked_one",
          chapter: { name: "Loops", number: 2, lockingStatus: "NotUnlockedYet" },
        }),
      ],
    })
    tmcMockValues.downloadTmcExercises = createDownloadResult([helloWorld], [])
    const context: ReadyActionContext = {
      ...actionContext(),
      startup: {
        ...actionContext().startup,
        userData: {
          getCourses: () => [storedCourse, lockedCourse],
          getCourse: () => Ok(storedCourse),
          getExercise: exerciseLookupOver([storedCourse, lockedCourse]),
        } as never,
      },
    }

    const result = (
      await downloadOrUpdateExercises(context, [idOfTmcExercise(1), idOfMoocExercise("locked-one")])
    ).unwrap()

    expect(vi.mocked(tmcMock.downloadMoocExercises)).not.toHaveBeenCalled()
    expect(result.successful).toEqual([idOfTmcExercise(1)])
    expect(result.failed).toEqual([idOfMoocExercise("locked-one")])
    expect(result.failureCause).toBeInstanceOf(ChapterLockedError)
    expect(result.warnings.map((w) => w.headline)).toEqual([
      'The chapter "Loops" has not unlocked yet, so its exercises cannot be downloaded.',
    ])
  })

  test("shows a requested download in a cancellable notification, an automatic one in the status bar", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([helloWorld], [])
    const seen = new Set<RunningAction>()
    const subscription = actionRegistry.onDidChange(() =>
      actionRegistry.running.forEach((action) => seen.add(action)),
    )
    onTestFinished(() => subscription.dispose())

    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)
    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID, {
      isUnrequested: true,
    })

    expect(
      [...seen].map(({ label, feedback, isCancellable }) => [label, feedback.kind, isCancellable]),
    ).toEqual([
      ["Downloading hello_world", "notification", true],
      ["Downloading hello_world", "background", false],
    ])
  })

  test("shows a course home's update there, and in a notification while it is hidden", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([helloWorld], [])
    const seen: RunningAction[] = []
    const subscription = actionRegistry.onDidChange(() => seen.push(...actionRegistry.running))
    onTestFinished(() => subscription.dispose())

    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID, {
      isUpdate: true,
      progressPlace: "coursesView",
    })

    expect(seen[0]).toMatchObject({
      label: "Updating hello_world",
      feedback: { kind: "screen", screen: { kind: "courseHome", courseId: TEST_COURSE_ID } },
    })
  })

  test("an update holds its exercise until it ends, so a second one cannot start meanwhile", async function () {
    const heldAfterDownload: (string | undefined)[] = []
    fakeDownloads(tmcMock, async (_ids, onDownloaded) => {
      onDownloaded({ id: helloWorld.id, fraction: 1 })
      heldAfterDownload.push(actionRegistry.operationOn(helloWorld.id))
      return createDownloadResult([helloWorld], [])
    })

    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID, {
      isUpdate: true,
    })
    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)

    expect(heldAfterDownload).toEqual(["downloading", undefined])
    expect(actionRegistry.operationOn(helloWorld.id)).toBeUndefined()
  })

  test("says a failed update failed to update", async function () {
    tmcMockValues.downloadTmcExercises = Err(new Error("boom"))

    const result = await downloadOrUpdateExercises(
      actionContext(),
      [idOfTmcExercise(1)],
      TEST_COURSE_ID,
      { isUpdate: true },
    )

    expect(result.unwrap().warnings[0]?.headline).toBe("Could not update the exercise hello_world.")
  })

  test("leaves an automatic update's failed exercises to its caller, with their cause", async function () {
    const error = new Error("boom")
    tmcMockValues.downloadTmcExercises = Err(error)

    const result = await downloadOrUpdateExercises(
      actionContext(),
      [idOfTmcExercise(1)],
      TEST_COURSE_ID,
      { isUpdate: true, isUnrequested: true },
    )

    expect(result.unwrap()).toMatchObject({ warnings: [], failureCause: error })
  })

  test("says in plain words that an exercise package is broken, and logs tmc-langs' reason", async function () {
    const reason = "No project directory found in archive"
    tmcMockValues.downloadTmcExercises = createDownloadResult(
      [],
      [],
      [[helloWorld, [reason], "extract-failed"]],
    )

    const result = await downloadResults(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)

    const [warning] = result.warnings
    expect(errors.presentationFor(warning?.error ?? new Error()).message).toBe(
      "This exercise is broken on the server. Tell the course staff.",
    )
    expect(warning?.error).toMatchObject({ details: reason })
  })

  test("blames the server, not the package, for a server error, and logs tmc-langs' reason", async function () {
    const reason =
      "500 Internal Server Error from http://localhost:4001/mooc-archives/hello.tar.zst: fault"
    tmcMockValues.downloadTmcExercises = createDownloadResult(
      [],
      [],
      [[helloWorld, [reason], "server-error"]],
    )

    const result = await downloadResults(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)

    const [warning] = result.warnings
    expect(errors.presentationFor(warning?.error ?? new Error()).message).toBe(
      "The server ran into a problem. Try again later.",
    )
    expect(warning?.error).toMatchObject({ details: reason })
  })

  test("says when the chapter of an exercise not open yet opens", async function () {
    // jest-mock-vscode ships no `env` namespace.
    const vscodeModule: object = vscode
    Object.defineProperty(vscodeModule, "env", { value: { language: "en" }, configurable: true })
    const reason = "Exercise e1 is in a chapter that has not opened yet"
    tmcMockValues.downloadMoocExercises = createDownloadResult(
      [],
      [],
      [[{ id: idOfMoocExercise("e1"), path: "/mooc/e1" }, [reason], "closed-chapter"]],
      [{ id: idOfMoocExercise("e1"), name: "Loops", opensAt: "2030-01-01T00:00:00Z" }],
    )

    const result = await downloadResults(actionContext(), [idOfMoocExercise("e1")], TEST_COURSE_ID)

    const [warning] = result.warnings
    expect(warning?.error).toBeInstanceOf(errors.ChapterNotOpenError)
    expect(warning?.error?.message).toMatch(
      /^The chapter "Loops" has not opened yet\. Its exercises can be downloaded once it opens on .*2030/,
    )
    expect(warning?.error).toMatchObject({ details: reason })
  })

  test("words a closed chapter the CLI gave no details of as not open yet", async function () {
    tmcMockValues.downloadMoocExercises = createDownloadResult(
      [],
      [],
      [[{ id: idOfMoocExercise("e1"), path: "/mooc/e1" }, ["closed"], "closed-chapter"]],
    )

    const result = await downloadResults(actionContext(), [idOfMoocExercise("e1")], TEST_COURSE_ID)

    const [warning] = result.warnings
    expect(warning?.error?.message).not.toContain("The chapter")
    expect(warning?.error).toMatchObject({ details: "closed" })
  })

  test.each([
    [["browser-only"], "This exercise cannot be done in VS Code"],
    [["browser-only", "several-editor-tasks"], "These exercises are done on the course page"],
    [["server-error"], "The server ran into a problem"],
    [["connection-error"], "Could not reach the server"],
    [["not-found"], "This exercise is no longer in the course"],
  ] as const)(
    "words mooc failures %j as presentationFor words their CLI kind",
    async function (kinds, sentence) {
      tmcMockValues.downloadMoocExercises = createDownloadResult(
        [],
        [],
        kinds.map((kind, i) => [
          { id: idOfMoocExercise(`e${i}`), path: `/mooc/e${i}` },
          [`failed: ${kind}`],
          kind,
        ]),
      )

      const result = await downloadResults(
        actionContext(),
        kinds.map((_kind, i) => idOfMoocExercise(`e${i}`)),
        TEST_COURSE_ID,
      )

      const [warning] = result.warnings
      expect(errors.presentationFor(warning?.error ?? new Error()).message).toContain(sentence)
    },
  )

  test("should not call TMC-langs if no exercises are given", async function () {
    await downloadOrUpdateExercises(actionContext(), [], TEST_COURSE_ID)
    expect(tmcMock.downloadTmcExercises).not.toHaveBeenCalled()
    expect(tmcMock.downloadMoocExercises).not.toHaveBeenCalled()
  })

  test("should mark exercises as failed (without erroring) if TMC-langs fails", async function () {
    const error = new Error("boom")
    tmcMockValues.downloadTmcExercises = Err(error)
    const result = await downloadResults(
      actionContext(),
      [idOfTmcExercise(1), idOfTmcExercise(2)],
      TEST_COURSE_ID,
    )
    expect(result.successful).toEqual([])
    expect(result.failed).toEqual([idOfTmcExercise(1), idOfTmcExercise(2)])
    expect(result.warnings).toEqual([
      {
        headline: "Could not download 2 exercises: hello_world, other_world.",
        error: error,
        failedExercises: [idOfTmcExercise(1), idOfTmcExercise(2)],
      },
    ])
  })

  test("reports every failed exercise in one notification, by name", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult(
      [],
      [],
      [
        [helloWorld, ["checksum mismatch"]],
        [otherWorld, ["checksum mismatch"]],
      ],
    )

    const result = await downloadResults(
      actionContext(),
      [idOfTmcExercise(1), idOfTmcExercise(2)],
      TEST_COURSE_ID,
    )

    expect(result.warnings).toEqual([
      {
        headline: "Could not download 2 exercises: hello_world, other_world.",
        error: expect.objectContaining({
          message: "Some exercises could not be downloaded. Try again.",
          details: "checksum mismatch",
        }),
        failedExercises: [idOfTmcExercise(1), idOfTmcExercise(2)],
      },
    ])
  })

  test("names the backend failure that has a remedy when both backends fail", async function () {
    const tmcError = new Error("tmc is down")
    const moocError = new InvalidTokenError("401 unauthorized")
    tmcMockValues.downloadTmcExercises = Err(tmcError)
    tmcMockValues.downloadMoocExercises = Err(moocError)
    vi.spyOn(errors, "presentationFor").mockImplementation((error) => ({
      message: error.message,
      actions: error === moocError ? [{ label: "Log In", command: "tmc.showMoocLogin" }] : [],
    }))

    const result = await downloadResults(
      actionContext(),
      [idOfTmcExercise(1), idOfMoocExercise("mooc-exercise")],
      TEST_COURSE_ID,
    )

    expect(result.warnings).toEqual([
      {
        headline: "Could not download 2 exercises: hello_world, mooc-exercise.",
        error: moocError,
        failedExercises: [idOfTmcExercise(1), idOfMoocExercise("mooc-exercise")],
      },
    ])
  })

  test("claims a whole download at once", async function () {
    const ids = Array.from({ length: 50 }, (_, index) => idOfTmcExercise(index + 1))
    const claimedAtFirstChange: boolean[] = []
    const subscription = actionRegistry.onDidChange(() => {
      if (claimedAtFirstChange.length === 0) {
        claimedAtFirstChange.push(
          ids.every((id) => actionRegistry.operationOn(id) === "downloading"),
        )
      }
    })

    await downloadOrUpdateExercises(actionContext(), ids, TEST_COURSE_ID)
    subscription.dispose()

    expect(claimedAtFirstChange).toEqual([true])
  })

  test("marks a running download for a view drawn meanwhile, and clears it after", async function () {
    let duringDownload: unknown
    fakeDownloads(tmcMock, async () => {
      duringDownload = actionRegistry.operationOn(idOfTmcExercise(1)) === "downloading"
      return createDownloadResult([helloWorld], [])
    })

    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)

    expect(duringDownload).toBe(true)
    expect(actionRegistry.operationOn(idOfTmcExercise(1)) === "downloading").toBe(false)
  })

  test("refuses to download an exercise already downloading, without calling tmc-langs", async function () {
    const release = Promise.withResolvers<void>()
    fakeDownloads(tmcMock, async () => {
      await release.promise
      return createDownloadResult([helloWorld], [])
    })
    const running = downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)

    const second = await downloadOrUpdateExercises(
      actionContext(),
      [idOfTmcExercise(2), idOfTmcExercise(1)],
      TEST_COURSE_ID,
    )
    release.resolve()
    await running

    expect(second.err && second.val).toBeInstanceOf(BottleneckError)
    expect(tmcMock.downloadTmcExercises).toHaveBeenCalledOnce()
    expect(actionRegistry.operationOn(idOfTmcExercise(2)) === "downloading").toBe(false)
  })

  test("should return ids of successful downloads", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([helloWorld, otherWorld], [])
    const result = await downloadResults(
      actionContext(),
      [idOfTmcExercise(1), idOfTmcExercise(2)],
      TEST_COURSE_ID,
    )
    expect(result.successful).toEqual([idOfTmcExercise(1), idOfTmcExercise(2)])
  })

  test("should return ids of skipped downloads as successful", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([], [helloWorld, otherWorld])
    const result = await downloadResults(
      actionContext(),
      [idOfTmcExercise(1), idOfTmcExercise(2)],
      TEST_COURSE_ID,
    )
    expect(result.successful).toEqual([idOfTmcExercise(1), idOfTmcExercise(2)])
  })

  test("should combine successful and skipped downloads", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([helloWorld], [otherWorld])
    const result = await downloadResults(
      actionContext(),
      [idOfTmcExercise(1), idOfTmcExercise(2)],
      TEST_COURSE_ID,
    )
    expect(result.successful).toEqual([idOfTmcExercise(1), idOfTmcExercise(2)])
  })

  test("should return ids of failed downloads", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult(
      [],
      [],
      [
        [helloWorld, [""]],
        [otherWorld, [""]],
      ],
    )
    const result = await downloadResults(
      actionContext(),
      [idOfTmcExercise(1), idOfTmcExercise(2)],
      TEST_COURSE_ID,
    )
    expect(result.failed).toEqual([idOfTmcExercise(1), idOfTmcExercise(2)])
  })

  test("should handle mooc download results keyed by exercise id", async function () {
    // The bulk mooc download keys results by the requested exercise id (not the
    // editor task id), so the status must land on the exercise the user asked for.
    const moocExerciseId = "exercise-uuid-1"
    tmcMockValues.downloadMoocExercises = createDownloadResult(
      [{ id: idOfMoocExercise(moocExerciseId), path: "/mooc/ex" }],
      [],
    )
    const result = await downloadResults(
      actionContext(),
      [idOfMoocExercise(moocExerciseId)],
      TEST_COURSE_ID,
    )
    expect(result.successful).toEqual([idOfMoocExercise(moocExerciseId)])
    expect(result.failed).toEqual([])
  })

  test("should report failed mooc downloads by exercise id", async function () {
    const moocExerciseId = "exercise-uuid-2"
    tmcMockValues.downloadMoocExercises = createDownloadResult(
      [],
      [],
      [[{ id: idOfMoocExercise(moocExerciseId), path: "/mooc/ex" }, ["boom"]]],
    )
    const result = await downloadResults(
      actionContext(),
      [idOfMoocExercise(moocExerciseId)],
      TEST_COURSE_ID,
    )
    expect(result.failed).toEqual([idOfMoocExercise(moocExerciseId)])
    expect(result.successful).toEqual([])
  })

  test("should report a permanent mooc auth failure and leave its exercises failed", async function () {
    // The CLI fails the whole mooc batch on a permanent auth failure, so it arrives
    // as an ordinary leg error.
    const downloadedId = "exercise-uuid-3"
    const undownloadedId = "exercise-uuid-4"
    const moocError = new InvalidTokenError("401 unauthorized")
    tmcMockValues.downloadMoocExercises = Err(moocError)

    const result = await downloadResults(
      actionContext(),
      [idOfMoocExercise(downloadedId), idOfMoocExercise(undownloadedId)],
      TEST_COURSE_ID,
    )

    expect(result.warnings).toEqual([
      {
        headline: "Could not download 2 exercises: exercise-uuid-3, exercise-uuid-4.",
        error: moocError,
        failedExercises: [idOfMoocExercise(downloadedId), idOfMoocExercise(undownloadedId)],
      },
    ])
    expect(result.successful).toEqual([])
    expect(result.failed).toEqual([
      idOfMoocExercise(downloadedId),
      idOfMoocExercise(undownloadedId),
    ])
  })

  test("leaves the exercises of a download refused for a login after a Log Out not failed", async function () {
    const exerciseId = "exercise-uuid-7"
    tmcMockValues.downloadMoocExercises = Err(new InvalidTokenError("not logged in"))
    const loggedOut = { ...actionContext(), authState: createMockAuthState(false) }

    const result = await downloadResults(loggedOut, [idOfMoocExercise(exerciseId)], TEST_COURSE_ID)

    expect(result.failed).toEqual([idOfMoocExercise(exerciseId)])
    expect(downloadFailures.has(idOfMoocExercise(exerciseId))).toBe(false)
  })

  test("should keep an already-downloaded exercise closed when the mooc leg errors", async function () {
    // An exercise that finished before the batch failed was already live-reported
    // as "closed" via the progress callback; it must stay closed in the final
    // broadcast even though the leg as a whole failed.
    const closedId = "exercise-uuid-5"
    const undownloadedId = "exercise-uuid-6"
    fakeDownloads(tmcMock, async (_ids, onDownloaded) => {
      onDownloaded({ id: idOfMoocExercise(closedId), fraction: 1 })
      return Err(new InvalidTokenError("401 unauthorized"))
    })

    await downloadOrUpdateExercises(
      actionContext(),
      [idOfMoocExercise(closedId), idOfMoocExercise(undownloadedId)],
      TEST_COURSE_ID,
    )
    // The last status for each id reflects the final broadcast.
    expect(recordedStatuses(recorded, closedId).at(-1)).toBe("closed")
    expect(recordedStatuses(recorded, undownloadedId).at(-1)).toBe("downloadFailed")
  })

  test("should download template if downloadOldSubmission setting is off", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([helloWorld], [])
    settingsMockValues.downloadOldSubmission = false
    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)
    expect(tmcMock.downloadTmcExercises).toHaveBeenCalledWith(
      [1],
      true,
      expect.any(Function),
      expect.any(Function),
    )
  })

  test("should not necessarily download template if downloadOldSubmission setting is on", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([helloWorld], [])
    settingsMockValues.downloadOldSubmission = true
    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)
    expect(tmcMock.downloadTmcExercises).toHaveBeenCalledWith(
      [1],
      false,
      expect.any(Function),
      expect.any(Function),
    )
  })

  test("remembers a new exercise's downloaded files as kept, but not an update's", async function () {
    const root = makeTmpDirs({ "src/main.py": "template" })
    const download: ExerciseDownload = { id: idOfTmcExercise(99), path: root }
    tmcMockValues.downloadTmcExercises = createDownloadResult([download], [])
    tmcMock.getStudentFilePaths = vi.fn<Langs["getStudentFilePaths"]>(async () => Ok(["src"]))
    const context = actionContext()
    const exercise = { id: download.id, uri: vscode.Uri.file(root) }

    await downloadOrUpdateExercises(context, [download.id], TEST_COURSE_ID, { isUpdate: true })
    expect(await findKeptCopy(context, exercise)).toBeUndefined()

    await downloadOrUpdateExercises(context, [download.id], TEST_COURSE_ID)
    expect(await findKeptCopy(context, exercise)).toBe("download")
  })

  suite("with downloadOldSubmission on, a mooc exercise", function () {
    const freshId = "11111111-1111-4111-8111-111111111111"
    const fresh: ExerciseDownload = { id: idOfMoocExercise(freshId), path: "/mooc/fresh" }

    beforeEach(function () {
      settingsMockValues.downloadOldSubmission = true
      tmcMockValues.downloadMoocExercises = createDownloadResult([fresh], [])
      tmcMock.getOldSubmissions = vi.fn<Langs["getOldSubmissions"]>(async () =>
        Ok({
          kind: "mooc",
          data: {
            exerciseId: freshId,
            submissions: [
              { id: "latest", kind: "submission" },
              { id: "older", kind: "submission" },
            ] as never,
          },
        }),
      )
      tmcMock.restoreSubmission = vi.fn<Langs["restoreSubmission"]>(async () => Ok("restored"))
    })

    test("downloaded for the first time gets its latest submission", async function () {
      const result = await downloadResults(actionContext(), [fresh.id], TEST_COURSE_ID)

      expect(tmcMock.restoreSubmission).toHaveBeenCalledWith(
        { kind: "mooc", data: { exerciseId: freshId, submissionId: "latest" } },
        "/mooc/fresh",
        false,
      )
      expect(result.warnings).toEqual([])
    })

    test("gets its newest graded submission, not a newer backup or paste", async function () {
      tmcMock.getOldSubmissions = vi.fn<Langs["getOldSubmissions"]>(async () =>
        Ok({
          kind: "mooc",
          data: {
            exerciseId: freshId,
            submissions: [
              { id: "backup", kind: "backup" },
              { id: "paste", kind: "paste" },
              { id: "graded", kind: "submission" },
            ] as never,
          },
        }),
      )

      await downloadOrUpdateExercises(actionContext(), [fresh.id], TEST_COURSE_ID)

      expect(tmcMock.restoreSubmission).toHaveBeenCalledExactlyOnceWith(
        { kind: "mooc", data: { exerciseId: freshId, submissionId: "graded" } },
        "/mooc/fresh",
        false,
      )
    })

    test("keeps the progress moving while restoring, under its own label", async function () {
      const secondId = "22222222-2222-4222-8222-222222222222"
      const second: ExerciseDownload = { id: idOfMoocExercise(secondId), path: "/mooc/second" }
      fakeDownloads(tmcMock, async (_ids, onDownloaded) => {
        onDownloaded({ id: fresh.id, fraction: 0.5 })
        onDownloaded({ id: second.id, fraction: 1 })
        return createDownloadResult([fresh, second], [])
      })
      const seen: { label: string; fraction: number | undefined }[] = []
      const subscription = actionRegistry.onDidChange(() =>
        actionRegistry.running.forEach(({ label, fraction }) => seen.push({ label, fraction })),
      )
      onTestFinished(() => subscription.dispose())

      await downloadOrUpdateExercises(actionContext(), [fresh.id, second.id], TEST_COURSE_ID)

      const fractions = uniq(seen.map(({ fraction }) => fraction).filter((f) => f !== undefined))
      expect(fractions).toEqual([0.25, 0.5, 0.75, 1])
      expect(seen.map(({ label }) => label)).toContain(
        "Restoring your latest submissions of 2 exercises",
      )
    })

    test("looks up the submissions of several exercises at once", async function () {
      const secondId = "22222222-2222-4222-8222-222222222222"
      const second: ExerciseDownload = { id: idOfMoocExercise(secondId), path: "/mooc/second" }
      tmcMockValues.downloadMoocExercises = createDownloadResult([fresh, second], [])
      const { promise: released, resolve: release } = Promise.withResolvers<void>()
      tmcMock.getOldSubmissions = vi.fn<Langs["getOldSubmissions"]>(async () => {
        await released
        return Ok({ kind: "mooc", data: { exerciseId: freshId, submissions: [] } })
      })

      const downloading = downloadOrUpdateExercises(
        actionContext(),
        [fresh.id, second.id],
        TEST_COURSE_ID,
      )
      await vi.waitFor(() => expect(tmcMock.getOldSubmissions).toHaveBeenCalledTimes(2))
      release()
      await downloading
    })

    test("with only backups and pastes stays a template", async function () {
      tmcMock.getOldSubmissions = vi.fn<Langs["getOldSubmissions"]>(async () =>
        Ok({
          kind: "mooc",
          data: { exerciseId: freshId, submissions: [{ id: "backup", kind: "backup" }] as never },
        }),
      )

      await downloadOrUpdateExercises(actionContext(), [fresh.id], TEST_COURSE_ID)

      expect(tmcMock.restoreSubmission).not.toHaveBeenCalled()
    })

    test("already on disk keeps its files", async function () {
      tmcMockValues.listLocalExercises = Ok([
        {
          backend: "mooc",
          "course-id": freshId,
          "course-slug": "course",
          "exercise-id": freshId,
          "exercise-path": "/mooc/fresh",
          "exercise-slug": "fresh",
        },
      ])

      await downloadOrUpdateExercises(actionContext(), [fresh.id], TEST_COURSE_ID)

      expect(tmcMock.restoreSubmission).not.toHaveBeenCalled()
    })

    test("stays a template when the local exercises cannot be listed", async function () {
      tmcMockValues.listLocalExercises = Err(new Error("no projects dir"))

      await downloadOrUpdateExercises(actionContext(), [fresh.id], TEST_COURSE_ID)

      expect(tmcMock.restoreSubmission).not.toHaveBeenCalled()
    })

    test("with no submissions stays a template", async function () {
      tmcMock.getOldSubmissions = vi.fn<Langs["getOldSubmissions"]>(async () =>
        Ok({ kind: "mooc", data: { exerciseId: freshId, submissions: [] } }),
      )

      const result = await downloadResults(actionContext(), [fresh.id], TEST_COURSE_ID)

      expect(tmcMock.restoreSubmission).not.toHaveBeenCalled()
      expect(result.warnings).toEqual([])
    })

    test("whose restore fails is downloaded with a warning", async function () {
      tmcMock.restoreSubmission = vi.fn<Langs["restoreSubmission"]>(async () =>
        Err(new Error("boom")),
      )

      const result = await downloadResults(actionContext(), [fresh.id], TEST_COURSE_ID)

      expect(result.successful).toEqual([fresh.id])
      expect(result.warnings.map((w) => w.headline)).toEqual([
        `Downloaded the template of the exercise ${freshId}: the latest submission could not be restored. Use History to get it.`,
      ])
    })

    test("with the setting off is not restored", async function () {
      settingsMockValues.downloadOldSubmission = false

      await downloadOrUpdateExercises(actionContext(), [fresh.id], TEST_COURSE_ID)

      expect(tmcMock.getOldSubmissions).not.toHaveBeenCalled()
      expect(tmcMock.restoreSubmission).not.toHaveBeenCalled()
    })
  })

  test("should post status updates of succeeding download", async function () {
    // A downloaded exercise is marked "closed" here; the "opened" transition happens
    // later in openExercises.
    fakeDownloads(tmcMock, async (_ids, onDownloaded) => {
      onDownloaded({ id: helloWorld.id, fraction: 0.5 })
      return createDownloadResult([helloWorld], [])
    })
    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)
    expect(first(recordedStatuses(recorded, 1))).toBe("downloading")
    expect(last(recordedStatuses(recorded, 1))).toBe("closed")
  })

  test("should post status updates for skipped download", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([], [helloWorld])
    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)
    expect(first(recordedStatuses(recorded, 1))).toBe("downloading")
    expect(last(recordedStatuses(recorded, 1))).toBe("closed")
  })

  test("should post status updates for failing download", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([], [], [[helloWorld, [""]]])
    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)
    expect(first(recordedStatuses(recorded, 1))).toBe("downloading")
    expect(last(recordedStatuses(recorded, 1))).toBe("downloadFailed")
  })

  test("should post status updates for exercises missing from langs response", async function () {
    tmcMockValues.downloadTmcExercises = createDownloadResult([], [])
    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)
    expect(first(recordedStatuses(recorded, 1))).toBe("downloading")
    expect(last(recordedStatuses(recorded, 1))).toBe("downloadFailed")
  })

  test("should post status updates when TMC-langs operation fails", async function () {
    tmcMockValues.downloadTmcExercises = Err(new Error())
    await downloadOrUpdateExercises(actionContext(), [idOfTmcExercise(1)], TEST_COURSE_ID)
    expect(first(recordedStatuses(recorded, 1))).toBe("downloading")
    expect(last(recordedStatuses(recorded, 1))).toBe("downloadFailed")
  })
})

const WATCHED_IDS = [
  idOfTmcExercise(1),
  idOfTmcExercise(2),
  idOfMoocExercise("exercise-uuid-5"),
  idOfMoocExercise("exercise-uuid-6"),
]

/** An exercise's status as the Courses view derives it while it is not on disk. */
function shownStatus(id: ExerciseIdentifier): ExerciseStatus {
  if (actionRegistry.operationOn(id) === "downloading") {
    return "downloading"
  }
  return downloadFailures.has(id) ? "downloadFailed" : "closed"
}

/** `downloadOrUpdateExercises` for a test whose download it lets run. */
async function downloadResults(
  ...args: Parameters<typeof downloadOrUpdateExercises>
): Promise<{ successful: ExerciseIdentifier[]; failed: ExerciseIdentifier[] } & Warned> {
  return (await downloadOrUpdateExercises(...args)).unwrap()
}

// Every status recorded for `exerciseId`, in order.
function recordedStatuses(
  records: [ExerciseIdentifier, ExerciseStatus][][],
  exerciseId: number | string,
): ExerciseStatus[] {
  return records.flatMap((statuses) =>
    statuses
      .filter(([id]) => ExerciseIdentifier.toString(id) === String(exerciseId))
      .map(([, status]) => status),
  )
}

// Mirrors what the CLI reports back for a leg that downloaded everything it was given.
const downloadedAll = (ids: ExerciseIdentifier[]): Result<ExerciseDownloads, Error> =>
  createDownloadResult(
    ids.map((id) => ({ id, path: "/exercise" })),
    [],
  )

suite("downloadOrUpdateExercises cancellation and progress", function () {
  const tmcIds = [idOfTmcExercise(1), idOfTmcExercise(2)]
  const moocIds = [idOfMoocExercise("mooc-1"), idOfMoocExercise("mooc-2")]

  let tmcMock: Langs
  let downloadedIdsPerCall: ExerciseIdentifier[][]

  // As the Cancel of its notification or screen does.
  const cancel = (): void => actionRegistry.cancel(ActionKeys.exercise(moocIds[0]!))

  const actionContext = (): ReadyActionContext => ({
    ...createMockActionContext({
      startup: {
        langs: tmcMock,
        userData: {
          getCourse: () => Err(new Error("not stored")),
          getExercise: () => Err(new Error("not stored")),
        } as never,
      },
    }),
    settings: createSettingsMock()[0],
  })

  beforeEach(function () {
    ;[tmcMock] = createTMCMock()
    downloadedIdsPerCall = []
  })

  test("never asks for the mooc exercises once the tmc download is cancelled", async function () {
    let tmcInterrupted = false
    fakeDownloads(tmcMock, async (ids, _onDownloaded, onHandle) => {
      downloadedIdsPerCall.push(ids)
      onHandle?.(() => {
        tmcInterrupted = true
      })
      cancel()
      return Err(new Error("interrupted"))
    })

    const result = await downloadResults(actionContext(), [...tmcIds, ...moocIds], TEST_COURSE_ID)

    expect(tmcInterrupted).toBe(true)
    expect(downloadedIdsPerCall).toEqual([tmcIds])
    expect(result.successful).toEqual([])
    expect(result.failed).toEqual([...tmcIds, ...moocIds])
  })

  test("keeps what a leg finished before the cancel, skipped exercises included", async function () {
    fakeDownloads(tmcMock, async (ids) => {
      downloadedIdsPerCall.push(ids)
      // The tmc leg finishes, reporting one exercise skipped as already up to date; the
      // user cancels before the mooc leg starts.
      cancel()
      return createDownloadResult(
        [{ id: tmcIds[0]!, path: "/exercise" }],
        [{ id: tmcIds[1]!, path: "/exercise" }],
      )
    })

    const result = await downloadResults(actionContext(), [...tmcIds, ...moocIds], TEST_COURSE_ID)

    expect(downloadedIdsPerCall).toEqual([tmcIds])
    expect(result.successful).toEqual(tmcIds)
    expect(result.failed).toEqual(moocIds)
  })

  test("kills a leg that was still starting up when the user cancelled", async function () {
    const interruptedLegs: ExerciseIdentifier[][] = []
    fakeDownloads(tmcMock, async (ids, _onDownloaded, onHandle) => {
      downloadedIdsPerCall.push(ids)
      if (ids[0]?.kind === "mooc") {
        // The token fires between the leg's start and the CLI handing back its
        // interrupt handle.
        cancel()
      }
      onHandle?.(() => {
        interruptedLegs.push(ids)
      })
      return downloadedAll(ids)
    })

    await downloadOrUpdateExercises(actionContext(), [...tmcIds, ...moocIds], TEST_COURSE_ID)

    expect(interruptedLegs).toEqual([moocIds])
  })

  test("keeps its progress rising while the second backend downloads", async function () {
    fakeDownloads(tmcMock, async (ids, onDownloaded) => {
      // Each backend counts its own exercises from 0 to 1, as the CLI does.
      ids.forEach((id, index) =>
        onDownloaded({
          id,
          fraction: (index + 1) / ids.length,
          message: `Downloaded ${ExerciseIdentifier.toString(id)}`,
        }),
      )
      return downloadedAll(ids)
    })

    const fractions: (number | undefined)[] = []
    const subscription = actionRegistry.onDidChange(() =>
      fractions.push(...actionRegistry.running.map(({ fraction }) => fraction)),
    )
    onTestFinished(() => subscription.dispose())

    await downloadOrUpdateExercises(actionContext(), [...tmcIds, ...moocIds], TEST_COURSE_ID)

    expect([...new Set(fractions.filter((fraction) => fraction !== undefined))]).toEqual([
      0.25, 0.5, 0.75, 1,
    ])
  })
})
