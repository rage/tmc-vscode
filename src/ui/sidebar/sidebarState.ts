import * as vscode from "vscode"

import type {
  CourseHomeView,
  ExerciseMenuFacts,
  PartMenuAction,
  SidebarAccount,
  SidebarBlock,
  SidebarCourseEntry,
  SidebarCourseProblem,
  SidebarDue,
  SidebarExerciseRow,
  SidebarExerciseStatus,
  SidebarNotice,
  SidebarPart,
  SidebarState,
  SubmitRefusal,
} from "../../../shared/lib"
import {
  CHECKING_LOGIN_MESSAGE,
  CourseIdentifier,
  exerciseMenuActions,
  ExerciseIdentifier,
  isChapterAwaitingUnlock,
  LocalCourseData,
  LOGGED_OUT_MESSAGE,
  LOGIN_CHECK_RETRYING_MESSAGE,
  NOT_LOGGED_IN_MESSAGE,
  SOFT_DEADLINE_PENALTY,
  submitRefusalSentence,
  pointsOf,
  triesLeftText,
} from "../../../shared/lib"
import type { ActionContext, ReadyActionContext } from "../../actions/types"
import { isPythonExercise } from "../../api/languageExtensions"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import { MOOC_BACKEND_URL } from "../../config/constants"
import { countOf, DAY_MS, formatDeadlineBriefly, PROSE_LOCALE } from "../../utilities"
import { buildCourseHomeView, openCourseId, partLock } from "../courseHome"
import type { ExerciseView, PartView } from "../courseViewModel"
import {
  buildCourseView,
  downloadStatusOf,
  onDiskByCourse,
  partLabel,
  shownDeadline,
} from "../courseViewModel"
import { downloadedNewExercises } from "../downloadedNewExercises"
import { nextExerciseOf, standingOf } from "../exerciseStanding"
import { updateablesRegistry } from "../updateablesRegistry"

const LINKS = {
  createAccount: `${MOOC_BACKEND_URL}/signup`,
  installationGuide: "https://www.mooc.fi/en/installation/vscode",
}

/** What the sidebar shows beyond the host's stored state: the student's picks in it. */
export interface SidebarSelection {
  /** The course picked in the dropdown, which wins over the course workspace's own course. */
  pickedCourse: CourseIdentifier | undefined
  /** The exercise the block is on: the active editor's, else the one last shown. */
  currentExercise: WorkspaceExercise | undefined
  /** Failures of what the student started, newest last; the shown course's are shown. */
  failures: {
    courseId: CourseIdentifier
    notice: Extract<SidebarNotice, { kind: "failure" }>
  }[]
}

/**
 * Everything the sidebar shows, read afresh from the host's state.
 *
 * @param actionContext `undefined` until activation has built one.
 * @param now The instant deadlines are judged and described against.
 */
export function buildSidebarState(
  actionContext: ActionContext | undefined,
  selection: SidebarSelection,
  now = new Date(),
): SidebarState {
  if (!actionContext) {
    return { screen: "starting" }
  }
  if (actionContext.startup.kind === "degraded") {
    return { screen: "degraded" }
  }
  const readyContext = actionContext as ReadyActionContext
  const courses = readyContext.startup.userData.getCourses()
  const { authState } = readyContext
  if (courses.length === 0) {
    return authState.loggedIn
      ? { screen: "noCourse", account: accountOf(readyContext), links: LINKS }
      : { screen: "loggedOut", isCheckingLogin: authState.isLoginUnknown, links: LINKS }
  }
  const courseId = shownCourseId(readyContext, courses, selection.pickedCourse)
  const course = courses.find((candidate) =>
    CourseIdentifier.equals(LocalCourseData.getCourseId(candidate), courseId),
  )
  const home = buildCourseHomeView(readyContext, courseId, now)
  if (!course || home.err) {
    return { screen: "degraded" }
  }
  const onDiskOf = onDiskByCourse(readyContext.startup.workspaceManager.getExercises())
  const parts = buildCourseView(course, {
    onDisk: onDiskOf(course),
    downloadStatusOf,
    updateable: updateablesRegistry.get(courseId),
    isRemoved: (id) => updateablesRegistry.isRemoved(id),
    now,
    showBrowserExercises: readyContext.settings.getShowBrowserExercises(),
  })
  const current = home.val.isWorkspaceOpen
    ? currentExerciseView(parts, selection.currentExercise, courseId)
    : undefined
  const isFolderOpen = (vscode.workspace.workspaceFolders?.length ?? 0) > 0
  const isLoggedIn = authState.loggedIn
  const newKeys = newExerciseKeys(course)

  return {
    screen: "course",
    account: isLoggedIn ? accountOf(readyContext) : null,
    block: current
      ? exerciseBlock(readyContext, courseId, current, isLoggedIn, now)
      : continueBlock(home.val, parts, isFolderOpen, now),
    course: {
      id: courseId,
      title: home.val.title,
      backend: home.val.backend,
      materialUrl: home.val.materialUrl,
      softDeadlinePenalty: home.val.hasSoftDeadlines
        ? `${SOFT_DEADLINE_PENALTY} A hard deadline cannot be exceeded.`
        : null,
      actions: [
        ...(home.val.accessLoss === null ? (["downloadAllExercises"] as const) : []),
        "closeCompletedExercises",
        "findCourseOnline",
        "removeCourse",
      ],
    },
    // Picking a course opens its workspace only from another course's workspace.
    switchClosesOpenFolder: readyContext.startup.workspaceManager.activeCourse !== undefined,
    courses: courseEntries(readyContext, courses, courseId),
    notices: [
      ...selection.failures
        .filter((failure) => CourseIdentifier.equals(failure.courseId, courseId))
        .map(({ notice }) => notice),
      ...noticesOf(readyContext, course, home.val, parts, newKeys),
    ],
    parts: sidebarParts(parts, current?.id, newKeys, isLoggedIn, now),
  }
}

/** The course picked in this window, else the course workspace's course, else the first. */
function shownCourseId(
  actionContext: ReadyActionContext,
  courses: readonly LocalCourseData[],
  picked: CourseIdentifier | undefined,
): CourseIdentifier {
  const ids = courses.map((course) => LocalCourseData.getCourseId(course))
  const isPickedAdded = picked && ids.some((id) => CourseIdentifier.equals(id, picked))
  if (isPickedAdded) {
    return picked
  }
  return openCourseId(actionContext) ?? (ids[0] as CourseIdentifier)
}

function accountOf({ authState }: ActionContext): SidebarAccount {
  const account = authState.session?.kind === "mooc" ? authState.session.account : undefined
  return { name: account?.name ?? null, email: account?.email ?? null }
}

function currentExerciseView(
  parts: readonly PartView[],
  current: WorkspaceExercise | undefined,
  courseId: CourseIdentifier,
): (ExerciseView & { partName: string | null }) | undefined {
  if (!current || !CourseIdentifier.equals(current.courseId, courseId)) {
    return undefined
  }
  const key = ExerciseIdentifier.key(current.id)
  for (const part of parts) {
    const exercise = part.exercises.find((ex) => ExerciseIdentifier.key(ex.id) === key)
    if (exercise) {
      return { ...exercise, partName: part.isUngrouped ? null : partLabel(part.name) }
    }
  }
  return undefined
}

function exerciseBlock(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
  exercise: ExerciseView & { partName: string | null },
  isLoggedIn: boolean,
  now: Date,
): SidebarBlock {
  const standing = standingOf(exercise, now)
  const canEarn =
    standing.status === "notStarted" ||
    standing.status === "inProgress" ||
    standing.status === "testsPass" ||
    standing.status === "grading"
  const isClosed = standing.status === "closed"
  const isGrading = standing.status === "grading"
  const next = nextExerciseOf(actionContext.startup.userData, courseId, exercise.id, now)
  const refusal = isClosed ? refusalSentenceOf(exercise, now) : undefined
  const facts = menuFactsOf(exercise, isLoggedIn)
  const { isPython } = facts
  const menu = exerciseMenuActions(facts)
  // A passed or reviewed exercise's standing hides a refusal, which the menu still accounts for.
  const canSubmit = menu.includes("submit") && !isClosed && standing.status !== "browserOnly"
  return {
    kind: "exercise",
    exerciseId: exercise.id,
    name: exercise.name,
    partName: exercise.partName,
    due: exerciseDue(exercise, exercise.passed || isClosed, now),
    status: standing.status,
    statusLine: standing.sentence,
    note:
      refusal !== undefined && refusal !== standing.sentence
        ? refusal
        : isGrading
          ? "You can run the tests again once the grading is done."
          : null,
    primary: isPython ? "runProgram" : "runTests",
    hasExercisePage: exercise.materialUrl !== undefined,
    isRunTestsHeld: isGrading,
    buttons: [
      ...(isPython ? [{ action: "runTests" as const, isAvailable: true }] : []),
      { action: "getHelp", isAvailable: menu.includes("getHelp") && !isClosed },
      { action: "modelSolution", isAvailable: exercise.solutionUrl !== undefined },
    ],
    nextSteps: [
      ...(canEarn && !isLoggedIn ? (["logInToSubmit"] as const) : []),
      ...(next ? (["nextExercise"] as const) : canEarn ? [] : (["courseHome"] as const)),
    ],
    nextExercise: next ? { id: next.id, name: next.name } : null,
    menu,
    actions: [
      "showResults",
      ...(isLoggedIn ? (["submissionHistory"] as const) : []),
      ...(exercise.onDisk ? (["submissionSize"] as const) : []),
      ...(menu.includes("download") ? (["download"] as const) : []),
      ...(canSubmit ? (["submit"] as const) : []),
      ...(menu.includes("reset") ? (["reset"] as const) : []),
    ],
  }
}

/** Why a submission of the closed `exercise` would be refused, as the results pane words it. */
function refusalSentenceOf(exercise: ExerciseView, now: Date): string | undefined {
  const { hardDeadline } = exercise
  const refusal: SubmitRefusal | undefined =
    exercise.submitRefusal ??
    (exercise.isOutOfTries
      ? "outOfTries"
      : exercise.status === "expired" || (hardDeadline !== null && hardDeadline <= now)
        ? "deadlinePassed"
        : undefined)
  return refusal && submitRefusalSentence(refusal, exercise.name, exercise.mooc?.chapter)
}

function continueBlock(
  home: CourseHomeView,
  parts: readonly PartView[],
  isFolderOpen: boolean,
  now: Date,
): SidebarBlock {
  const nextKey = home.nextExercise && ExerciseIdentifier.key(home.nextExercise.id)
  const part = parts.find((candidate) =>
    candidate.exercises.some((ex) => ExerciseIdentifier.key(ex.id) === nextKey),
  )
  const next = part?.exercises.find((ex) => ExerciseIdentifier.key(ex.id) === nextKey)
  return {
    kind: "continue",
    exercise:
      home.nextExercise && next && part
        ? {
            id: home.nextExercise.id,
            name: home.nextExercise.name,
            partName: part.isUngrouped ? null : partLabel(part.name),
            due: exerciseDue(next, false, now),
          }
        : null,
    isWorkspaceOpen: home.isWorkspaceOpen,
    closesOpenFolder: !home.isWorkspaceOpen && isFolderOpen,
  }
}

/**
 * A deadline as the sidebar words it; null without one, or for a part or exercise that no
 * longer needs it.
 *
 * @param isSettled Passed or closed, so an upcoming deadline no longer matters.
 */
function dueOf(
  deadline: Date | null,
  isSettled: boolean,
  now: Date,
  isSoft = false,
): SidebarDue | null {
  if (!deadline || isSettled) {
    return null
  }
  const at = deadline.toISOString()
  if (deadline <= now) {
    return { text: `${isSoft ? "soft deadline" : "deadline"} passed`, tone: "passed", at }
  }
  return {
    text: `${isSoft ? "soft deadline" : "due"} ${formatDeadlineBriefly(deadline, now, PROSE_LOCALE)}`,
    tone: deadline.getTime() - now.getTime() < DAY_MS ? "warning" : "normal",
    at,
  }
}

function isLockedPart(part: PartView): boolean {
  return (
    isChapterAwaitingUnlock(part) || (part.opensAt !== undefined && part.exercises.length === 0)
  )
}

function sidebarParts(
  parts: readonly PartView[],
  currentId: ExerciseIdentifier | undefined,
  newKeys: ReadonlySet<string>,
  isLoggedIn: boolean,
  now: Date,
): SidebarPart[] {
  const currentKey = currentId && ExerciseIdentifier.key(currentId)
  let isFirstLock = true
  return parts.map((part) => {
    const isLocked = isLockedPart(part)
    const reason = isLocked && isFirstLock ? lockReasonOf(part) : null
    isFirstLock &&= !isLocked
    const hasCurrent = part.exercises.some((ex) => ExerciseIdentifier.key(ex.id) === currentKey)
    return {
      key: part.key,
      name: part.isUngrouped
        ? parts.length === 1
          ? "Exercises"
          : "Other exercises"
        : partLabel(part.name),
      due: isLocked ? null : partDue(part, now),
      isDefaultOpen: part.isDefaultOpen || hasCurrent,
      locked: isLocked ? { reason } : null,
      exercises: isLocked
        ? []
        : part.exercises.map((ex) =>
            exerciseRow(
              ex,
              ExerciseIdentifier.key(ex.id) === currentKey,
              newKeys.has(ExerciseIdentifier.key(ex.id)),
              isLoggedIn,
              now,
            ),
          ),
      browserExercises: part.hiddenBrowserExercises
        ? {
            count: part.hiddenBrowserExercises.count,
            url: part.hiddenBrowserExercises.pageUrl ?? null,
          }
        : null,
      menu: isLocked ? [] : partMenuActions(part, isLoggedIn),
    }
  })
}

/** Why a locked part has not opened, in one line, e.g. "Opens at 9.75 points in Osa 4. You have 2." */
function lockReasonOf(part: PartView): string | null {
  const lock = part.lock
  if (lock?.reason === "requires_points") {
    return (
      `Opens at ${pointsOf(lock.points_required)} points in ${lock.chapter.name}. ` +
      `You have ${pointsOf(lock.points_given)}.`
    )
  }
  return partLock(part, PROSE_LOCALE)?.locked?.reason ?? null
}

/** The deadline an exercise is judged by, worded as soft when the soft one binds. */
function exerciseDue(exercise: ExerciseView, isSettled: boolean, now: Date): SidebarDue | null {
  return dueOf(shownDeadline(exercise), isSettled, now, !exercise.isHard)
}

/** The part's next deadline, or "deadline passed" when one passed with work left undone. */
function partDue(part: PartView, now: Date): SidebarDue | null {
  const { nextDeadline } = part
  if (nextDeadline) {
    const isSoft = part.exercises.some(
      (ex) => !ex.isHard && shownDeadline(ex)?.getTime() === nextDeadline.getTime(),
    )
    return dueOf(nextDeadline, false, now, isSoft)
  }
  const missed = part.exercises
    .filter((ex) => !ex.passed)
    .flatMap((ex) => {
      const deadline = shownDeadline(ex)
      return deadline !== null && deadline <= now ? [{ deadline, isSoft: !ex.isHard }] : []
    })
    .toSorted((a, b) => b.deadline.getTime() - a.deadline.getTime())[0]
  return missed ? dueOf(missed.deadline, false, now, missed.isSoft) : null
}

/** Rows other than the current one name only a state that is moving or needs a hand. */
const ALWAYS_WORDED = new Set<SidebarExerciseStatus>(["grading", "downloading", "downloadFailed"])

/** How a screen reader names each standing; a closed row names its reason instead. */
const SPOKEN_STATUS: Record<Exclude<SidebarExerciseStatus, "closed">, string> = {
  notStarted: "not started",
  inProgress: "in progress",
  testsPass: "tests pass, not submitted",
  grading: "grading",
  passed: "passed",
  inReview: "in review",
  downloading: "downloading",
  downloadFailed: "download failed",
  browserOnly: "on the course page",
  removed: "removed from the course",
}

/**
 * The keys of the exercises `course` announced as new that the student has not dismissed, those
 * downloaded since included.
 */
function newExerciseKeys(course: LocalCourseData): Set<string> {
  return new Set(
    [
      ...LocalCourseData.getNewExercises(course),
      ...downloadedNewExercises.get(LocalCourseData.getCourseId(course)),
    ].map((id) => ExerciseIdentifier.key(id)),
  )
}

function exerciseRow(
  exercise: ExerciseView,
  isCurrent: boolean,
  isNew: boolean,
  isLoggedIn: boolean,
  now: Date,
): SidebarExerciseRow {
  const standing = standingOf(exercise, now)
  const canEarn =
    standing.status === "notStarted" ||
    standing.status === "inProgress" ||
    standing.status === "testsPass"
  const tries = canEarn ? triesLeftText(exercise.triesLeft) : undefined
  const spoken = [
    standing.status === "closed"
      ? (standing.word ?? "closed").toLowerCase()
      : SPOKEN_STATUS[standing.status],
    ...(exercise.availablePoints > 0
      ? [`${exercise.awardedPoints} of ${exercise.availablePoints} points`]
      : []),
    ...(tries ? [tries] : []),
    ...(isNew ? ["new"] : []),
    ...(exercise.isUpdateable ? ["update available"] : []),
  ]
  return {
    id: exercise.id,
    name: exercise.name,
    status: standing.status,
    statusText: isCurrent || ALWAYS_WORDED.has(standing.status) ? standing.word : null,
    isCurrent,
    accessibleStatus: spoken.join(", "),
    menu: exerciseMenuActions(menuFactsOf(exercise, isLoggedIn)),
  }
}

function menuFactsOf(exercise: ExerciseView, isLoggedIn: boolean): ExerciseMenuFacts {
  return {
    isLoggedIn,
    isOnDisk: exercise.onDisk !== undefined,
    isInWorkspace:
      exercise.onDisk !== undefined &&
      vscode.workspace.getWorkspaceFolder(exercise.onDisk.uri) !== undefined,
    isRemoved: exercise.status === "removed",
    isDownloading: exercise.status === "downloading",
    isSubmitRefused: exercise.submitRefusal !== undefined,
    isOutOfTries: exercise.isOutOfTries || exercise.submitRefusal === "outOfTries",
    isPassed: exercise.passed,
    isPython: exercise.onDisk !== undefined && isPythonExercise(exercise.onDisk.uri.fsPath),
    hasMaterialUrl: exercise.materialUrl !== undefined,
    hasModelSolution: exercise.solutionUrl !== undefined,
  }
}

/** The exercises of `part` that Download All fetches: not on disk, or a download that failed. */
export function downloadableExercisesOf(part: PartView): ExerciseView[] {
  return part.exercises.filter(
    (exercise) =>
      exercise.status === "missing" ||
      exercise.status === "new" ||
      exercise.status === "downloadFailed",
  )
}

/** The material page a part's exercises are on, which its first exercise with a page names. */
export function partPageUrl(part: PartView): string | undefined {
  const exerciseUrl = part.exercises.find((exercise) => exercise.materialUrl)?.materialUrl
  if (exerciseUrl === undefined) {
    return undefined
  }
  try {
    const url = new URL(exerciseUrl)
    url.hash = ""
    return url.toString()
  } catch {
    return exerciseUrl
  }
}

function partMenuActions(part: PartView, isLoggedIn: boolean): PartMenuAction[] {
  return [
    ...(isLoggedIn && downloadableExercisesOf(part).length > 0 ? (["downloadAll"] as const) : []),
    ...(partPageUrl(part) === undefined ? [] : (["openPage"] as const)),
    "collapseAll",
    "expandAll",
  ]
}

function courseEntries(
  actionContext: ReadyActionContext,
  courses: readonly LocalCourseData[],
  shownId: CourseIdentifier,
): SidebarCourseEntry[] {
  const open = openCourseId(actionContext)
  const titles = courses.map((course) => LocalCourseData.getCourseTitle(course))
  const sharedTitles = new Set(titles.filter((title, i) => titles.indexOf(title) !== i))
  return courses.map((course) => {
    const id = LocalCourseData.getCourseId(course)
    const title = LocalCourseData.getCourseTitle(course)
    const languageCode = course.kind === "mooc" ? course.data.languageCode : undefined
    return {
      id,
      title,
      backend: course.kind,
      distinction: sharedTitles.has(title) ? (languageCode ?? null) : null,
      isOpenNow: open !== undefined && CourseIdentifier.equals(open, id),
      isShown: CourseIdentifier.equals(shownId, id),
      problem: courseProblemOf(course),
    }
  })
}

function courseProblemOf(course: LocalCourseData): SidebarCourseProblem | null {
  switch (LocalCourseData.getAccessLoss(course)) {
    case "forbidden":
      return {
        kind: "noAccess",
        text: "You no longer have access to this course",
        action: "removeCourse",
      }
    case "notFound":
      return { kind: "removed", text: "This course no longer exists", action: "removeCourse" }
    default:
      break
  }
  if (LocalCourseData.isNotEnrolled(course)) {
    return { kind: "notEnrolled", text: "You are no longer enrolled", action: "enrollAgain" }
  }
  if (LocalCourseData.isDisabled(course)) {
    return { kind: "disabled", text: "This course is disabled", action: null }
  }
  return null
}

function noticesOf(
  actionContext: ReadyActionContext,
  course: LocalCourseData,
  home: CourseHomeView,
  parts: readonly PartView[],
  newKeys: ReadonlySet<string>,
): SidebarNotice[] {
  const { authState } = actionContext
  const notices: SidebarNotice[] = []
  if (authState.isSessionExpired) {
    notices.push({ kind: "loggedOut", text: LOGGED_OUT_MESSAGE })
  } else if (authState.isLoginUnknown) {
    notices.push({
      kind: "checkingLogin",
      text: authState.isLoginCheckRetrying ? LOGIN_CHECK_RETRYING_MESSAGE : CHECKING_LOGIN_MESSAGE,
    })
  } else if (!authState.loggedIn) {
    notices.push({ kind: "loggedOut", text: NOT_LOGGED_IN_MESSAGE })
  } else if (home.isOffline) {
    notices.push({
      kind: "offline",
      text: "Could not reach the server. Showing the exercises on this computer; deadlines may be out of date.",
    })
  }
  if (home.isRestricted) {
    notices.push({
      kind: "restricted",
      text: "Trust this course workspace to run tests and submit.",
    })
  }
  const problem = courseProblemOf(course)
  if (problem) {
    notices.push({ kind: "courseProblem", text: `${problem.text}.`, problem })
  }
  if (home.endedNote) {
    notices.push({
      kind: "courseEnded",
      text: home.endedNote,
      hasSuccessor: home.successor !== undefined,
    })
  }
  // Announced ones stay new once downloaded, as they download by themselves by default.
  const newRows = parts
    .flatMap((part) => part.exercises)
    .filter((ex) => newKeys.has(ExerciseIdentifier.key(ex.id)))
  if (newRows.length > 0) {
    const newParts = parts.filter((part) =>
      part.exercises.some((ex) => newKeys.has(ExerciseIdentifier.key(ex.id))),
    )
    const [firstPart] = newParts
    const count = countOf(newRows.length, "new exercise")
    notices.push({
      kind: "newExercises",
      text:
        newParts.length === 1 && firstPart && !firstPart.isUngrouped
          ? `${count} in ${partLabel(firstPart.name)}`
          : count,
      partKey: firstPart?.key ?? null,
      exerciseIds: newRows.map(({ id }) => id),
      // Under "download" they download by themselves, unless that failed.
      canDownload:
        newRows.some((ex) => ex.status === "downloadFailed") ||
        (actionContext.settings.getNewExerciseHandling() !== "download" &&
          newRows.some((ex) => ex.status === "new")),
    })
  }
  const failedKeys = new Set(home.failedUpdates.map(({ id }) => ExerciseIdentifier.key(id)))
  const pendingUpdates = home.updates.filter(
    ({ id }) => !failedKeys.has(ExerciseIdentifier.key(id)),
  )
  if (pendingUpdates.length > 0) {
    notices.push({
      kind: "updates",
      text: `${countOf(pendingUpdates.length, "exercise")} can be updated`,
    })
  }
  for (const failed of home.failedUpdates) {
    notices.push({
      kind: "updateFailed",
      text: `Couldn't update ${failed.name}. ${failed.reason}`,
      exerciseId: failed.id,
    })
  }
  if (home.recentlyUpdated.length > 0) {
    notices.push({ kind: "recentlyUpdated", text: `Updated ${home.recentlyUpdated.join(", ")}.` })
  }
  if (home.aiPolicyChange) {
    notices.push({
      kind: "courseRuleChanged",
      text: `The AI policy of this course changed. ${home.aiPolicyChange}`,
    })
  }
  if (home.hasReachedLastExercise) {
    notices.push({
      kind: "lastExerciseReached",
      text: home.nextExercise
        ? `That was the last exercise. ${home.nextExercise.name} is still left to do.`
        : "Nothing left to do in this course for now.",
    })
  }
  for (const extension of home.missingLanguageExtensions) {
    notices.push({
      kind: "languageExtension",
      text: extension.installSentence,
      extensionId: extension.extensionId,
    })
  }
  return notices
}
