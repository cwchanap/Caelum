import { describe, expect, it } from "vitest";
import type {
  GameState,
  Heading,
  MetroLine,
  PathGeometry,
  Route,
  RouteLegPath,
  ServiceDirection,
  TransitPath,
} from "../../src/domain/types";
import {
  buildTransitBatch,
  draftLegVertices,
} from "../../src/render/webgpu/transitBatch";
import {
  SOLID_VERTEX_FLOATS,
  parseColor,
} from "../../src/render/webgpu/primitives";
import { UNRELATED_ROUTE_OPACITY } from "../../src/render/webgpu/transitBatch";
import { UNDERGROUND_BUS_OPACITY } from "../../src/render/webgpu/undergroundView";
import { colors } from "../../src/render/colors";
import { SPRITE_INSTANCE_FLOATS } from "../../src/render/gameplayRenderer";
import { TRANSIT_SPRITE_LAYERS } from "../../src/render/webgpu/spriteLayers";
import { createUiState } from "../../src/ui/uiState";
import { createDraft } from "../../src/ui/routeDraft";
import { createTestGameState } from "../helpers/gameState";
import { coveredStripFraction } from "../helpers/vertexCoverage";
import { tileSize } from "../../src/render/boardTransform";

const EPSILON = 1e-4;
const SHARED_CUE_COLORS = ["#111111", "#222222", "#333333", "#444444"];
const MIXED_CUE_COLORS = [
  "#111111",
  "#222222",
  "#333333",
  "#444444",
  "#555555",
  "#666666",
  "#777777",
];
const DENSE_HUB_CUE_COLORS = [
  ...MIXED_CUE_COLORS,
  "#888888",
  "#999999",
  "#aaaaaa",
  "#bbbbbb",
  "#cccccc",
];

function rowsOf(data: Float32Array): number[][] {
  const rows: number[][] = [];
  for (let offset = 0; offset < data.length; offset += SOLID_VERTEX_FLOATS) {
    rows.push(Array.from(data.slice(offset, offset + SOLID_VERTEX_FLOATS)));
  }
  return rows;
}

function markerRow(
  data: Float32Array,
  x: number,
  y: number,
  layer: number,
): number[] {
  for (let i = 0; i < data.length; i += SPRITE_INSTANCE_FLOATS) {
    const row = Array.from(data.slice(i, i + SPRITE_INSTANCE_FLOATS));
    if (row[0] === x && row[1] === y && row[7] === layer) return row;
  }
  throw new Error(`missing marker at ${x},${y} layer ${layer}`);
}

function expectTint(row: number[], color: string, alpha = 1): void {
  const expected = parseColor(color);
  [...expected.slice(0, 3), alpha].forEach((value, i) =>
    expect(row[8 + i]).toBeCloseTo(value, 5),
  );
}

function expectMarkerTileExtent(row: number[]): void {
  expect(row.slice(3, 5)).toEqual([tileSize / 2, tileSize / 2]);
}

function colorOf(css: string): number[] {
  return Array.from(parseColor(css));
}

function sameColor(row: number[], css: string): boolean {
  const expected = colorOf(css);
  return row
    .slice(2, 6)
    .every((value, index) => Math.abs(value - expected[index]) < EPSILON);
}

function verticesOfColor(data: Float32Array, css: string): number[][] {
  return rowsOf(data).filter((row) => sameColor(row, css));
}

function hasVertexNear(
  data: Float32Array,
  css: string,
  x: number,
  y: number,
  tolerance = 0.01,
): boolean {
  return vertexCountNear(data, css, x, y, tolerance) > 0;
}

function vertexCountNear(
  data: Float32Array,
  css: string,
  x: number,
  y: number,
  tolerance = 0.01,
): number {
  return verticesOfColor(data, css).filter(
    ([vx, vy]) => Math.abs(vx - x) < tolerance && Math.abs(vy - y) < tolerance,
  ).length;
}

function expectCueCircleInsideTile(
  data: Float32Array,
  css: string,
  centerX: number,
  centerY: number,
): void {
  const rows = rowsOf(data);
  const start = rows.findIndex(
    (row) =>
      sameColor(row, css) &&
      Math.abs(row[0]! - centerX) < EPSILON &&
      Math.abs(row[1]! - centerY) < EPSILON,
  );
  expect(
    start,
    `${css} cue center at ${centerX},${centerY}`,
  ).toBeGreaterThanOrEqual(0);
  const circleRows = rows.slice(start, start + 24 * 3);
  expect(circleRows).toHaveLength(24 * 3);
  expect(
    circleRows.filter(
      ([x, y]) =>
        Math.abs(x - centerX) < EPSILON && Math.abs(y - centerY) < EPSILON,
    ),
  ).toHaveLength(24);
  for (const [x, y] of circleRows) {
    expect(x, `${css} cue x bound`).toBeGreaterThanOrEqual(32 - EPSILON);
    expect(x, `${css} cue x bound`).toBeLessThanOrEqual(64 + EPSILON);
    expect(y, `${css} cue y bound`).toBeGreaterThanOrEqual(32 - EPSILON);
    expect(y, `${css} cue y bound`).toBeLessThanOrEqual(64 + EPSILON);
  }
}

function cueCenterInNode(
  data: Float32Array,
  css: string,
  nodeCenter = 48,
): { x: number; y: number } {
  const rgb = colorOf(css).slice(0, 3);
  const counts = new Map<string, { x: number; y: number; count: number }>();
  for (const row of rowsOf(data)) {
    if (
      !row
        .slice(2, 5)
        .every((value, index) => Math.abs(value - rgb[index]) < EPSILON)
    ) {
      continue;
    }
    const x = row[0]!;
    const y = row[1]!;
    if (
      Math.abs(x - nodeCenter) >= tileSize / 2 ||
      Math.abs(y - nodeCenter) >= tileSize / 2
    ) {
      continue;
    }
    const key = `${x.toFixed(6)},${y.toFixed(6)}`;
    const entry = counts.get(key) ?? { x, y, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  }
  const centers = [...counts.values()].filter((entry) => entry.count === 24);
  expect(
    centers,
    `${css} repeated cue centers near ${nodeCenter}`,
  ).toHaveLength(1);
  return centers[0]!;
}

function expectCueVisiblyOutsideRim(
  center: { x: number; y: number },
  mode: "bus" | "metro",
  nodeCenter = 48,
): void {
  const dx = center.x - nodeCenter;
  const dy = center.y - nodeCenter;
  const distance = Math.hypot(dx, dy);
  const maxComponent = Math.max(Math.abs(dx), Math.abs(dy)) / distance;
  const rimAxis = (72 * tileSize) / 192;
  const rimDiagonal = (88 * tileSize) / 192;
  const bound =
    mode === "metro" ? Math.min(rimDiagonal, rimAxis / maxComponent) : rimAxis;
  // The center itself is outside the opaque silhouette, and at least two
  // world px of radial cue cap remains beyond it after the sprite overpaints.
  expect(distance, `${mode} cue center outside rim`).toBeGreaterThan(bound);
  expect(
    distance + 3 - bound,
    `${mode} visible cue cap`,
  ).toBeGreaterThanOrEqual(2);
}

function expectMinimumPairwiseDistance(
  centers: Array<{ x: number; y: number }>,
  minimum: number,
): void {
  for (let left = 0; left < centers.length; left += 1) {
    for (let right = left + 1; right < centers.length; right += 1) {
      const distance = Math.hypot(
        centers[left]!.x - centers[right]!.x,
        centers[left]!.y - centers[right]!.y,
      );
      expect(
        distance,
        `cue spacing ${left}/${right}: ${JSON.stringify(centers)}`,
      ).toBeGreaterThanOrEqual(minimum);
    }
  }
}

function expectSharedCueLayout(
  data: Float32Array,
  mode: "bus" | "metro",
  count: number,
  displacedIndices: number[] = Array.from(
    { length: count },
    (_, index) => index,
  ),
): Array<{ x: number; y: number }> {
  const centers: Array<{ x: number; y: number }> = [];
  for (const index of displacedIndices) {
    const color = SHARED_CUE_COLORS[index]!;
    const center = cueCenterInNode(data, color);
    expectCueCircleInsideTile(data, color, center.x, center.y);
    expectCueVisiblyOutsideRim(center, mode);
    centers.push(center);
  }
  expectMinimumPairwiseDistance(centers, 6);
  return centers;
}

function alphasOfColor(data: Float32Array, css: string): number[] {
  // Match on RGB only so dimmed (alpha-scaled) vertices still report.
  const rgb = colorOf(css).slice(0, 3);
  const alphas = rowsOf(data)
    .filter((row) =>
      row
        .slice(2, 5)
        .every((value, index) => Math.abs(value - rgb[index]) < EPSILON),
    )
    .map((row) => row[5]);
  return [...new Set(alphas)];
}

/** Centers of line-colored circle markers: each disc fans 24 triangles from
 *  its center, so exactly 24 rows share the center coordinate. */
function markerCentersOf(
  data: Float32Array,
  css: string,
): Array<{ x: number; y: number }> {
  const rgb = colorOf(css).slice(0, 3);
  const counts = new Map<string, { x: number; y: number; count: number }>();
  for (const row of rowsOf(data)) {
    if (
      !row
        .slice(2, 5)
        .every((value, index) => Math.abs(value - rgb[index]) < EPSILON)
    ) {
      continue;
    }
    const key = `${row[0]!.toFixed(6)},${row[1]!.toFixed(6)}`;
    const entry = counts.get(key) ?? { x: row[0]!, y: row[1]!, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  }
  return [...counts.values()]
    .filter((entry) => entry.count === 24)
    .map(({ x, y }) => ({ x, y }));
}

/** Straight tile-space road path along y=1 from (1,1) to (5,1). */
function linePath(): TransitPath {
  return {
    kind: "road",
    steps: [
      {
        position: { x: 1, y: 1 },
        enteringHeading: "east",
        leavingHeading: "east",
        movement: "straight",
        geometry: { kind: "line", from: { x: 1, y: 1 }, to: { x: 5, y: 1 } },
        travelSeconds: 4,
      },
    ],
    totalTravelSeconds: 4,
  };
}

function routeLeg(
  fromWaypointId: string,
  toWaypointId: string,
  status: RouteLegPath["status"],
  path: TransitPath | null,
  direction: ServiceDirection = "loop",
): RouteLegPath {
  return {
    fromWaypointId,
    toWaypointId,
    direction,
    kind: "service",
    status,
    currentPath: status === "connected" ? path : null,
    lastValidPath: path,
    estimatedSeconds: path?.totalTravelSeconds ?? null,
    failureReason: null,
  };
}

function stateWithLegs(
  legs: RouteLegPath[],
  stopPositions: { x: number; y: number }[] = [
    { x: 1, y: 1 },
    { x: 2, y: 1 },
  ],
  stopIds: string[] = ["a", "b"],
): GameState {
  const base = createTestGameState();
  return {
    ...base,
    transit: {
      ...base.transit,
      stops: stopIds.map((id, index) => ({
        id,
        kind: "busStop" as const,
        status: "present" as const,
        position: stopPositions[index]!,
        platforms: [],
      })),
      routes: [
        {
          id: "route-001",
          name: "Route 1",
          color: "#e04f39",
          stopIds,
          vehicleIds: [],
          active: true,
          pattern: "loop" as const,
          revision: 1,
          legs,
          pathBroken: legs.some((leg) => leg.status !== "connected"),
          targetHeadwaySeconds: null,
          serviceMetrics: null,
        },
      ],
    },
  };
}

function straightTrackPath(): TransitPath {
  return {
    kind: "track",
    totalTravelSeconds: 1,
    steps: [
      {
        position: { x: 1, y: 1 },
        heading: "east",
        travelSeconds: 1,
        geometry: { kind: "line", from: { x: 1, y: 1 }, to: { x: 2, y: 1 } },
      },
    ],
  };
}

function sharedBusCorridorState(count: number): GameState {
  const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
  const route = { ...base.transit.routes[0] };
  return {
    ...base,
    transit: {
      ...base.transit,
      // Deliberately reverse source order: corridor ordering is the sorted
      // route-id order, not array order.
      routes: Array.from({ length: count }, (_, index) => ({
        ...route,
        id: `route-000${index + 1}`,
        color: SHARED_CUE_COLORS[index]!,
      })).reverse(),
    },
  };
}

function sharedMetroCorridorState(count: number): GameState {
  const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
  const line = {
    id: "metro-0001",
    name: "Metro",
    color: SHARED_CUE_COLORS[0]!,
    stationIds: ["a", "b"],
    vehicleIds: [],
    active: true,
    pattern: "loop" as const,
    revision: 1,
    legs: [routeLeg("a", "b", "connected", straightTrackPath())],
    pathBroken: false,
    targetHeadwaySeconds: null,
    serviceMetrics: null,
  };
  return {
    ...base,
    transit: {
      ...base.transit,
      stops: [],
      stations: base.transit.stops.map(({ id, position }) => ({
        id,
        position,
        status: "present" as const,
        platforms: [],
      })),
      routes: [],
      metroLines: Array.from({ length: count }, (_, index) => ({
        ...line,
        id: `metro-000${index + 1}`,
        color: SHARED_CUE_COLORS[index]!,
      })).reverse(),
    },
  };
}

function hubTrackPath(
  from: { x: number; y: number },
  to: { x: number; y: number },
): TransitPath {
  const heading: Heading =
    to.x > from.x
      ? "east"
      : to.x < from.x
        ? "west"
        : to.y > from.y
          ? "south"
          : "north";
  return {
    kind: "track",
    totalTravelSeconds: 1,
    steps: [
      {
        position: from,
        heading,
        geometry: { kind: "line", from, to },
        travelSeconds: 1,
      },
    ],
  };
}

/** Twelve terminating metro lines leave the hub in all four cardinal
 *  directions. Every line has a nonzero corridor offset, so all twelve emit a
 *  cue. Their interleaved creation order reproduces the dense-hub collision
 *  ordering seen when lines are authored over several editing passes. */
const DENSE_HUB_DIRECTIONS = [
  "west",
  "south",
  "south",
  "east",
  "south",
  "east",
  "south",
  "north",
  "west",
  "south",
  "south",
  "north",
] as const;

function denseMetroHubState(
  directions: readonly Heading[] = DENSE_HUB_DIRECTIONS,
): GameState {
  const base = createTestGameState();
  const positions = {
    hub: { x: 1, y: 1 },
    north: { x: 1, y: 0 },
    east: { x: 2, y: 1 },
    south: { x: 1, y: 2 },
    west: { x: 0, y: 1 },
  };
  const metroLines: MetroLine[] = [];
  for (const [lineIndex, direction] of directions.entries()) {
    const id = `metro-${String(lineIndex + 1).padStart(4, "0")}`;
    metroLines.push({
      id,
      name: id,
      color: DENSE_HUB_CUE_COLORS[lineIndex]!,
      stationIds: ["hub", direction],
      vehicleIds: [],
      active: true,
      pattern: "loop",
      revision: 1,
      legs: [
        routeLeg(
          "hub",
          direction,
          "connected",
          hubTrackPath(positions.hub, positions[direction]),
        ),
      ],
      pathBroken: false,
      targetHeadwaySeconds: null,
      serviceMetrics: null,
    });
  }
  return {
    ...base,
    transit: {
      ...base.transit,
      stops: [],
      stations: Object.entries(positions).map(([id, position]) => ({
        id,
        position,
        status: "present" as const,
        platforms: [],
      })),
      routes: [],
      metroLines,
    },
  };
}

function oneTileRoadPath(fromX: number, toX: number): TransitPath {
  const direction = Math.sign(toX - fromX) === 1 ? "east" : "west";
  return {
    kind: "road",
    totalTravelSeconds: 1,
    steps: [
      {
        position: { x: fromX, y: 1 },
        enteringHeading: direction,
        leavingHeading: direction,
        movement: "straight",
        geometry: {
          kind: "line",
          from: { x: fromX, y: 1 },
          to: { x: toX, y: 1 },
        },
        travelSeconds: 1,
      },
    ],
  };
}

/** Three physical stops in a row. Westbound and eastbound legs meet at the
 *  middle stop, while a through route crosses it; each side corridor is shared,
 *  so same-side cue centers coincide without cross-corridor collision
 *  resolution. Westbound routes are created first, then eastbound routes, then
 *  the through route — matching the deterministic id ordering the corridor
 *  allocator sees. */
function mixedCorridorState(
  westboundRouteCount = 1,
  eastboundRouteCount = 1,
): GameState {
  const base = createTestGameState();
  const westboundPath = oneTileRoadPath(1, 0);
  const westToMiddlePath = oneTileRoadPath(0, 1);
  const eastPath = oneTileRoadPath(1, 2);
  const routeBase = {
    vehicleIds: [],
    active: true,
    pattern: "loop" as const,
    revision: 1,
    pathBroken: false,
    targetHeadwaySeconds: null,
    serviceMetrics: null,
  };
  const route = (
    id: string,
    color: string,
    stopIds: string[],
    legs: RouteLegPath[],
  ) => ({
    ...routeBase,
    id,
    name: id,
    color,
    stopIds,
    legs,
  });
  const routes: Route[] = [];
  const addRoute = (stopIds: string[], legs: RouteLegPath[]): void => {
    const index = routes.length;
    routes.push(
      route(`route-00${index + 1}`, MIXED_CUE_COLORS[index]!, stopIds, legs),
    );
  };
  for (let index = 0; index < westboundRouteCount; index += 1) {
    addRoute(
      ["middle", "west"],
      [routeLeg("middle", "west", "connected", westboundPath)],
    );
  }
  for (let index = 0; index < eastboundRouteCount; index += 1) {
    addRoute(
      ["middle", "east"],
      [routeLeg("middle", "east", "connected", eastPath)],
    );
  }
  addRoute(
    ["west", "middle", "east"],
    [
      routeLeg("west", "middle", "connected", westToMiddlePath),
      routeLeg("middle", "east", "connected", eastPath),
    ],
  );
  return {
    ...base,
    transit: {
      ...base.transit,
      stops: [
        { id: "west", x: 0 },
        { id: "middle", x: 1 },
        { id: "east", x: 2 },
      ].map(({ id, x }) => ({
        id,
        kind: "busStop" as const,
        status: "present" as const,
        position: { x, y: 1 },
        platforms: [],
      })),
      routes,
    },
  };
}

function emptyLineDraft() {
  return { ...createDraft("bus", 1) };
}

/** Curved corner step (1,1) -> control (3,1) -> (3,3); stops sit on the
 *  curve endpoints so no endpoint connectors muddy the strip. */
function cornerPath(): TransitPath {
  return {
    kind: "road",
    steps: [
      {
        position: { x: 1, y: 1 },
        enteringHeading: "east",
        leavingHeading: "south",
        movement: "rightTurn",
        geometry: {
          kind: "quadraticBezier",
          from: { x: 1, y: 1 },
          control: { x: 3, y: 1 },
          to: { x: 3, y: 3 },
        },
        travelSeconds: 4,
      },
    ],
    totalTravelSeconds: 4,
  };
}

function pixelCorner(): PathGeometry {
  return {
    kind: "quadraticBezier",
    from: { x: 48, y: 48 },
    control: { x: 112, y: 48 },
    to: { x: 112, y: 112 },
  };
}

function cornerJointPath(): TransitPath {
  return {
    kind: "road",
    steps: [
      {
        position: { x: 1, y: 1 },
        enteringHeading: "east",
        leavingHeading: "east",
        movement: "straight",
        geometry: { kind: "line", from: { x: 1, y: 1 }, to: { x: 2, y: 1 } },
        travelSeconds: 1.25,
      },
      {
        position: { x: 2, y: 1 },
        enteringHeading: "east",
        leavingHeading: "south",
        movement: "rightTurn",
        geometry: { kind: "line", from: { x: 2, y: 1 }, to: { x: 2, y: 2 } },
        travelSeconds: 1.75,
      },
    ],
    totalTravelSeconds: 3,
  };
}

function straightJointPath(): TransitPath {
  return {
    kind: "road",
    steps: [
      {
        position: { x: 1, y: 1 },
        enteringHeading: "east",
        leavingHeading: "east",
        movement: "straight",
        geometry: { kind: "line", from: { x: 1, y: 1 }, to: { x: 2, y: 1 } },
        travelSeconds: 1.25,
      },
      {
        position: { x: 2, y: 1 },
        enteringHeading: "east",
        leavingHeading: "east",
        movement: "straight",
        geometry: { kind: "line", from: { x: 2, y: 1 }, to: { x: 3, y: 1 } },
        travelSeconds: 1.25,
      },
    ],
    totalTravelSeconds: 2.5,
  };
}

/** Render-only roundabout-style arc: quarter circle around (2,2), r=1. */
function arcPath(): TransitPath {
  return {
    kind: "road",
    steps: [
      {
        position: { x: 2, y: 2 },
        enteringHeading: "east",
        leavingHeading: "south",
        movement: "rightTurn",
        geometry: {
          kind: "arc",
          center: { x: 2, y: 2 },
          radius: 1,
          startRadians: 0,
          sweepRadians: Math.PI / 2,
        },
        travelSeconds: 4,
      },
    ],
    totalTravelSeconds: 4,
  };
}

function pixelArc(): PathGeometry {
  return {
    kind: "arc",
    center: { x: 80, y: 80 },
    radius: 32,
    startRadians: 0,
    sweepRadians: Math.PI / 2,
  };
}

describe("buildTransitBatch route style key", () => {
  it("encodes scene revision, selected route, edited route, and underground view", () => {
    const state = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const base = buildTransitBatch(state, createUiState(), 7);
    expect(base.routeStyleKey).toBe("routes:7:-:-:n");

    expect(
      buildTransitBatch(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        7,
      ).routeStyleKey,
    ).toBe("routes:7:route-001:-:n");

    expect(
      buildTransitBatch(
        state,
        {
          ...createUiState(),
          activeTool: "track",
          selectedRouteId: "route-001",
        },
        7,
      ).routeStyleKey,
    ).toBe("routes:7:route-001:-:u");

    const editing = {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        source: {
          kind: "edit" as const,
          routeId: "route-001",
          expectedRevision: 1,
        },
      },
    };
    expect(buildTransitBatch(state, editing, 7).routeStyleKey).toBe(
      "routes:7:-:route-001:n",
    );
    expect(
      buildTransitBatch(state, { ...editing, selectedRouteId: "route-001" }, 8)
        .routeStyleKey,
    ).toBe("routes:8:route-001:route-001:n");
  });
});

describe("buildTransitBatch committed legs", () => {
  it("draws bus legs at width 5 with the route color", () => {
    const state = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // Pixel path (48,48) -> (176,48); width 5 puts corners at y 45.5/50.5.
    expect(hasVertexNear(vertices, "#e04f39", 48, 45.5)).toBe(true);
    expect(hasVertexNear(vertices, "#e04f39", 176, 50.5)).toBe(true);
    expect(hasVertexNear(vertices, "#e04f39", 48, 43.5)).toBe(false);
  });

  it("draws metro legs at width 8 with the line color", () => {
    const base = createTestGameState();
    const trackPath: TransitPath = {
      kind: "track",
      steps: [
        {
          position: { x: 1, y: 1 },
          heading: "east",
          geometry: { kind: "line", from: { x: 1, y: 1 }, to: { x: 5, y: 1 } },
          travelSeconds: 2,
        },
      ],
      totalTravelSeconds: 2,
    };
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stations: [
          {
            id: "station-a",
            status: "present" as const,
            position: { x: 1, y: 1 },
            platforms: [],
          },
        ],
        metroLines: [
          {
            id: "metro-001",
            name: "Metro 1",
            color: "#3355aa",
            stationIds: ["station-a"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [routeLeg("station-a", "station-a", "connected", trackPath)],
            pathBroken: false,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    const normal = buildTransitBatch(state, createUiState(), 1).vertices;
    expect(alphasOfColor(normal, "#3355aa")).toHaveLength(1);
    expect(alphasOfColor(normal, "#3355aa")[0]).toBeCloseTo(
      UNRELATED_ROUTE_OPACITY,
      5,
    );

    const { vertices } = buildTransitBatch(
      state,
      { ...createUiState(), activeTool: "track" },
      1,
    );
    expect(hasVertexNear(vertices, "#3355aa", 48, 44)).toBe(true);
    expect(hasVertexNear(vertices, "#3355aa", 176, 52)).toBe(true);
  });

  it("offsets shared corridors per route", () => {
    const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const route = { ...base.transit.routes[0] };
    const state = {
      ...base,
      transit: {
        ...base.transit,
        routes: [
          { ...route, id: "route-0002", color: "#222222" },
          { ...route, id: "route-0001", color: "#111111" },
        ],
      },
    };
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // Sorted ids get offsets -2px and +2px around the shared corridor at
    // y=48: strokes land on y 46 and 50.
    expect(hasVertexNear(vertices, "#111111", 48, 43.5)).toBe(true);
    expect(hasVertexNear(vertices, "#222222", 48, 47.5)).toBe(true);
  });

  it("draws last-valid geometry dotted and current geometry solid", () => {
    const state = stateWithLegs([
      routeLeg("a", "b", "networkDisconnected", linePath()),
    ]);
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // The 128px path with dash [6,5] starts a new dash quad every 11px,
    // leaving gaps the solid stroke would not have.
    const xs = new Set(verticesOfColor(vertices, "#e04f39").map(([x]) => x));
    expect(xs.has(48)).toBe(true);
    expect(xs.has(54)).toBe(true); // end of the first dash
    expect(xs.has(59)).toBe(true); // start of the second dash, after a gap
  });

  it("dashes a broken leg's curved corner step with on/off gaps", () => {
    const state = stateWithLegs(
      [routeLeg("a", "b", "networkDisconnected", cornerPath())],
      [
        { x: 1, y: 1 },
        { x: 3, y: 3 },
      ],
    );
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // A solid strip covers the whole centerline; dash [6,5] leaves gaps.
    const covered = coveredStripFraction(vertices, "#e04f39", pixelCorner());
    expect(covered).toBeGreaterThan(0.3);
    expect(covered).toBeLessThan(0.95);
  });

  it("dashes a broken leg's arc step with on/off gaps", () => {
    const state = stateWithLegs(
      [routeLeg("a", "b", "networkDisconnected", arcPath())],
      [
        { x: 1, y: 1 },
        { x: 1, y: 3 },
      ],
    );
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    const covered = coveredStripFraction(vertices, "#e04f39", pixelArc());
    expect(covered).toBeGreaterThan(0.3);
    expect(covered).toBeLessThan(0.95);
  });

  it("draws a connected curved leg solid, with no endpoint connectors", () => {
    // Stops sit exactly on the curve endpoints, so both connector calls
    // take the sameTripPosition early return.
    const state = stateWithLegs(
      [routeLeg("a", "b", "connected", cornerPath())],
      [
        { x: 1, y: 1 },
        { x: 3, y: 3 },
      ],
    );
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    const covered = coveredStripFraction(vertices, "#e04f39", pixelCorner());
    expect(covered).toBeGreaterThan(0.95);
  });

  it("fills the butt-cap notch where two solid steps turn at a shared tile", () => {
    const state = stateWithLegs(
      [routeLeg("a", "b", "connected", cornerJointPath())],
      [
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ],
    );
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    expect(hasVertexNear(vertices, "#e04f39", 80, 48)).toBe(true);
    expect(hasVertexNear(vertices, "#e04f39", 80, 45.5)).toBe(true);
    expect(hasVertexNear(vertices, "#e04f39", 82.5, 48)).toBe(true);
    // Bevel triangle fills the outer notch without overlapping the inner corner
    const rim = (5 / 2) * Math.SQRT1_2;
    expect(hasVertexNear(vertices, "#e04f39", 80 - rim, 48 + rim)).toBe(false);
  });

  it("does not fill a collinear joint between solid steps", () => {
    const state = stateWithLegs(
      [routeLeg("a", "b", "connected", straightJointPath())],
      [
        { x: 1, y: 1 },
        { x: 3, y: 1 },
      ],
    );
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    expect(hasVertexNear(vertices, "#e04f39", 80, 48)).toBe(false);
  });

  it("fills the corner notch across legs meeting at a stop", () => {
    const leg1Path: TransitPath = {
      kind: "road",
      steps: [
        {
          position: { x: 1, y: 1 },
          enteringHeading: "east",
          leavingHeading: "east",
          movement: "straight",
          geometry: { kind: "line", from: { x: 1, y: 1 }, to: { x: 2, y: 1 } },
          travelSeconds: 1.25,
        },
      ],
      totalTravelSeconds: 1.25,
    };
    const leg2Path: TransitPath = {
      kind: "road",
      steps: [
        {
          position: { x: 2, y: 1 },
          enteringHeading: "east",
          leavingHeading: "south",
          movement: "rightTurn",
          geometry: { kind: "line", from: { x: 2, y: 1 }, to: { x: 2, y: 2 } },
          travelSeconds: 1.75,
        },
      ],
      totalTravelSeconds: 1.75,
    };
    const state = stateWithLegs(
      [
        routeLeg("a", "b", "connected", leg1Path),
        routeLeg("b", "c", "connected", leg2Path),
      ],
      [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
        { x: 2, y: 2 },
      ],
    );
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    const rows = verticesOfColor(vertices, "#e04f39");
    const corners = [
      [80, 48],
      [80, 45.5],
      [82.5, 48],
    ];
    expect(
      rows.some(
        (_, index) =>
          index % 3 === 0 &&
          corners.every(([x, y]) =>
            rows
              .slice(index, index + 3)
              .some(
                ([vx, vy]) =>
                  Math.abs(vx - x) < 0.01 && Math.abs(vy - y) < 0.01,
              ),
          ),
      ),
    ).toBe(true);
  });

  it("does not fill a corner within a dashed broken leg", () => {
    const state = stateWithLegs(
      [routeLeg("a", "b", "networkDisconnected", cornerJointPath())],
      [
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ],
    );
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    expect(hasVertexNear(vertices, "#e04f39", 80, 48)).toBe(false);
  });

  it("does not join solid legs across a pathless broken leg", () => {
    const path = cornerJointPath();
    if (path.kind !== "road") throw new Error("expected a road path");
    const first = { ...path, steps: [path.steps[0]] };
    const second = { ...path, steps: [path.steps[1]] };
    const state = stateWithLegs(
      [
        routeLeg("a", "b", "connected", first),
        routeLeg("b", "c", "networkDisconnected", null),
        routeLeg("c", "d", "connected", second),
      ],
      [
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ],
    );
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    expect(hasVertexNear(vertices, "#e04f39", 80, 48)).toBe(false);
  });

  it("emits no direction markers for a pathless failed leg", () => {
    const state = stateWithLegs([
      routeLeg("a", "b", "networkDisconnected", null),
    ]);
    const { vertices } = buildTransitBatch(
      state,
      { ...createUiState(), selectedRouteId: "route-001" },
      1,
    );

    // The emphasized leg still draws its dashed endpoint fallback…
    expect(hasVertexNear(vertices, "#e04f39", 48, 48, 3)).toBe(true);
    // …but with no current path there is no run to sample markers along.
    expect(markerCentersOf(vertices, "#e04f39")).toEqual([]);
  });

  it("uses a direct dotted fallback when no last-valid geometry exists", () => {
    const state = stateWithLegs([
      routeLeg("a", "b", "networkDisconnected", null),
    ]);
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // Direct line between stop centers (48,48) -> (80,48).
    expect(hasVertexNear(vertices, "#e04f39", 48, 48, 3)).toBe(true);
    expect(hasVertexNear(vertices, "#e04f39", 59, 48, 3)).toBe(true);
  });

  it("bridges off-road stops with endpoint connectors", () => {
    const base = createTestGameState();
    const path: TransitPath = {
      kind: "road",
      steps: [
        {
          position: { x: 2, y: 1 },
          enteringHeading: "east",
          leavingHeading: "east",
          movement: "straight",
          geometry: { kind: "line", from: { x: 2, y: 1 }, to: { x: 5, y: 1 } },
          travelSeconds: 3,
        },
      ],
      totalTravelSeconds: 3,
    };
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: [
          {
            id: "stop-a",
            kind: "busStop" as const,
            status: "present" as const,
            position: { x: 1, y: 1 },
            platforms: [],
          },
        ],
        routes: [
          {
            id: "route-001",
            name: "Route 1",
            color: "#e04f39",
            stopIds: ["stop-a"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [routeLeg("stop-a", "stop-a", "connected", path)],
            pathBroken: false,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // Connector from the off-road stop (48,48) to the path start (80,48).
    expect(hasVertexNear(vertices, "#e04f39", 48, 45.5)).toBe(true);
    expect(hasVertexNear(vertices, "#e04f39", 80, 50.5)).toBe(true);
  });
});

describe("buildTransitBatch emphasis", () => {
  it("draws a white halo under emphasized routes", () => {
    const state = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const { vertices } = buildTransitBatch(
      state,
      { ...createUiState(), selectedRouteId: "route-001" },
      1,
    );

    // Halo width = 5 + 4; corners at y 48 ± 4.5. Halo color is #ffffffaa.
    expect(hasVertexNear(vertices, "#ffffffaa", 48, 43.5)).toBe(true);
    expect(hasVertexNear(vertices, "#ffffffaa", 176, 52.5)).toBe(true);
  });

  it("draws the halo under an edited but unselected route", () => {
    const state = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const editing = {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        source: {
          kind: "edit" as const,
          routeId: "route-001",
          expectedRevision: 1,
        },
      },
    };
    const { vertices } = buildTransitBatch(state, editing, 1);

    expect(hasVertexNear(vertices, "#ffffffaa", 48, 43.5)).toBe(true);
    expect(hasVertexNear(vertices, "#ffffffaa", 176, 52.5)).toBe(true);
  });

  it("dims unrelated routes with UNRELATED_ROUTE_OPACITY", () => {
    const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const route = { ...base.transit.routes[0] };
    const state = {
      ...base,
      transit: {
        ...base.transit,
        routes: [
          { ...route, id: "route-0002", color: "#222222" },
          { ...route, id: "route-0001", color: "#111111" },
        ],
      },
    };
    const { vertices } = buildTransitBatch(
      state,
      { ...createUiState(), selectedRouteId: "route-0002" },
      1,
    );

    expect(alphasOfColor(vertices, "#222222")).toEqual([1]);
    const dimmedAlphas = alphasOfColor(vertices, "#111111");
    expect(dimmedAlphas).toHaveLength(1);
    expect(dimmedAlphas[0]).toBeCloseTo(UNRELATED_ROUTE_OPACITY, 5);
  });
});

describe("buildTransitBatch selected-line markers", () => {
  /** Straight road run along one row, one step per leg. */
  function roadRun(
    from: { x: number; y: number },
    to: { x: number; y: number },
  ): TransitPath {
    const heading = to.x >= from.x ? "east" : "west";
    return {
      kind: "road",
      steps: [
        {
          position: from,
          enteringHeading: heading,
          leavingHeading: heading,
          movement: "straight",
          geometry: { kind: "line", from, to },
          travelSeconds: 8,
        },
      ],
      totalTravelSeconds: 8,
    };
  }

  it("marks the selected line sparsely: spacing, gates, and no broken or duplicate glyph", () => {
    // One itinerary: an 8-tile run mirrored by a same-centerline reverse
    // twin (deduped to one glyph), two consecutive individually too-short
    // legs that only emit once concatenated, a return run whose only sample
    // sits exactly one tile below an accepted marker (inclusive dedupe), a
    // broken leg whose last-valid geometry sits on a separate row beyond
    // every dedupe radius (no marker), then a resumed 5-tile run.
    const legs = [
      routeLeg(
        "a",
        "b",
        "connected",
        roadRun({ x: 1, y: 1 }, { x: 9, y: 1 }),
        "outbound",
      ),
      routeLeg(
        "b",
        "a",
        "connected",
        roadRun({ x: 9, y: 1 }, { x: 1, y: 1 }),
        "return",
      ),
      // 4 tiles and 2 tiles: neither leg samples alone; concatenated into
      // one 6-tile run their shared sample lands on the junction (8,1).
      routeLeg(
        "c",
        "d",
        "connected",
        roadRun({ x: 4, y: 1 }, { x: 8, y: 1 }),
        "outbound",
      ),
      routeLeg(
        "d",
        "e",
        "connected",
        roadRun({ x: 8, y: 1 }, { x: 10, y: 1 }),
        "outbound",
      ),
      // Direction change flushes the run; this return run's only candidate
      // (8,2) is exactly one tile below accepted (8,1), so the inclusive
      // dedupe skips it.
      routeLeg(
        "f",
        "g",
        "connected",
        roadRun({ x: 12, y: 2 }, { x: 4, y: 2 }),
        "return",
      ),
      // Broken leg with last-valid geometry on its own row y=6: its only
      // candidate (8,6) lies beyond the one-tile dedupe radius of every
      // accepted marker, so a regression that samples broken paths would
      // surface a fourth marker instead of being silently deduped.
      routeLeg(
        "g",
        "h",
        "networkDisconnected",
        roadRun({ x: 4, y: 6 }, { x: 12, y: 6 }),
        "outbound",
      ),
      routeLeg(
        "h",
        "i",
        "connected",
        roadRun({ x: 5, y: 3 }, { x: 10, y: 3 }),
        "outbound",
      ),
    ];
    const state = stateWithLegs(
      legs,
      [
        { x: 1, y: 1 },
        { x: 9, y: 1 },
        { x: 4, y: 1 },
        { x: 8, y: 1 },
        { x: 10, y: 1 },
        { x: 12, y: 2 },
        { x: 4, y: 2 },
        { x: 12, y: 2 },
        { x: 5, y: 3 },
      ],
      ["a", "b", "c", "d", "e", "f", "g", "h", "i"],
    );

    const selected = buildTransitBatch(
      state,
      { ...createUiState(), selectedRouteId: "route-001" },
      1,
    ).vertices;
    // Markers land at the 4-tile samples with run-end clearance: (5,1) from
    // the long run, (8,1) only via concatenation of the two short legs, and
    // (9,3) after the gap. The mirrored reverse twin's candidate lands on
    // the exact same (5,1) center and is deduped; the return run's (8,2)
    // candidate is exactly one tile from (8,1) and is deduped inclusively;
    // the broken leg's out-of-radius (8,6) last-valid candidate produces
    // none.
    const centers = markerCentersOf(selected, "#e04f39");
    expect(centers).toEqual([
      { x: 176, y: 48 },
      { x: 272, y: 48 },
      { x: 304, y: 112 },
    ]);
    for (let left = 0; left < centers.length; left += 1) {
      for (let right = left + 1; right < centers.length; right += 1) {
        expect(
          Math.hypot(
            centers[left]!.x - centers[right]!.x,
            centers[left]!.y - centers[right]!.y,
          ),
        ).toBeGreaterThanOrEqual(tileSize);
      }
    }

    // Unselected and edited-but-unselected lines carry no markers.
    const unselected = buildTransitBatch(state, createUiState(), 1).vertices;
    expect(markerCentersOf(unselected, "#e04f39")).toEqual([]);
    const editing = {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        source: {
          kind: "edit" as const,
          routeId: "route-001",
          expectedRevision: 1,
        },
      },
    };
    const edited = buildTransitBatch(state, editing, 1).vertices;
    expect(markerCentersOf(edited, "#e04f39")).toEqual([]);
  });
});

describe("buildTransitBatch nodes and cues", () => {
  it("emits untinted faces and route-tinted rims for present stops", () => {
    const state = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const { sprites } = buildTransitBatch(state, createUiState(), 1);
    const face = Array.from(sprites.slice(0, SPRITE_INSTANCE_FLOATS));
    const rim = Array.from(
      sprites.slice(SPRITE_INSTANCE_FLOATS, SPRITE_INSTANCE_FLOATS * 2),
    );
    expect(face.slice(0, 5)).toEqual([48, 48, 0, tileSize / 2, tileSize / 2]);
    expect(face[7]).toBe(TRANSIT_SPRITE_LAYERS.busStop);
    expect(face.slice(8, 12)).toEqual([1, 1, 1, 1]);
    expect(rim[7]).toBe(TRANSIT_SPRITE_LAYERS.busStopRing);
    expectMarkerTileExtent(rim);
    rim
      .slice(8, 12)
      .forEach((value, i) =>
        expect(value).toBeCloseTo(parseColor("#e04f39")[i], 5),
      );
  });

  it("draws unserved stop and station faces with their default rims", () => {
    const base = createTestGameState();
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: [
          {
            id: "stop-1",
            kind: "busStop" as const,
            status: "present" as const,
            position: { x: 2, y: 2 },
            platforms: [],
          },
        ],
        stations: [
          {
            id: "station-1",
            status: "present" as const,
            position: { x: 4, y: 2 },
            platforms: [],
          },
        ],
      },
    };
    const { sprites } = buildTransitBatch(state, createUiState(), 1);
    expect(sprites.length).toBe(4 * SPRITE_INSTANCE_FLOATS);
    const busFace = markerRow(sprites, 80, 80, TRANSIT_SPRITE_LAYERS.busStop);
    expect(busFace.slice(8, 12)).toEqual([1, 1, 1, 1]);
    expectMarkerTileExtent(busFace);
    const busRim = markerRow(
      sprites,
      80,
      80,
      TRANSIT_SPRITE_LAYERS.busStopRing,
    );
    expectTint(busRim, colors.bus);
    expectMarkerTileExtent(busRim);
    const metroFace = markerRow(
      sprites,
      144,
      80,
      TRANSIT_SPRITE_LAYERS.metroStation,
    );
    expect(metroFace.slice(8, 12)).toEqual([1, 1, 1, 1]);
    expectMarkerTileExtent(metroFace);
    const metroRim = markerRow(
      sprites,
      144,
      80,
      TRANSIT_SPRITE_LAYERS.metroStationRing,
    );
    expectTint(metroRim, colors.metro);
    expectMarkerTileExtent(metroRim);
  });

  it("rims served markers in the serving line's color", () => {
    const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stations: [
          {
            id: "station-1",
            status: "present" as const,
            position: { x: 4, y: 4 },
            platforms: [],
          },
        ],
        routes: [{ ...base.transit.routes[0], color: "#33cc77" }],
        metroLines: [
          {
            id: "metro-001",
            name: "Metro 1",
            color: "#3366cc",
            stationIds: ["station-1"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [],
            pathBroken: false,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    const { sprites } = buildTransitBatch(state, createUiState(), 1);
    expectTint(
      markerRow(sprites, 48, 48, TRANSIT_SPRITE_LAYERS.busStopRing),
      "#33cc77",
    );
    expectTint(
      markerRow(sprites, 144, 144, TRANSIT_SPRITE_LAYERS.metroStationRing),
      "#3366cc",
    );
    expect(
      markerRow(sprites, 144, 144, TRANSIT_SPRITE_LAYERS.metroStation).slice(
        8,
        12,
      ),
    ).toEqual([1, 1, 1, 1]);
  });

  it("dims unserved stops when a route is emphasized", () => {
    const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const state: GameState = {
      ...base,
      transit: {
        ...base.transit,
        stops: [
          ...base.transit.stops,
          {
            id: "stop-unserved",
            kind: "busStop",
            position: { x: 9, y: 9 },
            status: "present",
            platforms: [],
          },
        ],
      },
    };
    const { sprites } = buildTransitBatch(
      state,
      { ...createUiState(), selectedRouteId: "route-001" },
      1,
    );

    // Unserved stop at (9*32 + 16, 9*32 + 16) = (304, 304).
    // Its rim should be dimmed with UNRELATED_ROUTE_OPACITY.
    expectTint(
      markerRow(sprites, 304, 304, TRANSIT_SPRITE_LAYERS.busStopRing),
      colors.bus,
      UNRELATED_ROUTE_OPACITY,
    );
    expect(
      markerRow(sprites, 304, 304, TRANSIT_SPRITE_LAYERS.busStop).slice(8, 12),
    ).toEqual([1, 1, 1, 1]);
  });

  it("rims a shared marker with the emphasized serving line's color", () => {
    const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const route = base.transit.routes[0];
    const state = {
      ...base,
      transit: {
        ...base.transit,
        routes: [
          route,
          { ...route, id: "route-002", name: "Route 2", color: "#2f9e44" },
        ],
      },
    };

    const plain = buildTransitBatch(state, createUiState(), 1).sprites;
    expectTint(
      markerRow(plain, 48, 48, TRANSIT_SPRITE_LAYERS.busStopRing),
      "#e04f39",
    );

    const selected = buildTransitBatch(
      state,
      { ...createUiState(), selectedRouteId: "route-002" },
      1,
    ).sprites;
    expectTint(
      markerRow(selected, 48, 48, TRANSIT_SPRITE_LAYERS.busStopRing),
      "#2f9e44",
    );
  });

  it("updates rims for editing, recolor, deletion, tombstones and rebuilding", () => {
    const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const route = base.transit.routes[0]!;
    const state = {
      ...base,
      transit: {
        ...base.transit,
        routes: [route, { ...route, id: "route-002", color: "#2867b2" }],
      },
    };
    const editing = {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        source: {
          kind: "edit" as const,
          routeId: "route-002",
          expectedRevision: 1,
        },
      },
    };
    const edited = buildTransitBatch(state, editing, 1);
    expectTint(
      markerRow(edited.sprites, 48, 48, TRANSIT_SPRITE_LAYERS.busStopRing),
      "#2867b2",
    );
    expect(edited.routeStyleKey).not.toBe(
      buildTransitBatch(state, createUiState(), 1).routeStyleKey,
    );

    const recolored = {
      ...state,
      transit: {
        ...state.transit,
        routes: [route, { ...state.transit.routes[1]!, color: "#2e9e5b" }],
      },
    };
    const recoloredBatch = buildTransitBatch(recolored, editing, 2);
    expectTint(
      markerRow(
        recoloredBatch.sprites,
        48,
        48,
        TRANSIT_SPRITE_LAYERS.busStopRing,
      ),
      "#2e9e5b",
    );
    expect(recoloredBatch.routeStyleKey).not.toBe(edited.routeStyleKey);
    const deleted = {
      ...recolored,
      transit: { ...recolored.transit, routes: [] },
    };
    expectTint(
      markerRow(
        buildTransitBatch(deleted, createUiState(), 3).sprites,
        48,
        48,
        TRANSIT_SPRITE_LAYERS.busStopRing,
      ),
      colors.bus,
    );
    const missing = {
      ...recolored,
      transit: {
        ...recolored.transit,
        stops: recolored.transit.stops.map((stop) =>
          stop.id === "a" ? { ...stop, status: "missing" as const } : stop,
        ),
      },
    };
    expect(buildTransitBatch(missing, editing, 3).sprites.length).toBe(
      2 * SPRITE_INSTANCE_FLOATS,
    );
    expectTint(
      markerRow(
        buildTransitBatch(recolored, editing, 4).sprites,
        48,
        48,
        TRANSIT_SPRITE_LAYERS.busStopRing,
      ),
      "#2e9e5b",
    );
  });

  it("draws the passenger-to-road access indicator", () => {
    const base = createTestGameState();
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: [
          {
            id: "stop-access",
            kind: "busStop" as const,
            status: "present" as const,
            position: { x: 4, y: 4 },
            roadAccess: { roadPoint: { x: 4, y: 5 } },
            platforms: [],
          },
        ],
      },
    };
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // Indicator stroke (144,144) -> (144,176) plus arrowhead at the road end.
    expect(hasVertexNear(vertices, colors.hover, 143, 144)).toBe(true);
    expect(hasVertexNear(vertices, colors.hover, 144, 176)).toBe(true);
  });

  it("skips markers and access indicators for missing nodes", () => {
    const base = createTestGameState();
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: [
          {
            id: "stop-gone",
            kind: "busStop" as const,
            status: "missing" as const,
            position: { x: 6, y: 6 },
            roadAccess: { roadPoint: { x: 6, y: 7 } },
            platforms: [],
          },
        ],
        stations: [
          {
            id: "station-gone",
            status: "missing" as const,
            position: { x: 8, y: 8 },
            platforms: [],
          },
        ],
      },
    };
    const { vertices, sprites } = buildTransitBatch(state, createUiState(), 1);

    expect(verticesOfColor(vertices, colors.bus)).toEqual([]);
    expect(verticesOfColor(vertices, colors.metro)).toEqual([]);
    expect(sprites).toHaveLength(0);
    // The missing stop's roadAccess must not emit an indicator either.
    expect(verticesOfColor(vertices, colors.hover)).toEqual([]);
  });

  it("skips a zero-length stop access indicator", () => {
    const base = createTestGameState();
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: [
          {
            id: "stop-on-road",
            kind: "busStop" as const,
            status: "present" as const,
            position: { x: 4, y: 4 },
            // The stop sits on its access point: no arrow can be drawn.
            roadAccess: { roadPoint: { x: 4, y: 4 } },
            platforms: [],
          },
        ],
      },
    };
    const { vertices, sprites } = buildTransitBatch(state, createUiState(), 1);

    expect(verticesOfColor(vertices, colors.hover)).toEqual([]);
    // The stop marker itself still renders.
    expectTint(
      markerRow(sprites, 144, 144, TRANSIT_SPRITE_LAYERS.busStopRing),
      colors.bus,
    );
    expect(
      markerRow(sprites, 144, 144, TRANSIT_SPRITE_LAYERS.busStop).slice(8, 12),
    ).toEqual([1, 1, 1, 1]);
  });

  it("does not emit a displaced cue when the presented path is centered", () => {
    const state = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // Centered paths have no displaced node cue.
    expect(hasVertexNear(vertices, "#e04f39", 48, 48)).toBe(false);
  });

  it("positions displaced bus cues against the opaque sprite silhouette", () => {
    const state = sharedBusCorridorState(2);
    const { vertices, sprites } = buildTransitBatch(state, createUiState(), 1);

    // The opaque rim ends about 72 texels from center in a 192px image,
    // displayed one tile wide. Single cues on each side stay centered on
    // their corridor normal at the tile edge; each circle's center vertex
    // repeats once per segment, making the exact center count observable.
    const axisCue = tileSize / 2 - 3;
    const rimAxis = (72 * tileSize) / 192;
    expect(axisCue - 3).toBeLessThan(rimAxis);
    expect(axisCue + 3).toBeGreaterThan(rimAxis);
    expect(vertexCountNear(vertices, "#111111", 48, 48 - axisCue)).toBe(24);
    expect(vertexCountNear(vertices, "#222222", 48, 48 + axisCue)).toBe(24);
    // Neither the uncapped corridor rim+2 positions (±14) nor the old 14px
    // badge footprint positions (±7.25) are cue centers any longer.
    expect(vertexCountNear(vertices, "#111111", 48, 48 - 14)).toBe(0);
    expect(vertexCountNear(vertices, "#222222", 48, 48 + 14)).toBe(0);
    expect(vertexCountNear(vertices, "#111111", 48, 48 - 5.25 - 2)).toBe(0);
    expect(vertexCountNear(vertices, "#222222", 48, 48 + 5.25 + 2)).toBe(0);
    // There is also no stray cue at the raw ±2 world px corridor offset.
    expect(vertexCountNear(vertices, "#111111", 48, 48 - 2)).toBe(0);
    expect(vertexCountNear(vertices, "#222222", 48, 48 + 2)).toBe(0);
    expectSharedCueLayout(vertices, "bus", 2);
    expectTint(
      markerRow(sprites, 48, 48, TRANSIT_SPRITE_LAYERS.busStopRing),
      "#111111",
    );
    expect(
      markerRow(sprites, 48, 48, TRANSIT_SPRITE_LAYERS.busStop).slice(8, 12),
    ).toEqual([1, 1, 1, 1]);
  });

  it("separates westbound, eastbound, and through-route cues at one node", () => {
    const state = mixedCorridorState();
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    const centers = SHARED_CUE_COLORS.slice(0, 3).map((color) =>
      cueCenterInNode(vertices, color),
    );
    for (const [index, center] of centers.entries()) {
      const color = SHARED_CUE_COLORS[index]!;
      expectCueCircleInsideTile(vertices, color, center.x, center.y);
      expectCueVisiblyOutsideRim(center, "bus");
    }
    // The two directional local routes begin on the same corridor side and
    // would exactly coincide without cross-corridor resolution; the through
    // route occupies the opposite side in this deterministic id ordering.
    expect(centers[0]!.y).toBeLessThan(48);
    expect(centers[1]!.y).toBeLessThan(48);
    expect(centers[2]!.y).toBeGreaterThan(48);
    expectMinimumPairwiseDistance(centers, 6);
  });

  it("keeps fanned westbound, eastbound, and through cues separated", () => {
    const state = mixedCorridorState(3, 3);
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // Three westbound routes, three eastbound routes, and the through route
    // all have nonzero corridor slots here. The same-side fans therefore start
    // partially overlapping across the two independent corridor keys.
    const centers = MIXED_CUE_COLORS.map((color) =>
      cueCenterInNode(vertices, color),
    );
    for (const [index, center] of centers.entries()) {
      const color = MIXED_CUE_COLORS[index]!;
      expectCueCircleInsideTile(vertices, color, center.x, center.y);
      expectCueVisiblyOutsideRim(center, "bus");
    }
    expectMinimumPairwiseDistance(centers, 6);
  });

  it("keeps three-line shared bus cues attached inside the node tile", () => {
    const state = sharedBusCorridorState(3);
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    const axisCue = tileSize / 2 - 3;
    expect(vertexCountNear(vertices, "#111111", 48, 48 - axisCue)).toBe(24);
    expect(vertexCountNear(vertices, "#333333", 48, 48 + axisCue)).toBe(24);
    // The zero-offset middle route still emits no displaced cue, and the ±4px
    // outer offsets are not allowed to reappear at the old detached centers.
    expect(vertexCountNear(vertices, "#222222", 48, 48 - axisCue)).toBe(0);
    expect(vertexCountNear(vertices, "#222222", 48, 48 + axisCue)).toBe(0);
    expect(vertexCountNear(vertices, "#111111", 48, 48 - 16)).toBeLessThan(24);
    expect(vertexCountNear(vertices, "#333333", 48, 48 + 16)).toBeLessThan(24);
    expectSharedCueLayout(vertices, "bus", 3, [0, 2]);
  });

  it("fans four-line shared bus cues around the outside of the rim", () => {
    const state = sharedBusCorridorState(4);
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // Two cues share each side. They fan ±0.25 radians around that side's
    // normal; the y clamp is exactly at the radius-3 tile inset.
    const fanX = 3.3194449758734716;
    const edgeCue = tileSize / 2 - 3;
    expect(vertexCountNear(vertices, "#111111", 48 - fanX, 48 - edgeCue)).toBe(
      24,
    );
    expect(vertexCountNear(vertices, "#222222", 48 + fanX, 48 - edgeCue)).toBe(
      24,
    );
    expect(vertexCountNear(vertices, "#333333", 48 - fanX, 48 + edgeCue)).toBe(
      24,
    );
    expect(vertexCountNear(vertices, "#444444", 48 + fanX, 48 + edgeCue)).toBe(
      24,
    );
    // The rejected radial compression put same-side cues at ±9, hidden under
    // the opaque rim. Those positions must not reappear.
    expect(vertexCountNear(vertices, "#222222", 48, 48 - 9)).toBe(0);
    expect(vertexCountNear(vertices, "#333333", 48, 48 + 9)).toBe(0);
    expectSharedCueLayout(vertices, "bus", 4);
  });

  it("keeps fanned cues visible and separated on a diagonal corridor", () => {
    const diagonalPath: TransitPath = {
      kind: "road",
      totalTravelSeconds: 4,
      steps: [
        {
          position: { x: 1, y: 1 },
          enteringHeading: "east",
          leavingHeading: "east",
          movement: "straight",
          geometry: {
            kind: "line",
            from: { x: 1, y: 1 },
            to: { x: 2, y: 2 },
          },
          travelSeconds: 4,
        },
      ],
    };
    for (const [mode, base] of [
      ["bus", sharedBusCorridorState(4)],
      ["metro", sharedMetroCorridorState(4)],
    ] as const) {
      const state = {
        ...base,
        transit: {
          ...base.transit,
          routes: base.transit.routes.map((route) => ({
            ...route,
            legs: [routeLeg("a", "b", "connected", diagonalPath)],
          })),
          metroLines: base.transit.metroLines.map((line) => ({
            ...line,
            legs: [routeLeg("a", "b", "connected", diagonalPath)],
          })),
        },
      };
      const ui =
        mode === "metro"
          ? { ...createUiState(), activeTool: "track" as const }
          : createUiState();
      const { vertices } = buildTransitBatch(state, ui, 1);
      expectSharedCueLayout(vertices, mode, 4);
    }
  });

  it("positions displaced metro cues against the opaque station silhouette", () => {
    const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const trackPath: TransitPath = {
      kind: "track",
      totalTravelSeconds: 1,
      steps: [
        {
          position: { x: 1, y: 1 },
          heading: "east",
          travelSeconds: 1,
          geometry: { kind: "line", from: { x: 1, y: 1 }, to: { x: 2, y: 1 } },
        },
      ],
    };
    const state: GameState = {
      ...base,
      transit: {
        ...base.transit,
        stops: [],
        stations: base.transit.stops.map(({ id, position }) => ({
          id,
          position,
          status: "present",
          platforms: [],
        })),
        routes: [],
        metroLines: ["#111111", "#222222"].map((color, index) => ({
          id: `metro-000${index + 1}`,
          name: "Metro",
          color,
          stationIds: ["a", "b"],
          vehicleIds: [],
          active: true,
          pattern: "loop",
          revision: 1,
          legs: [routeLeg("a", "b", "connected", trackPath)],
          pathBroken: false,
          targetHeadwaySeconds: null,
          serviceMetrics: null,
        })),
      },
    };
    const metroUi = { ...createUiState(), activeTool: "track" as const };
    const { vertices } = buildTransitBatch(state, metroUi, 1);

    const axisCue = tileSize / 2 - 3;
    expect(vertexCountNear(vertices, "#111111", 48, 48 - axisCue)).toBe(24);
    expect(vertexCountNear(vertices, "#222222", 48, 48 + axisCue)).toBe(24);

    const diagonalPath: TransitPath = {
      kind: "track",
      totalTravelSeconds: 4,
      steps: [
        {
          position: { x: 1, y: 1 },
          heading: "east",
          travelSeconds: 4,
          geometry: {
            kind: "line",
            from: { x: 1, y: 1 },
            to: { x: 5, y: 5 },
          },
        },
      ],
    };
    const diagonal: GameState = {
      ...state,
      transit: {
        ...state.transit,
        stations: state.transit.stations.map((station, index) => ({
          ...station,
          position: { x: index + 1, y: index + 1 },
        })),
        metroLines: state.transit.metroLines.map((line) => ({
          ...line,
          legs: [routeLeg("a", "b", "connected", diagonalPath)],
        })),
      },
    };
    const diagonalVertices = buildTransitBatch(diagonal, metroUi, 1).vertices;
    const component = ((88 * tileSize) / 192 + 2) / Math.SQRT2;
    expect(
      vertexCountNear(
        diagonalVertices,
        "#111111",
        48 + component,
        48 - component,
      ),
    ).toBe(24);
    expect(
      vertexCountNear(
        diagonalVertices,
        "#222222",
        48 - component,
        48 + component,
      ),
    ).toBe(24);
    expectCueCircleInsideTile(
      diagonalVertices,
      "#111111",
      48 + component,
      48 - component,
    );
    expectCueCircleInsideTile(
      diagonalVertices,
      "#222222",
      48 - component,
      48 + component,
    );
  });

  it("keeps three-line shared metro cues attached inside the node tile", () => {
    const state = sharedMetroCorridorState(3);
    const { vertices } = buildTransitBatch(
      state,
      { ...createUiState(), activeTool: "track" },
      1,
    );

    const axisCue = tileSize / 2 - 3;
    expect(vertexCountNear(vertices, "#111111", 48, 48 - axisCue)).toBe(24);
    expect(vertexCountNear(vertices, "#333333", 48, 48 + axisCue)).toBe(24);
    expect(vertexCountNear(vertices, "#222222", 48, 48 - axisCue)).toBe(0);
    expect(vertexCountNear(vertices, "#222222", 48, 48 + axisCue)).toBe(0);
    expectSharedCueLayout(vertices, "metro", 3, [0, 2]);
  });

  it("fans four-line shared metro cues around the outside of the rim", () => {
    const state = sharedMetroCorridorState(4);
    const { vertices } = buildTransitBatch(
      state,
      { ...createUiState(), activeTool: "track" },
      1,
    );

    const fanX = 3.3194449758734716;
    const edgeCue = tileSize / 2 - 3;
    expect(vertexCountNear(vertices, "#111111", 48 - fanX, 48 - edgeCue)).toBe(
      24,
    );
    expect(vertexCountNear(vertices, "#222222", 48 + fanX, 48 - edgeCue)).toBe(
      24,
    );
    expect(vertexCountNear(vertices, "#333333", 48 - fanX, 48 + edgeCue)).toBe(
      24,
    );
    expect(vertexCountNear(vertices, "#444444", 48 + fanX, 48 + edgeCue)).toBe(
      24,
    );
    expect(vertexCountNear(vertices, "#222222", 48, 48 - 9)).toBe(0);
    expect(vertexCountNear(vertices, "#333333", 48, 48 + 9)).toBe(0);
    expectSharedCueLayout(vertices, "metro", 4);
  });

  it("keeps dense four-way metro hub cues on their intended sides", () => {
    const state = denseMetroHubState();
    const { vertices } = buildTransitBatch(
      state,
      { ...createUiState(), activeTool: "track" },
      1,
    );

    // The hub's vertical corridors fan east/west and its horizontal corridors
    // fan north/south. Negative corridor offsets come first in deterministic
    // line-id order; this fixture's creation order determines those ids.
    const expected = [
      ["#111111", "north"],
      ["#222222", "east"],
      ["#333333", "east"],
      ["#444444", "north"],
      ["#555555", "east"],
      ["#666666", "south"],
      ["#777777", "west"],
      ["#888888", "east"],
      ["#999999", "south"],
      ["#aaaaaa", "west"],
      ["#bbbbbb", "west"],
      ["#cccccc", "west"],
    ] as const;
    const centers = expected.map(([color, side]) => {
      const center = cueCenterInNode(vertices, color);
      expectCueCircleInsideTile(vertices, color, center.x, center.y);
      expectCueVisiblyOutsideRim(center, "metro");
      if (side === "north") expect(center.y, color).toBeLessThan(48);
      if (side === "south") expect(center.y, color).toBeGreaterThan(48);
      if (side === "east") expect(center.x, color).toBeGreaterThan(48);
      if (side === "west") expect(center.x, color).toBeLessThan(48);
      return center;
    });
    expect(centers).toHaveLength(12);

    // The old one-direction retry rotated the west-corridor south cue onto
    // the north edge 1.85px from the west-corridor north cue. Searching both
    // tangential directions finds this open negative-angle south-edge slot.
    expect(centers[8]!.x).toBeCloseTo(48 - 7.101932367969276, 5);
    expect(centers[8]!.y).toBeCloseTo(61, 5);
    expectMinimumPairwiseDistance(centers, 6);
  });

  it("retains the best checked same-side slot when dense-hub spacing runs out", () => {
    const state = denseMetroHubState([
      "north",
      "north",
      "east",
      "east",
      "south",
      "south",
      "south",
      "south",
      "south",
      "south",
      "west",
      "west",
    ]);
    const { vertices } = buildTransitBatch(state, createUiState(), 1);

    // In this contiguous creation order the center and corner-adjacent slots
    // leave no 6px position for the final south cue. The positive/negative
    // symmetric best checked positions are 5.117px from the centered cue;
    // deterministic positive-first order chooses the east one without leaving
    // the south side.
    const centered = cueCenterInNode(vertices, "#444444");
    const fallback = cueCenterInNode(vertices, "#cccccc");
    const bestCheckedSpacing = 5.117145487033226;
    expect(fallback.x).toBeCloseTo(48 + bestCheckedSpacing, 5);
    expect(fallback.y).toBeCloseTo(61, 5);
    expect(fallback.y).toBeGreaterThan(48);
    expect(
      Math.hypot(fallback.x - centered.x, fallback.y - centered.y),
    ).toBeCloseTo(bestCheckedSpacing, 5);
  });

  it("keeps station face and rim at full strength regardless of selection or view", () => {
    const base = createTestGameState();
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stations: [
          {
            id: "station-1",
            status: "present" as const,
            position: { x: 4, y: 4 },
            platforms: [],
          },
        ],
        metroLines: [
          {
            id: "metro-001",
            name: "Metro 1",
            color: "#3366cc",
            stationIds: ["station-1"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [],
            pathBroken: false,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    for (const ui of [
      createUiState(),
      { ...createUiState(), selectedRouteId: "route-unrelated" },
      { ...createUiState(), selectedRouteId: "metro-001" },
      {
        ...createUiState(),
        activeTool: "track" as const,
        selectedRouteId: "route-unrelated",
      },
    ]) {
      const { sprites } = buildTransitBatch(state, ui, 1);
      expect(sprites.length).toBe(2 * SPRITE_INSTANCE_FLOATS);
      expectTint(
        markerRow(sprites, 144, 144, TRANSIT_SPRITE_LAYERS.metroStationRing),
        "#3366cc",
        1,
      );
      expect(
        markerRow(sprites, 144, 144, TRANSIT_SPRITE_LAYERS.metroStation).slice(
          8,
          12,
        ),
      ).toEqual([1, 1, 1, 1]);
    }
  });

  it("fades selected bus line, stops, and cues and omits bus chrome while keeping metro full underground", () => {
    const busLineA: Route = {
      id: "route-001",
      name: "Bus 1",
      color: "#e04f39",
      stopIds: ["a", "b"],
      vehicleIds: [],
      active: true,
      pattern: "loop",
      revision: 1,
      legs: [routeLeg("a", "b", "connected", linePath())],
      pathBroken: false,
      targetHeadwaySeconds: null,
      serviceMetrics: null,
    };
    // Shared corridor creates displaced cues for both bus lines at stop a.
    const busLineB: Route = {
      ...busLineA,
      id: "route-002",
      name: "Bus 2",
      color: "#2f9e44",
    };
    const trackPath: TransitPath = {
      kind: "track",
      steps: [
        {
          position: { x: 1, y: 5 },
          heading: "east",
          geometry: { kind: "line", from: { x: 1, y: 5 }, to: { x: 5, y: 5 } },
          travelSeconds: 2,
        },
      ],
      totalTravelSeconds: 2,
    };
    const metroLineA: MetroLine = {
      id: "metro-001",
      name: "Metro 1",
      color: "#3355aa",
      stationIds: ["s1"],
      vehicleIds: [],
      active: true,
      pattern: "loop",
      revision: 1,
      legs: [routeLeg("s1", "s1", "connected", trackPath)],
      pathBroken: false,
      targetHeadwaySeconds: null,
      serviceMetrics: null,
    };
    const metroLineB: MetroLine = {
      ...metroLineA,
      id: "metro-002",
      name: "Metro 2",
      color: "#117733",
    };
    const base = createTestGameState();
    const state: GameState = {
      ...base,
      transit: {
        ...base.transit,
        stops: [
          {
            id: "a",
            kind: "busStop",
            status: "present",
            position: { x: 1, y: 1 },
            roadAccess: { roadPoint: { x: 1, y: 2 } },
            platforms: [],
          },
          {
            id: "b",
            kind: "busStop",
            status: "present",
            position: { x: 5, y: 1 },
            platforms: [],
          },
        ],
        stations: [
          {
            id: "s1",
            status: "present",
            position: { x: 1, y: 5 },
            platforms: [],
          },
          {
            id: "s-unserved",
            status: "present",
            position: { x: 9, y: 5 },
            platforms: [],
          },
        ],
        routes: [busLineA, busLineB],
        metroLines: [metroLineA, metroLineB],
      },
    };

    // Underground with bus line selected: mode overrides selectedRouteId for buses.
    const busSelected = buildTransitBatch(
      state,
      { ...createUiState(), activeTool: "track", selectedRouteId: "route-001" },
      1,
    );
    // Bus line and cue alphas are both UNDERGROUND_BUS_OPACITY (no alpha 1).
    expect(alphasOfColor(busSelected.vertices, "#e04f39")).toEqual([
      UNDERGROUND_BUS_OPACITY,
    ]);
    expect(alphasOfColor(busSelected.vertices, "#2f9e44")).toEqual([
      UNDERGROUND_BUS_OPACITY,
    ]);
    // Bus halo (#ffffffaa), direction marker ring (#ffffff), and stop access arrow (#111820) are omitted.
    expect(verticesOfColor(busSelected.vertices, "#ffffffaa")).toHaveLength(0);
    expect(verticesOfColor(busSelected.vertices, "#ffffff")).toHaveLength(0);
    expect(verticesOfColor(busSelected.vertices, colors.hover)).toHaveLength(0);
    // Bus stop face AND ring are both faded to UNDERGROUND_BUS_OPACITY.
    expectTint(
      markerRow(busSelected.sprites, 48, 48, TRANSIT_SPRITE_LAYERS.busStop),
      "#ffffff",
      UNDERGROUND_BUS_OPACITY,
    );
    expectTint(
      markerRow(busSelected.sprites, 48, 48, TRANSIT_SPRITE_LAYERS.busStopRing),
      "#e04f39",
      UNDERGROUND_BUS_OPACITY,
    );
    // Both metro lines and both stations (served & unserved, face & ring) stay full strength.
    expect(alphasOfColor(busSelected.vertices, "#3355aa")).toEqual([1]);
    expect(alphasOfColor(busSelected.vertices, "#117733")).toEqual([1]);
    expectTint(
      markerRow(
        busSelected.sprites,
        48,
        176,
        TRANSIT_SPRITE_LAYERS.metroStationRing,
      ),
      "#3355aa",
      1,
    );
    expectTint(
      markerRow(
        busSelected.sprites,
        304,
        176,
        TRANSIT_SPRITE_LAYERS.metroStationRing,
      ),
      colors.metro,
      1,
    );

    // Underground with metro-001 selected: metro-001 stands out (halo + full), metro-002 fades, buses stay very faint.
    const metroSelected = buildTransitBatch(
      state,
      { ...createUiState(), activeTool: "track", selectedRouteId: "metro-001" },
      1,
    );
    expect(alphasOfColor(metroSelected.vertices, "#3355aa")).toEqual([1]);
    expect(alphasOfColor(metroSelected.vertices, "#117733")[0]).toBeCloseTo(
      UNRELATED_ROUTE_OPACITY,
      5,
    );
    expect(
      verticesOfColor(metroSelected.vertices, "#ffffffaa").length,
    ).toBeGreaterThan(0);
    expect(alphasOfColor(metroSelected.vertices, "#e04f39")).toEqual([
      UNDERGROUND_BUS_OPACITY,
    ]);
    // Stations stay full strength even when another metro line is selected.
    expectTint(
      markerRow(
        metroSelected.sprites,
        304,
        176,
        TRANSIT_SPRITE_LAYERS.metroStationRing,
      ),
      colors.metro,
      1,
    );
  });
});

describe("buildTransitBatch draft stroke", () => {
  it("dashes curved draft steps", () => {
    const state = stateWithLegs(
      [routeLeg("a", "b", "connected", cornerPath())],
      [
        { x: 1, y: 1 },
        { x: 3, y: 3 },
      ],
    );
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        generation: 1,
        preview: {
          generation: 1,
          legs: [routeLeg("a", "b", "connected", cornerPath())],
          totalTravelSeconds: 4,
          turnSummary: {
            straight: 0,
            rightTurn: 0,
            leftTurn: 0,
            uTurn: 0,
            roundaboutEntry: 0,
          },
          missingWaypointIds: [],
          warnings: [],
          rejection: null,
          initialFleet: null,
        },
      },
    };
    const vertices = draftLegVertices(state, ui);

    // Draft dash [6,6]: half the centerline is covered, with gaps.
    const covered = coveredStripFraction(vertices, "#f4d35e", pixelCorner());
    expect(covered).toBeGreaterThan(0.3);
    expect(covered).toBeLessThan(0.95);
  });

  it("emits nothing when the matching preview carries no legs", () => {
    const state = stateWithLegs([]);
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        generation: 1,
        preview: {
          generation: 1,
          legs: [],
          totalTravelSeconds: 0,
          turnSummary: {
            straight: 0,
            rightTurn: 0,
            leftTurn: 0,
            uTurn: 0,
            roundaboutEntry: 0,
          },
          missingWaypointIds: [],
          warnings: [],
          rejection: null,
          initialFleet: null,
        },
      },
    };

    expect(draftLegVertices(state, ui)).toHaveLength(0);
  });

  it("dashes a draft leg endpoint-to-endpoint when it has no path", () => {
    const state = stateWithLegs([]);
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        waypointIds: ["a", "b"],
        generation: 1,
        preview: {
          generation: 1,
          legs: [routeLeg("a", "b", "networkDisconnected", null)],
          totalTravelSeconds: 0,
          turnSummary: {
            straight: 0,
            rightTurn: 0,
            leftTurn: 0,
            uTurn: 0,
            roundaboutEntry: 0,
          },
          missingWaypointIds: [],
          warnings: [],
          rejection: null,
          initialFleet: null,
        },
      },
    };
    const vertices = draftLegVertices(state, ui);

    // Direct dashed connector between stop centers (48,48) -> (80,48).
    expect(hasVertexNear(vertices, "#f4d35e", 48, 48, 3)).toBe(true);
    expect(hasVertexNear(vertices, "#f4d35e", 59, 48, 3)).toBe(true);
  });

  it("draws an edit-source draft in the edited route's corridor slot", () => {
    // Two routes share the (1,1)->(5,1) corridor at -2/+2 px offsets.
    const base = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const route = { ...base.transit.routes[0] };
    const state = {
      ...base,
      transit: {
        ...base.transit,
        routes: [
          { ...route, id: "route-0002", color: "#222222" },
          { ...route, id: "route-0001", color: "#111111" },
        ],
      },
    };
    const previewLegs = [routeLeg("a", "b", "connected", linePath())];
    const draftPreview = {
      generation: 1,
      legs: previewLegs,
      totalTravelSeconds: 4,
      turnSummary: {
        straight: 0,
        rightTurn: 0,
        leftTurn: 0,
        uTurn: 0,
        roundaboutEntry: 0,
      },
      missingWaypointIds: [],
      warnings: [],
      rejection: null,
      initialFleet: null,
    };

    // A new draft has no corridor slot: drawn centered on the corridor.
    const fresh = draftLegVertices(state, {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        waypointIds: ["a", "b"],
        generation: 1,
        preview: draftPreview,
      },
    });
    expect(hasVertexNear(fresh, "#f4d35e", 48, 46.5, 0.01)).toBe(true);

    // Editing route-0002 inherits its +2px corridor offset -> centerline 50.
    const editing = draftLegVertices(state, {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        source: {
          kind: "edit" as const,
          routeId: "route-0002",
          expectedRevision: 1,
        },
        waypointIds: ["a", "b"],
        generation: 1,
        preview: draftPreview,
      },
    });
    expect(hasVertexNear(editing, "#f4d35e", 48, 48.5, 0.01)).toBe(true);
    expect(hasVertexNear(editing, "#f4d35e", 48, 46.5, 0.01)).toBe(false);
  });
});

describe("buildTransitBatch scope", () => {
  it("emits no draft geometry — drafts belong to the routeDraft range", () => {
    const state = stateWithLegs([routeLeg("a", "b", "connected", linePath())]);
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...emptyLineDraft(),
        generation: 1,
        preview: {
          generation: 1,
          legs: state.transit.routes[0].legs,
          totalTravelSeconds: 1,
          turnSummary: {
            straight: 0,
            rightTurn: 0,
            leftTurn: 0,
            uTurn: 0,
            roundaboutEntry: 0,
          },
          missingWaypointIds: [],
          warnings: [],
          rejection: null,
          initialFleet: null,
        },
      },
    };
    const { vertices } = buildTransitBatch(state, ui, 1);

    expect(verticesOfColor(vertices, "#f4d35e")).toEqual([]);
  });
});
