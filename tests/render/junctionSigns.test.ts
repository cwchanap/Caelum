import { describe, expect, it } from "vitest";
import {
  ROAD_DIRECTION_OFFSET,
  type GameMap,
  type Heading,
  type JunctionControl,
  type Tile,
} from "../../src/domain/types";
import { colors } from "../../src/render/colors";
import {
  drawJunctionSigns,
  drawStopLines,
} from "../../src/render/webgpu/junctionSigns";
import { SolidGeometry, parseColor } from "../../src/render/webgpu/primitives";

const SIZE = 8;
const ROAD_EDGE = 10;

/** A road tile outside the junction, the side of the junction it is on, and
 *  whether Rust says its vehicles wait. */
interface Arm extends Partial<Tile> {
  x: number;
  y: number;
  side: Heading;
  waits: boolean;
}

function mapWith(control: JunctionControl, arms: Arm[]): GameMap {
  const tiles: Tile[] = Array.from({ length: SIZE * SIZE }, (_, index) => ({
    id: `tile-${index}`,
    x: index % SIZE,
    y: Math.floor(index / SIZE),
    kind: "empty",
    roadConnections: [],
  }));
  const waitingPortIds: string[] = [];
  const ports = arms.map(({ side, waits, ...lane }) => {
    Object.assign(tiles[lane.y * SIZE + lane.x]!, { kind: "road", ...lane });
    const out = ROAD_DIRECTION_OFFSET[side];
    const point = { x: lane.x - out.x, y: lane.y - out.y };
    const id = `${point.x}-${point.y}-${side}`;
    if (waits) waitingPortIds.push(id);
    return { id, point, edge: side };
  });
  return {
    width: SIZE,
    height: SIZE,
    drivingSide: "right" as const,
    tiles,
    roadStructures: [
      {
        kind: "automaticJunction",
        control,
        waitingPortIds,
        id: "junction",
        footprint: ports.map((port) => port.point),
        ports,
      },
    ],
  };
}

/** A street in column 3 that gives way to an avenue along rows 3 and 4. */
const STREET_ARMS: Arm[] = [
  { x: 3, y: 2, side: "north", waits: true },
  { x: 3, y: 5, side: "south", waits: true },
];
const AVENUE_ARM: Arm = {
  x: 2,
  y: 4,
  side: "west",
  oneWay: "east",
  avenueSide: "north",
  waits: false,
};

function draw(paint: (g: SolidGeometry) => void): Float32Array {
  const g = new SolidGeometry();
  paint(g);
  return g.toFloat32Array();
}

const signs = (map: GameMap) => draw((g) => drawJunctionSigns(g, map));
const lines = (map: GameMap) => draw((g) => drawStopLines(g, map, ROAD_EDGE));

/** The tiles that hold the corners of shapes in one colour. */
function tilesWith(data: Float32Array, css: string): string[] {
  const color = parseColor(css).map(Math.fround);
  const tiles = new Set<string>();
  for (let at = 0; at < data.length; at += 6) {
    if (color.every((channel, index) => data[at + 2 + index] === channel)) {
      tiles.add(
        `${Math.floor(data[at]! / 32)},${Math.floor(data[at + 1]! / 32)}`,
      );
    }
  }
  return [...tiles].sort();
}

function bounds(data: Float32Array): number[] {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let at = 0; at < data.length; at += 6) {
    xs.push(data[at]!);
    ys.push(data[at + 1]!);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

describe("junction signs", () => {
  it("puts a give-way sign to the right of the lanes that wait", () => {
    const data = signs(mapWith("giveWay", [...STREET_ARMS, AVENUE_ARM]));

    // Southbound drivers have the west on their right, northbound the east.
    expect(tilesWith(data, colors.giveWaySign)).toEqual(["2,2", "4,5"]);
    expect(tilesWith(data, colors.trafficLight)).toEqual([]);
  });

  it("puts traffic lights to the right of the lanes that wait", () => {
    const data = signs(
      mapWith("lights", [
        { ...AVENUE_ARM, waits: true },
        { x: 4, y: 3, side: "east", oneWay: "west", waits: true },
        { x: 3, y: 2, side: "north", oneWay: "north", waits: false },
      ]),
    );

    expect(tilesWith(data, colors.trafficLight)).toEqual(["2,5", "4,2"]);
    expect(tilesWith(data, colors.giveWaySign)).toEqual([]);
  });

  it("draws nothing where nobody waits", () => {
    const map = mapWith("none", [AVENUE_ARM]);

    expect(signs(map)).toHaveLength(0);
    expect(lines(map)).toHaveLength(0);
  });

  it("draws a street's stop line across the side that drives in", () => {
    const [left, top, right, bottom] = bounds(
      lines(mapWith("giveWay", [STREET_ARMS[0]!])),
    );

    // Tile (3,2) spans x 96 to 128 and ends at y 96; its middle is x 112.
    expect(left).toBeCloseTo(112 - ROAD_EDGE);
    expect(right).toBeLessThan(112);
    expect(top).toBeGreaterThan(90);
    expect(bottom).toBeLessThan(96);
  });

  it("draws an avenue's stop line up to the double yellow", () => {
    const [left, top, right, bottom] = bounds(
      lines(mapWith("lights", [{ ...AVENUE_ARM, waits: true }])),
    );

    // Tile (2,4) ends at x 96 and spans y 128 to 160; the other half is north.
    expect(left).toBeGreaterThan(90);
    expect(right).toBeLessThan(96);
    expect(top).toBeGreaterThan(128);
    expect(top).toBeLessThan(134);
    expect(bottom).toBeCloseTo(144 + ROAD_EDGE);
  });
});
