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
  VEHICLE_INSTANCE_FLOATS,
  VEHICLE_OUTLINE_PX,
  VEHICLE_RIM_PX,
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
  /** Dark-outline band samples at the four rotated silhouette midpoints. */
  outline: OutlineSample[];
  /** Adjacent white-rim and line-color body samples for distinctness. */
  rim: OutlineSample;
  body: OutlineSample;
}

export interface AlignmentProbeResult {
  renderer: AlignmentRenderer;
  motion: AlignmentMotion;
  vehicles: AlignmentVehicleResult[];
  routeOverChevronRgb: [number, number, number];
  outlineEvidence: OutlineEvidence;
}

declare global {
  interface Window {
    __caelumVehicleAlignment: {
      probe: (request: AlignmentProbeRequest) => Promise<AlignmentProbeResult>;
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

if (navigator.gpu === undefined) {
  throw new Error("WebGPU is unavailable in this browser");
}
const adapter = await navigator.gpu.requestAdapter();
if (adapter === null) {
  throw new Error("WebGPU adapter unavailable");
}
const device = await adapter.requestDevice();
const format = navigator.gpu.getPreferredCanvasFormat();
const spriteImages = await loadSpriteImages();
const spriteTexture = createSpriteAtlasTexture(device, spriteImages);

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
function rigFor(kind: AlignmentRenderer): Rig {
  const existing = rigs.get(kind);
  if (existing !== undefined) return existing;
  const backing =
    kind === "webgpu"
      ? createWebGpuRenderer(device, format, spriteTexture)
      : createCanvas2dRenderer(spriteImages);
  const recording = recordingRenderer(backing);
  const rig: Rig = {
    gameHost: createGameHostWithRenderer(
      hostContext,
      recording.renderer,
      kind === "webgpu" ? device : undefined,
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
function activate(kind: AlignmentRenderer): Rig {
  const rig = rigFor(kind);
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

function measureRimCenter(
  shot: CapturedFrame,
  center: Point,
  radius: number,
): { point: Point; count: number } | null {
  const minX = Math.max(0, Math.floor(center.x - radius));
  const maxX = Math.min(shot.width - 1, Math.ceil(center.x + radius));
  const minY = Math.max(0, Math.floor(center.y - radius));
  const maxY = Math.min(shot.height - 1, Math.ceil(center.y + radius));
  let count = 0;
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  let nearCount = 0;
  let nearLeft = Infinity;
  let nearRight = -Infinity;
  let nearTop = Infinity;
  let nearBottom = -Infinity;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const index = (y * shot.width + x) * 4;
      const red = shot.pixels[index]!;
      const green = shot.pixels[index + 1]!;
      const blue = shot.pixels[index + 2]!;
      const alpha = shot.pixels[index + 3]!;
      if (red > 248 && green > 248 && blue > 248 && alpha > 240) {
        count += 1;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      // Near-white tier for collapsed-axis recovery below (see there): 228
      // catches a diluted rim row (observed 238,244,229) while staying above
      // cream centreline paint (215) and body/glass blends.
      if (red > 228 && green > 228 && blue > 228 && alpha > 240) {
        nearCount += 1;
        nearLeft = Math.min(nearLeft, x);
        nearRight = Math.max(nearRight, x);
        nearTop = Math.min(nearTop, y);
        nearBottom = Math.max(nearBottom, y);
      }
    }
  }
  if (count < 4) return null;
  // Minified filtering can dilute one rim side below the pure-white tier
  // (observed a south rim row at 238,244,229 over grass, collapsing the
  // pure bbox to the north row). Recover only a collapsed axis from the
  // near-white bbox; intact axes keep the pure extremes, which stray
  // near-white blends beyond the rim would otherwise bias.
  if (top === bottom && nearCount >= 4) {
    top = nearTop;
    bottom = nearBottom;
  }
  if (left === right && nearCount >= 4) {
    left = nearLeft;
    right = nearRight;
  }
  return {
    point: {
      x: (left + right + 1) / 2,
      y: (top + bottom + 1) / 2,
    },
    count,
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
  const bodyInset = VEHICLE_OUTLINE_PX + VEHICLE_RIM_PX;
  return {
    vehicleId: EVIDENCE_VEHICLE_ID,
    lineColor,
    outline: [
      { x: halfLength - VEHICLE_OUTLINE_PX / 2, y: 0 },
      { x: -(halfLength - VEHICLE_OUTLINE_PX / 2), y: 0 },
    ]
      .map((local) => sample(local, "y", 3, 0, VEHICLE_OUTLINE_PX))
      .concat(
        [
          { x: 0, y: halfWidth - VEHICLE_OUTLINE_PX / 2 },
          { x: 0, y: -(halfWidth - VEHICLE_OUTLINE_PX / 2) },
        ].map((local) => sample(local, "x", 7, 0, VEHICLE_OUTLINE_PX)),
      ),
    rim: sample(
      { x: halfLength - bodyInset + VEHICLE_RIM_PX / 2, y: 0 },
      "y",
      3,
      VEHICLE_OUTLINE_PX,
      bodyInset,
    ),
    body: sample(
      { x: halfLength - bodyInset - 2.25, y: 0 },
      "y",
      3,
      bodyInset,
      Infinity,
    ),
  };
}

async function probe(
  request: AlignmentProbeRequest,
): Promise<AlignmentProbeResult> {
  const rig = activate(request.renderer);
  // Let the mount-time real rAF settle before replacing the page clock.
  await nextFrame();
  const clock = installControlledClock();
  let shot: CapturedFrame | null;
  let frame: RenderFrame | null;
  let outlineShot: CapturedFrame | null = null;
  let outlineFrame: RenderFrame | null = null;
  let outlineCamera: Camera | null = null;
  const rect = hostElement.getBoundingClientRect();
  try {
    camera = null;
    sceneRevision += 1;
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
    // the exact same frozen timestamp so the 0.75-world-px outer band is
    // >2 device px wide — guaranteeing full-coverage interior pixels on both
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
    clock.restore();
  }
  if (shot === null || frame === null) {
    throw new Error(`${request.renderer} capture produced no frame`);
  }
  if (request.renderer === "webgpu") {
    await device.queue.onSubmittedWorkDone();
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
    // Vehicle half-diagonal (~10.3 world px) plus raster slack, expressed in
    // capture pixels. The scenarios are spaced so no two rim boxes overlap.
    const radius = Math.ceil(13 * board.scale * dpr);
    const measured = measureRimCenter(shot, device, radius);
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
      outlineEvidence = buildOutlineEvidence(
        outlineShot,
        world,
        deviceCenter,
        turnRow[2]!,
        turnRow[3]!,
        turnRow[4]!,
        hexToRgb(
          state.transit.routes.find((route) => route.id === turnVehicle.lineId)!
            .color,
        ),
        outlineBoard.scale * outlineDpr,
      );
    }
  }
  if (outlineEvidence === null) {
    throw new Error("dark-outline evidence vehicle is missing from the scene");
  }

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
  };
}

window.__caelumVehicleAlignment = { probe };
