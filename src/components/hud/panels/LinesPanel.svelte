<script lang="ts">
  import { tick } from "svelte";
  import type {
    BuildingType,
    ServicePattern,
    Tool,
  } from "../../../domain/types";
  import type { RouteDraft, RouteEditorView } from "../../../runtime/types";
  import type { ShellRouteListState } from "../../../runtime/types";
  import { fleetNoun, formatClockDuration } from "../../../format";
  import {
    nextHeadwaySeconds,
    previousHeadwaySeconds,
  } from "../../../ui/serviceHeadway";
  import { ROUTE_COLOR_PALETTE } from "../../../ui/routePalette";
  import InlineNameEditor from "../../city/InlineNameEditor.svelte";
  import ShortfallCard from "../ShortfallCard.svelte";
  import RouteEditor from "./RouteEditor.svelte";

  type RouteTool = Extract<Tool, "busRoute" | "metroLine">;

  interface Props {
    activeTool: Tool;
    selectedBuilding: BuildingType | null;
    routeDraft: RouteEditorView | null;
    routes: ShellRouteListState;
    busy: boolean;
    onSetTool: (tool: RouteTool) => void;
    onSelectWaypoint: (
      index: number | null,
      interaction: RouteDraft["interaction"],
    ) => void;
    onRemove: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onMove: (delta: -1 | 1) => void;
    onReverse: () => void;
    onPattern: (pattern: ServicePattern) => void;
    onRenameRoute: (routeId: string, name: string) => void;
    onRecolorRoute: (routeId: string, color: string) => void;
    onToggleRouteActive: (routeId: string) => void;
    onDeleteRoute: (routeId: string) => void;
    onFocusRouteFailure: (routeId: string, legIndex: number) => void;
    onEditRoute: (routeId: string) => void;
    onSelectRoute: (routeId: string | null) => void;
    onFocusWaitLocation: (routeId: string, nodeId: string) => void;
    onSetServiceTargetHeadway: (
      routeId: string,
      targetHeadwaySeconds: number,
    ) => void;
    onDeployInitialFleet: (routeId: string) => void;
    onAddServiceVehicle: (routeId: string) => Promise<void>;
    onRetireServiceVehicle: (routeId: string) => Promise<void>;
    pendingServiceActions: Record<string, boolean>;
  }

  let {
    activeTool,
    selectedBuilding,
    routeDraft,
    routes,
    busy,
    onSetTool,
    onSelectWaypoint,
    onRemove,
    onUndo,
    onRedo,
    onMove,
    onReverse,
    onPattern,
    onRenameRoute,
    onRecolorRoute,
    onToggleRouteActive,
    onDeleteRoute,
    onFocusRouteFailure,
    onEditRoute,
    onSelectRoute,
    onFocusWaitLocation,
    onSetServiceTargetHeadway,
    onDeployInitialFleet,
    onAddServiceVehicle,
    onRetireServiceVehicle,
    pendingServiceActions,
  }: Props = $props();

  let pendingDeleteId = $state<string | null>(null);
  // Which card's color palette is disclosed, if any. Closed by default —
  // the recolor toggle is the only always-visible palette affordance.
  let recolorOpenId = $state<string | null>(null);
  let listRegion: HTMLElement | null = $state(null);
  let previousDraftActive = $state<boolean | null>(null);
  let previousSelectedRouteId: string | null = null;

  function handleDeleteClick(routeId: string): void {
    if (busy) return;
    if (pendingDeleteId === routeId) {
      pendingDeleteId = null;
      onDeleteRoute(routeId);
    } else {
      pendingDeleteId = routeId;
    }
  }

  // jsdom/fireEvent can dispatch clicks at disabled buttons, so every card
  // mutation re-enforces the working-save busy gate here (the runtime
  // rejects gameplay intents while busy), plus its own authorization rule.
  function stepTarget(routeId: string, direction: -1 | 1): void {
    if (busy) return;
    const route = routes.find((candidate) => candidate.id === routeId);
    if (route === undefined) return;
    if (pendingServiceActions[routeId] === true) return;
    const next =
      direction === 1
        ? nextHeadwaySeconds(route.service.targetHeadwaySeconds)
        : previousHeadwaySeconds(route.service.targetHeadwaySeconds);
    if (next === null) return;
    onSetServiceTargetHeadway(routeId, next);
  }

  function statusLabel(
    primary: "running" | "paused" | "broken" | "noFleet",
  ): string {
    return primary === "noFleet"
      ? "No fleet"
      : primary[0].toUpperCase() + primary.slice(1);
  }

  function patternLabel(pattern: ServicePattern): string {
    return pattern === "shuttle" ? "Shuttle" : "Loop";
  }

  function stopNoun(mode: "bus" | "metro"): string {
    return mode === "metro" ? "stations" : "stops";
  }

  // jsdom/fireEvent can dispatch clicks at disabled buttons, so the Rust
  // authorization gates are enforced here as well as in the runtime latch.
  function addVehicle(route: ShellRouteListState[number]): void {
    if (busy) return;
    if (route.service.nextVehicleCost === null) return;
    if (pendingServiceActions[route.id] === true) return;
    void onAddServiceVehicle(route.id);
  }

  function retireVehicle(route: ShellRouteListState[number]): void {
    if (busy) return;
    if (!route.service.canRetireVehicle) return;
    if (pendingServiceActions[route.id] === true) return;
    void onRetireServiceVehicle(route.id);
  }

  // jsdom/fireEvent can dispatch clicks at disabled buttons, so the deploy
  // authorization gates (working-save busy, Rust quote availability and the
  // Standard budget shortfall) are enforced here as well as on the button.
  function deployFleet(route: ShellRouteListState[number]): void {
    if (busy) return;
    if (route.service.estimatedDeploymentCost === null) return;
    if (route.service.shortfall !== null) return;
    if (pendingServiceActions[route.id] === true) return;
    onDeployInitialFleet(route.id);
  }

  function toggleActive(route: ShellRouteListState[number]): void {
    if (busy) return;
    onToggleRouteActive(route.id);
  }

  function createLine(tool: RouteTool): void {
    if (busy) return;
    onSetTool(tool);
  }

  function editRoute(routeId: string): void {
    if (busy) return;
    pendingDeleteId = null;
    onEditRoute(routeId);
  }

  // The Deploy button's always-rendered description: the visible text must
  // be truthful in every state, because aria-describedby reads this
  // paragraph (a hover-only title is not an accessible description). A
  // budget shortfall moves the description onto the shared card's body
  // instead, so this note only covers the remaining states.
  function deployNote(route: ShellRouteListState[number]): string {
    if (route.service.estimatedDeploymentCost === null) {
      return "No estimate yet. Set a target interval.";
    }
    if (busy) return "Another city action is already in progress.";
    if (pendingServiceActions[route.id] === true) return "Working…";
    return "Ready to deploy.";
  }

  function recolorRoute(routeId: string, color: string): void {
    if (busy) return;
    recolorOpenId = null;
    onRecolorRoute(routeId, color);
  }

  // The interval presentation follows the card's primary status: a running
  // line shows its Rust-projected nominal interval (em dash if unavailable);
  // paused, no-fleet and broken cards never imply live departures. The
  // planning target stays in its own row; no ~target estimate is invented.
  function intervalLabel(route: ShellRouteListState[number]): string {
    switch (route.status.primary) {
      case "running":
        return formatClockDuration(route.service.nominalHeadwaySeconds);
      case "paused":
        return "Paused";
      case "noFleet":
        return "No service yet";
      case "broken":
        return "—";
    }
  }

  $effect(() => {
    const draftActive = routeDraft !== null;
    if (previousDraftActive === true && !draftActive) {
      void tick().then(() => listRegion?.focus({ preventScroll: true }));
    }
    previousDraftActive = draftActive;
  });

  // Scroll the selected service card into view once per selection change. The
  // list is rebuilt on every tick, so compare the selected ID instead of
  // scrolling on each snapshot. A selection made while the editor replaces the
  // list has no card yet, so leave it pending until the card returns — and
  // clear the tracking then too, so the card scrolls back if the panel
  // scroller clamped while the shorter editor stood in for the list.
  $effect(() => {
    const selectedId = routes.find((route) => route.selected)?.id ?? null;
    if (selectedId === null || routeDraft !== null) {
      previousSelectedRouteId = null;
      return;
    }
    if (selectedId === previousSelectedRouteId) return;
    // Reading listRegion before deciding keeps this effect dependent on the
    // list mounting, so a pending selection scrolls when the cards return.
    const card =
      listRegion?.querySelector<HTMLElement>(
        `[data-route-id="${selectedId}"]`,
      ) ?? null;
    if (card === null) return;
    previousSelectedRouteId = selectedId;
    card.scrollIntoView({ block: "nearest" });
  });
</script>

<div class="hud-panel" data-testid="panel-lines">
  {#if routeDraft !== null}
    <section class="panel-section lines-section">
      <RouteEditor
        editor={routeDraft}
        color={routeDraft.color}
        {onSelectWaypoint}
        {onRemove}
        {onUndo}
        {onRedo}
        {onMove}
        {onReverse}
        {onPattern}
      />
    </section>
  {:else}
    <section class="panel-section lines-section">
      <div class="lines-create" aria-label="Line creation">
        <button
          type="button"
          aria-label="New bus line"
          data-tool="busRoute"
          aria-pressed={selectedBuilding === null && activeTool === "busRoute"}
          class:active={selectedBuilding === null && activeTool === "busRoute"}
          disabled={busy}
          onclick={() => createLine("busRoute")}
        >
          <span class="lines-create-plus" aria-hidden="true">+</span>New bus
          line
        </button>
        <button
          type="button"
          aria-label="New metro line"
          data-tool="metroLine"
          aria-pressed={selectedBuilding === null && activeTool === "metroLine"}
          class:active={selectedBuilding === null && activeTool === "metroLine"}
          disabled={busy}
          onclick={() => createLine("metroLine")}
        >
          <span class="lines-create-plus" aria-hidden="true">+</span>New metro
          line
        </button>
      </div>

      <section
        bind:this={listRegion}
        class="lines-list-region"
        data-testid="lines-list"
        aria-label="Lines list"
        tabindex="-1"
      >
        {#if routes.length === 0}
          <div class="lines-empty" data-testid="lines-empty">
            <svg
              class="lines-empty-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M5 5h4v4H5zM15 15h4v4h-4zM9 7h4a4 4 0 0 1 4 4v4" />
            </svg>
            <p class="lines-empty-title">No lines yet</p>
            <p class="lines-empty-hint">
              Place two bus stops on a road, then start a bus line and click
              them in order.
            </p>
          </div>
        {:else}
          <p class="lines-count" data-testid="lines-count">
            {routes.length}
            {routes.length === 1 ? "line" : "lines"}
          </p>
          <ul class="route-list">
            {#each routes as route (route.id)}
              <li
                class="route-item"
                class:route-item--inactive={route.status.primary === "paused"}
                class:route-item--selected={route.selected}
                data-route-id={route.id}
                data-testid={`route-item-${route.id}`}
                style:--route-color={route.color}
              >
                <div class="route-item-head">
                  <div
                    class="route-name-chip"
                    class:route-name-chip--selected={route.selected}
                  >
                    {#if route.mode === "bus"}
                      <svg
                        class="route-mode-icon"
                        viewBox="0 0 12 12"
                        aria-hidden="true"
                      >
                        <path
                          d="M2.5 2.5h7A1 1 0 0 1 10.5 3.5v4a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM3 10.2h1.4M7.6 10.2H9M3.6 5h4.8"
                        />
                      </svg>
                    {:else}
                      <svg
                        class="route-mode-icon"
                        viewBox="0 0 12 12"
                        aria-hidden="true"
                      >
                        <path
                          d="M4 2.5h4A1.5 1.5 0 0 1 9.5 4v4.5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V4A1.5 1.5 0 0 1 4 2.5zM4 10.2h.01M7.99 10.2H8M4.2 5.6h3.6"
                        />
                      </svg>
                    {/if}
                    <InlineNameEditor
                      value={route.name}
                      label={`Rename ${route.name}`}
                      disabled={busy}
                      testId={`route-name-${route.id}`}
                      entityId={route.id}
                      onSelect={() => {
                        pendingDeleteId = null;
                        onSelectRoute(route.id);
                      }}
                      selected={route.selected}
                      selectLabel={`Select ${route.name}`}
                      title={route.name}
                      onCommit={(name) => onRenameRoute(route.id, name)}
                    />
                  </div>
                  <span
                    class="route-status route-status--pill route-status--{route
                      .status.primary}"
                    data-testid={`route-status-${route.id}`}
                  >
                    {statusLabel(route.status.primary)}
                  </span>
                  <button
                    type="button"
                    class="route-recolor"
                    data-testid={`route-recolor-${route.id}`}
                    aria-label={`Recolor ${route.name}`}
                    title={`Recolor ${route.name}`}
                    aria-expanded={recolorOpenId === route.id}
                    aria-controls={`route-palette-${route.id}`}
                    onclick={() => {
                      recolorOpenId =
                        recolorOpenId === route.id ? null : route.id;
                    }}
                  >
                    <span
                      class="route-recolor-dot"
                      style:background={route.color}
                      aria-hidden="true"
                    ></span>
                  </button>
                </div>
                <span class="route-meta" data-testid={`route-meta-${route.id}`}>
                  {patternLabel(route.pattern)} · {route.stopCount}
                  {stopNoun(route.mode)}
                  {#if route.service.roundTripSeconds !== null}
                    · {formatClockDuration(route.service.roundTripSeconds)} round
                    trip
                  {/if}
                </span>
                {#if route.status.pausedAfterRepair}
                  <p class="route-status-note">Paused after repair</p>
                {/if}
                {#if route.failures.length > 0}
                  <ul class="route-failures">
                    {#each route.failures as failure (failure.legIndex)}
                      <li class="route-failure">
                        <span class="route-failure-detail">
                          {failure.fromLabel} → {failure.toLabel}
                        </span>
                        <button
                          type="button"
                          class="route-failure-focus"
                          aria-label={`Focus ${failure.fromLabel} to ${failure.toLabel}`}
                          aria-describedby={`route-repair-${route.id}-${failure.legIndex}`}
                          onclick={() =>
                            onFocusRouteFailure(route.id, failure.legIndex)}
                        >
                          Focus
                        </button>
                        <span
                          class="route-repair-guidance"
                          id={`route-repair-${route.id}-${failure.legIndex}`}
                        >
                          {failure.guidance}
                        </span>
                      </li>
                    {/each}
                  </ul>
                {/if}
                <div
                  class="route-service"
                  data-testid={`route-service-${route.id}`}
                >
                  <div class="route-service-row route-service-row--split">
                    <span class="route-service-label">Every</span>
                    <span class="route-service-value route-every-value"
                      >{intervalLabel(route)}</span
                    >
                    <span class="route-service-target">
                      <span class="route-service-label">Target</span>
                      <button
                        type="button"
                        class="route-step-btn"
                        data-testid={`route-headway-decrease-${route.id}`}
                        disabled={busy ||
                          previousHeadwaySeconds(
                            route.service.targetHeadwaySeconds,
                          ) === null ||
                          pendingServiceActions[route.id] === true}
                        aria-label={`Step target interval down for ${route.name}`}
                        onclick={() => stepTarget(route.id, -1)}
                      >
                        −
                      </button>
                      <span
                        class="route-service-value"
                        data-testid={`route-headway-${route.id}`}
                      >
                        {formatClockDuration(
                          route.service.targetHeadwaySeconds,
                        )}
                      </span>
                      <button
                        type="button"
                        class="route-step-btn"
                        data-testid={`route-headway-increase-${route.id}`}
                        disabled={busy ||
                          nextHeadwaySeconds(
                            route.service.targetHeadwaySeconds,
                          ) === null ||
                          pendingServiceActions[route.id] === true}
                        aria-label={`Step target interval up for ${route.name}`}
                        onclick={() => stepTarget(route.id, 1)}
                      >
                        +
                      </button>
                    </span>
                  </div>
                  {#if route.status.primary === "running" && route.service.riderWaitSeconds !== null}
                    <p
                      class="route-rider-wait"
                      data-testid={`route-rider-wait-${route.id}`}
                    >
                      Riders wait about
                      {formatClockDuration(route.service.riderWaitSeconds)}
                    </p>
                  {/if}
                  <div class="route-service-row route-service-row--fleet">
                    <span class="route-service-label">Fleet</span>
                    <span class="route-fleet-stepper">
                      <button
                        type="button"
                        class="route-step-btn"
                        data-testid={`route-retire-vehicle-${route.id}`}
                        disabled={busy ||
                          !route.service.canRetireVehicle ||
                          pendingServiceActions[route.id] === true}
                        aria-label={`Retire ${fleetNoun(route.mode, 1)} on ${route.name}${route.service.retireRefundLabel === null ? "" : ` · ${route.service.retireRefundLabel}`}`}
                        title={`Retire ${fleetNoun(route.mode, 1)}${route.service.retireRefundLabel === null ? "" : ` · ${route.service.retireRefundLabel}`}`}
                        onclick={() => retireVehicle(route)}
                      >
                        −
                      </button>
                      <span class="route-service-value route-fleet-count"
                        >{`${route.service.assignedFleet} ${fleetNoun(route.mode, route.service.assignedFleet)}`}</span
                      >
                      <button
                        type="button"
                        class="route-step-btn"
                        data-testid={`route-add-vehicle-${route.id}`}
                        disabled={busy ||
                          route.service.nextVehicleCost === null ||
                          pendingServiceActions[route.id] === true}
                        aria-label={`Add ${fleetNoun(route.mode, 1)} on ${route.name}${route.service.nextVehicleCostLabel === null ? "" : ` · ${route.service.nextVehicleCostLabel}`}`}
                        title={route.service.nextVehicleCostLabel === null
                          ? `Add ${fleetNoun(route.mode, 1)}`
                          : `Add ${fleetNoun(route.mode, 1)} · ${route.service.nextVehicleCostLabel}`}
                        onclick={() => addVehicle(route)}
                      >
                        +
                      </button>
                    </span>
                    {#if route.service.dailyOperatingCostLabel !== null}
                      <span class="route-fleet-cost"
                        >{route.service.dailyOperatingCostLabel}</span
                      >
                    {/if}
                    <span class="route-item-actions">
                      <button
                        type="button"
                        class="route-toggle route-icon"
                        data-testid={`route-edit-${route.id}`}
                        aria-label={`Edit route ${route.name}`}
                        disabled={busy}
                        onclick={() => editRoute(route.id)}
                      >
                        <svg viewBox="0 0 16 16" aria-hidden="true">
                          <path
                            d="M11.3 1.6a1.3 1.3 0 0 1 1.85 0l1.25 1.25a1.3 1.3 0 0 1 0 1.85l-8.4 8.4-3.9 1.05 1.05-3.9z"
                          />
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="route-toggle route-icon"
                        data-testid={`route-toggle-${route.id}`}
                        aria-label={`${route.active ? "Pause" : "Resume"} ${route.name}`}
                        disabled={busy}
                        onclick={() => toggleActive(route)}
                      >
                        <svg viewBox="0 0 16 16" aria-hidden="true">
                          {#if route.active}
                            <path d="M4.5 3h2.4v10H4.5zM9.1 3h2.4v10H9.1z" />
                          {:else}
                            <path d="M4.8 3l8.4 5-8.4 5z" />
                          {/if}
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="route-delete route-icon"
                        class:route-delete--armed={pendingDeleteId === route.id}
                        data-testid={`route-delete-${route.id}`}
                        aria-label={pendingDeleteId === route.id
                          ? `Confirm delete ${route.name}`
                          : `Delete route ${route.name}`}
                        disabled={busy}
                        onclick={() => handleDeleteClick(route.id)}
                      >
                        <svg
                          viewBox="0 0 16 16"
                          aria-hidden="true"
                          class="route-delete-icon"
                        >
                          <path
                            d="M3 4.5h10M6.4 4.5v-2h3.2v2M4.6 4.5l.8 9.2h5.2l.8-9.2M6.8 7v4M9.2 7v4"
                          />
                        </svg>
                      </button>
                    </span>
                  </div>
                  {#snippet deployFleetAction()}
                    <button
                      type="button"
                      class="route-toggle route-deploy"
                      data-testid={`route-deploy-${route.id}`}
                      aria-describedby={`route-deploy-shortfall-${route.id}`}
                      disabled={busy ||
                        pendingServiceActions[route.id] === true ||
                        route.service.estimatedDeploymentCost === null ||
                        route.service.shortfall !== null}
                      onclick={() => deployFleet(route)}
                    >
                      Deploy fleet
                    </button>
                  {/snippet}
                  {#if route.service.assignedFleet === 0}
                    {#if route.service.requiredFleet !== null}
                      <div class="route-service-row">
                        <span class="route-service-label">Recommended</span>
                        <span class="route-service-value"
                          >{`${route.service.requiredFleet} ${fleetNoun(
                            route.mode,
                            route.service.requiredFleet,
                          )}`}</span
                        >
                      </div>
                    {/if}
                    {#if route.status.primary === "noFleet" && route.service.shortfall !== null}
                      {@const shortfall = route.service.shortfall}
                      <ShortfallCard
                        title={shortfall.vehicleCount === 1
                          ? `Not enough money for a ${shortfall.vehicleNoun}`
                          : `Not enough money for ${shortfall.vehicleCount} ${shortfall.vehicleNoun}`}
                        body={shortfall.vehicleCount === 1
                          ? `First ${shortfall.vehicleNoun} ${shortfall.totalLabel} · you have ${shortfall.balanceLabel}`
                          : `${shortfall.vehicleCount} ${shortfall.vehicleNoun} ${shortfall.totalLabel} · you have ${shortfall.balanceLabel}`}
                        descriptionId={`route-deploy-shortfall-${route.id}`}
                        action={deployFleetAction}
                      />
                    {:else}
                      {#if route.service.estimatedDeploymentCostLabel !== null || route.status.primary === "noFleet"}
                        <div class="route-service-row">
                          {#if route.service.estimatedDeploymentCostLabel !== null}
                            <span class="route-service-label"
                              >Est. deploy cost</span
                            >
                            <span class="route-service-value"
                              >{route.service
                                .estimatedDeploymentCostLabel}</span
                            >
                          {/if}
                          {#if route.status.primary === "noFleet"}
                            {@render deployFleetAction()}
                          {/if}
                        </div>
                      {/if}
                    {/if}
                    {#if route.service.estimatedDailyOperatingCostLabel !== null}
                      <div class="route-service-row">
                        <span class="route-service-label">Est. daily cost</span>
                        <span class="route-service-value">
                          {route.service.estimatedDailyOperatingCostLabel}
                        </span>
                      </div>
                    {/if}
                    {#if route.status.primary === "noFleet" && route.service.shortfall === null}
                      <!-- Always rendered so the Deploy button's
                           aria-describedby target exists in every state. -->
                      <p
                        class="route-deploy-shortfall"
                        class:route-deploy-shortfall--warning={route.service
                          .estimatedDeploymentCost === null}
                        id={`route-deploy-shortfall-${route.id}`}
                        data-testid={`route-deploy-shortfall-${route.id}`}
                      >
                        {deployNote(route)}
                      </p>
                    {/if}
                  {:else}
                    <div class="route-service-row">
                      <span class="route-service-label">Recommended</span>
                      <span class="route-service-value"
                        >{route.service.requiredFleet === null
                          ? "—"
                          : `${route.service.requiredFleet} ${fleetNoun(
                              route.mode,
                              route.service.requiredFleet,
                            )}`}</span
                      >
                    </div>
                    {#if route.service.longestWaitSeconds !== null}
                      <div class="route-service-row">
                        <span class="route-service-label">Longest wait</span>
                        <span class="route-service-value"
                          >{formatClockDuration(
                            route.service.longestWaitSeconds,
                          )}</span
                        >
                      </div>
                    {/if}
                  {/if}
                </div>
                {#if route.status.primary === "running" && route.service.waitingAtRiskCount > 0}
                  <p
                    class="route-status-note"
                    data-testid={`route-health-${route.id}`}
                  >
                    {route.service.waitingAtRiskCount}
                    {route.service.waitingAtRiskCount === 1
                      ? "rider"
                      : "riders"}
                    at risk
                  </p>
                  {#if route.waitLocations.length > 0}
                    <ul
                      class="route-wait-locations"
                      data-testid={`route-wait-locations-${route.id}`}
                    >
                      {#each route.waitLocations as location (location.nodeId)}
                        <li>
                          <button
                            type="button"
                            class="route-wait-location"
                            data-testid={`route-wait-location-${route.id}-${location.nodeId}`}
                            aria-label={`Inspect ${location.nodeLabel}`}
                            onclick={() =>
                              onFocusWaitLocation(route.id, location.nodeId)}
                          >
                            {location.nodeLabel} · {location.atRiskCount}
                            {location.atRiskCount === 1 ? "rider" : "riders"}
                            at risk · {formatClockDuration(
                              location.longestWaitSeconds,
                            )}
                          </button>
                        </li>
                      {/each}
                    </ul>
                  {/if}
                {/if}
                {#if recolorOpenId === route.id}
                  <div
                    class="route-colors"
                    role="group"
                    aria-label="Route color"
                    id={`route-palette-${route.id}`}
                  >
                    {#each ROUTE_COLOR_PALETTE as color (color)}
                      <button
                        type="button"
                        class="route-color"
                        class:active={route.color === color}
                        data-testid={`route-color-${route.id}-${color}`}
                        style={`--route-color: ${color}`}
                        aria-label={`Set color ${color}`}
                        disabled={busy}
                        onclick={() => recolorRoute(route.id, color)}
                      ></button>
                    {/each}
                  </div>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    </section>
  {/if}
</div>
