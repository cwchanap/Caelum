<script lang="ts">
  import type { RuntimeController, RuntimeSnapshot } from "../runtime/types";
  import MapTextOverlay from "./MapTextOverlay.svelte";
  import OverlayLegend from "./OverlayLegend.svelte";

  interface Props {
    runtime: Pick<RuntimeController, "mountCanvas" | "adjustCamera">;
    snapshot: RuntimeSnapshot | null;
    onShellError: (message: string) => void;
    musicEnabled?: boolean;
    onToggleMusic?: () => void;
    occluder?: { left: number; top: number; width: number; height: number };
  }

  let {
    runtime,
    snapshot,
    onShellError,
    musicEnabled = true,
    onToggleMusic = () => {},
    occluder,
  }: Props = $props();
  let host = $state<HTMLDivElement | null>(null);

  // Mount into the surface only, so the Svelte-owned map text overlay
  // survives the runtime's canvas replacement.
  function mountRuntime(element: HTMLDivElement) {
    let teardown: (() => void) | undefined;
    try {
      teardown = runtime.mountCanvas(element);
    } catch (error) {
      onShellError(
        error instanceof Error
          ? error.message
          : "Failed to attach game canvas.",
      );
    }
    return { destroy: () => teardown?.() };
  }

  export function focus(): void {
    host?.focus();
  }
</script>

<div
  class="board"
  data-testid="game-canvas-host"
  bind:this={host}
  tabindex="-1"
  role="region"
  aria-label="City map"
  aria-describedby="game-canvas-description"
>
  <div class="board-surface" use:mountRuntime></div>
  {#if snapshot !== null}
    <MapTextOverlay
      state={snapshot.state}
      ui={snapshot.ui}
      camera={snapshot.camera}
      {occluder}
    />
    <OverlayLegend activeOverlay={snapshot.ui.activeOverlay} {occluder} />
  {/if}
  {#if snapshot !== null && snapshot.state.chapter !== null}
    <button
      type="button"
      class="board-music"
      data-testid="chapter-music-toggle"
      aria-label="Chapter music"
      aria-pressed={musicEnabled}
      title={musicEnabled ? "Turn music off" : "Turn music on"}
      onclick={onToggleMusic}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <path
          d="M3 8v4h3l4 3V5L6 8z"
          fill="currentColor"
          stroke="currentColor"
          stroke-width="1.3"
          stroke-linejoin="round"
        />
        {#if musicEnabled}
          <path
            d="M12.5 7.5a3.5 3.5 0 0 1 0 5M14.5 5.5a6 6 0 0 1 0 9"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
          />
        {:else}
          <path
            d="M12.5 8l4 4m0-4-4 4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
          />
        {/if}
      </svg>
    </button>
  {/if}
  <div class="segmented board-zoom" role="group" aria-label="Map view">
    <button
      type="button"
      data-testid="map-zoom-in"
      aria-label="Zoom in"
      title="Zoom in (+)"
      onclick={() => runtime.adjustCamera({ kind: "zoomIn" })}>+</button
    >
    <button
      type="button"
      data-testid="map-zoom-out"
      aria-label="Zoom out"
      title="Zoom out (-)"
      onclick={() => runtime.adjustCamera({ kind: "zoomOut" })}>−</button
    >
    <button
      type="button"
      data-testid="map-zoom-fit"
      aria-label="Show whole map"
      title="Show whole map (0)"
      disabled={snapshot?.camera == null}
      onclick={() => runtime.adjustCamera({ kind: "fit" })}>Fit</button
    >
  </div>
</div>
<p id="game-canvas-description" class="sr-only">
  Build and inspect the transport sandbox on the city map. Scroll to zoom; drag,
  middle-drag, or hold Space and drag to pan.
</p>
