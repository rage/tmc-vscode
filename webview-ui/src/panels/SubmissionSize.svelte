<script lang="ts">
  import { onMount, tick } from "svelte"

  import type {
    SubmissionSizeEntry,
    SubmissionSizePanel,
    SubmissionSizeReport,
    WebviewError,
  } from "../../../shared/lib"
  import {
    findSubmissionSizeEntry,
    formatBytes,
    largestFiles,
    sizeOfLimit,
  } from "../../../shared/lib"
  import ActionBar from "../components/ActionBar.svelte"
  import Button from "../components/Button.svelte"
  import ErrorNotice from "../components/ErrorNotice.svelte"
  import Meter from "../components/Meter.svelte"
  import PanelHeader from "../components/PanelHeader.svelte"
  import Section from "../components/Section.svelte"
  import Spinner from "../components/Spinner.svelte"
  import StatusBanner from "../components/StatusBanner.svelte"
  import ToolbarButton from "../components/ToolbarButton.svelte"
  import { announce } from "../utilities/a11y.svelte"
  import { createRequester } from "../utilities/script"
  import { restoreScroll, uiState } from "../utilities/uiState.svelte"
  import { vscode } from "../utilities/vscode"
  import { shareText } from "./submissionSize/share"
  import Treemap from "./submissionSize/Treemap.svelte"

  interface Props {
    panel: SubmissionSizePanel
  }

  /** What an exercise's submission is made of, against its size limit, with a way to trim it. */
  let { panel }: Props = $props()

  const LARGEST_FILE_COUNT = 5

  const request = createRequester()
  const sourcePanel = $derived({ id: panel.id, type: panel.type })

  let report = $state.raw<SubmissionSizeReport | undefined>(undefined)
  let measureError = $state.raw<WebviewError | undefined>(undefined)
  let deleteError = $state.raw<WebviewError | undefined>(undefined)
  let isMeasuring = $state(false)
  let deletingPath = $state<string | undefined>(undefined)
  const zoomPath = uiState("zoomPath", "")
  const selectedPath = uiState<string | null>("selectedPath", null)

  // The nearest folder of the zoom that is still submitted, as after its contents were deleted.
  const folder = $derived.by((): SubmissionSizeEntry | undefined => {
    if (!report) {
      return undefined
    }
    let path = zoomPath.current
    for (;;) {
      const entry = findSubmissionSizeEntry(report.root, path)
      if (entry?.isFolder || path === "") {
        return entry
      }
      path = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
    }
  })
  const selectedFile = $derived(
    report && selectedPath.current !== null
      ? findSubmissionSizeEntry(report.root, selectedPath.current)
      : undefined,
  )
  const breadcrumbs = $derived.by((): SubmissionSizeEntry[] => {
    if (!report || !folder) {
      return []
    }
    const root = report.root
    const names = folder.path === "" ? [] : folder.path.split("/")
    return [
      root,
      ...names.flatMap((_, index) => {
        const entry = findSubmissionSizeEntry(root, names.slice(0, index + 1).join("/"))
        return entry ? [entry] : []
      }),
    ]
  })
  const largest = $derived(report ? largestFiles(report.root, LARGEST_FILE_COUNT) : [])

  async function measure() {
    isMeasuring = true
    const outcome = await request("requestSubmissionSize", { sourcePanel })
    isMeasuring = false
    if (outcome.ok) {
      report = outcome.value
      measureError = undefined
    } else {
      measureError = outcome.error
    }
  }

  onMount(() => {
    void measure().then(async () => {
      await tick()
      restoreScroll()
    })
  })

  function openFolder(entry: SubmissionSizeEntry) {
    zoomPath.current = entry.path
    selectedPath.current = null
  }

  async function deleteEntry(entry: SubmissionSizeEntry) {
    deletingPath = entry.path
    const outcome = await request("deleteSubmittedPath", { sourcePanel, path: entry.path })
    deletingPath = undefined
    if (!outcome.ok) {
      deleteError = outcome.error
      return
    }
    deleteError = undefined
    if (outcome.value === "deleted") {
      if (selectedPath.current === entry.path) {
        selectedPath.current = null
      }
      announce(`Deleted ${entry.path}`)
      await measure()
    }
  }

  function submit() {
    vscode.postMessage({ type: "runCommand", command: "tmc.submitExercise" })
  }

  function fileCountText(count: number): string {
    return count === 1 ? "1 file" : `${count} files`
  }
</script>

{#snippet deleteButton(entry: SubmissionSizeEntry)}
  <Button
    secondary
    class="quiet"
    pending={deletingPath === entry.path}
    disabled={deletingPath !== undefined && deletingPath !== entry.path}
    aria-label="Delete {entry.path}"
    onclick={() => void deleteEntry(entry)}
  >
    Delete…
  </Button>
{/snippet}

<PanelHeader title="Submission Size" subtitle={panel.exerciseName}>
  {#snippet toolbar()}
    <ToolbarButton
      icon="refresh"
      label="Measure again"
      pending={isMeasuring && report !== undefined}
      pendingLabel="Measuring…"
      onclick={() => void measure()}
    />
  {/snippet}
</PanelHeader>

{#if report === undefined}
  {#if measureError}
    <ErrorNotice error={measureError} title="The submission could not be measured">
      {#snippet actions()}
        <Button secondary onclick={() => void measure()}>Try Again</Button>
      {/snippet}
    </ErrorNotice>
  {:else}
    <Spinner label="Measuring the submission…" />
  {/if}
{:else}
  {@const { totalBytes, limitBytes, isOverLimit } = report}
  <StatusBanner
    tone={isOverLimit ? "failed" : "passed"}
    title={isOverLimit
      ? panel.isSubmitBlocked
        ? "Not submitted: too large"
        : "Too large to submit"
      : "Within the size limit"}
  >
    <p>
      {sizeOfLimit(totalBytes, limitBytes)}.
      {#if isOverLimit}
        Only the files that are submitted count, such as your code. Remove what the exercise does
        not need, such as data files or saved output, until the total is under the limit.
      {:else}
        Only the files that are submitted count, such as your code.
      {/if}
    </p>
    <Meter
      label="Submission size"
      value={totalBytes}
      max={limitBytes}
      valueText={sizeOfLimit(totalBytes, limitBytes)}
      {isOverLimit}
    />
    {#if report.isLimitFromCourse}
      <p class="muted">The course sets this exercise's limit.</p>
    {/if}
  </StatusBanner>

  {#if panel.isSubmitBlocked && !isOverLimit}
    <ActionBar primary={{ label: "Submit", onclick: submit }} />
  {/if}

  {#if measureError}
    <ErrorNotice
      error={measureError}
      title="The submission could not be measured again"
      ondismiss={() => (measureError = undefined)}
    />
  {/if}
  {#if deleteError}
    <ErrorNotice
      error={deleteError}
      title="The file could not be deleted"
      ondismiss={() => (deleteError = undefined)}
    />
  {/if}

  {#if report.root.fileCount === 0}
    <p class="muted">No files would be submitted.</p>
  {:else if folder}
    <Section title="Files">
      <nav aria-label="Folder">
        <ol class="breadcrumbs">
          {#each breadcrumbs as crumb, index (crumb.path)}
            <li>
              {#if index === breadcrumbs.length - 1}
                <span aria-current="location">{crumb.name}</span>
              {:else}
                <button type="button" class="link-button" onclick={() => openFolder(crumb)}>
                  {crumb.name}
                </button>
                <vscode-icon name="chevron-right" aria-hidden="true"></vscode-icon>
              {/if}
            </li>
          {/each}
        </ol>
      </nav>

      <Treemap
        {folder}
        {totalBytes}
        selectedPath={selectedPath.current ?? undefined}
        onopenfolder={openFolder}
        onselectfile={(file) => (selectedPath.current = file.path)}
      />

      {#if selectedFile && !selectedFile.isFolder}
        <div class="selection">
          <span class="selection-path">{selectedFile.path}</span>
          <span class="muted">
            {formatBytes(selectedFile.bytes)}, {shareText(selectedFile.bytes, totalBytes)}
          </span>
          {@render deleteButton(selectedFile)}
        </div>
      {/if}

      <table class="entries">
        <caption class="visually-hidden"
          >Contents of {folder.path === "" ? folder.name : folder.path}</caption
        >
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col" class="number">Size</th>
            <th scope="col" class="number">Share</th>
            <th scope="col"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {#each folder.children as entry (entry.path)}
            <tr>
              <th scope="row" class="name">
                {#if entry.isFolder}
                  <button
                    type="button"
                    class="link-button folder-name"
                    aria-label="Open folder {entry.name}"
                    onclick={() => openFolder(entry)}
                  >
                    <vscode-icon name="folder" aria-hidden="true"></vscode-icon>
                    {entry.name}
                  </button>
                  <span class="muted">{fileCountText(entry.fileCount)}</span>
                {:else}
                  <vscode-icon name="file" aria-hidden="true"></vscode-icon>
                  {entry.name}
                {/if}
              </th>
              <td class="number">{formatBytes(entry.bytes)}</td>
              <td class="number">{shareText(entry.bytes, totalBytes)}</td>
              <td class="actions">{@render deleteButton(entry)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </Section>

    <Section title="Largest files">
      <ol class="largest">
        {#each largest as file (file.path)}
          <li>
            <span class="largest-path">{file.path}</span>
            <span class="number">{formatBytes(file.bytes)}</span>
            {@render deleteButton(file)}
          </li>
        {/each}
      </ol>
    </Section>
  {/if}
{/if}

<style>
  .breadcrumbs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--tmc-space-1);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .breadcrumbs li {
    display: flex;
    align-items: center;
    gap: var(--tmc-space-1);
  }
  .link-button {
    display: inline-flex;
    align-items: center;
    gap: var(--tmc-space-1);
    padding: 0;
    border: none;
    background: none;
    color: var(--tmc-link);
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  .link-button:hover {
    text-decoration: underline;
  }
  /* A folder name reads like the file names beside it; hover shows that it opens. */
  .folder-name {
    color: inherit;
  }
  /* The secondary button border is the accent color in some themes, too loud once per row. */
  :global(vscode-button.quiet) {
    --vscode-button-border: var(--tmc-surface-border);
  }
  .selection {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--tmc-space-2);
    margin-bottom: var(--tmc-space-3);
  }
  .selection-path,
  .largest-path {
    overflow-wrap: anywhere;
  }
  .entries {
    width: 100%;
    border-collapse: collapse;
  }
  .entries th,
  .entries td {
    padding: var(--tmc-space-1) var(--tmc-space-2);
    text-align: start;
    vertical-align: middle;
  }
  .entries thead th {
    color: var(--tmc-fg-muted);
    font-weight: normal;
  }
  .entries tbody tr + tr {
    border-top: 1px solid var(--tmc-section-header-border);
  }
  .entries .name {
    font-weight: normal;
    overflow-wrap: anywhere;
  }
  .entries .name .muted {
    margin-inline-start: var(--tmc-space-2);
  }
  .number {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .entries .number {
    text-align: end;
  }
  .entries .actions {
    text-align: end;
  }
  .largest {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .largest li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--tmc-space-2);
    padding: var(--tmc-space-1) 0;
  }
  .largest-path {
    flex: 1;
  }
</style>
