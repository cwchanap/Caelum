import type {
  ActiveTrip,
  AreaKind,
  BuildingRotation,
  BuildingType,
  ServiceMetrics,
  GameMap,
  MapName,
  GameRules,
  GameplayRejection,
  Heading,
  LegFailureReason,
  MetroLine,
  PlacedBuilding,
  PresentationMetrics,
  ClosedDayEconomy,
  ChapterId,
  ChapterProgress,
  ChapterState,
  PrivateCarTrip,
  Point,
  RoundaboutSize,
  Route,
  RouteLeg,
  SNAPSHOT_SCHEMA_VERSION,
  SandboxTemplateId,
  RoutePlan,
  ServiceDirection,
  RoadStructure,
  RouteLegPath,
  ServicePattern,
  Sim,
  Stop,
  Station,
  TransitPath,
  TransitMode,
  TripPosition,
  TransitNetwork,
  Vehicle,
  BuildingOccupancyView,
  PlatformOccupancyView,
  TrafficFlowView,
  DemandFlowView,
  WaitingLocationView,
} from "../../domain/types";
import type { SnapshotError, SnapshotResult } from "./persistenceContract";
export type RoadPresetIntent =
  | "twoWay"
  | "oneWay"
  | "dualBidirectional"
  | "dualBus";

export interface RustRouteLegPath extends Omit<
  RouteLegPath,
  "currentPath" | "lastValidPath" | "estimatedSeconds" | "failureReason"
> {
  currentPath: TransitPath | null | undefined;
  lastValidPath: TransitPath | null | undefined;
  estimatedSeconds: number | null | undefined;
  failureReason?: LegFailureReason;
}

export interface RustRoute extends Omit<
  Route,
  "legs" | "serviceMetrics" | "targetHeadwaySeconds"
> {
  legs: RustRouteLegPath[];
  /** Rust omits derived `None` metrics from the wire; normalize to `null`. */
  serviceMetrics?: ServiceMetrics | null;
  /** serde-wasm-bindgen omits `None` as `undefined`; normalize to `null`. */
  targetHeadwaySeconds?: number | null;
}

export interface RustMetroLine extends Omit<
  MetroLine,
  "legs" | "serviceMetrics" | "targetHeadwaySeconds"
> {
  legs: RustRouteLegPath[];
  /** Rust omits derived `None` metrics from the wire; normalize to `null`. */
  serviceMetrics?: ServiceMetrics | null;
  /** serde-wasm-bindgen omits Rust `None` as `undefined`; normalize to `null`. */
  targetHeadwaySeconds?: number | null;
}

export interface RustVehicle extends Omit<
  Vehicle,
  "parkedPosition" | "capacity" | "passengerIds" | "passengerCount"
> {
  capacity: number;
  passengerIds: string[];
  /** How long the vehicle has stood at its current leg's stop; saved only,
   * never sent to the UI. */
  stoodSeconds: number;
  parkedPosition: TripPosition | null | undefined;
}

// The v10 durable `Sim` round-trips `nextActivity` as Rust `None` while
// travelling: Tauri JSON emits `null` and serde-wasm-bindgen emits `undefined`
// (the key is always present; both deserialize back to `None`). An absent
// `workplace` is omitted from the worker routine variant.

export interface RustTransitNetwork extends Omit<
  TransitNetwork,
  "routes" | "metroLines" | "vehicles"
> {
  routes: RustRoute[];
  metroLines: RustMetroLine[];
  vehicles: RustVehicle[];
}

export interface RustRoutePlanLeg extends Omit<
  RouteLeg,
  "serviceDirection" | "boardItineraryIndex" | "alightItineraryIndex"
> {
  serviceDirection: ServiceDirection | null | undefined;
  boardItineraryIndex: number | null | undefined;
  alightItineraryIndex: number | null | undefined;
}

export interface RustRoutePlan extends Omit<RoutePlan, "legs"> {
  legs: RustRoutePlanLeg[];
}

export interface RustActiveTrip extends Omit<
  ActiveTrip,
  "routePlan" | "privateCarTrip"
> {
  routePlan: RustRoutePlan | null | undefined;
  privateCarTrip: PrivateCarTrip | null | undefined;
}

export interface RustMetrics {
  lateTrips: number;
  completedTrips: number;
  unservedTrips: number;
  totalWaitSeconds: number;
  waitingTripCount: number;
  averageWaitSeconds: number;
}

export interface RustGameSnapshot {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  rules: GameRules;
  time: number;
  day: number;
  clockMinutes: number;
  speed: 0 | 1 | 2 | 4;
  paused: boolean;
  budget: number;
  /** Rust `Option`: Tauri emits `null`, serde-wasm-bindgen omits `None`. */
  lastClosedDay?: ClosedDayEconomy | null;
  dayFares: number;
  dayTrips: number;
  dayTransitTrips: number;
  /** Rust `Option`: Tauri emits `null`, serde-wasm-bindgen omits `None`. */
  chapter?: ChapterProgress | null;
  map: GameMap;
  buildings: PlacedBuilding[];
  transit: RustTransitNetwork;
  sims: Sim[];
  activeTrips: RustActiveTrip[];
  tripSequenceDay: number;
  nextTripSequence: number;
  nextCitizenOrdinal: number;
  metrics: RustMetrics;
}

export type GameIntent =
  | { type: "setPaused"; paused: boolean }
  | { type: "setSpeed"; speed: 0 | 1 | 2 | 4 }
  | { type: "assignVehicle"; mode: "bus" | "metro"; lineId: string }
  | { type: "layRoad"; point: Point }
  | { type: "layRoadLine"; points: Point[]; preset: RoadPresetIntent }
  | { type: "cycleRoadDirection"; point: Point }
  | { type: "placeRoundabout"; origin: Point; size: RoundaboutSize }
  | { type: "layTrackLine"; points: Point[] }
  | { type: "removeTrack"; points: Point[] }
  | { type: "removeAtTile"; point: Point }
  | { type: "removeAtTiles"; points: Point[] }
  | { type: "addBusStop"; point: Point }
  | { type: "addMetroStation"; point: Point }
  | {
      type: "createRoute";
      mode: "bus" | "metro";
      pattern: ServicePattern;
      waypointIds: string[];
    }
  | {
      type: "updateRoute";
      routeId: string;
      expectedRevision: number;
      pattern: ServicePattern;
      waypointIds: string[];
    }
  | { type: "setRouteActive"; routeId: string; active: boolean }
  | { type: "renameRoute"; routeId: string; name: string }
  | { type: "recolorRoute"; routeId: string; color: string }
  | { type: "deleteRoute"; routeId: string }
  | {
      type: "setServiceTargetHeadway";
      lineId: string;
      targetHeadwaySeconds: number;
    }
  | { type: "deployInitialFleet"; lineId: string }
  | { type: "addServiceVehicle"; lineId: string }
  | { type: "retireServiceVehicle"; lineId: string }
  | {
      type: "assignRouteToPlatform";
      nodeId: string;
      routeId: string;
      platformId: string;
    }
  | {
      type: "paintAreaRectangle";
      area: AreaKind;
      start: Point;
      end: Point;
    }
  | {
      type: "placeBuilding";
      buildingType: BuildingType;
      origin: Point;
      rotation: BuildingRotation;
    }
  | { type: "undoLastBuild" }
  | { type: "setBudget"; budget: number };

// ---------------------------------------------------------------------------
// Presentation wire (ordinary current view / tick / dispatch / reset / restore
// success). Unversioned by contract; Rust persistence stays authoritative for
// restore validation.
// ---------------------------------------------------------------------------

/** Scene bus-route row: durable line data without the derived `serviceMetrics`. */
export interface PresentationRoute extends Omit<
  Route,
  "legs" | "serviceMetrics"
> {
  legs: RustRouteLegPath[];
}

/** Scene metro-line row: durable line data without the derived `serviceMetrics`. */
export interface PresentationMetroLine extends Omit<
  MetroLine,
  "legs" | "serviceMetrics"
> {
  legs: RustRouteLegPath[];
}

/** Frame vehicle row: cursor data plus occupancy scalars, without latent passenger IDs. */
export interface PresentationVehicle extends Omit<Vehicle, "parkedPosition"> {
  parkedPosition: TripPosition | null | undefined;
}

export interface ServiceMetricsRow {
  lineId: string;
  metrics: ServiceMetrics;
}

export interface PresentationScene {
  rules: GameRules;
  map: GameMap;
  buildings: PlacedBuilding[];
  stops: Stop[];
  stations: Station[];
  routes: PresentationRoute[];
  metroLines: PresentationMetroLine[];
  mapNames: MapName[];
}

export interface PresentationFrame {
  time: number;
  day: number;
  clockMinutes: number;
  speed: 0 | 1 | 2 | 4;
  paused: boolean;
  budget: number;
  /** Rust `Option`: Tauri emits `null`, serde-wasm-bindgen omits `None`. */
  lastClosedDay?: ClosedDayEconomy | null;
  /** Rust `Option`: Tauri emits `null`, serde-wasm-bindgen omits `None`. */
  chapter?: ChapterState | null;
  metrics: PresentationMetrics;
  populationCount: number;
  buildingOccupancy: BuildingOccupancyView[];
  platformOccupancy: PlatformOccupancyView[];
  waitingLocations: WaitingLocationView[];
  trafficFlow: TrafficFlowView[];
  demandFlow: DemandFlowView[];
  vehicles: PresentationVehicle[];
  serviceMetrics: ServiceMetricsRow[];
}

export interface PresentationUpdate {
  scene: PresentationScene | null;
  frame: PresentationFrame;
}

export interface GameplayUpdateResult {
  update: PresentationUpdate;
  applied: boolean;
  rejection: GameplayRejection | null;
}

export type RestoreResult =
  | { ok: true; update: PresentationUpdate }
  | { ok: false; error: SnapshotError };

export type SandboxResetPresentationResult =
  | { ok: true; update: PresentationUpdate }
  | { ok: false; error: SandboxResetError };

export interface GameBackend {
  presentation(): Promise<PresentationUpdate>;
  snapshotForSave(): Promise<SnapshotResult>;
  buildSandboxSnapshot(
    request: SandboxCreationRequest,
  ): Promise<SandboxCreationResult>;
  restoreSnapshot(snapshot: unknown): Promise<RestoreResult>;
  dispatch(intent: GameIntent): Promise<GameplayUpdateResult>;
  tick(deltaSeconds: number): Promise<GameplayUpdateResult>;
  reset(): Promise<SandboxResetPresentationResult>;
  previewRoute(request: RoutePreviewRequest): Promise<RoutePreviewResponse>;
  previewRoadMutation(
    request: RoadMutationPreviewRequest,
  ): Promise<RoadMutationPreviewResponse>;
}

export type RoadMutation =
  | { type: "layRoad"; point: Point }
  | { type: "layRoadLine"; points: Point[]; preset: RoadPresetIntent }
  | { type: "cycleRoadDirection"; point: Point }
  | { type: "placeRoundabout"; origin: Point; size: RoundaboutSize }
  | { type: "layTrackLine"; points: Point[] }
  | { type: "removeTrack"; points: Point[] }
  | { type: "removeAtTile"; point: Point }
  | { type: "removeAtTiles"; points: Point[] };

export interface RoutePreviewRequest {
  mode: TransitMode;
  pattern: ServicePattern;
  waypointIds: string[];
  routeId: string | null;
  expectedRevision: number | null;
  generation: number;
}

export interface TurnSummary {
  straight: number;
  rightTurn: number;
  leftTurn: number;
  uTurn: number;
  roundaboutEntry: number;
}

export type WarningCode =
  | "tilesBlocked"
  | "tilesUnaffordable"
  | "existingBrokenLeg"
  | "routeWillReroute"
  | "routeWillBreak";

export interface GameplayWarning {
  code: WarningCode;
  context: GameplayRejection["context"];
}

/** Pre-save first-fleet quote for a new draft; estimates, not post-save actuals. */
export interface InitialFleetPreview {
  vehicles: number;
  targetHeadwaySeconds: number;
  cost: number;
  estimatedDailyOperatingCost: number;
}

export interface RoutePreviewResponse {
  generation: number;
  legs: RouteLegPath[];
  totalTravelSeconds: number;
  turnSummary: TurnSummary;
  missingWaypointIds: string[];
  warnings: GameplayWarning[];
  rejection: GameplayRejection | null;
  initialFleet: InitialFleetPreview | null;
}

export interface RoadMutationPreviewRequest {
  mutation: RoadMutation;
  generation: number;
}

export type RouteImpactKind = "rerouted" | "broken";

export interface RouteImpact {
  routeId: string;
  kind: RouteImpactKind;
}

export interface AuthoredRoadTilePreview {
  point: Point;
  /** serde_wasm_bindgen may omit Rust Option::None; Tauri JSON emits null. */
  oneWay?: Heading | null;
  roadConnections: Heading[];
  /** serde_wasm_bindgen may omit Rust Option::None; Tauri JSON emits null. */
  roadStructureId?: string | null;
  /** serde_wasm_bindgen may omit Rust Option::None; Tauri JSON emits null. */
  avenueSide?: Heading | null;
  /** Whether the tile will have a bus lane; left out when it won't. */
  busLane?: boolean;
}

export interface RoadMutationPreviewResponse {
  generation: number;
  changedTiles: Point[];
  authoredTiles: AuthoredRoadTilePreview[];
  generatedStructures: RoadStructure[];
  cost: number;
  skippedTiles: Point[];
  routeImpacts: RouteImpact[];
  warnings: GameplayWarning[];
  rejection: GameplayRejection | null;
}

export type SandboxCreationRequest =
  | {
      kind: "sandbox";
      templateId: string;
      mapSize: string;
      drivingSide: string;
      economyPreset: string;
      startingCapital: number;
      demandMultiplier: number;
    }
  | { kind: "chapter"; chapterId: ChapterId };

export type SandboxCreationErrorCode =
  | "unknownTemplateId"
  | "unknownMapSize"
  | "unknownDrivingSide"
  | "unknownEconomyPreset"
  | "invalidStartingCapital"
  | "invalidDemandMultiplier"
  | "templateInvariantViolation";

export interface SandboxCreationError {
  code: SandboxCreationErrorCode;
  context: {
    field?: string;
    attemptedValue?: string;
    templateId?: string;
    [key: string]: unknown;
  };
}

export type SandboxResetErrorCode = "templateInvariantViolation";

export interface SandboxResetError {
  code: SandboxResetErrorCode;
  context: {
    templateId?: SandboxTemplateId;
    [key: string]: unknown;
  };
}

export type SandboxCreationResult =
  | { ok: true; snapshot: RustGameSnapshot }
  | { ok: false; error: SandboxCreationError };
