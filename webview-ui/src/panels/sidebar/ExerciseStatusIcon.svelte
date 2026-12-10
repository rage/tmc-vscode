<script lang="ts" module>
  import type { SidebarExerciseStatus } from "../../../../shared/lib"

  interface Glyph {
    name: string
    tone?: "passed" | "warning" | "muted"
    isSpinning?: boolean
  }

  // Distinct shapes, so the status reads without color: the ring fills as work goes on.
  const GLYPHS: Record<SidebarExerciseStatus, Glyph> = {
    notStarted: { name: "circle-large-outline" },
    inProgress: { name: "color-mode" },
    testsPass: { name: "check" },
    grading: { name: "sync", isSpinning: true },
    passed: { name: "pass-filled", tone: "passed" },
    closed: { name: "circle-slash" },
    inReview: { name: "eye" },
    downloading: { name: "loading", isSpinning: true },
    downloadFailed: { name: "warning", tone: "warning" },
    browserOnly: { name: "globe", tone: "muted" },
    removed: { name: "trash" },
  }
</script>

<script lang="ts">
  import { reducedMotion } from "../../utilities/a11y.svelte"

  interface Props {
    status: SidebarExerciseStatus
  }

  /** An exercise's status as its icon; decorative, since rows and the block say it in words. */
  let { status }: Props = $props()

  const glyph = $derived(GLYPHS[status])
</script>

<vscode-icon
  class={["status-icon", glyph.tone && `tone-${glyph.tone}`]}
  name={glyph.name}
  spin={glyph.isSpinning === true && !reducedMotion.current}
  aria-hidden="true"
></vscode-icon>

<style>
  .status-icon {
    flex: none;
    color: var(--tmc-icon-foreground);
  }
  .tone-passed {
    color: var(--tmc-status-passed);
  }
  .tone-warning {
    color: var(--tmc-status-warning);
  }
  .tone-muted {
    color: var(--tmc-fg-muted);
  }
</style>
