import type {
  GameMap,
  GameState,
  PathGeometry,
  RouteLegPath,
  TripPosition,
  Vehicle,
} from "../../domain/types";
import { ROAD_DIRECTION_OFFSET } from "../../domain/types";
import type { UiState } from "../../ui/uiState";
import { tileCenter, tileSize } from "../boardTransform";
import { colors } from "../colors";
import { pointAndTangentAt } from "../pathGeometry";
import {
  VEHICLE_HALF_LENGTH,
  VEHICLE_HALF_WIDTH,
  VEHICLE_INSTANCE_FLOATS,
  VEHICLE_MIN_SCREEN_LENGTH_PX,
  VEHICLE_MIN_SCREEN_WIDTH_PX,
} from "../gameplayRenderer";
import { BUS_LANE_CENTER_PX, hasBusLane } from "./mapBatch";
import { parseColor, withAlpha, type Rgba } from "./primitives";
import {
  corridorsFor,
  presentationForRoute,
  presentationPath,
  type CorridorGroups,
  UNRELATED_ROUTE_OPACITY,
} from "./transitBatch";

export interface WorldViewport {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Observed-interval alpha between two accepted presentation states. Renders
 *  vehicle motion one observed publication interval behind authority; never
 *  extrapolates past the latest observation. */
export function interpolationAlpha(
  previousObservedAtMs: number,
  latestObservedAtMs: number,
  rafNowMs: number,
): number {
  const interval = Math.max(1, latestObservedAtMs - previousObservedAtMs);
  return Math.max(0, Math.min(1, (rafNowMs - latestObservedAtMs) / interval));
}

/** World-space instance layout: x, y, angle, halfLength, halfWidth, r, g, b,
 *  a (pixels). The stride is the shader's 11 floats; transformInstances fills
 *  the two trailing slots with the world→clip factors. */
const INSTANCE_FLOATS = VEHICLE_INSTANCE_FLOATS;
const BUS_COLOR: Rgba = parseColor(colors.bus);
const METRO_COLOR: Rgba = parseColor(colors.metro);

const lineColorsCache = new WeakMap<GameState["transit"], Map<string, Rgba>>();

function lineColors(state: GameState): Map<string, Rgba> {
  const cached = lineColorsCache.get(state.transit);
  if (cached !== undefined) return cached;
  const colorsById = new Map<string, Rgba>();
  for (const route of state.transit.routes) {
    colorsById.set(route.id, parseColor(route.color));
  }
  for (const line of state.transit.metroLines) {
    colorsById.set(line.id, parseColor(line.color));
  }
  lineColorsCache.set(state.transit, colorsById);
  return colorsById;
}

function itineraryFor(
  state: GameState,
  vehicle: Vehicle,
): RouteLegPath[] | null {
  if (vehicle.mode === "bus") {
    return (
      state.transit.routes.find((route) => route.id === vehicle.lineId)?.legs ??
      null
    );
  }
  return (
    state.transit.metroLines.find((line) => line.id === vehicle.lineId)?.legs ??
    null
  );
}

/** Resolves the authored path step a vehicle cursor points at. Mirrors the
 *  canvas renderer: the leg's currentPath, itinerary index taken modulo the
 *  itinerary length. */
function stepAt(
  state: GameState,
  vehicle: Vehicle,
): { geometry: PathGeometry; travelSeconds: number } | undefined {
  const itinerary = itineraryFor(state, vehicle);
  if (itinerary === null || itinerary.length === 0) return undefined;
  const leg = itinerary[vehicle.itineraryIndex % itinerary.length];
  return leg?.currentPath?.steps[vehicle.pathStepIndex];
}

interface CursorSample {
  point: TripPosition;
  /** radians, or null when no tangent exists (parked) */
  angle: number | null;
}

/** Snap target: the latest cursor sampled on its own. Vehicles ride the
 *  same corridor-offset lane the committed route lines draw. */
function latestSample(
  state: GameState,
  vehicle: Vehicle,
  corridors: CorridorGroups,
): CursorSample | null {
  const itinerary = itineraryFor(state, vehicle);
  if (itinerary === null || itinerary.length === 0) {
    return vehicle.parkedPosition === null
      ? null
      : { point: tileCenter(vehicle.parkedPosition), angle: null };
  }
  const leg = itinerary[vehicle.itineraryIndex % itinerary.length];
  const step = leg?.currentPath?.steps[vehicle.pathStepIndex];
  if (step === undefined) {
    // Zero-step terminal reversals have a connected empty path and no step;
    // park at the terminal waypoint so paused/exact-boundary vehicles remain
    // visible instead of disappearing.
    if (
      vehicle.parkedPosition === null &&
      leg !== undefined &&
      leg.currentPath !== null &&
      leg.currentPath.steps.length === 0
    ) {
      const terminal = terminalWaypointPosition(state, vehicle, leg);
      if (terminal !== null) {
        return { point: tileCenter(terminal), angle: null };
      }
    }
    if (vehicle.parkedPosition === null) return null;
    const geometry =
      leg === undefined ? undefined : presentationPath(leg)?.steps[0]?.geometry;
    const point =
      geometry === undefined
        ? vehicle.parkedPosition
        : presentationForRoute(
            geometry,
            vehicle.lineId,
            corridors,
          ).translatePoint(vehicle.parkedPosition);
    return { point: tileCenter(point), angle: null };
  }
  return sampleStep(
    state,
    vehicle,
    step.geometry,
    vehicle.stepProgress,
    corridors,
  );
}

/** Terminal/road-access anchor for a zero-step terminal reversal: the bus
 *  stop's road access point (passenger anchor fallback), or the station
 *  position. */
function terminalWaypointPosition(
  state: GameState,
  vehicle: Vehicle,
  leg: RouteLegPath,
): TripPosition | null {
  if (vehicle.mode === "bus") {
    const stop = state.transit.stops.find(
      (candidate) =>
        candidate.id === leg.fromWaypointId && candidate.status === "present",
    );
    return stop?.roadAccess?.roadPoint ?? stop?.position ?? null;
  }
  const station = state.transit.stations.find(
    (candidate) =>
      candidate.id === leg.fromWaypointId && candidate.status === "present",
  );
  return station?.position ?? null;
}

function sameGeometry(a: PathGeometry, b: PathGeometry): boolean {
  if (a.kind === "line" && b.kind === "line") {
    return (
      a.from.x === b.from.x &&
      a.from.y === b.from.y &&
      a.to.x === b.to.x &&
      a.to.y === b.to.y
    );
  }
  if (a.kind === "quadraticBezier" && b.kind === "quadraticBezier") {
    return (
      a.from.x === b.from.x &&
      a.from.y === b.from.y &&
      a.control.x === b.control.x &&
      a.control.y === b.control.y &&
      a.to.x === b.to.x &&
      a.to.y === b.to.y
    );
  }
  if (a.kind === "arc" && b.kind === "arc") {
    return (
      a.center.x === b.center.x &&
      a.center.y === b.center.y &&
      a.radius === b.radius &&
      a.startRadians === b.startRadians &&
      a.sweepRadians === b.sweepRadians
    );
  }
  return false;
}

export interface EncodeVehicleInstancesInput {
  /** Previous accepted state, or null after a scene change. */
  previous: GameState | null;
  latest: GameState;
  ui: UiState;
  /** Precomputed with interpolationAlpha; ignored while snapping. */
  alpha: number;
  /** Pause or speed 0: every vehicle snaps to its latest cursor. */
  paused: boolean;
  viewport: WorldViewport;
  /** Drawn CSS px per world px for this frame (`tileCssPx / tileSize`).
   *  Clamps each axis's half extents so the vehicle never draws smaller
   *  than the VEHICLE_MIN_SCREEN_* minimum; a scale that is not finite
   *  and positive (zero-fit frames) keeps the base extents. */
  cssPxPerWorldPx: number;
}

/** Interpolates the latest presented vehicles in path space against the
 *  previous accepted state, culls to the viewport plus a margin covering
 *  the clamped half-diagonal, and encodes visible instances in the presented
 *  (stable vehicle) order. */
export function encodeVehicleInstances(input: EncodeVehicleInstancesInput): {
  instances: Float32Array<ArrayBuffer>;
  /** Post-cull vehicle ids in submitted instance order; instance i's world
   *  center sits at `instances[i * VEHICLE_INSTANCE_FLOATS]`. */
  vehicleIds: string[];
} {
  const { previous, latest, alpha, paused } = input;
  const corridors = corridorsFor(latest);
  const lineColorsById = lineColors(latest);
  const previousById = new Map<string, Vehicle>();
  if (previous !== null) {
    for (const vehicle of previous.transit.vehicles) {
      previousById.set(vehicle.id, vehicle);
    }
  }

  const instances = new Float32Array(
    latest.transit.vehicles.length * INSTANCE_FLOATS,
  );
  const vehicleIds: string[] = [];
  // Per-axis minimum-size clamp: the base half extents win once zoomed in;
  // an unusable scale (zero-fit frame) falls back to the base size instead
  // of writing non-finite extents.
  const scale = input.cssPxPerWorldPx;
  const usableScale = Number.isFinite(scale) && scale > 0;
  const halfLength = usableScale
    ? Math.max(VEHICLE_HALF_LENGTH, VEHICLE_MIN_SCREEN_LENGTH_PX / 2 / scale)
    : VEHICLE_HALF_LENGTH;
  const halfWidth = usableScale
    ? Math.max(VEHICLE_HALF_WIDTH, VEHICLE_MIN_SCREEN_WIDTH_PX / 2 / scale)
    : VEHICLE_HALF_WIDTH;
  // Culling keeps the one-tile margin and grows to cover the clamped
  // half-diagonal so a rotated minimum-size vehicle at the viewport edge is
  // not dropped.
  const margin = Math.max(tileSize, Math.hypot(halfLength, halfWidth));
  let offset = 0;
  for (const vehicle of latest.transit.vehicles) {
    const previousVehicle = previousById.get(vehicle.id);
    const sample =
      paused || previous === null || previousVehicle === undefined
        ? latestSample(latest, vehicle, corridors)
        : interpolateSample(
            previousVehicle,
            previous,
            vehicle,
            latest,
            alpha,
            corridors,
          );
    if (sample === null) continue;
    // 1. Route-emphasis opacity, 2. cull after sampling with the margin
    // above, 3. encode — in that order per the design's pipeline.
    const color = withAlpha(
      lineColorsById.get(vehicle.lineId) ??
        (vehicle.mode === "bus" ? BUS_COLOR : METRO_COLOR),
      emphasizedOpacity(input, vehicle),
    );
    if (
      sample.point.x < input.viewport.minX - margin ||
      sample.point.x > input.viewport.maxX + margin ||
      sample.point.y < input.viewport.minY - margin ||
      sample.point.y > input.viewport.maxY + margin
    ) {
      continue;
    }
    instances[offset] = sample.point.x;
    instances[offset + 1] = sample.point.y;
    instances[offset + 2] = sample.angle ?? 0;
    instances[offset + 3] = halfLength;
    instances[offset + 4] = halfWidth;
    instances[offset + 5] = color[0];
    instances[offset + 6] = color[1];
    instances[offset + 7] = color[2];
    instances[offset + 8] = color[3];
    vehicleIds.push(vehicle.id);
    offset += INSTANCE_FLOATS;
  }
  return {
    instances: instances.subarray(0, offset) as Float32Array<ArrayBuffer>,
    vehicleIds,
  };
}

function emphasizedOpacity(
  input: EncodeVehicleInstancesInput,
  vehicle: Vehicle,
): number {
  const editedRouteId =
    input.ui.routeDraft?.source.kind === "edit"
      ? input.ui.routeDraft.source.routeId
      : null;
  const hasEmphasis =
    input.ui.selectedRouteId !== null || editedRouteId !== null;
  const emphasized =
    hasEmphasis &&
    (vehicle.lineId === input.ui.selectedRouteId ||
      vehicle.lineId === editedRouteId);
  return emphasized || !hasEmphasis ? 1 : UNRELATED_ROUTE_OPACITY;
}

/** Same-line, same-itinerary continuity: same step, or exactly one step
 *  forward. Any discontinuity snaps to the latest cursor. */
function isContinuous(
  previousVehicle: Vehicle,
  latestVehicle: Vehicle,
): boolean {
  return (
    previousVehicle.lineId === latestVehicle.lineId &&
    previousVehicle.mode === latestVehicle.mode &&
    previousVehicle.itineraryIndex === latestVehicle.itineraryIndex &&
    (previousVehicle.parkedPosition === null) ===
      (latestVehicle.parkedPosition === null) &&
    (latestVehicle.pathStepIndex === previousVehicle.pathStepIndex ||
      latestVehicle.pathStepIndex === previousVehicle.pathStepIndex + 1)
  );
}

/** Same-line, same-itinerary, same-step interpolation; any discontinuity
 *  snaps to the latest cursor. The adjacent-step path deliberately has no
 *  backward-progress guard: a rollover legitimately resets progress while
 *  time moves forward (pinned by the rollover tests with latest progress
 *  numerically below previous). */
function interpolateSample(
  previousVehicle: Vehicle,
  previousState: GameState,
  latestVehicle: Vehicle,
  latestState: GameState,
  alpha: number,
  corridors: CorridorGroups,
): CursorSample | null {
  if (!isContinuous(previousVehicle, latestVehicle)) {
    return latestSample(latestState, latestVehicle, corridors);
  }
  if (latestVehicle.pathStepIndex === previousVehicle.pathStepIndex) {
    return sameStepSample(
      previousVehicle,
      previousState,
      latestVehicle,
      latestState,
      alpha,
      corridors,
    );
  }
  return adjacentStepSample(
    previousVehicle,
    latestVehicle,
    latestState,
    alpha,
    corridors,
  );
}

function sameStepSample(
  previousVehicle: Vehicle,
  previousState: GameState,
  latestVehicle: Vehicle,
  latestState: GameState,
  alpha: number,
  corridors: CorridorGroups,
): CursorSample | null {
  const previousStep = stepAt(previousState, previousVehicle);
  const latestStep = stepAt(latestState, latestVehicle);
  if (previousStep === undefined || latestStep === undefined) {
    return latestSample(latestState, latestVehicle, corridors);
  }
  if (!sameGeometry(previousStep.geometry, latestStep.geometry)) {
    // The path under this cursor changed (route edit): snap to latest.
    return latestSample(latestState, latestVehicle, corridors);
  }
  if (latestVehicle.stepProgress < previousVehicle.stepProgress) {
    // Backward cursor jump within the same step (spec snap list): snap to
    // latest instead of interpolating the vehicle backwards along its lane.
    return latestSample(latestState, latestVehicle, corridors);
  }
  const progress =
    previousVehicle.stepProgress +
    (latestVehicle.stepProgress - previousVehicle.stepProgress) * alpha;
  return sampleStep(
    latestState,
    latestVehicle,
    latestStep.geometry,
    progress,
    corridors,
  );
}

/** One adjacent step forward on the same itinerary path: interpolate through
 *  the remaining previous-step time plus the elapsed latest-step time. Both
 *  steps resolve from the latest state, so the index arithmetic alone proves
 *  adjacency within one presented path. */
function adjacentStepSample(
  previousVehicle: Vehicle,
  latestVehicle: Vehicle,
  latestState: GameState,
  alpha: number,
  corridors: CorridorGroups,
): CursorSample | null {
  const previousStep = stepAt(latestState, {
    ...latestVehicle,
    pathStepIndex: previousVehicle.pathStepIndex,
  });
  const latestStep = stepAt(latestState, latestVehicle);
  if (
    previousStep === undefined ||
    latestStep === undefined ||
    !validSeconds(previousStep.travelSeconds) ||
    !validSeconds(latestStep.travelSeconds)
  ) {
    return latestSample(latestState, latestVehicle, corridors);
  }
  const remainingPrevious =
    (1 - previousVehicle.stepProgress) * previousStep.travelSeconds;
  const elapsedLatest = latestVehicle.stepProgress * latestStep.travelSeconds;
  const span = remainingPrevious + elapsedLatest;
  if (!(span > 0)) {
    // Zero or invalid span cannot prove traversal; snap to latest.
    return latestSample(latestState, latestVehicle, corridors);
  }
  const target = alpha * span;
  if (target <= remainingPrevious) {
    const progress =
      1 - (remainingPrevious - target) / previousStep.travelSeconds;
    return sampleStep(
      latestState,
      latestVehicle,
      previousStep.geometry,
      progress,
      corridors,
    );
  }
  const progress = (target - remainingPrevious) / latestStep.travelSeconds;
  return sampleStep(
    latestState,
    latestVehicle,
    latestStep.geometry,
    progress,
    corridors,
  );
}

function validSeconds(travelSeconds: number): boolean {
  return Number.isFinite(travelSeconds) && travelSeconds > 0;
}

/** How far a bus in the tile's bus lane drives from the middle of the tile, or
 *  null where there is no bus lane. */
function busLaneShift(map: GameMap, at: TripPosition): TripPosition | null {
  const tile = map.tiles[at.y * map.width + at.x];
  if (tile?.avenueSide === undefined || !hasBusLane(tile)) return null;
  const side = ROAD_DIRECTION_OFFSET[tile.avenueSide];
  return { x: -side.x * BUS_LANE_CENTER_PX, y: -side.y * BUS_LANE_CENTER_PX };
}

function sampleStep(
  state: GameState,
  vehicle: Vehicle,
  geometry: PathGeometry,
  progress: number,
  corridors: CorridorGroups,
): CursorSample {
  const clamped = Math.max(0, Math.min(1, progress));
  const presented = presentationForRoute(
    geometry,
    vehicle.lineId,
    corridors,
  ).geometry;
  const sample = pointAndTangentAt(presented, clamped);
  const point = tileCenter(sample.point);
  const tangent = {
    x: sample.tangent.x * tileSize,
    y: sample.tangent.y * tileSize,
  };
  // A bus moves over into the bus lane, and back, on the way between tiles. The
  // lane has no room for lines side by side, so there it takes the place of the
  // line's own offset. The bus turns with the move, which starts and ends
  // straight, so that its heading never jumps between tiles.
  if (vehicle.mode === "bus" && geometry.kind !== "arc") {
    const fromShift = busLaneShift(state.map, geometry.from);
    const toShift = busLaneShift(state.map, geometry.to);
    if (fromShift !== null || toShift !== null) {
      const middle = tileCenter(pointAndTangentAt(geometry, clamped).point);
      const own = { x: point.x - middle.x, y: point.y - middle.y };
      const from = fromShift ?? own;
      const to = toShift ?? own;
      const moved = clamped * clamped * (3 - 2 * clamped);
      const turn = 6 * clamped * (1 - clamped);
      point.x = middle.x + from.x + (to.x - from.x) * moved;
      point.y = middle.y + from.y + (to.y - from.y) * moved;
      tangent.x += (to.x - from.x) * turn;
      tangent.y += (to.y - from.y) * turn;
    }
  }
  return {
    point,
    angle: Math.atan2(tangent.y, tangent.x),
  };
}
