<script lang="ts">
  import type { GameState } from "../domain/types";
  import type { SaveStatus } from "../runtime/saveStatus";
  import type { ShellCommandState, ShellTopbarState } from "../runtime/types";

  interface Props {
    shell: ShellTopbarState;
    command: ShellCommandState;
    cityName: string;
    campaignCity: boolean;
    busy: boolean;
    status: SaveStatus;
    paused: boolean;
    speed: GameState["speed"];
    onTogglePause: () => void;
    onSetSpeed: (speed: 1 | 2 | 4) => void;
    onRetrySave: () => void;
    onOpenData: () => void;
  }

  let {
    shell,
    command,
    cityName,
    campaignCity,
    busy,
    status,
    paused,
    speed,
    onTogglePause,
    onSetSpeed,
    onRetrySave,
    onOpenData,
  }: Props = $props();

  const iconPaths = {
    money:
      "M12 3v18M15.5 8a3.5 3.5 0 0 0-3.5-2.5h-1a3 3 0 0 0 0 6h2a3 3 0 0 1 0 6h-1A3.5 3.5 0 0 1 8.5 15",
    population: "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21a8 8 0 0 1 16 0",
    wait: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 7v5l3 2",
    trips: "M12 4 3 20h18L12 4ZM12 10v4M12 17h.01",
  } as const;

  let tripsButton: HTMLButtonElement | null = $state(null);

  function openData(): void {
    // The runtime toggles a repeated same destination closed, but this card
    // must only ever open Data. Blocked draft attempts still forward so the
    // runtime commits its existing blocked-by-draft notice.
    if (command.activeDestination !== "data") onOpenData();
  }

  export function focusTrips(): void {
    tripsButton?.focus();
  }
</script>

<section class="topbar" data-testid="topbar">
  <div class="card topbar-cluster topbar-cluster--city">
    <div class="topbar-city">
      <span class="readout-label"
        >{campaignCity ? "Campaign city" : "Active city"}</span
      >
      <span
        class="topbar-city-name"
        data-testid="topbar-city-name"
        title={cityName}>{cityName}</span
      >
    </div>
    <span
      class="chip topbar-save-status"
      data-testid="topbar-save-status"
      data-busy={busy}
      data-state={status.state}
      role={status.state === "failed" ? "alert" : null}
      >{#if status.state === "saved"}<svg
          class="topbar-save-check"
          viewBox="0 0 12 12"
          width="12"
          height="12"
          aria-hidden="true"
          focusable="false"
          ><path
            d="M2.4 6.3 5 8.9 9.6 3.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          /></svg
        >{/if}{status.label}{#if status.canRetry}<span
          class="topbar-save-sep"
          aria-hidden="true">&#32;·&#32;</span
        ><button type="button" disabled={busy} onclick={onRetrySave}
          >Retry</button
        >{/if}</span
    >
  </div>

  <div
    class="card topbar-cluster topbar-cluster--clock"
    data-testid="topbar-clock"
  >
    <button
      type="button"
      class="btn ctrl-pause"
      data-action="pause"
      aria-label={paused ? "Resume" : "Pause"}
      title={paused ? "Resume (Space / P)" : "Pause (Space / P)"}
      aria-keyshortcuts="Space P"
      data-paused={paused}
      onclick={onTogglePause}
    >
      <!-- Inline vector geometry, not a font glyph (U+23F8/U+25B6 render
           as empty rectangles on platforms lacking the symbols font) and
           not CSS background/clip-path paint (both are blanked under
           forced colors). currentColor resolves to a forced system
           foreground, so the shape always contrasts the button fill. -->
      <svg
        class="ctrl-pause-icon"
        viewBox="0 0 14 16"
        width="14"
        height="16"
        aria-hidden="true"
        focusable="false"
      >
        {#if paused}
          <polygon points="0,0 14,8 0,16" />
        {:else}
          <rect width="5" height="16" />
          <rect x="9" width="5" height="16" />
        {/if}
      </svg>
    </button>

    <div class="readout readout--clock">
      <span class="readout-label">Time</span>
      <span class="readout-value">{shell.time}</span>
    </div>

    <div
      class={["segmented speed-group", { "speed-group--paused": paused }]}
      role="group"
      aria-label="Simulation speed"
    >
      {#each [1, 2, 4] as speedOption (speedOption)}
        <button
          type="button"
          data-speed={speedOption}
          aria-pressed={speed === speedOption}
          class={{ active: speed === speedOption }}
          onclick={() => onSetSpeed(speedOption as 1 | 2 | 4)}
        >
          {speedOption}x
        </button>
      {/each}
    </div>
  </div>

  <div class="topbar-cluster topbar-cluster--stats">
    <div
      class="card metrics-card"
      data-testid="topbar-metric-money"
      data-metric="money"
    >
      {#if shell.money.kind === "creative"}
        <!-- Creative: no currency, money label, or amounts in visible or
             accessible text — a sparkle icon and the free-building notice. -->
        <svg
          class="metrics-card__icon metrics-card__icon--creative"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z" />
        </svg>
        <div class="readout">
          <span class="readout-value">{shell.money.label}</span>
          <span class="readout-sub">{shell.money.hint}</span>
        </div>
      {:else}
        <svg
          class="metrics-card__icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d={iconPaths.money} />
        </svg>
        <div class="readout">
          <span class="readout-label">Money</span>
          <span class="readout-value" title={shell.money.balance}
            >{shell.money.balance}</span
          >
          <span
            class={[
              "readout-sub",
              {
                "is-negative": shell.money.netTone === "negative",
                "is-positive": shell.money.netTone === "positive",
              },
            ]}
            title={shell.money.netTitle}>{shell.money.netLabel}</span
          >
        </div>
      {/if}
    </div>

    <div
      class="card metrics-card"
      data-testid="topbar-metric-population"
      data-metric="population"
    >
      <svg
        class="metrics-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={iconPaths.population} />
      </svg>
      <div class="readout">
        <span class="readout-label">Population</span>
        <span class="readout-value" title={shell.population}
          >{shell.population}</span
        >
      </div>
    </div>

    <div
      class="card metrics-card"
      data-testid="topbar-metric-wait"
      data-metric="wait"
    >
      <svg
        class="metrics-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={iconPaths.wait} />
      </svg>
      <div class="readout">
        <span class="readout-label">Avg Wait</span>
        <span class="readout-value" title={shell.avgWait}>{shell.avgWait}</span>
      </div>
    </div>

    <button
      type="button"
      class="card metrics-card metrics-card--button"
      data-testid="topbar-metric-trips"
      data-metric="trips"
      aria-expanded={command.activeDestination === "data"}
      aria-controls="command-panel-data"
      aria-disabled={command.routeDraftActive ? "true" : undefined}
      aria-describedby={command.routeDraftActive
        ? "route-draft-shelf-gate"
        : undefined}
      bind:this={tripsButton}
      onclick={openData}
    >
      <svg
        class="metrics-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={iconPaths.trips} />
      </svg>
      <span class="readout">
        <span class="readout-label">Trips</span>
        <span
          class={["readout-value", { "is-warning": shell.unservedWarning }]}
          title={`${shell.unserved} unserved`}>{shell.unserved} unserved</span
        >
        <span
          class={["readout-sub", { "is-warning": shell.lateWarning }]}
          title={`${shell.late} late`}>{shell.late} late</span
        >
        <span class="sr-only"
          >{command.activeDestination === "data"
            ? "Data panel open"
            : "Open Data"}</span
        >
      </span>
    </button>
  </div>
</section>
