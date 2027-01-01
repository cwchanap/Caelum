<script lang="ts">
  import type { Overlay } from "../domain/types";
  import { OVERLAY_CATALOG } from "../ui/overlayCatalog";

  interface Props {
    activeOverlay: Overlay | null;
    /** Measured chapter goals card box in board CSS px, if it is visible. */
    occluder?: { left: number; top: number; width: number; height: number };
  }

  let { activeOverlay, occluder }: Props = $props();
  const descriptor = $derived(
    activeOverlay === null ? null : OVERLAY_CATALOG[activeOverlay],
  );
  // The chapter goals card owns the legend's usual top-left slot. In both
  // card states the legend starts just below the measured box instead.
  const top = $derived(
    occluder === undefined
      ? undefined
      : `${occluder.top + occluder.height + 8}px`,
  );
</script>

{#if descriptor !== null}
  <div
    class="card overlay-legend"
    data-testid="overlay-legend"
    role="region"
    aria-label="{descriptor.label} legend"
    style:top
  >
    <h2 class="overlay-legend__title">{descriptor.label}</h2>
    <p class="overlay-legend__copy">{descriptor.legendText}</p>
    <div
      class="overlay-legend__swatches"
      style:background-color={descriptor.swatchBackground}
      aria-hidden="true"
    >
      {#each descriptor.swatches as swatch, index (index)}
        <span
          class="overlay-legend__swatch"
          data-testid="overlay-legend-swatch"
          style:background-color={swatch}
        ></span>
      {/each}
    </div>
  </div>
{/if}
