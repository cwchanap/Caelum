import {
  OPPOSITE_HEADING,
  ROAD_DIRECTION_OFFSET,
  type GameMap,
  type Heading,
  type JunctionControl,
  type Point,
  type Tile,
} from "../../domain/types";
import { tileSize } from "../boardTransform";
import { colors } from "../colors";
import { parseColor, type SolidGeometry } from "./primitives";

const STOP_LINE = parseColor(colors.stopLine);
const GIVE_WAY_SIGN = parseColor(colors.giveWaySign);
const SIGN_FACE = parseColor(colors.signFace);
const TRAFFIC_LIGHT = parseColor(colors.trafficLight);
const LAMPS = [colors.lightRed, colors.lightAmber, colors.lightGreen].map(
  (color) => parseColor(color),
);

const STOP_LINE_WIDTH = 3;
/** From the junction edge to the middle of the stop line. */
const STOP_LINE_SETBACK = 3;
const GIVE_WAY_DASH = 3;
const GIVE_WAY_GAP = 2;
/** Clear of a street's centre line and of an avenue's double yellow. */
const CENTRE_LINE_CLEARANCE = 3;
/** From the middle of the lane tile to the sign on the ground beside it. */
const SIGN_OFFSET = 0.8 * tileSize;
/** Towards the junction corner, so a stop on the same tile can't hide it. */
const SIGN_AHEAD = 0.17 * tileSize;

/** A lane whose vehicles wait at a junction: its last tile before the junction
 *  and the heading they drive in. */
interface WaitingLane {
  tile: Tile;
  heading: Heading;
  control: Exclude<JunctionControl, "none">;
}

/** Tiles are row-major, so a neighbour is an index away. */
function tileAt(map: GameMap, { x, y }: Point): Tile | undefined {
  if (x < 0 || x >= map.width) return undefined;
  return map.tiles[y * map.width + x];
}

/** Rust says who waits; this only finds the lanes that lead in. */
function waitingLanes(map: GameMap): WaitingLane[] {
  const lanes: WaitingLane[] = [];
  for (const structure of map.roadStructures) {
    if (structure.kind !== "automaticJunction") continue;
    const { control } = structure;
    if (control === "none") continue;
    for (const { point, edge } of structure.ports) {
      const offset = ROAD_DIRECTION_OFFSET[edge];
      const tile = tileAt(map, {
        x: point.x + offset.x,
        y: point.y + offset.y,
      });
      const heading = OPPOSITE_HEADING[edge];
      if (tile?.kind !== "road") continue;
      if (tile.oneWay != null && tile.oneWay !== heading) continue;
      // Only streets give way: not the avenue, nor a lane out of a roundabout.
      if (
        control === "giveWay" &&
        (tile.avenueSide != null || tile.roadStructureId != null)
      ) {
        continue;
      }
      lanes.push({ tile, heading, control });
    }
  }
  return lanes;
}

/** The point `ahead` of the tile's middle and to the driver's `right`. */
function besideLane(
  { tile, heading }: WaitingLane,
  ahead: number,
  right: number,
): Point {
  const forward = ROAD_DIRECTION_OFFSET[heading];
  return {
    x: (tile.x + 0.5) * tileSize + forward.x * ahead - forward.y * right,
    y: (tile.y + 0.5) * tileSize + forward.y * ahead + forward.x * right,
  };
}

/** A solid line at traffic lights and a dashed one at a give-way, across the
 *  side of the road that drives in. `roadEdge` is the distance from the middle
 *  of a road tile to its kerb. */
export function drawStopLines(
  g: SolidGeometry,
  map: GameMap,
  roadEdge: number,
): void {
  const ahead = tileSize / 2 - STOP_LINE_SETBACK;
  for (const lane of waitingLanes(map)) {
    const { avenueSide, oneWay } = lane.tile;
    const left =
      avenueSide != null
        ? CENTRE_LINE_CLEARANCE - tileSize / 2
        : oneWay != null
          ? -roadEdge
          : CENTRE_LINE_CLEARANCE;
    const from = besideLane(lane, ahead, left);
    const to = besideLane(lane, ahead, roadEdge);
    if (lane.control === "lights") {
      g.thickLine(from, to, STOP_LINE_WIDTH, STOP_LINE);
    } else {
      g.dashedLine(
        from,
        to,
        STOP_LINE_WIDTH,
        GIVE_WAY_DASH,
        GIVE_WAY_GAP,
        STOP_LINE,
      );
    }
  }
}

/** One sign to the right of every lane that waits. Signs stay upright, whatever
 *  way the lane runs. */
export function drawJunctionSigns(g: SolidGeometry, map: GameMap): void {
  for (const lane of waitingLanes(map)) {
    const at = besideLane(lane, SIGN_AHEAD, SIGN_OFFSET);
    if (lane.control === "lights") {
      drawTrafficLight(g, at);
    } else {
      drawGiveWaySign(g, at);
    }
  }
}

function drawGiveWaySign(g: SolidGeometry, { x, y }: Point): void {
  const triangle = (size: number, color: typeof SIGN_FACE): void => {
    g.triangle(
      { x: x - size, y: y - size * 0.58 },
      { x: x + size, y: y - size * 0.58 },
      { x, y: y + size * 1.15 },
      color,
    );
  };
  triangle(9, GIVE_WAY_SIGN);
  triangle(4.5, SIGN_FACE);
}

function drawTrafficLight(g: SolidGeometry, { x, y }: Point): void {
  g.rect(x - 5, y - 10, 10, 20, SIGN_FACE);
  g.rect(x - 4, y - 9, 8, 18, TRAFFIC_LIGHT);
  LAMPS.forEach((color, index) => {
    g.circle({ x, y: y + (index - 1) * 5.5 }, 2.2, color);
  });
}
