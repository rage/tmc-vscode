<script lang="ts">
  import type { RunnableCommand, SidebarAction, SidebarState } from "../../../../shared/lib"
  import Button from "../../components/Button.svelte"
  import { vscode } from "../../utilities/vscode"

  type EmptyState = Extract<SidebarState, { screen: "loggedOut" | "noCourse" }>

  interface Props {
    view: EmptyState
    send: (action: SidebarAction) => void
    isPending: (action: SidebarAction) => boolean
    onopenlink: (url: string) => void
  }

  /** The screens before there is a course to show: one message, one button and help links. */
  let { view, send, isPending, onopenlink }: Props = $props()

  const loggedInAs = $derived(
    view.screen === "noCourse" ? (view.account.name ?? view.account.email) : null,
  )

  function runCommand(command: RunnableCommand) {
    vscode.postMessage({ type: "runCommand", command })
  }
</script>

{#snippet link(label: string, url: string)}
  <a
    href={url}
    onclick={(event) => {
      event.preventDefault()
      onopenlink(url)
    }}>{label}</a
  >
{/snippet}

<div class="empty-screen">
  <div class="hello">
    <div class="brand">
      <span class="logo" aria-hidden="true">TMC</span>
      <div>
        <h1>{view.screen === "loggedOut" ? "TestMyCode" : "Add your course"}</h1>
        {#if view.screen === "loggedOut"}
          <p class="subtitle">Programming exercises for your course</p>
        {:else if loggedInAs}
          <p class="subtitle">Logged in as {loggedInAs}</p>
        {/if}
      </div>
    </div>
    {#if view.screen === "loggedOut"}
      <p>
        Download the exercises of your course, test them on your computer and submit them for
        points.
      </p>
      <Button
        class="whole"
        pending={view.isCheckingLogin || isPending({ kind: "logIn" })}
        onclick={() => send({ kind: "logIn" })}>Log In with Your MOOC.fi Account</Button
      >
      <p class="small muted">
        No account yet? {@render link("Create a MOOC.fi account", view.links.createAccount)}
      </p>
    {:else}
      <p>Pick the course you are taking. Its exercises are downloaded and listed here.</p>
      <Button
        class="whole"
        icon="add"
        pending={isPending({ kind: "addCourse" })}
        onclick={() => send({ kind: "addCourse" })}>Add Course</Button
      >
    {/if}
    <hr />
    <h2 class="steps-label" id="sidebar-steps">
      {view.screen === "loggedOut" ? "After you log in" : "After adding your course"}
    </h2>
    <ol class="steps" aria-labelledby="sidebar-steps">
      {#if view.screen === "loggedOut"}
        <li>Pick your course</li>
        <li>Open an exercise and write your solution</li>
        <li>Run the tests, then submit for points</li>
      {:else}
        <li>Open an exercise and write your solution</li>
        <li>Run the tests on your computer</li>
        <li>Submit for points</li>
      {/if}
    </ol>
  </div>
  <nav class="help" aria-label="Help">
    {@render link("Installation guide", view.links.installationGuide)}
    <button
      type="button"
      class="link-button"
      onclick={() => runCommand("workbench.action.openSettings")}>Settings</button
    >
    <button
      type="button"
      class="link-button"
      onclick={() => runCommand("workbench.action.openIssueReporter")}>Report a problem</button
    >
  </nav>
</div>

<style>
  .empty-screen {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .hello {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--tmc-space-3);
    padding: 20px var(--tmc-space-edge-end) 0 var(--tmc-space-edge);
  }
  .hello > :global(.whole) {
    width: 100%;
  }
  p {
    margin: 0;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .logo {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border: 1px solid var(--tmc-surface-border);
    border-radius: 8px;
    background: var(--tmc-banner-background);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .logo::after {
    content: "";
    position: absolute;
    left: 7px;
    right: 7px;
    bottom: 4px;
    height: 2px;
    border-radius: 1px;
    background: var(--tmc-earned);
  }
  h1 {
    margin: 0;
    font-size: var(--tmc-font-size-body);
    line-height: 1.35;
  }
  .subtitle,
  .muted,
  .steps-label {
    color: var(--tmc-fg-muted);
  }
  .subtitle,
  .small,
  .steps-label {
    font-size: 12px;
  }
  .small {
    margin-top: calc(-1 * var(--tmc-space-1));
  }
  hr {
    width: 100%;
    margin: var(--tmc-space-2) 0 2px;
    border: 0;
    border-top: 1px solid var(--tmc-section-header-border);
  }
  .steps-label {
    margin: 0;
    font-weight: normal;
    letter-spacing: normal;
    text-transform: none;
  }
  .steps {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
    counter-reset: step;
  }
  .steps li {
    display: flex;
    gap: 10px;
    counter-increment: step;
  }
  .steps li::before {
    content: counter(step);
    flex: none;
    width: 12px;
    color: var(--tmc-fg-muted);
    font-variant-numeric: tabular-nums;
  }
  .help {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    gap: 2px var(--tmc-space-4);
    padding: 8px var(--tmc-space-edge-end) 9px var(--tmc-space-edge);
    border-top: 1px solid var(--tmc-section-header-border);
    font-size: 12px;
  }
  a,
  .link-button {
    text-decoration: none;
  }
  a:hover {
    text-decoration: underline;
  }
  .link-button {
    padding: 0;
    border: 0;
    background: none;
    color: var(--tmc-link);
    font: inherit;
    cursor: pointer;
  }
  .link-button:hover {
    text-decoration: underline;
  }
</style>
