import type {
  ClosedDayEconomy,
  EconomyPreset,
  GameMap,
  GameState,
  GameplayRejection,
  MetroLine,
  Route,
  RouteLegPath,
  Stop,
  Tile,
  Point,
  TransitMode,
  WaitingLocationView,
} from "../domain/types";
import { AREA_LABELS, GROWTH_AREA_KINDS } from "../domain/catalog/areas";
import { SANDBOX_TEMPLATE_LABELS } from "../domain/catalog/sandboxTemplates";
import { BUILDING_CATALOG } from "../domain/catalog/buildings";
import {
  METRO_STATION_COVERAGE_RADIUS,
  stopCoverageRadius,
} from "../domain/catalog/transit";
import { OVERLAY_CATALOG } from "../ui/overlayCatalog";
import { activeBuildItem } from "../ui/activeBuildItem";
import { resolveNodeAtTile } from "../ui/actions";
import { isPresentTransitNode } from "./presentationView";
import { canSaveRouteDraft } from "../ui/routeDraft";
import { fleetNoun, formatClockDuration, pad2 } from "../format";
import {
  rejectionMessage,
  routeFailureGuidance,
  warningMessage,
} from "./rejectionMessages";
import { isSelectMode, type UiState } from "../ui/uiState";
import type { RouteDraft } from "../ui/routeDraft";
import { roadMutationForUi, roadMutationIsPrefix } from "./roadMutations";
import type {
  ShellCommandState,
  ShellInspectorState,
  ShellMoneyCardView,
  ShellPlatform,
  RouteFailureRow,
  RouteEditorInitialFleetView,
  RouteEditorView,
  RouteServiceStatus,
  RoadMutationPreviewView,
  ShellActionFeedback,
  ShellServiceState,
  ShellRouteListItem,
  ShellRouteListState,
  ShellRouteWaitLocation,
  ShellShortfallView,
  ShellState,
  ShellNearbyNodeKind,
  ShellZoneInspectorState,
  ShellZoneRunningHint,
} from "./types";

const budgetFormat = new Intl.NumberFormat("en-US");

export function formatBudget(budget: number): string {
  return `$${budgetFormat.format(budget)}`;
}

/**
 * Price text for active gameplay: `null` in Creative, where no price, daily
 * cost or budget figure may render (the numeric quote stays available for
 * actions and gates); otherwise the shared {@link formatBudget} text. Null
 * labels never authorize anything — Rust gates stay numeric.
 */
export function formatQuote(
  economyPreset: EconomyPreset,
  amount: number,
): string | null {
  return economyPreset === "creative" ? null : formatBudget(amount);
}

/** {@link formatQuote} with a unit suffix (`/day`); `null` in Creative. */
function quoteLabel(
  economyPreset: EconomyPreset,
  amount: number,
  suffix: string,
): string | null {
  const quote = formatQuote(economyPreset, amount);
  return quote === null ? null : `${quote}${suffix}`;
}

/**
 * Signed money for the money-card net line and the day-end notice amounts:
 * `+$4,600`, `−$3,300` (U+2212 minus), `−$0` for a negative-zero debit so
 * notice costs keep their sign; magnitude uses the same grouping digits as
 * {@link formatBudget}.
 */
export function formatSignedMoney(amount: number): string {
  const negative = amount < 0 || Object.is(amount, -0);
  return `${negative ? "−" : "+"}$${budgetFormat.format(Math.abs(amount))}`;
}

/**
 * Day-end notice line: the stored day is 0-based and the HUD adds 1 like
 * {@link formatSnapshotClock}; fares post signed `+$0` and running costs
 * signed `−$0` (via {@link formatSignedMoney}'s negative-zero handling) so
 * a quiet day still reads as a real money flow.
 */
export function formatDayEndNotice(closed: ClosedDayEconomy): string {
  return `Day ${closed.day + 1} closed. Fares ${formatSignedMoney(closed.fares)} · running costs ${formatSignedMoney(-closed.runningCosts)}`;
}

/**
 * Amount by which a quoted cost exceeds the current budget in Standard
 * mode; 0 when affordable (including exact equality) and always 0 in
 * Creative, where prices are informational. Pure; shared by the editor
 * view, the Lines deployment warning, the Save-click deployment
 * suppression, and the Build panel affordability marking.
 */
export function budgetShortfall(
  economyPreset: EconomyPreset,
  budget: number,
  quotedCost: number,
): number {
  return economyPreset === "standard" ? Math.max(0, quotedCost - budget) : 0;
}

/**
 * Structured Standard-only shortfall for the shared ShortfallCard: the
 * Rust-quoted whole-fleet vehicle count behind `quotedCost` (never a
 * per-vehicle inference), its count-aware noun, and the quoted total and
 * balance labels. `null` when the budget covers the quote and always in
 * Creative, where `budgetShortfall` is 0.
 */
function selectShortfallView(
  economyPreset: EconomyPreset,
  budget: number,
  quotedCost: number,
  vehicleCount: number,
  mode: TransitMode,
): ShellShortfallView | null {
  if (budgetShortfall(economyPreset, budget, quotedCost) <= 0) {
    return null;
  }
  return {
    vehicleCount,
    vehicleNoun: fleetNoun(mode, vehicleCount),
    totalLabel: formatBudget(quotedCost),
    // The live balance verbatim: Standard operating costs can leave the
    // city in debt, and "you have" must not claim $0 the topbar doesn't.
    balanceLabel: formatBudget(budget),
  };
}

function selectInitialFleetView(
  state: GameState,
  draft: RouteDraft,
): RouteEditorInitialFleetView | null {
  if (
    draft.source.kind !== "create" ||
    draft.preview === null ||
    draft.preview.generation !== draft.generation ||
    draft.preview.initialFleet === null
  ) {
    return null;
  }
  const { vehicles, targetHeadwaySeconds, cost, estimatedDailyOperatingCost } =
    draft.preview.initialFleet;
  const preset = state.rules.economyPreset;
  const shortfall = selectShortfallView(
    preset,
    state.budget,
    cost,
    vehicles,
    draft.mode,
  );
  const runningQuote = quoteLabel(preset, estimatedDailyOperatingCost, "/day");
  return {
    vehicles,
    targetHeadwaySeconds,
    cost,
    estimatedDailyOperatingCost,
    shortfall,
    costLabel: formatQuote(preset, cost),
    // Standard's shortfall keeps its $0/day placeholder; Creative shows no
    // running-cost figure at all.
    runningCostLabel:
      runningQuote === null
        ? null
        : shortfall !== null
          ? "$0/day"
          : runningQuote,
    qualifierLabel:
      preset === "creative"
        ? "Estimate from the current quote — the actual fleet is chosen when you save and shows on the line's card."
        : "Estimate from the current quote — actual fleet and cost depend on your budget when you save and show on the line's card.",
  };
}

function formatSnapshotClock(state: GameState): string {
  const hours = Math.floor(state.clockMinutes / 60) % 24;
  const minutes = state.clockMinutes % 60;
  return `Day ${state.day + 1} ${pad2(hours)}:${pad2(minutes)}`;
}

export interface ActiveModeView {
  /** Small caps line above the mode value ("Painting", "Placing", "Active mode"). */
  eyebrow: string;
  /** Player-facing mode name ("Residential zone", "Factory · 90°", "Select"). */
  label: string;
  /** True while a Build-menu tool is armed, so the Build destination can
   *  light up even though its panel is not the open destination. */
  buildToolActive: boolean;
}

/** The command shelf's Active mode readout, derived from the single armed
 *  Build item (or the non-build tool that owns the shell). */
export function selectActiveMode(ui: UiState): ActiveModeView {
  const item = activeBuildItem(ui);
  if (item !== null) {
    switch (item.action.kind) {
      case "area":
        return {
          eyebrow: "Painting",
          label: `${AREA_LABELS[item.action.area]} zone`,
          buildToolActive: true,
        };
      case "building":
        return {
          eyebrow: "Placing",
          label: `${BUILDING_CATALOG[item.action.building].label} · ${ui.buildingRotation}°`,
          buildToolActive: true,
        };
      case "tool":
        return {
          eyebrow: "Placing",
          label: BUILDING_CATALOG[item.action.tool].label,
          buildToolActive: true,
        };
      case "road":
        return { eyebrow: "Placing", label: "Road", buildToolActive: true };
      case "roundabout":
        return {
          eyebrow: "Placing",
          label: "Roundabout",
          buildToolActive: true,
        };
      case "track":
        return { eyebrow: "Placing", label: "Track", buildToolActive: true };
    }
  }
  if (ui.activeTool === "busRoute" || ui.activeTool === "metroLine") {
    return {
      eyebrow: "Active mode",
      label: ui.activeTool === "busRoute" ? "Bus line" : "Metro line",
      buildToolActive: false,
    };
  }
  if (ui.activeTool === "remove") {
    return {
      eyebrow: "Active mode",
      label: "Demolish",
      buildToolActive: false,
    };
  }
  return { eyebrow: "Active mode", label: "Select", buildToolActive: false };
}

export function parseSelectedPoint(selectedId: string | null): {
  x: number;
  y: number;
} | null {
  if (selectedId === null) {
    return null;
  }
  const match = /^(-?\d+),(-?\d+)$/.exec(selectedId);
  return match === null ? null : { x: Number(match[1]), y: Number(match[2]) };
}

function nodeKindLabel(state: GameState, nodeId: string): string {
  const stop = state.transit.stops.find((candidate) => candidate.id === nodeId);
  if (stop !== undefined) {
    return stop.kind === "busTerminal" ? "Bus terminal" : "Bus stop";
  }
  return "Metro station";
}

function routeNameAndColor(
  state: GameState,
  routeId: string,
): { name: string; color: string } {
  const route = state.transit.routes.find((r) => r.id === routeId);
  if (route !== undefined) {
    return { name: route.name, color: route.color };
  }
  const line = state.transit.metroLines.find((l) => l.id === routeId);
  return line !== undefined
    ? { name: line.name, color: line.color }
    : { name: routeId, color: "#888888" };
}

function includesPoint(points: Point[], target: Point): boolean {
  return points.some((point) => point.x === target.x && point.y === target.y);
}

function chebyshevWithin(a: Point, b: Point, radius: number): boolean {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= radius;
}

function runningRouteForNode(
  state: GameState,
  nodeKind: "stop" | "station",
  nodeId: string,
): ShellZoneRunningHint | null {
  const serving =
    nodeKind === "stop"
      ? state.transit.routes.filter((route) => route.stopIds.includes(nodeId))
      : state.transit.metroLines.filter((line) =>
          line.stationIds.includes(nodeId),
        );
  const running = serving.find(
    (route) => routeServiceStatus(route).primary === "running",
  );
  return running === undefined
    ? null
    : {
        nodeKind,
        nodeLabel: waypointLabel(state, nodeId),
        routeName: running.name,
        routeColor: running.color,
      };
}

function zoneNodeKind(stop: Stop): "busStop" | "busTerminal" {
  return stop.kind === "busTerminal" ? "busTerminal" : "busStop";
}

/** Serving node on a running line within the same Chebyshev coverage square
 *  the overlay draws, stops before stations. `nearbyNodeKind` names a node in
 *  reach even when no line is running, so uncovered guidance targets that
 *  node (and its actual bus stop/terminal kind) instead of telling the player
 *  to place a second one. A node covers the inspected tiles when ANY of them
 *  falls inside its coverage square, so multi-tile buildings qualify through
 *  a single covered footprint tile. */
function zoneTransitHint(
  state: GameState,
  points: readonly Point[],
): {
  running: ShellZoneRunningHint | null;
  nearbyNodeKind: ShellNearbyNodeKind | null;
} {
  const covers = (center: Point, radius: number): boolean =>
    points.some((point) => chebyshevWithin(center, point, radius));
  const nearbyStops = state.transit.stops.filter(
    (stop) =>
      isPresentTransitNode(stop) &&
      covers(stop.position, stopCoverageRadius(stop)),
  );
  for (const stop of nearbyStops) {
    const hint = runningRouteForNode(state, "stop", stop.id);
    if (hint !== null) {
      return { running: hint, nearbyNodeKind: zoneNodeKind(stop) };
    }
  }
  const nearbyStations = state.transit.stations.filter(
    (station) =>
      isPresentTransitNode(station) &&
      covers(station.position, METRO_STATION_COVERAGE_RADIUS),
  );
  for (const station of nearbyStations) {
    const hint = runningRouteForNode(state, "station", station.id);
    if (hint !== null) {
      return { running: hint, nearbyNodeKind: "metroStation" };
    }
  }
  const nearbyStop = nearbyStops.at(0);
  return {
    running: null,
    nearbyNodeKind:
      nearbyStop !== undefined
        ? zoneNodeKind(nearbyStop)
        : nearbyStations.length > 0
          ? "metroStation"
          : null,
  };
}

// The tiles array is shared unchanged across presentation publishes, so a
// coordinate index is built at most once per GameMap rather than scanning
// every tile on each inspector rebuild.
const tileIndexCache = new WeakMap<GameMap, Map<string, Tile>>();

function tileAt(map: GameMap, point: Point): Tile | undefined {
  let index = tileIndexCache.get(map);
  if (index === undefined) {
    index = new Map(map.tiles.map((tile) => [`${tile.x},${tile.y}`, tile]));
    tileIndexCache.set(map, index);
  }
  return index.get(`${point.x},${point.y}`);
}

/** Narrow variant for vacant zoned land: the zone plus a proximity hint, not
 *  a growth guarantee — Rust active-services and footprint checks govern.
 *  Restricted to tiles growth can actually develop, mirroring growth.rs:
 *  empty, un-tracked, un-structured land in a homes/workplaces zone. */
function buildZoneInspector(
  state: GameState,
  point: Point,
): ShellZoneInspectorState | null {
  const tile = tileAt(state.map, point);
  if (
    tile === undefined ||
    tile.kind !== "empty" ||
    tile.hasTrack === true ||
    tile.roadStructureId !== undefined ||
    tile.area === undefined ||
    !GROWTH_AREA_KINDS.has(tile.area)
  ) {
    return null;
  }
  const transit = zoneTransitHint(state, [point]);
  return {
    kind: "zone",
    zoneLabel: `${AREA_LABELS[tile.area]} Zone`,
    runningHint: transit.running,
    nearbyNodeKind: transit.nearbyNodeKind,
  };
}

function buildVehicleInspector(
  state: GameState,
  vehicleId: string,
): ShellInspectorState | null {
  const vehicle = state.transit.vehicles.find(
    (candidate) => candidate.id === vehicleId,
  );
  if (vehicle === undefined) {
    return null;
  }
  const line =
    state.transit.routes.find((route) => route.id === vehicle.lineId) ??
    state.transit.metroLines.find((line) => line.id === vehicle.lineId);
  const leg =
    line !== undefined && line.legs.length > 0
      ? line.legs[vehicle.itineraryIndex % line.legs.length]
      : undefined;
  let destinationLabel = "—";
  if (leg !== undefined && leg.status === "connected") {
    destinationLabel = waypointLabel(state, leg.toWaypointId);
  }
  return {
    kind: "vehicle",
    vehicleId: vehicle.id,
    vehicleLabel: vehicle.mode === "bus" ? "Bus" : "Metro",
    lineId: vehicle.lineId,
    lineName: line?.name ?? vehicle.lineId,
    lineColor: line?.color ?? "#888888",
    riders: vehicle.passengerCount,
    capacity: vehicle.capacity,
    destinationLabel,
  };
}

export function selectInspector(
  state: GameState,
  ui: UiState,
): ShellInspectorState | null {
  if (!isSelectMode(ui)) return null;
  const point = parseSelectedPoint(ui.selectedId);
  if (point === null) {
    return null;
  }
  if (ui.selectedVehicleId !== null) {
    return buildVehicleInspector(state, ui.selectedVehicleId);
  }

  const resolved = resolveNodeAtTile(
    state,
    point,
    ui.selectedNodeKind ?? undefined,
  );
  if (resolved !== null) {
    const node = resolved.node;

    const waitRows = new Map(
      state.waitingLocations.map((row) => [
        `${row.lineId}|${row.platformId}`,
        row,
      ]),
    );
    const platforms: ShellPlatform[] = node.platforms.map((platform) => ({
      id: platform.id,
      label: platform.label,
      occupancy:
        state.platformOccupancy.find((row) => row.platformId === platform.id)
          ?.count ?? 0,
      capacity: platform.capacity,
      routes: platform.routeIds.map((routeId) => {
        const { name, color } = routeNameAndColor(state, routeId);
        const wait = waitRows.get(`${routeId}|${platform.id}`);
        return {
          id: routeId,
          name,
          color,
          waitingCount: wait?.waitingCount ?? 0,
          longestWaitSeconds: wait?.longestWaitSeconds ?? null,
          moveTargets: node.platforms
            .filter((other) => other.id !== platform.id)
            .map((other) => ({ platformId: other.id, label: other.label })),
        };
      }),
    }));

    return {
      kind: "transit",
      nodeId: node.id,
      nodeLabel: waypointLabel(state, node.id),
      nodeKindLabel: nodeKindLabel(state, node.id),
      canReassign: node.platforms.length > 1,
      platforms,
    };
  }

  // Transit nodes are resolved first because a transit building can share its
  // selected tile with another building footprint. Only a building with a
  // non-zero catalog capacity has a useful inspector branch.
  const building = state.buildings.find((candidate) =>
    includesPoint(candidate.occupiedTiles, point),
  );
  if (building === undefined) {
    return buildZoneInspector(state, point);
  }

  const definition = BUILDING_CATALOG[building.type];
  const isHome = definition.residentCapacity > 0;
  if (!isHome && definition.jobCapacity <= 0) {
    return null;
  }

  const occupancy =
    state.buildingOccupancy.find((row) => row.buildingId === building.id)
      ?.occupancy ?? 0;

  const workPattern = definition.workPattern ?? null;
  const currentDestinationDemand =
    workPattern === null
      ? null
      : state.demandFlow
          .filter((row) => includesPoint(building.occupiedTiles, row.point))
          .reduce((sum, row) => sum + row.count, 0);

  const coverage = zoneTransitHint(state, building.occupiedTiles);

  return {
    kind: "building",
    buildingId: building.id,
    buildingLabel: definition.label,
    kindLabel: isHome ? "Home" : "Workplace",
    unitNoun: isHome ? "residents" : "jobs",
    occupancy,
    capacity: isHome ? definition.residentCapacity : definition.jobCapacity,
    runningHint: coverage.running,
    nearbyNodeKind: coverage.nearbyNodeKind,
    workPattern,
    currentDestinationDemand,
  };
}

function buildRouteList(state: GameState, ui: UiState): ShellRouteListState {
  const waitRowsByLine = new Map<string, WaitingLocationView[]>();
  for (const row of state.waitingLocations) {
    const rows = waitRowsByLine.get(row.lineId);
    if (rows === undefined) waitRowsByLine.set(row.lineId, [row]);
    else rows.push(row);
  }
  const nodeIdByPlatform = new Map<string, string>();
  for (const stop of state.transit.stops) {
    for (const platform of stop.platforms)
      nodeIdByPlatform.set(platform.id, stop.id);
  }
  for (const station of state.transit.stations) {
    for (const platform of station.platforms)
      nodeIdByPlatform.set(platform.id, station.id);
  }
  const buses: ShellRouteListItem[] = state.transit.routes.map((route) =>
    selectRouteRow(
      state,
      route,
      "bus",
      ui.selectedRouteId === route.id,
      waitRowsByLine,
      nodeIdByPlatform,
    ),
  );
  const metros: ShellRouteListItem[] = state.transit.metroLines.map((line) =>
    selectRouteRow(
      state,
      line,
      "metro",
      ui.selectedRouteId === line.id,
      waitRowsByLine,
      nodeIdByPlatform,
    ),
  );
  return [...buses, ...metros];
}

function routeServiceStatus(route: Route | MetroLine): RouteServiceStatus {
  if (route.pathBroken) {
    return { primary: "broken", pausedAfterRepair: !route.active };
  }
  if (!route.active) {
    return { primary: "paused", pausedAfterRepair: false };
  }
  if (route.vehicleIds.length === 0) {
    return { primary: "noFleet", pausedAfterRepair: false };
  }
  return { primary: "running", pausedAfterRepair: false };
}

function alphabeticOrdinal(value: number): string {
  let remainder = Math.max(1, value);
  let label = "";
  while (remainder > 0) {
    remainder -= 1;
    label = String.fromCharCode(65 + (remainder % 26)) + label;
    remainder = Math.floor(remainder / 26);
  }
  return label;
}

/** Neutral guidance for an expected incomplete draft (fewer than two
 *  waypoints). D1: a partial route is progress, not a failure — Rust's
 *  `tooFewRouteNodes` for such a draft maps to this copy instead of a
 *  rejection. */
function incompleteDraftGuidance(
  mode: RouteDraft["mode"],
  waypointCount: number,
): string {
  if (waypointCount === 0) return "Add at least two waypoints.";
  return mode === "metro"
    ? "1 of 2 stations. Add one more station and the route appears on the map."
    : "1 of 2 stops. Add one more stop and the route appears on the map.";
}

function waypointLabel(state: GameState, waypointId: string): string {
  const stop = state.transit.stops.find((node) => node.id === waypointId);
  const station = state.transit.stations.find((node) => node.id === waypointId);
  if (stop === undefined && station === undefined) {
    return waypointId;
  }
  const collection =
    stop === undefined ? state.transit.stations : state.transit.stops;
  const fallbackOrdinal =
    collection.findIndex((node) => node.id === waypointId) + 1;
  const numericSuffix = /-(\d+)$/.exec(waypointId)?.[1];
  const ordinal =
    numericSuffix === undefined ? fallbackOrdinal : Number(numericSuffix);
  if ((stop ?? station)?.status === "missing") {
    if (station !== undefined) return "Missing Metro Station";
    return stop?.kind === "busTerminal"
      ? "Missing Bus Terminal"
      : "Missing Bus Stop";
  }
  return `${stop === undefined ? "Station" : "Stop"} ${alphabeticOrdinal(ordinal)}`;
}

function routeDraftPreviewMessage(
  state: GameState,
  ui: UiState,
): { status: RouteEditorView["previewStatus"]; message: string | null } {
  const draft = ui.routeDraft;
  if (draft === null) return { status: "empty", message: null };
  const localError = ui.routePreviewError;
  // `invalidRouteDraftInteraction` is a transient UI hint (e.g. "select a
  // waypoint to remove"), not a preview rejection. Determine the real
  // preview status first, then override only the message so the status
  // never contradicts an enabled Save button.
  const interactionMessage =
    localError?.code === "invalidRouteDraftInteraction"
      ? localError.context.operation === "removeWaypoint"
        ? "Select a waypoint to remove."
        : localError.context.operation === "moveWaypoint"
          ? "That waypoint cannot move farther."
          : "That waypoint is no longer available."
      : null;

  // Transient click errors (incompatible/missing node) describe the most
  // recent click, not persistent preview state. Evaluate them before
  // `previewPending` so the user gets immediate feedback about an
  // incompatible click even while a prior preview request is still
  // pending — otherwise "Checking route…" would hide the click error and
  // the resolving preview would wipe it (see `requestRoutePreview`).
  if (
    localError !== null &&
    (localError.code === "incompatibleRouteNode" ||
      localError.code === "missingRouteNode")
  ) {
    const message =
      localError.code === "incompatibleRouteNode"
        ? "Choose a stop or station that matches this route."
        : "That route node is missing.";
    return { status: "rejected", message };
  }
  // D1: "Checking route…" is reserved for complete drafts. A pending
  // incomplete preview falls through to the stable guidance (and any
  // interaction hint) instead of flashing a transient checking state.
  if (draft.previewPending && draft.waypointIds.length >= 2) {
    return { status: "empty", message: "Checking route…" };
  }
  if (ui.routePreviewHostError !== null) {
    return { status: "rejected", message: ui.routePreviewHostError };
  }
  const preview = draft.preview;
  if (preview === null || preview.legs.length === 0) {
    // An expected incomplete draft (fewer than two waypoints) is progress,
    // not a failure: the known `tooFewRouteNodes` rejection — in
    // `draft.preview.rejection` or its mirrored local error — classifies as
    // neutral guidance below. Any other preview-level rejection (e.g.
    // `missingRouteNode` from validate_waypoints, or
    // `routeChangedWhileEditing`) is persistent and authoritative — it lives
    // in `draft.preview.rejection` and survives a generation-stable
    // selection that clears the transient click error in
    // `routePreviewError`. Derive the persistent failure directly from
    // `preview.rejection` so Save stays disabled with a real reason rather
    // than degrading to "Add at least two waypoints." once the click error
    // is cleared.
    if (preview !== null && preview.rejection !== null) {
      if (
        preview.rejection.code === "tooFewRouteNodes" &&
        draft.waypointIds.length < 2
      ) {
        // Expected incomplete draft — fall through to neutral guidance.
      } else {
        const message =
          preview.rejection.code === "routeChangedWhileEditing"
            ? "Saved route changed. Reload the latest revision."
            : "Route preview was rejected.";
        return { status: "rejected", message };
      }
    }
    if (
      localError !== null &&
      localError.code !== "invalidRouteDraftInteraction" &&
      !(localError.code === "tooFewRouteNodes" && draft.waypointIds.length < 2)
    ) {
      const message =
        localError.code === "routeChangedWhileEditing"
          ? "Saved route changed. Reload the latest revision."
          : "Route preview was rejected.";
      return { status: "rejected", message };
    }
    return {
      status: "empty",
      message:
        interactionMessage ??
        incompleteDraftGuidance(draft.mode, draft.waypointIds.length),
    };
  }
  const rejectedLeg = preview.legs.find((leg) => leg.status !== "connected");
  if (rejectedLeg !== undefined) {
    const from = waypointLabel(state, rejectedLeg.fromWaypointId);
    const to = waypointLabel(state, rejectedLeg.toWaypointId);
    return {
      status: "broken",
      message:
        rejectedLeg.status === "missingNode"
          ? `${from} → ${to} includes a missing waypoint.`
          : `${from} → ${to} cannot connect.`,
    };
  }
  if (
    preview.rejection !== null ||
    (localError !== null && localError.code !== "invalidRouteDraftInteraction")
  ) {
    return { status: "rejected", message: "Route preview was rejected." };
  }
  return { status: "connected", message: interactionMessage ?? "Connected" };
}

export function selectRouteEditorView(
  state: GameState,
  ui: UiState,
  rejection: GameplayRejection | null,
): RouteEditorView | null {
  const draft = ui.routeDraft;
  if (draft === null) return null;
  const routeId = draft.source.kind === "edit" ? draft.source.routeId : null;
  const staleRejection =
    draft.source.kind === "edit" &&
    rejection?.code === "routeChangedWhileEditing" &&
    rejection.context.routeId === draft.source.routeId
      ? rejection
      : null;
  // The routeChangedWhileEditing error can surface as a global rejection
  // (failed Save), as a local preview error (detected during preview
  // re-evaluation), or directly in `draft.preview.rejection` — the
  // authoritative source for persistent preview failures, which survives a
  // generation-stable selection that clears the transient `routePreviewError`
  // mirror. In every case the user needs a Reload button.
  const localStaleError =
    routeId !== null &&
    ui.routePreviewError?.code === "routeChangedWhileEditing" &&
    ui.routePreviewError.context.routeId === routeId
      ? ui.routePreviewError
      : null;
  const previewStaleRejection =
    routeId !== null &&
    draft.preview?.rejection?.code === "routeChangedWhileEditing" &&
    draft.preview.rejection.context.routeId === routeId
      ? draft.preview.rejection
      : null;
  const preview =
    staleRejection === null
      ? routeDraftPreviewMessage(state, ui)
      : {
          status: "rejected" as const,
          message: rejectionMessage(staleRejection),
        };
  const routeMeta = routeId === null ? null : routeNameAndColor(state, routeId);
  const title =
    routeMeta === null
      ? draft.mode === "metro"
        ? "New metro line"
        : "New bus line"
      : `Edit ${routeMeta.name}`;
  return {
    source: draft.source.kind,
    title,
    name: routeMeta?.name ?? null,
    color: routeMeta?.color ?? null,
    mode: draft.mode,
    pattern: draft.pattern,
    waypoints: draft.waypointIds.map((id, index) => {
      const node =
        state.transit.stops.find((candidate) => candidate.id === id) ??
        state.transit.stations.find((candidate) => candidate.id === id);
      return {
        id,
        index,
        label: waypointLabel(state, id),
        status: node?.status ?? "missing",
        selected: draft.selectedIndex === index,
      };
    }),
    selectedIndex: draft.selectedIndex,
    interaction: draft.interaction,
    previewPending: draft.previewPending,
    previewStatus: preview.status,
    previewMessage: preview.message,
    previewWarnings: draft.preview?.warnings.map(warningMessage) ?? [],
    failures: selectRouteFailures(
      state,
      draft.pattern,
      draft.waypointIds,
      draft.preview?.legs ?? [],
    ),
    canSave:
      staleRejection === null &&
      (ui.routePreviewError === null ||
        ui.routePreviewError.code === "invalidRouteDraftInteraction") &&
      ui.routePreviewHostError === null &&
      canSaveRouteDraft(draft),
    canReload:
      staleRejection !== null ||
      localStaleError !== null ||
      previewStaleRejection !== null,
    canUndo: ui.routeDraftHistory.past.length > 0,
    canRedo: ui.routeDraftHistory.future.length > 0,
    notice: ui.routeDraftNotice,
    commandBlocked: ui.routeDraftCommandBlocked,
    initialFleet: selectInitialFleetView(state, draft),
  };
}

export function selectRouteFailures(
  state: GameState,
  pattern: Route["pattern"],
  waypointIds: string[],
  legs: RouteLegPath[],
): RouteFailureRow[] {
  return legs.flatMap((leg, legIndex) => {
    if (leg.status === "connected") return [];

    const reason: RouteFailureRow["reason"] =
      leg.status === "missingNode"
        ? "missingNode"
        : (leg.failureReason ?? "networkDisconnected");
    const isLoopClosing =
      pattern === "loop" && leg.toWaypointId === waypointIds[0];
    return [
      {
        legIndex,
        fromWaypointId: leg.fromWaypointId,
        toWaypointId: leg.toWaypointId,
        fromLabel: waypointLabel(state, leg.fromWaypointId),
        toLabel: waypointLabel(state, leg.toWaypointId),
        reason,
        legKind: leg.kind,
        isLoopClosing,
        guidance: routeFailureGuidance(reason, {
          isLoopClosing,
          legKind: leg.kind,
        }),
        missingNodeKind:
          reason === "missingNode"
            ? missingNodeKindForLeg(state, leg)
            : undefined,
      },
    ];
  });
}

function missingNodeKindForLeg(
  state: GameState,
  leg: RouteLegPath,
): "stop" | "station" {
  const fromStation = state.transit.stations.find(
    (node) => node.id === leg.fromWaypointId,
  );
  const toStation = state.transit.stations.find(
    (node) => node.id === leg.toWaypointId,
  );
  if (fromStation?.status === "missing" || toStation?.status === "missing") {
    return "station";
  }
  return "stop";
}

function selectServiceState(
  state: GameState,
  route: Route | MetroLine,
  mode: "bus" | "metro",
  status: RouteServiceStatus,
): ShellServiceState {
  const estimatedDeploymentCost =
    route.serviceMetrics?.estimatedDeploymentCost ?? null;
  const requiredFleet = route.serviceMetrics?.requiredFleet ?? null;
  const preset = state.rules.economyPreset;
  const nextVehicleCost = route.serviceMetrics?.nextVehicleCost ?? null;
  const estimatedDailyOperatingCost =
    route.serviceMetrics?.estimatedDailyOperatingCost ?? null;
  return {
    targetHeadwaySeconds: route.targetHeadwaySeconds,
    roundTripSeconds: route.serviceMetrics?.roundTripSeconds ?? null,
    assignedFleet: route.vehicleIds.length,
    requiredFleet,
    estimatedDeploymentCost,
    dailyOperatingCost: route.serviceMetrics?.dailyOperatingCost ?? 0,
    estimatedDailyOperatingCost,
    nextVehicleCost: route.serviceMetrics?.nextVehicleCost ?? null,
    nextVehicleCostLabel:
      nextVehicleCost === null ? null : formatQuote(preset, nextVehicleCost),
    dailyOperatingCostLabel: quoteLabel(
      preset,
      route.serviceMetrics?.dailyOperatingCost ?? 0,
      "/day",
    ),
    // Standard's missing deploy estimate keeps its em dash; `null` is the
    // Creative hidden-price signal only.
    estimatedDeploymentCostLabel:
      estimatedDeploymentCost === null
        ? preset === "creative"
          ? null
          : "—"
        : formatQuote(preset, estimatedDeploymentCost),
    estimatedDailyOperatingCostLabel:
      estimatedDailyOperatingCost === null
        ? null
        : formatQuote(preset, estimatedDailyOperatingCost),
    retireRefundLabel: preset === "creative" ? null : "no refund",
    nominalHeadwaySeconds: route.serviceMetrics?.nominalHeadwaySeconds ?? null,
    waitingAtRiskCount: route.serviceMetrics?.waitingAtRiskCount ?? 0,
    longestWaitSeconds: route.serviceMetrics?.longestWaitSeconds ?? null,
    canRetireVehicle: route.serviceMetrics?.canRetireVehicle ?? false,
    // Structured card copy for the no-fleet Deploy gate: the Rust-quoted
    // whole-fleet estimate (whose count is the quote's own requiredFleet,
    // never a per-vehicle inference) against the live Standard budget.
    // Creative never warns, and cards without a Deploy affordance
    // (paused/broken/fleeted) stay quiet.
    shortfall:
      status.primary === "noFleet" &&
      estimatedDeploymentCost !== null &&
      requiredFleet !== null
        ? selectShortfallView(
            preset,
            state.budget,
            estimatedDeploymentCost,
            requiredFleet,
            mode,
          )
        : null,
  };
}

function selectRouteWaitLocations(
  state: GameState,
  route: Route | MetroLine,
  waitRowsByLine: Map<string, WaitingLocationView[]>,
  nodeIdByPlatform: Map<string, string>,
): ShellRouteWaitLocation[] {
  const waypointIds = "stopIds" in route ? route.stopIds : route.stationIds;
  return (waitRowsByLine.get(route.id) ?? [])
    .filter((row) => row.atRiskCount > 0)
    .flatMap((row): Array<ShellRouteWaitLocation & { order: number }> => {
      const nodeId = nodeIdByPlatform.get(row.platformId);
      if (nodeId === undefined) return [];
      const itineraryIndex = waypointIds.indexOf(nodeId);
      return [
        {
          nodeId,
          nodeLabel: waypointLabel(state, nodeId),
          atRiskCount: row.atRiskCount,
          longestWaitSeconds: row.longestWaitSeconds,
          order: itineraryIndex === -1 ? waypointIds.length : itineraryIndex,
        },
      ];
    })
    .sort(
      (a, b) =>
        a.order - b.order ||
        (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0),
    )
    .map(({ order: _order, ...location }) => location);
}

function selectRouteRow(
  state: GameState,
  route: Route | MetroLine,
  mode: "bus" | "metro",
  selected: boolean,
  waitRowsByLine: Map<string, WaitingLocationView[]>,
  nodeIdByPlatform: Map<string, string>,
): ShellRouteListItem {
  const status = routeServiceStatus(route);
  return {
    id: route.id,
    name: route.name,
    color: route.color,
    mode,
    pattern: route.pattern,
    stopCount:
      "stopIds" in route ? route.stopIds.length : route.stationIds.length,
    active: route.active,
    selected,
    status,
    service: selectServiceState(state, route, mode, status),
    failures: selectRouteFailures(
      state,
      route.pattern,
      "stopIds" in route ? route.stopIds : route.stationIds,
      route.legs,
    ),
    waitLocations: selectRouteWaitLocations(
      state,
      route,
      waitRowsByLine,
      nodeIdByPlatform,
    ),
  };
}

/** A held road-mutation response misattributes its verdict once the pointer
 *  context outruns it. Idle hover has moved to a different tile entirely, so
 *  any generation-mismatched held answer describes the wrong tile. Mid-drag a
 *  mismatched *rejection* may blame a tile the retracted stroke no longer
 *  reaches, and a mismatched *accepted* answer applies only while its request
 *  demonstrably describes a prefix of the stroke now implied — extension
 *  keeps the earlier tiles' verdict, but retraction, an axis switch, or a
 *  preset swap invalidates it. Consumers present a stale held answer as
 *  pending instead. */
/** Whether the overlay's branch structure currently reaches the held
 *  road-mutation preview at all: mid-drag with any non-area tool (area
 *  drags return before it), or idle with a road-family tool armed. This
 *  mirrors the gates in overlayBatch's drawDragPreview/buildOverlayBatch —
 *  keep them in sync. Consumers that shadow the preview's effect, like the
 *  direction-arrow exclusion in createGameHost, must match this gate so
 *  nothing stays hidden while no preview is visible. Staleness is separate:
 *  full visibility is this gate AND NOT staleHeldRoadPreview. */
export function heldRoadPreviewVisible(ui: UiState): boolean {
  if (ui.drag !== null) return ui.drag.tool !== "area";
  return (
    ui.activeTool === "road" ||
    ui.activeTool === "track" ||
    ui.activeTool === "roundabout" ||
    ui.activeTool === "remove"
  );
}

export function staleHeldRoadPreview(state: GameState, ui: UiState): boolean {
  const held = ui.roadMutationPreview;
  if (held === null || held.generation === ui.roadPreviewGeneration) {
    return false;
  }
  if (ui.drag === null || held.rejection !== null) {
    return true;
  }
  const current = roadMutationForUi(state, ui);
  return (
    current === null ||
    held.mutation === undefined ||
    !roadMutationIsPrefix(held.mutation, current)
  );
}

export function buildRoadMutationPreview(
  state: GameState,
  ui: UiState,
): RoadMutationPreviewView | null {
  // `roadMutationPreview` holds the latest *resolved* response. It is shown
  // even while a newer request is in flight: falling back to the one-tile
  // local check mid-gesture flashed a wrong ⊘ on strokes Rust accepts.
  // Consumers that turn it into a verdict gate on `staleHeldRoadPreview`.
  const preview = ui.roadMutationPreview;
  if (preview === null) {
    return null;
  }
  return {
    changedTiles: preview.changedTiles,
    skippedTiles: preview.skippedTiles,
    authoredTiles: preview.authoredTiles,
    generatedStructures: preview.generatedStructures,
    cost: preview.cost,
    costLabel: formatQuote(state.rules.economyPreset, preview.cost),
    routeImpacts: preview.routeImpacts.map((impact) => ({
      ...impact,
      routeName: routeNameAndColor(state, impact.routeId).name,
    })),
    warnings: preview.warnings,
    rejection: preview.rejection,
  };
}

function selectActionFeedback(
  rejection: GameplayRejection | null,
  roadHostError: string | null,
  roadDirectionNotice: UiState["roadDirectionNotice"],
  trackTapNotice: UiState["trackTapNotice"],
): ShellActionFeedback | null {
  if (rejection !== null) {
    return {
      source: "rejection",
      tone: "error",
      message: rejectionMessage(rejection),
      details: [],
      dismissible: true,
      announce: true,
    };
  }
  if (roadDirectionNotice !== null) {
    if (roadDirectionNotice.kind === "stroke") {
      // A built stroke only records this notice when it broke connected
      // lines, so every entry is a warning (D4).
      return {
        source: "roadDirection",
        tone: "warning",
        message: "Some lines broke.",
        details: roadDirectionNotice.brokenRouteNames.map(
          (name) => `${name} became broken after this road change.`,
        ),
        dismissible: true,
        announce: true,
      };
    }
    const { direction, brokenRouteNames } = roadDirectionNotice;
    const label =
      direction === null
        ? "two-way"
        : `one-way ${direction[0].toUpperCase()}${direction.slice(1)}`;
    return {
      source: "roadDirection",
      tone: brokenRouteNames.length > 0 ? "warning" : "info",
      message: `Road set to ${label}. Click again to cycle direction.`,
      details: brokenRouteNames.map(
        (name) => `${name} became broken after this direction change.`,
      ),
      dismissible: true,
      announce: true,
    };
  }
  if (trackTapNotice !== null) {
    return {
      source: "trackTap",
      tone: "info",
      message:
        "Track needs at least two tiles. Drag across empty land or an ordinary road; avoid buildings and protected junctions.",
      details: [],
      dismissible: true,
      announce: true,
    };
  }
  if (roadHostError !== null) {
    return {
      source: "roadHostError",
      tone: "warning",
      message: `Road preview unavailable: ${roadHostError}`,
      details: [],
      dismissible: false,
      announce: false,
    };
  }
  return null;
}

/** Money card view: Creative swaps the whole card for the free-building
 *  notice; Standard keeps the HPA-984 Money layout and derives the net line
 *  from the last closed day once one exists, never from the current fleet. */
function buildMoneyCard(
  state: GameState,
  fallbackDailyCost: number,
): ShellMoneyCardView {
  if (state.rules.economyPreset === "creative") {
    return { kind: "creative", label: "Creative", hint: "building is free" };
  }
  const balance = formatBudget(state.budget);
  const closed = state.lastClosedDay;
  if (closed === null) {
    const label = `Daily cost ${formatBudget(fallbackDailyCost)}`;
    return {
      kind: "standard",
      balance,
      netLabel: label,
      netTone: "neutral",
      netTitle: label,
    };
  }
  const net = closed.fares - closed.runningCosts;
  const netTone = net < 0 ? "negative" : net > 0 ? "positive" : "neutral";
  // A zero net is a real summary and stays unsigned; only nonzero nets are
  // signed (CP3 reuses formatSignedMoney for notice amounts).
  const netAmount = net === 0 ? formatBudget(net) : formatSignedMoney(net);
  return {
    kind: "standard",
    balance,
    netLabel: `${netAmount} / day`,
    netTone,
    // Stored day is 0-based; the HUD adds 1 like formatSnapshotClock.
    netTitle: `Day ${closed.day + 1} closed: fares ${formatBudget(closed.fares)}, running costs ${formatBudget(closed.runningCosts)}`,
  };
}

export function selectShellState(
  state: GameState,
  ui: UiState,
  rejection: GameplayRejection | null = null,
): ShellState {
  const inspector = selectInspector(state, ui);
  const draftActive = ui.routeDraft !== null;
  const activeMode = selectActiveMode(ui);
  const templateLabel = SANDBOX_TEMPLATE_LABELS[state.rules.sandbox.templateId];
  const lineCount =
    state.transit.routes.length + state.transit.metroLines.length;
  const dailyOperatingCost = [
    ...state.transit.routes,
    ...state.transit.metroLines,
  ].reduce(
    (total, line) => total + (line.serviceMetrics?.dailyOperatingCost ?? 0),
    0,
  );
  const networkSummary = `${state.metrics.lateTrips} late · ${state.metrics.unservedTrips} unserved`;
  const routeDraft = selectRouteEditorView(state, ui, rejection);

  const command: ShellCommandState = {
    activeDestination: ui.activeCommandDestination,
    activeModeEyebrow: activeMode.eyebrow,
    activeModeLabel: activeMode.label,
    buildToolActive: activeMode.buildToolActive,
    routeDraftActive: draftActive,
    selectActive: isSelectMode(ui),
    demolishActive: ui.activeTool === "remove",
    lineCount,
    activeOverlayLabel:
      ui.activeOverlay === null
        ? null
        : OVERLAY_CATALOG[ui.activeOverlay].label,
  };

  return {
    topbar: {
      money: buildMoneyCard(state, dailyOperatingCost),
      time: formatSnapshotClock(state),
      population: `${state.populationCount}`,
      late: `${state.metrics.lateTrips}`,
      unserved: `${state.metrics.unservedTrips}`,
      lateWarning: state.metrics.lateTrips > 0,
      unservedWarning: state.metrics.unservedTrips > 0,
      avgWait: formatClockDuration(state.metrics.averageWaitSeconds),
    },
    command,
    city: {
      title:
        state.rules.economyPreset === "creative"
          ? "Creative Sandbox"
          : "Standard Sandbox",
      template: templateLabel,
      simulation: state.paused ? "Paused" : "Running",
      population: `${state.populationCount}`,
      lineCount: `${lineCount}`,
      networkSummary,
    },
    inspector,
    routeDraft,
    routes: buildRouteList(state, ui),
    // No gameplay feedback may render over an open route draft: rejections,
    // road-direction notices and road-preview host errors stay recorded but
    // hidden until the draft closes, while editor-owned errors surface
    // through the draft panel itself.
    actionFeedback: draftActive
      ? null
      : selectActionFeedback(
          rejection,
          ui.roadMutationPreviewError,
          ui.roadDirectionNotice,
          ui.trackTapNotice,
        ),
    dayEndNotice:
      ui.dayEndNotice === null ? null : formatDayEndNotice(ui.dayEndNotice),
  };
}
