<script lang="ts">
  import type { FeedbackAnswer, FeedbackQuestion, WebviewError } from "../../../shared/lib"
  import { focusWhen } from "../utilities/a11y.svelte"
  import { uiState } from "../utilities/uiState.svelte"
  import Button from "./Button.svelte"
  import ErrorNotice from "./ErrorNotice.svelte"
  import Section from "./Section.svelte"

  interface Props {
    /** The questions the course's teachers ask after a TMC submission. */
    questions: FeedbackQuestion[]
    /** `sending` disables the form until the host answers; `sent` replaces it with thanks. */
    status: "editing" | "sending" | "sent"
    /** Why the last send failed; the answers stay so the student can retry. */
    error?: WebviewError | undefined
    /** Receives only the answered questions. */
    onsend: (answers: FeedbackAnswer[]) => void
  }

  let { questions, status, error, onsend }: Props = $props()

  const formId = $props.id()
  // Keyed by question id; a draft the student would lose to a hidden panel otherwise.
  const answers = uiState<Record<string, string>>("feedbackAnswers", {})
  // The thanks take the focus from the Send button they replace, if it was pressed here.
  let isSentHere = false

  function setAnswer(questionId: number, answer: string): void {
    answers.current = { ...answers.current, [questionId]: answer }
  }

  const answered = $derived(
    questions
      .map((question) => ({
        questionId: question.id,
        answer: (answers.current[question.id] ?? "").trim(),
      }))
      .filter(({ answer }) => answer !== ""),
  )

  function scale(question: FeedbackQuestion): number[] {
    const lower = question.lower ?? 0
    const upper = question.upper ?? lower
    return Array.from({ length: Math.max(0, upper - lower + 1) }, (_, offset) => lower + offset)
  }
</script>

<Section title="Give feedback">
  {#if status === "sent"}
    <p
      tabindex="-1"
      {@attach focusWhen(
        () => isSentHere,
        () => (isSentHere = false),
      )}
    >
      Thank you for your feedback.
    </p>
  {:else}
    {#each questions as question (question.id)}
      {@const questionId = `${formId}-question-${question.id}`}
      <div class="question">
        <p id={questionId}>{question.question}</p>
        {#if question.kind === "intrange"}
          <vscode-radio-group
            aria-labelledby={questionId}
            onchange={(event: Event) => {
              setAnswer(question.id, (event.target as HTMLInputElement).value)
            }}
          >
            {#each scale(question) as value (value)}
              <vscode-radio
                name={questionId}
                value={String(value)}
                label={String(value)}
                checked={answers.current[question.id] === String(value)}
                disabled={status === "sending"}
              ></vscode-radio>
            {/each}
          </vscode-radio-group>
        {:else}
          <vscode-textarea
            label={question.question}
            rows={3}
            value={answers.current[question.id] ?? ""}
            disabled={status === "sending"}
            oninput={(event: Event) => {
              setAnswer(question.id, (event.target as HTMLTextAreaElement).value)
            }}
          ></vscode-textarea>
        {/if}
      </div>
    {/each}
    {#if error}
      <ErrorNotice {error} title="Feedback could not be sent" />
    {/if}
    <div class="actions">
      <Button
        secondary
        disabled={answered.length === 0}
        pending={status === "sending"}
        onclick={() => {
          isSentHere = true
          onsend(answered)
        }}
      >
        {status === "sending" ? "Sending feedback…" : "Send feedback"}
      </Button>
    </div>
  {/if}
</Section>

<style>
  .question p {
    margin: var(--tmc-space-3) 0 var(--tmc-space-1);
  }
  vscode-textarea {
    width: 100%;
  }
  .actions {
    margin-top: var(--tmc-space-3);
  }
</style>
