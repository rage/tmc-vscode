import { countOf } from "../../shared/prose"
import type { AnswerProofProgress } from "../api/langs"

/** About how long `seconds` is, in whole seconds under a minute and whole minutes from one. */
function aboutHowLong(seconds: number): string {
  return seconds < 60
    ? `about ${countOf(Math.max(1, Math.ceil(seconds)), "second")}`
    : `about ${countOf(Math.ceil(seconds / 60), "minute")}`
}

/**
 * What to tell the student while courses.mooc.fi's proof of work is solved, or undefined when
 * it is quick enough to show nothing beyond the usual progress. Only a strong slowdown says why.
 */
export function answerProofNote(progress: AnswerProofProgress): string | undefined {
  switch (progress.slowdown) {
    case "none":
      return undefined
    case "mild":
      return "Preparing your answer…"
    case "strong": {
      const wait = aboutHowLong(progress.expected_seconds)
      switch (progress.reason) {
        case "user":
          return `You have sent many answers in a short time, so sending this one takes ${wait}.`
        case "surge":
          return `Many students are sending answers right now, so sending this one takes ${wait}.`
        default:
          return `Sending this answer takes ${wait}.`
      }
    }
  }
}
