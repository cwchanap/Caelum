import { describe, expect, it } from "vitest";
import type {
  GameState,
  Heading,
  Point,
  RoadPathStep,
  RoadStructure,
  Route,
} from "../../src/domain/types";
import {
  GRID_FAINT_ALPHA,
  GRID_FAINT_TILE_PX,
  LOT_FILL_ALPHA,
  ROAD_CLOSED_TIP_INSET,
  ROAD_SIDE_INSET,
  ROAD_WIDTH,
  TREE_CANOPY_SEGMENTS,
  TREE_MIN_RADIUS,
  TREE_RADIUS_SPAN,
  TRACK_PIECES,
  buildRoadSigns,
  buildMapBatch,
  drawRoadSilhouette,
  gridModeForTool,
  gridModeForUi,
  selectedRouteRoadTileKeys,
} from "../../src/render/webgpu/mapBatch";
import { SPRITE_INSTANCE_FLOATS } from "../../src/render/gameplayRenderer";
import { TREE_SPRITE_URLS } from "../../src/render/webgpu/spriteAtlas";
import {
  BUILDING_SPRITE_LAYERS,
  SPRITE_ATLAS_HEIGHT,
  SPRITE_ATLAS_WIDTH,
  SPRITE_TEXELS_PER_TILE,
  TREE_SPRITE_LAYER_BASE,
  TRANSIT_SPRITE_LAYERS,
} from "../../src/render/webgpu/spriteLayers";
import { BUILDING_CATALOG } from "../../src/domain/catalog/buildings";
import {
  SOLID_VERTEX_FLOATS,
  SolidGeometry,
  parseColor,
  shapeTriangleCountsOf,
  withAlpha,
  type Rgba,
} from "../../src/render/webgpu/primitives";
import { colors } from "../../src/render/colors";
import {
  BOARD_FRAME_OUTSET_PX,
  fitScale,
  tileSize,
} from "../../src/render/boardTransform";
import {
  coveredStripFraction,
  coversPoint,
  topmostCover,
} from "../helpers/vertexCoverage";
import {
  addTestBusStop,
  addTestMetroStation,
  createTestGameState,
  placeTestBuilding,
} from "../helpers/gameState";
import {
  pointsOnRow,
  withAreas,
  withOneWayRoads,
  withRoads,
  withRoadSpecs,
  withTracks,
  type RoadSpec,
} from "../helpers/mapFixtures";

const EPSILON = 1e-4;
const GRASS_SHADES = [0.96, 0.985, 1.01, 1.035] as const;
const BOARD_EDGE_SHADE = 0.92;

/** Mirrors mapBatch's private grass hash/shades so a shaded margin assertion
 *  cannot accept an arbitrary opaque non-asphalt vertex. */
function tileHash(x: number, y: number, salt: number): number {
  let h =
    (Math.imul(x, 0x27d4eb2d) ^
      Math.imul(y, 0x165667b1) ^
      Math.imul(salt + 1, 0x9e3779b9)) >>>
    0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = (h ^ (h >>> 13)) >>> 0;
  return h / 4294967296;
}

function expectedGrass(map: GameState["map"], tile: Point): Rgba {
  const shade =
    GRASS_SHADES[
      Math.floor(tileHash(tile.x, tile.y, 0) * GRASS_SHADES.length) %
        GRASS_SHADES.length
    ];
  const edge =
    tile.x === 0 ||
    tile.y === 0 ||
    tile.x === map.width - 1 ||
    tile.y === map.height - 1;
  const factor = shade * (edge ? BOARD_EDGE_SHADE : 1);
  const base = parseColor(colors.empty);
  return [
    Math.min(1, base[0] * factor),
    Math.min(1, base[1] * factor),
    Math.min(1, base[2] * factor),
    1,
  ];
}

function rowsOf(data: Float32Array): number[][] {
  const rows: number[][] = [];
  for (let offset = 0; offset < data.length; offset += SOLID_VERTEX_FLOATS) {
    rows.push(Array.from(data.slice(offset, offset + SOLID_VERTEX_FLOATS)));
  }
  return rows;
}

function sameColorRgba(row: number[], rgba: Rgba): boolean {
  return row
    .slice(2, 6)
    .every((value, index) => Math.abs(value - rgba[index]) < EPSILON);
}

function verticesOfRgba(data: Float32Array, rgba: Rgba): number[][] {
  return rowsOf(data).filter((row) => sameColorRgba(row, rgba));
}

function verticesOfColor(data: Float32Array, css: string): number[][] {
  return verticesOfRgba(data, parseColor(css));
}

function hasVertexNearRgba(
  data: Float32Array,
  rgba: Rgba,
  x: number,
  y: number,
  tolerance = 0.01,
): boolean {
  return verticesOfRgba(data, rgba).some(
    ([vx, vy]) => Math.abs(vx - x) < tolerance && Math.abs(vy - y) < tolerance,
  );
}

function hasVertexNear(
  data: Float32Array,
  css: string,
  x: number,
  y: number,
  tolerance = 0.01,
): boolean {
  return hasVertexNearRgba(data, parseColor(css), x, y, tolerance);
}

function rectOf(
  x0: number,
  y0: number,
  width: number,
  height: number,
): Point[] {
  const points: Point[] = [];
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      points.push({ x, y });
    }
  }
  return points;
}

function withAreaTile(state: GameState, x: number, y: number): GameState {
  return {
    ...state,
    map: {
      ...state.map,
      tiles: state.map.tiles.map((tile) =>
        tile.x === x && tile.y === y ? { ...tile, area: "office" } : tile,
      ),
    },
  };
}

function withJunction(state: GameState, structure: RoadStructure): GameState {
  const owned = new Set(structure.footprint.map((p) => `${p.x},${p.y}`));
  return {
    ...state,
    map: {
      ...state.map,
      tiles: state.map.tiles.map((tile) =>
        owned.has(`${tile.x},${tile.y}`)
          ? { ...tile, roadStructureId: structure.id }
          : tile,
      ),
      roadStructures: [...state.map.roadStructures, structure],
    },
  };
}

/** Two rows of an east-west avenue: `side` is the heading each row's other
 *  half sits on (north row faces south, south row faces north). */
function avenueRows(
  rows: Array<{ y: number; side: Heading }>,
  xFrom = 7,
  xTo = 10,
): RoadSpec[] {
  const specs: RoadSpec[] = [];
  for (const { y, side } of rows) {
    for (let x = xFrom; x <= xTo; x += 1) {
      specs.push({
        point: { x, y },
        connections:
          x === xFrom
            ? (["east"] as Heading[])
            : x === xTo
              ? (["west"] as Heading[])
              : ["west", "east"],
        avenueSide: side,
      });
    }
  }
  return specs;
}

/** Float32-rounded vertex colours: batches store float32 channels. */
function expectTopmostPaint(
  vertices: Float32Array,
  point: Point,
  paint: Rgba,
): void {
  expect(topmostCover(vertices, point)).toEqual(
    Array.from(new Float32Array(paint)),
  );
}

function expectTopmostColor(
  vertices: Float32Array,
  point: Point,
  css: string,
): void {
  expectTopmostPaint(vertices, point, parseColor(css));
}

/** An east-west avenue whose tiles x=5..7 have bus lanes; the end pieces at
 *  x=3 and x=8 keep the mark at x=8 without having a lane. */
function busLaneState(): GameState {
  const specs: RoadSpec[] = [];
  for (const y of [7, 8] as const) {
    const side = y === 7 ? "south" : "north";
    for (let x = 3; x <= 8; x += 1) {
      const end = x === 3 ? "east" : x === 8 ? "west" : undefined;
      specs.push({
        point: { x, y },
        connections: end === undefined ? ["west", "east"] : [end, side],
        avenueSide: side,
        oneWay: end !== undefined ? undefined : y === 7 ? "west" : "east",
        busLane: x >= 5,
      });
    }
  }
  return withRoadSpecs(createTestGameState(), specs);
}

/** East-ending narrowing: lanes at x=7..9, end pair at x=10, street east. */
function eastNarrowingState(): GameState {
  const lanes: RoadSpec[] = [];
  for (const y of [7, 8] as const) {
    for (let x = 7; x <= 9; x += 1) {
      lanes.push({
        point: { x, y },
        connections:
          x === 7 ? (["east"] as Heading[]) : (["west", "east"] as Heading[]),
        avenueSide: y === 7 ? "south" : "north",
        oneWay: y === 7 ? "east" : "west",
      });
    }
  }
  return withRoadSpecs(createTestGameState(), [
    ...lanes,
    { point: { x: 11, y: 7 }, connections: ["west", "east"] },
    { point: { x: 12, y: 7 }, connections: ["west"] },
    {
      point: { x: 10, y: 7 },
      connections: ["west", "south", "east"],
      avenueSide: "south",
    },
    {
      point: { x: 10, y: 8 },
      connections: ["west", "north"],
      avenueSide: "north",
    },
  ]);
}

/** West-ending mirror of `eastNarrowingState`. */
function westNarrowingState(): GameState {
  const lanes: RoadSpec[] = [];
  for (const y of [7, 8] as const) {
    for (let x = 5; x <= 8; x += 1) {
      lanes.push({
        point: { x, y },
        connections:
          x === 8 ? (["west"] as Heading[]) : (["west", "east"] as Heading[]),
        avenueSide: y === 7 ? "south" : "north",
        oneWay: y === 7 ? "west" : "east",
      });
    }
  }
  return withRoadSpecs(createTestGameState(), [
    ...lanes,
    { point: { x: 2, y: 7 }, connections: ["west"] },
    { point: { x: 3, y: 7 }, connections: ["west", "east"] },
    {
      point: { x: 4, y: 7 },
      connections: ["east", "south", "west"],
      avenueSide: "south",
    },
    {
      point: { x: 4, y: 8 },
      connections: ["east", "north"],
      avenueSide: "north",
    },
  ]);
}

/** South-ending vertical narrowing: columns x=7/x=8 narrow into x=7. */
function southNarrowingState(): GameState {
  const specs: RoadSpec[] = [];
  for (const x of [7, 8] as const) {
    for (let y = 7; y <= 9; y += 1) {
      specs.push({
        point: { x, y },
        connections:
          y === 7
            ? (["south"] as Heading[])
            : (["north", "south"] as Heading[]),
        avenueSide: x === 7 ? "east" : "west",
        oneWay: x === 7 ? "south" : "north",
      });
    }
  }
  return withRoadSpecs(createTestGameState(), [
    ...specs,
    {
      point: { x: 7, y: 10 },
      connections: ["north", "south", "east"],
      avenueSide: "east",
    },
    {
      point: { x: 8, y: 10 },
      connections: ["north", "west"],
      avenueSide: "west",
    },
    { point: { x: 7, y: 11 }, connections: ["north", "south"] },
    { point: { x: 7, y: 12 }, connections: ["north"] },
  ]);
}

/** An east-west avenue with turnaround end pairs at both ends. */
function turnaroundAvenueState(): GameState {
  const specs: RoadSpec[] = [];
  for (let x = 7; x <= 10; x += 1) {
    for (const y of [8, 9] as const) {
      const connections =
        x === 7
          ? y === 8
            ? (["east", "south"] as Heading[])
            : (["east", "north"] as Heading[])
          : x === 10
            ? y === 8
              ? (["west", "south"] as Heading[])
              : (["west", "north"] as Heading[])
            : (["west", "east"] as Heading[]);
      specs.push({
        point: { x, y },
        connections,
        avenueSide: y === 8 ? "south" : "north",
        oneWay: y === 8 ? "east" : "west",
      });
    }
  }
  return withRoadSpecs(createTestGameState(), specs);
}

/** A north-south avenue with turnaround end pairs at both ends. */
function verticalTurnaroundAvenueState(): GameState {
  const specs: RoadSpec[] = [];
  for (let y = 7; y <= 10; y += 1) {
    for (const x of [7, 8] as const) {
      const connections =
        y === 7
          ? x === 7
            ? (["south", "east"] as Heading[])
            : (["south", "west"] as Heading[])
          : y === 10
            ? x === 7
              ? (["north", "east"] as Heading[])
              : (["north", "west"] as Heading[])
            : (["north", "south"] as Heading[]);
      specs.push({
        point: { x, y },
        connections,
        avenueSide: x === 7 ? "east" : "west",
        oneWay: x === 7 ? "south" : "north",
      });
    }
  }
  return withRoadSpecs(createTestGameState(), specs);
}

describe("buildMapBatch tile layer", () => {
  it("tints zoned lots, fills roads, and strokes the grid", () => {
    let state = createTestGameState();
    state = withAreaTile(state, 2, 3);
    state = withRoads(state, [{ x: 5, y: 5 }]);
    const batch = buildMapBatch(state).vertices;

    // Tile (2,3) is empty with an office zone: tinted fill, dashed perimeter.
    const lotFill = withAlpha(parseColor(colors.areaOffice), LOT_FILL_ALPHA);
    expect(hasVertexNearRgba(batch, lotFill, 64, 96)).toBe(true);
    expect(hasVertexNear(batch, colors.areaOffice, 64, 95)).toBe(true);
    // Tile (5,5) is an isolated road: shaded grass underneath, with the
    // rounded asphalt cap inset from every tile edge (never the old full
    // square), and no asphalt on the exposed corner.
    const roadFill = verticesOfColor(batch, colors.road);
    expect(
      roadFill.some(
        ([vx, vy]) =>
          vx > 5 * tileSize &&
          vx < 6 * tileSize &&
          vy > 5 * tileSize &&
          vy < 6 * tileSize,
      ),
    ).toBe(true);
    expect(hasVertexNear(batch, colors.road, 5 * tileSize, 5 * tileSize)).toBe(
      false,
    );
    // The exact deterministic grass shade, not just any non-asphalt vertex.
    expect(
      hasVertexNearRgba(
        batch,
        expectedGrass(state.map, { x: 5, y: 5 }),
        5 * tileSize,
        5 * tileSize,
      ),
    ).toBe(true);
    // Grid strokes run along the tile boundary (lineWidth 1, centered).
    expect(hasVertexNear(batch, colors.grid, 64.5, 0)).toBe(true);
    expect(hasVertexNear(batch, colors.grid, 0, 96.5)).toBe(true);
  });
});

describe("buildMapBatch board frame", () => {
  function firstRowIndex(data: Float32Array, css: string): number {
    const rows = rowsOf(data);
    const index = rows.findIndex((row) =>
      row
        .slice(2, 6)
        .every((value, i) => Math.abs(value - parseColor(css)[i]!) < EPSILON),
    );
    return index;
  }

  function lastRowIndex(data: Float32Array, css: string): number {
    const rows = rowsOf(data);
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (
        rows[index]!.slice(2, 6).every(
          (value, i) => Math.abs(value - parseColor(css)[i]!) < EPSILON,
        )
      ) {
        return index;
      }
    }
    return -1;
  }

  it("draws an opaque contrasting rim outside the terrain on all sides, before terrain and edge roads", () => {
    const e = BOARD_FRAME_OUTSET_PX;
    // Contrast: both frame tones sit well above the >8 RGB scan threshold
    // from the clear colour colors.empty.
    const empty = parseColor(colors.empty);
    for (const css of [colors.boardFrame, colors.boardFrameBevel] as const) {
      const rgb = parseColor(css);
      const distance = Math.hypot(
        rgb[0]! * 255 - empty[0]! * 255,
        rgb[1]! * 255 - empty[1]! * 255,
        rgb[2]! * 255 - empty[2]! * 255,
      );
      expect(distance, css).toBeGreaterThan(8);
      expect(rgb[3]).toBe(1);
    }

    for (const mode of ["hidden", "faint", "normal"] as const) {
      const state = withRoads(createTestGameState(), [{ x: 0, y: 4 }]);
      const batch = buildMapBatch(state, mode).vertices;
      const width = state.map.width * tileSize;
      const height = state.map.height * tileSize;
      const midpoints = [
        { x: width / 2, y: -e / 2 },
        { x: width / 2, y: height + e / 2 },
        { x: -e / 2, y: height / 2 },
        { x: width + e / 2, y: height / 2 },
      ];
      for (const point of midpoints) {
        const covered =
          coversPoint(batch, colors.boardFrame, point) ||
          coversPoint(batch, colors.boardFrameBevel, point);
        expect(covered, `${mode} rim at ${point.x},${point.y}`).toBe(true);
      }
      // The frame bands are strictly outside the playable interior: neither
      // tone covers an interior tile center or the map center.
      for (const point of [
        { x: tileSize / 2, y: tileSize / 2 },
        { x: width / 2, y: height / 2 },
        { x: width - tileSize / 2, y: height - tileSize / 2 },
      ]) {
        expect(
          coversPoint(batch, colors.boardFrame, point),
          `${mode} frame at interior ${point.x},${point.y}`,
        ).toBe(false);
        expect(
          coversPoint(batch, colors.boardFrameBevel, point),
          `${mode} bevel at interior ${point.x},${point.y}`,
        ).toBe(false);
      }
      // A point just outside the declared outset is not frame.
      expect(
        coversPoint(batch, colors.boardFrame, { x: width / 2, y: -e - 1 }),
      ).toBe(false);

      // Draw order: every frame solid precedes the (0,0) terrain fill, which
      // in turn precedes the edge-road asphalt — so the rim never paints
      // over playable ground or its roads.
      const frameEnd = Math.max(
        lastRowIndex(batch, colors.boardFrame),
        lastRowIndex(batch, colors.boardFrameBevel),
      );
      expect(frameEnd).toBeGreaterThan(0);
      // The (0,0) terrain fill (exact shaded grass) starts after the frame.
      const grass = expectedGrass(state.map, { x: 0, y: 0 });
      const firstTerrain = rowsOf(batch).findIndex((row) =>
        row
          .slice(2, 6)
          .every((value, i) => Math.abs(value - grass[i]!) < EPSILON),
      );
      expect(firstTerrain).toBeGreaterThan(frameEnd);
      const roadStart = firstRowIndex(batch, colors.road);
      expect(roadStart).toBeGreaterThan(frameEnd);

      // Each rim colour forms one consecutive run (main bands + annuli,
      // then bevel bands + disks): the Canvas2D fallback only merges
      // consecutive same-colour shapes into one fill, so interleaving
      // colours would leave AA seams at the straight/corner joins.
      const rows = rowsOf(batch);
      const runOf = (css: string): number[] => {
        const rgb = parseColor(css);
        return rows.flatMap((row, index) =>
          row
            .slice(2, 6)
            .every((value, i) => Math.abs(value - rgb[i]!) < EPSILON)
            ? [index]
            : [],
        );
      };
      for (const css of [colors.boardFrame, colors.boardFrameBevel] as const) {
        const run = runOf(css);
        expect(run.length, css).toBeGreaterThan(0);
        expect(run.at(-1)! - run[0]! + 1, `${css} single run`).toBe(run.length);
      }
      expect(runOf(colors.boardFrameBevel)[0]).toBeGreaterThan(
        runOf(colors.boardFrame).at(-1)!,
      );
    }
  });
});

describe("buildMapBatch grass variation", () => {
  it("varies empty-tile fills into more than one subtle grass shade", () => {
    const batch = buildMapBatch(createTestGameState(), "hidden").vertices;
    const base = parseColor(colors.empty);
    const shades = new Set(
      rowsOf(batch)
        .filter(
          (row) =>
            Math.abs(row[2] - base[0]) < 0.08 &&
            Math.abs(row[3] - base[1]) < 0.08 &&
            Math.abs(row[4] - base[2]) < 0.08 &&
            row[5] === 1,
        )
        .map((row) =>
          row
            .slice(2, 6)
            .map((v) => v.toFixed(3))
            .join(","),
        ),
    );
    expect(shades.size).toBeGreaterThan(1);
  });
});

describe("buildMapBatch grid modes", () => {
  it("emits no grid geometry in hidden mode", () => {
    const batch = buildMapBatch(createTestGameState(), "hidden").vertices;
    expect(verticesOfColor(batch, colors.grid)).toHaveLength(0);
    const faint = withAlpha(parseColor(colors.grid), GRID_FAINT_ALPHA);
    expect(verticesOfRgba(batch, faint)).toHaveLength(0);
  });

  it("fades the same grid lines in faint mode", () => {
    const batch = buildMapBatch(createTestGameState(), "faint").vertices;
    const faint = withAlpha(parseColor(colors.grid), GRID_FAINT_ALPHA);
    expect(hasVertexNearRgba(batch, faint, 64.5, 0)).toBe(true);
    expect(hasVertexNearRgba(batch, faint, 0, 96.5)).toBe(true);
    expect(verticesOfColor(batch, colors.grid)).toHaveLength(0);
  });

  it("derives the mode from the armed tool and a discrete tile-size band", () => {
    expect(gridModeForTool("inspect", 32)).toBe("hidden");
    expect(gridModeForTool("inspect", 4)).toBe("hidden");
    expect(gridModeForTool("road", 32)).toBe("normal");
    expect(gridModeForTool("road", GRID_FAINT_TILE_PX - 0.5)).toBe("faint");
    expect(gridModeForTool("road", GRID_FAINT_TILE_PX)).toBe("normal");
  });

  it("arms the grid for building placement while the tool stays inspect", () => {
    expect(
      gridModeForUi(
        { activeTool: "inspect", selectedBuilding: "smallHouse" },
        GRID_FAINT_TILE_PX + 4,
      ),
    ).toBe("normal");
    expect(
      gridModeForUi(
        { activeTool: "inspect", selectedBuilding: "smallHouse" },
        GRID_FAINT_TILE_PX - 0.5,
      ),
    ).toBe("faint");
    expect(
      gridModeForUi(
        { activeTool: "inspect", selectedBuilding: null },
        GRID_FAINT_TILE_PX + 4,
      ),
    ).toBe("hidden");
    expect(
      gridModeForUi(
        { activeTool: "road", selectedBuilding: null },
        GRID_FAINT_TILE_PX - 0.5,
      ),
    ).toBe("faint");
  });
});

describe("buildMapBatch vacant-lot layer", () => {
  it("outlines a 6x6 zone as one lot with no interior dashes", () => {
    const state = withAreas(
      createTestGameState(),
      "residential",
      rectOf(2, 2, 6, 6),
    );
    const batch = buildMapBatch(state, "hidden").vertices;

    const dashes = verticesOfColor(batch, colors.areaResidential);
    expect(dashes.length).toBeGreaterThan(0);
    const onPerimeter = ([vx, vy]: number[]) =>
      Math.abs(vx - 64) <= 1.1 ||
      Math.abs(vx - 256) <= 1.1 ||
      Math.abs(vy - 64) <= 1.1 ||
      Math.abs(vy - 256) <= 1.1;
    expect(dashes.every(onPerimeter)).toBe(true);
    expect(
      dashes.some(
        ([vx, vy]) => Math.abs(vx - 96) <= 1.1 && vy > 66 && vy < 254,
      ),
    ).toBe(false);
    expect(dashes).toHaveLength(24 * 4 * 6);
  });

  it("drops the lot fill and grows dashes where a building occupies tiles", () => {
    let state = withAreas(
      createTestGameState(),
      "residential",
      rectOf(2, 2, 6, 6),
    );
    state = placeTestBuilding(state, "smallHouse", { x: 3, y: 3 }, 0);
    const batch = buildMapBatch(state, "hidden").vertices;

    const lotFill = withAlpha(
      parseColor(colors.areaResidential),
      LOT_FILL_ALPHA,
    );
    expect(verticesOfRgba(batch, lotFill)).toHaveLength(34 * 6);
    expect(
      verticesOfColor(batch, colors.areaResidential).some(
        ([vx, vy]) => Math.abs(vy - 96) <= 1.1 && vx >= 96 && vx <= 128,
      ),
    ).toBe(true);
  });
});

describe("buildMapBatch decorative trees", () => {
  it("scatters tree shadow circles deterministically on empty unzoned tiles", () => {
    const state = createTestGameState();
    const first = buildMapBatch(state, "hidden");
    const second = buildMapBatch(state, "hidden");
    expect(second.vertices).toEqual(first.vertices);

    // The flat canopy fill is gone; only the small offset shadow circles
    // remain, one TREE_CANOPY_SEGMENTS circle per tree.
    const shadows = verticesOfRgba(first.vertices, TREE_SHADOW);
    expect(shadows.length).toBeGreaterThan(0);
    expect(shadows.length % (TREE_CANOPY_SEGMENTS * 3)).toBe(0);
    const tileByKey = new Map(
      state.map.tiles.map((tile) => [`${tile.x},${tile.y}`, tile]),
    );
    for (const [vx, vy] of shadows) {
      const tile = tileByKey.get(
        `${Math.floor((vx - 3) / tileSize)},${Math.floor((vy - 3) / tileSize)}`,
      )!;
      expect(tile.kind).toBe("empty");
      expect(tile.area).toBeUndefined();
      expect(tile.hasTrack).not.toBe(true);
    }
  });

  function treeTiles(batch: { sprites: Float32Array }): Point[] {
    return spriteRowsOf(batch.sprites)
      .filter((row) => row[7]! < 3)
      .map((row) => ({
        x: Math.floor(row[0]! / tileSize),
        y: Math.floor(row[1]! / tileSize),
      }));
  }

  function shadowCount(batch: { vertices: Float32Array }): number {
    return verticesOfRgba(batch.vertices, TREE_SHADOW).length;
  }

  it("suppresses canopy and shadow at present stop and station tiles, not road access or tombstones", () => {
    const state = createTestGameState();
    const baseline = buildMapBatch(state, "hidden");
    const [stopTile, accessTile, stationTile] = treeTiles(baseline);
    expect(stopTile).toBeDefined();
    expect(accessTile).toBeDefined();
    expect(stationTile).toBeDefined();

    let stopped = addTestBusStop(state, stopTile!);
    stopped = {
      ...stopped,
      transit: {
        ...stopped.transit,
        stops: stopped.transit.stops.map((stop) => ({
          ...stop,
          roadAccess: { roadPoint: accessTile! },
        })),
      },
    };
    const stopBatch = buildMapBatch(stopped, "hidden");
    const stopTrees = treeTiles(stopBatch);
    expect(stopTrees).not.toContainEqual(stopTile);
    expect(stopTrees).toContainEqual(accessTile);
    expect(shadowCount(stopBatch)).toBe(
      shadowCount(baseline) - TREE_CANOPY_SEGMENTS * 3,
    );

    const missing = {
      ...stopped,
      transit: {
        ...stopped.transit,
        stops: stopped.transit.stops.map((stop) => ({
          ...stop,
          status: "missing" as const,
        })),
      },
    };
    expect(treeTiles(buildMapBatch(missing, "hidden"))).toContainEqual(
      stopTile,
    );

    const stationed = buildMapBatch(
      addTestMetroStation(state, stationTile!),
      "hidden",
    );
    expect(treeTiles(stationed)).not.toContainEqual(stationTile);
    expect(shadowCount(stationed)).toBe(
      shadowCount(baseline) - TREE_CANOPY_SEGMENTS * 3,
    );
  });

  it("suppresses trees across a multi-tile building footprint and restores them when removed", () => {
    const state = createTestGameState();
    const baseline = buildMapBatch(state, "hidden");
    const baselineTiles = treeTiles(baseline);
    const origin = baselineTiles.find(
      (point) => point.x <= 23 && point.y <= 14,
    );
    expect(origin).toBeDefined();
    const footprint = rectOf(origin!.x, origin!.y, 3, 2);
    const obstructed = footprint.filter((point) =>
      baselineTiles.some((tree) => tree.x === point.x && tree.y === point.y),
    );
    expect(obstructed.length).toBeGreaterThan(0);

    const builtState = placeTestBuilding(state, "largeHouse", origin!, 0);
    const built = buildMapBatch(builtState, "hidden");
    const builtTiles = treeTiles(built);
    for (const point of obstructed) {
      expect(builtTiles).not.toContainEqual(point);
    }
    // Each tree canopy shadow is a fan of TREE_CANOPY_SEGMENTS triangles;
    // the building itself contributes one six-vertex footprint shadow.
    expect(shadowCount(built)).toBe(
      shadowCount(baseline) - obstructed.length * TREE_CANOPY_SEGMENTS * 3 + 6,
    );

    // Removal is the previous immutable state: the deterministic seed puts
    // exactly the same canopy and shadow rows back on eligible land.
    const removed = buildMapBatch(state, "hidden");
    expect(removed.sprites).toEqual(baseline.sprites);
    expect(shadowCount(removed)).toBe(shadowCount(baseline));

    const rebuilt = buildMapBatch(builtState, "hidden");
    expect(rebuilt.sprites).toEqual(built.sprites);
  });
});

describe("buildMapBatch road furniture", () => {
  it("draws kerbs inside the inset asphalt silhouette, not at the tile edge", () => {
    const state = withRoads(createTestGameState(), [{ x: 8, y: 8 }]);
    const batch = buildMapBatch(state, "hidden").vertices;

    // Isolated tile (8,8): silhouette spans 264..280 (8px closed-tip inset);
    // each 2px kerb band sits one px inside that outline, rounded at the cap.
    expect(hasVertexNear(batch, colors.roadCurb, 267.2, 264)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCurb, 264, 267.2)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCurb, 267.2, 280)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCurb, 280, 267.2)).toBe(true);
    // The old tile-edge inset kerb is gone.
    expect(hasVertexNear(batch, colors.roadCurb, 258, 257)).toBe(false);
  });

  it("leaves connected road edges kerb-free across the shared join", () => {
    const state = withRoads(createTestGameState(), [
      { x: 8, y: 8 },
      { x: 9, y: 8 },
    ]);
    const batch = buildMapBatch(state, "hidden").vertices;

    const curbs = verticesOfColor(batch, colors.roadCurb);
    expect(curbs.length).toBeGreaterThan(0);
    // Side kerbs run to the open boundary, but no kerb covers the shared
    // edge inside the lane. Point coverage catches a bar whose vertices sit
    // outside the lane band.
    expect(coversPoint(batch, colors.roadCurb, { x: 288, y: 272 })).toBe(false);
  });

  it("draws curbs between parallel unconnected roads", () => {
    let state = createTestGameState();
    state = {
      ...state,
      map: {
        ...state.map,
        tiles: state.map.tiles.map((tile) => {
          if (tile.x === 8 && tile.y === 8) {
            return {
              ...tile,
              kind: "road",
              roadConnections: ["north", "south"],
            };
          }
          if (tile.x === 9 && tile.y === 8) {
            return {
              ...tile,
              kind: "road",
              roadConnections: ["north", "south"],
            };
          }
          return tile;
        }),
      },
    };
    const batch = buildMapBatch(state, "hidden").vertices;
    const curbs = verticesOfColor(batch, colors.roadCurb);
    // East kerb of (8, 8) and west kerb of (9, 8): two independent strips
    // with the 0.2-tile (6.4px) ground separation from the 80% width.
    expect(
      curbs.some(
        ([vx, vy]) => Math.abs(vx - 283.8) <= 1.1 && vy >= 256 && vy <= 288,
      ),
    ).toBe(true);
    expect(
      curbs.some(
        ([vx, vy]) => Math.abs(vx - 292.2) <= 1.1 && vy >= 256 && vy <= 288,
      ),
    ).toBe(true);
    const road = verticesOfColor(batch, colors.road);
    expect(
      road.every(([vx]) => vx <= 282.8 + EPSILON || vx >= 293.2 - EPSILON),
    ).toBe(true);
  });

  it("keeps an open join seamless and a closed dead end inset", () => {
    const state = withRoads(createTestGameState(), [
      { x: 8, y: 8 },
      { x: 9, y: 8 },
    ]);
    const batch = buildMapBatch(state, "hidden").vertices;

    // The shared edge joins flush at the full 25.6px approach width.
    expect(hasVertexNear(batch, colors.road, 288, 261.2)).toBe(true);
    expect(hasVertexNear(batch, colors.road, 288, 282.8)).toBe(true);
    // Both outer ends are closed dead ends 8px short of the tile edges:
    // no exterior asphalt beyond the tip (asphalt starts 10px in for the
    // kerb band, and ends the same distance before the far edge).
    const road = verticesOfColor(batch, colors.road);
    expect(road.every(([vx]) => vx >= 266 - EPSILON)).toBe(true);
    expect(road.every(([vx]) => vx <= 310 + EPSILON)).toBe(true);
    expect(hasVertexNear(batch, colors.road, 262, 272)).toBe(false);
    expect(hasVertexNear(batch, colors.road, 314, 272)).toBe(false);
  });

  it("uses half rail art for connected endpoints", () => {
    const state = withTracks(createTestGameState(), [
      { x: 8, y: 8 },
      { x: 9, y: 8 },
    ]);
    const rows = spriteRowsOf(buildMapBatch(state, "hidden").sprites).filter(
      (row) => row[7] === TRANSIT_SPRITE_LAYERS.trackStraight,
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.slice(0, 2))).toEqual([
      [280, 272],
      [296, 272],
    ]);
    expect(rows[0]![2]).toBeCloseTo(Math.PI);
    expect(rows[1]![2]).toBe(0);
    for (const row of rows) {
      expect(row[3]).toBe(8);
      expect(row[4]).toBe(16);
      expect(row[5]).toBeCloseTo(96 / SPRITE_ATLAS_WIDTH);
      expect(row[6]).toBeCloseTo(192 / SPRITE_ATLAS_HEIGHT);
      expect(row.slice(8, 12)).toEqual([1, 1, 1, 1]);
    }
  });
});

describe("buildMapBatch road layer", () => {
  it("draws straight road stubs from tile centers to connection edges", () => {
    const state = withRoads(createTestGameState(), pointsOnRow(8, 7, 15));
    const batch = buildMapBatch(state).vertices;

    // Tile (8,8) center = (272,272); stub quads span the west (256,272) and
    // east (288,272) edge midpoints with the centerline color (width 4:
    // quad corners sit at ±2 off the axis).
    expect(hasVertexNear(batch, colors.roadCenterline, 256, 270)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCenterline, 272, 274)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCenterline, 288, 274)).toBe(true);
  });

  it("draws corner roads as one curve and no center stubs", () => {
    const initial = createTestGameState();
    const state: GameState = {
      ...initial,
      map: {
        ...initial.map,
        tiles: initial.map.tiles.map((tile) =>
          tile.x === 6 && tile.y === 6
            ? { ...tile, kind: "road", roadConnections: ["north", "east"] }
            : tile,
        ),
      },
    };
    const batch = buildMapBatch(state).vertices;

    // The quadratic curve samples near the canvas midpoint of the north-edge
    // to east-edge curve with control at the tile center: t=0.5 lands at
    // (212, 204).
    expect(hasVertexNear(batch, colors.roadCenterline, 208, 192, 2.5)).toBe(
      true,
    );
    expect(hasVertexNear(batch, colors.roadCenterline, 224, 208, 2.5)).toBe(
      true,
    );
    expect(hasVertexNear(batch, colors.roadCenterline, 212, 204, 2.5)).toBe(
      true,
    );
    // A west stub would put quad corners at (206,208); a corner road must
    // not produce them.
    expect(hasVertexNear(batch, colors.roadCenterline, 206, 208)).toBe(false);
  });

  it("renders a real automatic T flush with continuous side kerbs", () => {
    // A real automatic junction has a road footprint with both axes and at
    // least three boundary ports (road.rs::refresh_automatic_junctions): an
    // east/west bar with a south stem, all three approaches built.
    let state = withRoads(createTestGameState(), [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
      { x: 7, y: 5 },
      { x: 6, y: 6 },
    ]);
    state = withJunction(state, {
      kind: "automaticJunction",
      control: "none",
      waitingPortIds: [],
      id: "junction-1",
      footprint: [{ x: 6, y: 5 }],
      ports: [
        { id: "port-west", point: { x: 6, y: 5 }, edge: "west" },
        { id: "port-east", point: { x: 6, y: 5 }, edge: "east" },
        { id: "port-south", point: { x: 6, y: 5 }, edge: "south" },
      ],
    });
    const batch = buildMapBatch(state).vertices;

    // Port centerlines from tile (6,5) center (208,176) to all three edges.
    expect(hasVertexNear(batch, colors.roadCenterline, 192, 174)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCenterline, 224, 178)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCenterline, 206, 192)).toBe(true);
    // No north stub: that edge is closed on the junction.
    expect(hasVertexNear(batch, colors.roadCenterline, 206, 160)).toBe(false);

    // Asphalt opens flush at all three approaches (the 80% arm width) ...
    expect(hasVertexNear(batch, colors.road, 192, 165.2)).toBe(true);
    expect(hasVertexNear(batch, colors.road, 224, 165.2)).toBe(true);
    expect(hasVertexNear(batch, colors.road, 197.2, 192)).toBe(true);
    expect(hasVertexNear(batch, colors.road, 218.8, 192)).toBe(true);
    // ... and stays off the closed north margin.
    const junctionRoad = verticesOfColor(batch, colors.road).filter(
      ([vx]) => vx >= 192 - EPSILON && vx <= 224 + EPSILON,
    );
    expect(junctionRoad.every(([, vy]) => vy >= 165.2 - EPSILON)).toBe(true);
    // The junction tile's exposed margin is the exact deterministic grass.
    expect(
      hasVertexNearRgba(
        batch,
        expectedGrass(state.map, { x: 6, y: 5 }),
        192,
        160,
      ),
    ).toBe(true);

    // No kerb crosses any open approach ...
    expect(
      verticesOfColor(batch, colors.roadCurb).some(
        ([vx, vy]) => Math.abs(vx - 192) <= 1.1 && vy > 166 && vy < 186,
      ),
    ).toBe(false);
    // ... but the side kerbs continue around the exposed south stem and its
    // concave shoulders instead of dropping the whole stem approach.
    expect(hasVertexNear(batch, colors.roadCurb, 195.2, 192)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCurb, 220.8, 192)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCurb, 197.2, 188.8)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCurb, 218.8, 186.8)).toBe(true);
  });

  it("does not fill a junction corner toward a non-participating diagonal road", () => {
    const footprint = [
      { x: 5, y: 5 },
      { x: 5, y: 6 },
      { x: 6, y: 5 },
    ];
    const structure: RoadStructure = {
      kind: "automaticJunction",
      control: "none",
      waitingPortIds: [],
      id: "junction-missing-diagonal",
      footprint,
      ports: [
        { id: "port-west", point: { x: 5, y: 5 }, edge: "west" },
        { id: "port-north", point: { x: 5, y: 5 }, edge: "north" },
      ],
    };
    const state = withJunction(
      withRoads(createTestGameState(), [...footprint, { x: 6, y: 6 }]),
      structure,
    );
    const batch = buildMapBatch(state, "hidden").vertices;

    // (6,6) is merely diagonal road occupancy: it is outside the structure
    // and does not join north/west, so the south-east notch stays ground.
    expect(coversPoint(batch, colors.road, { x: 191, y: 191 })).toBe(false);
  });

  it("solidifies the center of a real 2x2 dual-carriageway junction", () => {
    // Mirrors crates/caelum-core/tests/road_authoring.rs's dual crossing:
    // a 2x2 footprint with eight exterior ports (two per outer side) and
    // four internal joins meeting at the block center.
    const footprint = [
      { x: 14, y: 8 },
      { x: 15, y: 8 },
      { x: 14, y: 9 },
      { x: 15, y: 9 },
    ];
    const portDefs: Array<{ point: Point; edge: Heading }> = [
      { point: { x: 14, y: 8 }, edge: "north" },
      { point: { x: 15, y: 8 }, edge: "north" },
      { point: { x: 14, y: 9 }, edge: "south" },
      { point: { x: 15, y: 9 }, edge: "south" },
      { point: { x: 14, y: 8 }, edge: "west" },
      { point: { x: 14, y: 9 }, edge: "west" },
      { point: { x: 15, y: 8 }, edge: "east" },
      { point: { x: 15, y: 9 }, edge: "east" },
    ];
    const structure: RoadStructure = {
      kind: "automaticJunction",
      control: "none",
      waitingPortIds: [],
      id: "junction-2x2",
      footprint,
      ports: portDefs.map((port, index) => ({
        id: `port-${index}`,
        point: port.point,
        edge: port.edge,
      })),
    };
    const state = withJunction(
      withRoads(createTestGameState(), footprint),
      structure,
    );
    const batch = buildMapBatch(state, "hidden").vertices;

    // Each tile's internal-internal corner is filled, so the four inner
    // corners and the block center (480,288) are asphalt with no kerb rim.
    for (const [x, y] of [
      [479, 287],
      [481, 287],
      [479, 289],
      [481, 289],
      [480, 288],
    ]) {
      expect(coversPoint(batch, colors.road, { x, y }), `road ${x},${y}`).toBe(
        true,
      );
      expect(
        coversPoint(batch, colors.roadCurb, { x, y }),
        `kerb ${x},${y}`,
      ).toBe(false);
    }
    // The former kerb band at the inner edge of the join is now asphalt and
    // no longer carries an interior kerb.
    expect(coversPoint(batch, colors.road, { x: 476, y: 287 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 476, y: 287 })).toBe(false);
    // External ports keep the 80% arm: the outer NW block corner is grass
    // while the north approach lane is asphalt.
    expect(coversPoint(batch, colors.road, { x: 449, y: 257 })).toBe(false);
    expect(coversPoint(batch, colors.road, { x: 460, y: 258 })).toBe(true);
  });
});

describe("buildMapBatch road scale", () => {
  it("projects the closed-tip gap readably at the large-map minimum fit", () => {
    // Representative minimum zoom: the 84x54 large map fitted into a
    // 1440x900 desktop board. The closed dead end must read as a gap, not a
    // subpixel line, so assert the projected inset directly instead of a
    // repeated zoom matrix.
    const scale = fitScale(
      { width: 1440, height: 900 },
      { width: 84, height: 54 },
    );
    expect(scale).toBeGreaterThan(0);
    expect(ROAD_CLOSED_TIP_INSET * scale).toBeGreaterThanOrEqual(2);
    expect(ROAD_WIDTH).toBeCloseTo(0.8 * tileSize, 6);
    expect(ROAD_SIDE_INSET).toBeCloseTo(0.1 * tileSize, 6);
    // Unconnected parallel strips keep the 0.2-tile ground separation.
    expect(tileSize - ROAD_WIDTH).toBeCloseTo(2 * ROAD_SIDE_INSET, 6);
  });
});

describe("buildMapBatch roundabout layer", () => {
  it("draws circulation, port stubs, entry markings, and the island", () => {
    const structure: RoadStructure = {
      kind: "roundabout",
      id: "roundabout-1",
      origin: { x: 3, y: 3 },
      size: "standard3x3",
      footprint: [
        { x: 3, y: 3 },
        { x: 4, y: 3 },
        { x: 5, y: 3 },
        { x: 3, y: 4 },
        { x: 4, y: 4 },
        { x: 5, y: 4 },
        { x: 3, y: 5 },
        { x: 4, y: 5 },
        { x: 5, y: 5 },
      ],
      ports: [{ id: "port-west", point: { x: 3, y: 4 }, edge: "west" }],
    };
    const ring = structure.footprint.filter(
      (point) => point.x !== 4 || point.y !== 4,
    );
    const state = withJunction(
      withRoads(createTestGameState(), ring),
      structure,
    );
    const batch = buildMapBatch(state).vertices;

    // Circulation curves orbit the structure center (4,4) -> (144,144) at
    // radius 1.08 tiles = 34.56px.
    const circulation = verticesOfColor(batch, colors.roadCenterline).filter(
      ([x, y]) =>
        Math.abs(Math.hypot(x - 144, y - 144) - 34.56) < 2.6 &&
        x > 96 &&
        x < 192 &&
        y > 96 &&
        y < 192,
    );
    expect(circulation.length).toBeGreaterThan(0);

    // Port stub from tile (3,4) center (112,144) to the west edge (96,144).
    expect(hasVertexNear(batch, colors.roadCenterline, 96, 141.5)).toBe(true);

    // Entry marking: an 8-long, 2-thick rect across the stub at 70% along
    // (west port -> vertical marking).
    expect(hasVertexNear(batch, colors.roadCenterline, 99.8, 140)).toBe(true);
    expect(hasVertexNear(batch, colors.roadCenterline, 101.8, 148)).toBe(true);

    // The protected island tile (4,4) is filled as empty, and the island
    // circle is drawn with the roundabout island color.
    expect(hasVertexNear(batch, colors.empty, 128, 128)).toBe(true);
    expect(
      verticesOfColor(batch, colors.roundaboutIsland).some(
        ([x, y]) => Math.hypot(x - 144, y - 144) < 9.7,
      ),
    ).toBe(true);

    // The protected island is structure-owned but not a carriageway: the
    // island-facing corner at (129,127) must stay ground, and its kerb
    // segments must survive instead of being treated as a joined road corner.
    const coverage = buildMapBatch(state, "hidden").vertices;
    expect(
      coversPoint(coverage, colors.road, { x: 129, y: 127 }),
      "island notch asphalt",
    ).toBe(false);
    expect(
      coversPoint(coverage, colors.roadCurb, { x: 132.2, y: 127 }),
      "island west kerb",
    ).toBe(true);
    expect(
      coversPoint(coverage, colors.roadCurb, { x: 129, y: 123.8 }),
      "island south kerb",
    ).toBe(true);
    // The diagonal corner-ring tile's inner corner is also adjacent to the
    // island (only three carriageways meet), so it must stay ground too.
    expect(
      coversPoint(coverage, colors.road, { x: 127, y: 127 }),
      "island diagonal corner asphalt",
    ).toBe(false);
    expect(
      coversPoint(coverage, colors.roadCurb, { x: 123.8, y: 127 }),
      "island diagonal kerb",
    ).toBe(true);
  });

  it("does not outline the protected island as a vacant lot", () => {
    const footprint = rectOf(3, 3, 3, 3);
    const ring = footprint.filter((p) => p.x !== 4 || p.y !== 4);
    const structure: RoadStructure = {
      kind: "roundabout",
      id: "roundabout-1",
      origin: { x: 3, y: 3 },
      size: "standard3x3",
      footprint,
      ports: [],
    };
    // Zone a 5x5 residential block, then install the roundabout across its
    // center: ring tiles turn to road, the island keeps kind "empty" and its
    // area (mirroring install_roundabout in the core).
    let state = withAreas(
      createTestGameState(),
      "residential",
      rectOf(2, 2, 5, 5),
    );
    state = withRoads(state, ring);
    state = withJunction(state, structure);
    const batch = buildMapBatch(state, "hidden").vertices;

    const dashes = verticesOfColor(batch, colors.areaResidential);
    // Island tile (4,4) spans [128,160]^2; dashes only emit on tile edges
    // (LOT_DASH_WIDTH 2 -> +-1 around the edge), so these bands catch any
    // perimeter drawn around or through the island.
    const near = (v: number, edge: number) => Math.abs(v - edge) <= 1.1;
    const onIslandEdge = ([vx, vy]: number[]) =>
      ((near(vx, 128) || near(vx, 160)) && vy > 126 && vy < 162) ||
      ((near(vy, 128) || near(vy, 160)) && vx > 126 && vx < 162);
    expect(dashes.some(onIslandEdge)).toBe(false);
    // The surrounding zone still draws its outer perimeter.
    expect(
      dashes.some(([vx, vy]) => near(vy, 64) && vx >= 64 && vx <= 224),
    ).toBe(true);
  });

  it("draws a compact roundabout with ports on all four edges and no island", () => {
    const structure: RoadStructure = {
      kind: "roundabout",
      id: "roundabout-1",
      origin: { x: 6, y: 6 },
      size: "compact2x2",
      footprint: [
        { x: 6, y: 6 },
        { x: 7, y: 6 },
        { x: 6, y: 7 },
        { x: 7, y: 7 },
      ],
      ports: [
        { id: "port-north", point: { x: 6, y: 6 }, edge: "north" },
        { id: "port-east", point: { x: 7, y: 6 }, edge: "east" },
        { id: "port-south", point: { x: 7, y: 7 }, edge: "south" },
        { id: "port-west", point: { x: 6, y: 7 }, edge: "west" },
      ],
    };
    const state = withJunction(
      withRoads(createTestGameState(), structure.footprint),
      structure,
    );
    const batch = buildMapBatch(state).vertices;

    // Compact circulation orbits the 2x2 center (224,224) at radius
    // 0.58 tiles = 18.56px with four arcs.
    const circulation = verticesOfColor(batch, colors.roadCenterline).filter(
      ([x, y]) => Math.abs(Math.hypot(x - 224, y - 224) - 18.56) < 2.6,
    );
    expect(circulation.length).toBeGreaterThan(0);

    // North/south ports draw a horizontal entry marking 70% along the stub.
    // North port at (6,6): center (208,208), tip (208,192), mark at 196.8.
    expect(hasVertexNear(batch, colors.roadCenterline, 204, 195.8)).toBe(true);
    // South port at (7,7): center (240,240), tip (240,256), mark at 251.2.
    expect(hasVertexNear(batch, colors.roadCenterline, 236, 250.2)).toBe(true);
    // East/west ports draw a vertical marking. West port at (6,7): center
    // (208,240), tip (192,240), mark at 196.8.
    expect(hasVertexNear(batch, colors.roadCenterline, 197.8, 244)).toBe(true);
    // East port stub reaches the east edge midpoint of tile (7,6).
    expect(hasVertexNear(batch, colors.roadCenterline, 256, 205.5)).toBe(true);

    // Compact roundabouts own no protected island.
    expect(verticesOfColor(batch, colors.roundaboutIsland)).toHaveLength(0);
    // Internal joins between the four ring tiles leave no grass hole at the
    // block center (224,224); the stamp itself stays asphalt.
    const coverage = buildMapBatch(state, "hidden").vertices;
    for (const [x, y] of [
      [223, 223],
      [225, 223],
      [223, 225],
      [225, 225],
      [224, 224],
    ]) {
      expect(
        coversPoint(coverage, colors.road, { x, y }),
        `roundabout center road ${x},${y}`,
      ).toBe(true);
      expect(
        coversPoint(coverage, colors.roadCurb, { x, y }),
        `roundabout center kerb ${x},${y}`,
      ).toBe(false);
    }
  });
});

describe("buildMapBatch track layer", () => {
  it("has precisely the neighboring arms and only adjacent corners for every mask", () => {
    expect(TRACK_PIECES).toHaveLength(16);
    for (let mask = 0; mask < 16; mask += 1) {
      let arms = 0;
      for (const piece of TRACK_PIECES[mask]!) {
        const rotate = (bit: number) => {
          for (let n = 0; n < piece.rotation / 90; n += 1) {
            bit = bit === 8 ? 1 : bit << 1;
          }
          return bit;
        };
        const pieceArms =
          piece.kind === "half" ? 8 : piece.kind === "straight" ? 8 | 2 : 8 | 1;
        if (piece.kind === "corner") expect([3, 6, 9, 12]).toContain(mask);
        for (const bit of [1, 2, 4, 8])
          if (pieceArms & bit) arms |= rotate(bit);
      }
      expect(arms).toBe(mask);
    }
  });

  it("joins adjacent endpoint sprites at their shared edge and retains isolated rings", () => {
    const state = withTracks(createTestGameState(), [
      { x: 2, y: 2 },
      { x: 3, y: 2 },
      { x: 10, y: 10 },
    ]);
    const batch = buildMapBatch(state);
    const rails = spriteRowsOf(batch.sprites).filter(
      (row) => row[7] === TRANSIT_SPRITE_LAYERS.trackStraight,
    );
    expect(rails).toHaveLength(2);
    expect(rails[0]![0] + rails[0]![3]).toBe(96);
    expect(rails[1]![0] - rails[1]![3]).toBe(96);
    // Isolated tile (10,10): a stroked dot at its center (336,336) with
    // radius 4 and lineWidth 4 -> a ring band of radii 2..6.
    expect(hasVertexNear(batch.vertices, colors.track, 336 + 2, 336)).toBe(
      true,
    );
    expect(hasVertexNear(batch.vertices, colors.track, 336, 336 - 6)).toBe(
      true,
    );
  });

  it("emits the west-north corner and a three-arm junction with matching rotations", () => {
    const state = withTracks(createTestGameState(), [
      { x: 5, y: 5 },
      { x: 4, y: 5 },
      { x: 5, y: 4 },
      { x: 10, y: 10 },
      { x: 9, y: 10 },
      { x: 11, y: 10 },
      { x: 10, y: 9 },
    ]);
    const rows = spriteRowsOf(buildMapBatch(state, "hidden").sprites);
    const corner = rows.find(
      (row) =>
        row[0] === 176 &&
        row[1] === 176 &&
        row[7] === TRANSIT_SPRITE_LAYERS.trackCorner,
    )!;
    expect(corner).toBeDefined();
    expect(corner.slice(2, 5)).toEqual([0, 16, 16]);
    expect(corner[5]).toBeCloseTo(192 / SPRITE_ATLAS_WIDTH);
    expect(corner[6]).toBeCloseTo(192 / SPRITE_ATLAS_HEIGHT);
    const junction = rows.find(
      (row) =>
        row[0] === 336 &&
        row[1] === 336 &&
        row[7] === TRANSIT_SPRITE_LAYERS.trackStraight,
    )!;
    const northHalf = rows.find(
      (row) =>
        row[0] === 336 &&
        row[1] === 328 &&
        row[7] === TRANSIT_SPRITE_LAYERS.trackStraight,
    )!;
    expect(junction.slice(2, 5)).toEqual([0, 16, 16]);
    expect(northHalf[2]).toBeCloseTo(Math.PI / 2);
    expect(northHalf.slice(3, 5)).toEqual([8, 16]);
    expect(northHalf[5]).toBeCloseTo(96 / SPRITE_ATLAS_WIDTH);
  });
});

describe("buildMapBatch one-way layer", () => {
  it("emits one-way arrows as a separate shaft and chevron range", () => {
    const state = withOneWayRoads(createTestGameState(), [
      { x: 8, y: 8, oneWay: "east", connections: ["west", "east"] },
    ]);
    const batch = buildMapBatch(state);

    expect(verticesOfColor(batch.vertices, colors.oneWayArrow)).toHaveLength(0);
    const arrows = batch.roadSigns;
    const head = 32 / 6;
    // Shaft quad from tail (264,272) to tip (280,272), corners ±1 off axis.
    expect(hasVertexNear(arrows, colors.oneWayArrow, 264, 271)).toBe(true);
    expect(hasVertexNear(arrows, colors.oneWayArrow, 280, 273)).toBe(true);
    // Chevron barbs angle back from the tip symmetrically.
    expect(
      hasVertexNear(arrows, colors.oneWayArrow, 280 - head, 272 + head, 2),
    ).toBe(true);
    expect(
      hasVertexNear(arrows, colors.oneWayArrow, 280 - head, 272 - head, 2),
    ).toBe(true);
  });

  it("filters only the selected bus route's own tiles, keeping unrelated arrows", () => {
    const step: RoadPathStep = {
      position: { x: 8, y: 8 },
      enteringHeading: "east",
      leavingHeading: "east",
      movement: "straight",
      geometry: { kind: "line", from: { x: 8, y: 8 }, to: { x: 9, y: 8 } },
      travelSeconds: 5,
    };
    const route: Route = {
      id: "route-001",
      name: "Route 1",
      color: "#e04f39",
      stopIds: ["a"],
      vehicleIds: [],
      active: true,
      pattern: "loop",
      revision: 1,
      legs: [
        {
          fromWaypointId: "a",
          toWaypointId: "a",
          direction: "loop",
          kind: "service",
          status: "connected",
          currentPath: {
            kind: "road",
            steps: [step],
            totalTravelSeconds: 5,
          },
          lastValidPath: null,
          estimatedSeconds: 5,
          failureReason: null,
        },
      ],
      pathBroken: false,
      targetHeadwaySeconds: null,
      serviceMetrics: null,
    };
    const base = withOneWayRoads(createTestGameState(), [
      { x: 8, y: 8, oneWay: "east", connections: ["west", "east"] },
      { x: 3, y: 3, oneWay: "west", connections: ["west", "east"] },
    ]);
    const state: GameState = {
      ...base,
      transit: { ...base.transit, routes: [route] },
    };

    // Default scene output stays unfiltered.
    const full = buildMapBatch(state).roadSigns;
    expect(hasVertexNear(full, colors.oneWayArrow, 264, 271)).toBe(true);
    expect(hasVertexNear(full, colors.oneWayArrow, 120, 111)).toBe(true);

    // Selecting the bus route excludes only its own path tiles.
    const keys = selectedRouteRoadTileKeys(state, "route-001");
    expect([...keys]).toEqual(["8,8"]);
    const filtered = buildRoadSigns(state, keys);
    expect(hasVertexNear(filtered, colors.oneWayArrow, 264, 271)).toBe(false);
    expect(hasVertexNear(filtered, colors.oneWayArrow, 280, 273)).toBe(false);
    expect(hasVertexNear(filtered, colors.oneWayArrow, 120, 111)).toBe(true);

    // A metro (or unknown) selection never filters road arrows.
    const metroKeys = selectedRouteRoadTileKeys(state, "metro-001");
    expect(metroKeys.size).toBe(0);
    const unfiltered = buildRoadSigns(state, metroKeys);
    expect(hasVertexNear(unfiltered, colors.oneWayArrow, 264, 271)).toBe(true);
    expect(hasVertexNear(unfiltered, colors.oneWayArrow, 120, 111)).toBe(true);
  });
});

describe("buildMapBatch avenues", () => {
  it("joins the two halves with no grass gap or kerb on the shared edge", () => {
    const state = withRoadSpecs(
      createTestGameState(),
      avenueRows([
        { y: 8, side: "south" },
        { y: 9, side: "north" },
      ]),
    );
    const batch = buildMapBatch(state, "hidden").vertices;

    // Asphalt reaches the shared edge from both halves: no grass gap at y=288.
    expect(coversPoint(batch, colors.road, { x: 272, y: 287 })).toBe(true);
    expect(coversPoint(batch, colors.road, { x: 272, y: 289 })).toBe(true);
    // No kerb band runs along the shared edge ...
    expect(coversPoint(batch, colors.roadCurb, { x: 272, y: 287 })).toBe(false);
    expect(coversPoint(batch, colors.roadCurb, { x: 272, y: 289 })).toBe(false);
    // ... while the outer edges keep theirs.
    expect(coversPoint(batch, colors.roadCurb, { x: 272, y: 260.2 })).toBe(
      true,
    );
    expect(coversPoint(batch, colors.roadCurb, { x: 272, y: 315.8 })).toBe(
      true,
    );
    // The double yellow sits on the shared edge only.
    expect(
      coversPoint(batch, colors.roadAvenueLine, { x: 272, y: 286.5 }),
    ).toBe(true);
    expect(
      coversPoint(batch, colors.roadAvenueLine, { x: 272, y: 289.5 }),
    ).toBe(true);
    expect(
      verticesOfColor(batch, colors.roadAvenueLine).every(
        ([, vy]) => Math.abs(vy - 288) <= 3,
      ),
    ).toBe(true);
    // Each half keeps its own dashed lane line at its middle, and the grey
    // centreline is gone from every avenue tile.
    for (const y of [272, 304]) {
      const covered = coveredStripFraction(batch, colors.roadLaneLine, {
        kind: "line",
        from: { x: 260, y },
        to: { x: 284, y },
      });
      expect(covered).toBeGreaterThan(0.3);
      expect(covered).toBeLessThan(0.95);
    }
    expect(verticesOfColor(batch, colors.roadCenterline)).toHaveLength(0);
  });

  it("draws the yellow line only on each avenue's shared edge", () => {
    const state = withRoadSpecs(createTestGameState(), [
      ...avenueRows([
        { y: 8, side: "south" },
        { y: 9, side: "north" },
      ]),
      ...avenueRows([
        { y: 10, side: "south" },
        { y: 11, side: "north" },
      ]),
    ]);
    const batch = buildMapBatch(state, "hidden").vertices;

    // Avenue A shares y=288, avenue B shares y=352.
    for (const y of [286.5, 289.5, 350.5, 353.5]) {
      expect(
        coversPoint(batch, colors.roadAvenueLine, { x: 272, y }),
        `yellow at ${y}`,
      ).toBe(true);
    }
    expect(
      verticesOfColor(batch, colors.roadAvenueLine).every(
        ([, vy]) => Math.abs(vy - 288) <= 3 || Math.abs(vy - 352) <= 3,
      ),
    ).toBe(true);
    // The facing outer edges of the two avenues keep ordinary kerbs and the
    // grass gap between them.
    expect(coversPoint(batch, colors.roadCurb, { x: 272, y: 315.8 })).toBe(
      true,
    );
    expect(coversPoint(batch, colors.roadCurb, { x: 272, y: 324.2 })).toBe(
      true,
    );
    expect(coversPoint(batch, colors.road, { x: 272, y: 320 })).toBe(false);
  });

  it("emits each paired avenue centerline once", () => {
    const state = withRoadSpecs(
      createTestGameState(),
      avenueRows([
        { y: 8, side: "south" },
        { y: 9, side: "north" },
      ]),
    );
    const batch = buildMapBatch(state, "hidden").vertices;

    // Four cross-sections × two yellow bands × two triangles × three
    // vertices. Drawing the shared edge from both halves doubled this to 96
    // with no visible difference.
    expect(verticesOfColor(batch, colors.roadAvenueLine)).toHaveLength(48);
  });

  it("shows arrows on one-way streets only, never on avenue lanes", () => {
    const avenue = avenueRows([
      { y: 8, side: "south" },
      { y: 9, side: "north" },
    ]).map((spec) => ({
      ...spec,
      oneWay: spec.point.y === 8 ? ("east" as const) : ("west" as const),
    }));
    const state = withRoadSpecs(createTestGameState(), [
      ...avenue,
      { point: { x: 3, y: 3 }, connections: ["west", "east"], oneWay: "east" },
    ]);
    const batch = buildMapBatch(state);
    const arrows = verticesOfColor(batch.roadSigns, colors.oneWayArrow);

    // The one-way street keeps its arrow; no avenue lane emits one.
    expect(
      arrows.some(([vx, vy]) => vx >= 96 && vx < 128 && vy >= 96 && vy < 128),
    ).toBe(true);
    expect(
      arrows.some(([vx, vy]) => vx >= 224 && vx < 352 && vy >= 256 && vy < 320),
    ).toBe(false);
    // The street draws the dashed lane line under its arrow.
    const streetDashes = coveredStripFraction(
      batch.vertices,
      colors.roadLaneLine,
      {
        kind: "line",
        from: { x: 100, y: 112 },
        to: { x: 124, y: 112 },
      },
    );
    expect(streetDashes).toBeGreaterThan(0.3);
    expect(streetDashes).toBeLessThan(0.95);
  });

  it("cuts a narrowing's ending corner but leaves a turnaround square", () => {
    const narrowing = withRoadSpecs(createTestGameState(), [
      // End piece: joins its other half east and the street axis south. The
      // partner keeps three connections, so the street continues: a narrowing.
      {
        point: { x: 8, y: 8 },
        connections: ["east", "south"],
        avenueSide: "east",
      },
      { point: { x: 9, y: 8 }, connections: ["west", "north", "south"] },
    ]);
    const cut = buildMapBatch(narrowing, "hidden").vertices;
    // The tile centre stays asphalt in the final paint — topmost, not just
    // some asphalt triangle underneath a marking. Sampled off the centre
    // column: the terminating lane line's first dash legitimately starts at
    // the exact centre, the same phase it has all along the straight run.
    expectTopmostColor(cut, { x: 276, y: 272 }, colors.road);
    // ... and the outer corner is chamfered edge-mid to edge-mid: a kerb
    // runs just inside the new diagonal.
    expect(coversPoint(cut, colors.roadCurb, { x: 264.7, y: 264.7 })).toBe(
      true,
    );
    expect(coversPoint(cut, colors.roadCurb, { x: 260, y: 258 })).toBe(false);

    const turnaround = withRoadSpecs(createTestGameState(), [
      {
        point: { x: 8, y: 8 },
        connections: ["east", "south"],
        avenueSide: "east",
      },
      // Two connections only: a turnaround end piece, never a narrowing.
      { point: { x: 9, y: 8 }, connections: ["west", "south"] },
    ]);
    const square = buildMapBatch(turnaround, "hidden").vertices;
    expectTopmostColor(square, { x: 276, y: 272 }, colors.road);
    expect(coversPoint(square, colors.roadCurb, { x: 264, y: 264 })).toBe(
      false,
    );
  });

  it("terminates a narrowing's chamfer kerb at the paved contour", () => {
    const state = eastNarrowingState();
    const batch = buildMapBatch(state, "hidden").vertices;

    // The south end tile (10,8) cuts its SE corner. The kerb belongs one
    // world px inside the chamfer, meeting the bottom and right kerbs instead
    // of projecting past them into grass.
    expectTopmostColor(batch, { x: 343, y: 279 }, colors.roadCurb);
    const grass = expectedGrass(state.map, { x: 10, y: 8 });
    for (const point of [
      { x: 336.5, y: 287.5 },
      { x: 351.5, y: 272.5 },
    ]) {
      expectTopmostPaint(batch, point, grass);
    }

    // The mirrored west end cuts the opposite diagonal (SW) with the same
    // inset termination.
    const westState = westNarrowingState();
    const west = buildMapBatch(westState, "hidden").vertices;
    expectTopmostColor(west, { x: 136.5, y: 278.5 }, colors.roadCurb);
    const westGrass = expectedGrass(westState.map, { x: 4, y: 8 });
    for (const point of [
      { x: 128.5, y: 272.5 },
      { x: 143.5, y: 287.5 },
    ]) {
      expectTopmostPaint(west, point, westGrass);
    }
  });

  it("terminates double yellow before narrowing transitions in every orientation", () => {
    const east = buildMapBatch(eastNarrowingState(), "hidden").vertices;
    for (const y of [254.5, 257.5]) {
      // Before the taper the divider is continuous ...
      expectTopmostColor(east, { x: 333, y }, colors.roadAvenueLine);
      expectTopmostColor(east, { x: 335.5, y }, colors.roadAvenueLine);
      // ... but it stops at the taper centre instead of crossing the
      // transition or the exposed end kerb.
      expectTopmostColor(east, { x: 336.5, y }, colors.road);
      expectTopmostColor(east, { x: 340, y }, colors.road);
    }
    expectTopmostColor(east, { x: 347.5, y: 257.5 }, colors.roadCurb);

    const west = buildMapBatch(westNarrowingState(), "hidden").vertices;
    for (const y of [254.5, 257.5]) {
      expectTopmostColor(west, { x: 148, y }, colors.roadAvenueLine);
      expectTopmostColor(west, { x: 144.5, y }, colors.roadAvenueLine);
      expectTopmostColor(west, { x: 143.5, y }, colors.road);
      expectTopmostColor(west, { x: 136, y }, colors.road);
    }
    expectTopmostColor(west, { x: 132.5, y: 257.5 }, colors.roadCurb);

    const south = buildMapBatch(southNarrowingState(), "hidden").vertices;
    for (const x of [254.5, 257.5]) {
      expectTopmostColor(south, { x, y: 332 }, colors.roadAvenueLine);
      expectTopmostColor(south, { x, y: 335.5 }, colors.roadAvenueLine);
      expectTopmostColor(south, { x, y: 336.5 }, colors.road);
      expectTopmostColor(south, { x, y: 340 }, colors.road);
    }
    expectTopmostColor(south, { x: 257.5, y: 347.5 }, colors.roadCurb);
  });

  it("keeps turnaround lane markings from breaking the yellow divider", () => {
    const batch = buildMapBatch(turnaroundAvenueState(), "hidden").vertices;

    // The curved end markings used to cross the lower yellow band at both
    // turnaround centres. The divider's final painted colour stays yellow.
    for (const x of [240.5, 335.5]) {
      expectTopmostColor(batch, { x, y: 290.5 }, colors.roadAvenueLine);
    }
    // The upper band was already continuous and must remain so.
    for (const x of [240, 336]) {
      expectTopmostColor(batch, { x, y: 286.5 }, colors.roadAvenueLine);
    }
    // A turnaround has no narrowing taper: both bands still run through the
    // end tile to the inset closed-end kerb rather than stopping at centre.
    // They do not paint over that exposed kerb.
    for (const y of [286.5, 290.5]) {
      expectTopmostColor(batch, { x: 232, y }, colors.roadAvenueLine);
      expectTopmostColor(batch, { x: 344, y }, colors.roadAvenueLine);
      expectTopmostColor(batch, { x: 228.5, y }, colors.roadCurb);
      expectTopmostColor(batch, { x: 347.5, y }, colors.roadCurb);
    }
  });

  it("keeps vertical turnaround markings from breaking the yellow divider", () => {
    const batch = buildMapBatch(
      verticalTurnaroundAvenueState(),
      "hidden",
    ).vertices;

    // Rotated end pairs: the outer yellow band remains continuous at both
    // turnaround centres instead of taking a white curved-marking stripe.
    for (const y of [240.5, 335.5]) {
      expectTopmostColor(batch, { x: 257.5, y }, colors.roadAvenueLine);
    }
    for (const x of [254.5, 257.5]) {
      expectTopmostColor(batch, { x, y: 232 }, colors.roadAvenueLine);
      expectTopmostColor(batch, { x, y: 344 }, colors.roadAvenueLine);
      expectTopmostColor(batch, { x, y: 228.5 }, colors.roadCurb);
      expectTopmostColor(batch, { x, y: 347.5 }, colors.roadCurb);
    }
  });

  it("does not stub narrowing lane markings across the continuing lane line", () => {
    const east = buildMapBatch(eastNarrowingState(), "hidden").vertices;
    // The east narrowing's continuing north tile has a west/east lane line.
    // Its partner-side join is not a third arm, so no vertical white stub
    // forms a T at the tile centre.
    expectTopmostColor(east, { x: 336, y: 244 }, colors.road);
    // The terminating half's first dash starts at the tile boundary, keeping
    // the line continuous with the straight run before it ends at the centre.
    expectTopmostColor(east, { x: 324, y: 272 }, colors.roadLaneLine);
    expect(
      coveredStripFraction(east, colors.roadLaneLine, {
        kind: "line",
        from: { x: 320, y: 240 },
        to: { x: 352, y: 240 },
      }),
    ).toBeGreaterThan(0.3);

    const south = buildMapBatch(southNarrowingState(), "hidden").vertices;
    // Same rule rotated: the continuing west tile keeps its north/south lane
    // line without a horizontal partner-side stub.
    expectTopmostColor(south, { x: 248, y: 336 }, colors.road);
    expect(
      coveredStripFraction(south, colors.roadLaneLine, {
        kind: "line",
        from: { x: 240, y: 320 },
        to: { x: 240, y: 352 },
      }),
    ).toBeGreaterThan(0.3);
  });

  it("emits avenue markings as few consecutive same-colour runs for Canvas2D merging", () => {
    // Canvas2D merges consecutive same-RGBA opaque shapes into one fill run.
    // Per-tile yellow/white alternation once defeated that merge (96 marking
    // runs for 48 tiles); the two-pass emission keeps it at the minimum.
    const specs: RoadSpec[] = [];
    for (const { y, side } of [
      { y: 8, side: "south" as Heading },
      { y: 9, side: "north" as Heading },
    ]) {
      for (let x = 2; x <= 25; x += 1) {
        specs.push({
          point: { x, y },
          connections:
            x === 2 ? ["east"] : x === 25 ? ["west"] : ["west", "east"],
          avenueSide: side,
        });
      }
    }
    const state = withRoadSpecs(createTestGameState(), specs);
    const batch = buildMapBatch(state);
    const vertices = batch.vertices;
    const counts = Array.from(shapeTriangleCountsOf(batch.vertices) ?? []);
    const totalTriangles = vertices.length / 18;
    const yellowKey = (o: number) =>
      `${vertices[o + 2]},${vertices[o + 3]},${vertices[o + 4]},${vertices[o + 5]}`;
    let triIndex = 0;
    let shapeIndex = 0;
    let activeKey = "";
    let markingRuns = 0;
    while (triIndex < totalTriangles) {
      const shapeTris =
        shapeIndex < counts.length ? Math.max(1, counts[shapeIndex++]!) : 1;
      const shapeEnd = Math.min(totalTriangles, triIndex + shapeTris);
      const key = yellowKey(triIndex * 18);
      if (key !== activeKey) {
        activeKey = key;
        if (key.startsWith("0.9450980") || key.startsWith("0.9098039")) {
          markingRuns += 1;
        }
      }
      triIndex = shapeEnd;
    }
    // The alternation defect produced 96; anything near that is a regression.
    expect(markingRuns).toBeLessThanOrEqual(8);
  });

  it("pulls one-way arrows clear of closed-end kerbs", () => {
    // Dead-end one-way street pointing east into its closed end at (7,8).
    // The full-length glyph's tip reaches x=248 — exactly the asphalt end,
    // overlapping the kerb spanning x 246..248. The dead-end glyph stops
    // clear of it; open tiles keep the full span.
    const state = withRoadSpecs(createTestGameState(), [
      { point: { x: 5, y: 8 }, connections: ["east"], oneWay: "east" },
      { point: { x: 6, y: 8 }, connections: ["west", "east"], oneWay: "east" },
      { point: { x: 7, y: 8 }, connections: ["west"], oneWay: "east" },
    ]);
    const arrows = buildRoadSigns(state);

    // End tile (centre x=240): the shaft still ends near the asphalt end...
    expect(coversPoint(arrows, colors.oneWayArrow, { x: 244.5, y: 272 })).toBe(
      true,
    );
    // ... but nothing reaches the kerb zone at x >= 246.
    for (const x of [246, 247, 248]) {
      expect(coversPoint(arrows, colors.oneWayArrow, { x, y: 272 })).toBe(
        false,
      );
    }
    // Mid-street tile (centre x=208) keeps the full-length arrow to x=216.
    expect(coversPoint(arrows, colors.oneWayArrow, { x: 215.5, y: 272 })).toBe(
      true,
    );
  });

  it("keeps the straight-run dash phase on dead-end half-lines", () => {
    // Tile (7,8) is a dead-end half-line from its west edge to its centre.
    // It must start a dash at the boundary just like the through run does;
    // drawing centre-to-edge leaves x=224..232 as a second gap.
    const state = withRoadSpecs(createTestGameState(), [
      { point: { x: 6, y: 8 }, connections: ["west", "east"] },
      { point: { x: 7, y: 8 }, connections: ["west"], oneWay: "east" },
    ]);
    const batch = buildMapBatch(state, "hidden").vertices;

    expectTopmostColor(batch, { x: 226, y: 272 }, colors.roadLaneLine);
    expectTopmostColor(batch, { x: 234, y: 272 }, colors.road);
  });

  it("keeps the straight-run dash phase where west and north terminations meet their lanes", () => {
    // The end piece's half-line must read as the clipped continuation of the
    // straight run: the run starts a dash at its west/north edge, so the
    // piece must end on a gap at the shared boundary. Drawing east- or
    // south-connected pieces back from the edge instead painted a dash
    // against the run's dash — one merged strip across the boundary.
    const west = buildMapBatch(westNarrowingState(), "hidden").vertices;
    // South end tile (4,8) connects east into the lane run: gap at
    // x in (152,160) beside the boundary at x=160, dash at the centre half.
    expectTopmostColor(west, { x: 158, y: 272 }, colors.road);
    expectTopmostColor(west, { x: 149, y: 272 }, colors.roadLaneLine);
    // Positive control: the lane tile's own dash starts right at the
    // boundary, continuous with the gap before it.
    expectTopmostColor(west, { x: 162, y: 272 }, colors.roadLaneLine);

    // North-ending mirror: end pair at y=6, lanes running south from it.
    const northMirror = withRoadSpecs(createTestGameState(), [
      {
        point: { x: 7, y: 6 },
        connections: ["south", "north", "east"],
        avenueSide: "east",
      },
      {
        point: { x: 8, y: 6 },
        connections: ["south", "west"],
        avenueSide: "west",
      },
      { point: { x: 7, y: 5 }, connections: ["north", "south"] },
      { point: { x: 7, y: 4 }, connections: ["south"] },
      ...[7, 8].flatMap((y) =>
        ([7, 8] as const).map((x) => ({
          point: { x, y },
          connections: ["north", "south"] as Heading[],
          avenueSide: (x === 7 ? "east" : "west") as Heading,
          oneWay: (x === 7 ? "south" : "north") as Heading,
        })),
      ),
      {
        point: { x: 7, y: 9 },
        connections: ["north"],
        avenueSide: "east",
        oneWay: "south",
      },
      {
        point: { x: 8, y: 9 },
        connections: ["north"],
        avenueSide: "west",
        oneWay: "north",
      },
    ]);
    const north = buildMapBatch(northMirror, "hidden").vertices;
    // Terminating half (8,6) connects south into the lane run: its dashes
    // start at the centre and end on a gap before the boundary at y=224.
    expectTopmostColor(north, { x: 272, y: 222 }, colors.road);
    expectTopmostColor(north, { x: 272, y: 226 }, colors.roadLaneLine);
  });

  it("clips the narrowing cut out of the shared silhouette itself", () => {
    // The drag preview asks the same builder for a chamfered fill: the cut
    // triangle is subtracted from the silhouette cells, not repainted, so
    // whatever sits under the tile (terrain, track or tree art) survives.
    const g = new SolidGeometry();
    drawRoadSilhouette(
      g,
      { x: 8, y: 8 },
      ["east", "south"],
      parseColor(colors.road),
      {
        avenueSide: "east",
        cutCorner: "northWest",
      },
    );
    const clipped = g.toFloat32Array();

    // The centre stays asphalt and coverage resumes right at the chamfer's
    // outer edge — the clip removes exactly the cut triangle.
    expect(coversPoint(clipped, colors.road, { x: 272, y: 272 })).toBe(true);
    expect(coversPoint(clipped, colors.road, { x: 270, y: 270 })).toBe(true);
    // Inside the cut triangle nothing is painted ...
    expect(coversPoint(clipped, colors.road, { x: 264, y: 260 })).toBe(false);
    expect(coversPoint(clipped, colors.road, { x: 262, y: 262 })).toBe(false);
    // ... while the untouched SW grass notch is exactly as before.
    expect(coversPoint(clipped, colors.road, { x: 258, y: 286 })).toBe(false);
  });

  it("fills the corner squares where an avenue end meets its other half", () => {
    // East-west avenue lanes at y=7/y=8 narrow at x=10 into a street that
    // continues east from the north half only. Both end tiles carry
    // `avenue_side` along their join, so the side facing the other half is
    // a real connection — the corner squares beside it must still fill.
    const state = eastNarrowingState();
    const batch = buildMapBatch(state, "hidden").vertices;

    // Inner corners where the end pair meets the straight lanes: asphalt,
    // no kerb notch. (10,7) SW and (10,8) NW sit on the lane-side seam.
    expect(coversPoint(batch, colors.road, { x: 321.6, y: 254.4 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 321.6, y: 254.4 })).toBe(
      false,
    );
    expect(coversPoint(batch, colors.road, { x: 321.6, y: 257.6 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 321.6, y: 257.6 })).toBe(
      false,
    );
    // The corners toward the continuing street fill the same way.
    expect(coversPoint(batch, colors.road, { x: 350.4, y: 254.4 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 350.4, y: 254.4 })).toBe(
      false,
    );
    // Closed-side corners stay grass: north of (10,7), south/east of (10,8).
    expect(coversPoint(batch, colors.road, { x: 350.4, y: 225.6 })).toBe(false);
    expect(coversPoint(batch, colors.road, { x: 321.6, y: 286.4 })).toBe(false);
    expect(coversPoint(batch, colors.road, { x: 350.4, y: 286.4 })).toBe(false);
  });

  it("fills the mirrored end-piece corners on the west side", () => {
    // Mirror of the narrowing above: lanes at x=5..8, end pair at x=4, the
    // street continues west from the north half.
    const state = westNarrowingState();
    const batch = buildMapBatch(state, "hidden").vertices;

    // (4,7) SE and (4,8) NE are the mirrored inner corners.
    expect(coversPoint(batch, colors.road, { x: 158.4, y: 254.4 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 158.4, y: 254.4 })).toBe(
      false,
    );
    expect(coversPoint(batch, colors.road, { x: 158.4, y: 257.6 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 158.4, y: 257.6 })).toBe(
      false,
    );
    // Closed-side corners stay grass.
    expect(coversPoint(batch, colors.road, { x: 129.6, y: 225.6 })).toBe(false);
    expect(coversPoint(batch, colors.road, { x: 158.4, y: 286.4 })).toBe(false);
  });

  it("opens an avenue arm into a junction with no gap, kerb, or corner notch", () => {
    const avenue = avenueRows([
      { y: 8, side: "south" },
      { y: 9, side: "north" },
    ]).filter((spec) => !(spec.point.x === 8 && spec.point.y === 8));
    let state = withRoadSpecs(createTestGameState(), [
      // Side street joining the north half only.
      { point: { x: 8, y: 7 }, connections: ["south"] },
      // The junction tile keeps road kind; the structure owns it below.
      { point: { x: 8, y: 8 }, connections: ["west", "east", "north"] },
      ...avenue,
    ]);
    state = withJunction(state, {
      kind: "automaticJunction",
      control: "none",
      waitingPortIds: [],
      id: "junction-avenue",
      footprint: [{ x: 8, y: 8 }],
      // No south port: that edge opens only through the avenue lane's
      // avenue_side pointing at the structure.
      ports: [
        { id: "port-west", point: { x: 8, y: 8 }, edge: "west" },
        { id: "port-east", point: { x: 8, y: 8 }, edge: "east" },
        { id: "port-north", point: { x: 8, y: 8 }, edge: "north" },
      ],
    });
    const batch = buildMapBatch(state, "hidden").vertices;

    // The junction's south edge and the lane's top edge meet with no gap.
    expect(coversPoint(batch, colors.road, { x: 272, y: 287.5 })).toBe(true);
    expect(coversPoint(batch, colors.road, { x: 272, y: 288.5 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 272, y: 287 })).toBe(false);
    expect(coversPoint(batch, colors.roadCurb, { x: 272, y: 289 })).toBe(false);
    // The corner between the avenue's two halves beside the side street is
    // asphalt, not a grass notch. The divider also keeps going beside the
    // junction tile that is the lane's other half.
    expect(coversPoint(batch, colors.road, { x: 258, y: 285 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 258, y: 285 })).toBe(false);
    for (const y of [286.5, 289.5]) {
      expectTopmostColor(batch, { x: 272, y }, colors.roadAvenueLine);
    }
    // Port centrelines stay off the avenue arms but still stub the street.
    expect(coversPoint(batch, colors.roadCenterline, { x: 264, y: 272 })).toBe(
      false,
    );
    expect(coversPoint(batch, colors.roadCenterline, { x: 280, y: 272 })).toBe(
      false,
    );
    expect(coversPoint(batch, colors.roadCenterline, { x: 272, y: 264 })).toBe(
      true,
    );
  });

  it("continues both yellow bands across the full edge beside one-sided junctions", () => {
    // Rows y=8/y=9 stay continuous, but a north-side street joins only the
    // upper half at (11,8) and a south-side street joins only the lower half
    // at (16,9). The junction tiles are still the adjacent lanes' other half,
    // so D5 keeps the divider unbroken along their whole shared edge.
    const avenue = avenueRows(
      [
        { y: 8, side: "south" },
        { y: 9, side: "north" },
      ],
      7,
      18,
    ).filter(
      (spec) =>
        !(spec.point.x === 11 && spec.point.y === 8) &&
        !(spec.point.x === 16 && spec.point.y === 9),
    );
    let state = withRoadSpecs(createTestGameState(), [
      { point: { x: 11, y: 7 }, connections: ["south"] },
      { point: { x: 16, y: 10 }, connections: ["north"] },
      { point: { x: 11, y: 8 }, connections: ["west", "east", "north"] },
      { point: { x: 16, y: 9 }, connections: ["west", "east", "south"] },
      ...avenue,
    ]);
    state = withJunction(state, {
      kind: "automaticJunction",
      control: "none",
      waitingPortIds: [],
      id: "junction-upper-half",
      footprint: [{ x: 11, y: 8 }],
      ports: [
        { id: "upper-port-west", point: { x: 11, y: 8 }, edge: "west" },
        { id: "upper-port-east", point: { x: 11, y: 8 }, edge: "east" },
        { id: "upper-port-north", point: { x: 11, y: 8 }, edge: "north" },
      ],
    });
    state = withJunction(state, {
      kind: "automaticJunction",
      control: "none",
      waitingPortIds: [],
      id: "junction-lower-half",
      footprint: [{ x: 16, y: 9 }],
      ports: [
        { id: "lower-port-west", point: { x: 16, y: 9 }, edge: "west" },
        { id: "lower-port-east", point: { x: 16, y: 9 }, edge: "east" },
        { id: "lower-port-south", point: { x: 16, y: 9 }, edge: "south" },
      ],
    });
    const batch = buildMapBatch(state, "hidden").vertices;

    for (const tileX of [11, 16]) {
      const start = tileX * tileSize;
      for (let x = start + 0.5; x < start + tileSize; x += 1) {
        for (const y of [286.5, 289.5]) {
          expectTopmostColor(batch, { x, y }, colors.roadAvenueLine);
        }
      }
    }
  });

  it("keeps the divider out of a junction crossing both avenue rows", () => {
    // A 2x2 junction occupies both rows at x=11/12. The avenue divider may
    // run right up to the structure on the approach tiles, but no yellow is
    // painted inside the junction arms themselves.
    const avenue = avenueRows(
      [
        { y: 8, side: "south" },
        { y: 9, side: "north" },
      ],
      7,
      16,
    ).filter((spec) => spec.point.x !== 11 && spec.point.x !== 12);
    const junctionTiles: RoadSpec[] = [];
    for (const x of [11, 12]) {
      for (const y of [8, 9]) {
        junctionTiles.push({
          point: { x, y },
          connections: ["north", "east", "south", "west"],
        });
      }
    }
    let state = withRoadSpecs(createTestGameState(), [
      ...avenue,
      ...junctionTiles,
      { point: { x: 11, y: 7 }, connections: ["south"] },
      { point: { x: 12, y: 7 }, connections: ["south"] },
      { point: { x: 11, y: 10 }, connections: ["north"] },
      { point: { x: 12, y: 10 }, connections: ["north"] },
    ]);
    const portDefs: Array<{ point: Point; edge: Heading }> = [
      { point: { x: 11, y: 8 }, edge: "north" },
      { point: { x: 12, y: 8 }, edge: "north" },
      { point: { x: 11, y: 9 }, edge: "south" },
      { point: { x: 12, y: 9 }, edge: "south" },
      { point: { x: 11, y: 8 }, edge: "west" },
      { point: { x: 11, y: 9 }, edge: "west" },
      { point: { x: 12, y: 8 }, edge: "east" },
      { point: { x: 12, y: 9 }, edge: "east" },
    ];
    state = withJunction(state, {
      kind: "automaticJunction",
      control: "none",
      waitingPortIds: [],
      id: "junction-both-rows",
      footprint: [
        { x: 11, y: 8 },
        { x: 12, y: 8 },
        { x: 11, y: 9 },
        { x: 12, y: 9 },
      ],
      ports: portDefs.map((port, index) => ({
        id: `both-rows-port-${index}`,
        point: port.point,
        edge: port.edge,
      })),
    });
    const batch = buildMapBatch(state, "hidden").vertices;

    for (const x of [351.5, 416.5]) {
      for (const y of [286.5, 289.5]) {
        expectTopmostColor(batch, { x, y }, colors.roadAvenueLine);
      }
    }
    const start = 11 * tileSize;
    const end = 13 * tileSize;
    for (let x = start + 0.5; x < end; x += 1) {
      for (const y of [286.5, 289.5]) {
        expect(
          coversPoint(batch, colors.roadAvenueLine, { x, y }),
          `no junction yellow at ${x},${y}`,
        ).toBe(false);
      }
    }
  });

  it("fills the inner corners where two junction tiles shadow one lane row", () => {
    // A two-tile junction in the north row of an east-west avenue takes
    // over (10,8)/(11,8); the south row's lanes at those columns keep
    // `avenue_side` pointing at the structure. Junction tiles never carry
    // the field themselves, so the mutual-pair proof cannot see the join —
    // the stored side of the junction-facing lanes is the evidence.
    const northRow: RoadSpec[] = [];
    for (const x of [7, 8, 9, 12, 13] as const) {
      northRow.push({
        point: { x, y: 8 },
        connections:
          x === 7
            ? (["east"] as Heading[])
            : x === 13
              ? (["west"] as Heading[])
              : (["west", "east"] as Heading[]),
        avenueSide: "south",
        oneWay: "east",
      });
    }
    const southRow: RoadSpec[] = [];
    for (let x = 7; x <= 13; x += 1) {
      southRow.push({
        point: { x, y: 9 },
        connections:
          x === 7
            ? (["east"] as Heading[])
            : x === 13
              ? (["west"] as Heading[])
              : (["west", "east"] as Heading[]),
        avenueSide: "north",
        oneWay: "west",
      });
    }
    let state = withRoadSpecs(createTestGameState(), [
      ...northRow,
      ...southRow,
      { point: { x: 10, y: 8 }, connections: ["west", "south", "east"] },
      { point: { x: 11, y: 8 }, connections: ["west", "east", "south"] },
    ]);
    state = withJunction(state, {
      kind: "automaticJunction",
      control: "none",
      waitingPortIds: [],
      id: "junction-shadow-row",
      footprint: [
        { x: 10, y: 8 },
        { x: 11, y: 8 },
      ],
      ports: [
        { id: "port-west", point: { x: 10, y: 8 }, edge: "west" },
        { id: "port-east", point: { x: 11, y: 8 }, edge: "east" },
      ],
    });
    const batch = buildMapBatch(state, "hidden").vertices;

    // The inner corner squares between the two junction tiles and the two
    // shadowed lanes are asphalt with no kerb notch.
    expect(coversPoint(batch, colors.road, { x: 350.4, y: 286.4 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 350.4, y: 286.4 })).toBe(
      false,
    );
    expect(coversPoint(batch, colors.road, { x: 353.6, y: 286.4 })).toBe(true);
    expect(coversPoint(batch, colors.roadCurb, { x: 353.6, y: 286.4 })).toBe(
      false,
    );
    // The outer corners keep working through the ordinary mutual pairs:
    // J1's SW via lanes (9,8)/(9,9), J2's SE via lanes (12,8)/(12,9).
    expect(coversPoint(batch, colors.road, { x: 321.6, y: 286.4 })).toBe(true);
    expect(coversPoint(batch, colors.road, { x: 382.4, y: 286.4 })).toBe(true);
  });
});

describe("buildMapBatch building layer", () => {
  it("replaces flat roofs and outlines with one footprint shadow per sprite building", () => {
    const state = placeTestBuilding(
      createTestGameState(),
      "smallHouse",
      { x: 4, y: 5 },
      0,
    );
    const batch = buildMapBatch(state);

    // No flat roof fill and no outline stroke anywhere in the scene.
    expect(verticesOfColor(batch.vertices, "#a96a52")).toHaveLength(0);
    expect(verticesOfRgba(batch.vertices, BUILDING_OUTLINE)).toHaveLength(0);
    // One solid shadow rectangle over the whole rotated footprint (2x1
    // native tiles), offset by the same +3/+3 as before.
    expect(
      hasVertexNearRgba(batch.vertices, TREE_SHADOW, 4 * 32 + 3, 5 * 32 + 3),
    ).toBe(true);
    expect(
      hasVertexNearRgba(batch.vertices, TREE_SHADOW, 6 * 32 + 3, 6 * 32 + 3),
    ).toBe(true);
    // Tree shadows survive alongside it: 30 rows per circle, 6 per rect.
    const shadowRows = verticesOfRgba(batch.vertices, TREE_SHADOW).length;
    expect((shadowRows - 6) % (TREE_CANOPY_SEGMENTS * 3)).toBe(0);
  });

  it("follows the rotated footprint at a quarter turn", () => {
    // largeHouse: native 3x2 tiles; a 90° rotation occupies 2x3 tiles and
    // the shadow rect must match that rotated footprint, not the native one.
    const state = placeTestBuilding(
      createTestGameState(),
      "largeHouse",
      { x: 4, y: 3 },
      90,
    );
    const batch = buildMapBatch(state);

    expect(
      hasVertexNearRgba(batch.vertices, TREE_SHADOW, 4 * 32 + 3, 3 * 32 + 3),
    ).toBe(true);
    expect(
      hasVertexNearRgba(batch.vertices, TREE_SHADOW, 6 * 32 + 3, 6 * 32 + 3),
    ).toBe(true);
    // The unrotated 3x2 far corner stays shadow-free.
    expect(
      hasVertexNearRgba(batch.vertices, TREE_SHADOW, 7 * 32 + 3, 5 * 32 + 3),
    ).toBe(false);
  });

  it("skips shadow, pad and outline for bus stops and metro stations", () => {
    const base = createTestGameState();
    const baseShadowRows = verticesOfRgba(
      buildMapBatch(base, "hidden").vertices,
      TREE_SHADOW,
    ).length;
    // Place the transit building on a tile without a tree, so the baseline
    // shadow count would be unchanged by any placement that adds no rect.
    const treeTiles = new Set(
      spriteRowsOf(buildMapBatch(base, "hidden").sprites).map(
        (row) =>
          `${Math.floor(row[0]! / tileSize)},${Math.floor(row[1]! / tileSize)}`,
      ),
    );
    const target = base.map.tiles.find(
      (tile) =>
        tile.kind === "empty" &&
        tile.area === undefined &&
        !treeTiles.has(`${tile.x},${tile.y}`),
    );
    expect(target).toBeDefined();

    for (const type of ["busStop", "metroStation"] as const) {
      const batch = buildMapBatch(
        placeTestBuilding(base, type, target!, 0),
        "hidden",
      );
      // No detached 32x32 shadow square, no flat pad, no outline: the
      // procedural transitBatch marker stays alone over terrain.
      expect(verticesOfRgba(batch.vertices, TREE_SHADOW)).toHaveLength(
        baseShadowRows,
      );
      expect(verticesOfRgba(batch.vertices, BUILDING_OUTLINE)).toHaveLength(0);
      expect(
        verticesOfRgba(batch.vertices, parseColor("#e8734f")),
      ).toHaveLength(0);
      expect(
        verticesOfRgba(batch.vertices, parseColor("#3d7fd4")),
      ).toHaveLength(0);
      // And no sprite instance either — only tree rows remain.
      expect(
        spriteRowsOf(batch.sprites).every(
          (row) =>
            row[7]! >= TREE_SPRITE_LAYER_BASE &&
            row[7]! < TREE_SPRITE_LAYER_BASE + TREE_SPRITE_URLS.length,
        ),
      ).toBe(true);
    }
  });
});

function spriteRowsOf(sprites: Float32Array): number[][] {
  const rows: number[][] = [];
  for (
    let offset = 0;
    offset < sprites.length;
    offset += SPRITE_INSTANCE_FLOATS
  ) {
    rows.push(
      Array.from(sprites.slice(offset, offset + SPRITE_INSTANCE_FLOATS)),
    );
  }
  return rows;
}

const TREE_SHADOW = parseColor("rgba(74, 56, 34, 0.25)");
const BUILDING_OUTLINE = parseColor("rgba(17, 24, 32, 0.45)");

/** Tree sprite rows carry a tree layer (0-2); trees are emitted first, so
 *  they replace the old canopy-circle count in these fixtures. */
function treeRowCount(sprites: Float32Array): number {
  return spriteRowsOf(sprites).filter((row) => row[7]! < 3).length;
}

describe("buildMapBatch sprite instances", () => {
  it("returns solid vertices and sprite rows from one deterministic build", () => {
    const state = createTestGameState();
    const first = buildMapBatch(state, "hidden");
    const second = buildMapBatch(state, "hidden");
    expect(first.sprites.length % SPRITE_INSTANCE_FLOATS).toBe(0);
    expect(second.vertices).toEqual(first.vertices);
    expect(second.sprites).toEqual(first.sprites);
  });

  it("emits one tree sprite per canopy with all three variants and 12-18px extents", () => {
    // Empty-state edge of the tree invariants: with no buildings, zones or
    // roads every sprite row is a tree. The same deterministic checks are
    // also exercised against an actual Small Town snapshot built by the
    // real Rust sandbox (WASM) in tests/runtime/smallTownSpriteBatch.test.ts,
    // which this jsdom project cannot load.
    const state = createTestGameState();
    const batch = buildMapBatch(state, "hidden");
    const rows = spriteRowsOf(batch.sprites);
    const treeRows = rows.slice(0, treeRowCount(batch.sprites));
    // The default state places no buildings: every sprite row is a tree.
    expect(rows).toHaveLength(treeRowCount(batch.sprites));
    expect(treeRows.length).toBeGreaterThan(0);
    expect(new Set(treeRows.map((row) => row[7]))).toEqual(new Set([0, 1, 2]));
    for (const [
      x,
      y,
      angle,
      hx,
      hy,
      su,
      sv,
      ,
      r,
      g,
      b,
      a,
      cx,
      cy,
    ] of treeRows) {
      expect(angle).toBe(0);
      expect(hx).toBeGreaterThanOrEqual(TREE_MIN_RADIUS);
      expect(hx).toBeLessThanOrEqual(TREE_MIN_RADIUS + TREE_RADIUS_SPAN);
      expect(hy).toBe(hx);
      expect(su).toBeCloseTo(192 / SPRITE_ATLAS_WIDTH, 6);
      expect(sv).toBeCloseTo(192 / SPRITE_ATLAS_HEIGHT, 6);
      expect([r, g, b, a]).toEqual([1, 1, 1, 1]);
      // Trailing clip-scale slots belong to the host projection.
      expect(cx).toBe(0);
      expect(cy).toBe(0);
      const tile = state.map.tiles.find(
        (candidate) =>
          Math.abs(candidate.x * tileSize + tileSize / 2 - x) <= tileSize &&
          Math.abs(candidate.y * tileSize + tileSize / 2 - y) <= tileSize,
      );
      expect(tile).toBeDefined();
    }
  });

  it("drops the tree sprite (not a building sprite) where its tile is zoned or built on", () => {
    const state = createTestGameState();
    const before = buildMapBatch(state, "hidden");
    const rows = spriteRowsOf(before.sprites);
    const treeRows = rows.slice(0, treeRowCount(before.sprites));
    const target = treeRows[0]!;
    const tileX = Math.floor(target[0]! / tileSize);
    const tileY = Math.floor(target[1]! / tileSize);

    const zoned = buildMapBatch(
      withAreas(state, "residential", [{ x: tileX, y: tileY }]),
      "hidden",
    );
    expect(spriteRowsOf(zoned.sprites)).toHaveLength(rows.length - 1);
    // busStop keeps no sprite instance: its procedural marker stays alone.
    const built = buildMapBatch(
      placeTestBuilding(state, "busStop", { x: tileX, y: tileY }, 0),
      "hidden",
    );
    expect(spriteRowsOf(built.sprites)).toHaveLength(rows.length - 1);
  });

  it("draws water, a sandy edge without trees, and unbuilt parks as a lawn", () => {
    const base = createTestGameState();
    // The whole left column is water, so column 1 is its beach.
    const state = withAreas(
      {
        ...base,
        map: {
          ...base.map,
          tiles: base.map.tiles.map((tile) =>
            tile.x === 0 ? { ...tile, kind: "water" as const } : tile,
          ),
        },
      },
      "park",
      [{ x: 8, y: 8 }],
    );
    const batch = buildMapBatch(state, "hidden");
    const tilesOf = (css: string) =>
      new Set(
        verticesOfColor(batch.vertices, css).map(([x]) =>
          Math.floor(x! / tileSize),
        ),
      );
    // Each tile's own quad reaches its right edge, so columns come in pairs.
    expect(tilesOf(colors.water)).toEqual(new Set([0, 1]));
    expect(tilesOf(colors.beach)).toEqual(new Set([1, 2]));
    expect(tilesOf(colors.parkLawn)).toEqual(new Set([8, 9]));
    expect(verticesOfColor(batch.vertices, colors.waterWave)).not.toHaveLength(
      0,
    );
    const treeColumns = spriteRowsOf(batch.sprites).map((row) =>
      Math.floor(row[0]! / tileSize),
    );
    expect(Math.min(...treeColumns)).toBeGreaterThan(1);
  });

  it("emits one unrotated-extent instance per building at 0/90/180/270", () => {
    // largeHouse: native 3x2 tiles. A 90/270 rotation occupies 2x3 tiles
    // but the half-extents and uv stay the unrotated native footprint.
    const expected = {
      0: { center: [5.5, 4], angle: 0 },
      90: { center: [5, 4.5], angle: Math.PI / 2 },
      180: { center: [5.5, 4], angle: Math.PI },
      270: { center: [5, 4.5], angle: (3 * Math.PI) / 2 },
    } as const;
    for (const rotation of [0, 90, 180, 270] as const) {
      const state = placeTestBuilding(
        createTestGameState(),
        "largeHouse",
        { x: 4, y: 3 },
        rotation,
      );
      const batch = buildMapBatch(state, "hidden");
      const rows = spriteRowsOf(batch.sprites);
      expect(rows).toHaveLength(treeRowCount(batch.sprites) + 1);
      const [x, y, angle, hx, hy, su, sv, layer] = rows[rows.length - 1]!;
      const want = expected[rotation];
      expect(x).toBeCloseTo(want.center[0] * tileSize, 6);
      expect(y).toBeCloseTo(want.center[1] * tileSize, 6);
      expect(angle).toBeCloseTo(want.angle, 6);
      expect(hx).toBe((BUILDING_CATALOG.largeHouse.width * tileSize) / 2);
      expect(hy).toBe((BUILDING_CATALOG.largeHouse.height * tileSize) / 2);
      expect(su).toBeCloseTo(
        (BUILDING_CATALOG.largeHouse.width * SPRITE_TEXELS_PER_TILE) /
          SPRITE_ATLAS_WIDTH,
        6,
      );
      expect(sv).toBeCloseTo(
        (BUILDING_CATALOG.largeHouse.height * SPRITE_TEXELS_PER_TILE) /
          SPRITE_ATLAS_HEIGHT,
        6,
      );
      expect(layer).toBe(BUILDING_SPRITE_LAYERS.largeHouse);
    }
  });

  it("derives uv scale from each building's native catalog footprint", () => {
    const state = placeTestBuilding(
      createTestGameState(),
      "smallHouse",
      { x: 2, y: 2 },
      0,
    );
    const batch = buildMapBatch(state, "hidden");
    const rows = spriteRowsOf(batch.sprites);
    const [su, sv, layer] = rows[rows.length - 1]!.slice(5, 8);
    expect(su).toBeCloseTo(384 / SPRITE_ATLAS_WIDTH, 6);
    expect(sv).toBeCloseTo(192 / SPRITE_ATLAS_HEIGHT, 6);
    expect(layer).toBe(BUILDING_SPRITE_LAYERS.smallHouse);
  });
});

describe("bus lanes", () => {
  // Tile rows y=7 (224..256) and y=8 (256..288): the outer lanes are the
  // strips just inside the north and south kerbs.
  const OUTER_NORTH = 234;
  const OUTER_SOUTH = 278;
  const INNER_NORTH = 246;
  const INNER_SOUTH = 266;

  it("paints the outer lane of both halves and leaves the inner one grey", () => {
    const { vertices } = buildMapBatch(busLaneState(), "hidden");
    for (const x of [5, 6, 7]) {
      const middle = x * tileSize + tileSize / 2;
      expectTopmostColor(
        vertices,
        { x: middle, y: OUTER_NORTH },
        colors.roadBusLane,
      );
      expectTopmostColor(
        vertices,
        { x: middle, y: OUTER_SOUTH },
        colors.roadBusLane,
      );
      expectTopmostColor(vertices, { x: middle, y: INNER_NORTH }, colors.road);
      expectTopmostColor(vertices, { x: middle, y: INNER_SOUTH }, colors.road);
    }
  });

  it("keeps plain avenue tiles and marked end pieces grey", () => {
    const { vertices } = buildMapBatch(busLaneState(), "hidden");
    for (const x of [4, 8]) {
      const point = { x: x * tileSize + 10, y: OUTER_NORTH };
      expectTopmostColor(vertices, point, colors.road);
    }
  });

  it("closes the bus lane off with a solid line where an avenue has dashes", () => {
    const { vertices } = buildMapBatch(busLaneState(), "hidden");
    const line = (x: number, topmost: string) =>
      expectTopmostColor(vertices, { x, y: 240 }, topmost);
    // A dash covers the first half of each 16px period, a gap the second.
    line(4 * tileSize + 4, colors.roadLaneLine);
    line(4 * tileSize + 12, colors.road);
    line(6 * tileSize + 4, colors.roadLaneLine);
    line(6 * tileSize + 12, colors.roadLaneLine);
  });
});
