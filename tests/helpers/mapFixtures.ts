import type {
  AreaKind,
  GameState,
  Heading,
  Point,
  RoadDirection,
} from "../../src/domain/types";

const authoredDirections: Array<[Heading, Point]> = [
  ["north", { x: 0, y: -1 }],
  ["east", { x: 1, y: 0 }],
  ["south", { x: 0, y: 1 }],
  ["west", { x: -1, y: 0 }],
];

function pointKey(point: Point): string {
  return `${point.x},${point.y}`;
}

export function pointsOnRow(y: number, fromX: number, toX: number): Point[] {
  return Array.from({ length: toX - fromX + 1 }, (_, index) => ({
    x: fromX + index,
    y,
  }));
}

export function pointsOnColumn(x: number, fromY: number, toY: number): Point[] {
  return Array.from({ length: toY - fromY + 1 }, (_, index) => ({
    x,
    y: fromY + index,
  }));
}

export function withRoads(state: GameState, points: Point[]): GameState {
  const keys = new Set(points.map(pointKey));
  return {
    ...state,
    map: {
      ...state.map,
      tiles: state.map.tiles.map((tile) => {
        if (!keys.has(pointKey(tile))) {
          return tile;
        }
        const {
          oneWay: _oneWay,
          roadStructureId: _roadStructureId,
          ...rest
        } = tile;
        return {
          ...rest,
          kind: "road" as const,
          roadConnections: authoredDirections.flatMap(([heading, offset]) =>
            keys.has(pointKey({ x: tile.x + offset.x, y: tile.y + offset.y }))
              ? [heading]
              : [],
          ),
        };
      }),
    },
  };
}

export interface RoadSpec {
  point: Point;
  connections: Heading[];
  avenueSide?: Heading;
  oneWay?: Heading;
  busLane?: boolean;
}

/** Direct tile specs for avenue fixtures: `withRoads` derives connections
 *  from neighbours but cannot express `avenue_side` or narrowing end pieces. */
export function withRoadSpecs(state: GameState, specs: RoadSpec[]): GameState {
  const byKey = new Map(
    specs.map((spec) => [`${spec.point.x},${spec.point.y}`, spec]),
  );
  return {
    ...state,
    map: {
      ...state.map,
      tiles: state.map.tiles.map((tile) => {
        const spec = byKey.get(`${tile.x},${tile.y}`);
        if (spec === undefined) return tile;
        return {
          ...tile,
          kind: "road" as const,
          roadConnections: spec.connections,
          avenueSide: spec.avenueSide,
          oneWay: spec.oneWay,
          busLane: spec.busLane,
        };
      }),
    },
  };
}

export function withTracks(state: GameState, points: Point[]): GameState {
  const keys = new Set(points.map(pointKey));
  return {
    ...state,
    map: {
      ...state.map,
      tiles: state.map.tiles.map((tile) =>
        keys.has(pointKey(tile)) ? { ...tile, hasTrack: true } : tile,
      ),
    },
  };
}

export function withAreas(
  state: GameState,
  area: AreaKind,
  points: Point[],
): GameState {
  const keys = new Set(points.map(pointKey));
  return {
    ...state,
    map: {
      ...state.map,
      tiles: state.map.tiles.map((tile) =>
        keys.has(pointKey(tile)) ? { ...tile, area } : tile,
      ),
    },
  };
}

export function withOneWayRoads(
  state: GameState,
  entries: Array<Point & { oneWay: RoadDirection; connections?: Heading[] }>,
): GameState {
  const entryByKey = new Map(entries.map((entry) => [pointKey(entry), entry]));
  return {
    ...state,
    map: {
      ...state.map,
      tiles: state.map.tiles.map((tile) => {
        const entry = entryByKey.get(pointKey(tile));
        return entry === undefined
          ? tile
          : {
              ...tile,
              kind: "road" as const,
              oneWay: entry.oneWay,
              roadConnections: entry.connections ?? tile.roadConnections ?? [],
            };
      }),
    },
  };
}
