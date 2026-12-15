import { createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "crypto"

// The host's answer proof of work (sp331 `domain/answer_proof` over `domain/proof_of_work.rs`):
// deterministic ALTCHA v2 challenges signed with an HMAC, byte-compatible with the `altcha`
// crate the CLI solves them with. Issuing and verifying use node:crypto only.

export const ANSWER_PROOF_HEADER = "x-answer-proof"

const ALGORITHM = "PBKDF2/SHA-256"
const KEY_LENGTH_BYTES = 32
const NONCE_BYTES = 16
const SALT_BYTES = 16

/** What a challenge's signed data carries; the host's `SignedTerms`. Integers only. */
export interface AnswerTerms {
  kind: "answer" | "backup"
  challenge_id: string
  user_id: string
  exercise_id: string
  work: number
  is_free: boolean
}

/** The wire shape of an ALTCHA v2 challenge, as the crate serializes it. */
export interface AltchaChallenge {
  parameters: {
    algorithm: string
    cost: number
    data: AnswerTerms
    expiresAt: number
    keyLength: number
    keyPrefix: string
    keySignature: string
    nonce: string
    salt: string
  }
  signature: string
}

/** A solved challenge the host accepted the signature and solution of. */
export interface OpenedProof {
  signature: string
  terms: AnswerTerms
  expiresAtMs: number
}

const hmacHex = (data: string | Buffer, key: string): string =>
  createHmac("sha256", key).update(data).digest("hex")

const keySignatureSecret = (secret: string): string => `${secret}:key`

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((member) => sortKeys(member))
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, member]) => [key, sortKeys(member)]),
    )
  }
  return value
}

/** The string the challenge signature covers: compact JSON with keys sorted at every level. */
const canonicalJson = (value: unknown): string => JSON.stringify(sortKeys(value))

const derive = (nonce: Buffer, counter: number, salt: Buffer, cost: number): Buffer => {
  const counterBytes = Buffer.alloc(4)
  counterBytes.writeUInt32BE(counter)
  return pbkdf2Sync(Buffer.concat([nonce, counterBytes]), salt, cost, KEY_LENGTH_BYTES, "sha256")
}

/**
 * A challenge whose solution is `counter`. A solver counts up from 0, so `counter` is the work;
 * `cost` is the PBKDF2 iterations per derivation.
 */
export const createChallenge = (options: {
  secret: string
  cost: number
  counter: number
  terms: AnswerTerms
  expiresAtSeconds: number
}): AltchaChallenge => {
  const nonce = randomBytes(NONCE_BYTES)
  const salt = randomBytes(SALT_BYTES)
  const key = derive(nonce, options.counter, salt, options.cost)
  const parameters = {
    algorithm: ALGORITHM,
    cost: options.cost,
    data: options.terms,
    expiresAt: options.expiresAtSeconds,
    keyLength: KEY_LENGTH_BYTES,
    keyPrefix: key.subarray(0, KEY_LENGTH_BYTES / 2).toString("hex"),
    keySignature: hmacHex(key, keySignatureSecret(options.secret)),
    nonce: nonce.toString("hex"),
    salt: salt.toString("hex"),
  }
  return { parameters, signature: hmacHex(canonicalJson(parameters), options.secret) }
}

const equalHex = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

const isTerms = (value: unknown): value is AnswerTerms => {
  const terms = value as Partial<Record<keyof AnswerTerms, unknown>> | null
  return (
    typeof terms === "object" &&
    terms !== null &&
    (terms.kind === "answer" || terms.kind === "backup") &&
    typeof terms.challenge_id === "string" &&
    typeof terms.user_id === "string" &&
    typeof terms.exercise_id === "string" &&
    typeof terms.work === "number" &&
    typeof terms.is_free === "boolean"
  )
}

/**
 * Checks an `X-Answer-Proof` value the way the host does: expiry, then the challenge signature,
 * then the derived key against the signed key. Undefined for anything wrong, malformed included.
 */
export const openProof = (
  secret: string,
  header: string,
  nowMs: number,
): OpenedProof | undefined => {
  let payload: {
    challenge?: { parameters?: Record<string, unknown>; signature?: unknown }
    solution?: { derivedKey?: unknown }
  }
  try {
    payload = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as typeof payload
  } catch {
    return undefined
  }
  const parameters = payload?.challenge?.parameters
  const signature = payload?.challenge?.signature
  const derivedKey = payload?.solution?.derivedKey
  if (
    typeof parameters !== "object" ||
    parameters === null ||
    typeof signature !== "string" ||
    typeof derivedKey !== "string"
  ) {
    return undefined
  }
  const { expiresAt, keySignature, data } = parameters
  if (typeof expiresAt !== "number" || expiresAt === 0 || nowMs > expiresAt * 1000) {
    return undefined
  }
  if (!equalHex(signature, hmacHex(canonicalJson(parameters), secret))) {
    return undefined
  }
  if (typeof keySignature !== "string" || !/^(?:[0-9a-f]{2})*$/i.test(derivedKey)) {
    return undefined
  }
  const expectedKeySignature = hmacHex(Buffer.from(derivedKey, "hex"), keySignatureSecret(secret))
  if (!equalHex(keySignature, expectedKeySignature) || !isTerms(data)) {
    return undefined
  }
  return { signature, terms: data, expiresAtMs: expiresAt * 1000 }
}

/**
 * Solves `challenge` as a client does, counting up from 0, and returns the `X-Answer-Proof`
 * value. For tests; the counter bound keeps a challenge that cannot be solved from looping.
 */
export const solveChallenge = (challenge: AltchaChallenge, maxCounter = 100_000): string => {
  const { nonce, salt, cost, keyLength, keyPrefix } = challenge.parameters
  for (let counter = 0; counter <= maxCounter; counter++) {
    const key = derive(Buffer.from(nonce, "hex"), counter, Buffer.from(salt, "hex"), cost)
    if (key.subarray(0, keyLength).toString("hex").startsWith(keyPrefix)) {
      const solution = { counter, derivedKey: key.toString("hex") }
      return Buffer.from(JSON.stringify({ challenge, solution })).toString("base64")
    }
  }
  throw new Error(`no solution up to counter ${maxCounter}`)
}
