// Sidebar states for the component tests and the visual harness, after the design mockups: a
// mooc course of seven parts numbered per chapter, Osa 4 with its 38 exercises, the student at
// Risulaatikko.

import type {
  SidebarBlock,
  SidebarCourseEntry,
  SidebarDue,
  SidebarExerciseRow,
  SidebarExerciseStatus,
  SidebarNotice,
  SidebarPart,
  SidebarState,
} from "../../../shared/lib"
import { makeMoocKind, makeTmcKind } from "../../../shared/lib"

type CourseState = Extract<SidebarState, { screen: "course" }>

export const SIDEBAR_LINKS = {
  createAccount: "https://courses.mooc.fi/signup",
  installationGuide: "https://www.mooc.fi/en/installation/vscode",
}

export const ACCOUNT = { name: "Aino Virtanen", email: "aino.virtanen@example.com" }

export const COURSE_ID = makeMoocKind({ moocCourseId: "11111111-1111-4111-8111-111111111111" })

export function exerciseId(name: string) {
  return makeMoocKind({ moocExerciseId: name.toLowerCase().replaceAll(/\W+/g, "-") })
}

export const DUE_IN_6_DAYS: SidebarDue = {
  text: "due in 6 days",
  tone: "normal",
  at: "2026-10-07T20:59:00Z",
}
export const DUE_IN_6_HOURS: SidebarDue = {
  text: "due in 6 hours",
  tone: "warning",
  at: "2026-10-01T15:00:00Z",
}
export const DEADLINE_PASSED: SidebarDue = {
  text: "deadline passed",
  tone: "passed",
  at: "2026-09-29T20:59:00Z",
}

const OSA1 = ["Hymiö", "Tähtisarake", "Mahtavaa ohjelmointia", "Nimi kahdesti", "Kirjaimet"]
const OSA2 = ["Ikä", "Pienempi luku", "Suurin kolmesta", "Karkausvuosi", "Kolme lukua"]
const OSA3 = [
  "Tulostus kahdesti",
  "Luvun potenssit",
  "Negatiiviset pois",
  "Pienimmästä suurimpaan",
  "Kertoma",
  "Vuorottele",
  "Pisin merkkijono",
  "Tähtien rivi",
  "Alleviivaaja",
  "Oikea reuna",
  "Kehystetty sana",
  "Osajonot",
]
const OSA3_CLOSED = new Set(["Kertoma", "Oikea reuna", "Kehystetty sana", "Osajonot"])
export const OSA4 = [
  "Hello Visual Studio Code",
  "Viiva",
  "Risulaatikko",
  "Risuneliö",
  "Neliö",
  "Kolmio",
  "Kuvio",
  "Joulukuusi",
  "Luvuista suurin",
  "Merkit samat",
  "Eka, toka ja vika sana",
  "Alkioiden arvojen muutokset",
  "Lisää listaan",
  "Lisäys ja poisto",
  "Sama sana kahdesti",
  "Lista kahteen kertaan",
  "Listan pituus",
  "Lukujen keskiarvo",
  "Listan vaihteluväli",
  "Tähdet",
  "Anagrammi",
  "Palindromit",
  "Positiivisten summa",
  "Parilliset luvut",
  "Listojen summa",
  "Uniikit alkiot",
  "Lyhimmän pituus",
  "Pisimmät merkkijonot",
  "Lukujen muotoilu",
  "Lukulistasta merkkijonolistaksi",
  "Kaikki väärinpäin",
  "Eniten kirjaimia",
  "Vokaalit pois",
  "Poista isot",
  "Naapureita rivissä",
  "Arvosanatilasto",
  "Kertotaulu",
  "Sanaruudukko",
]

const PART_EXERCISES = [OSA1, OSA2, OSA3, OSA4]

/** `name` as the host shows it in a course numbered per chapter, such as `4.3 Risulaatikko`. */
function numbered(name: string): string {
  for (const [partIndex, names] of PART_EXERCISES.entries()) {
    if (names.includes(name)) {
      return `${partIndex + 1}.${names.indexOf(name) + 1} ${name}`
    }
  }
  throw new Error(`No fixture part lists ${name}`)
}

const ACCESSIBLE: Record<SidebarExerciseStatus, string> = {
  notStarted: "not started",
  inProgress: "in progress",
  testsPass: "tests pass, not submitted",
  grading: "grading",
  passed: "passed",
  closed: "closed",
  inReview: "in review",
  downloading: "downloading",
  downloadFailed: "download failed",
  browserOnly: "done in the browser",
  removed: "removed from the course",
}

export function exerciseRow(
  name: string,
  status: SidebarExerciseStatus,
  overrides: Partial<SidebarExerciseRow> = {},
): SidebarExerciseRow {
  return {
    id: exerciseId(name),
    name: numbered(name),
    status,
    statusText: null,
    isCurrent: false,
    accessibleStatus: ACCESSIBLE[status],
    menu: ["open", "runProgram", "runTests", "submit", "revealInExplorer"],
    ...overrides,
  }
}

/** The current exercise of a state: its row status and trailing word. */
interface Current {
  name: string
  status: SidebarExerciseStatus
  statusText: string | null
  /** False outside the workspace, where the block does not name it. */
  isCurrent?: boolean
}

interface ListOptions {
  current?: Current | undefined
  /** How many Osa 4 exercises from the top are passed. */
  osa4Passed?: number
  osa4Points?: number
  osa4Due?: SidebarDue
  isOsa3Open?: boolean
}

function part(
  key: string,
  exercises: SidebarExerciseRow[],
  overrides: Partial<SidebarPart> = {},
): SidebarPart {
  return {
    key,
    name: key.replace("osa", "Osa "),
    due: null,
    isDefaultOpen: false,
    locked: null,
    exercises,
    unlistedExercises: null,
    menu: ["collapseAll", "expandAll"],
    ...overrides,
  }
}

function withCurrent(rows: SidebarExerciseRow[], current: Current | undefined) {
  return rows.map((row) =>
    current && row.name === numbered(current.name)
      ? {
          ...row,
          status: current.status,
          statusText: current.statusText,
          isCurrent: current.isCurrent ?? true,
          accessibleStatus: ACCESSIBLE[current.status],
        }
      : row,
  )
}

export function courseParts({
  current,
  osa4Passed = 2,
  osa4Points = 2,
  osa4Due = DUE_IN_6_DAYS,
  isOsa3Open = false,
}: ListOptions = {}): SidebarPart[] {
  return [
    part(
      "osa1",
      OSA1.map((name) => exerciseRow(name, "passed")),
    ),
    part(
      "osa2",
      OSA2.map((name) => exerciseRow(name, "passed")),
    ),
    part(
      "osa3",
      withCurrent(
        OSA3.map((name) => exerciseRow(name, OSA3_CLOSED.has(name) ? "closed" : "passed")),
        current,
      ),
      { isDefaultOpen: isOsa3Open, due: isOsa3Open ? DEADLINE_PASSED : null },
    ),
    part(
      "osa4",
      withCurrent(
        OSA4.map((name, index) => exerciseRow(name, index < osa4Passed ? "passed" : "notStarted")),
        current,
      ),
      { isDefaultOpen: true, due: osa4Due },
    ),
    part("osa5", [], {
      locked: { reason: `Opens at 9.75 points in Osa 4. You have ${osa4Points}.` },
    }),
    part("osa6", [], { locked: { reason: null } }),
    part("osa7", [], { locked: { reason: null } }),
  ]
}

function courseEntry(
  title: string,
  overrides: Partial<SidebarCourseEntry> = {},
): SidebarCourseEntry {
  return {
    id: makeMoocKind({ moocCourseId: title }),
    title,
    backend: "mooc",
    distinction: null,
    isOpenNow: false,
    isShown: false,
    problem: null,
    ...overrides,
  }
}

export const NEW_EXERCISES_NOTICE: Extract<SidebarNotice, { kind: "newExercises" }> = {
  kind: "newExercises",
  text: "4 new exercises in Osa 4",
  partKey: "osa4",
  exerciseIds: ["Arvosanatilasto", "Kertotaulu", "Sanaruudukko"].map((name) => exerciseId(name)),
  canDownload: false,
}

export const WORKING_BLOCK: Extract<SidebarBlock, { kind: "exercise" }> = {
  kind: "exercise",
  exerciseId: exerciseId("Risulaatikko"),
  name: numbered("Risulaatikko"),
  partName: "Osa 4",
  due: DUE_IN_6_DAYS,
  status: "inProgress",
  statusLine: "2 of 4 tests pass on your computer",
  note: null,
  primary: "runProgram",
  isRunTestsHeld: false,
  buttons: ["runTests", "exercisePage", "getHelp", "modelSolution"],
  nextSteps: ["nextExercise"],
  nextExercise: { id: exerciseId("Risuneliö"), name: numbered("Risuneliö") },
  menu: ["open", "runTests", "submit", "showResults", "revealInExplorer"],
  actions: ["showResults", "submissionHistory", "submissionSize", "submit", "reset"],
}

/** The reference buttons of a settled exercise: nothing left to ask help with. */
const SETTLED_BUTTONS: Extract<SidebarBlock, { kind: "exercise" }>["buttons"] = [
  "runTests",
  "exercisePage",
  "modelSolution",
]

/** State 3: in the course workspace, two of four tests passing on the student's computer. */
export function courseState(overrides: Partial<CourseState> = {}, list?: ListOptions): CourseState {
  const parts = courseParts(
    list ?? { current: { name: "Risulaatikko", status: "inProgress", statusText: "2 of 4 tests" } },
  )
  const shownEntry = courseEntry("Ohjelmoinnin perusteet 2027", {
    id: COURSE_ID,
    isOpenNow: true,
    isShown: true,
  })
  return {
    screen: "course",
    account: ACCOUNT,
    block: WORKING_BLOCK,
    course: {
      id: COURSE_ID,
      title: "Ohjelmoinnin perusteet 2027",
      backend: "mooc",
      materialUrl: "https://ohjelmointi-27.mooc.fi",
      softDeadlinePenalty: null,
      actions: ["downloadAllExercises", "closeCompletedExercises", "removeCourse"],
    },
    switchClosesOpenFolder: true,
    courses: [
      shownEntry,
      courseEntry("Ohjelmoinnin jatkokurssi 2027"),
      courseEntry("Tietokantojen perusteet"),
      courseEntry("Data Analysis with Python 2026", {
        problem: {
          kind: "notEnrolled",
          text: "You are no longer enrolled",
          action: "enrollAgain",
        },
      }),
      courseEntry("Java Programming I", { id: makeTmcKind({ courseId: 600 }), backend: "tmc" }),
    ],
    notices: [NEW_EXERCISES_NOTICE],
    parts,
    ...overrides,
  }
}

/** 4a: submitted, the grading under way. */
export function gradingState(): CourseState {
  return courseState(
    {
      notices: [],
      block: {
        ...WORKING_BLOCK,
        status: "grading",
        statusLine: "Submitted. Grading takes a moment.",
        note: "You can run the tests again once the grading is done.",
        isRunTestsHeld: true,
      },
    },
    { current: { name: "Risulaatikko", status: "grading", statusText: "Grading…" } },
  )
}

const SETTLED_ACTIONS = ["showResults", "submissionHistory", "submissionSize"] as const

/** 4b: passed with its one point. */
export function passedState(): CourseState {
  return courseState(
    {
      notices: [],
      block: {
        ...WORKING_BLOCK,
        due: null,
        status: "passed",
        statusLine: "Passed, 1 of 1 points",
        buttons: SETTLED_BUTTONS,
        actions: [...SETTLED_ACTIONS],
      },
    },
    {
      current: { name: "Risulaatikko", status: "passed", statusText: "Passed 1/1" },
      osa4Points: 3,
    },
  )
}

/** 5a: out of tries, with the part due within hours. */
export function outOfTriesState(): CourseState {
  return courseState(
    {
      notices: [],
      block: {
        ...WORKING_BLOCK,
        exerciseId: exerciseId("Kolmio"),
        name: numbered("Kolmio"),
        due: DUE_IN_6_HOURS,
        status: "closed",
        statusLine: "Out of tries, 0 of 1 points",
        note: "You have no tries left on 4.6 Kolmio, so it can no longer be submitted.",
        buttons: SETTLED_BUTTONS,
        nextExercise: { id: exerciseId("Kuvio"), name: numbered("Kuvio") },
        actions: [...SETTLED_ACTIONS],
      },
    },
    {
      current: { name: "Kolmio", status: "closed", statusText: "Out of tries" },
      osa4Passed: 5,
      osa4Points: 4,
      osa4Due: DUE_IN_6_HOURS,
    },
  )
}

/** 5b: an Osa 3 exercise past its deadline. */
export function deadlinePassedState(): CourseState {
  return courseState(
    {
      notices: [],
      block: {
        ...WORKING_BLOCK,
        exerciseId: exerciseId("Kertoma"),
        name: numbered("Kertoma"),
        partName: "Osa 3",
        due: null,
        status: "closed",
        statusLine: "Deadline passed 2 days ago, 0 of 1 points",
        note: "The deadline of 3.5 Kertoma has passed, so it can no longer be submitted.",
        buttons: SETTLED_BUTTONS,
        nextExercise: { id: exerciseId("Vuorottele"), name: numbered("Vuorottele") },
        actions: [...SETTLED_ACTIONS],
      },
    },
    {
      current: { name: "Kertoma", status: "closed", statusText: "Deadline passed" },
      isOsa3Open: true,
    },
  )
}

/** Osa 4 with a row for each standing, the third one current. */
export function rowStatusesState(): CourseState {
  const state = courseState({ notices: [] })
  const statuses: [SidebarExerciseStatus, string | null][] = [
    ["notStarted", null],
    ["inProgress", "1/2"],
    ["testsPass", "Tests pass"],
    ["grading", "Grading…"],
    ["passed", "Passed 1/1"],
    ["closed", "Deadline passed"],
    ["inReview", "Awaiting review"],
    ["downloading", "Downloading…"],
    ["downloadFailed", "Download failed"],
    ["removed", "Removed"],
  ]
  return {
    ...state,
    parts: state.parts.map((candidate) =>
      candidate.key === "osa4"
        ? {
            ...candidate,
            exercises: candidate.exercises.map((row, index) => {
              const [status, statusText] = statuses[index] ?? ["notStarted", null]
              return {
                ...row,
                status,
                statusText,
                isCurrent: index === 2,
                accessibleStatus: ACCESSIBLE[status],
              }
            }),
          }
        : candidate,
    ),
  }
}

/** Passed, with nothing after it in the course. */
export function lastExerciseState(): CourseState {
  const state = passedState()
  const block = state.block as typeof WORKING_BLOCK
  return { ...state, block: { ...block, nextSteps: ["courseHome"], nextExercise: null } }
}

/** Logged out, so submitting needs a login first. */
export function loggedOutExerciseState(): CourseState {
  return courseState({
    account: null,
    notices: [],
    block: {
      ...WORKING_BLOCK,
      buttons: SETTLED_BUTTONS,
      nextSteps: ["logInToSubmit", "nextExercise"],
      actions: ["showResults", "submissionSize"],
    },
  })
}

/** A Java exercise, which Run Program does not run. */
export function javaExerciseState(): CourseState {
  return courseState({
    notices: [],
    block: {
      ...WORKING_BLOCK,
      primary: "runTests",
      buttons: ["exercisePage", "getHelp"],
    },
  })
}

/** 6: another folder is open, so the block leads back to the course. */
export function outsideWorkspaceState(): CourseState {
  const state = courseState(
    {
      block: {
        kind: "continue",
        exercise: {
          id: exerciseId("Risulaatikko"),
          name: numbered("Risulaatikko"),
          partName: "Osa 4",
          due: DUE_IN_6_DAYS,
        },
        isWorkspaceOpen: false,
        closesOpenFolder: true,
      },
    },
    {
      current: { name: "Risulaatikko", status: "inProgress", statusText: null, isCurrent: false },
    },
  )
  return {
    ...state,
    courses: state.courses.map((entry) => ({ ...entry, isOpenNow: false })),
    switchClosesOpenFolder: true,
  }
}

export const LOGGED_OUT_STATE: SidebarState = {
  screen: "loggedOut",
  isCheckingLogin: false,
  links: SIDEBAR_LINKS,
}

export const NO_COURSE_STATE: SidebarState = {
  screen: "noCourse",
  account: ACCOUNT,
  links: SIDEBAR_LINKS,
}
