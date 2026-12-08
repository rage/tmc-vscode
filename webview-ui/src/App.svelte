<script lang="ts">
  import type { CourseHomeView, Panel } from "../../shared/lib"
  import { assertUnreachable } from "../../shared/lib"
  import Button from "./components/Button.svelte"
  import CodeBlock from "./components/CodeBlock.svelte"
  import Disclosure from "./components/Disclosure.svelte"
  import Notice from "./components/Notice.svelte"
  import PanelHeader from "./components/PanelHeader.svelte"
  import Spinner from "./components/Spinner.svelte"
  import AddCourse from "./panels/AddCourse.svelte"
  import CourseDetails from "./panels/CourseDetails.svelte"
  import ErrorHelp from "./panels/ErrorHelp.svelte"
  import ExerciseSubmission from "./panels/ExerciseSubmission.svelte"
  import Login from "./panels/Login.svelte"
  import SubmissionSize from "./panels/SubmissionSize.svelte"
  import { onSetPanel } from "./utilities/script"
  import { enterScreen } from "./utilities/uiState.svelte"
  import { vscode } from "./utilities/vscode"

  interface Crash {
    title: string
    message: string
    stack: string | undefined
  }

  // Window handlers catch errors outside rendering; `<svelte:boundary>` below catches the
  // ones thrown while a panel renders, which never reach them.
  let crash = $state.raw<Crash | null>(null)

  // "ResizeObserver loop completed/limit exceeded" is a benign browser notice (deferred resize
  // callbacks), not a real error, but surfaces as a global `error` event.
  function isBenignError(message: string): boolean {
    return message.includes("ResizeObserver loop")
  }

  function reportCrash({ title, message, stack }: Crash): void {
    console.error(title, message, stack)
    vscode.postMessage({
      type: "webviewError",
      message: `${title}: ${message}`,
      ...(stack === undefined ? {} : { stack }),
    })
  }

  function toCrash(title: string, error: unknown): Crash {
    return {
      title,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }
  }

  function handleError(event: Event) {
    const { message, error } = event as ErrorEvent
    if (isBenignError(message)) {
      return
    }
    crash = { ...toCrash("Uncaught error", error), message }
    reportCrash(crash)
  }
  function handleRejection(event: Event) {
    crash = toCrash("Unhandled rejection", (event as PromiseRejectionEvent).reason)
    reportCrash(crash)
  }
  function handleRenderError(error: unknown) {
    reportCrash(toCrash("Uncaught error", error))
  }

  let panel = $state.raw<Panel | undefined>(undefined)
  let courseHomeView = $state.raw<CourseHomeView | undefined>(undefined)
  onSetPanel((next, nextCourseHomeView) => {
    crash = null
    enterScreen(next)
    panel = next
    courseHomeView = nextCourseHomeView
  })

  // A reload loses whatever the extension already posted, so ask it to resend. Posted
  // after the listener above is registered, or the reply could arrive unheard.
  vscode.postMessage({ type: "ready" })
</script>

{#snippet crashView({ title, message, stack }: Crash, retry: () => void)}
  <PanelHeader title="Something went wrong" />
  <Notice kind="error" title="This screen stopped working">
    <p>Reload it, or restart VS Code. If it keeps happening, report the problem.</p>
    <Disclosure title="Show Details" headingLevel={2} persistAs="crashDetails">
      <CodeBlock
        label="Error details"
        code={[`${title}: ${message}`, stack].filter(Boolean).join("\n")}
      />
    </Disclosure>
    {#snippet actions()}
      <Button onclick={retry}>Reload</Button>
      <Button
        secondary
        onclick={() => vscode.postMessage({ type: "runCommand", command: "tmc.logs" })}
      >
        Show Logs
      </Button>
    {/snippet}
  </Notice>
{/snippet}

<svelte:window onerror={handleError} onunhandledrejection={handleRejection} />

<main>
  <div class="container">
    {#if crash}
      {@render crashView(crash, () => {
        crash = null
        // The extension answers "ready" with the last rendered panel, so the view comes back.
        vscode.postMessage({ type: "ready" })
      })}
    {:else if panel === undefined}
      <Spinner label="Loading TestMyCode…" />
    {:else}
      {#key panel.id}
        <svelte:boundary onerror={handleRenderError}>
          {#if panel.type === "CourseDetails"}
            <CourseDetails {panel} initialView={courseHomeView} />
          {:else if panel.type === "ExerciseSubmission"}
            <ExerciseSubmission {panel} />
          {:else if panel.type === "ErrorHelp"}
            <ErrorHelp {panel} />
          {:else if panel.type === "Login"}
            <Login {panel} />
          {:else if panel.type === "AddCourse"}
            <AddCourse {panel} />
          {:else if panel.type === "SubmissionSize"}
            <SubmissionSize {panel} />
          {:else}
            {assertUnreachable(panel)}
          {/if}

          {#snippet failed(error: unknown, reset: () => void)}
            {@render crashView(toCrash("Uncaught error", error), () => {
              // The boundary keeps rendering its fallback until `reset`; asking the
              // extension to resend the panel alone would change nothing on screen.
              reset()
              vscode.postMessage({ type: "ready" })
            })}
          {/snippet}
        </svelte:boundary>
      {/key}
    {/if}
  </div>
</main>

<style>
  :global(body) {
    /* ensures no layout shift during loading */
    scrollbar-gutter: stable;
  }

  .container {
    max-width: var(--tmc-content-max-width);
    margin: 0 auto;
    padding-bottom: var(--tmc-space-6);
  }
</style>
