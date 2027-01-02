import { describe, expect, it, vi } from "vitest";
import type {
  GameState,
  RouteLegPath,
  Tile,
  TransitPath,
  WaitingLocationView,
} from "../../src/domain/types";
import { buildOverlayRanges } from "../../src/render/webgpu/overlayBatch";
import { buildMapBatch, terrainFillAt } from "../../src/render/webgpu/mapBatch";
import {
  SOLID_VERTEX_FLOATS,
  parseColor,
} from "../../src/render/webgpu/primitives";
import {
  CROWDING_FULL_ALPHA,
  CROWDING_HALF_ALPHA,
} from "../../src/render/overlayAlpha";
import { colors } from "../../src/render/colors";
import { getBuildingFootprint } from "../../src/domain/catalog/buildings";
import { createUiState } from "../../src/ui/uiState";
import { createDraft } from "../../src/ui/routeDraft";
import { createTestGameState } from "../helpers/gameState";
import {
  withAreas,
  withRoads,
  withRoadSpecs,
  withTracks,
  type RoadSpec,
} from "../helpers/mapFixtures";
import {
  coveredStripFraction,
  coversPoint,
  coversRgba,
  topmostCover,
} from "../helpers/vertexCoverage";

const EPSILON = 1e-4;

function rowsOf(data: Float32Array): number[][] {
  const rows: number[][] = [];
  for (let offset = 0; offset < data.length; offset += SOLID_VERTEX_FLOATS) {
    rows.push(Array.from(data.slice(offset, offset + SOLID_VERTEX_FLOATS)));
  }
  return rows;
}

function hasVertexNear(
  data: Float32Array,
  css: string,
  x: number,
  y: number,
  tolerance = 0.01,
): boolean {
  const expected = Array.from(parseColor(css));
  return rowsOf(data).some(
    ([vx, vy, r, g, b, a]) =>
      Math.abs(vx - x) < tolerance &&
      Math.abs(vy - y) < tolerance &&
      [r, g, b, a].every((value, index) => {
        if (index === 3) return true; // alpha asserted separately
        return Math.abs(value - expected[index]) < EPSILON;
      }),
  );
}

function alphaAt(
  data: Float32Array,
  css: string,
  x: number,
  y: number,
): number {
  const expected = Array.from(parseColor(css));
  const row = rowsOf(data).find(
    ([vx, vy, r, g, b]) =>
      Math.abs(vx - x) < 0.01 &&
      Math.abs(vy - y) < 0.01 &&
      [r, g, b].every(
        (value, index) => Math.abs(value - expected[index]) < EPSILON,
      ),
  );
  expect(row).toBeDefined();
  return row![5];
}

function verticesOfColor(data: Float32Array, css: string): number[][] {
  const expected = Array.from(parseColor(css));
  return rowsOf(data).filter((row) =>
    [0, 1, 2, 3].every(
      (index) => Math.abs(row[index + 2]! - expected[index]!) < EPSILON,
    ),
  );
}

function hasVertexNearRgba(
  data: Float32Array,
  rgba: readonly number[],
  x: number,
  y: number,
): boolean {
  return rowsOf(data).some(
    ([vx, vy, r, g, b, a]) =>
      Math.abs(vx - x) < 0.01 &&
      Math.abs(vy - y) < 0.01 &&
      [r, g, b, a].every(
        (value, index) => Math.abs(value - rgba[index]!) < EPSILON,
      ),
  );
}

/** Counts whole-board `state.map.tiles` scans made by one overlay build. */
function withCountedTiles(state: GameState): {
  state: GameState;
  count: () => number;
} {
  let count = 0;
  const tiles = new Proxy(state.map.tiles, {
    get(target, property, receiver) {
      if (property === Symbol.iterator) {
        return function* () {
          count += 1;
          yield* target;
        };
      }
      if (property === "map") {
        return (
          callback: (tile: Tile, index: number, array: Tile[]) => unknown,
        ) => {
          count += 1;
          return target.map(callback);
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
  return {
    state: { ...state, map: { ...state.map, tiles } },
    count: () => count,
  };
}

function presentStop(id: string, position: { x: number; y: number }) {
  return {
    id,
    kind: "busStop" as const,
    status: "present" as const,
    position,
    platforms: [{ id: `${id}-p0`, label: "A", capacity: 50, routeIds: [] }],
  };
}

function routeLeg(
  fromWaypointId: string,
  toWaypointId: string,
  status: RouteLegPath["status"],
  lastValidPath: TransitPath | null,
): RouteLegPath {
  return {
    fromWaypointId,
    toWaypointId,
    direction: "loop",
    kind: "service",
    status,
    currentPath: null,
    lastValidPath,
    estimatedSeconds: null,
    failureReason: null,
  };
}

function straightPath(): TransitPath {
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

function withStops(
  state: GameState,
  stops: GameState["transit"]["stops"],
): GameState {
  return { ...state, transit: { ...state.transit, stops } };
}

describe("buildOverlayRanges shape", () => {
  it("exposes four dynamic triangle ranges including the pre-sprite patch", () => {
    const ranges = buildOverlayRanges(createTestGameState(), createUiState());
    expect(Object.keys(ranges).sort()).toEqual([
      "overVehicles",
      "routeDraft",
      "underRoutes",
      "underSprites",
    ]);
    for (const vertices of Object.values(ranges)) {
      expect(vertices).toBeInstanceOf(Float32Array);
    }
  });
});

describe("buildOverlayRanges data overlays", () => {
  it("fills exact five-tile stop and nine-tile station coverage squares", () => {
    const stopState = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 3, y: 3 }),
    ]);
    const { underRoutes: stopCoverage } = buildOverlayRanges(stopState, {
      ...createUiState(),
      activeOverlay: "coverage",
    });

    // Bus Stop radius 2: exactly 5x5 tiles, from (32,32) to (192,192).
    for (const [x, y] of [
      [32, 32],
      [192, 32],
      [32, 192],
      [192, 192],
    ]) {
      expect(hasVertexNear(stopCoverage, colors.coverage, x, y)).toBe(true);
    }
    expect(hasVertexNear(stopCoverage, colors.coverage, 224, 192)).toBe(false);
    expect(alphaAt(stopCoverage, colors.coverage, 32, 32)).toBeCloseTo(
      parseColor(colors.coverage)[3],
      5,
    );

    const stationBase = createTestGameState();
    const stationState = {
      ...stationBase,
      transit: {
        ...stationBase.transit,
        stations: [
          {
            id: "station-1",
            status: "present" as const,
            position: { x: 8, y: 8 },
            platforms: [],
          },
        ],
      },
    };
    const { underRoutes: stationCoverage } = buildOverlayRanges(stationState, {
      ...createUiState(),
      activeOverlay: "coverage",
    });

    // Metro radius 4: exactly 9x9 tiles, from (128,128) to (416,416).
    for (const [x, y] of [
      [128, 128],
      [416, 128],
      [128, 416],
      [416, 416],
    ]) {
      expect(hasVertexNear(stationCoverage, colors.coverage, x, y)).toBe(true);
    }
    expect(hasVertexNear(stationCoverage, colors.coverage, 448, 416)).toBe(
      false,
    );
    expect(alphaAt(stationCoverage, colors.coverage, 128, 128)).toBeCloseTo(
      parseColor(colors.coverage)[3],
      5,
    );
  });

  it("saturates repeated demand into the fill alpha", () => {
    const state = {
      ...createTestGameState(),
      demandFlow: [
        { point: { x: 5, y: 5 }, count: 1 },
        { point: { x: 6, y: 5 }, count: 3 },
      ],
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeOverlay: "demand",
    });

    expect(alphaAt(underRoutes, colors.demand, 160, 160)).toBeCloseTo(0.24, 5);
    expect(alphaAt(underRoutes, colors.demand, 224, 160)).toBeCloseTo(
      1 - Math.pow(0.76, 3),
      4,
    );
  });

  it("paints a road as strongly as it is full", () => {
    const state = {
      ...createTestGameState(),
      trafficFlow: [{ point: { x: 5, y: 5 }, fullness: 0.5 }],
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeOverlay: "traffic",
    });

    expect(alphaAt(underRoutes, colors.traffic, 160, 160)).toBeCloseTo(
      0.24 * 0.5,
      5,
    );
  });

  it("fills crowded nodes by occupancy ratio", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 2, y: 2 }),
    ]);
    const crowdingUi = {
      ...createUiState(),
      activeOverlay: "crowding" as const,
    };

    const stateFull = {
      ...base,
      platformOccupancy: [{ platformId: "stop-1-p0", count: 50, capacity: 50 }],
    };
    const { underRoutes: full } = buildOverlayRanges(stateFull, crowdingUi);
    expect(alphaAt(full, colors.crowding, 64, 64)).toBeCloseTo(
      parseColor(colors.crowding)[3] * CROWDING_FULL_ALPHA,
      5,
    );

    const stateHalf = {
      ...base,
      platformOccupancy: [{ platformId: "stop-1-p0", count: 38, capacity: 50 }],
    };
    const { underRoutes: half } = buildOverlayRanges(stateHalf, crowdingUi);
    expect(alphaAt(half, colors.crowding, 64, 64)).toBeCloseTo(
      parseColor(colors.crowding)[3] * CROWDING_HALF_ALPHA,
      5,
    );
  });

  it("skips non-present stops and stations in the coverage overlay", () => {
    const base = withStops(createTestGameState(), [
      {
        id: "stop-gone",
        kind: "busStop" as const,
        status: "missing" as const,
        position: { x: 2, y: 2 },
        platforms: [],
      },
    ]);
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stations: [
          {
            id: "station-gone",
            status: "missing" as const,
            position: { x: 8, y: 2 },
            platforms: [],
          },
        ],
      },
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeOverlay: "coverage",
    });

    expect(underRoutes.length).toBe(0);
  });

  it("skips crowding fills below the threshold and for unmeasured platforms", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-low", { x: 2, y: 2 }),
      presentStop("stop-quiet", { x: 5, y: 2 }),
      presentStop("stop-silent", { x: 8, y: 2 }),
    ]);
    const state = {
      ...base,
      platformOccupancy: [
        // 40% occupancy: below the 0.5 cutoff -> no fill.
        { platformId: "stop-low-p0", count: 20, capacity: 50 },
        // Zero-capacity row contributes no ratio.
        { platformId: "stop-quiet-p0", count: 0, capacity: 0 },
        // stop-silent's platform has no occupancy row at all.
      ],
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeOverlay: "crowding",
    });

    expect(underRoutes.length).toBe(0);
  });
});

describe("buildOverlayRanges selected building", () => {
  // Arbitrary building (type is never inspected by the renderer): footprint
  // covers tiles (5,5) and (6,5) -> pixels x 160..224, y 160..192.
  function withSelectedBuilding(state: GameState): GameState {
    return {
      ...state,
      buildings: [
        {
          id: "building-1",
          type: "factory",
          origin: { x: 5, y: 5 },
          rotation: 0,
          occupiedTiles: [
            { x: 5, y: 5 },
            { x: 6, y: 5 },
          ],
          placedAt: 0,
        },
      ],
    };
  }

  it("outlines the selected building footprint in the demand color", () => {
    const state = withSelectedBuilding(createTestGameState());
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      selectedId: "5,5",
    });

    // strokeTile insets tile (5,5) to (162,162)..(190,190); its top edge
    // quad has vertices at y = 162 ± 1.
    expect(hasVertexNear(underRoutes, colors.demand, 162, 161)).toBe(true);
    // Tile (6,5) insets to (194,162)..(222,190).
    expect(hasVertexNear(underRoutes, colors.demand, 194, 161)).toBe(true);
  });

  it("fills demand rows inside the selected footprint when the overlay is off", () => {
    const state = {
      ...withSelectedBuilding(createTestGameState()),
      demandFlow: [{ point: { x: 5, y: 5 }, count: 1 }],
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      selectedId: "5,5",
    });

    // demandAlpha(1) = 0.24.
    expect(alphaAt(underRoutes, colors.demand, 160, 160)).toBeCloseTo(0.24, 5);
  });

  it("ignores demand rows outside the selected footprint", () => {
    const state = {
      ...withSelectedBuilding(createTestGameState()),
      demandFlow: [{ point: { x: 9, y: 9 }, count: 1 }],
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      selectedId: "5,5",
    });

    expect(hasVertexNear(underRoutes, colors.demand, 288, 288)).toBe(false);
  });

  it("keeps the global overlay alpha with the Demand overlay active", () => {
    const state = {
      ...withSelectedBuilding(createTestGameState()),
      demandFlow: [{ point: { x: 5, y: 5 }, count: 1 }],
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeOverlay: "demand",
      selectedId: "5,5",
    });

    // The global overlay already fills the row; the selected pass must add
    // outline only, not a second fill that would double-darken to
    // 1 - 0.76^2.
    expect(alphaAt(underRoutes, colors.demand, 160, 160)).toBeCloseTo(0.24, 5);
    expect(hasVertexNear(underRoutes, colors.demand, 162, 161)).toBe(true);
  });

  it("suppresses the selected building when a transit node is selected", () => {
    const state = {
      ...withSelectedBuilding(createTestGameState()),
      demandFlow: [{ point: { x: 5, y: 5 }, count: 1 }],
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeOverlay: "demand",
      selectedId: "5,5",
      selectedNodeKind: "stop",
    });

    // Transit selection keeps priority: the global overlay still fills, the
    // selected-building outline does not render.
    expect(alphaAt(underRoutes, colors.demand, 160, 160)).toBeCloseTo(0.24, 5);
    expect(hasVertexNear(underRoutes, colors.demand, 162, 161)).toBe(false);
  });
});

describe("buildOverlayRanges broken route markers", () => {
  it("draws markers for a selected metro line and enlarges the focused leg", () => {
    const base = withStops(createTestGameState(), []);
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stations: [
          {
            id: "station-1",
            status: "present" as const,
            position: { x: 2, y: 2 },
            platforms: [],
          },
          {
            id: "station-gone",
            status: "missing" as const,
            position: { x: 6, y: 6 },
            platforms: [],
          },
        ],
        metroLines: [
          {
            id: "metro-001",
            name: "Metro 1",
            color: "#3355aa",
            stationIds: ["station-1", "station-gone"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [
              routeLeg("station-1", "station-gone", "missingNode", null),
              routeLeg(
                "station-gone",
                "station-1",
                "networkDisconnected",
                straightPath(),
              ),
            ],
            pathBroken: true,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };

    const { underRoutes: plain } = buildOverlayRanges(state, {
      ...createUiState(),
      selectedRouteId: "metro-001",
    });
    // Metro leg markers resolve through the same failed-leg anchors: the
    // missing-station cross sits at (6,6) and the disconnected leg falls
    // back to the last-valid path midpoint (3,1) -> (112,48).
    expect(hasVertexNear(plain, colors.unserved, 200, 198.5)).toBe(true);
    // Unfocused disconnected leg: radius-6 dot has no vertex at r=8 (120,48).
    expect(hasVertexNear(plain, colors.late, 120, 48)).toBe(false);

    const { underRoutes: focused } = buildOverlayRanges(state, {
      ...createUiState(),
      selectedRouteId: "metro-001",
      routeFailureFocus: { routeId: "metro-001", legIndex: 1 },
    });
    // Focused leg grows to radius 8: exact rim vertex at (112+8, 48).
    expect(hasVertexNear(focused, colors.late, 120, 48)).toBe(true);

    const { underRoutes: underground } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "track",
      selectedRouteId: "metro-001",
    });
    expect(hasVertexNear(underground, colors.unserved, 200, 198.5)).toBe(true);
    expect(hasVertexNear(underground, colors.late, 112, 54)).toBe(true);
  });

  it("omits broken-leg markers for a selected bus line in underground view", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 1, y: 1 }),
      {
        id: "stop-gone",
        kind: "busStop" as const,
        status: "missing" as const,
        position: { x: 5, y: 5 },
        platforms: [],
      },
    ]);
    const state = {
      ...base,
      transit: {
        ...base.transit,
        routes: [
          {
            id: "route-001",
            name: "Route 1",
            color: "#e04f39",
            stopIds: ["stop-1", "stop-gone"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [routeLeg("stop-1", "stop-gone", "missingNode", null)],
            pathBroken: true,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    const normal = buildOverlayRanges(state, {
      ...createUiState(),
      selectedRouteId: "route-001",
    }).underRoutes;
    expect(hasVertexNear(normal, colors.unserved, 168, 166.5)).toBe(true);

    const underground = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "track",
      selectedRouteId: "route-001",
    }).underRoutes;
    expect(verticesOfColor(underground, colors.unserved)).toHaveLength(0);
  });

  it("draws missing-node crosses and disconnected-leg dots", () => {
    const base = createTestGameState();
    const stopped = withStops(base, [
      presentStop("stop-1", { x: 1, y: 1 }),
      {
        id: "stop-gone",
        kind: "busStop" as const,
        status: "missing" as const,
        position: { x: 5, y: 5 },
        platforms: [],
      },
    ]);
    const state = {
      ...stopped,
      transit: {
        ...stopped.transit,
        routes: [
          {
            id: "route-001",
            name: "Route 1",
            color: "#e04f39",
            stopIds: ["stop-1", "stop-gone"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [
              routeLeg("stop-1", "stop-gone", "missingNode", null),
              routeLeg(
                "stop-1",
                "stop-1",
                "networkDisconnected",
                straightPath(),
              ),
            ],
            pathBroken: true,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      selectedRouteId: "route-001",
    });

    // Missing node at (5,5): 16px unserved box plus cross at (176,176).
    expect(hasVertexNear(underRoutes, colors.unserved, 168, 166.5)).toBe(true);
    expect(
      hasVertexNear(underRoutes, colors.unserved, 172.06, 169.94, 0.05),
    ).toBe(true);
    // Disconnected leg: last-valid midpoint (3,1) -> late dot at (112,48).
    expect(hasVertexNear(underRoutes, colors.late, 112, 48)).toBe(true);
  });

  it("emits nothing when the selected id matches no route or metro line", () => {
    const { underRoutes } = buildOverlayRanges(createTestGameState(), {
      ...createUiState(),
      selectedRouteId: "route-404",
    });

    expect(underRoutes.length).toBe(0);
  });

  it("skips a failed leg whose marker has no anchor", () => {
    // Both waypoints left the network entirely: failedLegMarkerPoint has no
    // position to anchor on, so no marker is emitted.
    const base = withStops(createTestGameState(), []);
    const state = {
      ...base,
      transit: {
        ...base.transit,
        routes: [
          {
            id: "route-001",
            name: "Route 1",
            color: "#e04f39",
            stopIds: ["ghost-a", "ghost-b"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [routeLeg("ghost-a", "ghost-b", "missingNode", null)],
            pathBroken: true,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      selectedRouteId: "route-001",
    });

    expect(underRoutes.length).toBe(0);
  });
});

describe("buildOverlayRanges placement and mutation previews", () => {
  it.each([
    {
      tool: "busStop" as const,
      hoverTile: { x: 3, y: 3 },
      corners: [
        [32, 32],
        [192, 32],
        [32, 192],
        [192, 192],
      ],
    },
    {
      tool: "metroStation" as const,
      hoverTile: { x: 8, y: 8 },
      corners: [
        [128, 128],
        [416, 128],
        [128, 416],
        [416, 416],
      ],
    },
  ])(
    "draws $tool coverage at hover outside the Coverage overlay",
    ({ tool, hoverTile, corners }) => {
      const { underRoutes } = buildOverlayRanges(createTestGameState(), {
        ...createUiState(),
        activeOverlay: "demand",
        activeTool: tool,
        hoverTile,
      });

      for (const [x, y] of corners) {
        expect(hasVertexNear(underRoutes, colors.coverage, x, y)).toBe(true);
      }
      expect(
        alphaAt(underRoutes, colors.coverage, corners[0][0], corners[0][1]),
      ).toBeCloseTo(parseColor(colors.coverage)[3], 5);
    },
  );

  it("keeps the Bus Stop validity marker after hover coverage", () => {
    const { underRoutes } = buildOverlayRanges(createTestGameState(), {
      ...createUiState(),
      activeOverlay: "demand",
      activeTool: "busStop",
      hoverTile: { x: 3, y: 3 },
    });
    const rows = rowsOf(underRoutes);
    const coverageIndex = rows.findIndex(([x, y]) => x === 32 && y === 32);
    const validityMarkerIndex = rows.findIndex(
      ([x, y]) => x === 96 && y === 96,
    );

    expect(hasVertexNear(underRoutes, colors.previewInvalid, 96, 96)).toBe(
      true,
    );
    expect(coverageIndex).toBeGreaterThanOrEqual(0);
    expect(validityMarkerIndex).toBeGreaterThan(coverageIndex);
  });

  it("skips hover coverage without an in-bounds tile or transit placement tool", () => {
    const state = createTestGameState();
    const { underRoutes: missingHover } = buildOverlayRanges(state, {
      ...createUiState(),
      activeOverlay: "demand",
      activeTool: "busStop",
      hoverTile: null,
    });
    expect(missingHover.length).toBe(0);

    const cases = [
      {
        activeTool: "busStop" as const,
        hoverTile: { x: -1, y: 3 },
        coverageOrigin: { x: -96, y: 32 },
      },
      {
        activeTool: "metroStation" as const,
        hoverTile: { x: state.map.width, y: 3 },
        coverageOrigin: { x: (state.map.width - 4) * 32, y: -32 },
      },
      {
        activeTool: "busRoute" as const,
        hoverTile: { x: 3, y: 3 },
        coverageOrigin: { x: 32, y: 32 },
      },
    ];

    for (const { activeTool, hoverTile, coverageOrigin } of cases) {
      const { underRoutes } = buildOverlayRanges(state, {
        ...createUiState(),
        activeOverlay: "demand",
        activeTool,
        hoverTile,
      });
      expect(
        hasVertexNear(
          underRoutes,
          colors.coverage,
          coverageOrigin.x,
          coverageOrigin.y,
        ),
      ).toBe(false);
    }

    const { underRoutes: buildingPreview } = buildOverlayRanges(state, {
      ...createUiState(),
      activeOverlay: "demand",
      selectedBuilding: "busTerminal",
      hoverTile: { x: 3, y: 3 },
    });
    expect(hasVertexNear(buildingPreview, colors.coverage, 32, 32)).toBe(false);
  });

  it("previews a road mutation from the matching Rust response", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 3,
      roadMutationPreview: {
        generation: 3,
        changedTiles: [{ x: 2, y: 2 }],
        skippedTiles: [{ x: 3, y: 2 }],
        authoredTiles: [
          {
            point: { x: 2, y: 2 },
            oneWay: "east" as const,
            roadConnections: ["east" as const],
          },
        ],
        generatedStructures: [],
        cost: 200,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underRoutes } = buildOverlayRanges(state, ui);

    // Changed tile valid, skipped tile invalid.
    expect(hasVertexNear(underRoutes, colors.previewValid, 64, 64)).toBe(true);
    expect(hasVertexNear(underRoutes, colors.previewInvalid, 96, 64)).toBe(
      true,
    );
    // Authored connection stub from tile (2,2) center (80,80) to east edge.
    expect(hasVertexNear(underRoutes, colors.previewValidStroke, 96, 78)).toBe(
      true,
    );
    // One-way arrow on the authored tile (shaft spans cx ± tileSize/4).
    expect(hasVertexNear(underRoutes, colors.oneWayArrow, 88, 81)).toBe(true);
  });

  it("marks existing road reuse neutral and keeps warning footprints invalid", () => {
    const state = withRoads(createTestGameState(), [
      { x: 4, y: 5 },
      { x: 5, y: 5 },
    ]);
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 4, y: 5 },
            { x: 5, y: 5 },
            { x: 6, y: 5 },
          ],
          preset: "twoWay" as const,
        },
        // (5,5) is an existing reused tile whose reciprocal edge changes;
        // (6,5) is new asphalt.
        changedTiles: [
          { x: 5, y: 5 },
          { x: 6, y: 5 },
        ],
        skippedTiles: [{ x: 4, y: 5 }],
        authoredTiles: [
          {
            point: { x: 5, y: 5 },
            oneWay: null,
            roadConnections: ["east" as const, "west" as const],
          },
          {
            point: { x: 6, y: 5 },
            oneWay: null,
            roadConnections: ["west" as const],
          },
        ],
        generatedStructures: [],
        cost: 200,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underSprites, underRoutes } = buildOverlayRanges(state, ui);

    // New asphalt gets the capped silhouette highlight, not a full square.
    expect(hasVertexNear(underRoutes, colors.previewValid, 192, 163.2)).toBe(
      true,
    );
    expect(hasVertexNear(underRoutes, colors.previewValid, 192, 160)).toBe(
      false,
    );
    // Reused and reciprocally-changed existing tiles stay neutral: a neutral
    // outline but no green fill.
    expect(hasVertexNear(underSprites, colors.roadCurb, 130, 161)).toBe(true);
    expect(hasVertexNear(underSprites, colors.roadCurb, 162, 161)).toBe(true);
    expect(hasVertexNear(underRoutes, colors.roadCurb, 130, 161)).toBe(false);
    expect(hasVertexNear(underRoutes, colors.roadCurb, 162, 161)).toBe(false);
    expect(
      verticesOfColor(underRoutes, colors.previewValid).every(
        ([vx]) => vx < 128 || vx >= 192,
      ),
    ).toBe(true);
    // Reused tiles keep no green authored stub.
    expect(
      hasVertexNear(underRoutes, colors.previewValidStroke, 176, 174),
    ).toBe(false);

    // A warning footprint overrides neutrality and tints red.
    const warned = buildOverlayRanges(state, {
      ...ui,
      roadMutationPreview: {
        ...ui.roadMutationPreview,
        warnings: [
          {
            code: "tilesBlocked" as const,
            context: { footprint: [{ x: 6, y: 5 }] },
          },
        ],
      },
    });
    expect(
      hasVertexNear(warned.underRoutes, colors.previewInvalid, 192, 160),
    ).toBe(true);
    expect(hasVertexNear(warned.underSprites, colors.roadCurb, 130, 161)).toBe(
      true,
    );
  });

  it("previews an avenue over a reused street with no middle bar, arrow, or gap", () => {
    // Live map: a two-way street row; the stroke widens (8,8) into the north
    // half of an avenue and lays (8,9) as its south half.
    const state = withRoads(createTestGameState(), [
      { x: 7, y: 8 },
      { x: 8, y: 8 },
      { x: 9, y: 8 },
    ]);
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 8, y: 8 },
            { x: 8, y: 9 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 8, y: 8 },
          { x: 8, y: 9 },
          { x: 10, y: 8 },
        ],
        skippedTiles: [
          { x: 7, y: 8 },
          { x: 9, y: 8 },
        ],
        authoredTiles: [
          {
            point: { x: 8, y: 8 },
            oneWay: "east" as const,
            roadConnections: ["west" as const, "east" as const],
            avenueSide: "south" as const,
          },
          {
            point: { x: 8, y: 9 },
            oneWay: null,
            roadConnections: ["west" as const, "east" as const],
            avenueSide: "north" as const,
          },
          // Control: a plain one-way tile keeps its preview arrow.
          {
            point: { x: 10, y: 8 },
            oneWay: "east" as const,
            roadConnections: ["west" as const, "east" as const],
          },
        ],
        generatedStructures: [],
        cost: 200,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underSprites, underRoutes } = buildOverlayRanges(state, ui);

    // The reused tile's candidate silhouette reaches the shared edge, so the
    // neutral patch fills the inner gap with asphalt.
    expect(coversPoint(underSprites, colors.road, { x: 272, y: 287 })).toBe(
      true,
    );
    // ... but no kerb-coloured bar crosses the middle of the widened road.
    expect(coversPoint(underSprites, colors.roadCurb, { x: 272, y: 287 })).toBe(
      false,
    );
    expect(coversPoint(underSprites, colors.roadCurb, { x: 272, y: 289 })).toBe(
      false,
    );
    // The new half opens toward the reused one: green asphalt meets the edge.
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 272, y: 289.5 }),
    ).toBe(true);
    // Tiles becoming avenue or junction show no preview arrow; the plain
    // one-way tile keeps its own.
    expect(hasVertexNear(underRoutes, colors.oneWayArrow, 264, 271, 2)).toBe(
      false,
    );
    expect(hasVertexNear(underRoutes, colors.oneWayArrow, 328, 271, 2)).toBe(
      true,
    );
    // Avenue preview halves draw no authored connection stub through their
    // centre; the ordinary one-way control keeps its own.
    expect(
      hasVertexNear(underRoutes, colors.previewValidStroke, 272, 302, 2),
    ).toBe(false);
    expect(
      hasVertexNear(underRoutes, colors.previewValidStroke, 336, 270, 2),
    ).toBe(true);
  });

  it("clips a narrowing end's corner out of the preview silhouette", () => {
    // Two new tiles form a narrowing end pair over track art: (8,8) joins
    // its other half east and the continuing street south, so its NW corner
    // is chamfered exactly as the committed cut will leave it. Track enters
    // (8,8) from the north and leaves west, so the tile's west–north corner
    // piece — not a straight run down the middle — crosses the cut triangle.
    // The preview clips the green silhouette to the cut instead of
    // repainting grass — an opaque post-sprite fill would erase the track
    // art beneath. (5,8)/(6,8) is a turnaround-shaped control: two
    // connections on the partner, no cut.
    const state = withTracks(createTestGameState(), [
      { x: 8, y: 8 },
      { x: 8, y: 7 },
      { x: 7, y: 8 },
    ]);
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 8, y: 8 },
            { x: 9, y: 8 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 5, y: 8 },
          { x: 6, y: 8 },
          { x: 8, y: 8 },
          { x: 9, y: 8 },
        ],
        skippedTiles: [],
        authoredTiles: [
          {
            point: { x: 8, y: 8 },
            oneWay: null,
            roadConnections: ["east" as const, "south" as const],
            avenueSide: "east" as const,
          },
          {
            point: { x: 9, y: 8 },
            oneWay: null,
            roadConnections: [
              "west" as const,
              "north" as const,
              "south" as const,
            ],
          },
          {
            point: { x: 5, y: 8 },
            oneWay: null,
            roadConnections: ["east" as const, "south" as const],
            avenueSide: "east" as const,
          },
          {
            point: { x: 6, y: 8 },
            oneWay: null,
            roadConnections: ["west" as const, "south" as const],
          },
        ],
        generatedStructures: [],
        cost: 200,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underSprites, underRoutes } = buildOverlayRanges(state, ui);

    // The end piece's silhouette stays green at its centre and resumes
    // coverage right at the chamfer's outer edge ...
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 272, y: 272 }),
    ).toBe(true);
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 270, y: 270 }),
    ).toBe(true);
    // ... but the cut triangle itself is clipped out: no green and no
    // opaque grass repaint covers it in the post-sprite range, so the
    // track art underneath stays visible exactly as release leaves it.
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 264, y: 260 }),
    ).toBe(false);
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 262, y: 262 }),
    ).toBe(false);
    expect(
      coversRgba(underRoutes, terrainFillAt(state.map, { x: 8, y: 8 }), {
        x: 264,
        y: 260,
      }),
    ).toBe(false);
    // Sprites draw between the solid ranges, so "remains visible" means the
    // post-sprite range covers the cut with nothing opaque.
    for (const point of [
      { x: 264, y: 260 },
      { x: 262, y: 262 },
    ]) {
      const cover = topmostCover(underRoutes, point);
      expect(cover === null || cover[3]! < 1).toBe(true);
    }
    // Only the chamfer's kerb edge is painted, and it lives in the
    // pre-sprite patch range so it cannot erase art either.
    expect(
      coversPoint(underSprites, colors.roadCurb, { x: 264.7, y: 264.7 }),
    ).toBe(true);
    // Neither endpoint projects past the paved contour into the grass.
    for (const point of [
      { x: 271.5, y: 256.5 },
      { x: 256.5, y: 271.5 },
    ]) {
      expect(coversPoint(underSprites, colors.roadCurb, point)).toBe(false);
    }
    expect(
      coversPoint(underRoutes, colors.roadCurb, { x: 264.7, y: 264.7 }),
    ).toBe(false);
    // The turnaround-shaped pair keeps its square corner: its silhouette
    // covers the same region the cut would have removed, with no kerb.
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 168, y: 264 }),
    ).toBe(true);
    expect(coversPoint(underSprites, colors.roadCurb, { x: 164, y: 260 })).toBe(
      false,
    );
    expect(coversPoint(underRoutes, colors.roadCurb, { x: 168, y: 264 })).toBe(
      false,
    );
  });

  it("cuts a reused tile's corner in the neutral patch", () => {
    // Live road at (8,8) is reused as a narrowing's end piece; the cut must
    // paint over both the patch asphalt and the committed road beneath.
    const state = withRoads(createTestGameState(), [{ x: 8, y: 8 }]);
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 8, y: 8 },
            { x: 9, y: 8 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 8, y: 8 },
          { x: 9, y: 8 },
        ],
        skippedTiles: [],
        authoredTiles: [
          {
            point: { x: 8, y: 8 },
            oneWay: null,
            roadConnections: ["east" as const, "south" as const],
            avenueSide: "east" as const,
          },
          {
            point: { x: 9, y: 8 },
            oneWay: null,
            roadConnections: [
              "west" as const,
              "north" as const,
              "south" as const,
            ],
          },
        ],
        generatedStructures: [],
        cost: 200,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underSprites, underRoutes } = buildOverlayRanges(state, ui);

    // The neutral patch carries the grass tip and chamfer kerb; the overlay
    // range above sprites does not.
    expect(
      hasVertexNearRgba(
        underSprites,
        terrainFillAt(state.map, { x: 8, y: 8 }),
        256,
        256,
      ),
    ).toBe(true);
    expect(coversPoint(underSprites, colors.roadCurb, { x: 264, y: 264 })).toBe(
      true,
    );
    expect(coversPoint(underRoutes, colors.roadCurb, { x: 264, y: 264 })).toBe(
      false,
    );
    // The rectangular reuse outline is clipped to the same chamfer: its
    // north and west edges stop at the diagonal instead of stroking
    // kerb-coloured bars back across the cut. Final painted coverage inside
    // the triangle stays grass; on the diagonal it is the chamfer kerb; the
    // remaining outline segments still draw past the cut.
    // Solid batches store colour as float32, so compare against the
    // float32-rounded values the vertices actually carry.
    const f32 = (rgba: readonly number[]): number[] =>
      Array.from(new Float32Array(rgba));
    const grass = f32(terrainFillAt(state.map, { x: 8, y: 8 }));
    const curb = f32(parseColor(colors.roadCurb));
    for (const point of [
      { x: 264, y: 258 },
      { x: 258, y: 264 },
    ]) {
      expect(topmostCover(underSprites, point)).toEqual(grass);
    }
    expect(topmostCover(underSprites, { x: 264.7, y: 264.7 })).toEqual(curb);
    for (const point of [
      { x: 278, y: 258 },
      { x: 258, y: 278 },
    ]) {
      expect(topmostCover(underSprites, point)).toEqual(curb);
    }
  });

  it("covers a removed narrowing cut when an extension reuses the tile as a through lane", () => {
    // The live shape is the committed result of street x=3..22 widened at
    // x=6..10: both end columns are narrowings. At x=10 the north row ends
    // while the street row continues east, so the north row's north-east
    // corner is cut away. Extending the avenue east makes that same tile a
    // through westbound lane; the preview patch must fill the former cut
    // with candidate asphalt instead of leaving a grass hole.
    const specs: RoadSpec[] = [];
    for (const x of [...Array(3).keys()].map((index) => index + 3)) {
      specs.push({
        point: { x, y: 7 },
        connections: x === 3 ? ["east"] : ["west", "east"],
      });
    }
    for (const x of [...Array(12).keys()].map((index) => index + 11)) {
      specs.push({
        point: { x, y: 7 },
        connections: x === 22 ? ["west"] : ["west", "east"],
      });
    }
    for (let x = 6; x <= 10; x += 1) {
      const end = x === 6 || x === 10;
      specs.push(
        {
          point: { x, y: 6 },
          connections: end
            ? x === 6
              ? ["east", "south"]
              : ["west", "south"]
            : ["west", "east"],
          avenueSide: "south",
          ...(end ? {} : { oneWay: "west" as const }),
        },
        {
          point: { x, y: 7 },
          connections: end ? ["west", "east", "north"] : ["west", "east"],
          avenueSide: "north",
          ...(end ? {} : { oneWay: "east" as const }),
        },
      );
    }
    const state = withRoadSpecs(createTestGameState(), specs);
    const authoredTiles = [
      ...Array.from({ length: 6 }, (_, index) => {
        const x = 10 + index;
        return {
          point: { x, y: 6 },
          oneWay: "west" as const,
          roadConnections: ["west" as const, "east" as const],
          avenueSide: "south" as const,
        };
      }),
      ...Array.from({ length: 6 }, (_, index) => {
        const x = 10 + index;
        return {
          point: { x, y: 7 },
          oneWay: "east" as const,
          roadConnections: ["west" as const, "east" as const],
          avenueSide: "north" as const,
        };
      }),
    ];
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: Array.from({ length: 7 }, (_, index) => ({
            x: 10 + index,
            y: 7,
          })),
          preset: "dualBidirectional" as const,
        },
        changedTiles: authoredTiles.map((tile) => tile.point),
        skippedTiles: [],
        authoredTiles,
        generatedStructures: [],
        cost: 600,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };

    const formerCut = { x: 345, y: 200 };
    // Fixture sanity: the committed narrowing really leaves the cut empty.
    expect(
      topmostCover(buildMapBatch(state, "hidden").vertices, formerCut),
    ).toEqual(
      Array.from(new Float32Array(terrainFillAt(state.map, { x: 10, y: 6 }))),
    );
    const { underSprites } = buildOverlayRanges(state, ui);
    // The reused through-lane preview must cover the former cut.
    expect(coversPoint(underSprites, colors.road, formerCut)).toBe(true);
  });

  it("keeps direction-cycle and track-on-road highlights valid", () => {
    const state = withRoads(createTestGameState(), [
      { x: 4, y: 5 },
      { x: 5, y: 5 },
    ]);
    const authoredTiles = [
      {
        point: { x: 5, y: 5 },
        oneWay: null,
        roadConnections: ["east" as const, "west" as const],
      },
    ];
    const cycleUi = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "cycleRoadDirection" as const,
          point: { x: 5, y: 5 },
        },
        changedTiles: [{ x: 5, y: 5 }],
        skippedTiles: [],
        authoredTiles,
        generatedStructures: [],
        cost: 0,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underRoutes: cycle } = buildOverlayRanges(state, cycleUi);
    expect(hasVertexNear(cycle, colors.previewValid, 160, 160)).toBe(true);

    const trackUi = {
      ...createUiState(),
      activeTool: "track" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layTrackLine" as const,
          points: [
            { x: 4, y: 5 },
            { x: 5, y: 5 },
          ],
        },
        changedTiles: [{ x: 5, y: 5 }],
        skippedTiles: [],
        // Rust track previews carry no authored road rows.
        authoredTiles: [],
        generatedStructures: [],
        cost: 500,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underRoutes: track } = buildOverlayRanges(state, trackUi);
    expect(hasVertexNear(track, colors.previewValid, 160, 160)).toBe(true);

    // Cut under a connected street: empty authoredTiles and removal tint.
    const streetWithTrack = withTracks(
      withRoads(state, [
        { x: 4, y: 5 },
        { x: 5, y: 5 },
        { x: 6, y: 5 },
      ]),
      [{ x: 5, y: 5 }],
    );
    const removeTrackUi = {
      ...createUiState(),
      activeTool: "removeTrack" as const,
      drag: {
        tool: "removeTrack" as const,
        start: { x: 5, y: 5 },
        current: { x: 5, y: 5 },
      },
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "removeTrack" as const,
          points: [{ x: 5, y: 5 }],
        },
        changedTiles: [{ x: 5, y: 5 }],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underRoutes: removeTrack, underSprites: removeTrackSprites } =
      buildOverlayRanges(streetWithTrack, removeTrackUi);
    expect(hasVertexNear(removeTrack, colors.previewInvalid, 160, 160)).toBe(
      true,
    );
    expect(verticesOfColor(removeTrack, colors.previewValid)).toHaveLength(0);
    expect(
      verticesOfColor(removeTrackSprites, colors.previewValid),
    ).toHaveLength(0);
    expect(verticesOfColor(removeTrackSprites, colors.roadCurb)).toHaveLength(
      0,
    );
  });

  it("marks only changed tiles in an accepted Remove track preview while keeping refused strokes red", () => {
    const state = withTracks(createTestGameState(), [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
    ]);
    const acceptedUi = {
      ...createUiState(),
      activeTool: "removeTrack" as const,
      drag: {
        tool: "removeTrack" as const,
        start: { x: 5, y: 5 },
        current: { x: 6, y: 5 },
      },
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "removeTrack" as const,
          points: [
            { x: 5, y: 5 },
            { x: 6, y: 5 },
          ],
        },
        changedTiles: [{ x: 5, y: 5 }],
        skippedTiles: [{ x: 6, y: 5 }],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underRoutes: accepted } = buildOverlayRanges(state, acceptedUi);
    // Changed tile (5,5) covers [160..192, 160..192]; skipped tile (6,5) outer corner is (224,160).
    expect(hasVertexNear(accepted, colors.previewInvalid, 160, 160)).toBe(true);
    expect(hasVertexNear(accepted, colors.previewInvalid, 224, 160)).toBe(
      false,
    );

    const refusedUi = {
      ...acceptedUi,
      roadMutationPreview: {
        ...acceptedUi.roadMutationPreview,
        changedTiles: [],
        skippedTiles: [{ x: 6, y: 5 }],
        rejection: {
          code: "blockedTile" as const,
          context: { point: { x: 6, y: 5 }, blockedReason: "station" as const },
        },
      },
    };
    const { underRoutes: refused } = buildOverlayRanges(state, refusedUi);
    expect(hasVertexNear(refused, colors.previewInvalid, 224, 160)).toBe(true);
  });

  it("keeps rejected idle Remove track hovers neutral while accepted hovers and refused drags stay red", () => {
    const state = withTracks(createTestGameState(), [{ x: 5, y: 5 }]);
    const rejectedStationHoverUi = {
      ...createUiState(),
      activeTool: "removeTrack" as const,
      hoverTile: { x: 5, y: 5 },
      drag: null,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "removeTrack" as const,
          points: [{ x: 5, y: 5 }],
        },
        changedTiles: [{ x: 5, y: 5 }],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        routeImpacts: [],
        warnings: [],
        rejection: {
          code: "blockedTile" as const,
          context: { point: { x: 5, y: 5 }, blockedReason: "station" as const },
        },
      },
    };
    const { underRoutes: rejectedHover } = buildOverlayRanges(
      state,
      rejectedStationHoverUi,
    );
    expect(verticesOfColor(rejectedHover, colors.previewInvalid)).toHaveLength(
      0,
    );
    expect(hasVertexNear(rejectedHover, colors.hover, 162, 161)).toBe(true);
    expect(hasVertexNear(rejectedHover, colors.hover, 190, 163)).toBe(true);

    const acceptedHoverUi = {
      ...rejectedStationHoverUi,
      roadMutationPreview: {
        ...rejectedStationHoverUi.roadMutationPreview,
        rejection: null,
      },
    };
    const { underRoutes: acceptedHover } = buildOverlayRanges(
      state,
      acceptedHoverUi,
    );
    expect(hasVertexNear(acceptedHover, colors.previewInvalid, 160, 160)).toBe(
      true,
    );

    const rejectedDragUi = {
      ...rejectedStationHoverUi,
      drag: {
        tool: "removeTrack" as const,
        start: { x: 5, y: 5 },
        current: { x: 5, y: 5 },
      },
    };
    const { underRoutes: rejectedDrag } = buildOverlayRanges(
      state,
      rejectedDragUi,
    );
    expect(hasVertexNear(rejectedDrag, colors.previewInvalid, 160, 160)).toBe(
      true,
    );
  });

  it("restores shaded ground where the candidate closes a live join", () => {
    const connections = new Map<string, string[]>();
    for (let x = 4; x <= 8; x += 1) {
      connections.set(`${x},6`, [
        ...(x > 4 ? ["west"] : []),
        ...(x < 8 ? ["east"] : []),
        ...(x === 4 ? ["north"] : []),
      ]);
    }
    for (let x = 4; x <= 6; x += 1) {
      connections.set(`${x},5`, [
        ...(x > 4 ? ["west"] : []),
        ...(x < 6 ? ["east"] : []),
        ...(x === 4 ? ["south"] : []),
      ]);
    }
    const base = createTestGameState();
    const state = {
      ...base,
      map: {
        ...base.map,
        tiles: base.map.tiles.map((tile) => {
          const road = connections.get(`${tile.x},${tile.y}`);
          return road === undefined
            ? tile
            : {
                ...tile,
                kind: "road" as const,
                roadConnections: road as Tile["roadConnections"],
              };
        }),
      },
    };
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 3, y: 4 },
            { x: 4, y: 4 },
            { x: 5, y: 4 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 4, y: 5 },
          { x: 4, y: 6 },
        ],
        skippedTiles: [],
        authoredTiles: [
          {
            point: { x: 4, y: 5 },
            oneWay: null,
            roadConnections: ["east" as const],
          },
          {
            point: { x: 4, y: 6 },
            oneWay: null,
            roadConnections: ["east" as const, "west" as const],
          },
        ],
        generatedStructures: [],
        cost: 300,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };

    const { underSprites } = buildOverlayRanges(state, ui);
    const grass = terrainFillAt(state.map, { x: 4, y: 5 });
    // The live south arm reaches y=192; the pruned candidate is horizontal,
    // so the now-closed strip is repainted as terrain instead of remaining
    // live asphalt underneath the additive patch.
    expect(hasVertexNearRgba(underSprites, grass, 131.2, 188.8)).toBe(true);
    // The pruned west cap is rounded. Its ground repaint covers the corner
    // square, so the inner asphalt quarter-disk inside the kerb arc must be
    // restored instead of remaining terrain.
    expect(coversPoint(underSprites, colors.road, { x: 138.6, y: 165.8 })).toBe(
      true,
    );
  });

  it("restores rounded inner asphalt when an isolated tile opens into a dead end", () => {
    const state = withRoads(createTestGameState(), [{ x: 4, y: 5 }]);
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 4, y: 5 },
            { x: 5, y: 5 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 4, y: 5 },
          { x: 5, y: 5 },
        ],
        skippedTiles: [],
        authoredTiles: [
          {
            point: { x: 4, y: 5 },
            oneWay: null,
            roadConnections: ["east" as const],
          },
          {
            point: { x: 5, y: 5 },
            oneWay: null,
            roadConnections: ["west" as const],
          },
        ],
        generatedStructures: [],
        cost: 200,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };

    const { underSprites } = buildOverlayRanges(state, ui);

    // Opening the isolated cap eastward creates a rounded west dead end. The
    // additive patch must include the inner quarter-disk inside that kerb even
    // though no live geometry was closed.
    expect(coversPoint(underSprites, colors.road, { x: 138.6, y: 165.8 })).toBe(
      true,
    );
  });

  it("shows a changed endpoint's candidate join at the seam without green paint", () => {
    const state = withRoads(createTestGameState(), [
      { x: 4, y: 5 },
      { x: 5, y: 5 },
    ]);
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 4, y: 5 },
            { x: 5, y: 5 },
            { x: 6, y: 5 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 5, y: 5 },
          { x: 6, y: 5 },
        ],
        skippedTiles: [{ x: 4, y: 5 }],
        authoredTiles: [
          {
            point: { x: 5, y: 5 },
            oneWay: null,
            roadConnections: ["east" as const, "west" as const],
          },
          {
            point: { x: 6, y: 5 },
            oneWay: null,
            roadConnections: ["west" as const],
          },
        ],
        generatedStructures: [],
        cost: 200,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underSprites, underRoutes } = buildOverlayRanges(state, ui);

    // The live east cap is replaced by candidate asphalt that reaches the
    // seam, so the join reads open on both sides. The opaque patch lives in
    // the pre-sprite range; no opaque asphalt remains after sprites.
    expect(hasVertexNear(underSprites, colors.road, 192, 163.2)).toBe(true);
    expect(hasVertexNear(underSprites, colors.road, 192, 188.8)).toBe(true);
    // The lane interior at the seam is asphalt too (no bar, no cap). Point
    // coverage, not just a vertex: the old east outline bar sat at x=190.
    expect(hasVertexNear(underSprites, colors.road, 192, 166.4)).toBe(true);
    expect(hasVertexNear(underSprites, colors.road, 192, 185.6)).toBe(true);
    expect(coversPoint(underSprites, colors.road, { x: 190, y: 176 })).toBe(
      true,
    );
    expect(coversPoint(underRoutes, colors.roadCurb, { x: 190, y: 176 })).toBe(
      false,
    );
    expect(verticesOfColor(underRoutes, colors.road)).toHaveLength(0);
    // The endpoint stays neutral: outline only, no green fill. The outline is
    // pre-sprite so crossing track art cannot be covered by it.
    expect(hasVertexNear(underSprites, colors.roadCurb, 162, 161)).toBe(true);
    expect(hasVertexNear(underRoutes, colors.roadCurb, 162, 161)).toBe(false);
    // The outline is clipped at the newly open east port: no bar crosses the
    // repaired lane.
    expect(hasVertexNear(underRoutes, colors.roadCurb, 189, 176)).toBe(false);
    expect(
      verticesOfColor(underRoutes, colors.previewValid).every(
        ([vx]) => vx < 160 || vx >= 192,
      ),
    ).toBe(true);
    // Green remains only on the new tile.
    expect(hasVertexNear(underRoutes, colors.previewValid, 192, 163.2)).toBe(
      true,
    );
  });

  it("never repaints a reused asphalt tile green for a generated junction", () => {
    const state = withRoads(createTestGameState(), [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
      { x: 7, y: 5 },
    ]);
    const authoredTiles = [
      {
        point: { x: 6, y: 5 },
        oneWay: null,
        roadConnections: ["east" as const, "west" as const, "south" as const],
        roadStructureId: "jx-1",
      },
      {
        point: { x: 6, y: 6 },
        oneWay: null,
        roadConnections: ["north" as const],
      },
    ];
    const preview = (changedTiles: Array<{ x: number; y: number }>) => ({
      generation: 1,
      mutation: {
        type: "layRoadLine" as const,
        points: [
          { x: 6, y: 5 },
          { x: 6, y: 6 },
        ],
        preset: "twoWay" as const,
      },
      changedTiles,
      skippedTiles: [],
      authoredTiles,
      generatedStructures: [
        {
          kind: "automaticJunction" as const,
          control: "none" as const,
          waitingPortIds: [],
          id: "jx-1",
          footprint: [{ x: 6, y: 5 }],
          ports: [
            { id: "p-w", point: { x: 6, y: 5 }, edge: "west" as const },
            { id: "p-e", point: { x: 6, y: 5 }, edge: "east" as const },
            { id: "p-s", point: { x: 6, y: 5 }, edge: "south" as const },
          ],
        },
      ],
      cost: 100,
      routeImpacts: [],
      warnings: [],
      rejection: null,
    });
    const ui = (changedTiles: Array<{ x: number; y: number }>) => ({
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: preview(changedTiles),
    });
    const noGreenOnReusedTile = (vertices: Float32Array) => {
      const inReusedTile = ([vx, vy]: number[]) =>
        vx >= 192 && vx < 224 && vy >= 160 && vy < 192;
      return [
        ...verticesOfColor(vertices, colors.previewValid),
        ...verticesOfColor(vertices, colors.previewValidStroke),
      ].every((vertex) => !inReusedTile(vertex));
    };

    const { underSprites, underRoutes } = buildOverlayRanges(
      state,
      ui([
        { x: 6, y: 5 },
        { x: 6, y: 6 },
      ]),
    );
    // The reused junction tile keeps its neutral outline and no green.
    expect(hasVertexNear(underSprites, colors.roadCurb, 194, 161)).toBe(true);
    expect(hasVertexNear(underRoutes, colors.roadCurb, 194, 161)).toBe(false);
    expect(noGreenOnReusedTile(underRoutes)).toBe(true);
    // Its candidate structure silhouette reaches the new south seam in the
    // pre-sprite patch; no opaque asphalt remains after sprites.
    expect(hasVertexNear(underSprites, colors.road, 195.2, 192)).toBe(true);
    expect(verticesOfColor(underRoutes, colors.road)).toHaveLength(0);
    // The new tile is green.
    expect(hasVertexNear(underRoutes, colors.previewValid, 195.2, 192)).toBe(
      true,
    );

    // Even when the reused footprint tile is not in changed/skipped, the
    // generated-junction fallback must classify it neutral, never green.
    const fallback = buildOverlayRanges(state, ui([{ x: 6, y: 6 }]));
    expect(
      hasVertexNear(fallback.underSprites, colors.roadCurb, 194, 161),
    ).toBe(true);
    expect(hasVertexNear(fallback.underRoutes, colors.roadCurb, 194, 161)).toBe(
      false,
    );
    expect(noGreenOnReusedTile(fallback.underRoutes)).toBe(true);
    expect(hasVertexNear(fallback.underSprites, colors.road, 195.2, 192)).toBe(
      true,
    );
  });

  it("patches a live automatic T that becomes a cross in the preview", () => {
    let state = withRoads(createTestGameState(), [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
      { x: 7, y: 5 },
      { x: 6, y: 6 },
    ]);
    // Live east/west/south automatic T at (6,5); the preview adds the north
    // arm, which Rust allows (road.rs turns the live T into a cross).
    state = {
      ...state,
      map: {
        ...state.map,
        tiles: state.map.tiles.map((tile) =>
          tile.x === 6 && tile.y === 5
            ? { ...tile, roadStructureId: "jx-live" }
            : tile,
        ),
        roadStructures: [
          ...state.map.roadStructures,
          {
            kind: "automaticJunction" as const,
            control: "none" as const,
            waitingPortIds: [],
            id: "jx-live",
            footprint: [{ x: 6, y: 5 }],
            ports: [
              { id: "lw", point: { x: 6, y: 5 }, edge: "west" as const },
              { id: "le", point: { x: 6, y: 5 }, edge: "east" as const },
              { id: "ls", point: { x: 6, y: 5 }, edge: "south" as const },
            ],
          },
        ],
      },
    };
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 6, y: 5 },
            { x: 6, y: 4 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 6, y: 4 },
          { x: 6, y: 5 },
        ],
        skippedTiles: [],
        authoredTiles: [
          {
            point: { x: 6, y: 5 },
            oneWay: null,
            roadConnections: [
              "north" as const,
              "east" as const,
              "south" as const,
              "west" as const,
            ],
            roadStructureId: "jx-cross",
          },
          {
            point: { x: 6, y: 4 },
            oneWay: null,
            roadConnections: ["south" as const],
          },
        ],
        generatedStructures: [
          {
            kind: "automaticJunction" as const,
            control: "none" as const,
            waitingPortIds: [],
            id: "jx-cross",
            footprint: [{ x: 6, y: 5 }],
            ports: [
              { id: "nw", point: { x: 6, y: 5 }, edge: "west" as const },
              { id: "ne", point: { x: 6, y: 5 }, edge: "east" as const },
              { id: "ns", point: { x: 6, y: 5 }, edge: "south" as const },
              { id: "nn", point: { x: 6, y: 5 }, edge: "north" as const },
            ],
          },
        ],
        cost: 100,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underSprites, underRoutes } = buildOverlayRanges(state, ui);

    // Candidate asphalt reaches the new north seam on the reused junction.
    expect(hasVertexNear(underSprites, colors.road, 195.2, 160)).toBe(true);
    expect(hasVertexNear(underSprites, colors.road, 220.8, 160)).toBe(true);
    // The north lane interior is painted asphalt, with no outline bar across
    // it at the old inset-2 box position (y=162).
    expect(coversPoint(underSprites, colors.road, { x: 208, y: 162 })).toBe(
      true,
    );
    expect(coversPoint(underRoutes, colors.roadCurb, { x: 208, y: 162 })).toBe(
      false,
    );
    // No green on the reused junction tile; the new north tile is green.
    expect(
      verticesOfColor(underRoutes, colors.previewValid).every(
        ([vx, vy]) => vx < 192 || vx >= 224 || vy <= 160 || vy >= 192,
      ),
    ).toBe(true);
    expect(hasVertexNear(underRoutes, colors.previewValid, 195.2, 160)).toBe(
      true,
    );
    // All four candidate ports are open, so the outline has no sides.
    expect(verticesOfColor(underRoutes, colors.roadCurb)).toHaveLength(0);
  });

  it("skips whole-board road lookups for non-road hovers and reuses the live one", () => {
    const state = withRoads(createTestGameState(), [{ x: 5, y: 5 }]);
    const roadPreview = {
      generation: 1,
      mutation: {
        type: "layRoadLine" as const,
        points: [
          { x: 5, y: 5 },
          { x: 6, y: 5 },
        ],
        preset: "twoWay" as const,
      },
      changedTiles: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
      ],
      skippedTiles: [],
      authoredTiles: [
        {
          point: { x: 5, y: 5 },
          oneWay: null,
          roadConnections: ["east" as const, "west" as const],
        },
        {
          point: { x: 6, y: 5 },
          oneWay: null,
          roadConnections: ["west" as const],
        },
      ],
      generatedStructures: [],
      cost: 200,
      routeImpacts: [],
      warnings: [],
      rejection: null,
    };
    const acceptedUi = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: roadPreview,
    };
    const trackUi = {
      ...createUiState(),
      activeTool: "track" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        ...roadPreview,
        mutation: {
          type: "layTrackLine" as const,
          points: [
            { x: 5, y: 5 },
            { x: 6, y: 5 },
          ],
        },
        authoredTiles: [],
      },
    };
    const rejectedUi = {
      ...acceptedUi,
      roadMutationPreview: {
        ...roadPreview,
        rejection: { code: "blockedTile" as const, context: {} },
      },
    };

    const track = withCountedTiles(state);
    buildOverlayRanges(track.state, trackUi);
    expect(track.count(), "track hover").toBe(0);

    const rejected = withCountedTiles(state);
    buildOverlayRanges(rejected.state, rejectedUi);
    expect(rejected.count(), "rejected road preview").toBe(0);

    const accepted = withCountedTiles(state);
    buildOverlayRanges(accepted.state, acceptedUi);
    const first = accepted.count();
    expect(first, "accepted road laying scans the board once").toBeGreaterThan(
      0,
    );
    buildOverlayRanges(accepted.state, acceptedUi);
    expect(accepted.count(), "held frame reuses the live lookup").toBe(first);

    // The candidate lookup must fall back to the cached live structure index,
    // not copy it: a per-frame clone would iterate the whole structure map.
    const structureIterator = vi.spyOn(Map.prototype, Symbol.iterator);
    try {
      buildOverlayRanges(accepted.state, acceptedUi);
      expect(
        structureIterator,
        "no live structure index copy",
      ).not.toHaveBeenCalled();
    } finally {
      structureIterator.mockRestore();
    }
  });

  it("lets the hover highlight through while an idle held preview is stale", () => {
    const state = createTestGameState();
    // Generation 1 resolved at tile (5,5); the cursor moved to (6,5) and
    // generation 2 is still in flight. The badge already reports pending,
    // so the old verdict must not keep drawing — nor suppress the new
    // tile's highlight.
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "road" as const,
      hoverTile: { x: 6, y: 5 },
      roadPreviewGeneration: 2,
      roadMutationPreview: {
        generation: 1,
        changedTiles: [{ x: 5, y: 5 }],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 100,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    });

    expect(hasVertexNear(underRoutes, colors.previewValid, 160, 160)).toBe(
      false,
    );
    // Tile (6,5) highlight: strokeRect insets to (194,162)..(222,190), so
    // the top edge's quad has corners at (194,161) and (222,163).
    expect(hasVertexNear(underRoutes, colors.hover, 194, 161)).toBe(true);
    expect(hasVertexNear(underRoutes, colors.hover, 222, 163)).toBe(true);
  });

  it("keeps a held accepted preview mid-drag while the replacement is pending", () => {
    const state = createTestGameState();
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "road" as const,
      drag: {
        tool: "road" as const,
        start: { x: 4, y: 5 },
        current: { x: 6, y: 5 },
      },
      roadPreviewGeneration: 2,
      roadMutationPreview: {
        generation: 1,
        // The held answer resolved for the shorter (4,5)→(5,5) stroke: a
        // prefix of the stroke the drag now implies, so it may stay.
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 4, y: 5 },
            { x: 5, y: 5 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 4, y: 5 },
          { x: 5, y: 5 },
        ],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 200,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    });

    // The held accepted answer still describes a prefix of the in-progress
    // stroke.
    expect(hasVertexNear(underRoutes, colors.previewValid, 128, 160)).toBe(
      true,
    );
    expect(hasVertexNear(underRoutes, colors.previewValid, 160, 160)).toBe(
      true,
    );
  });

  it("drops a held accepted answer the retracted stroke is no longer a prefix of", () => {
    const state = createTestGameState();
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "road" as const,
      drag: {
        tool: "road" as const,
        start: { x: 4, y: 5 },
        current: { x: 5, y: 5 },
      },
      roadPreviewGeneration: 2,
      roadMutationPreview: {
        generation: 1,
        // The held answer resolved for the longer (4,5)→(7,5) stroke; the
        // retracted stroke only commits (4,5) and (5,5), so neither tail
        // tile may keep its valid marking.
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 4, y: 5 },
            { x: 5, y: 5 },
            { x: 6, y: 5 },
            { x: 7, y: 5 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 4, y: 5 },
          { x: 5, y: 5 },
          { x: 6, y: 5 },
          { x: 7, y: 5 },
        ],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 400,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    });

    expect(hasVertexNear(underRoutes, colors.previewValid, 128, 160)).toBe(
      false,
    );
    expect(hasVertexNear(underRoutes, colors.previewValid, 160, 160)).toBe(
      false,
    );
    expect(hasVertexNear(underRoutes, colors.previewValid, 192, 160)).toBe(
      false,
    );
    expect(hasVertexNear(underRoutes, colors.previewValid, 224, 160)).toBe(
      false,
    );
  });

  it("suppresses a held rejection mid-drag while the replacement is pending", () => {
    const state = createTestGameState();
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "road" as const,
      drag: {
        tool: "road" as const,
        start: { x: 4, y: 5 },
        current: { x: 4, y: 5 },
      },
      roadPreviewGeneration: 2,
      roadMutationPreview: {
        generation: 1,
        changedTiles: [
          { x: 4, y: 5 },
          { x: 6, y: 5 },
        ],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        routeImpacts: [],
        warnings: [],
        rejection: { code: "blockedTile" as const, context: {} },
      },
    });

    // The rejection belonged to the longer stroke the player retracted;
    // neither tile may keep its invalid marking while the badge says pending.
    expect(hasVertexNear(underRoutes, colors.previewInvalid, 128, 160)).toBe(
      false,
    );
    expect(hasVertexNear(underRoutes, colors.previewInvalid, 192, 160)).toBe(
      false,
    );
  });

  it("previews a generated roundabout: ring fill, island, and port ticks", () => {
    const state = createTestGameState();
    // 3x3 roundabout at origin (4,4): footprint is the eight carriageway
    // tiles around the protected center; one port per edge.
    const ring = [
      { x: 4, y: 4 },
      { x: 5, y: 4 },
      { x: 6, y: 4 },
      { x: 4, y: 5 },
      { x: 6, y: 5 },
      { x: 4, y: 6 },
      { x: 5, y: 6 },
      { x: 6, y: 6 },
    ];
    const ui = {
      ...createUiState(),
      activeTool: "roundabout" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "placeRoundabout" as const,
          origin: { x: 4, y: 4 },
          size: "standard3x3" as const,
        },
        // (4,4) is both a changed tile and footprint tile: it is filled once
        // via the changed pass and skipped in the structure fill.
        changedTiles: [{ x: 4, y: 4 }],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [
          {
            kind: "roundabout" as const,
            id: "rb-1",
            origin: { x: 4, y: 4 },
            size: "standard3x3" as const,
            footprint: ring,
            ports: [
              { id: "p-n", point: { x: 5, y: 4 }, edge: "north" as const },
              { id: "p-e", point: { x: 6, y: 5 }, edge: "east" as const },
              { id: "p-s", point: { x: 5, y: 6 }, edge: "south" as const },
              { id: "p-w", point: { x: 4, y: 5 }, edge: "west" as const },
            ],
          },
        ],
        cost: 800,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underRoutes } = buildOverlayRanges(state, ui);

    // Ring tiles filled valid — both the changed (4,4) and fill-only (5,4).
    expect(hasVertexNear(underRoutes, colors.previewValid, 128, 128)).toBe(
      true,
    );
    expect(hasVertexNear(underRoutes, colors.previewValid, 160, 128)).toBe(
      true,
    );
    // Footprint tiles keep the structure bounding stroke instead of the
    // per-tile preview stroke: the bounding box runs 128..224 px, so its
    // left edge has quad corners at x=128±1.5.
    expect(
      hasVertexNear(underRoutes, colors.previewValidStroke, 126.5, 128),
    ).toBe(true);
    // Protected island: a badge-colored square at origin+1.25 tiles.
    expect(hasVertexNear(underRoutes, colors.badgeBackground, 168, 168)).toBe(
      true,
    );
    // Port ticks: north (5,4)->(176,128) down; west (4,5)->(128,176) right.
    expect(
      hasVertexNear(underRoutes, colors.previewValidStroke, 177.5, 128),
    ).toBe(true);
    expect(
      hasVertexNear(underRoutes, colors.previewValidStroke, 128, 177.5),
    ).toBe(true);
  });

  it("previews a compact roundabout without the protected island", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "roundabout" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "placeRoundabout" as const,
          origin: { x: 4, y: 4 },
          size: "compact2x2" as const,
        },
        changedTiles: [],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [
          {
            kind: "roundabout" as const,
            id: "rb-1",
            origin: { x: 4, y: 4 },
            size: "compact2x2" as const,
            footprint: [
              { x: 4, y: 4 },
              { x: 5, y: 4 },
              { x: 4, y: 5 },
              { x: 5, y: 5 },
            ],
            ports: [
              { id: "p-n", point: { x: 4, y: 4 }, edge: "north" as const },
            ],
          },
        ],
        cost: 400,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underRoutes } = buildOverlayRanges(state, ui);

    expect(hasVertexNear(underRoutes, colors.previewValid, 128, 128)).toBe(
      true,
    );
    // Compact roundabouts have no protected center tile: no badge-colored
    // island anywhere in the range.
    expect(
      rowsOf(underRoutes).some(([, , r, g, b]) =>
        Array.from(parseColor(colors.badgeBackground))
          .slice(0, 3)
          .every((v, i) => Math.abs([r, g, b][i] - v) < EPSILON),
      ),
    ).toBe(false);
  });

  it("patches an existing roundabout approach port without tinting the stamp", () => {
    // Mirrors crates/caelum-core/tests/roundabouts.rs's approach fixture:
    // an existing compact roundabout, then a road line attaches at its north
    // port. Rust reports the roundabout in generatedStructures because its
    // ports changed; the preview must patch the port opening only.
    const footprint = [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
      { x: 5, y: 6 },
      { x: 6, y: 6 },
    ];
    let state = withRoads(createTestGameState(), footprint);
    state = {
      ...state,
      map: {
        ...state.map,
        tiles: state.map.tiles.map((tile) =>
          footprint.some((point) => point.x === tile.x && point.y === tile.y)
            ? { ...tile, roadStructureId: "roundabout-1" }
            : tile,
        ),
        roadStructures: [
          ...state.map.roadStructures,
          {
            kind: "roundabout" as const,
            id: "roundabout-1",
            origin: { x: 5, y: 5 },
            size: "compact2x2" as const,
            footprint,
            ports: [],
          },
        ],
      },
    };
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 5, y: 2 },
            { x: 5, y: 3 },
            { x: 5, y: 4 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 5, y: 2 },
          { x: 5, y: 3 },
          { x: 5, y: 4 },
          { x: 5, y: 5 },
        ],
        skippedTiles: [],
        authoredTiles: [
          {
            point: { x: 5, y: 2 },
            oneWay: null,
            roadConnections: ["south" as const],
          },
          {
            point: { x: 5, y: 3 },
            oneWay: null,
            roadConnections: ["north" as const, "south" as const],
          },
          {
            point: { x: 5, y: 4 },
            oneWay: null,
            roadConnections: ["north" as const, "south" as const],
          },
          {
            point: { x: 5, y: 5 },
            oneWay: null,
            roadConnections: ["north" as const],
            roadStructureId: "roundabout-1",
          },
        ],
        generatedStructures: [
          {
            kind: "roundabout" as const,
            id: "roundabout-1",
            origin: { x: 5, y: 5 },
            size: "compact2x2" as const,
            footprint,
            ports: [
              {
                id: "p-north",
                point: { x: 5, y: 5 },
                edge: "north" as const,
              },
            ],
          },
        ],
        cost: 300,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underSprites, underRoutes } = buildOverlayRanges(state, ui);

    // The new port opens to the approach seam with opaque asphalt ...
    expect(hasVertexNear(underSprites, colors.road, 163.2, 160)).toBe(true);
    expect(hasVertexNear(underSprites, colors.road, 188.8, 160)).toBe(true);
    expect(coversPoint(underSprites, colors.road, { x: 176, y: 162 })).toBe(
      true,
    );
    // ... while the existing roundabout stamp stays untouched: no green
    // footprint tint and no full placement outline.
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 176, y: 176 }),
    ).toBe(false);
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 208, y: 208 }),
    ).toBe(false);
    expect(
      coversPoint(underRoutes, colors.previewValidStroke, { x: 224, y: 176 }),
    ).toBe(false);
    // The new approach tiles are still green.
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 176, y: 144 }),
    ).toBe(true);
  });

  it("tints a contacted existing roundabout invalid when the road preview is rejected", () => {
    const footprint = [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
      { x: 5, y: 6 },
      { x: 6, y: 6 },
    ];
    let state = withRoads(createTestGameState(), footprint);
    state = {
      ...state,
      map: {
        ...state.map,
        tiles: state.map.tiles.map((tile) =>
          footprint.some((point) => point.x === tile.x && point.y === tile.y)
            ? { ...tile, roadStructureId: "roundabout-1" }
            : tile,
        ),
        roadStructures: [
          ...state.map.roadStructures,
          {
            kind: "roundabout" as const,
            id: "roundabout-1",
            origin: { x: 5, y: 5 },
            size: "compact2x2" as const,
            footprint,
            ports: [],
          },
        ],
      },
    };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 5, y: 4 },
            { x: 5, y: 5 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [
          {
            kind: "roundabout" as const,
            id: "roundabout-1",
            origin: { x: 5, y: 5 },
            size: "compact2x2" as const,
            footprint,
            ports: [],
          },
        ],
        cost: 0,
        routeImpacts: [],
        warnings: [],
        rejection: { code: "blockedTile" as const, context: {} },
      },
    });

    expect(
      coversPoint(underRoutes, colors.previewInvalid, { x: 176, y: 176 }),
    ).toBe(true);
  });

  it("tints generated structures invalid when the preview is rejected", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "roundabout" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "placeRoundabout" as const,
          origin: { x: 4, y: 4 },
          size: "standard3x3" as const,
        },
        changedTiles: [],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [
          {
            kind: "roundabout" as const,
            id: "rb-1",
            origin: { x: 4, y: 4 },
            size: "standard3x3" as const,
            footprint: [
              { x: 4, y: 4 },
              { x: 5, y: 4 },
              { x: 6, y: 4 },
              { x: 4, y: 5 },
              { x: 6, y: 5 },
              { x: 4, y: 6 },
              { x: 5, y: 6 },
              { x: 6, y: 6 },
            ],
            ports: [
              { id: "p-s", point: { x: 5, y: 6 }, edge: "south" as const },
            ],
          },
          {
            kind: "automaticJunction" as const,
            control: "none" as const,
            waitingPortIds: [],
            id: "jx-1",
            footprint: [{ x: 8, y: 8 }],
            ports: [
              { id: "p-w", point: { x: 8, y: 8 }, edge: "west" as const },
              { id: "p-e", point: { x: 8, y: 8 }, edge: "east" as const },
              { id: "p-s", point: { x: 8, y: 8 }, edge: "south" as const },
            ],
          },
        ],
        cost: 800,
        routeImpacts: [],
        warnings: [],
        rejection: { code: "insufficientBudget" as const, context: {} },
      },
    };
    const { underRoutes } = buildOverlayRanges(state, ui);

    expect(hasVertexNear(underRoutes, colors.previewInvalid, 128, 128)).toBe(
      true,
    );
    // South port tick at (5,6): center (176,208) downward-then-up tick uses
    // the invalid stroke color.
    expect(
      hasVertexNear(underRoutes, colors.previewInvalidStroke, 177.5, 224),
    ).toBe(true);
    // The rejected junction footprint paints its T silhouette invalid, not a
    // full square.
    expect(hasVertexNear(underRoutes, colors.previewInvalid, 256, 259.2)).toBe(
      true,
    );
    expect(hasVertexNear(underRoutes, colors.previewInvalid, 256, 256)).toBe(
      false,
    );
  });

  it("previews a generated junction silhouette instead of a full tile", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        changedTiles: [],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [
          {
            kind: "automaticJunction" as const,
            control: "none" as const,
            waitingPortIds: [],
            id: "jx-1",
            footprint: [{ x: 3, y: 3 }],
            ports: [
              { id: "p-w", point: { x: 3, y: 3 }, edge: "west" as const },
              { id: "p-e", point: { x: 3, y: 3 }, edge: "east" as const },
              { id: "p-s", point: { x: 3, y: 3 }, edge: "south" as const },
            ],
          },
        ],
        cost: 0,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    const { underRoutes } = buildOverlayRanges(state, ui);

    // T silhouette at 3.2px exterior inset, no full-tile fill or stroke.
    expect(hasVertexNear(underRoutes, colors.previewValid, 96, 99.2)).toBe(
      true,
    );
    expect(hasVertexNear(underRoutes, colors.previewValid, 96, 96)).toBe(false);
    expect(
      verticesOfColor(underRoutes, colors.previewValidStroke),
    ).toHaveLength(0);
  });

  it("previews a building footprint over empty tiles", () => {
    // smallHouse requires a residential zone on every footprint tile.
    let state = createTestGameState();
    state = withAreas(state, "residential", [
      { x: 3, y: 3 },
      { x: 4, y: 3 },
    ]);
    const hoverTile = { x: 3, y: 3 };
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      selectedBuilding: "smallHouse",
      buildingRotation: 0,
      hoverTile,
    });

    for (const point of getBuildingFootprint("smallHouse", hoverTile, 0)) {
      expect(
        hasVertexNear(
          underRoutes,
          colors.previewValid,
          point.x * 32,
          point.y * 32,
        ),
      ).toBe(true);
    }
  });

  it("tints the building footprint invalid on unplaceable tiles", () => {
    // smallHouse needs residential zoning; bare tiles tint invalid.
    const { underRoutes } = buildOverlayRanges(createTestGameState(), {
      ...createUiState(),
      selectedBuilding: "smallHouse",
      buildingRotation: 0,
      hoverTile: { x: 3, y: 3 },
    });

    expect(hasVertexNear(underRoutes, colors.previewInvalid, 96, 96)).toBe(
      true,
    );
    // Inset stroke: top-left quad corner at (98, 97).
    expect(
      hasVertexNear(underRoutes, colors.previewInvalidStroke, 98, 97),
    ).toBe(true);
  });

  it("previews a bus stop tint by roadside validity", () => {
    const state = createTestGameState();
    // No adjacent road -> invalid tint.
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "busStop",
      hoverTile: { x: 3, y: 3 },
    });
    expect(hasVertexNear(underRoutes, colors.previewInvalid, 96, 96)).toBe(
      true,
    );

    // Adjacent connected road -> valid tint. The pair is required: a lone
    // road tile has no reciprocal edge and is not usable_road for stop
    // access under the Rust parity rules.
    const roadState = withRoads(state, [
      { x: 4, y: 3 },
      { x: 5, y: 3 },
    ]);
    const { underRoutes: valid } = buildOverlayRanges(roadState, {
      ...createUiState(),
      activeTool: "busStop",
      hoverTile: { x: 3, y: 3 },
    });
    expect(hasVertexNear(valid, colors.previewValid, 96, 96)).toBe(true);

    // Adjacent road but unaffordable -> invalid tint, matching the badge's
    // ⊘ verdict for the same anchor.
    const { underRoutes: broke } = buildOverlayRanges(
      { ...roadState, budget: 100 },
      {
        ...createUiState(),
        activeTool: "busStop",
        hoverTile: { x: 3, y: 3 },
      },
    );
    expect(hasVertexNear(broke, colors.previewInvalid, 96, 96)).toBe(true);
  });

  it("previews a metro station tint by track validity", () => {
    const state = createTestGameState();
    // No track under the cursor -> invalid tint, matching the badge's ⊘.
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "metroStation",
      hoverTile: { x: 3, y: 3 },
    });
    expect(hasVertexNear(underRoutes, colors.previewInvalid, 96, 96)).toBe(
      true,
    );

    // Track tile -> valid tint.
    const trackState = withTracks(state, [{ x: 3, y: 3 }]);
    const { underRoutes: valid } = buildOverlayRanges(trackState, {
      ...createUiState(),
      activeTool: "metroStation",
      hoverTile: { x: 3, y: 3 },
    });
    expect(hasVertexNear(valid, colors.previewValid, 96, 96)).toBe(true);

    // Track but unaffordable -> invalid tint.
    const { underRoutes: broke } = buildOverlayRanges(
      { ...trackState, budget: 100 },
      {
        ...createUiState(),
        activeTool: "metroStation",
        hoverTile: { x: 3, y: 3 },
      },
    );
    expect(hasVertexNear(broke, colors.previewInvalid, 96, 96)).toBe(true);
  });
});

describe("buildOverlayRanges drag gestures", () => {
  it("previews area paint tiles with per-tile validity", () => {
    const state = createTestGameState();
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      drag: {
        tool: "area",
        area: "residential",
        start: { x: 2, y: 2 },
        current: { x: 3, y: 2 },
      },
    });

    expect(hasVertexNear(underRoutes, colors.previewValid, 64, 64)).toBe(true);
    expect(hasVertexNear(underRoutes, colors.previewValid, 96, 64)).toBe(true);
  });

  it("tints unpaintable tiles invalid in the area drag preview", () => {
    // The drag rect spans an empty tile and a road tile; the road is not
    // paintable and gets the invalid fill/stroke.
    const state = withRoads(createTestGameState(), [{ x: 3, y: 2 }]);
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      drag: {
        tool: "area",
        area: "residential",
        start: { x: 2, y: 2 },
        current: { x: 3, y: 2 },
      },
    });

    expect(hasVertexNear(underRoutes, colors.previewValid, 64, 64)).toBe(true);
    expect(hasVertexNear(underRoutes, colors.previewInvalid, 96, 64)).toBe(
      true,
    );
    // Inset stroke: top-left quad corner at (98, 65).
    expect(
      hasVertexNear(underRoutes, colors.previewInvalidStroke, 98, 65),
    ).toBe(true);
  });

  it("previews a track drag from the held Rust response", () => {
    const state = createTestGameState();
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "track" as const,
      drag: {
        tool: "track" as const,
        start: { x: 2, y: 2 },
        current: { x: 4, y: 3 },
      },
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layTrackLine" as const,
          points: [
            { x: 2, y: 2 },
            { x: 3, y: 2 },
            { x: 4, y: 2 },
          ],
        },
        changedTiles: [
          { x: 2, y: 2 },
          { x: 3, y: 2 },
        ],
        skippedTiles: [{ x: 4, y: 2 }],
        authoredTiles: [],
        generatedStructures: [],
        cost: 1_000,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    });

    // Ties lock horizontal: tiles (2,2), (3,2), (4,2).
    expect(hasVertexNear(underRoutes, colors.previewValid, 64, 64)).toBe(true);
    expect(hasVertexNear(underRoutes, colors.previewValid, 96, 64)).toBe(true);
    expect(hasVertexNear(underRoutes, colors.previewInvalid, 128, 64)).toBe(
      true,
    );
    // Interior of tile (4,3), which the horizontal tie does not cover.
    expect(hasVertexNear(underRoutes, colors.previewValid, 140, 110)).toBe(
      false,
    );
  });

  it("draws no local track fill while the drag preview is pending", () => {
    const state = createTestGameState();
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "track" as const,
      drag: {
        tool: "track" as const,
        start: { x: 2, y: 2 },
        current: { x: 4, y: 3 },
      },
    });

    expect(hasVertexNear(underRoutes, colors.previewValid, 64, 64)).toBe(false);
    expect(hasVertexNear(underRoutes, colors.previewValid, 128, 64)).toBe(
      false,
    );
  });

  it("previews an idle track hover from the matching Rust response", () => {
    const state = createTestGameState();
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "track" as const,
      hoverTile: { x: 3, y: 3 },
      roadPreviewGeneration: 2,
      roadMutationPreview: {
        generation: 2,
        changedTiles: [{ x: 3, y: 3 }],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 500,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    });

    expect(hasVertexNear(underRoutes, colors.previewValid, 96, 96)).toBe(true);
  });
});

describe("buildOverlayRanges wait-risk markers", () => {
  const stopPositions = [
    { id: "stop-atrisk", position: { x: 2, y: 2 } },
    { id: "stop-raw", position: { x: 5, y: 2 } },
    { id: "stop-other", position: { x: 8, y: 2 } },
  ];

  function waitRow(
    lineId: string,
    stopId: string,
    atRiskCount: number,
  ): WaitingLocationView {
    return {
      lineId,
      platformId: `${stopId}-p0`,
      waitingCount: atRiskCount + 1,
      atRiskCount,
      longestWaitSeconds: 90,
    };
  }

  function waitState(rows: WaitingLocationView[]): GameState {
    const base = withStops(
      createTestGameState(),
      stopPositions.map(({ id, position }) => presentStop(id, position)),
    );
    return { ...base, waitingLocations: rows };
  }

  it("marks only the selected line's at-risk stops", () => {
    const state = waitState([
      waitRow("route-001", "stop-atrisk", 2),
      waitRow("route-001", "stop-raw", 0),
      waitRow("route-002", "stop-other", 1),
    ]);
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      selectedRouteId: "route-001",
    });

    // Compact warning ring radius 8 around tile (2,2) center (80,80):
    // exact rim vertex at (88,80).
    expect(hasVertexNear(underRoutes, colors.late, 88, 80)).toBe(true);
    // Raw-only location (5,2) and route-002 location (8,2) stay unmarked.
    expect(hasVertexNear(underRoutes, colors.late, 184, 80)).toBe(false);
    expect(hasVertexNear(underRoutes, colors.late, 280, 80)).toBe(false);
  });

  it("emits no wait-risk markers without a selected route", () => {
    const state = waitState([waitRow("route-001", "stop-atrisk", 2)]);
    const { underRoutes } = buildOverlayRanges(state, createUiState());

    expect(underRoutes.length).toBe(0);
  });

  it("collapses duplicate platform rows onto one marker", () => {
    const state = waitState([waitRow("route-001", "stop-atrisk", 2)]);
    const duplicated = {
      ...state,
      waitingLocations: [
        waitRow("route-001", "stop-atrisk", 2),
        waitRow("route-001", "stop-atrisk", 1),
      ],
    };
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
    };
    const single = buildOverlayRanges(state, ui).underRoutes;
    const dup = buildOverlayRanges(duplicated, ui).underRoutes;

    expect(dup.length).toBe(single.length);
    expect(hasVertexNear(dup, colors.late, 88, 80)).toBe(true);
  });

  it("omits wait-risk markers for a selected bus line in underground view", () => {
    const state = waitState([waitRow("route-001", "stop-atrisk", 2)]);
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "track",
      selectedRouteId: "route-001",
    });

    expect(verticesOfColor(underRoutes, colors.late)).toHaveLength(0);
  });
});

describe("buildOverlayRanges track preview existing tiles", () => {
  it("leaves existing track neutral on a refused $499 stroke while unaffordable tiles stay red", () => {
    const state = withTracks({ ...createTestGameState(), budget: 499 }, [
      { x: 2, y: 2 },
    ]);
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "track",
      drag: {
        tool: "track",
        start: { x: 2, y: 2 },
        current: { x: 4, y: 2 },
      },
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layTrackLine",
          points: [
            { x: 2, y: 2 },
            { x: 3, y: 2 },
            { x: 4, y: 2 },
          ],
        },
        // preview.rs puts the whole attempted stroke in changedTiles with empty
        // skippedTiles and warningTiles when the stroke is completely refused.
        changedTiles: [
          { x: 2, y: 2 },
          { x: 3, y: 2 },
          { x: 4, y: 2 },
        ],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        routeImpacts: [],
        warnings: [],
        rejection: { code: "insufficientBudget", context: {} },
      },
    });

    // Tile (2,2) center (80,80) already has track -> left unmarked (no red/green).
    expect(
      coversPoint(underRoutes, colors.previewInvalid, { x: 80, y: 80 }),
    ).toBe(false);
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 80, y: 80 }),
    ).toBe(false);
    // Tiles (3,2) center (112,80) and (4,2) center (144,80) stay red.
    expect(
      coversPoint(underRoutes, colors.previewInvalid, { x: 112, y: 80 }),
    ).toBe(true);
    expect(
      coversPoint(underRoutes, colors.previewInvalid, { x: 144, y: 80 }),
    ).toBe(true);
  });

  it("leaves existing track neutral on a partial accepted stroke while warningTiles stay red", () => {
    const state = withTracks({ ...createTestGameState(), budget: 500 }, [
      { x: 2, y: 2 },
    ]);
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "track",
      drag: {
        tool: "track",
        start: { x: 2, y: 2 },
        current: { x: 4, y: 2 },
      },
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: {
          type: "layTrackLine",
          points: [
            { x: 2, y: 2 },
            { x: 3, y: 2 },
            { x: 4, y: 2 },
          ],
        },
        changedTiles: [{ x: 3, y: 2 }],
        skippedTiles: [
          { x: 2, y: 2 },
          { x: 4, y: 2 },
        ],
        authoredTiles: [],
        generatedStructures: [],
        cost: 500,
        routeImpacts: [],
        warnings: [
          {
            code: "tilesUnaffordable",
            context: { footprint: [{ x: 4, y: 2 }] },
          },
        ],
        rejection: null,
      },
    });

    expect(
      coversPoint(underRoutes, colors.previewInvalid, { x: 80, y: 80 }),
    ).toBe(false);
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 80, y: 80 }),
    ).toBe(false);
    expect(
      coversPoint(underRoutes, colors.previewValid, { x: 112, y: 80 }),
    ).toBe(true);
    expect(
      coversPoint(underRoutes, colors.previewInvalid, { x: 144, y: 80 }),
    ).toBe(true);
  });
});

describe("buildOverlayRanges route draft", () => {
  function draftUi(generation: number) {
    return {
      ...createUiState(),
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: ["stop-1", "stop-2"],
        generation,
        preview: {
          generation: 1,
          legs: [
            routeLeg("stop-1", "stop-2", "networkDisconnected", straightPath()),
          ],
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
  }

  it("draws the dashed draft stroke in routeDraft", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 1, y: 1 }),
      presentStop("stop-2", { x: 2, y: 1 }),
    ]);
    const ui = draftUi(1);
    const { routeDraft } = buildOverlayRanges(base, ui);

    // Dash quads along (48,48) -> (176,48) in the draft yellow.
    expect(hasVertexNear(routeDraft, "#f4d35e", 48, 48, 2)).toBe(true);
    expect(hasVertexNear(routeDraft, "#f4d35e", 59, 48, 2)).toBe(true);
  });

  it("emits nothing for a stale preview generation", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 1, y: 1 }),
      presentStop("stop-2", { x: 2, y: 1 }),
    ]);
    const ui = draftUi(2); // preview generation 1 is stale
    const { routeDraft } = buildOverlayRanges(base, ui);

    expect(routeDraft.length).toBe(0);
  });
});

describe("buildOverlayRanges route handles", () => {
  it("draws handle circles over vehicles and crosses for missing waypoints", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 2, y: 2 }),
      {
        id: "stop-gone",
        kind: "busStop" as const,
        status: "missing" as const,
        position: { x: 5, y: 5 },
        platforms: [],
      },
    ]);
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: ["stop-1", "stop-gone"],
      },
    };
    const { overVehicles } = buildOverlayRanges(base, ui);

    // Present waypoint: filled badge circle at (80,80), stroked ring band
    // spanning radii 9..11.
    expect(hasVertexNear(overVehicles, colors.badgeBackground, 80, 80)).toBe(
      true,
    );
    expect(hasVertexNear(overVehicles, colors.badgeText, 91, 80)).toBe(true);
    // Missing waypoint: cross over the handle at (176,176).
    expect(hasVertexNear(overVehicles, colors.unserved, 170, 170, 2)).toBe(
      true,
    );
  });

  it("dashes the missing-waypoint ring", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 2, y: 2 }),
      {
        id: "stop-gone",
        kind: "busStop" as const,
        status: "missing" as const,
        position: { x: 5, y: 5 },
        platforms: [],
      },
    ]);
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: ["stop-1", "stop-gone"],
      },
    };
    const { overVehicles } = buildOverlayRanges(base, ui);

    // Canvas dashes the missing ring [4,3]; a solid ring covers everything.
    // The canvas arc sits at radius 10 (band 9..11) — probe its centerline.
    const covered = coveredStripFraction(overVehicles, colors.unserved, {
      kind: "arc",
      center: { x: 176, y: 176 },
      radius: 10,
      startRadians: 0,
      sweepRadians: Math.PI * 2,
    });
    expect(covered).toBeGreaterThan(0.3);
    expect(covered).toBeLessThan(0.95);
  });

  it("dashes the missing-waypoint cross", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 2, y: 2 }),
      {
        id: "stop-gone",
        kind: "busStop" as const,
        status: "missing" as const,
        position: { x: 5, y: 5 },
        platforms: [],
      },
    ]);
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: ["stop-1", "stop-gone"],
      },
    };
    const { overVehicles } = buildOverlayRanges(base, ui);

    // Canvas dashes the missing cross [4,3]; a solid cross covers
    // everything. Probe the (170,170)->(182,182) diagonal centerline.
    const covered = coveredStripFraction(overVehicles, colors.unserved, {
      kind: "line",
      from: { x: 170, y: 170 },
      to: { x: 182, y: 182 },
    });
    expect(covered).toBeGreaterThan(0.3);
    expect(covered).toBeLessThan(0.95);
  });

  it("enlarges the selected waypoint handle", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 2, y: 2 }),
    ]);
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: ["stop-1"],
        selectedIndex: 0,
      },
    };
    const { overVehicles } = buildOverlayRanges(base, ui);

    // Selected handle: radius 12 fill (rim vertex at 80+12) and a 4px ring
    // band centered at radius 13 -> outer edge vertex at 80+14.
    expect(hasVertexNear(overVehicles, colors.badgeBackground, 92, 80)).toBe(
      true,
    );
    expect(hasVertexNear(overVehicles, colors.badgeText, 94, 80)).toBe(true);
  });

  it("skips draft waypoints whose node left the network", () => {
    const base = withStops(createTestGameState(), [
      presentStop("stop-1", { x: 2, y: 2 }),
    ]);
    const draftWith = (waypointIds: string[]) => ({
      ...createUiState(),
      routeDraft: { ...createDraft("bus", 1), waypointIds },
    });
    const withGhost = buildOverlayRanges(
      base,
      draftWith(["stop-1", "ghost-stop"]),
    ).overVehicles;
    const withoutGhost = buildOverlayRanges(
      base,
      draftWith(["stop-1"]),
    ).overVehicles;

    // The unresolvable waypoint emits no geometry — identical to omitting it.
    expect(withGhost.length).toBe(withoutGhost.length);
    expect(hasVertexNear(withGhost, colors.badgeBackground, 80, 80)).toBe(true);
  });
});

describe("bus lane preview", () => {
  it("tints the avenue tiles that will get or lose a bus lane", () => {
    const lane = (x: number, busLane: boolean) => ({
      point: { x, y: 6 },
      connections: ["west" as const, "east" as const],
      avenueSide: "south" as const,
      oneWay: "west" as const,
      busLane,
    });
    // x=5 has its lane already, x=6 gets one, x=7 loses one and x=8 becomes
    // part of a junction.
    const state = withRoadSpecs(createTestGameState(), [
      lane(5, true),
      lane(6, false),
      lane(7, true),
      lane(8, true),
    ]);
    const points = [5, 6, 7, 8].map((x) => ({ x, y: 6 }));
    const { underRoutes } = buildOverlayRanges(state, {
      ...createUiState(),
      activeTool: "road",
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        mutation: { type: "layRoadLine", points, preset: "dualBus" },
        changedTiles: points,
        skippedTiles: [],
        authoredTiles: points.map((point) => ({
          point,
          oneWay: "west",
          roadConnections: ["west", "east"],
          avenueSide: "south",
          ...(point.x >= 7 ? {} : { busLane: true }),
          ...(point.x === 8 ? { roadStructureId: "junction-001" } : {}),
        })),
        generatedStructures: [],
        cost: 100,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    });

    const tinted = points.map(({ x, y }) =>
      coversPoint(underRoutes, colors.previewValid, {
        x: x * 32 + 16,
        y: y * 32 + 16,
      }),
    );
    expect(tinted).toEqual([false, true, true, false]);
  });
});
