import { Ok, Result } from "ts-results"

import type { CourseIdentifier, ExerciseIdentifier } from "../../shared/lib"
import type { Warned } from "../api/withOperation"
import type { DownloadProgressPlace } from "./downloadOrUpdateExercises"
import { downloadOrUpdateExercises } from "./downloadOrUpdateExercises"
import { refreshLocalExercises } from "./refreshLocalExercises"
import type { ReadyActionContext } from "./types"

/**
 * Downloads exercises of one course, clears them from its new-exercise list and rescans the
 * disk. Errs, with nothing downloaded, only while some exercises are busy with another
 * operation; any other failure is a warning.
 *
 * For exercises already on disk, see `downloadExerciseUpdates`.
 */
export async function downloadCourseExercises(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
  exerciseIds: ExerciseIdentifier[],
  progressPlace?: DownloadProgressPlace,
): Promise<Result<Warned, Error>> {
  const { userData } = actionContext.startup
  const downloaded = await downloadOrUpdateExercises(actionContext, exerciseIds, courseId, {
    progressPlace,
  })
  if (downloaded.err) {
    return downloaded
  }
  const refreshed = Result.all(
    await userData.clearFromNewExercises(courseId, downloaded.val.successful),
    await refreshLocalExercises(actionContext, undefined, true),
  )
  const { warnings } = downloaded.val
  if (refreshed.err) {
    warnings.push({
      headline: "Could not update the list of exercises on this computer.",
      error: refreshed.val,
    })
  }
  return Ok({ warnings })
}
