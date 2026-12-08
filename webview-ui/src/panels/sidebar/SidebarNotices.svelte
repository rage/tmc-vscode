<script lang="ts">
  import type {
    CourseIdentifier,
    ExerciseIdentifier,
    SidebarAction,
    SidebarNotice,
  } from "../../../../shared/lib"
  import TextButton from "../../components/TextButton.svelte"
  import ToolbarButton from "../../components/ToolbarButton.svelte"
  import { reducedMotion } from "../../utilities/a11y.svelte"
  import { vscode } from "../../utilities/vscode"

  interface Props {
    notices: SidebarNotice[]
    courseId: CourseIdentifier
    send: (action: SidebarAction) => void
    isPending: (action: SidebarAction) => boolean
    /** Shows the new exercises in the list; for the new-exercises notice's Show. */
    onreveal: (partKey: string | null, exerciseIds: ExerciseIdentifier[]) => void
  }

  /** The lines at the top of the course list, most urgent first, each with its one next step. */
  let { notices, courseId, send, isPending, onreveal }: Props = $props()

  interface NoticeButton {
    label: string
    action: SidebarAction
  }

  function course(action: Extract<SidebarAction, { kind: "course" }>["action"]): SidebarAction {
    return { kind: "course", courseId, action }
  }

  function buttonsOf(notice: SidebarNotice): NoticeButton[] {
    switch (notice.kind) {
      case "newExercises":
        return notice.canDownload
          ? [{ label: "Download", action: course("downloadNewExercises") }]
          : []
      case "loggedOut":
        return [{ label: "Log In", action: { kind: "logIn" } }]
      case "checkingLogin":
        return []
      case "offline":
        return [{ label: "Try Again", action: { kind: "refresh" } }]
      case "restricted":
        return [{ label: "Trust Workspace", action: { kind: "trustWorkspace" } }]
      case "courseProblem":
        switch (notice.problem.action) {
          case "enrollAgain":
            return [{ label: "Enroll Again", action: { kind: "enrollAgain", courseId } }]
          case "removeCourse":
            return [{ label: "Remove Course", action: course("removeCourse") }]
          case null:
            return []
        }
      // oxlint-disable-next-line no-fallthrough -- every inner case returns
      case "courseEnded":
        return notice.hasSuccessor
          ? [{ label: "Add Next Run", action: course("addSuccessorCourse") }]
          : []
      case "updates":
        return [{ label: "Update", action: course("updateExercises") }]
      case "updateFailed":
        return [
          {
            label: "Try Again",
            action: { kind: "exercise", exerciseId: notice.exerciseId, action: "download" },
          },
        ]
      case "recentlyUpdated":
      case "courseRuleChanged":
      case "lastExerciseReached":
        return []
      case "languageExtension":
        return [
          {
            label: "Install",
            action: { kind: "installLanguageExtension", extensionId: notice.extensionId },
          },
        ]
      case "failure":
        return []
    }
  }

  function dismissOf(notice: SidebarNotice): SidebarAction | undefined {
    switch (notice.kind) {
      case "newExercises":
        return course("dismissNewExercises")
      case "recentlyUpdated":
        return course("dismissRecentUpdates")
      case "courseRuleChanged":
        return course("dismissAiPolicyChange")
      case "lastExerciseReached":
        return course("dismissLastExerciseReached")
      case "failure":
        return { kind: "dismissFailure", serial: notice.serial }
      default:
        return undefined
    }
  }

  function keyOf(notice: SidebarNotice, index: number): string {
    switch (notice.kind) {
      case "updateFailed":
        return `updateFailed:${index}`
      case "failure":
        return `failure:${notice.serial}`
      default:
        return notice.kind
    }
  }
</script>

{#if notices.length > 0}
  <div class="notices" role="status">
    <ul aria-label="Notices">
      {#each notices as notice, index (keyOf(notice, index))}
        {@const dismiss = dismissOf(notice)}
        <li class="notice">
          {#if notice.kind === "failure"}<vscode-icon
              name={notice.tone === "error" ? "error" : "warning"}
              aria-hidden="true"
            ></vscode-icon>{:else if notice.kind === "checkingLogin"}<vscode-icon
              name="loading"
              spin={!reducedMotion.current}
              aria-hidden="true"
            ></vscode-icon>{/if}
          <span class="text">{notice.text}</span>
          <span class="buttons">
            {#if notice.kind === "newExercises"}
              <TextButton onclick={() => onreveal(notice.partKey, notice.exerciseIds)}
                >Show</TextButton
              >
            {/if}
            {#if notice.kind === "failure"}
              {#each notice.actions ?? [] as remedy (remedy.label)}
                <TextButton
                  onclick={() =>
                    "command" in remedy
                      ? vscode.postMessage({ type: "runCommand", command: remedy.command })
                      : vscode.postMessage({ type: "openLinkInBrowser", url: remedy.url })}
                  >{remedy.label}</TextButton
                >
              {/each}
              {#if notice.detailsId !== null}
                {@const detailsId = notice.detailsId}
                <TextButton
                  onclick={() => vscode.postMessage({ type: "showErrorDetails", detailsId })}
                  >Show Details</TextButton
                >
              {/if}
            {/if}
            {#each buttonsOf(notice) as { label, action } (label)}
              <TextButton pending={isPending(action)} onclick={() => send(action)}
                >{label}</TextButton
              >
            {/each}
            {#if dismiss}
              <ToolbarButton
                icon="close"
                label="Dismiss"
                pending={isPending(dismiss)}
                onclick={() => send(dismiss)}
              />
            {/if}
          </span>
        </li>
      {/each}
    </ul>
  </div>
{/if}

<style>
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .notices {
    padding: 2px var(--tmc-space-edge-end) 6px var(--tmc-space-edge);
  }
  .notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    min-height: 28px;
    padding: 2px 3px 2px var(--tmc-space-2);
    border: 1px solid var(--tmc-surface-border);
    border-radius: var(--tmc-radius);
    background: var(--tmc-banner-background);
  }
  .notice + .notice {
    margin-top: var(--tmc-space-1);
  }
  .text {
    flex: 1 1 10em;
    min-width: 0;
    padding: 3px 0;
    line-height: 16px;
  }
  .buttons {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-left: auto;
  }
</style>
