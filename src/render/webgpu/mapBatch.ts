import type {
  AreaKind,
  BuildingType,
  GameMap,
  GameState,
  Heading,
  PathGeometry,
  Point,
  RoadStructure,
  Tile,
  Tool,
} from "../../domain/types";
import {
  BUILDING_CATALOG,
  getRotatedFootprintSize,
} from "../../domain/catalog/buildings";
import {
  SPRITE_ATLAS_HEIGHT,
  SPRITE_ATLAS_WIDTH,
  SPRITE_TEXELS_PER_TILE,
  TRANSIT_SPRITE_LAYERS,
  spriteLayerFor,
  treeSpriteLayer,
} from "./spriteLayers";
import {
  OPPOSITE_HEADING,
  ROAD_DIRECTION_OFFSET,
  ROUNDABOUT_DIMENSIONS,
} from "../../domain/types";
import { BOARD_FRAME_OUTSET_PX, tileSize } from "../boardTransform";
import { areaColors, colors } from "../colors";
import { drawJunctionSigns, drawStopLines } from "./junctionSigns";
import {
  type Rgba,
  SolidGeometry,
  parseColor,
  toPixelGeometry,
  withAlpha,
} from "./primitives";

// Stroke weights mirror the Canvas renderers this batch replaces.
const GRID_WIDTH = 1;
const ROAD_STROKE_WIDTH = 4;
const ROUNDABOUT_STROKE_WIDTH = 5;
const TRACK_WIDTH = 4;
const ONE_WAY_ARROW_WIDTH = 2;
const BUILDING_SHADOW_COLOR = "rgba(74, 56, 34, 0.25)";

export type GridMode = "hidden" | "faint" | "normal";
export const GRID_FAINT_ALPHA = 0.5;
export const GRID_FAINT_TILE_PX = 20;
export const LOT_FILL_ALPHA = 0.45;
const LOT_DASH_WIDTH = 2;
const LOT_DASH_LENGTH = 6;
const LOT_GAP_LENGTH = 4;
const CURB_WIDTH = 2;
const ROOF_SHADOW_OFFSET = 3;
/** Double yellow centre line on the shared edge between avenue halves:
 *  two 2px bands straddling the tile boundary, 1px apart. */
const AVENUE_LINE_WIDTH = 2;
const AVENUE_LINE_OFFSET = 1.5;
const LANE_LINE_WIDTH = 2;
/** Dash+gap divides the tile size so per-tile dashes join seamlessly. */
const LANE_DASH_LENGTH = 8;
const LANE_GAP_LENGTH = 8;
const TREE_RATE = 0.12;
/** Park land stays a lawn with trees until something is built on it. */
const PARK_TREE_RATE = 0.45;
const TREE_JITTER_PX = 10;
const WAVE_LENGTH_PX = 14;
const WAVE_JITTER_PX = 8;
export const TREE_MIN_RADIUS = 6;
export const TREE_RADIUS_SPAN = 3;
export const TREE_CANOPY_SEGMENTS = 10;
const GRASS_SHADES = [0.96, 0.985, 1.01, 1.035] as const;
const BOARD_EDGE_SHADE = 0.92;

/** Ordinary carriageway width, including the kerb band drawn inside it. */
export const ROAD_WIDTH = 0.8 * tileSize;
/** Ground margin between the tile edge and the carriageway silhouette. */
export const ROAD_SIDE_INSET = 0.1 * tileSize;
/** How far a closed dead end stops short of the tile boundary. */
export const ROAD_CLOSED_TIP_INSET = 0.25 * tileSize;
const ROAD_HALF_WIDTH = ROAD_WIDTH / 2;
const ROAD_CORNER_RADIUS = ROAD_SIDE_INSET;
/** From the middle of an avenue tile to the middle of its bus lane, which lies
 *  between the outer kerb and the lane line. */
export const BUS_LANE_CENTER_PX =
  (ROAD_HALF_WIDTH - CURB_WIDTH + LANE_LINE_WIDTH / 2) / 2;

const GRID = parseColor(colors.grid);
const GRID_FAINT = withAlpha(GRID, GRID_FAINT_ALPHA);
const ROAD_FILL = parseColor(colors.road);
const EMPTY_FILL = parseColor(colors.empty);
const WATER_FILL = parseColor(colors.water);
const WATER_WAVE = parseColor(colors.waterWave);
const BEACH_FILL = parseColor(colors.beach);
const PARK_FILL = parseColor(colors.parkLawn);
const CENTERLINE = parseColor(colors.roadCenterline);
const TRACK = parseColor(colors.track);
const ONE_WAY_ARROW = parseColor(colors.oneWayArrow);
const ROUNDABOUT_ISLAND = parseColor(colors.roundaboutIsland);
const BUILDING_SHADOW = parseColor(BUILDING_SHADOW_COLOR);
const CURB = parseColor(colors.roadCurb);
const AVENUE_LINE = parseColor(colors.roadAvenueLine);
const LANE_LINE = parseColor(colors.roadLaneLine);
const BUS_LANE = parseColor(colors.roadBusLane);
const BOARD_FRAME = parseColor(colors.boardFrame);
const BOARD_FRAME_BEVEL = parseColor(colors.boardFrameBevel);

const areaFills: Record<AreaKind, Rgba> = {
  residential: parseColor(areaColors.residential),
  commercial: parseColor(areaColors.commercial),
  industrial: parseColor(areaColors.industrial),
  office: parseColor(areaColors.office),
  civic: parseColor(areaColors.civic),
  park: parseColor(areaColors.park),
};

const CARDINAL_OFFSETS: Array<{ heading: Heading; offset: Point }> = [
  { heading: "north", offset: { x: 0, y: -1 } },
  { heading: "east", offset: { x: 1, y: 0 } },
  { heading: "south", offset: { x: 0, y: 1 } },
  { heading: "west", offset: { x: -1, y: 0 } },
];

function keyOf(point: Point): string {
  return `${point.x},${point.y}`;
}

export function gridModeForUi(
  ui: { activeTool: Tool; selectedBuilding?: BuildingType | null },
  tileCssPx: number,
): GridMode {
  const armed = ui.activeTool !== "inspect" || Boolean(ui.selectedBuilding);
  if (!armed) return "hidden";
  return tileCssPx < GRID_FAINT_TILE_PX ? "faint" : "normal";
}

export function gridModeForTool(tool: Tool, tileCssPx: number): GridMode {
  return gridModeForUi({ activeTool: tool }, tileCssPx);
}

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

function center(point: Point): Point {
  return {
    x: point.x * tileSize + tileSize / 2,
    y: point.y * tileSize + tileSize / 2,
  };
}

function connectionEndpoint(point: Point, heading: Heading): Point {
  const tileCenter = center(point);
  const offset = ROAD_DIRECTION_OFFSET[heading];
  return {
    x: tileCenter.x + (offset.x * tileSize) / 2,
    y: tileCenter.y + (offset.y * tileSize) / 2,
  };
}

function isCorner(headings: readonly Heading[]): boolean {
  if (headings.length !== 2) return false;
  const first = ROAD_DIRECTION_OFFSET[headings[0]];
  const second = ROAD_DIRECTION_OFFSET[headings[1]];
  return first.x * second.x + first.y * second.y === 0;
}

function fillTileRect(
  g: SolidGeometry,
  tile: Point,
  color: ReturnType<typeof parseColor>,
): void {
  g.rect(tile.x * tileSize, tile.y * tileSize, tileSize, tileSize, color);
}

function tileEdgeEndpoints(
  tile: Point,
  heading: Heading,
): { from: Point; to: Point } {
  const x0 = tile.x * tileSize;
  const y0 = tile.y * tileSize;
  switch (heading) {
    case "north":
      return {
        from: { x: x0, y: y0 },
        to: { x: x0 + tileSize, y: y0 },
      };
    case "east":
      return {
        from: { x: x0 + tileSize, y: y0 },
        to: { x: x0 + tileSize, y: y0 + tileSize },
      };
    case "south":
      return {
        from: { x: x0 + tileSize, y: y0 + tileSize },
        to: { x: x0, y: y0 + tileSize },
      };
    case "west":
      return {
        from: { x: x0, y: y0 + tileSize },
        to: { x: x0, y: y0 },
      };
  }
}

/** Dead-end glyph half-length: stops 1 world px clear of the closed-end
 *  kerb's inner edge (the kerb spans the last 2 px of asphalt) instead of
 *  overlapping it. */
const CLOSED_END_ARROW_HALF = tileSize / 2 - ROAD_CLOSED_TIP_INSET - 3;

/** Shaft + chevron head, matching the canvas drawDirectionArrow glyph. */
export function directionArrow(
  g: SolidGeometry,
  point: Point,
  direction: Heading,
  color: ReturnType<typeof parseColor>,
  width: number = ONE_WAY_ARROW_WIDTH,
  half: number = tileSize / 4,
): void {
  const offset = ROAD_DIRECTION_OFFSET[direction];
  const cx = point.x * tileSize + tileSize / 2;
  const cy = point.y * tileSize + tileSize / 2;
  const tip = { x: cx + offset.x * half, y: cy + offset.y * half };
  const tail = { x: cx - offset.x * half, y: cy - offset.y * half };
  const head = tileSize / 6;
  g.thickLine(tail, tip, width, color);
  g.thickLine(
    tip,
    {
      x: tip.x - offset.x * head + offset.y * head,
      y: tip.y - offset.y * head - offset.x * head,
    },
    width,
    color,
  );
  g.thickLine(
    tip,
    {
      x: tip.x - offset.x * head - offset.y * head,
      y: tip.y - offset.y * head + offset.x * head,
    },
    width,
    color,
  );
}

function protectedIslandKeys(state: GameState): Set<string> {
  return new Set(
    state.map.roadStructures.flatMap((structure) =>
      structure.kind === "roundabout" && structure.size === "standard3x3"
        ? [`${structure.origin.x + 1},${structure.origin.y + 1}`]
        : [],
    ),
  );
}

function occupiedTileOwners(state: GameState): Map<string, number> {
  const owners = new Map<string, number>();
  state.buildings.forEach((building, index) => {
    for (const tile of building.occupiedTiles) {
      owners.set(keyOf(tile), index);
    }
  });
  return owners;
}

/** Tiles are row-major, so a neighbour is an index away. */
function isWaterAt(map: GameMap, x: number, y: number): boolean {
  return (
    x >= 0 &&
    y >= 0 &&
    x < map.width &&
    y < map.height &&
    map.tiles[y * map.width + x]?.kind === "water"
  );
}

/** Land that touches water, corners included, is drawn as sand. It is plain
 *  land in every other way. */
function isBeach(map: GameMap, { x, y }: Point): boolean {
  if (isWaterAt(map, x, y)) return false;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (isWaterAt(map, x + dx, y + dy)) return true;
    }
  }
  return false;
}

/** The bare ground of a land tile: sand beside water, grass elsewhere. */
function groundFill(map: GameMap, point: Point): Rgba {
  if (isBeach(map, point)) return BEACH_FILL;
  const shade =
    GRASS_SHADES[
      Math.floor(tileHash(point.x, point.y, 0) * GRASS_SHADES.length) %
        GRASS_SHADES.length
    ];
  const edge =
    point.x === 0 ||
    point.y === 0 ||
    point.x === map.width - 1 ||
    point.y === map.height - 1;
  const factor = shade * (edge ? BOARD_EDGE_SHADE : 1);
  return [
    Math.min(1, EMPTY_FILL[0] * factor),
    Math.min(1, EMPTY_FILL[1] * factor),
    Math.min(1, EMPTY_FILL[2] * factor),
    1,
  ];
}

export function terrainFillAt(map: GameMap, point: Point): Rgba {
  return groundFill(map, point);
}

function tileFillColor(
  map: GameMap,
  tile: Tile,
  islandKeys: ReadonlySet<string>,
  tileOwners: ReadonlyMap<string, number>,
): Rgba {
  if (tile.kind === "water") return WATER_FILL;
  if (islandKeys.has(keyOf(tile))) return EMPTY_FILL;
  // Road tiles are bare ground underneath: the silhouette pass paints asphalt and
  // kerbs over these margins, so exposed ground is terrain, not clear color.
  if (tile.kind === "road") return groundFill(map, tile);
  if (tile.area !== undefined && !tileOwners.has(keyOf(tile))) {
    return tile.area === "park"
      ? PARK_FILL
      : withAlpha(areaFills[tile.area], LOT_FILL_ALPHA);
  }
  return groundFill(map, tile);
}

function drawOrdinaryRoad(g: SolidGeometry, tile: Tile): void {
  if (isCorner(tile.roadConnections)) {
    const from = connectionEndpoint(tile, tile.roadConnections[0]);
    const to = connectionEndpoint(tile, tile.roadConnections[1]);
    const control = center(tile);
    g.curve(
      { kind: "quadraticBezier", from, control, to },
      ROAD_STROKE_WIDTH,
      CENTERLINE,
    );
    return;
  }
  for (const heading of tile.roadConnections) {
    g.thickLine(
      center(tile),
      connectionEndpoint(tile, heading),
      ROAD_STROKE_WIDTH,
      CENTERLINE,
    );
  }
}

/** Dashed white lane line in the middle of each tile for avenues and
 *  one-way streets (D5): opposite connection pairs draw one edge-to-edge
 *  dash so the pattern continues across tiles, corner pieces follow the
 *  same quadratic the grey centreline would, and leftover arms stub from
 *  the centre like ordinary roads. `avenueSide` is the join to the other
 *  carriageway, not another marking arm: end pieces terminate at the tile
 *  centre instead of stubbing through the double yellow. */
function drawLaneMarkings(
  g: SolidGeometry,
  tile: Tile,
  avenueSide?: Heading,
): void {
  const connections = tile.roadConnections.filter(
    (heading) => heading !== avenueSide,
  );
  if (isCorner(connections)) {
    g.dashedCurve(
      {
        kind: "quadraticBezier",
        from: connectionEndpoint(tile, connections[0]),
        control: center(tile),
        to: connectionEndpoint(tile, connections[1]),
      },
      LANE_LINE_WIDTH,
      LANE_DASH_LENGTH,
      LANE_GAP_LENGTH,
      LANE_LINE,
    );
    return;
  }
  const paired = new Set<Heading>();
  if (connections.includes("west") && connections.includes("east")) {
    paired.add("west");
    paired.add("east");
    g.dashedLine(
      connectionEndpoint(tile, "west"),
      connectionEndpoint(tile, "east"),
      LANE_LINE_WIDTH,
      LANE_DASH_LENGTH,
      LANE_GAP_LENGTH,
      LANE_LINE,
    );
  }
  if (connections.includes("north") && connections.includes("south")) {
    paired.add("north");
    paired.add("south");
    g.dashedLine(
      connectionEndpoint(tile, "north"),
      connectionEndpoint(tile, "south"),
      LANE_LINE_WIDTH,
      LANE_DASH_LENGTH,
      LANE_GAP_LENGTH,
      LANE_LINE,
    );
  }
  for (const heading of connections) {
    if (paired.has(heading)) continue;
    const endpoint = connectionEndpoint(tile, heading);
    // End pieces enter from their one remaining edge and stop at the centre.
    // Draw every half-line in the straight run's own direction — west to
    // east or north to south — so its dashes keep the run's phase: the run
    // starts a dash at its west/north edge, so the piece must end on a gap
    // where they meet. Drawing west- or north-connected pieces back from
    // the centre instead leaves two gaps back-to-back across the boundary.
    const forward = heading === "west" || heading === "north";
    g.dashedLine(
      forward ? endpoint : center(tile),
      forward ? center(tile) : endpoint,
      LANE_LINE_WIDTH,
      LANE_DASH_LENGTH,
      LANE_GAP_LENGTH,
      LANE_LINE,
    );
  }
}

/** Whether buses have their own lane here: the outer half of a one-way avenue
 *  tile. End pieces can carry the mark, but have no lane. */
export function hasBusLane(
  tile: Pick<Tile, "busLane" | "oneWay" | "avenueSide">,
): boolean {
  return (
    tile.busLane === true &&
    tile.oneWay !== undefined &&
    tile.avenueSide !== undefined
  );
}

/** The red-brown bus lane: the asphalt between the outer kerb and the lane
 *  line in the middle of the tile. */
function drawBusLane(
  g: SolidGeometry,
  facts: AvenueEdgeGeometry & { avenueSide: Heading },
): void {
  const middle = center(facts.tile);
  const silhouette = buildRoadSilhouette(
    facts.tile,
    facts.open,
    facts.mode,
    CURB_WIDTH,
    facts.corners,
    facts.avenueSide,
  );
  for (const cell of silhouetteCells(silhouette)) {
    const left =
      facts.avenueSide === "west" ? Math.max(cell.left, middle.x) : cell.left;
    const right =
      facts.avenueSide === "east" ? Math.min(cell.right, middle.x) : cell.right;
    const top =
      facts.avenueSide === "north" ? Math.max(cell.top, middle.y) : cell.top;
    const bottom =
      facts.avenueSide === "south"
        ? Math.min(cell.bottom, middle.y)
        : cell.bottom;
    if (right > left && bottom > top) {
      g.rect(left, top, right - left, bottom - top, BUS_LANE);
    }
  }
}

/** The solid line that keeps cars out of the bus lane; it takes the place of
 *  the dashed lane line. */
function drawBusLaneLine(
  g: SolidGeometry,
  tile: Tile,
  avenueSide: Heading,
): void {
  for (const heading of tile.roadConnections) {
    if (heading === avenueSide) continue;
    g.thickLine(
      center(tile),
      connectionEndpoint(tile, heading),
      LANE_LINE_WIDTH,
      LANE_LINE,
    );
  }
}

/** Asphalt segments of `silhouette` lying on the tile edge `side` faces,
 *  derived from its filled cells rather than the strips that generated them:
 *  junction corner fills count as paved edge just like the strip union. */
function avenueEdgeSegments(
  silhouette: RoadSilhouette,
  x0: number,
  y0: number,
  side: Heading,
): Array<{ start: number; end: number }> {
  const edge =
    side === "north"
      ? y0
      : side === "south"
        ? y0 + tileSize
        : side === "west"
          ? x0
          : x0 + tileSize;
  const horizontal = side === "north" || side === "south";
  const segments: Array<{ start: number; end: number }> = [];
  const push = (rect: Rect): void => {
    const touches = horizontal
      ? side === "north"
        ? rect.top === edge
        : rect.bottom === edge
      : side === "west"
        ? rect.left === edge
        : rect.right === edge;
    if (!touches) return;
    const start = horizontal ? rect.left : rect.top;
    const end = horizontal ? rect.right : rect.bottom;
    if (end > start) segments.push({ start, end });
  };
  for (const cell of silhouetteCells(silhouette)) push(cell);
  return segments;
}

interface AvenueEdgeGeometry {
  tile: Point;
  open: ReadonlySet<Heading>;
  mode: RoadSilhouetteMode;
  corners: ReadonlySet<RoadCorner>;
  avenueSide?: Heading;
}

type EdgeSpan = { start: number; end: number };

function mergeEdgeSpans(spans: EdgeSpan[]): EdgeSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const merged: EdgeSpan[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && span.start <= last.end + 1e-6) {
      last.end = Math.max(last.end, span.end);
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

function intersectEdgeSpans(first: EdgeSpan[], second: EdgeSpan[]): EdgeSpan[] {
  const intersections: EdgeSpan[] = [];
  for (const a of first) {
    for (const b of second) {
      const start = Math.max(a.start, b.start);
      const end = Math.min(a.end, b.end);
      if (end > start) intersections.push({ start, end });
    }
  }
  return mergeEdgeSpans(intersections);
}

/** Asphalt edge spans, excluding kerbs, on `edgeSide`. */
function innerAvenueEdgeSpans(
  facts: AvenueEdgeGeometry,
  edgeSide: Heading,
): EdgeSpan[] {
  const x0 = facts.tile.x * tileSize;
  const y0 = facts.tile.y * tileSize;
  const silhouette = buildRoadSilhouette(
    facts.tile,
    facts.open,
    facts.mode,
    CURB_WIDTH,
    facts.corners,
    facts.avenueSide,
  );
  return mergeEdgeSpans(avenueEdgeSegments(silhouette, x0, y0, edgeSide));
}

/** The double yellow centre line on the shared edge between an avenue's two
 *  halves. Both bands stay inside the intersection of the two halves' asphalt
 *  edge spans; a narrowing end pair additionally stops at the tile centre
 *  where its taper begins. */
function drawAvenueCenterline(
  g: SolidGeometry,
  facts: AvenueEdgeGeometry & { avenueSide: Heading },
  partner: AvenueEdgeGeometry | undefined,
  transitionEnd?: Heading,
): void {
  const avenueSide = facts.avenueSide;
  const x0 = facts.tile.x * tileSize;
  const y0 = facts.tile.y * tileSize;
  let spans = innerAvenueEdgeSpans(facts, avenueSide);
  if (partner !== undefined) {
    spans = intersectEdgeSpans(
      spans,
      innerAvenueEdgeSpans(partner, OPPOSITE_HEADING[avenueSide]),
    );
  }
  const horizontal = avenueSide === "north" || avenueSide === "south";
  const edge =
    avenueSide === "north"
      ? y0
      : avenueSide === "south"
        ? y0 + tileSize
        : avenueSide === "west"
          ? x0
          : x0 + tileSize;
  const centerX = x0 + tileSize / 2;
  const centerY = y0 + tileSize / 2;
  for (const span of spans) {
    let { start, end } = span;
    if (transitionEnd === "east") end = Math.min(end, centerX);
    if (transitionEnd === "west") start = Math.max(start, centerX);
    if (transitionEnd === "south") end = Math.min(end, centerY);
    if (transitionEnd === "north") start = Math.max(start, centerY);
    if (end <= start) continue;
    for (const offset of [-AVENUE_LINE_OFFSET, AVENUE_LINE_OFFSET]) {
      if (horizontal) {
        g.thickLine(
          { x: start, y: edge + offset },
          { x: end, y: edge + offset },
          AVENUE_LINE_WIDTH,
          AVENUE_LINE,
        );
      } else {
        g.thickLine(
          { x: edge + offset, y: start },
          { x: edge + offset, y: end },
          AVENUE_LINE_WIDTH,
          AVENUE_LINE,
        );
      }
    }
  }
}

/** The narrowing cut's geometry in world px: the two edge midpoints `a`/`b`
 *  the chamfer runs between and the removed tile `corner` — the triangle
 *  tip. Shared by the committed repaint, the reuse patch, the preview
 *  silhouette clip, and the reuse-outline clip. */
export function narrowingCutPoints(
  point: Point,
  corner: RoadCorner,
): { a: Point; b: Point; tip: Point } {
  const x0 = point.x * tileSize;
  const y0 = point.y * tileSize;
  const midX = x0 + tileSize / 2;
  const midY = y0 + tileSize / 2;
  const farX = x0 + tileSize;
  const farY = y0 + tileSize;
  // The two edge midpoints the cut runs between, and the tile corner it
  // removes, per corner name.
  const points: Record<RoadCorner, { a: Point; b: Point; tip: Point }> = {
    northEast: {
      a: { x: midX, y: y0 },
      b: { x: farX, y: midY },
      tip: { x: farX, y: y0 },
    },
    northWest: {
      a: { x: midX, y: y0 },
      b: { x: x0, y: midY },
      tip: { x: x0, y: y0 },
    },
    southEast: {
      a: { x: midX, y: farY },
      b: { x: farX, y: midY },
      tip: { x: farX, y: farY },
    },
    southWest: {
      a: { x: midX, y: farY },
      b: { x: x0, y: midY },
      tip: { x: x0, y: farY },
    },
  };
  return points[corner];
}

function intersectLines(a1: Point, a2: Point, b1: Point, b2: Point): Point {
  const denominator =
    (a1.x - a2.x) * (b1.y - b2.y) - (a1.y - a2.y) * (b1.x - b2.x);
  const aCross = a1.x * a2.y - a1.y * a2.x;
  const bCross = b1.x * b2.y - b1.y * b2.x;
  return {
    x: (aCross * (b1.x - b2.x) - (a1.x - a2.x) * bCross) / denominator,
    y: (aCross * (b1.y - b2.y) - (a1.y - a2.y) * bCross) / denominator,
  };
}

/** The visible chamfer kerb centreline. The tile-midpoint cut line is the
 *  outer boundary; like every other kerb, the stroke sits half its width
 *  inside that boundary. Its ends are the intersections with the straight
 *  kerb centrelines on the two closed edges, so no fragment projects into
 *  the grass beyond the inset paved contour. */
function narrowingCutKerbSegment(
  point: Point,
  corner: RoadCorner,
): { from: Point; to: Point } {
  const { a, b } = narrowingCutPoints(point, corner);
  const tileCenter = center(point);
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const inwardLength = Math.hypot(
    tileCenter.x - middle.x,
    tileCenter.y - middle.y,
  );
  const insetX = ((tileCenter.x - middle.x) / inwardLength) * (CURB_WIDTH / 2);
  const insetY = ((tileCenter.y - middle.y) / inwardLength) * (CURB_WIDTH / 2);
  const shiftedA = { x: a.x + insetX, y: a.y + insetY };
  const shiftedB = { x: b.x + insetX, y: b.y + insetY };
  const x0 = point.x * tileSize;
  const y0 = point.y * tileSize;
  const kerbInset = ROAD_SIDE_INSET + CURB_WIDTH / 2;
  const north = corner === "northEast" || corner === "northWest";
  const west = corner === "northWest" || corner === "southWest";
  const horizontalY = north ? y0 + kerbInset : y0 + tileSize - kerbInset;
  const verticalX = west ? x0 + kerbInset : x0 + tileSize - kerbInset;
  return {
    from: intersectLines(
      shiftedA,
      shiftedB,
      { x: x0, y: horizontalY },
      { x: x0 + tileSize, y: horizontalY },
    ),
    to: intersectLines(
      shiftedA,
      shiftedB,
      { x: verticalX, y: y0 },
      { x: verticalX, y: y0 + tileSize },
    ),
  };
}

/** Diagonal cut at a narrowing's ending tile: the corner triangle is repainted
 *  in the tile's own grass and a kerb follows the new diagonal edge, so the
 *  outer corner reads as a chamfer instead of square asphalt. */
export function drawNarrowingCutCorner(
  g: SolidGeometry,
  point: Point,
  corner: RoadCorner,
  grass: Rgba,
): void {
  const { a, b, tip } = narrowingCutPoints(point, corner);
  const kerb = narrowingCutKerbSegment(point, corner);
  g.triangle(a, b, tip, grass);
  g.thickLine(kerb.from, kerb.to, CURB_WIDTH, CURB);
}

/** Only the chamfer's kerb edge. The drag preview clips its silhouette to
 *  the cut instead of repainting grass, so just the diagonal edge remains
 *  to draw — into the pre-sprite range so it cannot erase track or tree
 *  art either. */
export function drawNarrowingCutKerb(
  g: SolidGeometry,
  point: Point,
  corner: RoadCorner,
): void {
  const kerb = narrowingCutKerbSegment(point, corner);
  g.thickLine(kerb.from, kerb.to, CURB_WIDTH, CURB);
}

// --- Shared road silhouette -------------------------------------------------
//
// One geometry definition drives committed roads, their kerbs, and the drag
// preview. A connected arm reaches the tile boundary at the ordinary width; a
// closed dead end stops ROAD_CLOSED_TIP_INSET short with rounded corners. The
// 2 px kerb is stroked one world px inside the outer silhouette, so exposed
// land keeps the grass margin and joins stay open.

export type RoadSilhouetteMode = "ordinary" | "structure";

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface RoundedCorners {
  topLeft: boolean;
  topRight: boolean;
  bottomLeft: boolean;
  bottomRight: boolean;
}

interface RoadStrip {
  orientation: "vertical" | "horizontal";
  left: number;
  top: number;
  right: number;
  bottom: number;
  radius: number;
  roundedStart: boolean;
  roundedEnd: boolean;
  open: ReadonlySet<Heading>;
  /** Corners where four carriageways meet: flush fill, no interior kerbs. */
  fillCorners: ReadonlySet<RoadCorner>;
  /** Cross edge that reaches the tile boundary toward the avenue's other
   *  half: asphalt continues and no kerb is drawn along it. */
  avenueSide?: Heading;
}

interface RoadSilhouette {
  /** Disjoint fill cells for corner/T/cross silhouettes. */
  rects: Rect[];
  /** Single rounded footprint for straight, dead-end, and isolated tiles. */
  roundedBox: (Rect & { radius: number; rounded: RoundedCorners }) | null;
  /** Kerb strips; empty only for an isolated footprint. */
  strips: RoadStrip[];
}

export type RoadCorner = "northEast" | "northWest" | "southEast" | "southWest";

const CORNER_DEFINITIONS: ReadonlyArray<{
  corner: RoadCorner;
  first: Heading;
  second: Heading;
  offset: Point;
}> = [
  {
    corner: "northEast",
    first: "north",
    second: "east",
    offset: { x: 1, y: -1 },
  },
  {
    corner: "northWest",
    first: "north",
    second: "west",
    offset: { x: -1, y: -1 },
  },
  {
    corner: "southEast",
    first: "south",
    second: "east",
    offset: { x: 1, y: 1 },
  },
  {
    corner: "southWest",
    first: "south",
    second: "west",
    offset: { x: -1, y: 1 },
  },
];

/** Corners where two internal carriageway joins meet and the diagonal tile
 *  participates in both opposing joins: only then do four carriageways share
 *  the corner and the asphalt/kerb treatment may cross it. */
export function roadCornerFills(
  point: Point,
  internalHeadings: ReadonlySet<Heading>,
  participatesInCorner: (point: Point, requiredHeadings: Heading[]) => boolean,
): Set<RoadCorner> {
  const corners = new Set<RoadCorner>();
  for (const { corner, first, second, offset } of CORNER_DEFINITIONS) {
    if (
      internalHeadings.has(first) &&
      internalHeadings.has(second) &&
      participatesInCorner({ x: point.x + offset.x, y: point.y + offset.y }, [
        OPPOSITE_HEADING[first],
        OPPOSITE_HEADING[second],
      ])
    ) {
      corners.add(corner);
    }
  }
  return corners;
}

// --- Avenue-aware openings (CAELUM-72 D5) -----------------------------------
//
// The renderer never works out avenue pairs: `avenue_side` already names the
// side a tile's other half sits on. Two neighbour lookups remain because the
// tile itself cannot answer them — a junction tile checks the lanes beside
// it, and an avenue's end tile checks its other half's edge count. Both the
// committed map and the drag preview share these helpers; each supplies its
// own neighbour lookup.

/** The tile facts the avenue drawing rules read. `Tile` and the preview's
 *  `AuthoredRoadTilePreview` both satisfy it (preview tiles are implicitly
 *  road, so callers synthesize `kind`). */
export interface AvenueTileFacts {
  kind: string;
  roadConnections: readonly Heading[];
  avenueSide?: Heading | null;
  roadStructureId?: string | null;
}

/** Cardinal neighbour lookup for the avenue rules; undefined off-map or for
 *  tiles that cannot participate (empty land, buildings). */
export type AvenueTileAt = (point: Point) => AvenueTileFacts | undefined;

function tileAtOffset(
  point: Point,
  heading: Heading,
  tileAt: AvenueTileAt,
): AvenueTileFacts | undefined {
  const offsetVector = ROAD_DIRECTION_OFFSET[heading];
  return tileAt({ x: point.x + offsetVector.x, y: point.y + offsetVector.y });
}

/** Headings that count as open on a structure tile because they face an
 *  avenue lane whose other half is this tile (a junction-shadowed lane keeps
 *  `avenue_side` pointing at the structure). Opening the edge lets the two
 *  asphalt edges meet with no grass gap; the lane's own side reaches the tile
 *  boundary through its `avenue_side` strip extension. */
export function avenuePartnerHeadings(
  point: Point,
  tileAt: AvenueTileAt,
): Set<Heading> {
  const open = new Set<Heading>();
  for (const { heading, offset } of CARDINAL_OFFSETS) {
    const neighbor = tileAt({ x: point.x + offset.x, y: point.y + offset.y });
    if (
      neighbor?.kind === "road" &&
      neighbor.avenueSide === OPPOSITE_HEADING[heading]
    ) {
      open.add(heading);
    }
  }
  return open;
}

/** Corners where an avenue's two halves meet a structure tile: the diagonal
 *  tile and the tile across one edge are mutual avenue partners, and both
 *  edges of the corner stay open, so the notch between the halves is asphalt
 *  instead of grass. The mutual `avenue_side` pointers are the pair proof —
 *  two unrelated avenue tiles can never satisfy them. A structure tile
 *  across the corner cannot point back (junction tiles never carry the
 *  field), but the diagonal's stored side still names it: the structure
 *  opens that edge through `avenuePartnerHeadings`, which reads the same
 *  field, so the join is proven one way. */
export function avenueCornerFills(
  point: Point,
  open: ReadonlySet<Heading>,
  tileAt: AvenueTileAt,
): Set<RoadCorner> {
  const corners = new Set<RoadCorner>();
  const diagonalOffset = (corner: (typeof CORNER_DEFINITIONS)[number]) =>
    tileAt({ x: point.x + corner.offset.x, y: point.y + corner.offset.y });
  for (const { corner, first, second, offset } of CORNER_DEFINITIONS) {
    if (!open.has(first) || !open.has(second)) continue;
    const diagonal = diagonalOffset({ corner, first, second, offset });
    if (diagonal?.kind !== "road" || diagonal.avenueSide == null) continue;
    // The diagonal's partner must sit across one of the corner's edges:
    // across `first` the partner heading is `second` (the corner offset is
    // the sum of the two edge offsets), and vice versa.
    const acrossFirst = tileAtOffset(point, first, tileAt);
    const acrossSecond = tileAtOffset(point, second, tileAt);
    const structureAcross = (tile: AvenueTileFacts | undefined) =>
      tile?.kind === "road" && tile.roadStructureId != null;
    const paired =
      (acrossFirst?.kind === "road" &&
        acrossFirst.avenueSide === second &&
        diagonal.avenueSide === OPPOSITE_HEADING[second]) ||
      (acrossSecond?.kind === "road" &&
        acrossSecond.avenueSide === first &&
        diagonal.avenueSide === OPPOSITE_HEADING[first]) ||
      (structureAcross(acrossFirst) &&
        diagonal.avenueSide === OPPOSITE_HEADING[second]) ||
      (structureAcross(acrossSecond) &&
        diagonal.avenueSide === OPPOSITE_HEADING[first]);
    if (paired) corners.add(corner);
  }
  return corners;
}

/** The diagonal cut at a narrowing's ending tile. End tiles of a turnaround
 *  and a narrowing carry the same fields; only the narrowing's corner is
 *  cut, which the other half's edge count tells apart — three edges where
 *  the street continues, two at a turnaround. The tile must be an end piece
 *  (`avenue_side` is one of its connections) so lanes and junction-shadowed
 *  tiles never match. */
export function narrowingCutCorner(
  point: Point,
  tile: AvenueTileFacts,
  tileAt: AvenueTileAt,
): RoadCorner | undefined {
  const side = tile.avenueSide ?? undefined;
  if (side == null || !tile.roadConnections.includes(side)) {
    return undefined;
  }
  const partner = tileAtOffset(point, side, tileAt);
  if (
    partner?.kind !== "road" ||
    partner.roadStructureId != null ||
    partner.roadConnections.length <= 2
  ) {
    return undefined;
  }
  // The cut sits diagonally opposite the end piece's inner bend: the axis
  // heading it does not connect along, plus the side opposite its partner.
  const across =
    side === "north" || side === "south"
      ? (["east", "west"] as const)
      : (["north", "south"] as const);
  const end = across.find((heading) => !tile.roadConnections.includes(heading));
  if (end === undefined) return undefined;
  const wanted = new Set<Heading>([end, OPPOSITE_HEADING[side]]);
  return CORNER_DEFINITIONS.find(
    (definition) =>
      wanted.has(definition.first) && wanted.has(definition.second),
  )?.corner;
}

/** Axis end at which a narrowing leaves the continuous part of the avenue:
 *  exactly one half connects past the end pair, so the divider terminates at
 *  the tile centre on that outward side. Turnarounds and junction-shadowed
 *  lanes return no end; their dividers keep following the shared paved edge. */
function narrowingTransitionEnd(
  tile: AvenueTileFacts,
  partner: AvenueTileFacts | undefined,
): Heading | undefined {
  const side = tile.avenueSide ?? undefined;
  if (
    side == null ||
    !tile.roadConnections.includes(side) ||
    partner?.kind !== "road" ||
    partner.roadStructureId != null ||
    partner.avenueSide !== OPPOSITE_HEADING[side] ||
    !partner.roadConnections.includes(OPPOSITE_HEADING[side])
  ) {
    return undefined;
  }
  const axis =
    side === "north" || side === "south"
      ? (["east", "west"] as const)
      : (["north", "south"] as const);
  const ownEnd = axis.find(
    (heading) => !tile.roadConnections.includes(heading),
  );
  const partnerEnd = axis.find(
    (heading) => !partner.roadConnections.includes(heading),
  );
  // Both halves ending together is a turnaround, not a narrowing taper: the
  // divider still spans the full shared paved edge. Only a narrowing — where
  // exactly one half continues past the pair — terminates at the tile centre.
  if (ownEnd !== undefined && partnerEnd !== undefined) {
    return undefined;
  }
  return ownEnd ?? partnerEnd;
}

/** Fills the 3.2px corner notch where four carriageways meet, so adjacent
 *  tiles join in solid asphalt instead of a grass hole ringed by kerbs.
 *  External ports keep their 80% arms. */
function internalCornerFills(
  x0: number,
  y0: number,
  side: number,
  corners: ReadonlySet<RoadCorner>,
): Rect[] {
  const left = x0 + side;
  const top = y0 + side;
  const right = x0 + tileSize - side;
  const bottom = y0 + tileSize - side;
  const fills: Rect[] = [];
  const push = (
    rectLeft: number,
    rectTop: number,
    rectRight: number,
    rectBottom: number,
  ): void => {
    if (rectRight > rectLeft && rectBottom > rectTop) {
      fills.push({
        left: rectLeft,
        top: rectTop,
        right: rectRight,
        bottom: rectBottom,
      });
    }
  };
  if (corners.has("northEast")) {
    push(right, y0, x0 + tileSize, top);
  }
  if (corners.has("southEast")) {
    push(right, bottom, x0 + tileSize, y0 + tileSize);
  }
  if (corners.has("northWest")) {
    push(x0, y0, left, top);
  }
  if (corners.has("southWest")) {
    push(x0, bottom, left, y0 + tileSize);
  }
  return fills;
}

function buildRoadSilhouette(
  point: Point,
  openHeadings: ReadonlySet<Heading>,
  mode: RoadSilhouetteMode,
  inset: number,
  fillCorners: ReadonlySet<RoadCorner> = new Set(),
  avenueSide?: Heading,
): RoadSilhouette {
  const x0 = point.x * tileSize;
  const y0 = point.y * tileSize;
  // The centre-to-side distance is tileSize/2 - ROAD_HALF_WIDTH: the 10%
  // margin around a full 80% carriageway. `inset` shrinks closed edges only.
  const side = tileSize / 2 - ROAD_HALF_WIDTH + inset;
  const tip = ROAD_CLOSED_TIP_INSET + inset;
  const cornerRadius = Math.max(0, ROAD_CORNER_RADIUS - inset);
  const openNorth = openHeadings.has("north");
  const openEast = openHeadings.has("east");
  const openSouth = openHeadings.has("south");
  const openWest = openHeadings.has("west");
  const vertical = openNorth || openSouth;
  const horizontal = openEast || openWest;
  // `avenue_side` always reaches the tile boundary toward the other half:
  // on lanes it is not a connection, and on end pieces it is the join itself
  // — either way the side counts as open and its corner squares fill (D5).
  const partnerSide = avenueSide;
  // The strip's cross edge reaches the tile boundary so the two halves
  // share one asphalt piece.
  const avenueTop = partnerSide === "north" ? y0 : undefined;
  const avenueBottom = partnerSide === "south" ? y0 + tileSize : undefined;
  const avenueLeft = partnerSide === "west" ? x0 : undefined;
  const avenueRight = partnerSide === "east" ? x0 + tileSize : undefined;

  if (!vertical && !horizontal) {
    const box =
      mode === "structure"
        ? {
            left: x0 + side,
            top: y0 + side,
            right: x0 + tileSize - side,
            bottom: y0 + tileSize - side,
          }
        : {
            left: x0 + tip,
            top: y0 + tip,
            right: x0 + tileSize - tip,
            bottom: y0 + tileSize - tip,
          };
    const rounded = cornerRadius > 0 && mode === "ordinary";
    return {
      rects: [],
      roundedBox: {
        ...box,
        radius: rounded ? cornerRadius : 0,
        rounded: {
          topLeft: rounded,
          topRight: rounded,
          bottomLeft: rounded,
          bottomRight: rounded,
        },
      },
      strips: [],
    };
  }

  const bothAxes = vertical && horizontal;
  const strips: RoadStrip[] = [];
  if (vertical) {
    // A vertical strip's cross edges face east/west: `avenue_side` east or
    // west reaches the tile boundary there (its north/south ends are the
    // strip's own axis and stay governed by `open`).
    const stripAvenueSide =
      partnerSide === "west" || partnerSide === "east"
        ? partnerSide
        : undefined;
    strips.push({
      orientation: "vertical",
      left: avenueLeft ?? x0 + side,
      right: avenueRight ?? x0 + tileSize - side,
      top: openNorth ? y0 : y0 + (bothAxes ? side : tip),
      bottom: openSouth
        ? y0 + tileSize
        : y0 + tileSize - (bothAxes ? side : tip),
      radius: cornerRadius,
      roundedStart: !bothAxes && !openNorth && mode === "ordinary",
      roundedEnd: !bothAxes && !openSouth && mode === "ordinary",
      open: openHeadings,
      fillCorners,
      avenueSide: stripAvenueSide,
    });
  }
  if (horizontal) {
    const stripAvenueSide =
      partnerSide === "north" || partnerSide === "south"
        ? partnerSide
        : undefined;
    strips.push({
      orientation: "horizontal",
      left: openWest ? x0 : x0 + (bothAxes ? side : tip),
      right: openEast ? x0 + tileSize : x0 + tileSize - (bothAxes ? side : tip),
      top: avenueTop ?? y0 + side,
      bottom: avenueBottom ?? y0 + tileSize - side,
      radius: cornerRadius,
      roundedStart: !bothAxes && !openWest && mode === "ordinary",
      roundedEnd: !bothAxes && !openEast && mode === "ordinary",
      open: openHeadings,
      fillCorners,
      avenueSide: stripAvenueSide,
    });
  }

  if (strips.length === 1) {
    const strip = strips[0]!;
    const rounded = {
      topLeft: strip.roundedStart,
      topRight:
        strip.orientation === "vertical"
          ? strip.roundedStart
          : strip.roundedEnd,
      bottomLeft:
        strip.orientation === "vertical"
          ? strip.roundedEnd
          : strip.roundedStart,
      bottomRight: strip.roundedEnd,
    };
    return {
      rects: [],
      roundedBox: {
        left: strip.left,
        top: strip.top,
        right: strip.right,
        bottom: strip.bottom,
        radius: strip.radius,
        rounded,
      },
      strips,
    };
  }

  const verticalStrip = strips.find(
    (strip) => strip.orientation === "vertical",
  )!;
  const horizontalStrip = strips.find(
    (strip) => strip.orientation === "horizontal",
  )!;
  const rects = unionRect(verticalStrip, horizontalStrip);
  if (fillCorners.size > 0) {
    rects.push(...internalCornerFills(x0, y0, side, fillCorners));
  }
  return {
    rects,
    roundedBox: null,
    strips,
  };
}

/** Splits two overlapping axis-aligned strips into disjoint fill cells. */
function unionRect(first: Rect, second: Rect): Rect[] {
  const left = Math.max(first.left, second.left);
  const right = Math.min(first.right, second.right);
  const top = Math.max(first.top, second.top);
  const bottom = Math.min(first.bottom, second.bottom);
  const rects: Rect[] = [];
  const push = (
    rectLeft: number,
    rectTop: number,
    rectRight: number,
    rectBottom: number,
  ): void => {
    if (rectRight > rectLeft && rectBottom > rectTop) {
      rects.push({
        left: rectLeft,
        top: rectTop,
        right: rectRight,
        bottom: rectBottom,
      });
    }
  };
  push(first.left, first.top, first.right, top);
  push(first.left, bottom, first.right, first.bottom);
  push(second.left, second.top, left, second.bottom);
  push(right, second.top, second.right, second.bottom);
  push(left, top, right, bottom);
  return rects;
}

/** Fan of non-overlapping triangles: safe for translucent preview fills. */
function quarterDisk(
  g: SolidGeometry,
  center: Point,
  radius: number,
  startRadians: number,
  sweepRadians: number,
  color: Rgba,
): void {
  const segments = 6;
  for (let index = 0; index < segments; index += 1) {
    const start = startRadians + (sweepRadians * index) / segments;
    const end = startRadians + (sweepRadians * (index + 1)) / segments;
    g.triangle(
      center,
      {
        x: center.x + Math.cos(start) * radius,
        y: center.y + Math.sin(start) * radius,
      },
      {
        x: center.x + Math.cos(end) * radius,
        y: center.y + Math.sin(end) * radius,
      },
      color,
    );
  }
}

function drawRoundedCornerDisks(
  g: SolidGeometry,
  box: Rect & { radius: number; rounded: RoundedCorners },
  color: Rgba,
): void {
  const radius = Math.min(
    box.radius,
    (box.right - box.left) / 2,
    (box.bottom - box.top) / 2,
  );
  if (!(radius > 0)) return;
  if (box.rounded.topLeft) {
    quarterDisk(
      g,
      { x: box.left + radius, y: box.top + radius },
      radius,
      Math.PI,
      Math.PI / 2,
      color,
    );
  }
  if (box.rounded.topRight) {
    quarterDisk(
      g,
      { x: box.right - radius, y: box.top + radius },
      radius,
      (Math.PI * 3) / 2,
      Math.PI / 2,
      color,
    );
  }
  if (box.rounded.bottomRight) {
    quarterDisk(
      g,
      { x: box.right - radius, y: box.bottom - radius },
      radius,
      0,
      Math.PI / 2,
      color,
    );
  }
  if (box.rounded.bottomLeft) {
    quarterDisk(
      g,
      { x: box.left + radius, y: box.bottom - radius },
      radius,
      Math.PI / 2,
      Math.PI / 2,
      color,
    );
  }
}

/** Convex outline of a rounded box, clockwise from the top edge, using the
 *  same six-segment arc tessellation as `quarterDisk` — the polygon covers
 *  exactly what `drawRoundedBox` paints, for clipping against a cut. */
function roundedBoxOutline(
  box: Rect & { radius: number; rounded: RoundedCorners },
): Point[] {
  const radius = Math.min(
    box.radius,
    (box.right - box.left) / 2,
    (box.bottom - box.top) / 2,
  );
  const { left, top, right, bottom } = box;
  const outline: Point[] = [];
  const push = (p: Point): void => {
    const last = outline[outline.length - 1];
    if (last === undefined || last.x !== p.x || last.y !== p.y) {
      outline.push(p);
    }
  };
  // Arc points for a corner, matching quarterDisk's segments exactly:
  // center + radius·(cos, sin) at startRadians + sweep·i/6 for i = 0..6.
  const arc = (
    cx: number,
    cy: number,
    startRadians: number,
    sweepRadians: number,
  ): void => {
    for (let index = 0; index <= 6; index += 1) {
      const angle = startRadians + (sweepRadians * index) / 6;
      push({
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
      });
    }
  };
  const rounded = radius > 0 ? box.rounded : null;
  const tl = rounded?.topLeft ?? false;
  const tr = rounded?.topRight ?? false;
  const br = rounded?.bottomRight ?? false;
  const bl = rounded?.bottomLeft ?? false;
  // Top edge, then each corner chain clockwise; unrounded corners are
  // already landed on by the preceding edge point.
  push({ x: left + (tl ? radius : 0), y: top });
  push({ x: right - (tr ? radius : 0), y: top });
  if (tr) arc(right - radius, top + radius, (Math.PI * 3) / 2, Math.PI / 2);
  push({ x: right, y: bottom - (br ? radius : 0) });
  if (br) arc(right - radius, bottom - radius, 0, Math.PI / 2);
  push({ x: left + (bl ? radius : 0), y: bottom });
  if (bl) arc(left + radius, bottom - radius, Math.PI / 2, Math.PI / 2);
  push({ x: left, y: top + (tl ? radius : 0) });
  if (tl) arc(left + radius, top + radius, Math.PI, Math.PI / 2);
  const first = outline[0];
  const last = outline[outline.length - 1];
  if (
    outline.length > 1 &&
    first !== undefined &&
    last !== undefined &&
    first.x === last.x &&
    first.y === last.y
  ) {
    outline.pop();
  }
  return outline;
}

function drawRoundedBox(
  g: SolidGeometry,
  box: Rect & { radius: number; rounded: RoundedCorners },
  color: Rgba,
): void {
  const radius = Math.min(
    box.radius,
    (box.right - box.left) / 2,
    (box.bottom - box.top) / 2,
  );
  if (!(radius > 0)) {
    g.rect(
      box.left,
      box.top,
      box.right - box.left,
      box.bottom - box.top,
      color,
    );
    return;
  }
  const topLeft = box.rounded.topLeft ? box.left + radius : box.left;
  const topRight = box.rounded.topRight ? box.right - radius : box.right;
  const bottomLeft = box.rounded.bottomLeft ? box.left + radius : box.left;
  const bottomRight = box.rounded.bottomRight ? box.right - radius : box.right;
  if (topRight > topLeft) {
    g.rect(topLeft, box.top, topRight - topLeft, radius, color);
  }
  if (bottomRight > bottomLeft) {
    g.rect(
      bottomLeft,
      box.bottom - radius,
      bottomRight - bottomLeft,
      radius,
      color,
    );
  }
  if (box.bottom - radius > box.top + radius) {
    g.rect(
      box.left,
      box.top + radius,
      box.right - box.left,
      box.bottom - box.top - radius * 2,
      color,
    );
  }
  drawRoundedCornerDisks(g, box, color);
}

/** Fills the shared road silhouette for a tile (or a preview tile).
 *  `cutCorner` subtracts a narrowing's cut triangle from the fill itself —
 *  the preview's way of showing the chamfer without an opaque overpaint. */
export function drawRoadSilhouette(
  g: SolidGeometry,
  point: Point,
  openHeadings: Iterable<Heading>,
  color: Rgba,
  options: {
    mode?: RoadSilhouetteMode;
    inset?: number;
    cornerFills?: Iterable<RoadCorner>;
    avenueSide?: Heading;
    cutCorner?: RoadCorner;
  } = {},
): void {
  const silhouette = buildRoadSilhouette(
    point,
    new Set(openHeadings),
    options.mode ?? "ordinary",
    options.inset ?? 0,
    new Set(options.cornerFills ?? []),
    options.avenueSide,
  );
  if (options.cutCorner !== undefined) {
    const cut = narrowingCutPoints(point, options.cutCorner);
    if (silhouette.roundedBox !== null) {
      // The rounded box is convex: clip its outline polygon — the same arc
      // tessellation drawRoundedBox emits — so even a dead-end cap corner
      // stays inside the chamfer.
      for (const piece of subtractCutTriangle(
        roundedBoxOutline(silhouette.roundedBox),
        cut,
      )) {
        g.polygon(piece, color);
      }
      return;
    }
    for (const rect of silhouette.rects) {
      for (const piece of subtractCutTriangle(
        [
          { x: rect.left, y: rect.top },
          { x: rect.right, y: rect.top },
          { x: rect.right, y: rect.bottom },
          { x: rect.left, y: rect.bottom },
        ],
        cut,
      )) {
        g.polygon(piece, color);
      }
    }
    return;
  }
  if (silhouette.roundedBox !== null) {
    drawRoundedBox(g, silhouette.roundedBox, color);
    return;
  }
  for (const rect of silhouette.rects) {
    g.rect(
      rect.left,
      rect.top,
      rect.right - rect.left,
      rect.bottom - rect.top,
      color,
    );
  }
}

/** Axis-aligned cells covering a silhouette's straight bands. Rounded corner
 *  disks have no positive-length tile-edge span, so subtraction and edge
 *  spans both need only these cells. */
function silhouetteCells(silhouette: RoadSilhouette): Rect[] {
  const box = silhouette.roundedBox;
  if (box === null) return silhouette.rects;
  const radius = Math.min(
    box.radius,
    (box.right - box.left) / 2,
    (box.bottom - box.top) / 2,
  );
  if (!(radius > 0)) {
    return [
      { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
    ];
  }
  const cells: Rect[] = [];
  const topLeft = box.rounded.topLeft ? box.left + radius : box.left;
  const topRight = box.rounded.topRight ? box.right - radius : box.right;
  const bottomLeft = box.rounded.bottomLeft ? box.left + radius : box.left;
  const bottomRight = box.rounded.bottomRight ? box.right - radius : box.right;
  const push = (
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): void => {
    if (right > left && bottom > top) {
      cells.push({ left, top, right, bottom });
    }
  };
  push(topLeft, box.top, topRight, box.top + radius);
  push(bottomLeft, box.bottom - radius, bottomRight, box.bottom);
  push(box.left, box.top + radius, box.right, box.bottom - radius);
  return cells;
}

function subtractRects(cells: Rect[], holes: Rect[]): Rect[] {
  let result = cells;
  for (const hole of holes) {
    const next: Rect[] = [];
    for (const cell of result) {
      if (
        hole.right <= cell.left ||
        hole.left >= cell.right ||
        hole.bottom <= cell.top ||
        hole.top >= cell.bottom
      ) {
        next.push(cell);
        continue;
      }
      const middleTop = Math.max(cell.top, hole.top);
      const middleBottom = Math.min(cell.bottom, hole.bottom);
      if (hole.top > cell.top) {
        next.push({
          left: cell.left,
          top: cell.top,
          right: cell.right,
          bottom: hole.top,
        });
      }
      if (hole.bottom < cell.bottom) {
        next.push({
          left: cell.left,
          top: hole.bottom,
          right: cell.right,
          bottom: cell.bottom,
        });
      }
      if (hole.left > cell.left) {
        next.push({
          left: cell.left,
          top: middleTop,
          right: hole.left,
          bottom: middleBottom,
        });
      }
      if (hole.right < cell.right) {
        next.push({
          left: hole.right,
          top: middleTop,
          right: cell.right,
          bottom: middleBottom,
        });
      }
    }
    result = next;
  }
  return result.filter(
    (rect) => rect.right > rect.left && rect.bottom > rect.top,
  );
}

// --- Silhouette clipping ----------------------------------------------------
//
// The drag preview cannot repaint a narrowing's cut corner in grass: the
// preview fills are translucent and drawn after structural sprites, so an
// opaque overpaint would erase track or tree art. Instead the silhouette
// tessellation itself emits the chamfered shape — the cut triangle is
// subtracted from the fill cells here, and whatever sits under the tile
// shows through exactly as release leaves it.

/** Cross product of directed edge from→to with point p; positive when p
 *  lies to the edge's left in world coordinates. */
function edgeCross(from: Point, to: Point, p: Point): number {
  return (to.x - from.x) * (p.y - from.y) - (to.y - from.y) * (p.x - from.x);
}

/** Sutherland–Hodgman clip of a convex polygon to one side of the directed
 *  edge from→to. `keepSign` is the sign `edgeCross` must have (or zero) for
 *  a point to stay; the result is convex with at most one vertex added. */
function clipPolygonHalfPlane(
  poly: readonly Point[],
  from: Point,
  to: Point,
  keepSign: number,
): Point[] {
  const inside = (p: Point): boolean => {
    const cross = edgeCross(from, to, p);
    return keepSign > 0 ? cross >= -1e-9 : cross <= 1e-9;
  };
  const intersect = (a: Point, b: Point): Point => {
    const crossA = edgeCross(from, to, a);
    const crossB = edgeCross(from, to, b);
    const t = crossA / (crossA - crossB);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };
  const out: Point[] = [];
  for (let index = 0; index < poly.length; index += 1) {
    const current = poly[index]!;
    const previous = poly[(index + poly.length - 1) % poly.length]!;
    const currentIn = inside(current);
    const previousIn = inside(previous);
    if (currentIn) {
      if (!previousIn) out.push(intersect(previous, current));
      out.push(current);
    } else if (previousIn) {
      out.push(intersect(previous, current));
    }
  }
  return out;
}

function polygonArea(poly: readonly Point[]): number {
  let sum = 0;
  for (let index = 0; index < poly.length; index += 1) {
    const a = poly[index]!;
    const b = poly[(index + 1) % poly.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/** Disjoint convex pieces covering a convex `cell` polygon minus the
 *  narrowing cut triangle. The triangle's complement is the union of its
 *  three outer half-planes; assigning each exterior region to the
 *  lowest-index violated edge keeps the pieces disjoint, which the
 *  translucent preview fill requires (an overlap would double-blend). */
function subtractCutTriangle(
  cell: readonly Point[],
  cut: { a: Point; b: Point; tip: Point },
): Point[][] {
  const edges = [
    { from: cut.a, to: cut.b, opposite: cut.tip },
    { from: cut.b, to: cut.tip, opposite: cut.a },
    { from: cut.tip, to: cut.a, opposite: cut.b },
  ];
  // The interior side sign of each edge, from its opposite triangle vertex.
  const innerSign = edges.map(({ from, to, opposite }) =>
    edgeCross(from, to, opposite) >= 0 ? 1 : -1,
  );
  const pieces: Point[][] = [];
  for (let index = 0; index < edges.length; index += 1) {
    const { from, to } = edges[index]!;
    // Piece `index` = outer(edge_index) ∩ inner(edge_j) for every j < index:
    // disjoint by construction and together they cover cell \ triangle.
    let piece = clipPolygonHalfPlane(cell, from, to, -innerSign[index]!);
    for (let prior = 0; prior < index; prior += 1) {
      piece = clipPolygonHalfPlane(
        piece,
        edges[prior]!.from,
        edges[prior]!.to,
        innerSign[prior]!,
      );
    }
    if (piece.length >= 3 && polygonArea(piece) > 1e-9) {
      pieces.push(piece);
    }
  }
  return pieces;
}

/** Convex intersection of a convex `cell` polygon with the narrowing cut
 *  triangle, or an empty polygon when they do not overlap. */
function intersectCutTriangle(
  cell: readonly Point[],
  cut: { a: Point; b: Point; tip: Point },
): Point[] {
  const edges = [
    { from: cut.a, to: cut.b, opposite: cut.tip },
    { from: cut.b, to: cut.tip, opposite: cut.a },
    { from: cut.tip, to: cut.a, opposite: cut.b },
  ];
  let piece = [...cell];
  for (const { from, to, opposite } of edges) {
    const innerSign = edgeCross(from, to, opposite) >= 0 ? 1 : -1;
    piece = clipPolygonHalfPlane(piece, from, to, innerSign);
  }
  return piece.length >= 3 && polygonArea(piece) > 1e-9 ? piece : [];
}

/** Paints an existing reused road tile's candidate silhouette so a repaired
 *  join reads open on both sides instead of exposing the live closed cap.
 *  Only the area outside the live asphalt is filled, leaving live centreline,
 *  arrow and track art untouched; the candidate's kerbs are redrawn on top. */
export function drawRoadReusePatch(
  g: SolidGeometry,
  point: Point,
  liveOpenHeadings: Iterable<Heading>,
  candidateOpenHeadings: Iterable<Heading>,
  options: {
    liveMode?: RoadSilhouetteMode;
    candidateMode?: RoadSilhouetteMode;
    liveCornerFills?: Iterable<RoadCorner>;
    candidateCornerFills?: Iterable<RoadCorner>;
    liveAvenueSide?: Heading;
    candidateAvenueSide?: Heading;
    liveCutCorner?: RoadCorner;
    candidateCutCorner?: RoadCorner;
    groundFill?: Rgba;
  } = {},
): void {
  const candidateOpen = new Set(candidateOpenHeadings);
  const liveOpen = new Set(liveOpenHeadings);
  const candidateCorners = new Set(options.candidateCornerFills ?? []);
  const liveCorners = new Set(options.liveCornerFills ?? []);
  const candidate = buildRoadSilhouette(
    point,
    candidateOpen,
    options.candidateMode ?? "ordinary",
    0,
    candidateCorners,
    options.candidateAvenueSide,
  );
  const liveInner = buildRoadSilhouette(
    point,
    liveOpen,
    options.liveMode ?? "ordinary",
    CURB_WIDTH,
    liveCorners,
    options.liveAvenueSide,
  );
  const closesLiveGeometry =
    [...liveOpen].some((heading) => !candidateOpen.has(heading)) ||
    [...liveCorners].some((corner) => !candidateCorners.has(corner));
  if (closesLiveGeometry && options.groundFill !== undefined) {
    const liveOuter = buildRoadSilhouette(
      point,
      liveOpen,
      options.liveMode ?? "ordinary",
      0,
      liveCorners,
      options.liveAvenueSide,
    );
    const candidateOuter = buildRoadSilhouette(
      point,
      candidateOpen,
      options.candidateMode ?? "ordinary",
      0,
      candidateCorners,
      options.candidateAvenueSide,
    );
    for (const rect of subtractRects(
      silhouetteCells(liveOuter),
      silhouetteCells(candidateOuter),
    )) {
      g.rect(
        rect.left,
        rect.top,
        rect.right - rect.left,
        rect.bottom - rect.top,
        options.groundFill,
      );
    }
  }
  for (const rect of subtractRects(
    silhouetteCells(candidate),
    silhouetteCells(liveInner),
  )) {
    g.rect(
      rect.left,
      rect.top,
      rect.right - rect.left,
      rect.bottom - rect.top,
      ROAD_FILL,
    );
  }
  if (candidate.roundedBox !== null) {
    const candidateInner = buildRoadSilhouette(
      point,
      candidateOpen,
      options.candidateMode ?? "ordinary",
      CURB_WIDTH,
      candidateCorners,
      options.candidateAvenueSide,
    );
    if (candidateInner.roundedBox !== null) {
      drawRoundedCornerDisks(g, candidateInner.roundedBox, ROAD_FILL);
    }
  }
  // The committed renderer repaints a narrowing's cut in grass after the
  // asphalt pass, so the rectangular live-asphalt subtraction above cannot
  // know that corner is empty. When the candidate keeps any of that corner,
  // repaint exactly the candidate silhouette inside the live triangle; a
  // candidate cut of its own still wins.
  if (options.liveCutCorner !== undefined) {
    const liveCut = narrowingCutPoints(point, options.liveCutCorner);
    const candidateCells =
      candidate.roundedBox !== null
        ? [roundedBoxOutline(candidate.roundedBox)]
        : candidate.rects.map((rect) => [
            { x: rect.left, y: rect.top },
            { x: rect.right, y: rect.top },
            { x: rect.right, y: rect.bottom },
            { x: rect.left, y: rect.bottom },
          ]);
    const candidateCut =
      options.candidateCutCorner === undefined
        ? null
        : narrowingCutPoints(point, options.candidateCutCorner);
    for (const cell of candidateCells) {
      const insideLiveCut = intersectCutTriangle(cell, liveCut);
      if (insideLiveCut.length === 0) continue;
      const pieces =
        candidateCut === null
          ? [insideLiveCut]
          : subtractCutTriangle(insideLiveCut, candidateCut);
      for (const piece of pieces) {
        g.polygon(piece, ROAD_FILL);
      }
    }
  }
  drawRoadKerbs(
    g,
    point,
    candidateOpen,
    options.candidateMode ?? "ordinary",
    candidateCorners,
    options.candidateAvenueSide,
  );
}

function drawRoundedEndKerb(
  g: SolidGeometry,
  strip: RoadStrip,
  edge: "north" | "south" | "east" | "west",
): void {
  const radius = strip.radius;
  if (!(radius > 0)) return;
  const kerbRadius = Math.max(0, radius - 1);
  const line = (from: Point, to: Point): void => {
    g.thickLine(from, to, CURB_WIDTH, CURB);
  };
  const arc = (
    center: Point,
    startRadians: number,
    sweepRadians: number,
  ): void => {
    g.curve(
      {
        kind: "arc",
        center,
        radius: kerbRadius,
        startRadians,
        sweepRadians,
      },
      CURB_WIDTH,
      CURB,
    );
  };
  if (edge === "north") {
    line(
      { x: strip.left + radius, y: strip.top + 1 },
      { x: strip.right - radius, y: strip.top + 1 },
    );
    arc(
      { x: strip.left + radius, y: strip.top + radius },
      Math.PI,
      Math.PI / 2,
    );
    arc(
      { x: strip.right - radius, y: strip.top + radius },
      (Math.PI * 3) / 2,
      Math.PI / 2,
    );
  } else if (edge === "south") {
    line(
      { x: strip.left + radius, y: strip.bottom - 1 },
      { x: strip.right - radius, y: strip.bottom - 1 },
    );
    arc(
      { x: strip.left + radius, y: strip.bottom - radius },
      Math.PI,
      -Math.PI / 2,
    );
    arc(
      { x: strip.right - radius, y: strip.bottom - radius },
      Math.PI / 2,
      -Math.PI / 2,
    );
  } else if (edge === "west") {
    line(
      { x: strip.left + 1, y: strip.top + radius },
      { x: strip.left + 1, y: strip.bottom - radius },
    );
    arc(
      { x: strip.left + radius, y: strip.top + radius },
      Math.PI,
      Math.PI / 2,
    );
    arc(
      { x: strip.left + radius, y: strip.bottom - radius },
      Math.PI,
      -Math.PI / 2,
    );
  } else {
    line(
      { x: strip.right - 1, y: strip.top + radius },
      { x: strip.right - 1, y: strip.bottom - radius },
    );
    arc({ x: strip.right - radius, y: strip.top + radius }, 0, -Math.PI / 2);
    arc({ x: strip.right - radius, y: strip.bottom - radius }, 0, Math.PI / 2);
  }
}

function drawStripKerbs(
  g: SolidGeometry,
  strip: RoadStrip,
  other: RoadStrip | undefined,
): void {
  const { left, top, right, bottom, radius, open, fillCorners } = strip;
  const line = (from: Point, to: Point): void => {
    g.thickLine(from, to, CURB_WIDTH, CURB);
  };
  const sideSegments = (
    start: number,
    end: number,
    cover: { start: number; end: number } | null,
    skipStart: boolean,
    skipEnd: boolean,
  ): Array<{ start: number; end: number }> => {
    if (!(end > start)) return [];
    if (cover === null || cover.end <= start || cover.start >= end) {
      return [{ start, end }];
    }
    const segments: Array<{ start: number; end: number }> = [];
    // Extend into the other strip by one kerb width so concave corners stay
    // covered where the two side bands meet.
    if (cover.start > start && !skipStart) {
      segments.push({ start, end: Math.min(end, cover.start + CURB_WIDTH) });
    }
    if (cover.end < end && !skipEnd) {
      segments.push({ start: Math.max(start, cover.end - CURB_WIDTH), end });
    }
    return segments.filter((segment) => segment.end > segment.start);
  };
  // The edge facing the avenue's other half is an interior join, not a road
  // boundary: asphalt continues and no kerb runs along it.
  const avenueWest = strip.avenueSide === "west";
  const avenueEast = strip.avenueSide === "east";
  const avenueNorth = strip.avenueSide === "north";
  const avenueSouth = strip.avenueSide === "south";
  if (strip.orientation === "vertical") {
    const start = strip.roundedStart ? top + radius : top;
    const end = strip.roundedEnd ? bottom - radius : bottom;
    const westCover =
      other !== undefined && left > other.left && left < other.right
        ? { start: other.top, end: other.bottom }
        : null;
    const eastCover =
      other !== undefined && right > other.left && right < other.right
        ? { start: other.top, end: other.bottom }
        : null;
    for (const segment of avenueWest
      ? []
      : sideSegments(
          start,
          end,
          westCover,
          fillCorners.has("northWest"),
          fillCorners.has("southWest"),
        )) {
      line({ x: left + 1, y: segment.start }, { x: left + 1, y: segment.end });
    }
    for (const segment of avenueEast
      ? []
      : sideSegments(
          start,
          end,
          eastCover,
          fillCorners.has("northEast"),
          fillCorners.has("southEast"),
        )) {
      line(
        { x: right - 1, y: segment.start },
        { x: right - 1, y: segment.end },
      );
    }
    if (!open.has("north")) {
      if (strip.roundedStart) drawRoundedEndKerb(g, strip, "north");
      else line({ x: left, y: top + 1 }, { x: right, y: top + 1 });
    }
    if (!open.has("south")) {
      if (strip.roundedEnd) drawRoundedEndKerb(g, strip, "south");
      else line({ x: left, y: bottom - 1 }, { x: right, y: bottom - 1 });
    }
    return;
  }
  const start = strip.roundedStart ? left + radius : left;
  const end = strip.roundedEnd ? right - radius : right;
  const northCover =
    other !== undefined && top > other.top && top < other.bottom
      ? { start: other.left, end: other.right }
      : null;
  const southCover =
    other !== undefined && bottom > other.top && bottom < other.bottom
      ? { start: other.left, end: other.right }
      : null;
  for (const segment of avenueNorth
    ? []
    : sideSegments(
        start,
        end,
        northCover,
        fillCorners.has("northWest"),
        fillCorners.has("northEast"),
      )) {
    line({ x: segment.start, y: top + 1 }, { x: segment.end, y: top + 1 });
  }
  for (const segment of avenueSouth
    ? []
    : sideSegments(
        start,
        end,
        southCover,
        fillCorners.has("southWest"),
        fillCorners.has("southEast"),
      )) {
    line(
      { x: segment.start, y: bottom - 1 },
      { x: segment.end, y: bottom - 1 },
    );
  }
  if (!open.has("west")) {
    if (strip.roundedStart) drawRoundedEndKerb(g, strip, "west");
    else line({ x: left + 1, y: top }, { x: left + 1, y: bottom });
  }
  if (!open.has("east")) {
    if (strip.roundedEnd) drawRoundedEndKerb(g, strip, "east");
    else line({ x: right - 1, y: top }, { x: right - 1, y: bottom });
  }
}

function drawRoundedBoxKerbs(
  g: SolidGeometry,
  box: Rect & { radius: number; rounded: RoundedCorners },
): void {
  const radius = Math.min(
    box.radius,
    (box.right - box.left) / 2,
    (box.bottom - box.top) / 2,
  );
  const line = (from: Point, to: Point): void => {
    g.thickLine(from, to, CURB_WIDTH, CURB);
  };
  const arc = (
    center: Point,
    startRadians: number,
    sweepRadians: number,
  ): void => {
    g.curve(
      {
        kind: "arc",
        center,
        radius: Math.max(0, radius - 1),
        startRadians,
        sweepRadians,
      },
      CURB_WIDTH,
      CURB,
    );
  };
  if (!(radius > 0)) {
    // A square structure island: four straight bands meeting at the corners.
    line({ x: box.left, y: box.top + 1 }, { x: box.right, y: box.top + 1 });
    line(
      { x: box.left, y: box.bottom - 1 },
      { x: box.right, y: box.bottom - 1 },
    );
    line({ x: box.left + 1, y: box.top }, { x: box.left + 1, y: box.bottom });
    line({ x: box.right - 1, y: box.top }, { x: box.right - 1, y: box.bottom });
    return;
  }
  const topLeft = box.left + radius;
  const topRight = box.right - radius;
  const bottomLeft = box.left + radius;
  const bottomRight = box.right - radius;
  line({ x: topLeft, y: box.top + 1 }, { x: topRight, y: box.top + 1 });
  line(
    { x: bottomLeft, y: box.bottom - 1 },
    { x: bottomRight, y: box.bottom - 1 },
  );
  line(
    { x: box.left + 1, y: box.top + radius },
    { x: box.left + 1, y: box.bottom - radius },
  );
  line(
    { x: box.right - 1, y: box.top + radius },
    { x: box.right - 1, y: box.bottom - radius },
  );
  arc({ x: box.left + radius, y: box.top + radius }, Math.PI, Math.PI / 2);
  arc(
    { x: box.right - radius, y: box.top + radius },
    (Math.PI * 3) / 2,
    Math.PI / 2,
  );
  arc({ x: box.right - radius, y: box.bottom - radius }, 0, Math.PI / 2);
  arc(
    { x: box.left + radius, y: box.bottom - radius },
    Math.PI / 2,
    Math.PI / 2,
  );
}

function drawRoadKerbs(
  g: SolidGeometry,
  point: Point,
  openHeadings: ReadonlySet<Heading>,
  mode: RoadSilhouetteMode,
  cornerFills: ReadonlySet<RoadCorner> = new Set(),
  avenueSide?: Heading,
): void {
  const silhouette = buildRoadSilhouette(
    point,
    openHeadings,
    mode,
    0,
    cornerFills,
    avenueSide,
  );
  if (silhouette.strips.length === 0 && silhouette.roundedBox !== null) {
    drawRoundedBoxKerbs(g, silhouette.roundedBox);
    return;
  }
  for (const strip of silhouette.strips) {
    const other = silhouette.strips.find((candidate) => candidate !== strip);
    drawStripKerbs(g, strip, other);
  }
}

/** Authored openings for a committed tile; structure tiles open at their
 *  captured ports and across same-structure internal edges, never by contact.
 *  Avenue tiles additionally report the side facing their other half
 *  (`avenueSide`, which counts as open for the silhouette) and the diagonal
 *  cut a narrowing's ending tile takes (`cutCorner`). */
export function tileOpenHeadings(
  tile: Tile,
  structureById: ReadonlyMap<string, RoadStructure>,
  tileByKey: ReadonlyMap<string, Tile>,
): {
  open: ReadonlySet<Heading>;
  corners: ReadonlySet<RoadCorner>;
  mode: RoadSilhouetteMode;
  avenueSide?: Heading;
  cutCorner?: RoadCorner;
} {
  const structure =
    tile.roadStructureId === undefined
      ? undefined
      : structureById.get(tile.roadStructureId);
  const tileAt: AvenueTileAt = (point) => tileByKey.get(keyOf(point));
  if (structure === undefined) {
    return {
      open: new Set(tile.roadConnections),
      corners: new Set(),
      mode: "ordinary",
      avenueSide: tile.avenueSide,
      cutCorner: narrowingCutCorner(tile, tile, tileAt),
    };
  }
  const open = new Set<Heading>();
  const internal = new Set<Heading>();
  for (const port of structure.ports) {
    if (port.point.x === tile.x && port.point.y === tile.y) {
      open.add(port.edge);
    }
  }
  for (const { heading, offset } of CARDINAL_OFFSETS) {
    const neighbor = tileByKey.get(`${tile.x + offset.x},${tile.y + offset.y}`);
    if (
      neighbor !== undefined &&
      neighbor.roadStructureId === tile.roadStructureId
    ) {
      // The protected island is structure-owned but not a carriageway: keep
      // the ring's edge open toward it, without counting it as a road join.
      open.add(heading);
      if (neighbor.kind === "road") {
        internal.add(heading);
      }
    }
  }
  // A lane beside the junction whose other half is this tile opens the edge
  // so the two asphalt edges meet with no grass gap (D5).
  for (const heading of avenuePartnerHeadings(tile, tileAt)) {
    open.add(heading);
  }
  const corners = new Set(
    roadCornerFills(tile, internal, (diagonal, required) => {
      const diagonalTile = tileByKey.get(keyOf(diagonal));
      if (
        diagonalTile?.kind !== "road" ||
        diagonalTile.roadStructureId !== tile.roadStructureId
      ) {
        return false;
      }
      return required.every((heading) => {
        const offset = ROAD_DIRECTION_OFFSET[heading];
        const neighbor = tileByKey.get(
          keyOf({ x: diagonal.x + offset.x, y: diagonal.y + offset.y }),
        );
        return (
          neighbor?.kind === "road" &&
          neighbor.roadStructureId === tile.roadStructureId
        );
      });
    }),
  );
  // The corner between an avenue's two halves is asphalt, not a grass notch.
  for (const corner of avenueCornerFills(tile, open, tileAt)) {
    corners.add(corner);
  }
  return { open, corners, mode: "structure" };
}

/** Circulation arcs and the protected-island dot derived only from the
 *  serialized size/origin; never invents gameplay edges. The arcs form a
 *  plain ring — which way traffic circulates follows the map's driving
 *  side, not this drawing. */
function roundaboutVisualTemplate(
  structure: Extract<
    GameState["map"]["roadStructures"][number],
    { kind: "roundabout" }
  >,
): {
  circulationCurves: PathGeometry[];
  protectedIslands: Point[];
} {
  const dimension = ROUNDABOUT_DIMENSIONS[structure.size];
  const segmentCount = structure.size === "compact2x2" ? 4 : 8;
  const center = {
    x: structure.origin.x + (dimension - 1) / 2,
    y: structure.origin.y + (dimension - 1) / 2,
  };
  const radius = structure.size === "compact2x2" ? 0.58 : 1.08;
  const sweepRadians = -(Math.PI * 2) / segmentCount;
  return {
    circulationCurves: Array.from({ length: segmentCount }, (_, index) => ({
      kind: "arc" as const,
      center,
      radius,
      startRadians: -index * ((Math.PI * 2) / segmentCount),
      sweepRadians,
    })),
    protectedIslands: structure.size === "standard3x3" ? [{ ...center }] : [],
  };
}

function drawRoundabout(
  g: SolidGeometry,
  structure: Extract<
    GameState["map"]["roadStructures"][number],
    { kind: "roundabout" }
  >,
): void {
  const template = roundaboutVisualTemplate(structure);
  for (const curve of template.circulationCurves) {
    g.curve(
      toPixelGeometry(curve, center),
      ROUNDABOUT_STROKE_WIDTH,
      CENTERLINE,
    );
  }
  for (const port of structure.ports) {
    const portCenter = center(port.point);
    const endpoint = {
      x:
        portCenter.x +
        (port.edge === "east"
          ? tileSize / 2
          : port.edge === "west"
            ? -tileSize / 2
            : 0),
      y:
        portCenter.y +
        (port.edge === "south"
          ? tileSize / 2
          : port.edge === "north"
            ? -tileSize / 2
            : 0),
    };
    g.thickLine(portCenter, endpoint, ROUNDABOUT_STROKE_WIDTH, CENTERLINE);
    const marker = {
      x: portCenter.x + (endpoint.x - portCenter.x) * 0.7,
      y: portCenter.y + (endpoint.y - portCenter.y) * 0.7,
    };
    const markerLength = tileSize / 4;
    const markerThickness = 2;
    if (port.edge === "north" || port.edge === "south") {
      g.rect(
        marker.x - markerLength / 2,
        marker.y - markerThickness / 2,
        markerLength,
        markerThickness,
        CENTERLINE,
      );
    } else {
      g.rect(
        marker.x - markerThickness / 2,
        marker.y - markerLength / 2,
        markerThickness,
        markerLength,
        CENTERLINE,
      );
    }
  }
  for (const island of template.protectedIslands) {
    g.circle(center(island), tileSize * 0.3, ROUNDABOUT_ISLAND);
  }
}

function drawLotPerimeters(
  g: SolidGeometry,
  map: GameMap,
  tileByKey: ReadonlyMap<string, Tile>,
  tileOwners: ReadonlyMap<string, number>,
): void {
  const isVacant = (tile: Tile | undefined, area: AreaKind): boolean =>
    tile !== undefined &&
    tile.kind === "empty" &&
    tile.area === area &&
    tile.roadStructureId === undefined &&
    !tileOwners.has(keyOf(tile));
  for (const tile of map.tiles) {
    if (tile.area === undefined || !isVacant(tile, tile.area)) continue;
    const area = tile.area;
    const edge = areaFills[area];
    for (const { heading, offset } of CARDINAL_OFFSETS) {
      const neighbor = tileByKey.get(
        `${tile.x + offset.x},${tile.y + offset.y}`,
      );
      if (isVacant(neighbor, area)) continue;
      const { from, to } = tileEdgeEndpoints(tile, heading);
      g.dashedLine(
        from,
        to,
        LOT_DASH_WIDTH,
        LOT_DASH_LENGTH,
        LOT_GAP_LENGTH,
        edge,
      );
    }
  }
}

type TrackPiece = {
  kind: "straight" | "corner" | "half";
  rotation: 0 | 90 | 180 | 270;
};

/** N=1, E=2, S=4, W=8; art begins west–east or west–north. */
export const TRACK_PIECES: readonly (readonly TrackPiece[])[] = [
  [],
  [{ kind: "half", rotation: 90 }],
  [{ kind: "half", rotation: 180 }],
  [{ kind: "corner", rotation: 90 }],
  [{ kind: "half", rotation: 270 }],
  [{ kind: "straight", rotation: 90 }],
  [{ kind: "corner", rotation: 180 }],
  [
    { kind: "straight", rotation: 90 },
    { kind: "half", rotation: 180 },
  ],
  [{ kind: "half", rotation: 0 }],
  [{ kind: "corner", rotation: 0 }],
  [{ kind: "straight", rotation: 0 }],
  [
    { kind: "straight", rotation: 0 },
    { kind: "half", rotation: 90 },
  ],
  [{ kind: "corner", rotation: 270 }],
  [
    { kind: "straight", rotation: 90 },
    { kind: "half", rotation: 0 },
  ],
  [
    { kind: "straight", rotation: 0 },
    { kind: "half", rotation: 270 },
  ],
  [
    { kind: "straight", rotation: 0 },
    { kind: "half", rotation: 90 },
    { kind: "half", rotation: 270 },
  ],
];

function drawTracks(
  g: SolidGeometry,
  sprites: number[],
  state: GameState,
): void {
  const trackKeys = new Set(
    state.map.tiles
      .filter((tile) => tile.hasTrack === true)
      .map((tile) => `${tile.x},${tile.y}`),
  );
  if (trackKeys.size === 0) return;

  for (const tile of state.map.tiles) {
    if (tile.hasTrack !== true) continue;
    const tileCenter = center(tile);
    let mask = 0;
    for (const [index, { offset }] of CARDINAL_OFFSETS.entries()) {
      if (trackKeys.has(`${tile.x + offset.x},${tile.y + offset.y}`))
        mask |= 1 << index;
    }
    if (mask === 0) {
      // Canvas strokes an arc (radius 4, lineWidth 4): a ring band 2..6.
      g.ring(tileCenter, 4 + TRACK_WIDTH / 2, TRACK_WIDTH, TRACK);
    }
    for (const piece of TRACK_PIECES[mask]!) {
      const angle = (piece.rotation * Math.PI) / 180;
      const half = piece.kind === "half";
      const shift = half ? tileSize / 4 : 0;
      sprites.push(
        tileCenter.x - Math.cos(angle) * shift,
        tileCenter.y - Math.sin(angle) * shift,
        angle,
        half ? tileSize / 4 : tileSize / 2,
        tileSize / 2,
        (SPRITE_TEXELS_PER_TILE / SPRITE_ATLAS_WIDTH) * (half ? 0.5 : 1),
        SPRITE_TEXELS_PER_TILE / SPRITE_ATLAS_HEIGHT,
        piece.kind === "corner"
          ? TRANSIT_SPRITE_LAYERS.trackCorner
          : TRANSIT_SPRITE_LAYERS.trackStraight,
        1,
        1,
        1,
        1,
        0,
        0,
      );
    }
  }
}

/** One small wave mark per water tile, moved about so they do not line up. */
function drawWaves(g: SolidGeometry, map: GameMap): void {
  const segments = 6;
  for (const tile of map.tiles) {
    if (tile.kind !== "water") continue;
    const left =
      tile.x * tileSize + 5 + tileHash(tile.x, tile.y, 6) * WAVE_JITTER_PX;
    const middle =
      tile.y * tileSize + 11 + tileHash(tile.x, tile.y, 7) * WAVE_JITTER_PX;
    const at = (step: number): Point => ({
      x: left + (step / segments) * WAVE_LENGTH_PX,
      y: middle - Math.sin((step / segments) * Math.PI * 2) * 2,
    });
    for (let step = 0; step < segments; step += 1) {
      g.thickLine(at(step), at(step + 1), 1.5, WATER_WAVE);
    }
  }
}

function drawTrees(
  g: SolidGeometry,
  sprites: number[],
  map: GameMap,
  islandKeys: ReadonlySet<string>,
  tileOwners: ReadonlyMap<string, number>,
  transitNodeKeys: ReadonlySet<string>,
): void {
  for (const tile of map.tiles) {
    if (
      tile.kind !== "empty" ||
      (tile.area !== undefined && tile.area !== "park") ||
      tile.hasTrack === true ||
      tile.roadStructureId !== undefined ||
      islandKeys.has(keyOf(tile)) ||
      tileOwners.has(keyOf(tile)) ||
      transitNodeKeys.has(keyOf(tile)) ||
      isBeach(map, tile)
    ) {
      continue;
    }
    const rate = tile.area === "park" ? PARK_TREE_RATE : TREE_RATE;
    if (tileHash(tile.x, tile.y, 1) >= rate) continue;
    const jx = (tileHash(tile.x, tile.y, 2) - 0.5) * TREE_JITTER_PX;
    const jy = (tileHash(tile.x, tile.y, 3) - 0.5) * TREE_JITTER_PX;
    const radius =
      TREE_MIN_RADIUS + tileHash(tile.x, tile.y, 4) * TREE_RADIUS_SPAN;
    const canopy = {
      x: tile.x * tileSize + tileSize / 2 + jx,
      y: tile.y * tileSize + tileSize / 2 + jy,
    };
    // The flat canopy fill is gone; the tree sprite draws the tree. The
    // small offset shadow stays.
    g.circle(
      { x: canopy.x + ROOF_SHADOW_OFFSET, y: canopy.y + ROOF_SHADOW_OFFSET },
      radius,
      BUILDING_SHADOW,
      TREE_CANOPY_SEGMENTS,
    );
    const variant = treeSpriteLayer(tileHash(tile.x, tile.y, 5));
    sprites.push(
      canopy.x,
      canopy.y,
      0,
      radius,
      radius,
      SPRITE_TEXELS_PER_TILE / SPRITE_ATLAS_WIDTH,
      SPRITE_TEXELS_PER_TILE / SPRITE_ATLAS_HEIGHT,
      variant,
      1,
      1,
      1,
      1,
      0,
      0,
    );
  }
}

/**
 * Decorative rim strictly outside the playable interior, emitted before
 * terrain. Non-overlapping bands only: the main band (outer `outset-bevel`
 * px) plus the lighter inner bevel band (`bevel` px) on every side, with
 * rounded corner annuli/disks, reaching the full outset at each edge
 * midpoint. Nothing paints inside [0, W] x [0, H]; interior bounds and
 * picking are unchanged. Shortcut note: corner pieces assume the map is at
 * least a few tiles across (true for every sandbox size).
 */
function drawBoardFrame(g: SolidGeometry, map: GameMap): void {
  const outset = BOARD_FRAME_OUTSET_PX;
  const bevel = Math.max(1, Math.floor((outset * 3) / 8));
  const main = outset - bevel;
  const width = map.width * tileSize;
  const height = map.height * tileSize;
  // Emit every piece of one colour consecutively (straight bands, then
  // corner annuli/disks): the Canvas2D fallback merges only consecutive
  // same-colour shapes into one fill path, so interleaving colours left
  // AA seams at the joins. Bands never overlap, so reordering is safe.
  const corners: Array<{ center: Point; start: number }> = [
    { center: { x: 0, y: 0 }, start: Math.PI },
    { center: { x: width, y: 0 }, start: Math.PI * 1.5 },
    { center: { x: width, y: height }, start: 0 },
    { center: { x: 0, y: height }, start: Math.PI / 2 },
  ];
  // Main straight bands, spanning between the corner squares.
  g.rect(0, -outset, width, main, BOARD_FRAME);
  g.rect(0, height + bevel, width, main, BOARD_FRAME);
  g.rect(-outset, 0, main, height, BOARD_FRAME);
  g.rect(width + bevel, 0, main, height, BOARD_FRAME);
  // Rounded corner annuli centered on the interior corners, from radius
  // `bevel` to `outset`.
  for (const { center, start } of corners) {
    const segments = 6;
    for (let index = 0; index < segments; index += 1) {
      const a0 = start + (Math.PI / 2) * (index / segments);
      const a1 = start + (Math.PI / 2) * ((index + 1) / segments);
      const inner0 = {
        x: center.x + Math.cos(a0) * bevel,
        y: center.y + Math.sin(a0) * bevel,
      };
      const inner1 = {
        x: center.x + Math.cos(a1) * bevel,
        y: center.y + Math.sin(a1) * bevel,
      };
      const outer0 = {
        x: center.x + Math.cos(a0) * outset,
        y: center.y + Math.sin(a0) * outset,
      };
      const outer1 = {
        x: center.x + Math.cos(a1) * outset,
        y: center.y + Math.sin(a1) * outset,
      };
      g.triangle(inner0, inner1, outer1, BOARD_FRAME);
      g.triangle(inner0, outer1, outer0, BOARD_FRAME);
    }
  }
  // Bevel straight bands, adjacent to the interior edge.
  g.rect(0, -bevel, width, bevel, BOARD_FRAME_BEVEL);
  g.rect(0, height, width, bevel, BOARD_FRAME_BEVEL);
  g.rect(-bevel, 0, bevel, height, BOARD_FRAME_BEVEL);
  g.rect(width, 0, bevel, height, BOARD_FRAME_BEVEL);
  // Bevel quarter disks inside each corner annulus.
  for (const { center, start } of corners) {
    quarterDisk(g, center, bevel, start, Math.PI / 2, BOARD_FRAME_BEVEL);
  }
}

/** One-way arrows and junction signs as their own solid range. Arrows skip any
 *  tile in the optional exclusion set ("x,y" tile keys). Camera moves and ticks never
 *  invalidate this geometry: it derives only from the committed map. */
export function buildRoadSigns(
  state: GameState,
  excludeTileKeys?: ReadonlySet<string>,
): Float32Array<ArrayBuffer> {
  const signs = new SolidGeometry();
  for (const tile of state.map.tiles) {
    if (
      tile.kind === "road" &&
      tile.oneWay !== undefined &&
      // Avenue lanes carry one-way arrows internally but show none: the
      // double yellow already says traffic moves both ways (D5).
      tile.avenueSide == null &&
      !excludeTileKeys?.has(keyOf(tile))
    ) {
      // On a dead-end tile the full-length glyph reaches the closed-end
      // kerb exactly and paints over it: whichever of the tip or tail faces
      // the closed edge. Shrink the glyph symmetrically there; open tiles
      // keep the full span.
      const deadEnd =
        !tile.roadConnections.includes(tile.oneWay) ||
        !tile.roadConnections.includes(OPPOSITE_HEADING[tile.oneWay]);
      directionArrow(
        signs,
        tile,
        tile.oneWay,
        ONE_WAY_ARROW,
        ONE_WAY_ARROW_WIDTH,
        deadEnd ? CLOSED_END_ARROW_HALF : tileSize / 4,
      );
    }
  }
  drawJunctionSigns(signs, state.map);
  return signs.toFloat32Array();
}

/** Tile keys covered by the selected route's connected current road paths —
 *  the one-way glyphs its markers replace. A metro or unknown id yields an
 *  empty set, so road arrows never filter for it. */
export function selectedRouteRoadTileKeys(
  state: GameState,
  selectedRouteId: string | null,
): Set<string> {
  const keys = new Set<string>();
  if (selectedRouteId === null) return keys;
  const route = state.transit.routes.find(
    (candidate) => candidate.id === selectedRouteId,
  );
  if (route === undefined) return keys;
  for (const leg of route.legs) {
    if (leg.status !== "connected") continue;
    const path = leg.currentPath;
    if (path === null || path.kind !== "road") continue;
    for (const step of path.steps) keys.add(keyOf(step.position));
  }
  return keys;
}

/**
 * Tessellates the structural map scene — tile fills/grid, shaded ground under
 * road silhouettes, vacant-lot perimeters, tree shadows, kerbs, roads,
 * automatic junctions, roundabouts, isolated-track indicators, and building
 * shadows. Trees, buildings and connected rails emit structural sprite rows.
 * One-way arrows and junction signs emit as a separate solid range so the host
 * can paint them over the opaque rail art, trees and buildings; transit-node markers are emitted separately above
 * routes by transitBatch.
 */
export function buildMapBatch(
  state: GameState,
  gridMode: GridMode = "normal",
): {
  vertices: Float32Array<ArrayBuffer>;
  roadSigns: Float32Array<ArrayBuffer>;
  sprites: Float32Array<ArrayBuffer>;
} {
  const g = new SolidGeometry();
  const sprites: number[] = [];
  const islandKeys = protectedIslandKeys(state);
  const tileOwners = occupiedTileOwners(state);
  const transitNodeKeys = new Set(
    [...state.transit.stops, ...state.transit.stations]
      .filter((node) => node.status === "present")
      .map((node) => keyOf(node.position)),
  );
  const tileByKey = new Map(state.map.tiles.map((tile) => [keyOf(tile), tile]));

  const structureById = new Map(
    state.map.roadStructures.map((structure) => [structure.id, structure]),
  );
  const roadTiles: Array<{
    tile: Tile;
    open: ReadonlySet<Heading>;
    corners: ReadonlySet<RoadCorner>;
    mode: RoadSilhouetteMode;
    avenueSide?: Heading;
    cutCorner?: RoadCorner;
  }> = [];
  drawBoardFrame(g, state.map);
  for (const tile of state.map.tiles) {
    const color = tileFillColor(state.map, tile, islandKeys, tileOwners);
    fillTileRect(g, tile, color);
    if (tile.kind === "road") {
      const { open, corners, mode, avenueSide, cutCorner } = tileOpenHeadings(
        tile,
        structureById,
        tileByKey,
      );
      roadTiles.push({ tile, open, corners, mode, avenueSide, cutCorner });
    }
  }
  drawWaves(g, state.map);
  const roadTileByKey = new Map(
    roadTiles.map((facts) => [keyOf(facts.tile), facts] as const),
  );
  // Emit every opaque asphalt silhouette consecutively so Canvas2D fills
  // connected roads in one path instead of leaving AA seams across the run.
  // The asphalt is inset by the curb width; the kerb pass below paints the
  // remaining band inside the same silhouette. `avenueSide` reaches the tile
  // boundary toward the other half so the two halves share one asphalt piece.
  for (const { tile, open, corners, mode, avenueSide } of roadTiles) {
    drawRoadSilhouette(g, tile, open, ROAD_FILL, {
      mode,
      inset: CURB_WIDTH,
      cornerFills: corners,
      avenueSide,
    });
  }
  for (const { tile, open, corners, mode, avenueSide } of roadTiles) {
    if (avenueSide === undefined || !hasBusLane(tile)) continue;
    drawBusLane(g, { tile, open, corners, mode, avenueSide });
  }

  if (gridMode !== "hidden") {
    const grid = gridMode === "faint" ? GRID_FAINT : GRID;
    const boardWidth = state.map.width * tileSize;
    const boardHeight = state.map.height * tileSize;
    for (let x = 0; x <= state.map.width; x += 1) {
      g.thickLine(
        { x: x * tileSize, y: 0 },
        { x: x * tileSize, y: boardHeight },
        GRID_WIDTH,
        grid,
      );
    }
    for (let y = 0; y <= state.map.height; y += 1) {
      g.thickLine(
        { x: 0, y: y * tileSize },
        { x: boardWidth, y: y * tileSize },
        GRID_WIDTH,
        grid,
      );
    }
  }

  drawLotPerimeters(g, state.map, tileByKey, tileOwners);
  drawTrees(g, sprites, state.map, islandKeys, tileOwners, transitNodeKeys);

  // Trees precede buildings; transit nodes use the later marker range.
  for (const building of state.buildings) {
    const layer = spriteLayerFor(building.type);
    if (layer === undefined) continue;
    const definition = BUILDING_CATALOG[building.type];
    // Center of the rotated occupied footprint, but the half-extents and
    // uv scale stay the unrotated native footprint: the shader's rotation
    // handles orientation, so extents must not be swapped here too.
    const rotated = getRotatedFootprintSize(building.type, building.rotation);
    const sourceWidth = definition.width * SPRITE_TEXELS_PER_TILE;
    const sourceHeight = definition.height * SPRITE_TEXELS_PER_TILE;
    sprites.push(
      (building.origin.x + rotated.width / 2) * tileSize,
      (building.origin.y + rotated.height / 2) * tileSize,
      (building.rotation * Math.PI) / 180,
      (definition.width * tileSize) / 2,
      (definition.height * tileSize) / 2,
      sourceWidth / SPRITE_ATLAS_WIDTH,
      sourceHeight / SPRITE_ATLAS_HEIGHT,
      layer,
      1,
      1,
      1,
      1,
      0,
      0,
    );
  }

  for (const { tile, open, corners, mode, avenueSide } of roadTiles) {
    drawRoadKerbs(g, tile, open, mode, corners, avenueSide);
  }
  // Markings: the grey centreline stays on streets only. Avenue tiles draw
  // the double yellow on their shared edge plus the dashed lane line; one-way
  // streets draw the dashed lane line under their arrow; a narrowing's ending
  // tile has its outer corner cut back to grass.
  // Two passes so same-colour shapes emit consecutively: all yellow avenue
  // centrelines first, then all white lane dashes. Canvas2D merges
  // consecutive same-RGBA opaque shapes into one fill run, and the per-tile
  // yellow/white alternation otherwise defeats that merge. The reorder is
  // pixel-identical because centrelines and lane dashes are geometrically
  // disjoint; each tile keeps its cut-then-centreline order within the pass.
  for (const {
    tile,
    open,
    corners,
    mode,
    avenueSide,
    cutCorner,
  } of roadTiles) {
    if (mode !== "ordinary") continue;
    if (cutCorner !== undefined) {
      drawNarrowingCutCorner(g, tile, cutCorner, groundFill(state.map, tile));
    }
    if (avenueSide !== undefined) {
      const partner = roadTileByKey.get(
        keyOf({
          x: tile.x + ROAD_DIRECTION_OFFSET[avenueSide].x,
          y: tile.y + ROAD_DIRECTION_OFFSET[avenueSide].y,
        }),
      );
      // Two ordinary paired halves compute the exact same shared-edge line.
      // Emit it from the south/east half only; junction-shadowed or otherwise
      // one-sided partners still need each ordinary half's own pass.
      if (
        partner?.mode === "ordinary" &&
        partner.avenueSide === OPPOSITE_HEADING[avenueSide] &&
        (avenueSide === "north" || avenueSide === "west")
      ) {
        continue;
      }
      drawAvenueCenterline(
        g,
        { tile, open, mode, corners, avenueSide },
        partner,
        narrowingTransitionEnd(tile, partner?.tile),
      );
    }
  }
  for (const { tile, mode, avenueSide } of roadTiles) {
    if (mode !== "ordinary") continue;
    if (avenueSide !== undefined && hasBusLane(tile)) {
      drawBusLaneLine(g, tile, avenueSide);
    } else if (avenueSide !== undefined) {
      drawLaneMarkings(g, tile, avenueSide);
    } else if (tile.oneWay !== undefined) {
      drawLaneMarkings(g, tile);
    } else {
      drawOrdinaryRoad(g, tile);
    }
  }
  for (const structure of state.map.roadStructures) {
    if (structure.kind !== "automaticJunction") continue;
    for (const port of structure.ports) {
      // An avenue arm carries no centre line inside the crossing (D5): the
      // port's outside neighbour being an avenue tile suppresses the stub.
      const outside = tileByKey.get(
        keyOf({
          x: port.point.x + ROAD_DIRECTION_OFFSET[port.edge].x,
          y: port.point.y + ROAD_DIRECTION_OFFSET[port.edge].y,
        }),
      );
      if (outside?.kind === "road" && outside.avenueSide != null) continue;
      g.thickLine(
        center(port.point),
        connectionEndpoint(port.point, port.edge),
        ROAD_STROKE_WIDTH,
        CENTERLINE,
      );
    }
  }
  drawStopLines(g, state.map, ROAD_HALF_WIDTH - CURB_WIDTH);
  for (const structure of state.map.roadStructures) {
    if (structure.kind === "roundabout") {
      drawRoundabout(g, structure);
    }
  }

  drawTracks(g, sprites, state);

  // One footprint shadow per sprite-bearing building (rotated size, same
  // +3/+3 offset as before). Flat roofs and outlines are gone — the textured
  // sprite pass draws the buildings — and busStop/metroStation are skipped
  // entirely: transitBatch markers stay alone over terrain.
  for (const building of state.buildings) {
    if (spriteLayerFor(building.type) === undefined) continue;
    const rotated = getRotatedFootprintSize(building.type, building.rotation);
    g.rect(
      building.origin.x * tileSize + ROOF_SHADOW_OFFSET,
      building.origin.y * tileSize + ROOF_SHADOW_OFFSET,
      rotated.width * tileSize,
      rotated.height * tileSize,
      BUILDING_SHADOW,
    );
  }

  return {
    vertices: g.toFloat32Array(),
    roadSigns: buildRoadSigns(state),
    sprites: new Float32Array(sprites) as Float32Array<ArrayBuffer>,
  };
}
