import type {
  AreaKind,
  BuildingType,
  GameState,
  GameplayRejection,
  LegFailureReason,
  Overlay,
  Point,
  RoadPreset,
  RoadStructure,
  RoundaboutSize,
  RouteLegKind,
  ServicePattern,
  Tool,
  TransitMode,
} from "../domain/types";
import type { BuildGroup } from "../domain/catalog/buildGroups";
import type {
  CommandDestination,
  RouteDraftNotice,
  UiState,
} from "../ui/uiState";
import type { RouteDraft } from "../ui/routeDraft";
import type {
  AuthoredRoadTilePreview,
  GameplayWarning,
  RoadMutation,
  SandboxResetError,
} from "./backend/types";
import type { CapturedFrame } from "../render/gameplayRenderer";
import type { MapPick } from "../ui/mapPick";
import type { Camera, CameraAction } from "../render/boardTransform";
import type {
  RuntimePersistenceController,
  RuntimePersistenceView,
} from "./workingSaveRuntime";

export type {
  RouteDraft,
  RouteDraftError,
  RouteDraftInteractionError,
} from "../ui/routeDraft";
export type {
  RouteDraftCheckpoint,
  RouteDraftHistory,
  RouteDraftNotice,
} from "../ui/uiState";
export type { ServicePattern, TransitMode } from "../domain/types";

/** Direction of the money card's signed net line; the tone selects the
 *  ink-safe color and every tone also carries a +/−/none sign so color is
 *  never the only signal. */
export type ShellMoneyNetTone = "negative" | "positive" | "neutral";

/** Standard money card: unchanged `formatBudget` balance plus the net line —
 *  `Daily cost $X` before the first close, yesterday's signed `fares −
 *  runningCosts` per day after it. */
export interface ShellStandardMoneyView {
  kind: "standard";
  balance: string;
  netLabel: string;
  netTone: ShellMoneyNetTone;
  /** Names the closed day (1-based, like formatSnapshotClock) and both
   *  posted amounts; a zero net is a real summary, not a missing sentinel. */
  netTitle: string;
}

/** Creative money card: no currency, money label, or amounts in visible or
 *  accessible text. */
export interface ShellCreativeMoneyView {
  kind: "creative";
  label: "Creative";
  hint: "building is free";
}

export type ShellMoneyCardView =
  | ShellStandardMoneyView
  | ShellCreativeMoneyView;

export interface ShellTopbarState {
  money: ShellMoneyCardView;
  time: string;
  population: string;
  late: string;
  unserved: string;
  /** Numeric >0 flags selected from the raw counters; the UI never parses
   *  the display strings above (they may gain thousands separators). */
  lateWarning: boolean;
  unservedWarning: boolean;
  avgWait: string;
}

export interface ShellCommandState {
  activeDestination: CommandDestination | null;
  /** Small caps line above the mode value ("Painting", "Placing", "Active mode"). */
  activeModeEyebrow: string;
  activeModeLabel: string;
  /** True while a Build-menu tool is armed, even with the Build panel closed. */
  buildToolActive: boolean;
  routeDraftActive: boolean;
  selectActive: boolean;
  demolishActive: boolean;
  lineCount: number;
  activeOverlayLabel: string | null;
}

export interface ShellCityState {
  title: string;
  template: string;
  simulation: "Running" | "Paused";
  population: string;
  lineCount: string;
  networkSummary: string;
}

export interface ShellPlatformMoveTarget {
  platformId: string;
  label: string;
}

export interface ShellPlatformRoute {
  id: string;
  name: string;
  color: string;
  waitingCount: number;
  longestWaitSeconds: number | null;
  moveTargets: ShellPlatformMoveTarget[];
}

export interface ShellPlatform {
  id: string;
  label: string;
  occupancy: number;
  capacity: number;
  routes: ShellPlatformRoute[];
}

export interface ShellTransitInspectorState {
  kind: "transit";
  nodeId: string;
  nodeLabel: string;
  nodeKindLabel: string;
  canReassign: boolean;
  platforms: ShellPlatform[];
}

export interface ShellBuildingInspectorState {
  kind: "building";
  buildingId: string;
  buildingLabel: string;
  /** "Home" for resident capacity, "Workplace" for jobs. */
  kindLabel: "Home" | "Workplace";
  /** Plural unit noun for the occupancy line ("residents" / "jobs"). */
  unitNoun: "residents" | "jobs";
  occupancy: number;
  capacity: number;
  runningHint: ShellZoneRunningHint | null;
  nearbyNodeKind: ShellNearbyNodeKind | null;
  workPattern: string | null;
  currentDestinationDemand: number | null;
}

export interface ShellVehicleInspectorState {
  kind: "vehicle";
  vehicleId: string;
  vehicleLabel: string;
  lineId: string;
  lineName: string;
  lineColor: string;
  riders: number;
  capacity: number;
  destinationLabel: string;
}

/** A present stop or station in reach of the inspected tile(s), so
 *  uncovered guidance can point at the real blocker. */
export type ShellNearbyNodeKind = "busStop" | "busTerminal" | "metroStation";

/** Proximity hint for vacant zoned land: a serving node on a running line
 *  near the tile. A hint, not a growth guarantee — Rust active-services and
 *  building-footprint checks still govern outcomes. */
export interface ShellZoneRunningHint {
  nodeKind: "stop" | "station";
  /** Player-facing serving-node label ("Stop A", "Station B"). */
  nodeLabel: string;
  routeName: string;
  routeColor: string;
}

export interface ShellZoneInspectorState {
  kind: "zone";
  zoneLabel: string;
  runningHint: ShellZoneRunningHint | null;
  /** A present stop or station in the same coverage square even when it has
   *  no running line, so uncovered guidance can point at the real blocker. */
  nearbyNodeKind: ShellNearbyNodeKind | null;
}

export type ShellInspectorState =
  | ShellTransitInspectorState
  | ShellBuildingInspectorState
  | ShellVehicleInspectorState
  | ShellZoneInspectorState;

export interface RouteEditorWaypointView {
  id: string;
  index: number;
  label: string;
  status: "present" | "missing";
  selected: boolean;
}

/** Structured money shortfall shared by the route editor's initial-fleet
 *  quote and a line card's deploy quote. Standard-only — `null` when the
 *  budget covers the quote and always `null` in Creative. Carries the
 *  Rust-quoted whole-fleet vehicle count, its count-aware noun, and the
 *  quoted total and balance labels; never a per-vehicle price or a
 *  net-income note. */
export interface ShellShortfallView {
  /** Rust-quoted vehicle count for the whole-fleet deploy price. */
  vehicleCount: number;
  /** Count-aware vehicle noun for that fleet ("train"/"trains"/"bus"/"buses"). */
  vehicleNoun: "train" | "trains" | "bus" | "buses";
  /** Whole-fleet quoted price text (e.g. "$150,000"). */
  totalLabel: string;
  /** Live budget text via {@link formatBudget} — negatives render like the
   *  topbar balance (e.g. "$-2,500"), never clamped to $0. */
  balanceLabel: string;
}

/** "After saving" summary for new drafts, quoted by Rust before committing. */
export interface RouteEditorInitialFleetView {
  vehicles: number;
  targetHeadwaySeconds: number;
  cost: number;
  estimatedDailyOperatingCost: number;
  /** Standard-only structured shortfall; `null` when affordable or Creative. */
  shortfall: ShellShortfallView | null;
  /** Quoted price text; `null` in Creative, where no price may render. */
  costLabel: string | null;
  /** Daily running-cost text including the `/day` suffix; `null` in
   *  Creative. Standard's shortfall keeps its `$0/day` placeholder. */
  runningCostLabel: string | null;
  /** Estimate qualifier: Standard cost/budget wording or Creative
   *  nonfinancial estimate. */
  qualifierLabel: string;
}

export interface RouteEditorView {
  source: "create" | "edit";
  title: string;
  /** Edited route's saved name; `null` for an unsaved new draft. */
  name: string | null;
  color: string | null;
  mode: TransitMode;
  pattern: ServicePattern;
  waypoints: RouteEditorWaypointView[];
  selectedIndex: number | null;
  interaction: RouteDraft["interaction"];
  previewPending: boolean;
  previewStatus: "empty" | "connected" | "broken" | "rejected";
  previewMessage: string | null;
  previewWarnings: string[];
  failures: RouteFailureRow[];
  canSave: boolean;
  canReload: boolean;
  canUndo: boolean;
  canRedo: boolean;
  notice: RouteDraftNotice | null;
  commandBlocked: boolean;
  initialFleet: RouteEditorInitialFleetView | null;
}

export interface RouteServiceStatus {
  primary: "running" | "paused" | "broken" | "noFleet";
  pausedAfterRepair: boolean;
}

export interface ShellServiceState {
  targetHeadwaySeconds: number | null;
  roundTripSeconds: number | null;
  assignedFleet: number;
  requiredFleet: number | null;
  estimatedDeploymentCost: number | null;
  dailyOperatingCost: number;
  estimatedDailyOperatingCost: number | null;
  nextVehicleCost: number | null;
  /** Quoted add-vehicle price text; `null` in Creative or without a
   *  Rust quote (button titles then omit the price). */
  nextVehicleCostLabel: string | null;
  /** Fleet row daily cost text (`$X/day`); `null` in Creative. */
  dailyOperatingCostLabel: string | null;
  /** Deploy-row price text; Standard's missing estimate keeps its em
   *  dash. `null` only in Creative, which hides the price spans entirely
   *  while keeping the Deploy button and its note. */
  estimatedDeploymentCostLabel: string | null;
  /** Estimated daily cost row text; `null` when unavailable or Creative. */
  estimatedDailyOperatingCostLabel: string | null;
  /** Retire note suffix (`no refund`); `null` in Creative. */
  retireRefundLabel: string | null;
  nominalHeadwaySeconds: number | null;
  /** Rust-projected rider wait; `null` without vehicles. */
  riderWaitSeconds: number | null;
  waitingAtRiskCount: number;
  longestWaitSeconds: number | null;
  canRetireVehicle: boolean;
  /** Standard-only structured shortfall for the no-fleet Deploy gate:
   *  the Rust-quoted whole-fleet estimate against the live budget.
   *  `null` when affordable, Creative, or a card without a Deploy
   *  affordance (paused/broken/fleeted). */
  shortfall: ShellShortfallView | null;
}

export interface RouteFailureRow {
  legIndex: number;
  fromWaypointId: string;
  toWaypointId: string;
  fromLabel: string;
  toLabel: string;
  reason: "missingNode" | LegFailureReason;
  legKind: RouteLegKind;
  isLoopClosing: boolean;
  guidance: string;
  /** Present only when reason is "missingNode": the kind of the missing
   * waypoint(s) — "station" if either endpoint is a missing station, otherwise
   * "stop". */
  missingNodeKind?: "stop" | "station";
}

export interface RoadMutationPreviewView {
  changedTiles: Point[];
  skippedTiles: Point[];
  authoredTiles: AuthoredRoadTilePreview[];
  generatedStructures: RoadStructure[];
  cost: number;
  /** Quoted stroke price; `null` in Creative (overlays fall back to
   *  `Free`). */
  costLabel: string | null;
  routeImpacts: Array<{
    routeId: string;
    routeName: string;
    kind: "rerouted" | "broken";
  }>;
  warnings: GameplayWarning[];
  rejection: GameplayRejection | null;
}

export interface ShellActionFeedback {
  source: "rejection" | "roadHostError" | "roadDirection" | "trackTap";
  tone: "error" | "warning" | "info";
  message: string;
  details: string[];
  dismissible: boolean;
  announce: boolean;
}

export interface ShellRouteWaitLocation {
  nodeId: string;
  nodeLabel: string;
  atRiskCount: number;
  longestWaitSeconds: number;
}

export interface ShellRouteListItem {
  id: string;
  name: string;
  color: string;
  mode: "bus" | "metro";
  pattern: ServicePattern;
  stopCount: number;
  active: boolean;
  selected: boolean;
  status: RouteServiceStatus;
  service: ShellServiceState;
  failures: RouteFailureRow[];
  waitLocations: ShellRouteWaitLocation[];
}

export type ShellRouteListState = ShellRouteListItem[];

export interface ShellState {
  topbar: ShellTopbarState;
  command: ShellCommandState;
  city: ShellCityState;
  inspector: ShellInspectorState | null;
  routeDraft: RouteEditorView | null;
  routes: ShellRouteListState;
  actionFeedback: ShellActionFeedback | null;
  /** Human-readable day-end notice derived from the stored closed-day
   *  record; null while no notice is armed. Independent from
   *  `actionFeedback`: a day-end note can coexist with rejection/draft
   *  feedback. */
  dayEndNotice: string | null;
}

export interface RuntimeSnapshot {
  state: GameState;
  ui: UiState;
  shell: ShellState;
  persistence: RuntimePersistenceView;
  backendError: string | null;
  // Recoverable gameplay rejection (e.g. unaffordable placement, rejected
  // vehicle assignment). Distinct from `backendError` (fatal host failure):
  // a rejection does not stop the runtime and is dismissible by the player.
  // Auto-clears on the next successful dispatch.
  rejection: GameplayRejection | null;
  sandboxResetError: SandboxResetError | null;
  /** Local map view; `null` fits the whole map. Reset to `null` whenever a
   *  city is created or loaded. */
  camera: Camera | null;
}

export type RuntimeCommandResult = RuntimeSnapshot | Promise<RuntimeSnapshot>;

export type RuntimeListener = (snapshot: RuntimeSnapshot) => void;

export interface RuntimeController {
  persistence: RuntimePersistenceController;
  getSnapshot: () => RuntimeSnapshot;
  subscribe: (listener: RuntimeListener) => () => void;
  start: () => void;
  stop: () => void;
  /** Terminally stop the runtime and suppress late work. */
  dispose: () => void;
  isRunning: () => boolean;
  tick: (deltaSeconds: number) => RuntimeCommandResult;
  reset: () => RuntimeCommandResult;
  resetUi: () => RuntimeSnapshot;
  setTool: (tool: Tool) => RuntimeSnapshot;
  setBuilding: (building: BuildingType) => RuntimeSnapshot;
  setArea: (area: AreaKind) => RuntimeSnapshot;
  setRoadPreset: (preset: RoadPreset) => RuntimeSnapshot;
  setCommandDestination: (
    destination: CommandDestination | null,
  ) => RuntimeSnapshot;
  setBuildGroup: (group: BuildGroup | null) => RuntimeSnapshot;
  /** Record the player's chapter goals card fold choice. */
  setGoalsCardFolded: (folded: boolean) => RuntimeSnapshot;
  /** Close the chapter results card and explicitly resume the clock. */
  keepPlayingChapter: () => RuntimeCommandResult;
  /** Close the chapter results card, keeping the city paused for Campaign. */
  closeChapterResults: () => RuntimeCommandResult;
  armRoad: (preset: RoadPreset) => RuntimeSnapshot;
  armRoundabout: (size: RoundaboutSize) => RuntimeSnapshot;
  startDrag: (point: Point) => RuntimeSnapshot;
  setDragCurrent: (point: Point | null) => RuntimeSnapshot;
  commitDrag: () => RuntimeCommandResult;
  cancelDrag: () => RuntimeSnapshot;
  rotateBuilding: () => RuntimeSnapshot;
  setOverlay: (overlay: Overlay | null) => RuntimeSnapshot;
  togglePause: () => RuntimeCommandResult;
  setSpeed: (speed: GameState["speed"]) => RuntimeCommandResult;
  handleTileClick: (
    point: Point,
    pick?: MapPick | null,
  ) => RuntimeCommandResult;
  undoLastBuild: () => RuntimeCommandResult;
  assignRouteToPlatform: (
    nodeId: string,
    routeId: string,
    platformId: string,
  ) => RuntimeCommandResult;
  startRouteEdit: (routeId: string) => RuntimeSnapshot;
  selectRouteWaypoint: (
    index: number | null,
    interaction: RouteDraft["interaction"],
  ) => RuntimeSnapshot;
  removeRouteWaypoint: () => RuntimeSnapshot;
  moveRouteWaypoint: (delta: -1 | 1) => RuntimeSnapshot;
  reverseRouteDraft: () => RuntimeSnapshot;
  setRoutePattern: (pattern: ServicePattern) => RuntimeSnapshot;
  undoRouteDraft: () => RuntimeSnapshot;
  redoRouteDraft: () => RuntimeSnapshot;
  saveRouteDraft: () => Promise<RuntimeSnapshot>;
  cancelRouteDraft: () => RuntimeSnapshot;
  reloadRouteDraft: () => RuntimeSnapshot;
  handleEscape: () => RuntimeSnapshot;
  /** Clears the selected tile/node/vehicle (Inspect popover) without
   *  touching route selection, camera, overlays or tool state. */
  clearSelection: () => RuntimeSnapshot;
  renameRoute: (routeId: string, name: string) => RuntimeCommandResult;
  recolorRoute: (routeId: string, color: string) => RuntimeCommandResult;
  setServiceTargetHeadway: (
    lineId: string,
    targetHeadwaySeconds: number,
  ) => RuntimeCommandResult;
  deployInitialFleet: (lineId: string) => RuntimeCommandResult;
  addServiceVehicle: (lineId: string) => RuntimeCommandResult;
  retireServiceVehicle: (lineId: string) => RuntimeCommandResult;
  toggleRouteActive: (routeId: string) => RuntimeCommandResult;
  deleteRoute: (routeId: string) => RuntimeCommandResult;
  selectRoute: (routeId: string | null) => RuntimeSnapshot;
  focusRouteFailure: (routeId: string, legIndex: number) => RuntimeSnapshot;
  /** Focused navigation to a route's waiting stop/station: opens the
   *  inspector on that node while keeping the route selected. */
  focusWaitLocation: (routeId: string, nodeId: string) => RuntimeSnapshot;
  /** Opens the Lines destination with the route selected, without toggling
   *  or touching route-editing state. */
  openServiceControls: (routeId: string) => RuntimeSnapshot;
  setHoverTile: (point: Point | null) => RuntimeSnapshot;
  previewRoadMutation: (mutation: RoadMutation) => RuntimeSnapshot;
  dismissRejection: () => RuntimeSnapshot;
  /** Zoom, pan, or fit the map view from buttons and keys. */
  adjustCamera: (action: CameraAction) => RuntimeSnapshot;
  mountCanvas: (host: HTMLElement) => () => void;
}

/**
 * Test-only debug seams that {@link createGameRuntime} implements but that
 * are intentionally excluded from the public {@link RuntimeController}
 * interface so production consumers cannot accidentally depend on them.
 *
 * Harnesses and tests intersect this with `RuntimeController` when they need
 * debug access:
 * ```ts
 * const runtime = await createGameRuntime(options) as RuntimeController &
 *   RuntimeTestSeam;
 * ```
 *
 * `createGameRuntime` returns `Promise<RuntimeController & RuntimeTestSeam>`
 * so tests get the full type automatically; production code narrows to
 * `RuntimeController` via a type annotation.
 */
export interface RuntimeTestSeam {
  debugSetBudget: (budget: number) => RuntimeCommandResult;
  /** Renders the current frame through the display renderer and reads the
   *  pixels back (RGBA8, device pixels): WebGPU into its offscreen target,
   *  Canvas2D from the mounted canvas. e2e pixel oracles use this instead
   *  of canvas-side readbacks, which never resolve under software-Vulkan CI
   *  compositors. Returns null when no canvas is mounted. */
  debugCaptureFrame: () => Promise<CapturedFrame | null>;
}
