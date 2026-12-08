import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type { CourseIdentifier, LocalCourseData } from "../../../shared/lib"
import { LocalCourseData as LocalCourseDataNs } from "../../../shared/lib"
import { refreshCourseFor } from "../../actions/refreshCourse"
import type { ReadyActionContext } from "../../actions/types"
import { enrollOnCourse } from "../../commands/enrollOnCourse"
import { MOOC_BACKEND_URL } from "../../config/constants"
import type { UserData } from "../../config/userdata"
import { moocCourseExercise, moocLocalCourse } from "../fixtures/courses"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"

vi.mock("../../actions/refreshCourse", () => ({
  refreshCourseFor: vi.fn(async () => Ok({ isUpdated: true, warnings: [] })),
}))

const PAGE = "https://courses.mooc.fi/org/uh-cs/courses/python/chapter-1/loops"

function courseWithPage(id: string, notEnrolled: boolean): LocalCourseData {
  return moocLocalCourse({
    id,
    exercises: [moocCourseExercise({ pageUrl: PAGE.replace("python", id) })],
    ...(notEnrolled ? { notEnrolled: true } : {}),
  })
}

function contextWith(courses: LocalCourseData[]): ReadyActionContext {
  const [dialog] = createDialogMock()
  return {
    ...createMockActionContext({
      startup: {
        userData: {
          getCourses: () => courses,
          getCourse: (id: CourseIdentifier) => {
            const found = courses.find(
              (course) =>
                JSON.stringify(LocalCourseDataNs.getCourseId(course)) === JSON.stringify(id),
            )
            return found ? Ok(found) : Err(new Error("no such course"))
          },
        } as unknown as UserData,
      },
    }),
    dialog,
  }
}

suite("enrollOnCourse", function () {
  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("refreshes the course once the student comes back to VS Code from the page", async function () {
    const vscodeModule: object = vscode
    Object.defineProperty(vscodeModule, "env", {
      value: { openExternal: vi.fn(async () => true) },
      configurable: true,
    })
    let onFocus: ((state: { focused: boolean }) => void) | undefined
    vi.spyOn(vscode.window, "onDidChangeWindowState").mockImplementation((listener) => {
      onFocus = listener as typeof onFocus
      return { dispose: () => (onFocus = undefined) }
    })
    const refused = courseWithPage("refused", true)
    const context = contextWith([refused])

    await enrollOnCourse(context)
    onFocus?.({ focused: true })
    onFocus?.({ focused: false })
    expect(refreshCourseFor).not.toHaveBeenCalled()
    onFocus?.({ focused: true })
    onFocus?.({ focused: true })

    expect(refreshCourseFor).toHaveBeenCalledExactlyOnceWith(
      context,
      LocalCourseDataNs.getCourseId(refused),
    )
  })

  test("opens the page of the one course courses.mooc.fi refused the student on", async function () {
    const openExternal = vi.fn(async () => true)
    const vscodeModule: object = vscode
    Object.defineProperty(vscodeModule, "env", { value: { openExternal }, configurable: true })

    await enrollOnCourse(
      contextWith([courseWithPage("enrolled", false), courseWithPage("refused", true)]),
    )

    expect(openExternal).toHaveBeenCalledOnce()
    expect(String((openExternal.mock.calls[0] as unknown[])[0])).toBe(
      "https://courses.mooc.fi/org/uh-cs/courses/refused",
    )
  })

  test("opens courses.mooc.fi itself for a course with no page of its own", async function () {
    const openExternal = vi.fn(async () => true)
    const vscodeModule: object = vscode
    Object.defineProperty(vscodeModule, "env", { value: { openExternal }, configurable: true })
    const context = contextWith([
      moocLocalCourse({ id: "pageless", exercises: [], notEnrolled: true }),
    ])

    await enrollOnCourse(context)

    expect(String((openExternal.mock.calls[0] as unknown[])[0])).toBe(`${MOOC_BACKEND_URL}/`)
    expect(context.dialog.notification).not.toHaveBeenCalled()
  })
})
