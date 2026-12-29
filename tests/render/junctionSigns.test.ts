import { describe, expect, it } from "vitest";
import {
  ROAD_DIRECTION_OFFSET,
  type DrivingSide,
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

function mapWith(
  control: JunctionControl,
  arms: Arm[],
  drivingSide: DrivingSide = "right",
): GameMap {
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
    drivingSide,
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
/** The same south-row avenue lane, as a left-side city stores it: westbound,
 *  with the double yellow still on its north. */
const LEFT_AVENUE_ARM: Arm = {
  x: 2,
  y: 4,
  side: "east",
  oneWay: "west",
  avenueSide: "north",
  waits: true,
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

  it("puts a give-way sign on the other side of a street on the left", () => {
    const data = signs(mapWith("giveWay", STREET_ARMS, "left"));

    // The southbound sign now sits east of its lane, the northbound's west.
    expect(tilesWith(data, colors.giveWaySign)).toEqual(["2,5", "4,2"]);
    expect(tilesWith(data, colors.trafficLight)).toEqual([]);
  });

  it("puts a give-way sign on the other side of an avenue lane on the left", () => {
    const [, , , rightBottom] = bounds(
      signs(mapWith("giveWay", [LEFT_AVENUE_ARM])),
    );
    const [, leftTop] = bounds(
      signs(mapWith("giveWay", [LEFT_AVENUE_ARM], "left")),
    );

    // Tile (2,4) spans y 128 to 160; its middle is y 144. The same westbound
    // lane's sign crosses it: north of the middle on the right, south on
    // the left.
    expect(rightBottom).toBeLessThan(144);
    expect(leftTop).toBeGreaterThan(144);
  });

  it("draws a stop line on the other side of a street on the left", () => {
    const [left, top, right, bottom] = bounds(
      lines(mapWith("lights", [STREET_ARMS[0]!], "left")),
    );

    // Tile (3,2) spans x 96 to 128 and ends at y 96; its middle is x 112.
    // The line spans 112 + 3 to 112 + 10, the mirror of the right side.
    expect(left).toBeGreaterThan(112);
    expect(right).toBeCloseTo(112 + ROAD_EDGE);
    expect(top).toBeGreaterThan(90);
    expect(bottom).toBeLessThan(96);
  });

  it("draws an avenue's stop line on the other side on the left", () => {
    const [rightLeft, rightTop, rightRight, rightBottom] = bounds(
      lines(mapWith("lights", [LEFT_AVENUE_ARM])),
    );
    const [left, top, right, bottom] = bounds(
      lines(mapWith("lights", [LEFT_AVENUE_ARM], "left")),
    );

    // Tile (2,4) spans y 128 to 160; its middle is y 144. The x bounds stay
    // and the y bounds mirror the right-side ones about the middle.
    expect(left).toBeCloseTo(rightLeft);
    expect(right).toBeCloseTo(rightRight);
    expect(top).toBeCloseTo(288 - rightBottom);
    expect(bottom).toBeCloseTo(288 - rightTop);
  });
});
