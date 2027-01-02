import { describe, expect, it } from "vitest";
import {
  UNDERGROUND_TUNNEL_CASING_COLOR,
  UNDERGROUND_TUNNEL_COLOR,
  UNDERGROUND_VEIL_COLOR,
  drawUndergroundView,
  isUndergroundView,
} from "../../src/render/webgpu/undergroundView";
import {
  SOLID_VERTEX_FLOATS,
  SolidGeometry,
  parseColor,
} from "../../src/render/webgpu/primitives";
import { tileSize } from "../../src/render/boardTransform";
import { createUiState, type UiState } from "../../src/ui/uiState";
import { createDraft } from "../../src/ui/routeDraft";
import { createTestGameState } from "../helpers/gameState";
import { withTracks } from "../helpers/mapFixtures";
import { coversRgba, topmostCover } from "../helpers/vertexCoverage";

const EPSILON = 1e-4;

function rowsOf(data: Float32Array): number[][] {
  const rows: number[][] = [];
  for (let offset = 0; offset < data.length; offset += SOLID_VERTEX_FLOATS) {
    rows.push(Array.from(data.slice(offset, offset + SOLID_VERTEX_FLOATS)));
  }
  return rows;
}

function sameColor(row: number[], css: string): boolean {
  const expected = parseColor(css);
  return row
    .slice(2, 6)
    .every((value, index) => Math.abs(value - expected[index]!) < EPSILON);
}

function buildUnderground(
  points: ReadonlyArray<{ x: number; y: number }>,
  uiOverrides: Partial<UiState> = { activeTool: "track" },
): Float32Array<ArrayBuffer> {
  const state = withTracks(createTestGameState(), [...points]);
  const g = new SolidGeometry();
  drawUndergroundView(g, state, { ...createUiState(), ...uiOverrides });
  return g.toFloat32Array();
}

describe("isUndergroundView", () => {
  it.each(["track", "removeTrack", "metroStation"] as const)(
    "returns true when activeTool is %s",
    (activeTool) => {
      expect(isUndergroundView({ ...createUiState(), activeTool })).toBe(true);
    },
  );

  it("returns true while creating or editing a metro line", () => {
    expect(
      isUndergroundView({
        ...createUiState(),
        routeDraft: createDraft("metro", 1),
      }),
    ).toBe(true);
    expect(
      isUndergroundView({
        ...createUiState(),
        routeDraft: {
          ...createDraft("metro", 2),
          source: { kind: "edit", routeId: "metro-001", expectedRevision: 1 },
        },
      }),
    ).toBe(true);
  });

  it("returns false for bus drafts, selected metro lines, and surface tools", () => {
    expect(
      isUndergroundView({
        ...createUiState(),
        routeDraft: createDraft("bus", 1),
      }),
    ).toBe(false);
    expect(
      isUndergroundView({
        ...createUiState(),
        selectedRouteId: "metro-001",
      }),
    ).toBe(false);
    for (const activeTool of [
      "inspect",
      "remove",
      "road",
      "roundabout",
      "area",
      "busStop",
      "busRoute",
      "metroLine",
    ] as const) {
      expect(isUndergroundView({ ...createUiState(), activeTool })).toBe(false);
    }
  });
});

function expectCloseRgba(
  actual: readonly number[] | null,
  expected: readonly number[],
): void {
  expect(actual).not.toBeNull();
  expected.forEach((value, index) => {
    expect(actual![index]).toBeCloseTo(value, 5);
  });
}

describe("drawUndergroundView", () => {
  const veil = parseColor(UNDERGROUND_VEIL_COLOR);
  const casing = parseColor(UNDERGROUND_TUNNEL_CASING_COLOR);
  const purple = parseColor(UNDERGROUND_TUNNEL_COLOR);

  it("emits nothing when the underground view is off", () => {
    const vertices = buildUnderground([{ x: 4, y: 4 }], {
      activeTool: "inspect",
    });
    expect(vertices).toHaveLength(0);
  });

  it("emits a light veil strictly covering the playable board before any tunnel geometry", () => {
    const state = withTracks(createTestGameState(), [{ x: 4, y: 4 }]);
    const g = new SolidGeometry();
    drawUndergroundView(g, state, { ...createUiState(), activeTool: "track" });
    const vertices = g.toFloat32Array();
    const rows = rowsOf(vertices);

    // First two triangles (6 vertices) are the surface veil covering [0,0,W,H].
    const veilRows = rows.slice(0, 6);
    expect(
      veilRows.every((row) => sameColor(row, UNDERGROUND_VEIL_COLOR)),
    ).toBe(true);
    expect(Math.min(...veilRows.map((row) => row[0]!))).toBe(0);
    expect(Math.min(...veilRows.map((row) => row[1]!))).toBe(0);
    expect(Math.max(...veilRows.map((row) => row[0]!))).toBe(
      state.map.width * tileSize,
    );
    expect(Math.max(...veilRows.map((row) => row[1]!))).toBe(
      state.map.height * tileSize,
    );
    // Decorative rim outside the board stays unveiled.
    expect(coversRgba(vertices, veil, { x: -4, y: 16 })).toBe(false);
    // All casing vertices precede all purple dash vertices.
    const firstCasing = rows.findIndex((row) =>
      sameColor(row, UNDERGROUND_TUNNEL_CASING_COLOR),
    );
    let lastCasing = -1;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (sameColor(rows[i]!, UNDERGROUND_TUNNEL_CASING_COLOR)) {
        lastCasing = i;
        break;
      }
    }
    const firstPurple = rows.findIndex((row) =>
      sameColor(row, UNDERGROUND_TUNNEL_COLOR),
    );
    expect(firstCasing).toBe(6);
    expect(lastCasing).toBeLessThan(firstPurple);
  });

  it("draws an isolated track tile as a centered white casing and purple mark with no phantom arms", () => {
    // Tile (4,4) center = (144, 144).
    const vertices = buildUnderground([{ x: 4, y: 4 }]);
    expect(coversRgba(vertices, purple, { x: 144, y: 144 })).toBe(true);
    expect(coversRgba(vertices, casing, { x: 144 - 5.5, y: 144 })).toBe(true);
    expect(coversRgba(vertices, casing, { x: 144 + 5.5, y: 144 })).toBe(true);
    expect(coversRgba(vertices, casing, { x: 144, y: 144 - 5.5 })).toBe(true);
    expect(coversRgba(vertices, casing, { x: 144, y: 144 + 5.5 })).toBe(true);
    // Beyond the centered cap (half-width 7), no arm reaches toward any edge.
    for (const point of [
      { x: 144 + 12, y: 144 },
      { x: 144 - 12, y: 144 },
      { x: 144, y: 144 + 12 },
      { x: 144, y: 144 - 12 },
    ]) {
      expect(coversRgba(vertices, casing, point)).toBe(false);
      expect(coversRgba(vertices, purple, point)).toBe(false);
    }
  });

  it("joins endpoints and straight east-west / north-south tunnels with continuous casing and periodic dashes", () => {
    // East-west: (3,4) — (4,4) — (5,4). Seam between (3,4) and (4,4) is x=128.
    const ew = buildUnderground([
      { x: 3, y: 4 },
      { x: 4, y: 4 },
      { x: 5, y: 4 },
    ]);
    // White casing runs cleanly through tile center, gap, and seam.
    expect(coversRgba(ew, casing, { x: 128, y: 144 + 5.5 })).toBe(true);
    // Dash straddles the shared seam (x=128) and stops for the gap at x=120.
    expectCloseRgba(topmostCover(ew, { x: 128, y: 144 }), purple);
    expectCloseRgba(topmostCover(ew, { x: 120, y: 144 }), casing);
    expectCloseRgba(topmostCover(ew, { x: 144, y: 144 }), purple);
    // Outer west endpoint of (3,4) (center x=112) has no phantom west branch.
    expect(coversRgba(ew, casing, { x: 112 - 12, y: 144 })).toBe(false);
    // No phantom north/south arms on middle tile (4,4).
    expect(coversRgba(ew, casing, { x: 144, y: 144 - 12 })).toBe(false);
    expect(coversRgba(ew, casing, { x: 144, y: 144 + 12 })).toBe(false);

    // North-south: (4,3) — (4,4) — (4,5). Seam between (4,3) and (4,4) is y=128.
    const ns = buildUnderground([
      { x: 4, y: 3 },
      { x: 4, y: 4 },
      { x: 4, y: 5 },
    ]);
    expectCloseRgba(topmostCover(ns, { x: 144, y: 128 }), purple);
    expectCloseRgba(topmostCover(ns, { x: 144, y: 120 }), casing);
    expect(coversRgba(ns, casing, { x: 144 - 12, y: 144 })).toBe(false);
    expect(coversRgba(ns, casing, { x: 144 + 12, y: 144 })).toBe(false);
  });

  it("joins corners, T-junctions, and 4-way crossings cleanly with no phantom branches", () => {
    // Corner at (5,5) connecting west (4,5) and north (5,4).
    const corner = buildUnderground([
      { x: 5, y: 5 },
      { x: 4, y: 5 },
      { x: 5, y: 4 },
    ]);
    // Center (176, 176): purple with W/N arms only; no E/S arms.
    expectCloseRgba(topmostCover(corner, { x: 176, y: 176 }), purple);
    expectCloseRgba(topmostCover(corner, { x: 176 - 14, y: 176 }), purple);
    expectCloseRgba(topmostCover(corner, { x: 176, y: 176 - 14 }), purple);
    expect(coversRgba(corner, casing, { x: 176 + 12, y: 176 })).toBe(false);
    expect(coversRgba(corner, casing, { x: 176, y: 176 + 12 })).toBe(false);

    // T-junction at (5,5) connecting W (4,5), E (6,5), N (5,4) — no S arm.
    const tee = buildUnderground([
      { x: 5, y: 5 },
      { x: 4, y: 5 },
      { x: 6, y: 5 },
      { x: 5, y: 4 },
    ]);
    expectCloseRgba(topmostCover(tee, { x: 176 - 14, y: 176 }), purple);
    expectCloseRgba(topmostCover(tee, { x: 176 + 14, y: 176 }), purple);
    expectCloseRgba(topmostCover(tee, { x: 176, y: 176 - 14 }), purple);
    expect(coversRgba(tee, casing, { x: 176, y: 176 + 12 })).toBe(false);

    // 4-way crossing at (5,5).
    const cross = buildUnderground([
      { x: 5, y: 5 },
      { x: 4, y: 5 },
      { x: 6, y: 5 },
      { x: 5, y: 4 },
      { x: 5, y: 6 },
    ]);
    for (const point of [
      { x: 176 - 14, y: 176 },
      { x: 176 + 14, y: 176 },
      { x: 176, y: 176 - 14 },
      { x: 176, y: 176 + 14 },
    ]) {
      expectCloseRgba(topmostCover(cross, point), purple);
    }
  });
});
