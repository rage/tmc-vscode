<script lang="ts">
  import type { ComponentProps } from "svelte"
  import { tick, untrack } from "svelte"

  import type {
    ExerciseAction,
    ExerciseSection,
    ExerciseSubmissionPanel,
    FeedbackAnswer,
    SubmissionView,
    WebviewError,
  } from "../../../shared/lib"
  import { ActionKeys, isSubmissionUnderWay, withoutLogIn } from "../../../shared/lib"
  import type { BarAction } from "../components/ActionBar.svelte"
  import ActionBar from "../components/ActionBar.svelte"
  import type { MenuAction } from "../components/ActionMenu.svelte"
  import ActionMenu from "../components/ActionMenu.svelte"
  import Button from "../components/Button.svelte"
  import CodeBlock from "../components/CodeBlock.svelte"
  import Disclosure from "../components/Disclosure.svelte"
  import ErrorNotice from "../components/ErrorNotice.svelte"
  import Meter from "../components/Meter.svelte"
  import PanelHeader from "../components/PanelHeader.svelte"
  import PasteHelpBox from "../components/PasteHelpBox.svelte"
  import ScreenFailures from "../components/ScreenFailures.svelte"
  import StatusBanner from "../components/StatusBanner.svelte"
  import SubmissionFeedbackForm from "../components/SubmissionFeedbackForm.svelte"
  import TestResults from "../components/TestResults.svelte"
  import ToolbarButton from "../components/ToolbarButton.svelte"
  import { announce } from "../utilities/a11y.svelte"
  import { provideCommandRunner, remedyButton } from "../utilities/commands.svelte"
  import { runningActions } from "../utilities/runningActions.svelte"
  import { listenForFailures } from "../utilities/screenFailures.svelte"
  import { addMessageListener, createRequester } from "../utilities/script"
  import { restoreScroll, uiState } from "../utilities/uiState.svelte"
  import { vscode } from "../utilities/vscode"
  import { runningTestsView, testsNotFinishedView } from "./exerciseSubmission/clearedViews"
  import SubmissionHistory from "./exerciseSubmission/SubmissionHistory.svelte"

  interface Props {
    panel: ExerciseSubmissionPanel
  }

  type BarSecondary = NonNullable<ComponentProps<typeof ActionBar>["secondary"]>

  let { panel }: Props = $props()

  const SUBMIT_PROMPT = "All tests pass. Submit for grading?"

  const sourcePanel = $derived({ id: panel.id, type: panel.type })
  const subtitle = $derived(
    panel.organization ? [panel.courseTitle, panel.organization] : [panel.courseTitle],
  )
  const request = createRequester()

  // Undefined only until the host's first view arrives.
  let latest = $state.raw<SubmissionView | undefined>(undefined)
  // The view a test run started over; while `latest` is still it, its results stay cleared.
  let viewBeforeRun = $state.raw<SubmissionView | undefined>(undefined)
  let isRunningTestsNoted = false
  let isResultFresh = $state(false)
  let isFeedbackSending = $state(false)
  let feedbackError = $state<WebviewError | undefined>(undefined)
  let isKeepWaitingRequested = $state(false)
  // Until the upload ends one way or the other: the host only stops it.
  let isCancelRequested = $state(false)
  // svelte-ignore state_referenced_locally -- the panel identity never changes: a new one remounts
  const exerciseKey = ActionKeys.exercise(panel.exerciseId)
  // A test run of this exercise, from wherever it was started, or a click here the host has not
  // yet taken up.
  const isTesting = $derived(
    runningActions.get(exerciseKey)?.operation === "testing" ||
      runningActions.isPending(ActionKeys.testRequest(panel.exerciseId)),
  )
  $effect.pre(() => {
    if (!isTesting) {
      isRunningTestsNoted = false
      return
    }
    if (!isRunningTestsNoted) {
      isRunningTestsNoted = true
      const shown = untrack(() => latest)
      // The host keeps showing a submission under way instead of the run's results.
      if (!shown || !isSubmissionUnderWay(shown)) {
        viewBeforeRun = shown
        isResultFresh = false
      }
    }
  })
  const isResultCleared = $derived(latest !== undefined && latest === viewBeforeRun)
  const view = $derived(
    latest === undefined || !isResultCleared
      ? latest
      : isTesting
        ? runningTestsView(latest)
        : testsNotFinishedView(latest),
  )
  const feedbackStatus = $derived(
    view?.feedback?.isSent ? "sent" : isFeedbackSending ? "sending" : "editing",
  )
  let keepWaitingError = $state<WebviewError | undefined>(undefined)
  let isHistoryOpen = $state(false)
  let history = $state<ReturnType<typeof SubmissionHistory> | undefined>(undefined)
  let isHistoryLoading = $state(false)
  let isGetHelpOpen = $state(false)
  // Get help stays for a student who asked for it where the result would not offer it, until
  // the result changes.
  const isGetHelpRequested = uiState("isGetHelpRequested", false)
  // The last section request handled, so one resent after a reload does not paste again.
  const handledSectionSerial = uiState("handledSectionSerial", 0)
  let pasteHelp = $state<ReturnType<typeof PasteHelpBox> | undefined>(undefined)

  // Logged out, Log In to Submit asks instead; a refusal says why submitting is not offered.
  const isSubmitPromptShown = $derived(
    view?.phase === "testedLocally" &&
      !view.isLoggedOut &&
      !view.submitRefusal &&
      !view.exerciseState,
  )
  const explanation = $derived(
    view?.phase === "testedLocally" && !view.isLoggedOut ? undefined : view?.explanation,
  )

  const isLocalRun = $derived(view?.phase === "testedLocally" || view?.phase === "failedLocally")
  const isInProgress = $derived(view?.phase === "uploading" || view?.phase === "grading")
  const isLocalRunError = $derived(
    view?.phase === "failedLocally" && view.testCases.length === 0 && !view.validations,
  )
  const isTestsRunningShown = $derived(isResultCleared && isTesting)
  const canRetry = $derived(
    (view?.phase === "finished" || view?.phase === "failed") && !view.isExercisePassed,
  )

  /** The key `action` runs under, which its button shows as pending while it runs. */
  function keyOf(action: ExerciseAction): string {
    switch (action) {
      case "runTests":
        return ActionKeys.testRequest(panel.exerciseId)
      case "submit":
        return exerciseKey
      case "logInToSubmit":
        return ActionKeys.screen(panel.id, action)
      case "openNextExercise":
        return view?.nextExercise
          ? ActionKeys.exerciseFolder(view.nextExercise.id)
          : ActionKeys.screen(panel.id, action)
      case "openExercise":
        return ActionKeys.exerciseFolder(panel.exerciseId)
      case "openCourseHome":
      case "showTestOutput":
        return ActionKeys.screen(panel.id, action)
    }
  }

  /** Whether `action` runs: under its own key, or as what runs on the exercise's files. */
  function isRunning(action: ExerciseAction): boolean {
    const operation = runningActions.get(exerciseKey)?.operation
    switch (action) {
      case "runTests":
        return operation === "testing" || runningActions.isPending(keyOf(action))
      case "submit":
        // Clicked and not yet taken up, or submitting however it was started.
        return (
          runningActions.isPending(exerciseKey) &&
          (operation === undefined || operation === "submitting")
        )
      case "logInToSubmit":
      case "openNextExercise":
      case "openExercise":
      case "openCourseHome":
      case "showTestOutput":
        return runningActions.isPending(keyOf(action))
    }
  }

  const EXERCISE_ACTIONS: ExerciseAction[] = [
    "runTests",
    "submit",
    "logInToSubmit",
    "openNextExercise",
    "openExercise",
  ]
  // At most one at a time from this panel: each of them reads or writes the exercise.
  const runningAction = $derived(EXERCISE_ACTIONS.find((action) => isRunning(action)))

  /** A bar button that runs `action`, shown as working while it runs and held while another does. */
  function exerciseActionButton(action: ExerciseAction, label: string, icon?: string): BarAction {
    const isPending = runningAction === action
    const runningLabel = isPending ? runningActions.labelOf(keyOf(action), exerciseKey) : undefined
    return {
      key: action,
      // e.g. "Checking hello before submitting…"
      label: runningLabel ? `${runningLabel}…` : label,
      icon,
      pending: isPending,
      disabled: runningAction !== undefined && !isPending,
      onclick: () => runExerciseAction(action),
    }
  }
  const runTests: BarAction = $derived(exerciseActionButton("runTests", "Run Tests", "beaker"))
  const logInToSubmit: BarAction = $derived(
    exerciseActionButton("logInToSubmit", "Log In to Submit", "sign-in"),
  )
  const showTestOutput: BarAction = $derived(
    exerciseActionButton("showTestOutput", "Show Full Test Output", "output"),
  )
  const submitAgain: BarAction = $derived(
    view?.isLoggedOut
      ? logInToSubmit
      : exerciseActionButton("submit", "Submit Again", "cloud-upload"),
  )
  const submit: BarAction = $derived(
    view?.isLoggedOut ? logInToSubmit : { ...submitAgain, label: "Submit" },
  )

  const openCourseHome: BarAction = $derived(
    exerciseActionButton("openCourseHome", "Course Home", "home"),
  )
  const openExercise: BarAction = $derived(
    exerciseActionButton("openExercise", "Open Exercise", "go-to-file"),
  )
  const exerciseStateNote = $derived(
    view?.exerciseState === "notOnDisk"
      ? "This exercise is no longer on this computer. Open it to download it again."
      : view?.exerciseState === "removed"
        ? "This exercise was removed from the course, so it can no longer be submitted."
        : view?.submitRefusal,
  )
  const triesNote = $derived(
    view?.triesLeft === undefined || view.submitRefusal || isInProgress
      ? undefined
      : `${view.triesLeft} ${view.triesLeft === 1 ? "try" : "tries"} left on this exercise.`,
  )
  const showSolution = $derived.by((): BarAction | undefined => {
    const solutionUrl = view?.solutionUrl
    return solutionUrl
      ? {
          label: "Show Model Solution",
          icon: "lightbulb",
          onclick: () => showInBrowser(solutionUrl),
        }
      : undefined
  })

  // The error's own remedies, such as Log In, come before trying again. Logged out, Log In to
  // Submit is the one Log In.
  const shownError = $derived(
    view?.error && view.isLoggedOut ? withoutLogIn(view.error) : view?.error,
  )
  // svelte-ignore state_referenced_locally -- the panel identity never changes: a new one remounts
  const commands = provideCommandRunner(panel)
  const remedies = $derived(
    (shownError?.actions ?? []).map((remedy): BarAction => remedyButton(remedy, commands)),
  )

  const showSubmission = $derived.by((): BarAction | undefined => {
    const submissionUrl = view?.submissionUrl
    return submissionUrl
      ? {
          label: "Show Submission in Browser",
          onclick: () => showInBrowser(submissionUrl),
        }
      : undefined
  })

  /** The state's one suggested next step and its alternatives; the rest is in `menuActions`. */
  const stateActions = $derived.by((): ComponentProps<typeof ActionBar> => {
    if (view === undefined) {
      const running = runningActions.get(exerciseKey)
      return running
        ? { primary: { label: `${running.label}…`, pending: true, onclick: () => {} } }
        : {}
    }
    if (isInProgress) {
      const runInBackground: BarAction = { label: "Run in Background", onclick: closePanel }
      const cancel: BarAction = {
        key: "cancel",
        label: isCancelRequested ? "Cancelling…" : "Cancel",
        pending: isCancelRequested,
        onclick: cancelUpload,
      }
      const canCancel = runningActions.get(exerciseKey)?.isCancellable === true
      return { secondary: canCancel ? [cancel, runInBackground] : [runInBackground] }
    }
    if (isResultCleared) {
      return { primary: runTests }
    }
    const [remedy] = remedies
    if (view?.canKeepWaiting) {
      return {
        primary: { label: "Keep Waiting", pending: isKeepWaitingRequested, onclick: keepWaiting },
        secondary: remedy ? [remedy] : [],
      }
    }
    // The host offers the next exercise once this one is passed or waits only for a review.
    if (view?.nextExercise) {
      const next = view.nextExercise.name
      // A failing submission after the pass: the student may want to fix what they broke.
      const isThisOneFailed = view.tone !== "passed" && !view.exerciseState
      return {
        primary: exerciseActionButton("openNextExercise", `Next: ${next}`),
        secondary: isThisOneFailed
          ? view.submitRefusal
            ? [runTests]
            : [runTests, submitAgain]
          : showSolution
            ? [showSolution]
            : [],
      }
    }
    // Nothing follows a passed exercise, so the course is where to go on.
    if (view?.isExercisePassed && !view.exerciseState) {
      return { primary: openCourseHome, secondary: showSolution ? [showSolution] : [] }
    }
    if (view?.exerciseState === "notOnDisk") {
      return { primary: openExercise }
    }
    if (view?.exerciseState === "removed") {
      return { secondary: [runTests] }
    }
    if (view?.submitRefusal) {
      return { secondary: showSolution ? [runTests, showSolution] : [runTests] }
    }
    if (view?.phase === "testedLocally") {
      return { primary: submit }
    }
    if (view?.phase === "failedLocally") {
      // Partial points are a reason to submit; a run that produced no results has nothing to send.
      return {
        primary: runTests,
        secondary: isLocalRunError ? [showTestOutput] : [submit, showTestOutput],
      }
    }
    if (view?.phase === "standing") {
      if (view.isExercisePassed) {
        return showSolution ? { secondary: [showSolution] } : {}
      }
      return { primary: runTests, secondary: [view.wasSubmitted ? submitAgain : submit] }
    }
    if (canRetry) {
      if (remedy) {
        return { primary: remedy, secondary: [submitAgain] }
      }
      // A failed submission never reached the tests, so sending it again comes first.
      return view?.phase === "failed"
        ? { primary: submitAgain, secondary: [runTests] }
        : { primary: runTests, secondary: [submitAgain] }
    }
    if (remedy) {
      return { primary: remedy }
    }
    return view?.isExercisePassed && showSolution ? { secondary: [showSolution] } : {}
  })

  const barActions = $derived.by((): ComponentProps<typeof ActionBar> => {
    const { primary, secondary = [] } = stateActions
    if (!showSubmission) {
      return stateActions
    }
    return { primary, secondary: [...secondary, showSubmission] as BarSecondary }
  })

  const isSolutionInBar = $derived.by(() => {
    const secondary: readonly BarAction[] = barActions.secondary ?? []
    return showSolution !== undefined && secondary.includes(showSolution)
  })

  const menuActions = $derived.by((): MenuAction[] => {
    const solutionUrl = view?.solutionUrl
    const materialUrl = view?.materialUrl
    return [
      ...(solutionUrl
        ? isSolutionInBar
          ? []
          : [{ label: "Show Model Solution", onselect: () => showInBrowser(solutionUrl) }]
        : materialUrl
          ? [{ label: "Open Course Material", onselect: () => showInBrowser(materialUrl) }]
          : []),
      // Always offered; the Get Help section shows unasked only on results that did not pass.
      ...(view && !view.exerciseState
        ? [{ label: "Get Help", onselect: () => openSection("getHelp") }]
        : []),
      ...(isLocalRun
        ? [{ label: "Show Full Test Output", onselect: () => runExerciseAction("showTestOutput") }]
        : []),
      ...(isHistoryShown ? [{ label: "History", onselect: () => openSection("history") }] : []),
    ]
  })

  const isHistoryShown = $derived(view !== undefined && view.exerciseState !== "removed")
  const isGetHelpShown = $derived(
    view !== undefined && !view.exerciseState && (view.canPaste || isGetHelpRequested.current),
  )
  const restoreRefusal = $derived(
    view?.exerciseState === "notOnDisk"
      ? "Open the exercise again to restore a submission over it."
      : view?.isLoggedOut
        ? "Log in to restore a submission."
        : undefined,
  )

  // svelte-ignore state_referenced_locally -- the panel identity (id/type)
  // is fixed for the lifetime of the component, capturing the initial value is intended
  const screenFailures = listenForFailures(panel)
  // svelte-ignore state_referenced_locally -- as above
  addMessageListener(panel, (message) => {
    if (message.type === "openExerciseSection") {
      if (message.serial > handledSectionSerial.current) {
        handledSectionSerial.current = message.serial
        void openSection(message.section, message.shouldPaste)
      }
      return
    }
    if (message.type !== "submissionView") {
      return
    }
    const previous = latest
    const next = message.view
    // Results arriving where a test run had cleared the old ones.
    const isNewResult = previous !== undefined && previous === viewBeforeRun
    if (previous === undefined && isTesting) {
      viewBeforeRun = next
    }
    latest = next
    if (previous?.phase !== next.phase) {
      isCancelRequested = false
    }
    // Help asked for on a result that did not pass stays with it, not with the next one.
    if (previous?.canPaste && !next.canPaste) {
      isGetHelpRequested.current = false
      isGetHelpOpen = false
    }
    if (previous === undefined) {
      void tick().then(restoreScroll)
    }
    const latestStep = next.progressSteps.at(-1)
    if (isNewResult) {
      isResultFresh = true
    }
    if (isSubmitPromptShown && (isNewResult || previous?.localPassAt !== next.localPassAt)) {
      announce(`${next.headline}. ${SUBMIT_PROMPT}`)
    } else if (
      isNewResult ||
      previous?.phase !== next.phase ||
      previous.headline !== next.headline
    ) {
      announce(next.headline)
    } else if (latestStep !== undefined && latestStep !== previous.progressSteps.at(-1)) {
      announce(latestStep)
    }
  })

  $effect(() => {
    if (isResultCleared && !isTesting && view) {
      announce(view.headline)
    }
  })
  function closePanel() {
    vscode.postMessage({ type: "closeSidePanel" })
  }
  function runExerciseAction(action: ExerciseAction) {
    if (runningAction !== undefined) {
      return
    }
    runningActions.start(keyOf(action), (actionId) => ({
      type: "exerciseAction",
      sourcePanel,
      actionId,
      action,
    }))
  }
  function cancelUpload() {
    if (!isCancelRequested) {
      isCancelRequested = true
      runningActions.cancel(exerciseKey)
      // A focused button's new name is not reliably read out.
      announce("Cancelling the submission")
    }
  }
  function showInBrowser(url: string) {
    vscode.postMessage({ type: "openLinkInBrowser", url })
  }
  /** Opens `section` and moves the focus to it, pasting there for `shouldPaste`. */
  async function openSection(section: ExerciseSection, shouldPaste = false) {
    if (section === "history") {
      isHistoryOpen = true
    } else {
      isGetHelpRequested.current = true
      isGetHelpOpen = true
    }
    await tick()
    const toggleId = section === "history" ? historyToggleId : getHelpToggleId
    document.querySelector<HTMLElement>(`[id="${toggleId}"]`)?.focus()
    if (shouldPaste) {
      await pasteHelp?.paste()
    }
  }
  async function keepWaiting() {
    if (isKeepWaitingRequested) {
      return
    }
    isKeepWaitingRequested = true
    runningActions.watch(exerciseKey)
    keepWaitingError = undefined
    const outcome = await request("keepWaitingForGrading", { sourcePanel })
    isKeepWaitingRequested = false
    if (!outcome.ok) {
      keepWaitingError = outcome.error
    }
  }
  async function copyToClipboard(text: string) {
    const outcome = await request("copyToClipboard", { sourcePanel, text })
    announce(outcome.ok ? "Copied to the clipboard" : "Could not copy to the clipboard")
  }
  async function sendFeedback(answers: FeedbackAnswer[]) {
    isFeedbackSending = true
    feedbackError = undefined
    runningActions.watch(ActionKeys.screen(panel.id, "feedback"))
    const outcome = await request("sendFeedback", { sourcePanel, answers })
    isFeedbackSending = false
    if (!outcome.ok) {
      feedbackError = outcome.error
    }
  }

  const sectionIdPrefix = $props.id()
  const historyToggleId = `${sectionIdPrefix}-history`
  const submitPromptId = `${sectionIdPrefix}-submit-prompt`
  const getHelpToggleId = `${sectionIdPrefix}-get-help`
</script>

<PanelHeader title={panel.exerciseName} {subtitle} shouldFocusOnMount={false}>
  {#snippet toolbar()}
    <ActionMenu actions={menuActions} />
    <ToolbarButton icon="close" label="Close" onclick={closePanel} />
  {/snippet}
</PanelHeader>

<div class="result" class:fresh={isResultFresh} onanimationend={() => (isResultFresh = false)}>
  <StatusBanner tone={view?.tone ?? "progress"} title={view?.headline ?? "Loading…"}>
    {#if isInProgress || isTestsRunningShown || view === undefined}
      <vscode-progress-bar
        aria-label={isTestsRunningShown
          ? "Running tests"
          : view
            ? "Processing submission"
            : "Loading"}
        indeterminate={view?.progressFraction === undefined}
        value={(view?.progressFraction ?? 0) * 100}
      ></vscode-progress-bar>
      {#if view && view.progressSteps.length > 0}
        <ul class="progress-steps">
          {#each view.progressSteps as step, index (index)}
            {@const isDone = index < view.progressSteps.length - 1}
            <li>
              <vscode-icon
                class="step-icon"
                class:done={isDone}
                name={isDone ? "check" : "arrow-right"}
                aria-hidden="true"
              ></vscode-icon>
              {#if isDone}<span class="visually-hidden">Done:</span>{/if}
              <span>{step}</span>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
    {#if view?.points}
      <Meter label="Points" value={view.points.given} max={view.points.max} />
    {:else if view?.heldPointsMax !== undefined}
      <p class="muted">Points after review, out of {view.heldPointsMax}</p>
    {/if}
    {#if isSubmitPromptShown}
      <p id={submitPromptId}>{SUBMIT_PROMPT}</p>
    {:else if explanation}
      <p>{explanation}</p>
    {/if}
    {#if view?.pendingReview}
      <p>{view.pendingReview}</p>
    {/if}
    {#if view?.feedbackText}
      <p class="feedback-text"><span class="muted">Grader feedback:</span> {view.feedbackText}</p>
    {/if}
    {#if shownError}
      {@const detailsId = shownError.detailsId}
      <div role="alert">
        <p>{shownError.message}</p>
      </div>
      {#if detailsId !== undefined}
        <Button
          secondary
          onclick={() => vscode.postMessage({ type: "showErrorDetails", detailsId })}
        >
          Show Details
        </Button>
      {/if}
    {/if}
    {#if view?.serverOutput}
      <CodeBlock
        code={view.serverOutput}
        label={isLocalRun ? "Test output" : "Server output"}
        oncopy={copyToClipboard}
      />
    {/if}
  </StatusBanner>
</div>

{#if view !== undefined}
  {#if exerciseStateNote}
    <p class="muted">{exerciseStateNote}</p>
  {:else if triesNote}
    <p class="muted">{triesNote}</p>
  {/if}
  <div
    role={isSubmitPromptShown ? "group" : undefined}
    aria-labelledby={isSubmitPromptShown ? submitPromptId : undefined}
  >
    <ActionBar {...barActions} />
  </div>
  <ScreenFailures failures={screenFailures} isLogInShown={view.isLoggedOut === true} />
  {#if keepWaitingError}
    <ErrorNotice error={keepWaitingError} title="Could not keep waiting" />
  {/if}

  {#if view.testCases.length > 0 || view.validations}
    <TestResults
      testCases={view.testCases}
      validations={view.validations}
      oncopy={copyToClipboard}
    />
  {/if}

  {#if view.valgrind}
    <Disclosure title="Valgrind output" persistAs="valgrind">
      <CodeBlock code={view.valgrind} label="Valgrind output" oncopy={copyToClipboard} />
    </Disclosure>
  {/if}

  {#if view.feedback}
    <SubmissionFeedbackForm
      questions={view.feedback.questions}
      status={feedbackStatus}
      error={feedbackError}
      onsend={sendFeedback}
    />
  {/if}

  {#if isGetHelpShown || isHistoryShown}
    <div class="more">
      {#if isGetHelpShown}
        <Disclosure
          title="Need help?"
          persistAs="getHelp"
          toggleId={getHelpToggleId}
          bind:open={isGetHelpOpen}
        >
          <PasteHelpBox bind:this={pasteHelp} {sourcePanel} oncopy={copyToClipboard} />
        </Disclosure>
      {/if}
      {#if isHistoryShown}
        <Disclosure
          title="History"
          persistAs="history"
          toggleId={historyToggleId}
          bind:open={isHistoryOpen}
        >
          {#snippet actions()}
            <ToolbarButton
              icon="refresh"
              label="Refresh History"
              pending={isHistoryLoading}
              pendingLabel="Refreshing History…"
              onclick={() => void history?.load()}
            />
          {/snippet}
          {#if isHistoryOpen}
            <SubmissionHistory
              bind:this={history}
              bind:isLoading={isHistoryLoading}
              {sourcePanel}
              {restoreRefusal}
            />
          {/if}
        </Disclosure>
      {/if}
    </div>
  {/if}
{/if}

<style>
  .result.fresh {
    border-radius: var(--tmc-radius);
    animation: result-highlight 1.2s ease-out;
  }
  @keyframes result-highlight {
    from {
      outline: 2px solid var(--tmc-focus-border);
      outline-offset: 2px;
    }
    to {
      outline: 2px solid transparent;
      outline-offset: 2px;
    }
  }
  vscode-progress-bar {
    display: block;
    margin-top: var(--tmc-space-3);
  }
  .progress-steps {
    list-style: none;
    padding: 0;
  }
  .progress-steps li {
    display: flex;
    align-items: center;
    gap: var(--tmc-space-2);
    min-height: var(--tmc-list-row-height);
  }
  .step-icon {
    flex: none;
  }
  .done {
    color: var(--tmc-status-passed);
  }
  .feedback-text {
    white-space: pre-wrap;
  }
  .more {
    margin-top: var(--tmc-space-6);
  }
</style>
