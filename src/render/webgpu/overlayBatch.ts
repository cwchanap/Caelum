import type {
  BuildingType,
  GameMap,
  GameState,
  Heading,
  Point,
  RoadStructure,
  Tile,
} from "../../domain/types";
import { ROAD_DIRECTION_OFFSET } from "../../domain/types";
import type { AuthoredRoadTilePreview } from "../../runtime/backend/types";
import type { RoadMutationPreviewView } from "../../runtime/types";
import {
  buildRoadMutationPreview,
  parseSelectedPoint,
  selectRouteEditorView,
  staleHeldRoadPreview,
} from "../../runtime/runtimeSelectors";
import { getBuildingFootprint } from "../../domain/catalog/buildings";
import {
  METRO_STATION_COVERAGE_RADIUS,
  stopCoverageRadius,
} from "../../domain/catalog/transit";
import {
  canPlaceBusStop,
  isAreaPaintable,
  isBuildingAffordableForPresentation,
  canPlaceBuilding,
} from "../placementValidation";
import { rectanglePoints } from "../../ui/roadDrag";
import {
  heldRoadPreviewVisible,
  type DragGesture,
  type UiState,
} from "../../ui/uiState";
import { tileSize } from "../boardTransform";
import { colors } from "../colors";
import { failedLegMarkerPoint } from "../mapTextOverlay";
import {
  type AvenueTileAt,
  type AvenueTileFacts,
  avenueCornerFills,
  avenuePartnerHeadings,
  directionArrow,
  drawNarrowingCutCorner,
  drawNarrowingCutKerb,
  drawRoadReusePatch,
  drawRoadSilhouette,
  hasBusLane,
  narrowingCutCorner,
  narrowingCutPoints,
  roadCornerFills,
  terrainFillAt,
  tileOpenHeadings,
  type RoadCorner,
  type RoadSilhouetteMode,
} from "./mapBatch";
import { draftLegVertices } from "./transitBatch";
import { isUndergroundView } from "./undergroundView";
import { SolidGeometry, parseColor, withAlpha } from "./primitives";
import {
  CROWDING_FULL_ALPHA,
  CROWDING_HALF_ALPHA,
  demandAlpha,
} from "../overlayAlpha";

const previewStrokeInset = 2;

const HOVER = parseColor(colors.hover);
const MISSING_HANDLE_DASH = { dash: 4, gap: 3 };
const BADGE_BACKGROUND = parseColor(colors.badgeBackground);
const BADGE_TEXT = parseColor(colors.badgeText);
const UNSERVED = parseColor(colors.unserved);
const LATE = parseColor(colors.late);
const PREVIEW_VALID = parseColor(colors.previewValid);
const PREVIEW_INVALID = parseColor(colors.previewInvalid);
const PREVIEW_VALID_STROKE = parseColor(colors.previewValidStroke);
const PREVIEW_INVALID_STROKE = parseColor(colors.previewInvalidStroke);
const PREVIEW_REUSE_STROKE = parseColor(colors.roadCurb);
const ONE_WAY_ARROW = parseColor(colors.oneWayArrow);
const COVERAGE = parseColor(colors.coverage);
const DEMAND = parseColor(colors.demand);
const TRAFFIC = parseColor(colors.traffic);
const CROWDING = parseColor(colors.crowding);

type Rgb = ReturnType<typeof parseColor>;

function strokeRect(
  g: SolidGeometry,
  x: number,
  y: number,
  width: number,
  height: number,
  thickness: number,
  color: Rgb,
): void {
  g.thickLine({ x, y }, { x: x + width, y }, thickness, color);
  g.thickLine(
    { x: x + width, y },
    { x: x + width, y: y + height },
    thickness,
    color,
  );
  g.thickLine(
    { x: x + width, y: y + height },
    { x, y: y + height },
    thickness,
    color,
  );
  g.thickLine({ x, y: y + height }, { x, y }, thickness, color);
}

function fillTile(g: SolidGeometry, point: Point, color: Rgb): void {
  g.rect(point.x * tileSize, point.y * tileSize, tileSize, tileSize, color);
}

function strokeTile(g: SolidGeometry, point: Point, color: Rgb): void {
  strokeRect(
    g,
    point.x * tileSize + previewStrokeInset,
    point.y * tileSize + previewStrokeInset,
    tileSize - previewStrokeInset * 2,
    tileSize - previewStrokeInset * 2,
    2,
    color,
  );
}

/** The pieces of segment p→q lying outside the narrowing cut triangle.
 *  The triangle is convex, so the inside set is one interval; subtracting
 *  it from the segment leaves at most two outside pieces. */
function segmentOutsideCut(
  p: Point,
  q: Point,
  cut: { a: Point; b: Point; tip: Point },
): Array<readonly [Point, Point]> {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  // f(t) = edgeCross(edge, p + t·d); inside the triangle ⇔ f(t) has the
  // interior sign (or zero) on every edge. Each constraint is linear.
  let t0 = 0;
  let t1 = 1;
  const edges = [
    { from: cut.a, to: cut.b, opposite: cut.tip },
    { from: cut.b, to: cut.tip, opposite: cut.a },
    { from: cut.tip, to: cut.a, opposite: cut.b },
  ];
  for (const { from, to, opposite } of edges) {
    const ex = to.x - from.x;
    const ey = to.y - from.y;
    const at = (t: number): number =>
      ex * (p.y + t * dy - from.y) - ey * (p.x + t * dx - from.x);
    const refSign =
      Math.sign(ex * (opposite.y - from.y) - ey * (opposite.x - from.x)) || 1;
    const a = at(0) * refSign;
    const b = (at(1) - at(0)) * refSign;
    if (b === 0) {
      if (a < 0) return [[p, q]];
      continue;
    }
    const bound = -a / b;
    if (b > 0) {
      t0 = Math.max(t0, bound);
    } else {
      t1 = Math.min(t1, bound);
    }
  }
  if (t0 >= t1) return [[p, q]];
  if (t0 <= 0 && t1 >= 1) return [];
  const lerp = (t: number): Point => ({ x: p.x + dx * t, y: p.y + dy * t });
  const pieces: Array<readonly [Point, Point]> = [];
  if (t0 > 1e-9) pieces.push([p, lerp(t0)]);
  if (t1 < 1 - 1e-9) pieces.push([lerp(t1), q]);
  return pieces;
}

/** Neutral reuse outline with the sides facing an open port clipped out, so
 *  it never draws a kerb-coloured bar across a repaired lane. `cutCorner`
 *  clips the rectangle to a narrowing's chamfer the same way. */
function strokeReuseOutline(
  g: SolidGeometry,
  point: Point,
  openHeadings: Iterable<Heading>,
  color: Rgb,
  cutCorner?: RoadCorner,
): void {
  const open = new Set(openHeadings);
  const x0 = point.x * tileSize + previewStrokeInset;
  const y0 = point.y * tileSize + previewStrokeInset;
  const x1 = point.x * tileSize + tileSize - previewStrokeInset;
  const y1 = point.y * tileSize + tileSize - previewStrokeInset;
  const cut =
    cutCorner === undefined ? null : narrowingCutPoints(point, cutCorner);
  const edge = (from: Point, to: Point, skip: boolean): void => {
    if (skip) return;
    const pieces =
      cut === null ? [[from, to] as const] : segmentOutsideCut(from, to, cut);
    for (const [a, b] of pieces) {
      g.thickLine(a, b, 2, color);
    }
  };
  edge({ x: x0, y: y0 }, { x: x1, y: y0 }, open.has("north"));
  edge({ x: x1, y: y0 }, { x: x1, y: y1 }, open.has("east"));
  edge({ x: x1, y: y1 }, { x: x0, y: y1 }, open.has("south"));
  edge({ x: x0, y: y1 }, { x: x0, y: y0 }, open.has("west"));
}

function isInMap(state: GameState, point: Point): boolean {
  return (
    point.x >= 0 &&
    point.x < state.map.width &&
    point.y >= 0 &&
    point.y < state.map.height
  );
}

function drawCoverageSquare(
  g: SolidGeometry,
  center: Point,
  radius: number,
): void {
  g.rect(
    (center.x - radius) * tileSize,
    (center.y - radius) * tileSize,
    tileSize * (radius * 2 + 1),
    tileSize * (radius * 2 + 1),
    COVERAGE,
  );
}

function drawDataOverlays(
  g: SolidGeometry,
  state: GameState,
  ui: UiState,
): void {
  if (ui.activeOverlay === "coverage") {
    for (const stop of state.transit.stops) {
      if (stop.status !== "present") continue;
      drawCoverageSquare(g, stop.position, stopCoverageRadius(stop));
    }
    for (const station of state.transit.stations) {
      if (station.status !== "present") continue;
      drawCoverageSquare(g, station.position, METRO_STATION_COVERAGE_RADIUS);
    }
  }

  if (ui.activeOverlay === "demand") {
    for (const row of state.demandFlow) {
      fillTile(g, row.point, withAlpha(DEMAND, demandAlpha(row.count)));
    }
  }

  if (ui.activeOverlay === "traffic") {
    for (const row of state.trafficFlow) {
      fillTile(g, row.point, withAlpha(TRAFFIC, row.fullness));
    }
  }

  if (ui.activeOverlay === "crowding") {
    const occupancyByPlatform = new Map(
      state.platformOccupancy.map((row) => [row.platformId, row]),
    );
    const nodes = [...state.transit.stops, ...state.transit.stations].filter(
      (node) => node.status === "present",
    );
    for (const node of nodes) {
      let maxRatio = 0;
      for (const platform of node.platforms) {
        const entry = occupancyByPlatform.get(platform.id);
        if (entry !== undefined && entry.capacity > 0) {
          maxRatio = Math.max(maxRatio, entry.count / entry.capacity);
        }
      }
      if (maxRatio <= 0.5) continue;
      fillTile(
        g,
        node.position,
        withAlpha(
          CROWDING,
          maxRatio >= 1 ? CROWDING_FULL_ALPHA : CROWDING_HALF_ALPHA,
        ),
      );
    }
  }

  if (ui.hoverTile !== null && isInMap(state, ui.hoverTile)) {
    if (ui.activeTool === "busStop") {
      drawCoverageSquare(
        g,
        ui.hoverTile,
        stopCoverageRadius({ kind: "busStop" }),
      );
    } else if (ui.activeTool === "metroStation") {
      drawCoverageSquare(g, ui.hoverTile, METRO_STATION_COVERAGE_RADIUS);
    }
  }
}

/** Any building whose footprint contains the selected tile, ignoring type:
 *  transit selections keep priority via selectedNodeKind. */
function findSelectedBuilding(
  state: GameState,
  ui: UiState,
): GameState["buildings"][number] | undefined {
  if (ui.selectedNodeKind !== null) return undefined;
  if (ui.selectedVehicleId !== null) return undefined;
  const point = parseSelectedPoint(ui.selectedId);
  if (point === null) return undefined;
  return state.buildings.find((building) =>
    building.occupiedTiles.some(
      (tile) => tile.x === point.x && tile.y === point.y,
    ),
  );
}

function drawSelectedBuilding(
  g: SolidGeometry,
  state: GameState,
  ui: UiState,
): void {
  const building = findSelectedBuilding(state, ui);
  if (building === undefined) return;

  for (const tile of building.occupiedTiles) {
    strokeTile(g, tile, DEMAND);
  }

  if (ui.activeOverlay !== "demand") {
    for (const row of state.demandFlow) {
      if (
        !building.occupiedTiles.some(
          (tile) => tile.x === row.point.x && tile.y === row.point.y,
        )
      ) {
        continue;
      }
      fillTile(g, row.point, withAlpha(DEMAND, demandAlpha(row.count)));
    }
  }
}

function drawBrokenRouteMarkers(
  g: SolidGeometry,
  state: GameState,
  ui: UiState,
): void {
  if (ui.selectedRouteId === null) return;
  const busRoute = state.transit.routes.find(
    (route) => route.id === ui.selectedRouteId,
  );
  if (busRoute !== undefined && isUndergroundView(ui)) return;
  const selected =
    busRoute ??
    state.transit.metroLines.find((line) => line.id === ui.selectedRouteId);
  if (selected === undefined) return;

  selected.legs.forEach((leg, legIndex) => {
    if (leg.status === "connected") return;
    const marker = failedLegMarkerPoint(state, leg);
    if (marker === null) return;
    const x = marker.x * tileSize + tileSize / 2;
    const y = marker.y * tileSize + tileSize / 2;
    const focused =
      ui.routeFailureFocus?.routeId === selected.id &&
      ui.routeFailureFocus.legIndex === legIndex;
    const lineWidth = focused ? 4 : 3;
    if (leg.status === "missingNode") {
      strokeRect(g, x - 8, y - 8, 16, 16, lineWidth, UNSERVED);
      g.thickLine(
        { x: x - 5, y: y - 5 },
        { x: x + 5, y: y + 5 },
        lineWidth,
        UNSERVED,
      );
      g.thickLine(
        { x: x + 5, y: y - 5 },
        { x: x - 5, y: y + 5 },
        lineWidth,
        UNSERVED,
      );
    } else {
      g.circle({ x, y }, focused ? 8 : 6, LATE);
    }
  });
}

/** At-risk waiting riders on the selected line: one compact warning ring per
 *  present stop/station whose platform row is at risk. Rendered from the live
 *  frame rows each batch build — no cached marker state. */
function drawWaitRiskMarkers(
  g: SolidGeometry,
  state: GameState,
  ui: UiState,
): void {
  if (ui.selectedRouteId === null) return;
  if (
    isUndergroundView(ui) &&
    !state.transit.metroLines.some((line) => line.id === ui.selectedRouteId)
  ) {
    return;
  }
  const nodesByPlatform = new Map<string, { id: string; position: Point }>();
  for (const node of [...state.transit.stops, ...state.transit.stations]) {
    if (node.status !== "present") continue;
    for (const platform of node.platforms) {
      nodesByPlatform.set(platform.id, node);
    }
  }
  const marked = new Set<string>();
  for (const row of state.waitingLocations) {
    if (row.lineId !== ui.selectedRouteId || row.atRiskCount <= 0) continue;
    const node = nodesByPlatform.get(row.platformId);
    if (node === undefined || marked.has(node.id)) continue;
    marked.add(node.id);
    g.ring(
      {
        x: node.position.x * tileSize + tileSize / 2,
        y: node.position.y * tileSize + tileSize / 2,
      },
      8,
      2,
      LATE,
    );
  }
}

type RoundaboutStructure = Extract<RoadStructure, { kind: "roundabout" }>;

function drawRoundaboutPreviewStructure(
  g: SolidGeometry,
  structure: RoundaboutStructure,
  valid: boolean,
  alreadyFilled: ReadonlySet<string>,
): void {
  const fillColor = valid ? PREVIEW_VALID : PREVIEW_INVALID;
  const strokeColor = valid ? PREVIEW_VALID_STROKE : PREVIEW_INVALID_STROKE;

  for (const point of structure.footprint) {
    if (!alreadyFilled.has(`${point.x},${point.y}`)) {
      fillTile(g, point, fillColor);
    }
  }

  if (structure.footprint.length > 0) {
    const xs = structure.footprint.map((point) => point.x);
    const ys = structure.footprint.map((point) => point.y);
    strokeRect(
      g,
      Math.min(...xs) * tileSize,
      Math.min(...ys) * tileSize,
      (Math.max(...xs) - Math.min(...xs) + 1) * tileSize,
      (Math.max(...ys) - Math.min(...ys) + 1) * tileSize,
      3,
      strokeColor,
    );
  }

  if (structure.size === "standard3x3") {
    // The authoritative 3x3 footprint owns its center even though that tile
    // is not carriageway: mark the protected island distinctly.
    g.rect(
      (structure.origin.x + 1.25) * tileSize,
      (structure.origin.y + 1.25) * tileSize,
      tileSize / 2,
      tileSize / 2,
      BADGE_BACKGROUND,
    );
  }

  for (const port of structure.ports) {
    const left = port.point.x * tileSize;
    const top = port.point.y * tileSize;
    const centerX = left + tileSize / 2;
    const centerY = top + tileSize / 2;
    const tick = tileSize / 4;
    if (port.edge === "north") {
      g.thickLine(
        { x: centerX, y: top },
        { x: centerX, y: top + tick },
        3,
        strokeColor,
      );
    } else if (port.edge === "east") {
      g.thickLine(
        { x: left + tileSize, y: centerY },
        { x: left + tileSize - tick, y: centerY },
        3,
        strokeColor,
      );
    } else if (port.edge === "south") {
      g.thickLine(
        { x: centerX, y: top + tileSize },
        { x: centerX, y: top + tileSize - tick },
        3,
        strokeColor,
      );
    } else {
      g.thickLine(
        { x: left, y: centerY },
        { x: left + tick, y: centerY },
        3,
        strokeColor,
      );
    }
  }
}

function drawAuthoredRoadConnections(
  g: SolidGeometry,
  tile: AuthoredRoadTilePreview,
): void {
  const centerX = tile.point.x * tileSize + tileSize / 2;
  const centerY = tile.point.y * tileSize + tileSize / 2;
  for (const heading of tile.roadConnections) {
    const offset = ROAD_DIRECTION_OFFSET[heading];
    g.thickLine(
      { x: centerX, y: centerY },
      {
        x: centerX + (offset.x * tileSize) / 2,
        y: centerY + (offset.y * tileSize) / 2,
      },
      4,
      PREVIEW_VALID_STROKE,
    );
  }
}

const CARDINAL_OFFSETS: ReadonlyArray<{ heading: Heading; offset: Point }> = [
  { heading: "north", offset: { x: 0, y: -1 } },
  { heading: "east", offset: { x: 1, y: 0 } },
  { heading: "south", offset: { x: 0, y: 1 } },
  { heading: "west", offset: { x: -1, y: 0 } },
];

interface LiveRoadLookup {
  tilesByKey: ReadonlyMap<string, Tile>;
  structuresById: ReadonlyMap<string, RoadStructure>;
  structureIdsByPoint: ReadonlyMap<string, string>;
  carriagewayByPoint: ReadonlySet<string>;
}

/** Whole-board road lookup, built once per map object. Frame-only presentation
 *  updates keep the same GameMap (the runtime's tiles array is shared), so a
 *  held preview does not rescan every tile on each frame. */
const liveRoadLookupCache = new WeakMap<GameMap, LiveRoadLookup>();

function liveRoadLookupFor(map: GameMap): LiveRoadLookup {
  const cached = liveRoadLookupCache.get(map);
  if (cached !== undefined) return cached;
  const tilesByKey = new Map<string, Tile>();
  const structuresById = new Map<string, RoadStructure>();
  const structureIdsByPoint = new Map<string, string>();
  const carriagewayByPoint = new Set<string>();
  for (const structure of map.roadStructures) {
    structuresById.set(structure.id, structure);
  }
  for (const tile of map.tiles) {
    const key = `${tile.x},${tile.y}`;
    tilesByKey.set(key, tile);
    if (tile.roadStructureId !== undefined) {
      structureIdsByPoint.set(key, tile.roadStructureId);
    }
    if (tile.kind === "road") {
      carriagewayByPoint.add(key);
    }
  }
  const lookup = {
    tilesByKey,
    structuresById,
    structureIdsByPoint,
    carriagewayByPoint,
  };
  liveRoadLookupCache.set(map, lookup);
  return lookup;
}

/** Candidate overrides layered over the cached live lookup. Authored tiles and
 *  generated structures are small, so an accepted held preview does not copy
 *  whole-board maps each frame. */
interface PreviewRoadLookup {
  structureById: (id: string) => RoadStructure | undefined;
  structureIdAt: (key: string) => string | undefined;
  isCarriageway: (key: string) => boolean;
}

function previewRoadLookup(
  preview: RoadMutationPreviewView,
  live: LiveRoadLookup,
): PreviewRoadLookup {
  // Only generated structures are overridden; live structures fall back to
  // the cached live index by id instead of copying it per frame.
  const generatedById = new Map<string, RoadStructure>();
  for (const structure of preview.generatedStructures) {
    generatedById.set(structure.id, structure);
  }
  const structureById = (id: string) =>
    generatedById.get(id) ?? live.structuresById.get(id);
  const structureIdOverrides = new Map<string, string | null>();
  const carriagewayOverrides = new Map<string, boolean>();
  for (const tile of preview.authoredTiles) {
    const key = `${tile.point.x},${tile.point.y}`;
    structureIdOverrides.set(key, tile.roadStructureId ?? null);
    const structure =
      tile.roadStructureId == null
        ? undefined
        : structureById(tile.roadStructureId);
    const island =
      structure?.kind === "roundabout" &&
      structure.size === "standard3x3" &&
      tile.point.x === structure.origin.x + 1 &&
      tile.point.y === structure.origin.y + 1;
    carriagewayOverrides.set(key, !island);
  }
  for (const structure of preview.generatedStructures) {
    for (const point of structure.footprint) {
      const key = `${point.x},${point.y}`;
      structureIdOverrides.set(key, structure.id);
      // A standard roundabout's protected center is footprint-owned but not
      // carriageway; every other generated structure tile is a road.
      const island =
        structure.kind === "roundabout" &&
        structure.size === "standard3x3" &&
        point.x === structure.origin.x + 1 &&
        point.y === structure.origin.y + 1;
      carriagewayOverrides.set(key, !island);
    }
  }
  return {
    structureById,
    structureIdAt: (key) => {
      const override = structureIdOverrides.get(key);
      return override !== undefined
        ? (override ?? undefined)
        : live.structureIdsByPoint.get(key);
    },
    isCarriageway: (key) =>
      carriagewayOverrides.get(key) ?? live.carriagewayByPoint.has(key),
  };
}

/** Candidate-state neighbour lookup for the avenue rules: authored tiles win
 *  over generated structure footprints, which win over the live map. Generated
 *  footprint tiles are structure-owned roads, so they never carry
 *  `avenue_side`; authored tiles override them with their real connections. */
function previewAvenueTileAt(
  preview: RoadMutationPreviewView,
  live: LiveRoadLookup,
): AvenueTileAt {
  const authoredByKey = new Map<string, AvenueTileFacts>();
  for (const tile of preview.authoredTiles) {
    authoredByKey.set(`${tile.point.x},${tile.point.y}`, {
      kind: "road",
      roadConnections: tile.roadConnections,
      avenueSide: tile.avenueSide ?? undefined,
      roadStructureId: tile.roadStructureId ?? undefined,
    });
  }
  const generatedByKey = new Map<string, AvenueTileFacts>();
  for (const structure of preview.generatedStructures) {
    for (const point of structure.footprint) {
      const key = `${point.x},${point.y}`;
      if (authoredByKey.has(key)) continue;
      generatedByKey.set(key, {
        kind: "road",
        roadConnections: [],
        avenueSide: undefined,
        roadStructureId: structure.id,
      });
    }
  }
  return (point) => {
    const key = `${point.x},${point.y}`;
    return (
      authoredByKey.get(key) ??
      generatedByKey.get(key) ??
      live.tilesByKey.get(key)
    );
  };
}

function previewOpenHeadings(
  tile: AuthoredRoadTilePreview,
  structures: PreviewRoadLookup,
  tileAt?: AvenueTileAt,
): {
  open: Heading[];
  corners: Set<RoadCorner>;
  mode: RoadSilhouetteMode;
  avenueSide?: Heading;
  cutCorner?: RoadCorner;
} {
  const avenueSide = tile.avenueSide ?? undefined;
  if (tile.roadStructureId == null) {
    return {
      open: tile.roadConnections,
      corners: new Set(),
      mode: "ordinary",
      avenueSide,
      // The narrowing's diagonal cut is shape, not marking: the preview
      // shows it on the candidate silhouette exactly as release will.
      cutCorner:
        tileAt === undefined
          ? undefined
          : narrowingCutCorner(
              tile.point,
              {
                kind: "road",
                roadConnections: tile.roadConnections,
                avenueSide: tile.avenueSide,
                roadStructureId: tile.roadStructureId,
              },
              tileAt,
            ),
    };
  }
  const structure = structures.structureById(tile.roadStructureId);
  const open = new Set<Heading>();
  const internal = new Set<Heading>();
  if (structure !== undefined) {
    for (const port of structure.ports) {
      if (port.point.x === tile.point.x && port.point.y === tile.point.y) {
        open.add(port.edge);
      }
    }
  }
  for (const { heading, offset } of CARDINAL_OFFSETS) {
    const key = `${tile.point.x + offset.x},${tile.point.y + offset.y}`;
    if (structures.structureIdAt(key) === tile.roadStructureId) {
      open.add(heading);
      if (structures.isCarriageway(key)) {
        internal.add(heading);
      }
    }
  }
  // A lane beside the junction whose other half is this tile opens the edge
  // so the two asphalt edges meet with no grass gap (D5).
  if (tileAt !== undefined) {
    for (const heading of avenuePartnerHeadings(tile.point, tileAt)) {
      open.add(heading);
    }
  }
  const corners = roadCornerFills(
    tile.point,
    internal,
    (diagonal, required) => {
      const key = `${diagonal.x},${diagonal.y}`;
      if (
        !structures.isCarriageway(key) ||
        structures.structureIdAt(key) !== tile.roadStructureId
      ) {
        return false;
      }
      return required.every((heading) => {
        const offset = ROAD_DIRECTION_OFFSET[heading];
        const neighborKey = `${diagonal.x + offset.x},${diagonal.y + offset.y}`;
        return (
          structures.isCarriageway(neighborKey) &&
          structures.structureIdAt(neighborKey) === tile.roadStructureId
        );
      });
    },
  );
  // The corner between an avenue's two halves is asphalt, not a grass notch.
  if (tileAt !== undefined) {
    for (const corner of avenueCornerFills(tile.point, open, tileAt)) {
      corners.add(corner);
    }
  }
  return { open: [...open], corners, mode: "structure" };
}

/** Openings of one generated automatic-junction footprint tile: captured
 *  external ports plus edges internal to the same generated footprint. */
function structureOpenHeadings(
  structure: Extract<RoadStructure, { kind: "automaticJunction" }>,
  point: Point,
  footprint: ReadonlySet<string>,
  isCarriageway?: (key: string) => boolean,
  tileAt?: AvenueTileAt,
): { open: Heading[]; corners: Set<RoadCorner> } {
  const open = new Set<Heading>();
  const internal = new Set<Heading>();
  for (const port of structure.ports) {
    if (port.point.x === point.x && port.point.y === point.y) {
      open.add(port.edge);
    }
  }
  for (const { heading, offset } of CARDINAL_OFFSETS) {
    if (footprint.has(`${point.x + offset.x},${point.y + offset.y}`)) {
      open.add(heading);
      internal.add(heading);
    }
  }
  // A lane beside the junction whose other half is this tile opens the edge
  // so the two asphalt edges meet with no grass gap (D5).
  if (tileAt !== undefined) {
    for (const heading of avenuePartnerHeadings(point, tileAt)) {
      open.add(heading);
    }
  }
  const corners = roadCornerFills(point, internal, (candidate, required) => {
    const carriageway = (key: string) =>
      footprint.has(key) && (isCarriageway === undefined || isCarriageway(key));
    if (!carriageway(`${candidate.x},${candidate.y}`)) return false;
    return required.every((heading) => {
      const offset = ROAD_DIRECTION_OFFSET[heading];
      return carriageway(`${candidate.x + offset.x},${candidate.y + offset.y}`);
    });
  });
  // The corner between an avenue's two halves is asphalt, not a grass notch.
  if (tileAt !== undefined) {
    for (const corner of avenueCornerFills(point, open, tileAt)) {
      corners.add(corner);
    }
  }
  return { open: [...open], corners };
}

function liveOpenHeadings(
  liveTile: Tile,
  liveStructures: ReadonlyMap<string, RoadStructure>,
  liveTiles: ReadonlyMap<string, Tile>,
): {
  open: Heading[];
  corners: ReadonlySet<RoadCorner>;
  mode: RoadSilhouetteMode;
  avenueSide?: Heading;
  cutCorner?: RoadCorner;
} {
  const openings = tileOpenHeadings(liveTile, liveStructures, liveTiles);
  return {
    open: [...openings.open],
    corners: openings.corners,
    mode: openings.mode,
    avenueSide: openings.avenueSide,
    cutCorner: openings.cutCorner,
  };
}

/** Roundabouts keep their template. An approach preview may patch the newly
 *  opened port on the same existing roundabout; placeRoundabout does not go
 *  through this reuse path. All other reused tiles, including automatic
 *  junctions, may show their candidate silhouette. */
function patchableReuse(
  liveTile: Tile,
  candidateStructureId: string | null | undefined,
  liveStructures: ReadonlyMap<string, RoadStructure>,
  candidateStructureById: (id: string) => RoadStructure | undefined,
): boolean {
  const live =
    liveTile.roadStructureId != null
      ? liveStructures.get(liveTile.roadStructureId)
      : undefined;
  const candidate =
    candidateStructureId != null
      ? candidateStructureById(candidateStructureId)
      : undefined;
  if (live?.kind === "roundabout") {
    return candidate?.kind === "roundabout" && candidate.id === live.id;
  }
  if (candidate?.kind === "roundabout") return false;
  return true;
}

function drawRoadMutationPreview(
  g: SolidGeometry,
  patch: SolidGeometry,
  state: GameState,
  ui: UiState,
  removal: boolean,
): void {
  const preview = buildRoadMutationPreview(state, ui);
  if (preview === null) return;

  const changed = new Set(
    preview.changedTiles.map((point) => `${point.x},${point.y}`),
  );
  const skipped = new Set(
    preview.skippedTiles.map((point) => `${point.x},${point.y}`),
  );
  const roundabouts = preview.generatedStructures.filter(
    (structure): structure is RoundaboutStructure =>
      structure.kind === "roundabout",
  );
  const roundaboutFootprint = new Set(
    roundabouts.flatMap((structure) =>
      structure.footprint.map((point) => `${point.x},${point.y}`),
    ),
  );
  const previewAccepted = preview.rejection === null;
  const mutationType = ui.roadMutationPreview?.mutation?.type;
  const isRoundaboutPlacement = mutationType === "placeRoundabout";
  const isTrackStroke = mutationType === "layTrackLine";
  // Neutral reuse is scoped to the held road-laying answer: other tools keep
  // their existing valid/invalid tile highlight.
  const neutralScope =
    previewAccepted &&
    !removal &&
    (mutationType === "layRoad" || mutationType === "layRoadLine");
  const warningTiles = new Set(
    preview.warnings
      .filter(
        (warning) =>
          warning.code === "tilesBlocked" ||
          warning.code === "tilesUnaffordable",
      )
      .flatMap((warning) => warning.context.footprint ?? [])
      .map((point) => `${point.x},${point.y}`),
  );
  // Road-only indexes are needed solely for an accepted held road-laying
  // preview; a rejected, Track, roundabout, cycle or removal preview must not
  // rescan the whole board. The live lookup is cached per GameMap, so even an
  // accepted preview held across frames reuses it.
  const roadLookup = neutralScope ? liveRoadLookupFor(state.map) : null;
  const authoredByKey =
    roadLookup === null
      ? null
      : new Map(
          preview.authoredTiles.map((tile) => [
            `${tile.point.x},${tile.point.y}`,
            tile,
          ]),
        );
  const structures =
    roadLookup === null ? null : previewRoadLookup(preview, roadLookup);
  const avenueTileAt =
    roadLookup === null ? null : previewAvenueTileAt(preview, roadLookup);
  const neutralKeys = new Set<string>();
  const handled = new Set([...changed, ...skipped]);

  for (const point of [...preview.changedTiles, ...preview.skippedTiles]) {
    const key = `${point.x},${point.y}`;
    const warned = warningTiles.has(key);
    // Refused track strokes put every attempted tile in changedTiles with empty
    // skippedTiles/warningTiles, so check live tile.hasTrack directly (O(1)
    // row-major lookup) to keep existing track neutral.
    if (
      isTrackStroke &&
      !warned &&
      isInMap(state, point) &&
      state.map.tiles[point.y * state.map.width + point.x]?.hasTrack === true
    ) {
      continue;
    }
    // An accepted Remove track preview marks only the track that goes.
    if (mutationType === "removeTrack" && previewAccepted && skipped.has(key)) {
      continue;
    }
    const isNew = changed.has(key) && !skipped.has(key);
    if (
      neutralScope &&
      !warned &&
      roadLookup !== null &&
      structures !== null &&
      authoredByKey !== null
    ) {
      const liveTile = roadLookup.tilesByKey.get(key);
      if (liveTile?.kind === "road") {
        neutralKeys.add(key);
        const authored = authoredByKey.get(key);
        const candidate =
          authored !== undefined
            ? previewOpenHeadings(
                authored,
                structures,
                avenueTileAt ?? undefined,
              )
            : null;
        const live =
          liveTile !== undefined
            ? liveOpenHeadings(
                liveTile,
                roadLookup.structuresById,
                roadLookup.tilesByKey,
              )
            : null;
        // A changed endpoint's live closed cap must not sit beside the new
        // green arm: paint its candidate silhouette up to the seam. The patch
        // goes into the pre-sprite range so crossing track art stays visible,
        // and the neutral outline skips the open ports.
        if (
          authored !== undefined &&
          liveTile !== undefined &&
          candidate !== null &&
          live !== null &&
          changed.has(key) &&
          patchableReuse(
            liveTile,
            authored.roadStructureId,
            roadLookup.structuresById,
            structures.structureById,
          )
        ) {
          drawRoadReusePatch(patch, point, live.open, candidate.open, {
            liveMode: live.mode,
            candidateMode: candidate.mode,
            liveCornerFills: live.corners,
            candidateCornerFills: candidate.corners,
            liveAvenueSide: live.avenueSide,
            candidateAvenueSide: candidate.avenueSide,
            liveCutCorner: live.cutCorner,
            candidateCutCorner: candidate.cutCorner,
            groundFill: terrainFillAt(state.map, point),
          });
          // A reused tile becoming a narrowing's end piece loses its outer
          // corner to grass, exactly as the committed cut will.
          if (candidate.cutCorner !== undefined) {
            drawNarrowingCutCorner(
              patch,
              point,
              candidate.cutCorner,
              terrainFillAt(state.map, point),
            );
          }
        }
        // Bus lanes come or go on asphalt that stays: tint what will change. A
        // new junction is no news about bus lanes: it looks as on any avenue.
        if (
          authored !== undefined &&
          authored.roadStructureId == null &&
          (authored.busLane === true) !== hasBusLane(liveTile)
        ) {
          fillTile(g, point, PREVIEW_VALID);
          strokeTile(g, point, PREVIEW_VALID_STROKE);
          continue;
        }
        // Roundabout stamps are existing construction: only the new port
        // opening is patched, with no reuse outline over the stamp.
        const liveRoundabout =
          liveTile?.roadStructureId != null &&
          roadLookup.structuresById.get(liveTile.roadStructureId)?.kind ===
            "roundabout";
        if (!liveRoundabout) {
          // The side facing an avenue's other half counts as open, so the
          // outline draws no bar down the middle of the widened road (D5).
          const outlineOpen = new Set(candidate?.open ?? live?.open ?? []);
          const outlineSide =
            candidate === null ? live?.avenueSide : candidate.avenueSide;
          if (outlineSide !== undefined) outlineOpen.add(outlineSide);
          strokeReuseOutline(
            patch,
            point,
            outlineOpen,
            PREVIEW_REUSE_STROKE,
            candidate?.cutCorner,
          );
        }
        continue;
      }
    }
    const valid = previewAccepted && isNew && !removal && !warned;
    if (
      neutralScope &&
      valid &&
      structures !== null &&
      authoredByKey !== null
    ) {
      const authored = authoredByKey.get(key);
      if (authored !== undefined) {
        const { open, corners, mode, avenueSide, cutCorner } =
          previewOpenHeadings(authored, structures, avenueTileAt ?? undefined);
        drawRoadSilhouette(g, point, open, PREVIEW_VALID, {
          mode,
          cornerFills: corners,
          avenueSide,
          cutCorner,
        });
        // The narrowing's diagonal cut is shape, not marking: the silhouette
        // above is clipped to the chamfer, so terrain, track and sprite art
        // underneath shows through exactly as release leaves it. Only the
        // kerb edge is painted, into the pre-sprite range so it cannot
        // erase art either.
        if (cutCorner !== undefined) {
          drawNarrowingCutKerb(patch, point, cutCorner);
        }
        continue;
      }
    }
    fillTile(g, point, valid ? PREVIEW_VALID : PREVIEW_INVALID);
    if (!roundaboutFootprint.has(key)) {
      strokeTile(
        g,
        point,
        valid ? PREVIEW_VALID_STROKE : PREVIEW_INVALID_STROKE,
      );
    }
  }
  for (const structure of preview.generatedStructures) {
    if (structure.kind === "roundabout") {
      // A valid road approach that attaches to an existing roundabout returns
      // that stamp in generatedStructures; never tint or outline the existing
      // construction. A rejected contact still uses the stamp to explain the
      // failure. Only the main reuse pass patches a valid new port opening.
      if (isRoundaboutPlacement || !previewAccepted) {
        drawRoundaboutPreviewStructure(
          g,
          structure,
          previewAccepted && !removal,
          changed,
        );
      }
      continue;
    }
    const footprint = new Set(
      structure.footprint.map((point) => `${point.x},${point.y}`),
    );
    for (const point of structure.footprint) {
      const key = `${point.x},${point.y}`;
      // The main pass already classified every changed/skipped tile with
      // neutral/new/warning precedence; never repaint reused asphalt green.
      if (handled.has(key)) continue;
      const warned = warningTiles.has(key);
      const liveTile = roadLookup?.tilesByKey.get(key);
      if (
        neutralScope &&
        !warned &&
        liveTile?.kind === "road" &&
        roadLookup !== null &&
        structures !== null
      ) {
        neutralKeys.add(key);
        const candidate = structureOpenHeadings(
          structure,
          point,
          footprint,
          structures.isCarriageway,
          avenueTileAt ?? undefined,
        );
        const live = liveOpenHeadings(
          liveTile,
          roadLookup.structuresById,
          roadLookup.tilesByKey,
        );
        if (
          patchableReuse(
            liveTile,
            structure.id,
            roadLookup.structuresById,
            structures.structureById,
          )
        ) {
          drawRoadReusePatch(patch, point, live.open, candidate.open, {
            liveMode: live.mode,
            candidateMode: "structure",
            liveCornerFills: live.corners,
            candidateCornerFills: candidate.corners,
            liveAvenueSide: live.avenueSide,
            liveCutCorner: live.cutCorner,
            groundFill: terrainFillAt(state.map, point),
          });
        }
        strokeReuseOutline(patch, point, candidate.open, PREVIEW_REUSE_STROKE);
        continue;
      }
      const valid = previewAccepted && !removal && !warned;
      const candidate = structureOpenHeadings(
        structure,
        point,
        footprint,
        neutralScope && structures !== null
          ? structures.isCarriageway
          : undefined,
        avenueTileAt ?? undefined,
      );
      drawRoadSilhouette(
        g,
        point,
        candidate.open,
        valid ? PREVIEW_VALID : PREVIEW_INVALID,
        { mode: "structure", cornerFills: candidate.corners },
      );
    }
  }
  for (const tile of preview.authoredTiles) {
    if (neutralKeys.has(`${tile.point.x},${tile.point.y}`)) continue;
    // An avenue half already reads as one continuous carriageway in the
    // silhouette; a connection stub through its centre would be a false bar.
    if (tile.avenueSide != null) continue;
    drawAuthoredRoadConnections(g, tile);
  }
  for (const tile of preview.authoredTiles) {
    // A tile becoming an avenue half or a structure-owned junction never
    // shows a direction arrow; markings only appear on release (D5).
    if (
      tile.oneWay != null &&
      tile.avenueSide == null &&
      tile.roadStructureId == null
    ) {
      directionArrow(g, tile.point, tile.oneWay, ONE_WAY_ARROW);
    }
  }
}

function drawDragPreview(
  g: SolidGeometry,
  patch: SolidGeometry,
  state: GameState,
  ui: UiState,
  gesture: DragGesture,
): void {
  if (gesture.tool === "area") {
    for (const point of rectanglePoints(gesture.start, gesture.current)) {
      const paintable = isAreaPaintable(state, point);
      fillTile(g, point, paintable ? PREVIEW_VALID : PREVIEW_INVALID);
      strokeTile(
        g,
        point,
        paintable ? PREVIEW_VALID_STROKE : PREVIEW_INVALID_STROKE,
      );
    }
    return;
  }

  // A held answer the stroke has outrun reads as pending at the cursor
  // badge; draw nothing rather than the old stroke's tiles so the channels
  // agree. Held accepted geometry stays only while its request still
  // describes a prefix of the gesture.
  if (!staleHeldRoadPreview(state, ui)) {
    drawRoadMutationPreview(
      g,
      patch,
      state,
      ui,
      gesture.tool === "remove" || gesture.tool === "removeTrack",
    );
  }
}

function drawBuildingPreview(
  g: SolidGeometry,
  state: GameState,
  ui: UiState,
  building: BuildingType,
  hoverTile: Point,
): void {
  const validPlacement =
    isBuildingAffordableForPresentation(state, building) &&
    canPlaceBuilding(state, building, hoverTile, ui.buildingRotation);
  const fill = validPlacement ? PREVIEW_VALID : PREVIEW_INVALID;
  const stroke = validPlacement ? PREVIEW_VALID_STROKE : PREVIEW_INVALID_STROKE;
  for (const point of getBuildingFootprint(
    building,
    hoverTile,
    ui.buildingRotation,
  )) {
    fillTile(g, point, fill);
    strokeTile(g, point, stroke);
  }
}

function drawBusStopPreview(
  g: SolidGeometry,
  state: GameState,
  hoverTile: Point,
): void {
  const validPlacement =
    isBuildingAffordableForPresentation(state, "busStop") &&
    canPlaceBusStop(state, hoverTile);
  const fill = validPlacement ? PREVIEW_VALID : PREVIEW_INVALID;
  const stroke = validPlacement ? PREVIEW_VALID_STROKE : PREVIEW_INVALID_STROKE;
  fillTile(g, hoverTile, fill);
  strokeTile(g, hoverTile, stroke);
}

function drawHoverHighlight(g: SolidGeometry, hoverTile: Point): void {
  strokeRect(
    g,
    hoverTile.x * tileSize + 2,
    hoverTile.y * tileSize + 2,
    tileSize - 4,
    tileSize - 4,
    2,
    HOVER,
  );
}

function drawNumberedHandle(
  g: SolidGeometry,
  position: Point,
  selected: boolean,
  missing: boolean,
): void {
  const x = position.x * tileSize + tileSize / 2;
  const y = position.y * tileSize + tileSize / 2;
  const radius = selected ? 12 : 10;
  const lineWidth = selected ? 4 : 2;
  const stroke = missing ? UNSERVED : BADGE_TEXT;
  g.circle({ x, y }, radius, BADGE_BACKGROUND);
  // Canvas strokes the arc centered on the radius; the ring spans inward
  // from its radius, so pass radius + half the stroke width. The missing
  // ring is dashed [4,3] like the canvas renderer's setLineDash.
  if (missing) {
    g.dashedCurve(
      {
        kind: "arc",
        center: { x, y },
        radius,
        startRadians: 0,
        sweepRadians: Math.PI * 2,
      },
      lineWidth,
      MISSING_HANDLE_DASH.dash,
      MISSING_HANDLE_DASH.gap,
      stroke,
    );
  } else {
    g.ring({ x, y }, radius + lineWidth / 2, lineWidth, stroke);
  }
  // The cross is dashed [4,3] too, matching the canvas renderer.
  if (missing) {
    g.dashedLine(
      { x: x - 6, y: y - 6 },
      { x: x + 6, y: y + 6 },
      lineWidth,
      MISSING_HANDLE_DASH.dash,
      MISSING_HANDLE_DASH.gap,
      stroke,
    );
    g.dashedLine(
      { x: x + 6, y: y - 6 },
      { x: x - 6, y: y + 6 },
      lineWidth,
      MISSING_HANDLE_DASH.dash,
      MISSING_HANDLE_DASH.gap,
      stroke,
    );
  }
}

function drawOverVehicles(
  state: GameState,
  ui: UiState,
): Float32Array<ArrayBuffer> {
  const g = new SolidGeometry();
  const routeEditor = selectRouteEditorView(state, ui, null);
  if (routeEditor === null) return g.toFloat32Array();
  const nodePositions = new Map(
    [...state.transit.stops, ...state.transit.stations].map((node) => [
      node.id,
      node.position,
    ]),
  );
  for (const waypoint of routeEditor.waypoints) {
    const position = nodePositions.get(waypoint.id);
    if (!position) continue;
    drawNumberedHandle(
      g,
      position,
      waypoint.selected,
      waypoint.status === "missing",
    );
  }
  return g.toFloat32Array();
}

/**
 * Tessellates the dynamic overlay ranges in painter order: `underSprites`
 * (opaque reused-road patches, drawn before structural sprites so track art
 * survives), `underRoutes` (data overlays, broken-route markers, previews),
 * `routeDraft` (draft stroke), and `overVehicles` (route-handle
 * circles/crosses). Map-local text stays DOM-side; no text geometry here.
 */
export function buildOverlayRanges(
  state: GameState,
  ui: UiState,
): {
  underSprites: Float32Array<ArrayBuffer>;
  underRoutes: Float32Array<ArrayBuffer>;
  routeDraft: Float32Array<ArrayBuffer>;
  overVehicles: Float32Array<ArrayBuffer>;
} {
  const g = new SolidGeometry();
  const patch = new SolidGeometry();

  drawDataOverlays(g, state, ui);
  drawBrokenRouteMarkers(g, state, ui);
  drawWaitRiskMarkers(g, state, ui);
  drawSelectedBuilding(g, state, ui);

  let previewsRendered = false;
  if (ui.drag !== null) {
    drawDragPreview(g, patch, state, ui, ui.drag);
    previewsRendered = true;
  } else if (heldRoadPreviewVisible(ui)) {
    // An idle held response belongs to a different tile: the badge reports
    // pending, so draw nothing of the old verdict and let the current tile's
    // hover highlight through instead of suppressing it.
    if (!staleHeldRoadPreview(state, ui)) {
      const rejectedRemoveTrackHover =
        ui.activeTool === "removeTrack" &&
        ui.roadMutationPreview !== null &&
        ui.roadMutationPreview.rejection !== null;
      if (!rejectedRemoveTrackHover) {
        drawRoadMutationPreview(
          g,
          patch,
          state,
          ui,
          ui.activeTool === "remove" || ui.activeTool === "removeTrack",
        );
        previewsRendered = ui.roadMutationPreview !== null;
      }
    }
  }

  if (!previewsRendered) {
    if (ui.hoverTile !== null && ui.selectedBuilding !== null) {
      drawBuildingPreview(g, state, ui, ui.selectedBuilding, ui.hoverTile);
    } else if (ui.hoverTile !== null && ui.activeTool === "busStop") {
      drawBusStopPreview(g, state, ui.hoverTile);
    } else if (ui.hoverTile !== null && ui.activeTool === "metroStation") {
      // The station tool is a single-tile placement: the building preview
      // routes it through metroStationPlacementFailure's track/station
      // checks, matching the cursor badge's verdict.
      drawBuildingPreview(g, state, ui, "metroStation", ui.hoverTile);
    } else if (ui.hoverTile !== null && isInMap(state, ui.hoverTile)) {
      drawHoverHighlight(g, ui.hoverTile);
    }
  }

  return {
    underSprites: patch.toFloat32Array(),
    underRoutes: g.toFloat32Array(),
    routeDraft: draftLegVertices(state, ui),
    overVehicles: drawOverVehicles(state, ui),
  };
}
