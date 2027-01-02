export type TileKind = "empty" | "road" | "water";
export const SNAPSHOT_SCHEMA_VERSION = 23 as const;
export type EconomyPreset = "standard" | "creative";
export type SandboxTemplateId =
  | "blankGrid"
  | "crossroads"
  | "smallTown"
  | "westEnd";
export type SandboxMapSize = "small" | "medium" | "large";
export type DrivingSide = "right" | "left";
export type ChapterId = "westEnd";
export type ChapterGoalKind = "streets" | "residents" | "transitShare";

/** Durable chapter progress on the snapshot: goals met, in declared order. */
export interface ChapterProgress {
  id: ChapterId;
  metGoals: boolean[];
}

/** One live chapter goal row from the presentation frame; Rust owns every value. */
export interface ChapterGoalView {
  kind: ChapterGoalKind;
  met: boolean;
  value: number;
  target: number;
}

/** Live chapter state folded into GameState; absent for ordinary cities. */
export interface ChapterState {
  id: ChapterId;
  goals: ChapterGoalView[];
  finished: boolean;
  growthWaitingForJobs: boolean;
}

export interface GameRules {
  economyPreset: EconomyPreset;
  sandbox: {
    templateId: SandboxTemplateId;
    mapSize: SandboxMapSize;
    startingCapital: number;
    demandMultiplier: number;
  };
}

export type AreaKind =
  | "residential"
  | "commercial"
  | "industrial"
  | "office"
  | "civic"
  | "park";
export type Heading = "north" | "east" | "south" | "west";
export type RoadDirection = Heading;
export type TransitMode = "walk" | "bus" | "metro";
export type ServicePattern = "loop" | "shuttle";
export type ServiceDirection = "loop" | "outbound" | "return";
export type RouteLegKind = "service" | "terminalReversal";
export type RouteLegStatus =
  | "connected"
  | "networkDisconnected"
  | "missingNode";
export type LegFailureReason =
  | "noRoadAccess"
  | "networkDisconnected"
  | "noLegalEntryHeading"
  | "noLegalExitHeading"
  | "noLegalTurnaround"
  | "oneWayNoReturn"
  | "roadCut";
export type BuildingType =
  | "busStop"
  | "busTerminal"
  | "metroStation"
  | "smallHouse"
  | "largeHouse"
  | "supermarket"
  | "cinema"
  | "factory"
  | "warehouse"
  | "officeTower"
  | "businessPark"
  | "clinic"
  | "school"
  | "parkPlaza";
export type BuildingRotation = 0 | 90 | 180 | 270;
export type StopKind = "busStop" | "busTerminal";
export type TransitNodeStatus = "present" | "missing";
export type CitizenStatus =
  | "idle"
  | "walking"
  | "waiting"
  | "riding"
  | "driving"
  | "arrived"
  | "late"
  | "unserved";
export type Tool =
  | "inspect"
  | "busStop"
  | "busRoute"
  | "metroStation"
  | "metroLine"
  | "area"
  | "road"
  | "roundabout"
  | "track"
  | "removeTrack"
  | "remove";
export type RoadPreset = "twoWay" | "oneWay" | "dualBidirectional" | "dualBus";
export type Overlay = "coverage" | "crowding" | "demand" | "traffic";

export interface Point {
  x: number;
  y: number;
}

/** Structural equality for two (possibly null) points. */
export function samePoint(left: Point | null, right: Point | null): boolean {
  return left?.x === right?.x && left?.y === right?.y;
}

export type RoundaboutSize = "compact2x2" | "standard3x3";

export const ROUNDABOUT_DIMENSIONS: Record<RoundaboutSize, number> = {
  compact2x2: 2,
  standard3x3: 3,
};

export type PortDirection = "twoWay" | "inbound" | "outbound";

export interface RoadPort {
  id: string;
  point: Point;
  edge: Heading;
  direction?: PortDirection;
}

/** Who waits at a junction: nobody, every lane that is not an avenue, or
 *  every lane. */
export type JunctionControl = "none" | "giveWay" | "lights";

export type RoadStructure =
  | {
      kind: "automaticJunction";
      id: string;
      footprint: Point[];
      ports: RoadPort[];
      /** Derived by Rust from the roads that meet (CAELUM-73). */
      control: JunctionControl;
      /** The ports where vehicles come in and wait. */
      waitingPortIds: string[];
    }
  | {
      kind: "roundabout";
      id: string;
      origin: Point;
      size: RoundaboutSize;
      footprint: Point[];
      ports: RoadPort[];
    };

export type RejectionCode =
  | "insufficientBudget"
  | "invalidSpeed"
  | "blockedTile"
  | "outOfBounds"
  | "roadRequired"
  | "noRoadAccess"
  | "stopMustBeBesideRoad"
  | "trackRequired"
  | "stationNeedsEmptyLand"
  | "invalidRoadStroke"
  | "invalidTrackStroke"
  | "oneWayParallelTooClose"
  | "roadDirectionNeedsStraightRoad"
  | "nodeAlreadyExists"
  | "ambiguousTransitNode"
  | "missingRouteNode"
  | "incompatibleRouteNode"
  | "tooFewRouteNodes"
  | "duplicateRouteNodes"
  | "disconnectedLeg"
  | "routeChangedWhileEditing"
  | "routeRevisionExhausted"
  | "routeNotFound"
  | "inactiveRoute"
  | "structureNotFound"
  | "invalidPlatform"
  | "invalidBuildingPlacement"
  | "buildingRequiresMatchingZone"
  | "blockedFootprint"
  | "unsafeRoundaboutPortMapping"
  | "invalidHeadway"
  | "headwayNotSet"
  | "fleetAlreadyAssigned"
  | "vehiclesOccupied"
  | "nothingToUndo"
  | "undoExpired"
  | "undoConflict"
  | "noRoomToNarrow";

/** What blocks a build, when Rust can name it; absent = just "blocked". */
export type BlockedTileReason =
  | "busStop"
  | "building"
  | "roundabout"
  | "differentRoad"
  | "water"
  | "station";

export interface RejectionContext {
  routeId?: string;
  nodeId?: string;
  structureId?: string;
  fromWaypointId?: string;
  toWaypointId?: string;
  point?: Point;
  footprint?: Point[];
  expectedRevision?: number;
  actualRevision?: number;
  requiredBudget?: number;
  availableBudget?: number;
  /** Wrong-zone building context; `foundArea` absent means unzoned land. */
  buildingType?: BuildingType;
  requiredArea?: AreaKind;
  foundArea?: AreaKind;
  /** Present on every Rust rejection; optional so omitted serde payloads normalize cleanly. */
  affectedRouteIds?: string[];
  savedWithoutFleet?: boolean;
  blockedReason?: BlockedTileReason;
}

export interface GameplayRejection {
  code: RejectionCode;
  context: RejectionContext;
}

/** Unit direction vector for each road arrow (canonical direction -> vector). */
export const OPPOSITE_HEADING: Record<Heading, Heading> = {
  north: "south",
  east: "west",
  south: "north",
  west: "east",
};

export const ROAD_DIRECTION_OFFSET: Record<RoadDirection, Point> = {
  north: { x: 0, y: -1 },
  east: { x: 1, y: 0 },
  south: { x: 0, y: 1 },
  west: { x: -1, y: 0 },
};

export interface Tile extends Point {
  id: string;
  kind: TileKind;
  /** Zoning layer; independent of `kind`. Long-lived across kind transitions
   *  (setTileKind retains it) and only honored by the renderer on `empty`
   *  tiles, so an `area` set on a road/building tile is latent state until
   *  the tile is bulldozed back to empty. */
  area?: AreaKind;
  /** Track is a layer, not a TileKind: a road tile with track is a level crossing. */
  hasTrack?: boolean;
  /** One-way constraint on a road lane. Undefined = two-way (default).
   *  Only meaningful when `kind === "road"`; stripped on non-road kinds. */
  oneWay?: RoadDirection;
  /** Authored reciprocal road edges in canonical N/E/S/W order. */
  roadConnections: Heading[];
  /** Structure ownership is independent of the road tile's visual kind. */
  roadStructureId?: string;
  /** Derived by Rust from the lanes (CAELUM-72 D1): which side this tile's
   *  other half of the avenue is on. Absent = not an avenue. */
  avenueSide?: RoadDirection;
  /** Paid for as an avenue with bus lanes. The tile has its bus lane while it
   *  is a one-way avenue lane; end pieces keep the mark without a lane. */
  busLane?: boolean;
}

export interface GameMap {
  width: number;
  height: number;
  drivingSide: DrivingSide;
  tiles: Tile[];
  roadStructures: RoadStructure[];
}

export interface PlacedBuilding {
  id: string;
  type: BuildingType;
  origin: Point;
  rotation: BuildingRotation;
  occupiedTiles: Point[];
  placedAt: number;
  transitNodeId?: string;
}

export interface Platform {
  id: string;
  label: string;
  capacity: number;
  routeIds: string[];
}

export interface Stop {
  id: string;
  kind: StopKind;
  status: TransitNodeStatus;
  position: Point;
  roadAccess?: StopRoadAccess;
  platforms: Platform[];
}

export interface StopRoadAccess {
  roadPoint: Point;
  preferredHeading?: Heading;
}

export interface Station {
  id: string;
  status: TransitNodeStatus;
  position: Point;
  platforms: Platform[];
}

export type MovementKind =
  | "straight"
  | "rightTurn"
  | "leftTurn"
  | "uTurn"
  | "roundaboutEntry"
  | "roundaboutCirculation"
  | "roundaboutExit";

export type PathGeometry =
  | { kind: "line"; from: TripPosition; to: TripPosition }
  | {
      kind: "quadraticBezier";
      from: TripPosition;
      control: TripPosition;
      to: TripPosition;
    }
  // Render-only: roundabout circulation curves. Constructed by the WebGPU
  // map batch's visual template and offset by routeGeometry;
  // Rust road/track path geometry never emits arcs (it uses line and
  // quadraticBezier for movement steps).
  | {
      kind: "arc";
      center: TripPosition;
      radius: number;
      startRadians: number;
      sweepRadians: number;
    };

export interface RoadPathStep {
  position: Point;
  enteringHeading: Heading;
  leavingHeading: Heading;
  movement: MovementKind;
  geometry: PathGeometry;
  /** Time on empty roads, `junctionWait` included. */
  travelSeconds: number;
  /** The part that is waiting at a junction, and the lanes waited for. */
  junctionWait?: { millis: number; lanes: Point[] };
}

export interface TrackPathStep {
  position: Point;
  heading: Heading;
  geometry: PathGeometry;
  travelSeconds: number;
}

export type TransitPath =
  | { kind: "road"; steps: RoadPathStep[]; totalTravelSeconds: number }
  | { kind: "track"; steps: TrackPathStep[]; totalTravelSeconds: number };

export interface RouteLegPath {
  fromWaypointId: string;
  toWaypointId: string;
  direction: ServiceDirection;
  kind: RouteLegKind;
  status: RouteLegStatus;
  currentPath: TransitPath | null;
  lastValidPath: TransitPath | null;
  estimatedSeconds: number | null;
  failureReason: LegFailureReason | null;
}

export interface ServiceMetrics {
  roundTripSeconds: number;
  assignedFleet: number;
  requiredFleet: number | null;
  estimatedDeploymentCost: number | null;
  dailyOperatingCost: number;
  estimatedDailyOperatingCost: number | null;
  nextVehicleCost: number | null;
  nominalHeadwaySeconds: number | null;
  /** Rust-projected wait riders count (half the stand-inclusive round
   *  trip per vehicle); `null` without vehicles. `service_control::
   *  rider_wait_seconds` — the UI never halves the interval itself. */
  riderWaitSeconds: number | null;
  waitingAtRiskCount: number;
  longestWaitSeconds: number | null;
  canRetireVehicle: boolean;
}

export interface Route {
  id: string;
  name: string;
  color: string;
  stopIds: string[];
  vehicleIds: string[];
  active: boolean;
  pattern: ServicePattern;
  revision: number;
  legs: RouteLegPath[];
  pathBroken: boolean;
  targetHeadwaySeconds: number | null;
  serviceMetrics: ServiceMetrics | null;
}

export interface MetroLine {
  id: string;
  name: string;
  color: string;
  stationIds: string[];
  vehicleIds: string[];
  active: boolean;
  pattern: ServicePattern;
  revision: number;
  legs: RouteLegPath[];
  pathBroken: boolean;
  targetHeadwaySeconds: number | null;
  serviceMetrics: ServiceMetrics | null;
}

export interface Vehicle {
  id: string;
  mode: "bus" | "metro";
  lineId: string;
  capacity: number;
  passengerCount: number;
  itineraryIndex: number;
  pathStepIndex: number;
  stepProgress: number;
  parkedPosition: TripPosition | null;
}

export type TripPurpose =
  | "commuteOutbound"
  | "commuteReturn"
  | "optionalOutbound"
  | "optionalReturn";

export type CitizenRoutine =
  | {
      worker: {
        shiftTemplate: "standard" | "early" | "late" | "offPeak";
        workplace?: Point;
      };
    }
  | "student";

export type ScheduledActivityKind =
  | "dailyRoutine"
  | "primaryReturn"
  | "optionalReturn"
  | "optionalOuting";

export interface ScheduledActivity {
  kind: ScheduledActivityKind;
  dueTime: number;
}

export interface Sim {
  id: string;
  home: Point;
  position: Point;
  routine: CitizenRoutine;
  nextActivity: ScheduledActivity | null;
}

export interface TripPosition {
  x: number;
  y: number;
}

export interface PrivateCarTrip {
  path: TransitPath;
  arrivalTime: number;
}

export interface ActiveTrip {
  id: string;
  simId: string;
  purpose: TripPurpose;
  origin: Point;
  destination: Point;
  position: TripPosition;
  status: CitizenStatus;
  deadline: number;
  routePlan: RoutePlan | null;
  currentLegIndex: number;
  patienceRemaining: number;
  currentLegWaitSeconds: number;
  privateCarTrip: PrivateCarTrip | null;
  /** Durable transit-use fact, set at boarding; survives route replanning. */
  usedTransit: boolean;
}

export interface RouteLeg {
  mode: TransitMode;
  from: Point;
  to: Point;
  lineId?: string;
  serviceDirection: ServiceDirection | null;
  boardItineraryIndex: number | null;
  alightItineraryIndex: number | null;
}

export interface RoutePlan {
  legs: RouteLeg[];
  estimatedSeconds: number;
}

/** Live presentation metrics row (frame data from the Rust projection). */
export interface PresentationMetrics {
  lateTrips: number;
  unservedTrips: number;
  averageWaitSeconds: number;
}

/** One closed game day's posted money flow, copied from the Rust snapshot. */
export interface ClosedDayEconomy {
  /** Zero-based closed day; the HUD adds 1 like formatSnapshotClock. */
  day: number;
  /** Nonnegative posted fare total. */
  fares: number;
  /** Nonnegative posted boundary debit. */
  runningCosts: number;
  /** Finished trips of the closed day, including transit trips. */
  trips: number;
  /** Finished trips of the closed day that used transit. */
  transitTrips: number;
}

export interface BuildingOccupancyView {
  buildingId: string;
  occupancy: number;
}

export interface PlatformOccupancyView {
  platformId: string;
  count: number;
  capacity: number;
}

export interface TrafficFlowView {
  point: Point;
  /** How full the tile is for its own room, 0 to 1. A tile with a bus lane
   *  fills with half as many cars. */
  fullness: number;
}

export interface DemandFlowView {
  point: Point;
  count: number;
}

export interface WaitingLocationView {
  lineId: string;
  platformId: string;
  waitingCount: number;
  atRiskCount: number;
  longestWaitSeconds: number;
}

export interface TransitNetwork {
  stops: Stop[];
  stations: Station[];
  routes: Route[];
  metroLines: MetroLine[];
  vehicles: Vehicle[];
}

/** A name that belongs to the map itself, sent by Rust and never saved. A
 *  street is the straight run of tiles from `from` to `to`; a park or water is
 *  the rectangle between them. */
export interface MapName {
  name: string;
  kind: "street" | "park" | "water";
  from: Point;
  to: Point;
}

/** Flat, unversioned live view over the Rust presentation wire. */
export interface GameState {
  rules: GameRules;
  time: number;
  day: number;
  clockMinutes: number;
  speed: 0 | 1 | 2 | 4;
  paused: boolean;
  budget: number;
  lastClosedDay: ClosedDayEconomy | null;
  chapter: ChapterState | null;
  map: GameMap;
  mapNames: MapName[];
  buildings: PlacedBuilding[];
  transit: TransitNetwork;
  metrics: PresentationMetrics;
  populationCount: number;
  buildingOccupancy: BuildingOccupancyView[];
  platformOccupancy: PlatformOccupancyView[];
  waitingLocations: WaitingLocationView[];
  trafficFlow: TrafficFlowView[];
  demandFlow: DemandFlowView[];
}
