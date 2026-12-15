import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"

import type { ExerciseIdentifier } from "../../shared/lib"
import { LocalCourseData } from "../../shared/lib"
import { displayNameOf } from "../api/workspaceManager"
import { CourseAccessLostError } from "../errors"
import { actionRegistry, exerciseOperation, resultsScreenOf } from "../ui/actionRegistry"
import { saveExerciseDocuments } from "../window/exerciseDocuments"
import { answerProofNote } from "./answerProof"
import { checkAiUse } from "./checkAiUse"
import { checkWorkspaceTrust } from "./checkWorkspaceTrust"
import { fingerprintStudentFiles } from "./keptCopies"
import { storedExerciseInEditor } from "./storedExercise"
import type { ReadyActionContext } from "./types"

/** A paste link, and whether it is an earlier paste's, reused because the code is unchanged. */
export interface PasteLink {
  link: string
  isReused: boolean
}

/**
 * Sends an exercise to its backend's paste service and returns the link, or the last paste's
 * link when the student files are unchanged since it.
 *
 * Reports nothing: the caller shows the failure where the user asked from. A paste without a
 * link is an `Err`, never an empty `Ok`. Errs with `AiUseRefusedError` while AI assistance may
 * be on, `WorkspaceUntrustedError` in Restricted Mode, `BrowserOnlyExerciseError` for an exercise
 * now done on the course page, and `CourseAccessLostError` while the backend refuses the course.
 */
export async function pasteExercise(
  actionContext: ReadyActionContext,
  exerciseId: ExerciseIdentifier,
): Promise<Result<PasteLink, Error>> {
  const { keptCopies, langs, userData, workspaceManager } = actionContext.startup

  const exercise = workspaceManager.getExercise(exerciseId)
  if (!exercise) {
    return Err(new Error("The exercise is not downloaded."))
  }
  const label = `Getting a link to ${displayNameOf(exercise)}`
  // Claimed before the checks, which can wait on the network, so the screen shows it at once.
  return actionRegistry.start(
    exerciseOperation(exerciseId, "pasting", label, {
      kind: "screen",
      screen: resultsScreenOf(exercise),
    }),
    async (run): Promise<Result<PasteLink, Error>> => {
      const course = userData.getCourse(exercise.courseId)
      switch (course.ok ? LocalCourseData.getAccessLoss(course.val) : undefined) {
        case "forbidden":
          return Err(
            new CourseAccessLostError(
              `You no longer have access to this course, so ${displayNameOf(exercise)} cannot be sent for help.`,
            ),
          )
        case "notFound":
          return Err(
            new CourseAccessLostError(
              `This course no longer exists, so ${displayNameOf(exercise)} cannot be sent for help.`,
            ),
          )
      }
      if (course.ok && LocalCourseData.isMoocExam(course.val)) {
        return Err(new Error("Get Help is not available in an exam."))
      }
      const stored = userData.getExercise(exerciseId)
      if (stored.ok) {
        const inEditor = await storedExerciseInEditor(
          actionContext,
          exercise,
          stored.val,
          "sent for help",
        )
        if (inEditor.err) {
          return inEditor
        }
      }
      const trusted = checkWorkspaceTrust(actionContext)
      if (trusted.err) {
        return trusted
      }
      const allowed = await checkAiUse(actionContext, exercise)
      if (allowed.err) {
        return allowed
      }

      const saved = await saveExerciseDocuments(exercise)
      if (saved.err) {
        return saved
      }
      const fingerprint = await fingerprintStudentFiles(actionContext, exercise)
      const earlierLink = keptCopies.pasteLink(exerciseId, fingerprint)
      if (earlierLink !== undefined) {
        return Ok({ link: earlierLink, isReused: true })
      }
      const pasteResult = await langs.paste(exerciseId, exercise.uri.fsPath, (proof) => {
        const note = answerProofNote(proof)
        if (note) {
          run.relabel(`${label}. ${note}`)
        }
      })
      if (pasteResult.err) {
        return pasteResult
      }
      const link = pasteResult.val
      if (link === "") {
        return new Err(new Error("The server did not answer with a paste link."))
      }
      if (fingerprint !== undefined) {
        await keptCopies.recordPaste(exerciseId, { fingerprint, link })
      }
      return Ok({ link, isReused: false })
    },
  )
}
