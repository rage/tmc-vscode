import { answerProofNote } from "../../actions/answerProof"
import type { AnswerProofProgress } from "../../api/langs"

const progress = (
  slowdown: AnswerProofProgress["slowdown"],
  reason: AnswerProofProgress["reason"],
  expectedSeconds: number,
): AnswerProofProgress => ({
  "client-update-data-kind": "answer-proof",
  exercise_id: "ex-uuid",
  slowdown,
  reason,
  expected_work: 1000,
  expected_seconds: expectedSeconds,
})

suite("answerProofNote", function () {
  test("shows nothing while answers are not slowed down", function () {
    expect(answerProofNote(progress("none", null, 0.2))).toBeUndefined()
  })

  test("says no reason for a mild slowdown", function () {
    expect(answerProofNote(progress("mild", "user", 8))).toBe("Preparing your answer…")
  })

  test("gives the reason and the wait for a strong slowdown", function () {
    expect(answerProofNote(progress("strong", "user", 39.2))).toBe(
      "You have sent many answers in a short time, so sending this one takes about 40 seconds.",
    )
    expect(answerProofNote(progress("strong", "surge", 61))).toBe(
      "Many students are sending answers right now, so sending this one takes about 2 minutes.",
    )
    expect(answerProofNote(progress("strong", null, 1))).toBe(
      "Sending this answer takes about 1 second.",
    )
  })
})
