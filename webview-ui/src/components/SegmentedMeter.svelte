<script lang="ts" module>
  /** One segment: a part of the whole, as wide as its share of `available`. */
  export interface MeterSegment {
    awarded: number
    available: number
    /** Drawn fainter, for a part that takes no submissions yet. */
    isLocked: boolean
  }
</script>

<script lang="ts">
  interface Props {
    /** The accessible name of what is measured, e.g. "Course points". */
    label: string
    awarded: number
    available: number
    segments: MeterSegment[]
  }

  /**
   * A score cut into its parts, a 4px strip with "<awarded> of <available> points" beside it.
   * The whole is one `meter`; the segments only show the course's shape. For a single score use
   * `Meter`.
   */
  let { label, awarded, available, segments }: Props = $props()

  const valueText = $derived(`${awarded} of ${available} points`)
  const shown = $derived(segments.filter((segment) => segment.available > 0))

  function fraction({ awarded: value, available: max }: MeterSegment): number {
    return Math.min(1, Math.max(0, value / max))
  }
</script>

<div class="segmented-meter">
  <div
    class="track"
    role="meter"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={Math.max(available, 0)}
    aria-valuenow={Math.min(Math.max(awarded, 0), Math.max(available, 0))}
    aria-valuetext={valueText}
  >
    {#each shown as segment, index (index)}
      <span
        class={["segment", segment.isLocked && "is-locked"]}
        style:flex-grow={segment.available}
        style:--segment-fraction={fraction(segment)}><span class="fill"></span></span
      >
    {/each}
  </div>
  <span class="value" aria-hidden="true">{valueText}</span>
</div>

<style>
  .segmented-meter {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .track {
    flex: 1;
    display: flex;
    gap: 2px;
    height: 4px;
    min-width: 40px;
  }
  .segment {
    flex-basis: 0;
    min-width: 2px;
    height: 100%;
    border-radius: 1px;
    background: var(--tmc-meter-track);
    /* High Contrast draws extents with outlines, not fills. */
    outline: 1px solid var(--tmc-hc-outline);
    overflow: hidden;
  }
  .is-locked {
    opacity: 0.45;
  }
  .fill {
    display: block;
    height: 100%;
    width: calc(var(--segment-fraction) * 100%);
    background: var(--tmc-earned);
  }
  .value {
    flex: none;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
</style>
