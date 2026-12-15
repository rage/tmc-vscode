import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { Server } from "node:http"
import { after, before, beforeEach, describe, test } from "node:test"

import type { Express } from "express"

import { MOCK_SEEDED_ACCESS_TOKEN } from "../mockSession"
import { type AltchaChallenge, solveChallenge as solve } from "./answerProof"
import type { MoocExerciseFixture } from "./fixtures"
import {
  failingExercise,
  futureDeadlineExercise,
  limitedTriesExercise,
  passingExercise,
  TMC_ARCHIVE_MIME,
} from "./fixtures"
import type { MoocMockControls } from "./router"
import { createMoocApp, moocMockOf } from "./router"

// The answer proof of work: challenges the way the CLI's `altcha` solver expects them, and the
// host's verification of `X-Answer-Proof` on uploads, submits, pastes and backups.

interface IssuedChallenge {
  challenge: AltchaChallenge
  expected_work: number
  expires_in_seconds: number
  slowdown: string
  reason?: string
}

const listen = (app: Express): Promise<{ server: Server; base: string; mock: MoocMockControls }> =>
  new Promise((resolve) => {
    const server = app.listen(0, () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        throw new Error("expected a TCP address")
      }
      resolve({ server, base: `http://localhost:${address.port}`, mock: moocMockOf(app) })
    })
  })

const authFetch = (url: string, init: RequestInit = {}): Promise<Response> =>
  fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${MOCK_SEEDED_ACCESS_TOKEN}`, ...init.headers },
  })

const withProof = (proof: string | undefined): Record<string, string> =>
  proof === undefined ? {} : { "x-answer-proof": proof }

const messageKeyOf = async (res: Response, status: number): Promise<string> => {
  assert.equal(res.status, status)
  return ((await res.json()) as { message_key: string }).message_key
}

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64")

describe("answer proof of work", () => {
  let server: Server
  let base: string
  let mock: MoocMockControls

  before(async () => {
    ;({ server, base, mock } = await listen(createMoocApp({ isAnswerProofRequired: true })))
  })

  after(() => {
    server.close()
  })

  beforeEach(() => {
    mock.reset()
  })

  const api = (path: string): string => `${base}/api/v0/exercise-services/client${path}`

  const issue = async (
    exercise: MoocExerciseFixture,
    kind?: "answer" | "backup",
  ): Promise<IssuedChallenge> => {
    const query = kind ? `?kind=${kind}` : ""
    const res = await authFetch(
      api(`/exercises/${exercise.slide.exercise_id}/answer-challenge${query}`),
    )
    assert.equal(res.status, 200)
    return (await res.json()) as IssuedChallenge
  }

  const proofFor = async (
    exercise: MoocExerciseFixture,
    kind?: "answer" | "backup",
  ): Promise<string> => solve((await issue(exercise, kind)).challenge)

  const upload = (
    exercise: MoocExerciseFixture,
    proof: string | undefined,
    query = "",
  ): Promise<Response> => {
    const form = new FormData()
    form.append(
      randomUUID(),
      new Blob([new Uint8Array([1, 2, 3])], { type: TMC_ARCHIVE_MIME }),
      "submission.tar.zst",
    )
    return authFetch(api(`/exercises/${exercise.slide.exercise_id}/files${query}`), {
      method: "POST",
      headers: withProof(proof),
      body: form,
    })
  }

  const uploadedId = async (
    exercise: MoocExerciseFixture,
    proof: string | undefined,
    query = "",
  ): Promise<string> => {
    const res = await upload(exercise, proof, query)
    assert.equal(res.status, 200)
    return ((await res.json()) as { data_files: { id: string }[] }).data_files[0]!.id
  }

  const post = (
    exercise: MoocExerciseFixture,
    route: "submit" | "pastes" | "backups",
    fileIds: string[],
    proof: string | undefined,
  ): Promise<Response> =>
    authFetch(api(`/exercises/${exercise.slide.exercise_id}/${route}`), {
      method: "POST",
      headers: { "content-type": "application/json", ...withProof(proof) },
      body: JSON.stringify({
        exercise_slide_id: exercise.slide.slide_id,
        exercise_task_id: exercise.slide.tasks[0]!.task_id,
        answer_kind: "file",
        data_files: fileIds,
      }),
    })

  test("a challenge is a signed ALTCHA v2 PBKDF2 challenge a client solves in a few derivations", async () => {
    const issued = await issue(passingExercise)
    const { parameters, signature } = issued.challenge
    assert.equal(parameters.algorithm, "PBKDF2/SHA-256")
    assert.equal(parameters.cost, 1)
    assert.equal(parameters.keyLength, 32)
    assert.equal(parameters.keyPrefix.length, 32)
    assert.match(signature, /^[0-9a-f]{64}$/)
    assert.equal(parameters.data.kind, "answer")
    assert.equal(parameters.data.exercise_id, passingExercise.slide.exercise_id)
    assert.equal(issued.slowdown, "none")
    assert.equal(issued.reason, undefined)
    assert.equal(issued.expires_in_seconds, 300)
    assert.ok(issued.expected_work > 0)
    const solution = JSON.parse(Buffer.from(solve(issued.challenge), "base64").toString()) as {
      solution: { counter: number }
    }
    assert.ok(solution.solution.counter >= issued.expected_work / 2)
    assert.ok(solution.solution.counter <= issued.expected_work * 1.5)
  })

  test("a backup challenge is issued for kind=backup", async () => {
    const issued = await issue(passingExercise, "backup")
    assert.equal(issued.challenge.parameters.data.kind, "backup")
  })

  test("a challenge for an unknown exercise is a 404", async () => {
    const res = await authFetch(api(`/exercises/${randomUUID()}/answer-challenge`))
    assert.equal(await messageKeyOf(res, 404), "not_found")
  })

  test("an answer without a proof is refused on every route that stores one", async () => {
    const exercise = futureDeadlineExercise
    assert.equal(await messageKeyOf(await upload(exercise, undefined), 422), "answer_proof_missing")
    const fileId = await uploadedId(exercise, await proofFor(exercise))
    for (const route of ["submit", "pastes", "backups"] as const) {
      const res = await post(exercise, route, [fileId], undefined)
      assert.equal(await messageKeyOf(res, 422), "answer_proof_missing", route)
    }
  })

  test("proofs are optional on a host not requiring them, but verified when sent", async () => {
    const lenient = await listen(createMoocApp())
    try {
      const res = await fetch(
        `${lenient.base}/api/v0/exercise-services/client/exercises/${passingExercise.slide.exercise_id}/pastes`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${MOCK_SEEDED_ACCESS_TOKEN}`,
            "content-type": "application/json",
            "x-answer-proof": "garbage",
          },
          body: JSON.stringify({
            exercise_slide_id: passingExercise.slide.slide_id,
            exercise_task_id: passingExercise.slide.tasks[0]!.task_id,
            data_files: [],
          }),
        },
      )
      assert.equal(await messageKeyOf(res, 422), "answer_proof_invalid")
    } finally {
      lenient.server.close()
    }
  })

  test("one proof covers the uploads and the submit that names them, and is spent by it", async () => {
    const exercise = futureDeadlineExercise
    const proof = await proofFor(exercise)
    const fileId = await uploadedId(exercise, proof)
    assert.equal((await post(exercise, "submit", [fileId], proof)).status, 200)
    assert.deepEqual(mock.answerProofState(), { issued: 1, spent: 1 })

    const again = await upload(exercise, proof)
    assert.equal(await messageKeyOf(again, 422), "answer_proof_invalid")
    const replay = await post(exercise, "submit", [fileId], proof)
    assert.equal(await messageKeyOf(replay, 422), "answer_proof_invalid")
  })

  test("a paste spends an answer proof and a backup a backup proof, uploads included", async () => {
    const exercise = futureDeadlineExercise
    const pasteProof = await proofFor(exercise)
    const pasteFile = await uploadedId(exercise, pasteProof, "?for=snapshot")
    assert.equal((await post(exercise, "pastes", [pasteFile], pasteProof)).status, 200)

    const backupProof = await proofFor(exercise, "backup")
    const backupFile = await uploadedId(exercise, backupProof, "?for=snapshot")
    assert.equal((await post(exercise, "backups", [backupFile], backupProof)).status, 200)
    assert.deepEqual(mock.answerProofState(), { issued: 2, spent: 2 })
  })

  test("a proof of the other kind is invalid for the answer", async () => {
    const exercise = futureDeadlineExercise
    const backupProof = await proofFor(exercise, "backup")
    const answerProof = await proofFor(exercise, "answer")
    const backupFile = await uploadedId(exercise, backupProof)
    const answerFile = await uploadedId(exercise, answerProof)
    assert.equal(
      await messageKeyOf(await post(exercise, "submit", [backupFile], backupProof), 422),
      "answer_proof_invalid",
    )
    assert.equal(
      await messageKeyOf(await post(exercise, "backups", [answerFile], answerProof), 422),
      "answer_proof_invalid",
    )
  })

  test("a proof is bound to its exercise and user", async () => {
    const proof = await proofFor(futureDeadlineExercise)
    assert.equal(
      await messageKeyOf(await upload(passingExercise, proof), 422),
      "answer_proof_invalid",
    )
    mock.setCurrentUser(randomUUID())
    assert.equal(
      await messageKeyOf(await upload(futureDeadlineExercise, proof), 422),
      "answer_proof_invalid",
    )
  })

  test("a tampered, unsolved or malformed proof is invalid", async () => {
    const exercise = futureDeadlineExercise
    const issued = await issue(exercise)
    const solved = JSON.parse(Buffer.from(solve(issued.challenge), "base64").toString()) as {
      challenge: AltchaChallenge
      solution: { counter: number; derivedKey: string }
    }
    const tampered = structuredClone(solved)
    tampered.challenge.parameters.data.work = 1
    const wrongKey = structuredClone(solved)
    wrongKey.solution.derivedKey = "00".repeat(32)
    const unsigned = { ...solved, challenge: { parameters: solved.challenge.parameters } }
    for (const proof of [
      encode(tampered),
      encode(wrongKey),
      encode(unsigned),
      encode({ challenge: solved.challenge }),
      "not base64 json",
    ]) {
      assert.equal(await messageKeyOf(await upload(exercise, proof), 422), "answer_proof_invalid")
    }
    assert.equal((await upload(exercise, encode(solved))).status, 200)
  })

  test("a proof signed by another mock is invalid", async () => {
    const other = await listen(createMoocApp({ isAnswerProofRequired: true }))
    try {
      const res = await fetch(
        `${other.base}/api/v0/exercise-services/client/exercises/${futureDeadlineExercise.slide.exercise_id}/answer-challenge`,
        { headers: { authorization: `Bearer ${MOCK_SEEDED_ACCESS_TOKEN}` } },
      )
      const foreign = solve(((await res.json()) as IssuedChallenge).challenge)
      assert.equal(
        await messageKeyOf(await upload(futureDeadlineExercise, foreign), 422),
        "answer_proof_invalid",
      )
    } finally {
      other.server.close()
    }
  })

  test("an upload waits for the challenge it was made under", async () => {
    const exercise = futureDeadlineExercise
    const uploadProof = await proofFor(exercise)
    const fileId = await uploadedId(exercise, uploadProof)
    const otherProof = await proofFor(exercise)
    const refused = await post(exercise, "submit", [fileId], otherProof)
    assert.equal(await messageKeyOf(refused, 422), "upload_awaits_answer_proof")
    assert.deepEqual(mock.answerProofState(), { issued: 2, spent: 0 })

    const own = await post(exercise, "submit", [fileId], uploadProof)
    assert.equal(own.status, 200)
    const free = await post(exercise, "submit", [fileId], otherProof)
    assert.equal(free.status, 200, "a spent challenge's uploads are free to name")
  })

  test("a submit refused for its tries leaves the proof unspent", async () => {
    const exercise = limitedTriesExercise
    const first = await proofFor(exercise)
    const second = await proofFor(exercise)
    const firstFile = await uploadedId(exercise, first)
    const secondFile = await uploadedId(exercise, second)
    assert.equal((await post(exercise, "submit", [firstFile], first)).status, 200)
    const res = await post(exercise, "submit", [secondFile], second)
    assert.equal(await messageKeyOf(res, 422), "out_of_tries")
    assert.deepEqual(mock.answerProofState(), { issued: 2, spent: 1 })
  })

  test("an armed challenge reports its slowdown, reason, lifetime and work once", async () => {
    mock.armNextAnswerChallenge({
      slowdown: "strong",
      reason: "surge",
      expiresInSeconds: 0,
      work: 10,
    })
    const armed = await issue(failingExercise)
    assert.equal(armed.slowdown, "strong")
    assert.equal(armed.reason, "surge")
    assert.equal(armed.expires_in_seconds, 0)
    assert.equal(armed.expected_work, 10)
    const next = await issue(failingExercise)
    assert.equal(next.slowdown, "none")
    assert.equal(next.expires_in_seconds, 300)
  })

  test("an armed stale proof is refused once and spent, freeing its uploads for a new proof", async () => {
    const exercise = futureDeadlineExercise
    mock.armNextStaleAnswerProof()
    const proof = await proofFor(exercise)
    const fileId = await uploadedId(exercise, proof)
    const stale = await post(exercise, "submit", [fileId], proof)
    assert.equal(await messageKeyOf(stale, 409), "answer_proof_stale")
    assert.deepEqual(mock.answerProofState(), { issued: 1, spent: 1 })

    const replay = await post(exercise, "submit", [fileId], proof)
    assert.equal(await messageKeyOf(replay, 422), "answer_proof_invalid")
    const retried = await post(exercise, "submit", [fileId], await proofFor(exercise))
    assert.equal(retried.status, 200)
  })

  test("the control routes arm a challenge and report the counts", async () => {
    const control = (path: string, body: unknown): Promise<Response> =>
      fetch(`${base}/mooc-mock${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    assert.equal((await control("/arm-next-answer-challenge", { slowdown: "mild" })).status, 204)
    assert.equal((await issue(passingExercise)).slowdown, "mild")
    assert.equal((await control("/arm-next-answer-challenge", { slowdown: "slow" })).status, 400)
    assert.equal((await control("/arm-next-stale-answer-proof", {})).status, 204)
    const state = (await (await fetch(`${base}/mooc-mock/answer-proof-state`)).json()) as unknown
    assert.deepEqual(state, { issued: 1, spent: 0 })
  })
})
