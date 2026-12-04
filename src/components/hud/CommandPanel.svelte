<script lang="ts">
  import { tick, type Snippet } from "svelte";
  import type { CommandDestination } from "../../ui/uiState";

  interface Props {
    destination: CommandDestination;
    title: string;
    canClose: boolean;
    onClose: () => void;
    /** Header chip next to the title (the Lines draft's mode/route badge). */
    badge?: Snippet;
    /** Pinned below the scroll body (the Lines draft's Save/Cancel bar). */
    footer?: Snippet;
    /** Accessible name for the × control; defaults to `Close ${title}`. */
    closeLabel?: string;
    children?: Snippet;
  }

  let {
    destination,
    title,
    canClose,
    onClose,
    badge,
    footer,
    closeLabel,
    children,
  }: Props = $props();
  let region: HTMLElement | null = $state(null);

  $effect(() => {
    const openedDestination = destination;
    void tick().then(() => {
      if (destination === openedDestination) region?.focus();
    });
  });
</script>

<section
  bind:this={region}
  id={`command-panel-${destination}`}
  class="card command-panel"
  data-testid="command-panel"
  data-command-panel={destination}
  aria-labelledby={`command-panel-title-${destination}`}
  tabindex="-1"
>
  <header class="command-panel__header">
    <div class="command-panel__title-row">
      <h2 id={`command-panel-title-${destination}`} {title}>{title}</h2>
      {#if badge}{@render badge()}{/if}
    </div>
    <button
      type="button"
      class="btn"
      disabled={!canClose}
      onclick={onClose}
      aria-label={closeLabel ?? `Close ${title}`}>×</button
    >
  </header>
  <div class="command-panel__body">
    {#if children}{@render children()}{/if}
  </div>
  {#if footer}
    <footer class="command-panel__footer">{@render footer()}</footer>
  {/if}
</section>

<style>
  .command-panel {
    --panel-surface: var(--surface, #faf6ea);
    --panel-line: var(--line-strong, rgba(62, 54, 38, 0.28));
    --panel-ink: var(--ink, #2f3a3f);
    --panel-muted: var(--ink-mid, #5d6d72);
    --panel-signal: var(--accent, #0f8a70);
    overflow: hidden;
  }

  .command-panel:focus-visible {
    outline: 2px solid var(--panel-signal);
    outline-offset: 3px;
  }

  .command-panel__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--panel-line);
  }

  .command-panel__title-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .command-panel__footer {
    flex: 0 0 auto;
    padding: 12px 16px;
    border-top: 1px solid var(--panel-line);
    background: var(--panel-surface);
  }

  .command-panel__header h2 {
    margin: 0;
    min-width: 0;
    overflow: hidden;
    font-family: var(--font-display, system-ui, sans-serif);
    font-size: 18px;
    font-weight: 600;
    line-height: 1.2;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .command-panel__header button {
    display: grid;
    width: 36px;
    height: 36px;
    place-items: center;
    border: 1px solid transparent;
    border-radius: 6px;
    color: var(--panel-muted);
    background: transparent;
    cursor: pointer;
    font-size: 24px;
    line-height: 1;
  }

  .command-panel__header button:hover:not(:disabled) {
    color: var(--panel-ink);
    border-color: var(--panel-line);
  }

  .command-panel__header button:focus-visible {
    outline: 2px solid var(--panel-signal);
    outline-offset: 2px;
  }

  .command-panel__header button:disabled {
    cursor: not-allowed;
    opacity: 0.45;
  }

  .command-panel__body {
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 16px;
  }

  @media (prefers-reduced-motion: reduce) {
    .command-panel {
      scroll-behavior: auto;
    }
  }
</style>
