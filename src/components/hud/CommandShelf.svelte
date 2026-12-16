<script lang="ts">
  import type { Tool } from "../../domain/types";
  import type { ShellCommandState } from "../../runtime/types";
  import type { CommandDestination } from "../../ui/uiState";
  import { BUILD_KEY, DEMOLISH_KEY, SELECT_KEY } from "../../ui/shortcuts";

  interface Props {
    command: ShellCommandState;
    onSetDestination: (destination: CommandDestination | null) => void;
    onSetTool: (tool: Extract<Tool, "inspect" | "remove">) => void;
  }

  let { command, onSetDestination, onSetTool }: Props = $props();
  let triggers: Partial<Record<CommandDestination, HTMLButtonElement>> = $state(
    {},
  );

  const destinations = [
    {
      id: "build",
      label: "Build",
      path: "M4 20h16M6 20V8l6-4 6 4v12M9 20v-6h6v6",
    },
    {
      id: "lines",
      label: "Lines",
      path: "M5 5h4v4H5zM15 15h4v4h-4zM9 7h4a4 4 0 0 1 4 4v4",
    },
    { id: "data", label: "Data", path: "M5 19V9M12 19V5M19 19v-7" },
    {
      id: "city",
      label: "City",
      path: "M4 20V8h7v12M11 20V4h9v16M7 12h1M7 16h1M15 8h1M15 12h1M15 16h1",
    },
  ] as const satisfies ReadonlyArray<{
    id: CommandDestination;
    label: string;
    path: string;
  }>;

  function activate(destination: CommandDestination): void {
    // Blocked attempts still forward while the button stays aria-disabled:
    // the runtime commits the blocked-by-draft notice so the player learns
    // why nothing happened.
    onSetDestination(
      command.activeDestination === destination ? null : destination,
    );
  }

  function activateTool(tool: "inspect" | "remove"): void {
    onSetTool(tool);
  }

  export function focusDestination(destination: CommandDestination): void {
    triggers[destination]?.focus();
  }
</script>

<nav
  class="command-shelf"
  data-testid="command-shelf"
  aria-label="Game commands"
>
  <div class="command-shelf__destinations">
    {#each destinations as destination (destination.id)}
      <button
        type="button"
        class="command-shelf__destination"
        class:is-active={command.activeDestination === destination.id ||
          (destination.id === "build" && command.buildToolActive)}
        aria-expanded={command.activeDestination === destination.id}
        aria-controls={`command-panel-${destination.id}`}
        aria-keyshortcuts={destination.id === "build" ? BUILD_KEY : undefined}
        title={destination.id === "build"
          ? `Build (${BUILD_KEY.toUpperCase()})`
          : destination.label}
        aria-disabled={command.routeDraftActive && destination.id !== "lines"
          ? "true"
          : undefined}
        aria-describedby={command.routeDraftActive && destination.id !== "lines"
          ? "route-draft-shelf-gate"
          : undefined}
        data-testid={`command-destination-${destination.id}`}
        onclick={() => activate(destination.id)}
        bind:this={triggers[destination.id]}
      >
        <svg
          class="command-shelf__icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d={destination.path} />
        </svg>
        <span class="command-shelf__label">
          {destination.label}{#if destination.id === "data" && command.activeOverlayLabel !== null}<span
              class="chip command-shelf__badge command-shelf__badge--overlay"
              title={command.activeOverlayLabel}
              >{command.activeOverlayLabel}</span
            >{/if}
        </span>{#if destination.id === "build"}<kbd
            class="command-shelf__shortcut command-shelf__corner-badge"
            aria-hidden="true">{BUILD_KEY.toUpperCase()}</kbd
          >{:else if destination.id === "lines"}<span
            class="chip command-shelf__badge command-shelf__corner-badge"
            aria-label={`${command.lineCount} lines`}>{command.lineCount}</span
          >{/if}
      </button>
    {/each}
  </div>

  <div class="command-shelf__tools" aria-label="Tool modes">
    <button
      type="button"
      class="command-shelf__tool"
      class:is-active={command.selectActive}
      aria-pressed={command.selectActive}
      aria-keyshortcuts={SELECT_KEY}
      title={`Select (${SELECT_KEY.toUpperCase()})`}
      aria-disabled={command.routeDraftActive ? "true" : undefined}
      aria-describedby={command.routeDraftActive
        ? "route-draft-shelf-gate"
        : undefined}
      data-testid="command-tool-select"
      onclick={() => activateTool("inspect")}
    >
      <svg
        class="command-shelf__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M6 3l13 9-7 1-2.5 7z" />
      </svg>
      <span class="command-shelf__tool-label">Select</span>
      <kbd
        class="command-shelf__shortcut command-shelf__corner-badge"
        aria-hidden="true">{SELECT_KEY.toUpperCase()}</kbd
      >
    </button>
    <button
      type="button"
      class="command-shelf__tool command-shelf__tool--danger"
      class:is-active={command.demolishActive}
      aria-pressed={command.demolishActive}
      aria-keyshortcuts={DEMOLISH_KEY}
      title={`Demolish (${DEMOLISH_KEY.toUpperCase()})`}
      aria-disabled={command.routeDraftActive ? "true" : undefined}
      aria-describedby={command.routeDraftActive
        ? "route-draft-shelf-gate"
        : undefined}
      data-testid="command-tool-demolish"
      onclick={() => activateTool("remove")}
    >
      <svg
        class="command-shelf__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5" />
      </svg>
      <span class="command-shelf__tool-label">Demolish</span>
      <kbd
        class="command-shelf__shortcut command-shelf__corner-badge"
        aria-hidden="true">{DEMOLISH_KEY.toUpperCase()}</kbd
      >
    </button>
    <div class="command-shelf__mode" data-testid="command-active-mode">
      <span class="command-shelf__eyebrow">{command.activeModeEyebrow}</span>
      <span class="command-shelf__mode-value">{command.activeModeLabel}</span>
    </div>
  </div>

  {#if command.routeDraftActive}
    <span
      id="route-draft-shelf-gate"
      data-testid="route-draft-shelf-gate"
      class="command-shelf__gate"
    >
      Save or cancel the active route draft to switch commands.
    </span>
  {/if}
</nav>

<style>
  .command-shelf {
    --shelf-surface: var(--surface-raised, #fffdf6);
    --shelf-line: var(--line-strong, rgba(62, 54, 38, 0.28));
    --shelf-ink: var(--ink, #2f3a3f);
    --shelf-muted: var(--ink-mid, #5d6d72);
    --shelf-signal: var(--accent, #0f8a70);
    --shelf-danger: var(--danger, #bd4a3f);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 16px;
    min-height: 60px;
    padding: 8px 14px;
    border-radius: 16px;
    color: var(--shelf-ink);
    background: linear-gradient(
      180deg,
      var(--shelf-surface),
      var(--surface, #faf6ea)
    );
    border: 1px solid var(--shelf-line);
    box-shadow: 0 10px 28px rgba(62, 54, 38, 0.18);
    font-family: var(--font-body, system-ui, sans-serif);
  }

  .command-shelf__destinations,
  .command-shelf__tools {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .command-shelf__destinations {
    justify-content: center;
  }

  .command-shelf__tools {
    justify-content: flex-end;
    min-width: 0;
    padding-left: 16px;
    border-left: 1px solid var(--shelf-line);
  }

  .command-shelf__destination,
  .command-shelf__tool {
    position: relative;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 44px;
    min-height: 44px;
    /* The 18px top padding reserves the corner-badge row (badge bottom
     * edge) for every button, so badges never sit over the SVG icon. */
    padding: 18px 10px 6px;
    border: 1px solid transparent;
    border-radius: 6px;
    color: var(--shelf-muted);
    background: transparent;
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    transition:
      color 150ms ease,
      background-color 150ms ease,
      border-color 150ms ease,
      opacity 150ms ease;
  }

  .command-shelf__label,
  .command-shelf__tool-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }

  /* Inactive hover is a light neutral fill only: no accent border/icon
   * and no lift. The :not(.is-active) keeps an active button accented
   * while hovered. */
  .command-shelf__destination:hover:not(.is-active),
  .command-shelf__tool:hover:not(.is-active) {
    color: var(--shelf-ink);
    background: color-mix(in srgb, var(--shelf-ink) 6%, transparent);
    border-color: transparent;
  }

  .command-shelf__destination:focus-visible,
  .command-shelf__tool:focus-visible {
    outline: 2px solid var(--shelf-signal);
    outline-offset: 2px;
  }

  .command-shelf__tool--danger:focus-visible {
    outline-color: var(--shelf-danger);
  }

  .command-shelf__destination.is-active,
  .command-shelf__tool.is-active {
    color: var(--shelf-signal);
    background: color-mix(in srgb, var(--shelf-signal) 12%, transparent);
    border-color: color-mix(in srgb, var(--shelf-signal) 42%, transparent);
  }

  .command-shelf__icon {
    width: 20px;
    height: 20px;
    flex: 0 0 auto;
  }

  .command-shelf__badge {
    min-width: 18px;
    padding: 0 4px;
    font-size: 10px;
    line-height: 1.4;
    border-color: color-mix(in srgb, var(--shelf-signal) 45%, transparent);
    color: var(--shelf-signal);
    font-variant-numeric: tabular-nums;
    text-align: center;
  }

  /* display:block overrides .chip's inline-flex: ellipsis only engages on
   * a block container, otherwise the capped text clips mid-word. */
  .command-shelf__badge--overlay {
    display: block;
    max-width: 100px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .command-shelf__shortcut {
    display: inline-grid;
    place-items: center;
    min-width: 16px;
    padding: 0 3px;
    border: 1px solid var(--shelf-line);
    border-radius: 4px;
    color: var(--shelf-muted);
    font-family: var(--font-body, system-ui, sans-serif);
    font-size: 9px;
    line-height: 1.4;
    text-align: center;
  }

  /* Shortcut/count badges sit at the button's top-right corner;
   * absolute so they never widen the icon-over-label column, and the
   * buttons' reserved top padding keeps them clear of the icon. */
  .command-shelf__corner-badge {
    position: absolute;
    top: 2px;
    right: 2px;
    background: var(--shelf-surface);
  }

  .command-shelf__tool--danger.is-active {
    color: var(--shelf-danger);
    background: color-mix(in srgb, var(--shelf-danger) 12%, transparent);
    border-color: color-mix(in srgb, var(--shelf-danger) 42%, transparent);
  }

  .command-shelf__mode {
    display: grid;
    gap: 2px;
    min-width: 112px;
    padding-left: 12px;
    border-left: 1px solid var(--shelf-line);
  }

  .command-shelf__eyebrow {
    color: var(--shelf-muted);
    font-family: var(--font-body, system-ui, sans-serif);
    font-size: 10px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .command-shelf__mode-value {
    color: var(--shelf-ink);
    font-family: var(--font-body, system-ui, sans-serif);
    font-size: 12px;
    font-weight: 600;
  }

  .command-shelf__gate {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  /* Stage-width compaction (the shelf lives in .game-stage): supplementary
   * badges/readout shrink first, labels stay, and only the smallest stage
   * falls back to icon-only. Every step keeps >=44px targets and the
   * centred shelf clear of the bottom-left vertical zoom stack. */
  @container (max-width: 1199px) {
    .command-shelf {
      gap: 10px;
      padding: 8px 10px;
    }

    .command-shelf__destinations,
    .command-shelf__tools {
      gap: 6px;
    }

    .command-shelf__tools {
      padding-left: 10px;
    }

    .command-shelf__destination,
    .command-shelf__tool {
      padding: 18px 8px 6px;
    }

    .command-shelf__mode {
      min-width: 96px;
      padding-left: 8px;
    }

    .command-shelf__mode-value {
      max-width: 96px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .command-shelf__badge--overlay {
      max-width: 64px;
    }

    /* Shortcut badges are absolutely positioned and never widen the
     * shelf, so they stay visible at this width; they are only hidden
     * when the narrower stage below actually compacts. */
  }

  @container (max-width: 820px) {
    /* Narrow dock-open stage (e.g. 664px at a 1024px viewport): the
     * active-mode readout and shortcut badges are supplementary, so they
     * leave visual flow (the readout stays in the accessibility tree).
     * Icon-over-label buttons stay, tighter and smaller. */
    .command-shelf {
      gap: 8px;
      padding: 8px 10px;
    }

    .command-shelf__destinations,
    .command-shelf__tools {
      gap: 5px;
    }

    .command-shelf__tools {
      padding-left: 8px;
    }

    .command-shelf__destination,
    .command-shelf__tool {
      padding: 18px 7px 6px;
      font-size: 12px;
    }

    .command-shelf__shortcut {
      display: none;
    }

    .command-shelf__label {
      gap: 4px;
    }

    .command-shelf__badge--overlay {
      max-width: 48px;
    }

    .command-shelf__mode {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }
  }

  @container (max-width: 560px) {
    /* Smallest stage: icon-only fallback (labels stay accessible),
     * still >=44px targets clear of the zoom stack. */
    .command-shelf__label,
    .command-shelf__tool-label {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }

    .command-shelf__destination,
    .command-shelf__tool {
      gap: 0;
      min-width: 44px;
      padding: 18px 8px 6px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .command-shelf__destination,
    .command-shelf__tool {
      transition: none;
    }
  }
</style>
