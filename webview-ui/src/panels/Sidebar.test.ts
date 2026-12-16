import { fireEvent, render, screen, within } from "@testing-library/svelte"
import { tick } from "svelte"

import type { SidebarAction, SidebarPanel, SidebarState } from "../../../shared/lib"
import { dispatchToWebview, postedMessages } from "../test/setup"
import {
  COURSE_ID,
  courseState,
  exerciseId,
  gradingState,
  LOGGED_OUT_STATE,
  NEW_EXERCISES_NOTICE,
  NO_COURSE_STATE,
  deadlinePassedState,
  javaExerciseState,
  lastExerciseState,
  loggedOutExerciseState,
  outOfTriesState,
  outsideWorkspaceState,
  passedState,
  rowStatusesState,
  WORKING_BLOCK,
} from "../test/sidebarFixtures"
import { enterScreen } from "../utilities/uiState.svelte"
import Sidebar from "./Sidebar.svelte"

const PANEL: SidebarPanel = { id: 9, type: "Sidebar" }

/** Renders the sidebar showing `state`, once its `vscode-button`s have their roles and names. */
async function renderSidebar(state: SidebarState): Promise<void> {
  enterScreen(PANEL)
  render(Sidebar, { props: { panel: PANEL, initialState: state } })
  await settleElements()
}

async function settleElements(): Promise<void> {
  await tick()
  await Promise.all(
    [...document.querySelectorAll("vscode-button")].map(
      (element) => (element as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete,
    ),
  )
}

function isSecondary(element: HTMLElement): boolean {
  return (element as HTMLElement & { secondary: boolean }).secondary
}

/** The course dropdown, named by the course it shows. */
function courseTrigger(): HTMLElement {
  return screen.getByRole("button", { name: "Ohjelmoinnin perusteet 2027", expanded: false })
}

async function openCourseList() {
  await fireEvent.click(courseTrigger())
  return within(screen.getByRole("group", { name: "Course list" }))
}

function iconNames(element: HTMLElement): string[] {
  return [...element.querySelectorAll("vscode-icon")].map(
    (icon) => (icon as HTMLElement & { name: string }).name,
  )
}

function courseIdOf(title: string) {
  return courseState().courses.find((entry) => entry.title === title)?.id
}

/** Clicks the dismiss button of the notice that says `text`. */
async function dismissNotice(text: string): Promise<void> {
  const notice = screen.getByText(text).closest("li")
  const dismiss = notice?.querySelector(`vscode-toolbar-button[title="Dismiss"]`)
  if (!(dismiss instanceof HTMLElement)) {
    throw new TypeError(`No dismiss button for "${text}"`)
  }
  await fireEvent.click(dismiss)
}

/** The sidebar actions posted so far, in order. */
function sentActions(): SidebarAction[] {
  return postedMessages.mock.calls
    .map(([message]) => message as { type: string; action?: SidebarAction })
    .filter((message) => message.type === "sidebarAction")
    .map((message) => message.action as SidebarAction)
}

function exerciseAction(name: string, action: string): SidebarAction {
  return { kind: "exercise", exerciseId: exerciseId(name), action } as SidebarAction
}

function button(name: string | RegExp): HTMLElement {
  return screen.getByRole("button", { name })
}

suite("the sidebar", () => {
  suite("before a course", () => {
    test("says it is starting", async () => {
      await renderSidebar({ screen: "starting" })
      expect(screen.getByRole("heading", { level: 1, name: "TestMyCode" })).toBeInTheDocument()
      expect(screen.getByText("Starting TestMyCode…")).toBeInTheDocument()
    })

    test("offers the details, a retry and the logs when it could not start", async () => {
      await renderSidebar({ screen: "degraded" })
      await fireEvent.click(button("Show Details"))
      await fireEvent.click(button("Show Logs"))
      expect(postedMessages).toHaveBeenCalledWith({
        type: "runCommand",
        command: "tmc.viewInitializationErrorHelp",
      })
      expect(postedMessages).toHaveBeenCalledWith({ type: "runCommand", command: "tmc.logs" })
    })

    test("leads a new student to log in, with a link to create an account", async () => {
      await renderSidebar(LOGGED_OUT_STATE)
      expect(screen.getByRole("heading", { level: 1, name: "TestMyCode" })).toBeInTheDocument()
      await fireEvent.click(button("Log In with Your MOOC.fi Account"))
      expect(sentActions()).toEqual([{ kind: "logIn" }])

      await fireEvent.click(screen.getByRole("link", { name: "Create a MOOC.fi account" }))
      expect(postedMessages).toHaveBeenCalledWith({
        type: "openLinkInBrowser",
        url: "https://courses.mooc.fi/signup",
      })
      const steps = within(screen.getByRole("list", { name: "After you log in" }))
      expect(steps.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
        "Pick your course",
        "Open an exercise and write your solution",
        "Run the tests, then submit for points",
      ])
    })

    test("shows the login as under way while it is being checked", async () => {
      await renderSidebar({ ...LOGGED_OUT_STATE, isCheckingLogin: true } as SidebarState)
      expect(button(/^Log In with Your MOOC.fi Account/)).toHaveAttribute("aria-busy", "true")
    })

    test("opens help from the footer", async () => {
      await renderSidebar(LOGGED_OUT_STATE)
      const help = within(screen.getByRole("navigation", { name: "Help" }))
      await fireEvent.click(help.getByRole("button", { name: "Settings" }))
      await fireEvent.click(help.getByRole("button", { name: "Report a problem" }))
      expect(sentActions()).toEqual([{ kind: "openSettings" }])
      expect(postedMessages).toHaveBeenCalledWith({
        type: "runCommand",
        command: "workbench.action.openIssueReporter",
      })
    })

    test("asks a logged-in student to add a course", async () => {
      await renderSidebar(NO_COURSE_STATE)
      expect(screen.getByRole("heading", { level: 1, name: "Add your course" })).toBeInTheDocument()
      expect(screen.getByText("Logged in as Aino Virtanen")).toBeInTheDocument()
      await fireEvent.click(button("Add Course"))
      expect(sentActions()).toEqual([{ kind: "addCourse" }])
    })
  })

  suite("the exercise block", () => {
    test("names the exercise, its part and deadline, and how its tests went", async () => {
      await renderSidebar(courseState())
      expect(
        within(screen.getByRole("region", { name: "Current exercise" })).getByRole("heading", {
          level: 1,
          name: "4.3 Risulaatikko",
        }),
      ).toBeInTheDocument()
      expect(screen.getAllByText("due in 6 days")[0]?.closest("time")).toHaveAttribute(
        "datetime",
        "2026-10-07T20:59:00Z",
      )
      expect(screen.getByText("2 of 4 tests pass on your computer")).toBeInTheDocument()
    })

    test("leads a Python exercise with Run Program, and offers the exercise page beside it", async () => {
      await renderSidebar(courseState())
      expect(isSecondary(button("Run Program"))).toBe(false)
      for (const name of ["Exercise Page", "Run Tests", "Get Help", "Model Solution"]) {
        expect(isSecondary(button(name))).toBe(true)
      }
      expect(screen.queryByRole("button", { name: "Submit" })).not.toBeInTheDocument()
      await fireEvent.click(button("Run Program"))
      await fireEvent.click(button("Exercise Page"))
      await fireEvent.click(button("Run Tests"))
      await fireEvent.click(button("Get Help"))
      await fireEvent.click(button("Model Solution"))
      await fireEvent.click(button("Next Exercise"))
      expect(sentActions()).toEqual([
        exerciseAction("Risulaatikko", "runProgram"),
        exerciseAction("Risulaatikko", "exercisePage"),
        exerciseAction("Risulaatikko", "runTests"),
        exerciseAction("Risulaatikko", "getHelp"),
        exerciseAction("Risulaatikko", "modelSolution"),
        exerciseAction("Risuneliö", "open"),
      ])
    })

    test("leads an exercise in another language with Run Tests", async () => {
      await renderSidebar(javaExerciseState())
      expect(isSecondary(button("Run Tests"))).toBe(false)
      expect(screen.queryByRole("button", { name: "Run Program" })).not.toBeInTheDocument()
    })

    test("renders only the buttons the exercise has, with no placeholder for a missing one", async () => {
      await renderSidebar(passedState())
      expect(screen.queryByRole("button", { name: "Get Help" })).not.toBeInTheDocument()
      expect(document.querySelector(".empty-slot")).toBeNull()
      expect(button("Model Solution")).toBeInTheDocument()
    })

    test("orders the block's buttons primary, menu, reference, then next steps", async () => {
      await renderSidebar(courseState())
      const names = within(screen.getByRole("region", { name: "Current exercise" }))
        .getAllByRole("button")
        .map((element) => element.getAttribute("aria-label") ?? element.textContent?.trim())
      expect(names).toEqual([
        "Run Program",
        "More Actions",
        "Run Tests",
        "Exercise Page",
        "Get Help",
        "Model Solution",
        "Next Exercise",
      ])
    })

    test("renders no lane for buttons it has none of", async () => {
      await renderSidebar(courseState({ block: { ...WORKING_BLOCK, buttons: [], nextSteps: [] } }))
      expect(document.querySelector(".reference")).toBeNull()
      expect(document.querySelector(".next")).toBeNull()
    })

    test("puts Submit and the rarer actions behind More, with Reset set apart last", async () => {
      await renderSidebar(courseState())
      await fireEvent.click(button("More Actions"))
      const menu = within(screen.getByRole("menu"))
      expect(menu.getAllByRole("menuitem").map((item) => item.textContent?.trim())).toEqual([
        "Show Results",
        "Submission History",
        "Submission Size",
        "Submit",
        "Reset Exercise…",
      ])
      expect(menu.getByRole("separator")).toBeInTheDocument()
      await fireEvent.click(menu.getByRole("menuitem", { name: "Submit" }))
      expect(sentActions()).toEqual([exerciseAction("Risulaatikko", "submit")])
    })

    test("holds Run Tests while the grading runs, and says why", async () => {
      await renderSidebar(gradingState())
      const runTests = button("Run Tests")
      expect(runTests).toHaveAttribute("disabled")
      expect(runTests).toHaveAccessibleDescription(
        "You can run the tests again once the grading is done.",
      )
      expect(screen.getByLabelText("Submitting 4.3 Risulaatikko")).toBeInTheDocument()
      expect(screen.getByText("Submitted. Grading takes a moment.")).toBeInTheDocument()
    })

    test("moves on to the next exercise once the exercise is passed", async () => {
      await renderSidebar(passedState())
      const next = button("Next Exercise")
      expect(isSecondary(next)).toBe(true)
      expect(isSecondary(button("Run Program"))).toBe(false)
      await fireEvent.click(next)
      expect(sentActions()).toEqual([exerciseAction("Risuneliö", "open")])
    })

    test("leads back to the course from a passed last exercise", async () => {
      await renderSidebar(lastExerciseState())
      expect(screen.queryByRole("button", { name: "Next Exercise" })).not.toBeInTheDocument()
      await fireEvent.click(button("Course Home"))
      expect(sentActions()).toEqual([exerciseAction("Risulaatikko", "courseHome")])
    })

    test("logged out, offers to log in to submit beside the next exercise", async () => {
      await renderSidebar(loggedOutExerciseState())
      await fireEvent.click(button("Log In to Submit"))
      expect(sentActions()).toEqual([exerciseAction("Risulaatikko", "logInToSubmit")])
      expect(button("Next Exercise")).toBeInTheDocument()
    })

    test("marks a deadline within a day in the warning color, and says why submitting is over", async () => {
      await renderSidebar(outOfTriesState())
      expect(screen.getByText("Out of tries, 0 of 1 points")).toBeInTheDocument()
      expect(
        screen.getByText("You have no tries left on 4.6 Kolmio, so it can no longer be submitted."),
      ).toBeInTheDocument()
      for (const due of screen.getAllByText("due in 6 hours")) {
        expect(due).toHaveClass("is-soon")
      }
    })

    test("leaves out Get Help, Submit and Reset once the exercise is closed", async () => {
      await renderSidebar(deadlinePassedState())
      expect(screen.getByRole("heading", { level: 1, name: "3.5 Kertoma" })).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "Get Help" })).not.toBeInTheDocument()
      await fireEvent.click(button("More Actions"))
      expect(screen.getAllByRole("menuitem").map((item) => item.textContent?.trim())).toEqual([
        "Show Results",
        "Submission History",
        "Submission Size",
      ])
      expect(screen.getByRole("treeitem", { name: "3.5 Kertoma, closed" })).toHaveAttribute(
        "aria-current",
        "true",
      )
    })

    test("marks passing tests not yet submitted with their own icon", async () => {
      await renderSidebar(rowStatusesState())
      const testsPass = screen.getByRole("treeitem", { current: true })
      const withCheck = screen
        .getAllByRole("treeitem")
        .filter((row) => iconNames(row).includes("check"))
      expect(withCheck).toEqual([testsPass])
    })

    test("leads back into the course from another folder, saying that folder closes", async () => {
      await renderSidebar(outsideWorkspaceState())
      expect(
        screen.getByRole("heading", { level: 1, name: "Continue with 4.3 Risulaatikko" }),
      ).toBeInTheDocument()
      expect(
        screen.getByText("The folder you have open now closes when the course opens."),
      ).toBeInTheDocument()
      await fireEvent.click(button("Open Course Workspace"))
      expect(sentActions()).toEqual([exerciseAction("Risulaatikko", "open")])
    })

    test("opens the course workspace when nothing is left to continue with", async () => {
      await renderSidebar(
        courseState({
          block: {
            kind: "continue",
            exercise: null,
            isWorkspaceOpen: false,
            closesOpenFolder: false,
          },
        }),
      )
      await fireEvent.click(button("Open Course Workspace"))
      expect(sentActions()).toEqual([
        { kind: "course", courseId: COURSE_ID, action: "openCourseWorkspace" },
      ])
    })
  })

  suite("the exercise list", () => {
    test("names each row with its state for screen readers", async () => {
      await renderSidebar(courseState())
      const current = screen.getByRole("treeitem", { name: "4.3 Risulaatikko, in progress" })
      expect(current).toHaveAttribute("aria-current", "true")
      expect(within(current).getByText("2 of 4 tests")).toBeInTheDocument()
      expect(screen.getByRole("treeitem", { name: "Osa 4 due in 6 days" })).toHaveAttribute(
        "aria-expanded",
        "true",
      )
    })

    test("is one tab stop, starting on the current exercise", async () => {
      await renderSidebar(courseState())
      const focusable = screen
        .getAllByRole("treeitem")
        .filter((item) => item.getAttribute("tabindex") === "0")
      expect(focusable).toEqual([screen.getByRole("treeitem", { name: /^4\.3 Risulaatikko,/ })])
    })

    test("moves with the arrow keys, closes a part with Left and opens rows with Enter", async () => {
      await renderSidebar(courseState())
      const current = screen.getByRole("treeitem", { name: /^4\.3 Risulaatikko,/ })
      current.focus()
      await fireEvent.keyDown(current, { key: "ArrowDown" })
      const next = screen.getByRole("treeitem", { name: /^4\.4 Risuneliö,/ })
      expect(next).toHaveFocus()
      await fireEvent.keyDown(next, { key: "Enter" })
      expect(sentActions()).toEqual([exerciseAction("Risuneliö", "open")])

      await fireEvent.keyDown(next, { key: "ArrowLeft" })
      const part = screen.getByRole("treeitem", { name: /^Osa 4 / })
      expect(part).toHaveFocus()
      await fireEvent.keyDown(part, { key: "ArrowLeft" })
      expect(part).toHaveAttribute("aria-expanded", "false")
      expect(screen.queryByRole("treeitem", { name: /^4\.4 Risuneliö,/ })).not.toBeInTheDocument()
      await fireEvent.keyDown(part, { key: "ArrowRight" })
      expect(part).toHaveAttribute("aria-expanded", "true")

      await fireEvent.keyDown(part, { key: "Home" })
      expect(screen.getByRole("treeitem", { name: "Osa 1" })).toHaveFocus()
    })

    test("opens a part from its header and remembers it", async () => {
      await renderSidebar(courseState())
      expect(screen.queryByRole("treeitem", { name: /^1\.1 Hymiö,/ })).not.toBeInTheDocument()
      await fireEvent.click(screen.getByText("Osa 1"))
      expect(screen.getByRole("treeitem", { name: /^1\.1 Hymiö,/ })).toBeInTheDocument()
    })

    test("lists a locked part with the reason it is locked", async () => {
      await renderSidebar(courseState())
      const locked = screen.getByRole("treeitem", { name: "Osa 5, locked" })
      expect(locked).toHaveAccessibleDescription("Opens at 9.75 points in Osa 4. You have 2.")
      expect(locked).not.toHaveAttribute("aria-expanded")
    })

    test("shows no points on the part headers", async () => {
      await renderSidebar(courseState())
      expect(screen.queryByText(/of 38/)).not.toBeInTheDocument()
    })

    test("shows a spinner on a row from its click until the host answers", async () => {
      await renderSidebar(courseState())
      const row = screen.getByRole("treeitem", { name: /^4\.4 Risuneliö,/ })
      expect(row).not.toHaveAttribute("aria-busy")
      await fireEvent.click(row)
      expect(row).toHaveAttribute("aria-busy", "true")
      expect(iconNames(row)).toEqual(["loading"])
    })

    test("keeps a locked part's reason readable", async () => {
      await renderSidebar(courseState())
      const reason = screen.getByText("Opens at 9.75 points in Osa 4. You have 2.")
      expect(reason.closest("[aria-hidden=true]")).toBeNull()
    })

    test("gives tests passing its own glyph", async () => {
      const state = courseState()
      const part = state.parts[3]!
      state.parts[3] = {
        ...part,
        exercises: part.exercises.map((row) =>
          row.name === "4.6 Kolmio" ? { ...row, status: "testsPass" } : row,
        ),
      }
      await renderSidebar(state)
      const row = screen.getByRole("treeitem", { name: /^4\.6 Kolmio,/ })
      expect(iconNames(row)).toEqual(["check"])
    })

    test("links the exercises done in the browser to the course page", async () => {
      const state = courseState()
      const [first] = state.parts
      state.parts[0] = {
        ...first!,
        isDefaultOpen: true,
        unlistedExercises: { count: 3, url: "https://ohjelmointi-27.mooc.fi/osa-1" },
      }
      await renderSidebar(state)
      await fireEvent.click(screen.getByText("3 more not in VS Code"))
      expect(postedMessages).toHaveBeenCalledWith({
        type: "openLinkInBrowser",
        url: "https://ohjelmointi-27.mooc.fi/osa-1",
      })
    })
  })

  suite("failure notices", () => {
    test("offer the failure's remedies and its details", async () => {
      await renderSidebar(
        courseState({
          notices: [
            {
              kind: "failure",
              serial: 3,
              text: "Could not submit. The submission is too large.",
              tone: "error",
              detailsId: "details-3",
              actions: [{ label: "Show Submission Size", command: "tmc.showSubmissionSize" }],
            },
          ],
        }),
      )
      await fireEvent.click(button("Show Submission Size"))
      await fireEvent.click(button("Show Details"))
      expect(postedMessages).toHaveBeenCalledWith({
        type: "runCommand",
        command: "tmc.showSubmissionSize",
      })
      expect(postedMessages).toHaveBeenCalledWith({
        type: "showErrorDetails",
        detailsId: "details-3",
      })
    })
  })

  suite("soft deadlines", () => {
    test("the list ends with what missing a soft deadline costs", async () => {
      const base = courseState()
      const penalty =
        "An exercise submitted after its soft deadline still counts, but awards only 75% of its points."
      await renderSidebar({ ...base, course: { ...base.course, softDeadlinePenalty: penalty } })
      expect(screen.getByText(penalty)).toBeInTheDocument()
    })

    test("a course without soft deadlines has no footnote", async () => {
      await renderSidebar(courseState())
      expect(screen.queryByText(/soft deadline still counts/)).not.toBeInTheDocument()
    })
  })

  suite("notices", () => {
    test("show new exercises, focusing the first of them", async () => {
      await renderSidebar(courseState())
      const notices = within(screen.getByRole("list", { name: "Notices" }))
      expect(notices.queryByRole("button", { name: "Download" })).not.toBeInTheDocument()
      await fireEvent.click(notices.getByRole("button", { name: "Show" }))
      await tick()
      expect(screen.getByRole("treeitem", { name: /^4\.36 Arvosanatilasto,/ })).toHaveFocus()
    })

    test("offer Download only when the new exercises wait for one", async () => {
      await renderSidebar(
        courseState({ notices: [{ ...NEW_EXERCISES_NOTICE, canDownload: true }] }),
      )
      await fireEvent.click(button("Download"))
      await dismissNotice("4 new exercises in Osa 4")
      expect(sentActions()).toEqual([
        { kind: "course", courseId: COURSE_ID, action: "downloadNewExercises" },
        { kind: "course", courseId: COURSE_ID, action: "dismissNewExercises" },
      ])
    })

    test("show one Install for each missing language extension", async () => {
      await renderSidebar(
        courseState({
          notices: [
            { kind: "languageExtension", text: "Install Python.", extensionId: "ms-python.python" },
            { kind: "languageExtension", text: "Install Java.", extensionId: "redhat.java" },
          ],
        }),
      )
      const notices = within(screen.getByRole("list", { name: "Notices" }))
      expect(notices.getAllByRole("button", { name: "Install" })).toHaveLength(2)
    })

    test("retry a failed update by updating the course", async () => {
      await renderSidebar(
        courseState({
          notices: [
            {
              kind: "updateFailed",
              text: "Couldn't update Viiva. The server ran into a problem.",
              exerciseId: exerciseId("Viiva"),
            },
          ],
        }),
      )
      await fireEvent.click(button("Try Again"))
      expect(sentActions()).toEqual([
        { kind: "course", courseId: COURSE_ID, action: "updateExercises" },
      ])
    })

    test("carry their one next step", async () => {
      await renderSidebar(
        courseState({
          notices: [
            { kind: "loggedOut", text: "Log in to submit." },
            { kind: "restricted", text: "Trust this workspace to run the tests." },
            { kind: "offline", text: "Could not reach the server." },
            {
              kind: "languageExtension",
              text: "Install the Python extension.",
              extensionId: "ms-python.python",
            },
          ],
        }),
      )
      await fireEvent.click(button("Log In"))
      await fireEvent.click(button("Trust Workspace"))
      await fireEvent.click(button("Try Again"))
      await fireEvent.click(button("Install"))
      expect(sentActions()).toEqual([
        { kind: "logIn" },
        { kind: "trustWorkspace" },
        { kind: "refresh" },
        { kind: "installLanguageExtension", extensionId: "ms-python.python" },
      ])
    })
  })

  suite("the course dropdown", () => {
    test("opens the course list over the exercises and closes on Escape", async () => {
      await renderSidebar(courseState())
      const trigger = courseTrigger()
      expect(trigger).toHaveAttribute("aria-haspopup", "listbox")
      expect(screen.queryByRole("meter")).not.toBeInTheDocument()

      await fireEvent.click(trigger)
      await tick()
      const listbox = screen.getByRole("listbox", { name: "Courses" })
      expect(trigger).toHaveAttribute("aria-expanded", "true")
      expect(trigger).toHaveAttribute("aria-controls", listbox.id)
      const shown = within(listbox).getByRole("option", {
        name: "Ohjelmoinnin perusteet 2027, open now",
      })
      expect(shown).toHaveAttribute("aria-selected", "true")
      expect(shown).toHaveFocus()
      expect(
        screen.getByText("Choose a course to open it. The course that is open now closes."),
      ).toBeInTheDocument()

      await fireEvent.keyDown(shown, { key: "ArrowDown" })
      const next = within(listbox).getByRole("option", { name: /^Ohjelmoinnin jatkokurssi 2027/ })
      expect(next).toHaveFocus()
      await fireEvent.keyDown(next, { key: "Escape" })
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
      expect(trigger).toHaveFocus()
    })

    test("groups the courses by where they come from", async () => {
      await renderSidebar(courseState())
      await fireEvent.click(courseTrigger())
      const listbox = within(screen.getByRole("listbox", { name: "Courses" }))
      expect(listbox.getByRole("group", { name: "MOOC.fi" })).toBeInTheDocument()
      expect(
        within(listbox.getByRole("group", { name: "TMC (legacy)" })).getByRole("option", {
          name: /^Java Programming I/,
        }),
      ).toBeInTheDocument()
    })

    test("switches course, enrolls again, adds a course and logs out", async () => {
      await renderSidebar(courseState())
      await fireEvent.click(
        (await openCourseList()).getByRole("option", { name: /^Tietokantojen perusteet/ }),
      )
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
      await fireEvent.click((await openCourseList()).getByRole("button", { name: "Enroll Again" }))
      await fireEvent.click((await openCourseList()).getByRole("button", { name: "Add Course" }))
      await fireEvent.click((await openCourseList()).getByRole("button", { name: "Log Out" }))
      expect(sentActions()).toEqual([
        { kind: "selectCourse", courseId: courseIdOf("Tietokantojen perusteet") },
        { kind: "enrollAgain", courseId: courseIdOf("Data Analysis with Python 2026") },
        { kind: "addCourse" },
        { kind: "logOut" },
      ])
    })

    test("closes on a click outside it", async () => {
      await renderSidebar(courseState())
      await fireEvent.click(courseTrigger())
      expect(screen.getByRole("listbox")).toBeInTheDocument()
      await fireEvent.pointerDown(screen.getByRole("heading", { level: 1 }))
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
    })

    test("offers the course's own actions in a menu", async () => {
      await renderSidebar(courseState())
      await fireEvent.click(button("Course Actions"))
      const menu = within(screen.getByRole("menu"))
      await fireEvent.click(menu.getByRole("menuitem", { name: "Open Course Material" }))
      expect(postedMessages).toHaveBeenCalledWith({
        type: "openLinkInBrowser",
        url: "https://ohjelmointi-27.mooc.fi",
      })
      await fireEvent.click(button("Course Actions"))
      await fireEvent.click(screen.getByRole("menuitem", { name: "Remove Course…" }))
      expect(sentActions()).toEqual([
        { kind: "course", courseId: COURSE_ID, action: "removeCourse" },
      ])
    })
  })

  test("shows each state the host sends", async () => {
    await renderSidebar(courseState())
    dispatchToWebview({ type: "sidebarState", target: PANEL, state: passedState() })
    await settleElements()
    expect(screen.getByText("Passed, 1 of 1 points")).toBeInTheDocument()
  })

  test("tells the host which panel acted, and waits for it to settle", async () => {
    await renderSidebar(courseState())
    await fireEvent.click(button("Run Tests"))
    await settleElements()
    expect(postedMessages).toHaveBeenCalledWith({
      type: "sidebarAction",
      sourcePanel: PANEL,
      actionId: expect.any(Number),
      action: exerciseAction("Risulaatikko", "runTests"),
    })
    expect(button(/^Run Tests/)).toHaveAttribute("aria-busy", "true")
    await fireEvent.click(button(/^Run Tests/))
    expect(sentActions()).toHaveLength(1)
  })
})
