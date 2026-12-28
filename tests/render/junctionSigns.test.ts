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

/** A road tile outside the junction, and the side of the junction it is on. */
interface Arm extends Partial<Tile> {
  x: number;
  y: number;
  side: Heading;
}

function mapWith(control: JunctionControl, arms: Arm[]): GameMap {
  const tiles: Tile[] = Array.from({ length: SIZE * SIZE }, (_, index) => ({
    id: `tile-${index}`,
    x: index % SIZE,
    y: Math.floor(index / SIZE),
    kind: "empty",
    roadConnections: [],
  }));
  const ports = arms.map(({ side, ...lane }) => {
    Object.assign(tiles[lane.y * SIZE + lane.x]!, { kind: "road", ...lane });
    const out = ROAD_DIRECTION_OFFSET[side];
    const point = { x: lane.x - out.x, y: lane.y - out.y };
    return { id: `${point.x}-${point.y}-${side}`, point, edge: side };
  });
  return {
    width: SIZE,
    height: SIZE,
    tiles,
    roadStructures: [
      {
        kind: "automaticJunction",
        control,
        id: "junction",
        footprint: ports.map((port) => port.point),
        ports,
      },
    ],
  };
}

/** An avenue along rows 3 and 4 that crosses a street in column 3. */
const STREET_ARMS: Arm[] = [
  { x: 3, y: 2, side: "north" },
  { x: 3, y: 5, side: "south" },
];
const AVENUE_ARMS: Arm[] = [
  { x: 2, y: 3, side: "west", oneWay: "west", avenueSide: "south" },
  { x: 2, y: 4, side: "west", oneWay: "east", avenueSide: "north" },
  { x: 4, y: 3, side: "east", oneWay: "west", avenueSide: "south" },
  { x: 4, y: 4, side: "east", oneWay: "east", avenueSide: "north" },
];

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
  it("puts a give-way sign to the right of each street arm and none on the avenue", () => {
    const data = signs(mapWith("giveWay", [...STREET_ARMS, ...AVENUE_ARMS]));

    // Southbound drivers have the west on their right, northbound the east.
    expect(tilesWith(data, colors.giveWaySign)).toEqual(["2,2", "4,5"]);
    expect(tilesWith(data, colors.trafficLight)).toEqual([]);
  });

  it("puts no give-way sign beside a roundabout that touches the junction", () => {
    const ring: Arm = {
      x: 4,
      y: 3,
      side: "east",
      oneWay: "west",
      roadStructureId: "roundabout",
    };
    const map = mapWith("giveWay", [ring]);

    expect(signs(map)).toHaveLength(0);
    expect(lines(map)).toHaveLength(0);
  });

  it("puts traffic lights only where vehicles come in", () => {
    const data = signs(
      mapWith("lights", [
        ...AVENUE_ARMS,
        { x: 3, y: 2, side: "north", oneWay: "north" },
        { x: 3, y: 5, side: "south", oneWay: "north" },
      ]),
    );

    // Eastbound, westbound and northbound; the northern street only leaves.
    expect(tilesWith(data, colors.trafficLight)).toEqual(["2,5", "4,2", "4,5"]);
    expect(tilesWith(data, colors.giveWaySign)).toEqual([]);
  });

  it("draws nothing where nobody waits", () => {
    const map = mapWith("none", [...STREET_ARMS, ...AVENUE_ARMS]);

    expect(signs(map)).toHaveLength(0);
    expect(lines(map)).toHaveLength(0);
  });

  it("draws the stop line across the side of the road that drives in", () => {
    const [left, top, right, bottom] = bounds(
      lines(mapWith("giveWay", [STREET_ARMS[0]!])),
    );

    // Tile (3,2) spans x 96 to 128 and ends at y 96; its middle is x 112.
    expect(left).toBeCloseTo(112 - ROAD_EDGE);
    expect(right).toBeLessThan(112);
    expect(top).toBeGreaterThan(90);
    expect(bottom).toBeLessThan(96);
  });
});
