import type {
  GameState,
  Point,
  RoadPathStep,
  Route,
  RouteLegPath,
  TransitPath,
  Vehicle,
} from "../../src/domain/types";
import {
  getBoardTransform,
  tileSize,
  type Camera,
} from "../../src/render/boardTransform";
import { createCanvas2dRenderer } from "../../src/render/canvas2d/renderer";
import {
  VEHICLE_HALF_WIDTH,
  VEHICLE_INSTANCE_FLOATS,
  VEHICLE_NOSE_FRACTION,
  VEHICLE_OUTLINE_COLOR,
  VEHICLE_OUTLINE_PX,
  type CapturedFrame,
  type GameplayRenderer,
  type RenderFrame,
} from "../../src/render/gameplayRenderer";
import { createWebGpuRenderer } from "../../src/render/webgpu/renderer";
import {
  createSpriteAtlasTexture,
  loadSpriteImages,
} from "../../src/render/webgpu/spriteAtlas";
import {
  createGameHostWithRenderer,
  type GameHost,
  type GameHostContext,
} from "../../src/runtime/createGameHost";
import type { MapPick } from "../../src/ui/mapPick";
import { createUiState } from "../../src/ui/uiState";
import { createTestGameState } from "../helpers/gameState";

export type AlignmentRenderer = "webgpu" | "canvas2d";
export type AlignmentMotion = "paused" | "moving";

export interface AlignmentProbeRequest {
  renderer: AlignmentRenderer;
  motion: AlignmentMotion;
  /** When set, selects this route so every other route's vehicles render
   *  at UNRELATED_ROUTE_OPACITY; dimEvidence is then collected. */
  emphasizeRouteId?: string;
}

export interface AlignmentVehicleResult {
  id: string;
  expectedWorld: Point;
  angle: number;
  expectedDevice: Point;
  measuredDevice: Point | null;
  deltaDevicePx: number | null;
  rimPixels: number;
  pickedId: string | null;
}

export interface OutlineSample {
  /** Expected band point in world px. */
  world: Point;
  /** Sampled capture pixel (pixel-grid coordinates). */
  pixel: Point;
  rgb: [number, number, number];
}

export interface OutlineEvidence {
  vehicleId: string;
  lineColor: [number, number, number];
  /** Dark-rim band samples at the four rotated silhouette midpoints. */
  outline: OutlineSample[];
  /** Adjacent white-body and line-color nose samples for distinctness. */
  body: OutlineSample;
  nose: OutlineSample;
  /** Worst distance (RGB units) any pixel along the body/nose boundary
   *  sits off the white-to-line-colour segment. Antialiased region fills
   *  that leak background pull seam pixels off that segment; a single
   *  alpha-group interior keeps them on it. */
  seamOffSegment: number;
}

export interface SizeEvidence {
  vehicleId: string;
  /** On-screen silhouette size in CSS px, measured from the dark rim on
   *  the Fit (small-scale) frame. */
  lengthCssPx: number;
  widthCssPx: number;
}

export interface DimEvidence {
  vehicleId: string;
  /** Instance alpha read back from the captured row (0.42 when dimmed). */
  alpha: number;
  /** Captured instance geometry the samples were placed against. */
  angle: number;
  halfLength: number;
  halfWidth: number;
  devicePerWorld: number;
  /** Vehicle-colored pixels sampled on the 3x evidence frame; each must
   *  equal alpha*vehicle + (1-alpha)*background — proof the whole vehicle
   *  composites as one alpha group rather than double-blending overlaps.
   *  `background` is the same device pixel captured with the evidence
   *  vehicle removed, so route paint and terrain variation are exact. */
  samples: {
    region: "rim" | "body" | "nose";
    vehicle: [number, number, number];
    rgb: [number, number, number];
    background: [number, number, number];
    pixel: { x: number; y: number };
    /** Worst per-channel |rgb - expected composite| over the search
     *  neighbourhood — the spec's actual assertion quantity. */
    worstChannelDelta: number;
  }[];
}

export interface Canvas2dRasterVehicle {
  /** Device-px centre on the raster canvas. */
  cx: number;
  cy: number;
  /** Device px per world unit along each axis after rotation — may be
   *  anisotropic to exercise the layer bounds math. */
  ex: number;
  ey: number;
  angle: number;
  /** Local half extents (world px). */
  hx: number;
  hy: number;
  /** Line/nose colour, normalized 0..1. */
  rgb: [number, number, number];
  alpha: number;
}

export interface Canvas2dRasterRequest {
  width: number;
  height: number;
  vehicles: Canvas2dRasterVehicle[];
}

export interface Canvas2dRasterResult {
  width: number;
  height: number;
  /** Row-tight RGBA8, top-left origin — same layout as CapturedFrame. */
  pixels: number[];
}

export interface Canvas2dBenchRequest {
  width: number;
  height: number;
  vehicles: Canvas2dRasterVehicle[];
  /** Measured frames after the warmup; defaults to 100. */
  frames?: number;
}

export interface Canvas2dBenchResult {
  /** Per-frame milliseconds, one entry per measured frame, in order. */
  samples: number[];
  vehicleDraws: number;
  vehicleInstances: number;
}

export interface AlignmentProbeResult {
  renderer: AlignmentRenderer;
  motion: AlignmentMotion;
  vehicles: AlignmentVehicleResult[];
  routeOverChevronRgb: [number, number, number];
  outlineEvidence: OutlineEvidence;
  sizeEvidence: SizeEvidence;
  dimEvidence: DimEvidence | null;
}

declare global {
  interface Window {
    __caelumVehicleAlignment: {
      probe: (request: AlignmentProbeRequest) => Promise<AlignmentProbeResult>;
      /** Renders a synthetic vehicle-only frame through the real Canvas2D
       *  renderer and reads back device pixels — for raster assertions the
       *  game-host fixtures cannot express (anisotropic clip scales,
       *  fractional centres, overlapping translucent pairs). */
      raster2d: (
        request: Canvas2dRasterRequest,
      ) => Promise<Canvas2dRasterResult>;
      /** Times the production Canvas2D renderer's render() on a synthetic
       *  vehicle-only frame. Each timed frame ends with a 1x1 getImageData
       *  so deferred canvas raster work is flushed inside the measurement;
       *  the full-frame readback cost is deliberately excluded. */
      bench2d: (request: Canvas2dBenchRequest) => Promise<Canvas2dBenchResult>;
    };
  }
}

const alignmentHostElement =
  document.querySelector<HTMLDivElement>("#alignment-host");
if (alignmentHostElement === null) {
  throw new Error("vehicle alignment host is unavailable");
}
const hostElement: HTMLDivElement = alignmentHostElement;

function lineStep(
  from: Point,
  to: Point,
  heading: "east" | "west",
): RoadPathStep {
  return {
    position: from,
    enteringHeading: heading,
    leavingHeading: heading,
    movement: "straight",
    geometry: { kind: "line", from, to },
    travelSeconds: 4,
  };
}

function turnStep(): RoadPathStep {
  return {
    position: { x: 22, y: 2 },
    enteringHeading: "east",
    leavingHeading: "south",
    movement: "rightTurn",
    geometry: {
      kind: "quadraticBezier",
      from: { x: 22, y: 2 },
      control: { x: 24, y: 2 },
      to: { x: 24, y: 4 },
    },
    travelSeconds: 4,
  };
}

function legWithSteps(steps: RoadPathStep[]): RouteLegPath[] {
  const totalTravelSeconds = steps.reduce(
    (total, step) => total + step.travelSeconds,
    0,
  );
  return [
    {
      fromWaypointId: "stop-a",
      toWaypointId: "stop-b",
      direction: "loop",
      kind: "service",
      status: "connected",
      currentPath: {
        kind: "road",
        steps,
        totalTravelSeconds,
      } as TransitPath,
      lastValidPath: null,
      estimatedSeconds: totalTravelSeconds,
      failureReason: null,
    },
  ];
}

function route(
  id: string,
  color: string,
  legs: RouteLegPath[],
  vehicleIds: string[],
): Route {
  return {
    id,
    name: id,
    color,
    stopIds: ["stop-a", "stop-b"],
    vehicleIds,
    active: true,
    pattern: "loop",
    revision: 1,
    legs,
    pathBroken: false,
    targetHeadwaySeconds: null,
    serviceMetrics: null,
  };
}

function bus(id: string, lineId: string, stepProgress: number): Vehicle {
  return {
    id,
    mode: "bus",
    lineId,
    capacity: 18,
    passengerCount: 0,
    itineraryIndex: 0,
    pathStepIndex: 0,
    stepProgress,
    parkedPosition: null,
  };
}

const SHARED_STEP = lineStep({ x: 1, y: 2 }, { x: 7, y: 2 }, "east");
const DUAL_EAST_STEP = lineStep({ x: 12, y: 8 }, { x: 20, y: 8 }, "east");
const DUAL_WEST_STEP = lineStep({ x: 20, y: 9 }, { x: 12, y: 9 }, "west");
const TURN_STEP = turnStep();

const VEHICLE_BASE_PROGRESS = new Map([
  ["vehicle-shared-a", 0.18],
  ["vehicle-shared-b", 0.68],
  ["vehicle-dual-east", 0.5],
  ["vehicle-dual-west", 0.5],
  ["vehicle-turn", 0.25],
]);

/** Dark-outline evidence is sampled on the turn fixture: the only vehicle
 *  with a rotated heading, so band samples sit at genuinely rotated geometry
 *  coordinates while every renderer consumes the same angle. */
const EVIDENCE_VEHICLE_ID = "vehicle-turn";

/** Minimum-size evidence is measured on the dual-east fixture: a straight
 *  eastbound vehicle alone on its own road, far from every other fixture
 *  vehicle, so its dark-rim bounding box is its own silhouette. */
const SIZE_VEHICLE_ID = "vehicle-dual-east";

function hexToRgb(css: string): [number, number, number] {
  const digits = /^#([0-9a-f]{6})$/i.exec(css)![1]!;
  return [
    Number.parseInt(digits.slice(0, 2), 16),
    Number.parseInt(digits.slice(2, 4), 16),
    Number.parseInt(digits.slice(4, 6), 16),
  ];
}

function alignmentState(paused: boolean, progressOffset: number): GameState {
  const base = createTestGameState();
  const sharedLegs = legWithSteps([SHARED_STEP]);
  const routes = [
    route("route-shared-a", "#e04f39", sharedLegs, ["vehicle-shared-a"]),
    route("route-shared-b", "#2f9e44", sharedLegs, ["vehicle-shared-b"]),
    route("route-dual-east", "#d98600", legWithSteps([DUAL_EAST_STEP]), [
      "vehicle-dual-east",
    ]),
    route("route-dual-west", "#7c55c8", legWithSteps([DUAL_WEST_STEP]), [
      "vehicle-dual-west",
    ]),
    route("route-turn", "#008ca8", legWithSteps([TURN_STEP]), ["vehicle-turn"]),
  ];
  const vehicles = routes.map((line) => {
    const id = line.vehicleIds[0]!;
    const progress = Math.min(
      0.92,
      (VEHICLE_BASE_PROGRESS.get(id) ?? 0.5) + progressOffset,
    );
    return bus(id, line.id, progress);
  });
  const roadKeys = new Map<string, "east" | "west" | undefined>();
  for (let x = 1; x <= 7; x += 1) roadKeys.set(`${x},2`, undefined);
  for (let x = 12; x <= 20; x += 1) roadKeys.set(`${x},8`, "east");
  for (let x = 12; x <= 20; x += 1) roadKeys.set(`${x},9`, "west");
  return {
    ...base,
    paused,
    speed: 1,
    map: {
      ...base.map,
      tiles: base.map.tiles.map((tile) => {
        const key = `${tile.x},${tile.y}`;
        return roadKeys.has(key)
          ? {
              ...tile,
              kind: "road" as const,
              roadConnections: [],
              oneWay: roadKeys.get(key),
            }
          : tile;
      }),
    },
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
        {
          id: "stop-b",
          kind: "busStop" as const,
          status: "present" as const,
          position: { x: 7, y: 1 },
          platforms: [],
        },
      ],
      routes,
      metroLines: [],
      vehicles,
    },
  };
}

interface Rig {
  gameHost: GameHost;
  renderer: GameplayRenderer;
  unmount: (() => void) | null;
  inputFrame: RenderFrame | null;
}

let spriteImagesPromise: Promise<readonly HTMLImageElement[]> | null = null;
function ensureSpriteImages(): Promise<readonly HTMLImageElement[]> {
  spriteImagesPromise ??= loadSpriteImages();
  return spriteImagesPromise;
}

interface WebGpuResources {
  device: GPUDevice;
  format: GPUTextureFormat;
  spriteTexture: GPUTexture;
}

let webGpuPromise: Promise<WebGpuResources> | null = null;
function ensureWebGpu(): Promise<WebGpuResources> {
  webGpuPromise ??= (async () => {
    if (navigator.gpu === undefined) {
      throw new Error("WebGPU is unavailable in this browser");
    }
    const adapter = await navigator.gpu.requestAdapter();
    if (adapter === null) {
      throw new Error("WebGPU adapter unavailable");
    }
    const device = await adapter.requestDevice();
    const format = navigator.gpu.getPreferredCanvasFormat();
    const spriteTexture = createSpriteAtlasTexture(
      device,
      await ensureSpriteImages(),
    );
    return { device, format, spriteTexture };
  })();
  return webGpuPromise;
}

let state = alignmentState(true, 0);
let sceneRevision = 0;
let camera: Camera | null = null;
const ui = createUiState();
let lastPick: MapPick | null | undefined = null;
const readLastPick = (): MapPick | null | undefined => lastPick;

const hostContext: GameHostContext = {
  getState: () => state,
  getUi: () => ui,
  getCamera: () => camera,
  onCameraChange: () => {},
  getSceneRevision: () => sceneRevision,
  onTick: () => {},
  onTogglePause: () => {},
  onTileClick: (_point, pick) => {
    lastPick = pick;
  },
  onHoverTile: () => {},
  onRouteDraftContextMenu: () => false,
  onDragStart: () => false,
  onDragCurrent: () => {},
  onDragCommit: () => {},
  onDragCancel: () => {},
  onFatalError: (error) => {
    throw error;
  },
};

function recordingRenderer(renderer: GameplayRenderer): {
  renderer: GameplayRenderer;
  rigState: { inputFrame: RenderFrame | null };
} {
  const rigState: { inputFrame: RenderFrame | null } = { inputFrame: null };
  return {
    rigState,
    renderer: {
      ...renderer,
      captureFrame: (frame: RenderFrame) => {
        rigState.inputFrame = frame;
        return renderer.captureFrame(frame);
      },
    },
  };
}

const rigs = new Map<AlignmentRenderer, Rig>();
async function rigFor(kind: AlignmentRenderer): Promise<Rig> {
  const existing = rigs.get(kind);
  if (existing !== undefined) return existing;
  const gpu = kind === "webgpu" ? await ensureWebGpu() : null;
  const backing =
    gpu !== null
      ? createWebGpuRenderer(gpu.device, gpu.format, gpu.spriteTexture)
      : createCanvas2dRenderer(await ensureSpriteImages());
  const recording = recordingRenderer(backing);
  const rig: Rig = {
    gameHost: createGameHostWithRenderer(
      hostContext,
      recording.renderer,
      gpu?.device,
    ),
    renderer: recording.renderer,
    unmount: null,
    inputFrame: null,
  };
  Object.defineProperty(rig, "inputFrame", {
    get: () => recording.rigState.inputFrame,
    set: (value: RenderFrame | null) => {
      recording.rigState.inputFrame = value;
    },
  });
  rigs.set(kind, rig);
  return rig;
}

let activeKind: AlignmentRenderer | null = null;
let activeRig: Rig | null = null;
async function activate(kind: AlignmentRenderer): Promise<Rig> {
  const rig = await rigFor(kind);
  if (activeKind !== kind) {
    activeRig?.unmount?.();
    rig.unmount = rig.gameHost.mount(hostElement);
    activeKind = kind;
    activeRig = rig;
  }
  return rig;
}

const realRaf = window.requestAnimationFrame.bind(window);
const nextFrame = (): Promise<void> =>
  new Promise((resolve) => realRaf(() => resolve()));

/** Deterministic host time for capture/pick agreement. Host repaints use the
 * rAF timestamp while captures use performance.now(), so both clocks are
 * frozen together for the duration of one probe. */
function installControlledClock(): {
  advance: (ms: number) => void;
  flushAnimationFrame: () => void;
  restore: () => void;
} {
  const originalNow = performance.now;
  const originalRaf = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  let now = originalNow.call(performance);
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  Object.defineProperty(performance, "now", {
    configurable: true,
    value: () => now,
  });
  Object.defineProperty(window, "requestAnimationFrame", {
    configurable: true,
    value: (callback: FrameRequestCallback): number => {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, callback);
      return id;
    },
  });
  Object.defineProperty(window, "cancelAnimationFrame", {
    configurable: true,
    value: (id: number): void => {
      callbacks.delete(id);
    },
  });
  return {
    advance: (ms: number) => {
      now += ms;
    },
    flushAnimationFrame: () => {
      const pending = Array.from(callbacks.values());
      callbacks.clear();
      for (const callback of pending) callback(now);
    },
    restore: () => {
      Object.defineProperty(performance, "now", {
        configurable: true,
        value: originalNow,
      });
      Object.defineProperty(window, "requestAnimationFrame", {
        configurable: true,
        value: originalRaf,
      });
      Object.defineProperty(window, "cancelAnimationFrame", {
        configurable: true,
        value: originalCancel,
      });
    },
  };
}

function vehicleRows(frame: RenderFrame): number[][] {
  const rows: number[][] = [];
  for (const batch of frame.vehicles) {
    for (
      let offset = 0;
      offset < batch.instances.length;
      offset += VEHICLE_INSTANCE_FLOATS
    ) {
      rows.push(
        Array.from(
          batch.instances.slice(offset, offset + VEHICLE_INSTANCE_FLOATS),
        ),
      );
    }
  }
  return rows;
}

const RIM_RGB = hexToRgb(VEHICLE_OUTLINE_COLOR);
// Rim pixels — including antialiased fringe blended toward the light map —
// stay within this distance of the outline color; the road paint (#5f6d75)
// sits ~91 away and every line color >130, so inside the silhouette bounds
// only rim pixels qualify.
const RIM_TOLERANCE = 72;
const RIM_TOLERANCE_SQ = RIM_TOLERANCE * RIM_TOLERANCE;
// Local-frame slack (device px) admitting the antialiased silhouette fringe
// just outside the instance extents.
const RIM_BOUNDS_SLACK = 3;

interface RimMeasurement {
  /** Midpoint of the opposing dark-rim outer edges. */
  point: Point;
  count: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Finds the vehicle silhouette by its dark rim: pixels near the outline
 *  color inside the rotated half-extent bounds (plus raster slack). The
 *  rim ring is centrally symmetric, so the bounding-box midpoint is the
 *  painted center even though the nose breaks the colour symmetry. */
function measureRimCenter(
  shot: CapturedFrame,
  center: Point,
  radius: number,
  angle: number,
  halfLengthDevice: number,
  halfWidthDevice: number,
): RimMeasurement | null {
  const minX = Math.max(0, Math.floor(center.x - radius));
  const maxX = Math.min(shot.width - 1, Math.ceil(center.x + radius));
  const minY = Math.max(0, Math.floor(center.y - radius));
  const maxY = Math.min(shot.height - 1, Math.ceil(center.y + radius));
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let count = 0;
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const index = (y * shot.width + x) * 4;
      const alpha = shot.pixels[index + 3]!;
      if (alpha <= 200) continue;
      const dr = shot.pixels[index]! - RIM_RGB[0];
      const dg = shot.pixels[index + 1]! - RIM_RGB[1];
      const db = shot.pixels[index + 2]! - RIM_RGB[2];
      if (dr * dr + dg * dg + db * db > RIM_TOLERANCE_SQ) continue;
      const dx = x + 0.5 - center.x;
      const dy = y + 0.5 - center.y;
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      if (
        Math.abs(lx) > halfLengthDevice + RIM_BOUNDS_SLACK ||
        Math.abs(ly) > halfWidthDevice + RIM_BOUNDS_SLACK
      ) {
        continue;
      }
      count += 1;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (count < 4) return null;
  return {
    point: {
      x: (left + right + 1) / 2,
      y: (top + bottom + 1) / 2,
    },
    count,
    left,
    right,
    top,
    bottom,
  };
}

function sampleBand(
  shot: CapturedFrame,
  worldOrigin: Point,
  deviceCenter: Point,
  angle: number,
  halfLength: number,
  halfWidth: number,
  local: Point,
  alongAxis: "x" | "y",
  alongSlack: number,
  minEdge: number,
  maxEdge: number,
  devicePerWorld: number,
): OutlineSample {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const world = {
    x: worldOrigin.x + local.x * cos - local.y * sin,
    y: worldOrigin.y + local.x * sin + local.y * cos,
  };
  const expected = {
    x: deviceCenter.x + (local.x * cos - local.y * sin) * devicePerWorld,
    y: deviceCenter.y + (local.x * sin + local.y * cos) * devicePerWorld,
  };
  // Capture pixel whose *centre* sits deepest inside the requested band
  // (edge distance from the silhouette, both renderers' shared band math)
  // within `alongSlack` world px of the expected point along the band —
  // ordinary raster tolerance without straying to arbitrary dark background
  // pixels. Depth (not proximity) scoring dodges the antialiased boundary
  // pixels of the ~1-device-px outline band; Canvas2D blends those, WebGPU
  // is exact.
  const baseX = Math.round(expected.x);
  const baseY = Math.round(expected.y);
  let best: {
    x: number;
    y: number;
    depth: number;
    distance: number;
  } | null = null;
  const slackPx = Math.ceil(alongSlack * devicePerWorld) + 1;
  for (let dy = -slackPx; dy <= slackPx; dy += 1) {
    for (let dx = -slackPx; dx <= slackPx; dx += 1) {
      const x = baseX + dx;
      const y = baseY + dy;
      if (x < 0 || y < 0 || x >= shot.width || y >= shot.height) continue;
      const px = x + 0.5;
      const py = y + 0.5;
      const offsetX = px - deviceCenter.x;
      const offsetY = py - deviceCenter.y;
      const lx = (offsetX * cos + offsetY * sin) / devicePerWorld;
      const ly = (-offsetX * sin + offsetY * cos) / devicePerWorld;
      const edge = Math.min(
        halfLength - Math.abs(lx),
        halfWidth - Math.abs(ly),
      );
      if (edge < minEdge || edge >= maxEdge) continue;
      if (local.x !== 0 && Math.sign(lx) !== Math.sign(local.x)) continue;
      if (local.y !== 0 && Math.sign(ly) !== Math.sign(local.y)) continue;
      const along = alongAxis === "x" ? lx : ly;
      const expectedAlong = alongAxis === "x" ? local.x : local.y;
      if (Math.abs(along - expectedAlong) > alongSlack) continue;
      const depth = Math.min(
        edge - minEdge,
        Number.isFinite(maxEdge) ? maxEdge - edge : Infinity,
      );
      const distance = Math.hypot(px - expected.x, py - expected.y);
      if (
        best === null ||
        depth > best.depth ||
        (depth === best.depth && distance < best.distance)
      ) {
        best = { x, y, depth, distance };
      }
    }
  }
  if (best === null) {
    throw new Error("no in-band pixel at the expected rotated geometry");
  }
  const index = (best.y * shot.width + best.x) * 4;
  return {
    world,
    pixel: { x: best.x, y: best.y },
    rgb: [
      shot.pixels[index]!,
      shot.pixels[index + 1]!,
      shot.pixels[index + 2]!,
    ],
  };
}

/** RGB distance from `rgb` to the segment a→b — zero for any colour that
 *  is a convex blend of the two endpoints (the body/nose seam zone). */
function offSegmentDistance(
  rgb: readonly number[],
  a: readonly number[],
  b: readonly number[],
): number {
  const abx = b[0]! - a[0]!;
  const aby = b[1]! - a[1]!;
  const abz = b[2]! - a[2]!;
  const apx = rgb[0]! - a[0]!;
  const apy = rgb[1]! - a[1]!;
  const apz = rgb[2]! - a[2]!;
  const len2 = abx * abx + aby * aby + abz * abz;
  const t =
    len2 === 0
      ? 0
      : Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / len2));
  const dx = apx - abx * t;
  const dy = apy - aby * t;
  const dz = apz - abz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function buildOutlineEvidence(
  shot: CapturedFrame,
  worldOrigin: Point,
  deviceCenter: Point,
  angle: number,
  halfLength: number,
  halfWidth: number,
  lineColor: [number, number, number],
  devicePerWorld: number,
): OutlineEvidence {
  const sample = (
    local: Point,
    alongAxis: "x" | "y",
    alongSlack: number,
    minEdge: number,
    maxEdge: number,
  ): OutlineSample =>
    sampleBand(
      shot,
      worldOrigin,
      deviceCenter,
      angle,
      halfLength,
      halfWidth,
      local,
      alongAxis,
      alongSlack,
      minEdge,
      maxEdge,
      devicePerWorld,
    );
  // The rim band scales with the width clamp exactly like both renderers:
  // VEHICLE_OUTLINE_PX world px at base half width, wider when clamped.
  const band = VEHICLE_OUTLINE_PX * (halfWidth / VEHICLE_HALF_WIDTH);
  const innerInset = 1.5;
  return {
    vehicleId: EVIDENCE_VEHICLE_ID,
    lineColor,
    outline: [
      { x: halfLength - band / 2, y: 0 },
      { x: -(halfLength - band / 2), y: 0 },
    ]
      .map((local) => sample(local, "y", 3, 0, band))
      .concat(
        [
          { x: 0, y: halfWidth - band / 2 },
          { x: 0, y: -(halfWidth - band / 2) },
        ].map((local) => sample(local, "x", 7, 0, band)),
      ),
    // Body and nose samples pin lx on their own side of the nose boundary
    // (alongAxis "x" with slack 3 keeps lx clear of it) while any depth
    // inside the inner rect is the expected colour.
    body: sample(
      { x: -(halfLength - band - innerInset), y: 0 },
      "x",
      3,
      band,
      Infinity,
    ),
    nose: sample(
      { x: halfLength - band - innerInset, y: 0 },
      "x",
      3,
      band,
      Infinity,
    ),
    seamOffSegment: measureSeamOffSegment(
      shot,
      deviceCenter,
      angle,
      halfLength,
      halfWidth,
      band,
      lineColor,
      devicePerWorld,
    ),
  };
}

/** Walks the body/nose boundary (local x = the nose start, inside the inner
 *  rect's y range) and returns the worst RGB distance any nearby capture
 *  pixel sits off the white-to-line-colour segment. Background leaking
 *  through separately antialiased region fills pulls seam pixels off that
 *  segment; a single alpha-group interior keeps them on it. */
function measureSeamOffSegment(
  shot: CapturedFrame,
  deviceCenter: Point,
  angle: number,
  halfLength: number,
  halfWidth: number,
  band: number,
  lineColor: [number, number, number],
  devicePerWorld: number,
): number {
  const noseX0 = halfLength * (1 - 2 * VEHICLE_NOSE_FRACTION);
  const innerHalfHeight = halfWidth - band;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const white: readonly number[] = [255, 255, 255];
  let worst = 0;
  // Nine stations along the seam, kept inside the inner rect away from the
  // rim corners; each checks a 3x3 device-px neighbourhood so the worst
  // raster phase is always seen.
  for (let step = -4; step <= 4; step += 1) {
    const ly = (step / 4) * innerHalfHeight * 0.6;
    const expected = {
      x: deviceCenter.x + (noseX0 * cos - ly * sin) * devicePerWorld,
      y: deviceCenter.y + (noseX0 * sin + ly * cos) * devicePerWorld,
    };
    const baseX = Math.round(expected.x);
    const baseY = Math.round(expected.y);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const x = baseX + dx;
        const y = baseY + dy;
        if (x < 0 || y < 0 || x >= shot.width || y >= shot.height) continue;
        const index = (y * shot.width + x) * 4;
        const distance = offSegmentDistance(
          [
            shot.pixels[index]!,
            shot.pixels[index + 1]!,
            shot.pixels[index + 2]!,
          ],
          white,
          lineColor,
        );
        if (distance > worst) worst = distance;
      }
    }
  }
  return worst;
}

/** Reads the capture pixel nearest a device coordinate. */
function pixelAt(
  shot: CapturedFrame,
  x: number,
  y: number,
): [number, number, number] {
  if (x < 0 || y < 0 || x >= shot.width || y >= shot.height) {
    throw new Error("dim-evidence sample fell outside the capture");
  }
  const index = (y * shot.width + x) * 4;
  return [
    shot.pixels[index]!,
    shot.pixels[index + 1]!,
    shot.pixels[index + 2]!,
  ];
}

/** Samples the dimmed evidence vehicle across rim mid-band, the interior
 *  rim-overlap strip, body and nose. Every vehicle-colored pixel must equal
 *  alpha*vehicle + (1-alpha)*background — a whole-vehicle alpha group;
 *  separately blended regions double-apply alpha on their overlaps and read
 *  brighter. Pixels are chosen by sampleBand's region search (edge distance
 *  + along-track slack), so raster/rounding offsets cannot drift a sample
 *  into a neighbouring region the way a fixed local point can. */
function buildDimEvidence(
  shot: CapturedFrame,
  backgroundShot: CapturedFrame,
  worldOrigin: Point,
  deviceCenter: Point,
  angle: number,
  halfLength: number,
  halfWidth: number,
  alpha: number,
  lineColor: [number, number, number],
  devicePerWorld: number,
): DimEvidence {
  const band = VEHICLE_OUTLINE_PX * (halfWidth / VEHICLE_HALF_WIDTH);
  const rim = hexToRgb(VEHICLE_OUTLINE_COLOR);
  const white: [number, number, number] = [255, 255, 255];
  // Same overlap margin the renderer expands the interior by; the strip
  // probes are constrained to edge distances inside rim ∩ expanded
  // interior, where a double-blended composite would show.
  const eps = Math.min(1.5 / devicePerWorld, band / 2);
  const stripEdge = band - Math.min(eps, 0.45);
  const stripX = halfLength - band + eps / 2;
  const midX = halfLength - band / 2;
  const midY = halfWidth - band / 2;
  const interiorEdge = band + 0.4;
  const probes: {
    region: DimEvidence["samples"][number]["region"];
    vehicle: [number, number, number];
    local: Point;
    alongAxis: "x" | "y";
    alongSlack: number;
    minEdge: number;
    maxEdge: number;
  }[] = [
    {
      region: "rim",
      vehicle: rim,
      local: { x: midX, y: 0 },
      alongAxis: "x",
      alongSlack: 1,
      minEdge: band * 0.3,
      maxEdge: band * 0.7,
    },
    {
      region: "rim",
      vehicle: rim,
      local: { x: -midX, y: 0 },
      alongAxis: "x",
      alongSlack: 1,
      minEdge: band * 0.3,
      maxEdge: band * 0.7,
    },
    {
      region: "rim",
      vehicle: rim,
      local: { x: 0, y: midY },
      alongAxis: "y",
      alongSlack: 1,
      minEdge: band * 0.3,
      maxEdge: band * 0.7,
    },
    {
      region: "rim",
      vehicle: rim,
      local: { x: 0, y: -midY },
      alongAxis: "y",
      alongSlack: 1,
      minEdge: band * 0.3,
      maxEdge: band * 0.7,
    },
    // The interior/rim overlap strip on both length ends: rim-over-
    // interior double-blending shows up here first.
    {
      region: "rim",
      vehicle: rim,
      local: { x: stripX, y: 0 },
      alongAxis: "x",
      alongSlack: 0.6,
      minEdge: stripEdge,
      maxEdge: band,
    },
    {
      region: "rim",
      vehicle: rim,
      local: { x: -stripX, y: 0 },
      alongAxis: "x",
      alongSlack: 0.6,
      minEdge: stripEdge,
      maxEdge: band,
    },
    {
      region: "body",
      vehicle: white,
      local: { x: -6, y: 0 },
      alongAxis: "x",
      alongSlack: 2,
      minEdge: interiorEdge,
      maxEdge: Number.POSITIVE_INFINITY,
    },
    {
      region: "nose",
      vehicle: lineColor,
      local: { x: 6, y: 0 },
      alongAxis: "x",
      alongSlack: 1,
      minEdge: interiorEdge,
      maxEdge: Number.POSITIVE_INFINITY,
    },
  ];
  return {
    vehicleId: EVIDENCE_VEHICLE_ID,
    alpha,
    angle,
    halfLength,
    halfWidth,
    devicePerWorld,
    samples: probes.map((probe) => {
      const match = sampleBand(
        shot,
        worldOrigin,
        deviceCenter,
        angle,
        halfLength,
        halfWidth,
        probe.local,
        probe.alongAxis,
        probe.alongSlack,
        probe.minEdge,
        probe.maxEdge,
        devicePerWorld,
      );
      const background = pixelAt(backgroundShot, match.pixel.x, match.pixel.y);
      let worstChannelDelta = 0;
      for (let channel = 0; channel < 3; channel += 1) {
        const expected =
          alpha * probe.vehicle[channel]! + (1 - alpha) * background[channel]!;
        worstChannelDelta = Math.max(
          worstChannelDelta,
          Math.abs(match.rgb[channel]! - expected),
        );
      }
      return {
        region: probe.region,
        vehicle: probe.vehicle,
        rgb: match.rgb,
        background,
        pixel: match.pixel,
        worstChannelDelta,
      };
    }),
  };
}

async function probe(
  request: AlignmentProbeRequest,
): Promise<AlignmentProbeResult> {
  const rig = await activate(request.renderer);
  // Let the mount-time real rAF settle before replacing the page clock.
  await nextFrame();
  const clock = installControlledClock();
  let shot: CapturedFrame | null;
  let frame: RenderFrame | null;
  let outlineShot: CapturedFrame | null = null;
  let outlineFrame: RenderFrame | null = null;
  let outlineCamera: Camera | null = null;
  let dimBackgroundShot: CapturedFrame | null = null;
  const rect = hostElement.getBoundingClientRect();
  try {
    camera = null;
    sceneRevision += 1;
    if (request.emphasizeRouteId !== undefined) {
      ui.selectedRouteId = request.emphasizeRouteId;
    }
    const moving = request.motion === "moving";
    state = alignmentState(!moving, moving ? 0 : 0.1);
    rig.gameHost.render();
    clock.flushAnimationFrame();
    if (moving) {
      clock.advance(100);
      state = alignmentState(false, 0.1);
      rig.gameHost.render();
      clock.flushAnimationFrame();
      // Halfway through the observed interval: the host interpolates rather
      // than snapping, while the captured frame itself carries the exact
      // presented instance rows used below.
      clock.advance(50);
    }

    rig.inputFrame = null;
    shot = await rig.gameHost.captureFrame();
    frame = rig.inputFrame;

    // Capture a 3x zoomed frame centered on the rotated evidence vehicle at
    // the exact same frozen timestamp so the ~1.25-world-px rim band is
    // >3 device px wide — guaranteeing full-coverage interior pixels on both
    // WebGPU and MSAA/antialiased Canvas2D without changing the Fit oracles.
    if (shot !== null && frame !== null) {
      const fitBoard = getBoardTransform(
        { width: rect.width, height: rect.height },
        state.map,
        null,
      );
      const fitDpr = shot.width / rect.width;
      const fitClipOx = (2 * fitBoard.offsetX * fitDpr) / shot.width - 1;
      const fitClipOy = 1 - (2 * fitBoard.offsetY * fitDpr) / shot.height;
      const turnIndex = state.transit.vehicles.findIndex(
        (vehicle) => vehicle.id === EVIDENCE_VEHICLE_ID,
      );
      const turnRow = vehicleRows(frame)[turnIndex];
      if (turnRow !== undefined) {
        const turnWorldX = (turnRow[0]! - fitClipOx) / turnRow[9]!;
        const turnWorldY = (turnRow[1]! - fitClipOy) / turnRow[10]!;
        outlineCamera = {
          zoom: 3,
          center: { x: turnWorldX / tileSize, y: turnWorldY / tileSize },
        };
        camera = outlineCamera;
        rig.inputFrame = null;
        outlineShot = await rig.gameHost.captureFrame();
        outlineFrame = rig.inputFrame;
        if (request.emphasizeRouteId !== undefined) {
          // Same frozen camera/timestamp with the evidence vehicle removed:
          // the exact background under every dim-evidence sample point.
          const sceneVehicles = state.transit.vehicles;
          state.transit.vehicles = sceneVehicles.filter(
            (vehicle) => vehicle.id !== EVIDENCE_VEHICLE_ID,
          );
          dimBackgroundShot = await rig.gameHost.captureFrame();
          state.transit.vehicles = sceneVehicles;
        }
      }
    }

    // Restore Fit and repaint at the same frozen timestamp. WebGPU picks are
    // recorded by the repaint path, so this makes the click targets match the
    // Fit frame captured above.
    camera = null;
    rig.gameHost.render();
    clock.flushAnimationFrame();
  } finally {
    camera = null;
    ui.selectedRouteId = null;
    clock.restore();
  }
  if (shot === null || frame === null) {
    throw new Error(`${request.renderer} capture produced no frame`);
  }
  if (request.renderer === "webgpu") {
    const gpu = await ensureWebGpu();
    await gpu.device.queue.onSubmittedWorkDone();
  }

  const board = getBoardTransform(
    { width: rect.width, height: rect.height },
    state.map,
    null,
  );
  const dpr = shot.width / rect.width;
  const pixelWidth = shot.width;
  const pixelHeight = shot.height;
  const clipOx = (2 * board.offsetX * dpr) / pixelWidth - 1;
  const clipOy = 1 - (2 * board.offsetY * dpr) / pixelHeight;
  // Tile (14,8) contains an eastbound road chevron and a route stroke;
  // the nearest vehicle is more than a tile away.
  const probeX = Math.floor((board.offsetX + 14.5 * 32 * board.scale) * dpr);
  const probeY = Math.floor((board.offsetY + 8.5 * 32 * board.scale) * dpr);
  const probeOffset = (probeY * shot.width + probeX) * 4;
  const routeOverChevronRgb: [number, number, number] = [
    shot.pixels[probeOffset]!,
    shot.pixels[probeOffset + 1]!,
    shot.pixels[probeOffset + 2]!,
  ];
  const rows = vehicleRows(frame);
  const vehicles = state.transit.vehicles;
  if (rows.length !== vehicles.length) {
    throw new Error(
      `expected ${vehicles.length} captured vehicles, got ${rows.length}`,
    );
  }

  const devicePerWorld = board.scale * dpr;
  const sizeMeasurements = new Map<string, RimMeasurement>();
  const results: AlignmentVehicleResult[] = rows.map((row, index) => {
    const vehicle = vehicles[index]!;
    const clipX = row[0]!;
    const clipY = row[1]!;
    const clipSx = row[9]!;
    const clipSy = row[10]!;
    const world = {
      x: (clipX - clipOx) / clipSx,
      y: (clipY - clipOy) / clipSy,
    };
    const device = {
      x: (board.offsetX + world.x * board.scale) * dpr,
      y: (board.offsetY + world.y * board.scale) * dpr,
    };
    // Search radius covers the clamped half-diagonal plus raster slack, in
    // capture pixels. The scenarios are spaced so no two rim boxes overlap.
    const radius = Math.ceil(Math.hypot(row[3]!, row[4]!) * devicePerWorld) + 4;
    const measured = measureRimCenter(
      shot,
      device,
      radius,
      row[2]!,
      row[3]! * devicePerWorld,
      row[4]! * devicePerWorld,
    );
    if (vehicle.id === SIZE_VEHICLE_ID && measured !== null) {
      sizeMeasurements.set(vehicle.id, measured);
    }
    const measuredPoint = measured?.point ?? null;
    return {
      id: vehicle.id,
      expectedWorld: world,
      angle: row[2]!,
      expectedDevice: device,
      measuredDevice: measuredPoint,
      deltaDevicePx:
        measuredPoint === null
          ? null
          : Math.hypot(measuredPoint.x - device.x, measuredPoint.y - device.y),
      rimPixels: measured?.count ?? 0,
      pickedId: null,
    };
  });

  let outlineEvidence: OutlineEvidence | null = null;
  let dimEvidence: DimEvidence | null = null;
  if (outlineShot !== null && outlineFrame !== null && outlineCamera !== null) {
    const outlineBoard = getBoardTransform(
      { width: rect.width, height: rect.height },
      state.map,
      outlineCamera,
    );
    const outlineDpr = outlineShot.width / rect.width;
    const outlineClipOx =
      (2 * outlineBoard.offsetX * outlineDpr) / outlineShot.width - 1;
    const outlineClipOy =
      1 - (2 * outlineBoard.offsetY * outlineDpr) / outlineShot.height;
    const turnVehicle = vehicles.find(
      (vehicle) => vehicle.id === EVIDENCE_VEHICLE_ID,
    );
    const turnFit = results.find(
      (vehicle) => vehicle.id === EVIDENCE_VEHICLE_ID,
    );
    // Viewport culling drops off-screen vehicles from the zoomed frame, so
    // match the evidence vehicle by its identical frozen-timestamp world center.
    const turnRow =
      turnFit === undefined
        ? undefined
        : vehicleRows(outlineFrame).find((row) => {
            const wx = (row[0]! - outlineClipOx) / row[9]!;
            const wy = (row[1]! - outlineClipOy) / row[10]!;
            return (
              Math.hypot(
                wx - turnFit.expectedWorld.x,
                wy - turnFit.expectedWorld.y,
              ) < 0.5
            );
          });
    if (turnVehicle !== undefined && turnRow !== undefined) {
      const world = {
        x: (turnRow[0]! - outlineClipOx) / turnRow[9]!,
        y: (turnRow[1]! - outlineClipOy) / turnRow[10]!,
      };
      const deviceCenter = {
        x: (outlineBoard.offsetX + world.x * outlineBoard.scale) * outlineDpr,
        y: (outlineBoard.offsetY + world.y * outlineBoard.scale) * outlineDpr,
      };
      const lineColor = hexToRgb(
        state.transit.routes.find((route) => route.id === turnVehicle.lineId)!
          .color,
      );
      outlineEvidence = buildOutlineEvidence(
        outlineShot,
        world,
        deviceCenter,
        turnRow[2]!,
        turnRow[3]!,
        turnRow[4]!,
        lineColor,
        outlineBoard.scale * outlineDpr,
      );
      if (
        request.emphasizeRouteId !== undefined &&
        dimBackgroundShot !== null
      ) {
        dimEvidence = buildDimEvidence(
          outlineShot,
          dimBackgroundShot,
          world,
          deviceCenter,
          turnRow[2]!,
          turnRow[3]!,
          turnRow[4]!,
          turnRow[8]!,
          lineColor,
          outlineBoard.scale * outlineDpr,
        );
      }
    }
  }
  if (outlineEvidence === null) {
    throw new Error("dark-outline evidence vehicle is missing from the scene");
  }
  const sizeMeasurement = sizeMeasurements.get(SIZE_VEHICLE_ID);
  if (sizeMeasurement === undefined) {
    throw new Error("minimum-size evidence vehicle has no measurable rim");
  }
  // The dual-east vehicle runs due east at Fit, so its rim bounding box is
  // the on-screen length by width in CSS px.
  const sizeEvidence: SizeEvidence = {
    vehicleId: SIZE_VEHICLE_ID,
    lengthCssPx: (sizeMeasurement.right - sizeMeasurement.left + 1) / dpr,
    widthCssPx: (sizeMeasurement.bottom - sizeMeasurement.top + 1) / dpr,
  };

  const canvas = hostElement.querySelector("canvas");
  if (!(canvas instanceof HTMLCanvasElement)) {
    throw new Error("alignment host canvas is unavailable");
  }
  const canvasRect = canvas.getBoundingClientRect();
  for (const result of results) {
    lastPick = null;
    const clientX =
      canvasRect.left + board.offsetX + result.expectedWorld.x * board.scale;
    const clientY =
      canvasRect.top + board.offsetY + result.expectedWorld.y * board.scale;
    canvas.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        clientX,
        clientY,
        button: 0,
      }),
    );
    result.pickedId = readLastPick()?.vehicleId ?? null;
  }

  return {
    renderer: request.renderer,
    motion: request.motion,
    vehicles: results,
    routeOverChevronRgb,
    outlineEvidence,
    sizeEvidence,
    dimEvidence,
  };
}

let raster2dRenderer: GameplayRenderer | null = null;
let raster2dCanvas: HTMLCanvasElement | null = null;

/** Drives the production Canvas2D renderer directly with a vehicle-only
 *  frame. Instance rows carry device-space centres and per-axis scales via
 *  the same clip projection the host applies, so anisotropic scales and
 *  fractional centres are expressible. */
async function raster2d(
  request: Canvas2dRasterRequest,
): Promise<Canvas2dRasterResult> {
  if (raster2dRenderer === null) {
    raster2dCanvas = document.createElement("canvas");
    raster2dRenderer = createCanvas2dRenderer([]);
    raster2dRenderer.configure(raster2dCanvas);
  }
  const target = raster2dCanvas!;
  const { width, height } = request;
  target.width = width;
  target.height = height;
  const frame: RenderFrame = {
    solids: [],
    vehicles: [{ instances: vehicleInstanceFloats(request) }],
  };
  const shot = await raster2dRenderer.captureFrame(frame);
  if (shot === null) {
    throw new Error("canvas2d raster capture produced no frame");
  }
  return {
    width: shot.width,
    height: shot.height,
    pixels: Array.from(shot.pixels),
  };
}

const BENCH_WARMUP_FRAMES = 20;

function vehicleInstanceFloats(request: {
  width: number;
  height: number;
  vehicles: Canvas2dRasterVehicle[];
}): Float32Array<ArrayBuffer> {
  const floats: number[] = [];
  for (const vehicle of request.vehicles) {
    floats.push(
      (2 * vehicle.cx) / request.width - 1,
      1 - (2 * vehicle.cy) / request.height,
      vehicle.angle,
      vehicle.hx,
      vehicle.hy,
      vehicle.rgb[0],
      vehicle.rgb[1],
      vehicle.rgb[2],
      vehicle.alpha,
      (2 * vehicle.ex) / request.width,
      (-2 * vehicle.ey) / request.height,
    );
  }
  return new Float32Array(floats) as Float32Array<ArrayBuffer>;
}

/** Times render() on the same detached canvas raster2d uses. The 1x1
 *  getImageData inside each timed iteration forces the canvas to flush its
 *  deferred drawing, so every issued fill/blit lands in the sample; it
 *  reads back one pixel, not the frame. */
async function bench2d(
  request: Canvas2dBenchRequest,
): Promise<Canvas2dBenchResult> {
  if (raster2dRenderer === null || raster2dCanvas === null) {
    raster2dCanvas = document.createElement("canvas");
    raster2dRenderer = createCanvas2dRenderer([]);
    raster2dRenderer.configure(raster2dCanvas);
  }
  const target = raster2dCanvas;
  const { width, height } = request;
  target.width = width;
  target.height = height;
  const frames = request.frames ?? 100;
  const frame: RenderFrame = {
    solids: [],
    vehicles: [{ instances: vehicleInstanceFloats(request) }],
  };
  const flush = target.getContext("2d");
  if (flush === null) {
    throw new Error("canvas2d bench requires a 2d context");
  }
  let stats = { vehicleDraws: 0, vehicleInstances: 0 };
  for (let index = 0; index < BENCH_WARMUP_FRAMES; index += 1) {
    stats = raster2dRenderer.render(frame);
    flush.getImageData(0, 0, 1, 1);
  }
  const samples: number[] = [];
  for (let index = 0; index < frames; index += 1) {
    const start = performance.now();
    stats = raster2dRenderer.render(frame);
    flush.getImageData(0, 0, 1, 1);
    samples.push(performance.now() - start);
  }
  return {
    samples,
    vehicleDraws: stats.vehicleDraws,
    vehicleInstances: stats.vehicleInstances,
  };
}

window.__caelumVehicleAlignment = { probe, raster2d, bench2d };
