import {
  ROAD_DIRECTION_OFFSET,
  samePoint,
  type BlockedTileReason,
  type BuildingRotation,
  type BuildingType,
  type GameMap,
  type GameState,
  type GameplayRejection,
  type Heading,
  type Point,
  type RejectionContext,
  type Tile,
} from "../domain/types";
import {
  BUILDING_CATALOG,
  getBuildingFootprint,
} from "../domain/catalog/buildings";

export function getTile(map: GameMap, point: Point): Tile | null {
  if (
    point.x < 0 ||
    point.x >= map.width ||
    point.y < 0 ||
    point.y >= map.height
  ) {
    return null;
  }

  return map.tiles.find((tile) => samePoint(tile, point)) ?? null;
}

export function isBuildingOccupied(state: GameState, point: Point): boolean {
  return state.buildings.some((building) =>
    building.occupiedTiles.some((occupiedTile) =>
      samePoint(occupiedTile, point),
    ),
  );
}

export function isTransitNodeAt(state: GameState, point: Point): boolean {
  return (
    state.transit.stops.some(
      (stop) => stop.status === "present" && samePoint(stop.position, point),
    ) ||
    state.transit.stations.some(
      (station) =>
        station.status === "present" && samePoint(station.position, point),
    )
  );
}

/** Canonical N/E/S/W order, matching `heading::canonical_headings`. */
const CANONICAL_HEADINGS: readonly Heading[] = [
  "north",
  "east",
  "south",
  "west",
];

const OPPOSITE_HEADING: Record<Heading, Heading> = {
  north: "south",
  east: "west",
  south: "north",
  west: "east",
};

/** `road::reciprocal_connection`: the neighbour across `heading` is a road
 *  whose authored edges include the way back. Structure ids on the neighbour
 *  are not consulted, exactly like Rust. */
function reciprocalConnection(
  map: GameMap,
  point: Point,
  heading: Heading,
): boolean {
  const offset = ROAD_DIRECTION_OFFSET[heading];
  const neighbor = getTile(map, {
    x: point.x + offset.x,
    y: point.y + offset.y,
  });
  return (
    neighbor?.kind === "road" &&
    neighbor.roadConnections.includes(OPPOSITE_HEADING[heading])
  );
}

/** `stop_access::usable_road`: a road tile only serves stop access when at
 *  least one canonical heading satisfies the one-way constraint and finds a
 *  reciprocal edge — an isolated road tile is not a valid neighbour. */
function usableRoad(map: GameMap, point: Point): boolean {
  const tile = getTile(map, point);
  if (tile?.kind !== "road" || tile.roadStructureId !== undefined) {
    return false;
  }
  return CANONICAL_HEADINGS.some(
    (heading) =>
      (tile.oneWay === undefined || tile.oneWay === heading) &&
      reciprocalConnection(map, point, heading),
  );
}

/** `derive_stop_access_for_footprint` reduced to a boolean: some tile next to
 *  the footprint is a usable road. */
function hasAdjacentRoad(state: GameState, footprint: Point[]): boolean {
  return footprint.some((point) =>
    CANONICAL_HEADINGS.some((heading) => {
      const offset = ROAD_DIRECTION_OFFSET[heading];
      return usableRoad(state.map, {
        x: point.x + offset.x,
        y: point.y + offset.y,
      });
    }),
  );
}

function placementRejection(
  code: GameplayRejection["code"],
  context: RejectionContext = {},
): GameplayRejection {
  return { code, context };
}

function isWaterAt(state: GameState, point: Point): boolean {
  return getTile(state.map, point)?.kind === "water";
}

/** `rejection::occupant`: what stands on a tile, when it has a name of its
 *  own. A bus terminal is a stop on every tile it covers. */
function occupant(state: GameState, point: Point): BlockedTileReason | null {
  const building = state.buildings.find((candidate) =>
    candidate.occupiedTiles.some((tile) => samePoint(tile, point)),
  );
  const anchor = building?.origin ?? point;
  if (
    state.transit.stops.some(
      (stop) => stop.status === "present" && samePoint(stop.position, anchor),
    )
  ) {
    return "busStop";
  }
  if (building !== undefined) {
    return "building";
  }
  return state.map.roadStructures.some(
    (structure) =>
      structure.kind === "roundabout" &&
      structure.footprint.some((tile) => samePoint(tile, point)),
  )
    ? "roundabout"
    : null;
}

/** `GameplayRejection::naming_cause`: the refusal of a build at `points`,
 *  naming water anywhere under it, else the first tile with a cause. */
function blockedRejection(
  state: GameState,
  points: readonly Point[],
  code: "blockedTile" | "blockedFootprint",
): GameplayRejection {
  if (points.some((point) => isWaterAt(state, point))) {
    return placementRejection(code, { blockedReason: "water" });
  }
  for (const point of points) {
    const blockedReason = occupant(state, point);
    if (blockedReason !== null) {
      return placementRejection(code, { blockedReason });
    }
  }
  return placementRejection(code);
}

/**
 * Read-only mirror of `add_metro_station_costed`'s rejection order for the
 * single-tile station tool: outOfBounds → trackRequired (which wins even on a
 * structure-owned or occupied tile) → nodeAlreadyExists → blockedTile.
 */
function metroStationPlacementFailure(
  state: GameState,
  point: Point,
): GameplayRejection | null {
  const tile = getTile(state.map, point);
  if (tile === null) {
    return placementRejection("outOfBounds");
  }
  if (tile.hasTrack !== true) {
    return placementRejection(
      "trackRequired",
      isWaterAt(state, point) ? { blockedReason: "water" } : {},
    );
  }
  if (
    state.transit.stations.some(
      (station) =>
        station.status === "present" && samePoint(station.position, point),
    )
  ) {
    return placementRejection("nodeAlreadyExists");
  }
  if (
    tile.roadStructureId !== undefined ||
    (tile.kind !== "empty" && tile.kind !== "road") ||
    isBuildingOccupied(state, point)
  ) {
    return blockedRejection(state, [point], "blockedTile");
  }
  return null;
}

/**
 * Read-only mirror of `buildings::can_place_building`'s rejection order —
 * bounds and blockers per footprint tile in row-major order, then the
 * matching-zone pass, then the bus-terminal road-access check. `metroStation`
 * is not a footprint placement in the UI (the tool dispatches
 * `addMetroStation`), so it routes through the station order instead.
 * Geometry only: affordability stays with the caller, matching Rust's
 * `_costed` budget-first composition.
 */
export function buildingPlacementFailure(
  state: GameState,
  type: BuildingType,
  origin: Point,
  rotation: BuildingRotation,
): GameplayRejection | null {
  if (type === "metroStation") {
    return metroStationPlacementFailure(state, origin);
  }

  const definition = BUILDING_CATALOG[type];
  const footprint = getBuildingFootprint(type, origin, rotation);

  for (const point of footprint) {
    const tile = getTile(state.map, point);
    if (tile === null) {
      return placementRejection("outOfBounds");
    }
    if (
      tile.roadStructureId !== undefined ||
      tile.kind !== "empty" ||
      tile.hasTrack === true ||
      isBuildingOccupied(state, point) ||
      isTransitNodeAt(state, point)
    ) {
      return blockedRejection(state, footprint, "blockedFootprint");
    }
  }

  if (definition.allowedArea !== undefined) {
    for (const point of footprint) {
      const tile = getTile(state.map, point);
      if (tile?.area !== definition.allowedArea) {
        return placementRejection("buildingRequiresMatchingZone", {
          requiredArea: definition.allowedArea,
        });
      }
    }
  }

  if (type === "busTerminal" && !hasAdjacentRoad(state, footprint)) {
    return placementRejection("noRoadAccess");
  }

  return null;
}

/**
 * Read-only mirror of `add_bus_stop_costed`'s rejection order:
 * outOfBounds → stopMustBeBesideRoad → blockedTile → noRoadAccess.
 */
export function busStopPlacementFailure(
  state: GameState,
  anchor: Point,
): GameplayRejection | null {
  const tile = getTile(state.map, anchor);
  if (tile === null) {
    return placementRejection("outOfBounds");
  }
  if (tile.kind === "road") {
    return placementRejection("stopMustBeBesideRoad");
  }
  if (
    tile.kind !== "empty" ||
    tile.hasTrack === true ||
    tile.roadStructureId !== undefined ||
    isBuildingOccupied(state, anchor) ||
    isTransitNodeAt(state, anchor)
  ) {
    return blockedRejection(state, [anchor], "blockedTile");
  }
  if (!hasAdjacentRoad(state, [anchor])) {
    return placementRejection("noRoadAccess");
  }
  return null;
}

/**
 * Read-only mirror of `areas::is_area_paintable` for a single tile:
 * outOfBounds off the map, blockedTile on anything not freely paintable.
 */
export function areaPaintFailure(
  state: GameState,
  point: Point,
): GameplayRejection | null {
  const tile = getTile(state.map, point);
  if (tile === null) {
    return placementRejection("outOfBounds");
  }
  if (
    tile.kind !== "empty" ||
    tile.hasTrack === true ||
    tile.roadStructureId !== undefined ||
    isBuildingOccupied(state, point) ||
    isTransitNodeAt(state, point)
  ) {
    return blockedRejection(state, [point], "blockedTile");
  }
  return null;
}

export function canPlaceBusStop(state: GameState, anchor: Point): boolean {
  return busStopPlacementFailure(state, anchor) === null;
}

/**
 * Best-effort client-side building hover validation (cheap footprint check).
 *
 * Authoritative placement rules live in Rust (`buildings::place_building`).
 * This mirror can drift green-hover → Rust-reject; treat green as optimistic
 * only, never as a commit guarantee. Prefer a Rust preview if tighter parity
 * is required later.
 */
export function canPlaceBuilding(
  state: GameState,
  type: BuildingType,
  origin: Point,
  rotation: BuildingRotation,
): boolean {
  return buildingPlacementFailure(state, type, origin, rotation) === null;
}

export function isBuildingAffordableForPresentation(
  state: GameState,
  buildingType: BuildingType,
): boolean {
  return (
    state.rules.economyPreset === "creative" ||
    state.budget >= BUILDING_CATALOG[buildingType].cost
  );
}

export function isAreaPaintable(state: GameState, point: Point): boolean {
  return areaPaintFailure(state, point) === null;
}
