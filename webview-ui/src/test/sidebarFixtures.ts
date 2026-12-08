// Sidebar states for the component tests and the visual harness, after the design mockups: a
// mooc course of seven parts, Osa 4 with its 38 exercises, the student at Risulaatikko.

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

const ACCESSIBLE: Record<SidebarExerciseStatus, string> = {
  notStarted: "not started",
  inProgress: "in progress",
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
    name,
    status,
    statusText: null,
    isCurrent: false,
    isNew: false,
    isOnDisk: true,
    isUpdateable: false,
    accessibleStatus: ACCESSIBLE[status],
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
  awarded: number,
  available: number,
  exercises: SidebarExerciseRow[],
  overrides: Partial<SidebarPart> = {},
): SidebarPart {
  return {
    key,
    name: key.replace("osa", "Osa "),
    points: { awarded, available },
    due: null,
    isDefaultOpen: false,
    locked: null,
    exercises,
    browserExercises: null,
    ...overrides,
  }
}

function withCurrent(rows: SidebarExerciseRow[], current: Current | undefined) {
  return rows.map((row) =>
    current && row.name === current.name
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
      14,
      34,
      OSA1.map((name) => exerciseRow(name, "passed")),
    ),
    part(
      "osa2",
      9,
      33,
      OSA2.map((name) => exerciseRow(name, "passed")),
    ),
    part(
      "osa3",
      8,
      33,
      withCurrent(
        OSA3.map((name) => exerciseRow(name, OSA3_CLOSED.has(name) ? "closed" : "passed")),
        current,
      ),
      { isDefaultOpen: isOsa3Open, due: isOsa3Open ? DEADLINE_PASSED : null },
    ),
    part(
      "osa4",
      osa4Points,
      38,
      withCurrent(
        OSA4.map((name, index) => exerciseRow(name, index < osa4Passed ? "passed" : "notStarted")),
        current,
      ),
      { isDefaultOpen: true, due: osa4Due },
    ),
    part("osa5", 0, 34, [], {
      locked: { reason: `Opens at 9.75 points in Osa 4. You have ${osa4Points}.` },
    }),
    part("osa6", 0, 30, [], { locked: { reason: null } }),
    part("osa7", 0, 27, [], { locked: { reason: null } }),
  ]
}

function segmentsOf(parts: SidebarPart[]) {
  return parts.map(({ points, locked }) => ({
    awarded: points.awarded,
    available: points.available,
    isLocked: locked !== null,
  }))
}

function courseEntry(
  title: string,
  awarded: number,
  partSizes: [number, number][],
  overrides: Partial<SidebarCourseEntry> = {},
): SidebarCourseEntry {
  return {
    id: makeMoocKind({ moocCourseId: title }),
    title,
    backend: "mooc",
    distinction: null,
    awardedPoints: awarded,
    availablePoints: partSizes.reduce((sum, [, available]) => sum + available, 0),
    segments: partSizes.map(([partAwarded, available]) => ({
      awarded: partAwarded,
      available,
      isLocked: false,
    })),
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
  name: "Risulaatikko",
  partName: "Osa 4",
  due: DUE_IN_6_DAYS,
  status: "inProgress",
  statusLine: "2 of 4 tests pass on your computer",
  rightButton: "submit",
  primary: "runTests",
  isSubmitting: false,
  nextExercise: { id: exerciseId("Risuneliö"), name: "Risuneliö" },
  actions: [
    "showResults",
    "getHelp",
    "exercisePage",
    "submissionHistory",
    "modelSolution",
    "reset",
  ],
}

/** State 3: in the course workspace, two of four tests passing on the student's computer. */
export function courseState(overrides: Partial<CourseState> = {}, list?: ListOptions): CourseState {
  const parts = courseParts(
    list ?? { current: { name: "Risulaatikko", status: "inProgress", statusText: "2 of 4 tests" } },
  )
  const awarded = parts.reduce((sum, { points }) => sum + points.awarded, 0)
  const shownEntry = courseEntry("Ohjelmoinnin perusteet 2027", awarded, [], {
    id: COURSE_ID,
    availablePoints: 229,
    segments: segmentsOf(parts),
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
      awardedPoints: awarded,
      availablePoints: 229,
      segments: segmentsOf(parts),
      materialUrl: "https://ohjelmointi-27.mooc.fi",
      isWorkspaceOpen: true,
      actions: ["downloadAllExercises", "closeCompletedExercises", "removeCourse"],
    },
    switchClosesOpenFolder: true,
    courses: [
      shownEntry,
      courseEntry("Ohjelmoinnin jatkokurssi 2027", 0, [
        [0, 30],
        [0, 28],
        [0, 26],
        [0, 28],
        [0, 26],
        [0, 24],
      ]),
      courseEntry("Tietokantojen perusteet", 14, [
        [10, 14],
        [4, 16],
        [0, 16],
        [0, 14],
      ]),
      courseEntry("Data Analysis with Python 2026", 0, [], {
        problem: {
          kind: "notEnrolled",
          text: "You are no longer enrolled",
          action: "enrollAgain",
        },
      }),
      courseEntry(
        "Java Programming I",
        96,
        [
          [36, 36],
          [34, 34],
          [26, 34],
          [0, 34],
          [0, 34],
          [0, 34],
          [0, 34],
        ],
        { id: makeTmcKind({ courseId: 600 }), backend: "tmc" },
      ),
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
        primary: "right",
        isSubmitting: true,
      },
    },
    { current: { name: "Risulaatikko", status: "grading", statusText: "Grading…" } },
  )
}

const SETTLED_ACTIONS = [
  "showResults",
  "modelSolution",
  "exercisePage",
  "submissionHistory",
] as const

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
        rightButton: "nextExercise",
        primary: "right",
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
        name: "Kolmio",
        due: DUE_IN_6_HOURS,
        status: "closed",
        statusLine: "Out of tries, 0 of 1 points",
        rightButton: "nextExercise",
        primary: "right",
        nextExercise: { id: exerciseId("Kuvio"), name: "Kuvio" },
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
        name: "Kertoma",
        partName: "Osa 3",
        due: null,
        status: "closed",
        statusLine: "Deadline passed 2 days ago, 0 of 1 points",
        rightButton: "nextExercise",
        primary: "right",
        nextExercise: { id: exerciseId("Vuorottele"), name: "Vuorottele" },
        actions: [...SETTLED_ACTIONS],
      },
    },
    {
      current: { name: "Kertoma", status: "closed", statusText: "Deadline passed" },
      isOsa3Open: true,
    },
  )
}

/** 6: another folder is open, so the block leads back to the course. */
export function outsideWorkspaceState(): CourseState {
  const state = courseState(
    {
      block: {
        kind: "continue",
        exercise: {
          id: exerciseId("Risulaatikko"),
          name: "Risulaatikko",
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
    course: { ...state.course, isWorkspaceOpen: false },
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
