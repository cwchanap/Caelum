import type { GameMap, GameState, Point, Tool } from "../domain/types";
import { activeBuildItem } from "../ui/activeBuildItem";
import {
  heldRoadPreviewVisible,
  isSelectMode,
  type UiState,
} from "../ui/uiState";
import {
  applyCameraAction,
  applyCanvasPixelSize,
  canvasToWorld,
  chapterGoalsInset,
  fitScale,
  getBoardTransform,
  panCamera,
  rebaseCameraForResize,
  syncCanvasSize,
  tileSize,
  visibleWorldRect,
  zoomCameraAt,
  type BoardSize,
  type BoardTransform,
  type Camera,
  type CameraAction,
} from "../render/boardTransform";
import {
  inspectorAnchorVisible,
  type InspectorOccluder,
} from "../render/inspectorPlacement";
import {
  SOLID_VERTEX_FLOATS,
  SolidGeometry,
  shapeTriangleCountsOf,
} from "../render/webgpu/primitives";
import {
  type GridMode,
  buildRoadSigns,
  buildMapBatch,
  gridModeForUi,
  selectedRouteRoadTileKeys,
} from "../render/webgpu/mapBatch";
import {
  createSpriteAtlasTexture,
  loadSpriteImages,
} from "../render/webgpu/spriteAtlas";
import {
  buildTransitBatch,
  routeStyleKeyFor,
} from "../render/webgpu/transitBatch";
import {
  drawUndergroundView,
  isUndergroundView,
} from "../render/webgpu/undergroundView";
import { buildOverlayRanges } from "../render/webgpu/overlayBatch";
import { staleHeldRoadPreview } from "./runtimeSelectors";
import {
  encodeVehicleInstances,
  interpolationAlpha,
} from "../render/webgpu/vehicleInstances";
import { pickMapTarget } from "../render/webgpu/pickMapTarget";
import type { MapPick } from "../ui/mapPick";
import {
  SPRITE_INSTANCE_FLOATS,
  VEHICLE_INSTANCE_FLOATS,
  type CapturedFrame,
  type GameplayRenderer,
  type RenderFrame,
} from "../render/gameplayRenderer";
import { createCanvas2dRenderer } from "../render/canvas2d/renderer";
import { createWebGpuRenderer } from "../render/webgpu/renderer";

/** Tools that drive placement via a press-drag gesture rather than a click. */
const DRAG_TOOLS = new Set<Tool>([
  "road",
  "track",
  "remove",
  "removeTrack",
  "area",
]);

/** Wall time that must accumulate before one host tick is admitted (10 Hz). */
const TICK_INTERVAL_MS = 100;
/** Per-frame wall-delta clamp; also the upper bound on any single submitted
 *  tick delta, so a throttled-background spike cannot jump the sim. */
const MAX_FRAME_DELTA_MS = 250;
/** Pointer travel (CSS px) before a click-tool press becomes a map pan, so an
 *  ordinary click still selects or places. */
const PAN_THRESHOLD_PX = 4;
/** Wheel zoom sensitivity per wheel delta pixel; pinch (ctrlKey) deltas are
 *  smaller, so they get a stronger factor. */
const WHEEL_ZOOM_PER_PX = 0.0015;
const PINCH_ZOOM_PER_PX = 0.01;

/**
 * Callbacks the gameplay host uses to read runtime state and forward DOM events
 * back into the controller. `onTick` may return the tick's promise so the
 * host can keep its one-in-flight admission gate; a void return is treated as
 * resolving immediately.
 */
export interface GameHostContext {
  getState: () => GameState;
  getUi: () => UiState;
  /** Runtime-owned map view; `null` fits the whole map. */
  getCamera: () => Camera | null;
  /** Report a new clamped camera from wheel/pan input or `adjustCamera`. */
  onCameraChange: (camera: Camera | null) => void;
  /** Runtime-owned scene revision (bumped by `acceptPresentationUpdate`). */
  getSceneRevision: () => number;
  onTick: (deltaSeconds: number) => unknown;
  /** Toggle pause from a Space tap on the canvas — the same semantics as the
   *  Topbar pause button (runtime dispatch/publish, no new busy policy). */
  onTogglePause: () => void;
  onTileClick: (point: Point, pick?: MapPick | null) => void;
  onHoverTile: (point: Point | null) => void;
  /** Handle a route-draft context menu. Return true to consume the browser menu. */
  onRouteDraftContextMenu: () => boolean;
  /** Begin a drag gesture at `point`. Returns `true` when a drag is now active
   *  (so the host can capture the pointer for a clean release at the edge). */
  onDragStart: (point: Point) => boolean;
  onDragCurrent: (point: Point | null) => void;
  onDragCommit: () => void;
  onDragCancel: () => void;
  /** Fatal, terminal host failure (e.g. unexpected device loss). */
  onFatalError: (error: unknown) => void;
}

/** The one display host around the renderer chosen once at startup. The
 *  former full Canvas2D gameplay renderer was deleted by HPA-640; HPA-1144
 *  adds a new, limited Canvas2D fallback that startup selection picks only
 *  when WebGPU capability/setup is unavailable. Input, camera, batching,
 *  the rAF loop, tick admission, and lifecycle are identical for both. */
export interface GameHost {
  mount(host: HTMLElement): () => void;
  render(): void;
  start(): void;
  stop(): void;
  syncAnimationLoop(): void;
  isRunning(): boolean;
  /** Compute the clamped camera an action would produce, without applying or
   *  publishing it; `undefined` while the board has no measured size. Lets a
   *  controller fold a camera move into a single commit. */
  cameraForAction(action: CameraAction): Camera | null | undefined;
  /** Apply a button/key camera action against the current board size. */
  adjustCamera(action: CameraAction): void;
  /** Whether the Inspector's selected-tile anchor is inside the visible stage
   *  area on the current board. */
  isInspectorAnchorVisible(point: Point): boolean;
  /** Rebuilds the current frame and reads its pixels back (WebGPU draws into
   *  an offscreen target because canvas presentation never reaches the
   *  compositor under software Vulkan; Canvas2D draws onto the mounted
   *  canvas and reads it back). e2e pixel oracles use this instead of
   *  canvas-side readbacks. Returns null while no canvas is mounted. */
  captureFrame(): Promise<CapturedFrame | null>;
  /** Terminal teardown: detaches any mount and destroys the renderer's GPU
   *  resources (and the device when the host created it). Canvas unmount must
   *  NOT destroy these — the runtime owns one host for its whole life and
   *  remounts it after screen switches; only `destroy()` does. */
  destroy(): void;
}

export type CreateGameHost = (context: GameHostContext) => Promise<GameHost>;

/** World-space batch caches keyed by scene revision + grid mode / route
 *  emphasis. */
interface BatchCache {
  key: string;
  vertices: Float32Array<ArrayBuffer>;
  sprites: Float32Array<ArrayBuffer>;
}

/** One scene cache entry holds both the solid vertices and the sprite
 *  instance rows of a single buildMapBatch pass. */
interface SceneBatch {
  key: string;
  map: GameMap;
  vertices: Float32Array<ArrayBuffer>;
  roadSigns: Float32Array<ArrayBuffer>;
  sprites: Float32Array<ArrayBuffer>;
}

/** World-pixels → clip-space affine, derived from the board fit and DPR. */
interface ClipTransform {
  sx: number;
  ox: number;
  sy: number;
  oy: number;
}

/**
 * Builds the host around an existing renderer. Tests inject a narrow fake
 * renderer here; production passes the renderer chosen once at startup
 * (WebGPU preferred, Canvas2D fallback).
 */
export function createGameHostWithRenderer(
  ctx: GameHostContext,
  renderer: GameplayRenderer,
  /** The GPU device the caller created for `renderer`. `destroy()` destroys
   *  it after the renderer; tests injecting a fake renderer omit it. */
  device?: GPUDevice,
): GameHost {
  let surfaceHost: HTMLElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let running = false;
  let animationFrameId: number | null = null;
  // A one-shot repaint scheduled outside the animation loop; drawEpoch
  // invalidates a callback that outlived its cancellation.
  let pendingDrawId: number | null = null;
  let drawEpoch = 0;
  let lastFrameTime: number | null = null;
  /** CSS box size from ResizeObserver (avoids getBoundingClientRect every frame). */
  let observedCssWidth = 0;
  let observedCssHeight = 0;
  let hasObservedSize = false;
  /** CSS board size used by the latest draw; the camera is clamped against it. */
  let boardCssWidth = 0;
  let boardCssHeight = 0;
  let boardLeftInset = 0;
  let resizeObserver: ResizeObserver | null = null;
  let activeDetach: (() => void) | null = null;
  let destroyed = false;
  // Re-aims the hover at the tile under the last on-board pointer position,
  // for camera moves that have no pointer event of their own (keys, buttons).
  let retrackPointer: (() => void) | null = null;
  // Mount-owned drag hooks for explicit camera repainting.
  let syncDragToDrawnFrame: ((transformUsable: boolean) => void) | null = null;
  let requestDragCameraRepaint: (() => void) | null = null;

  /** Terminal GPU teardown, invoked by `runtime.dispose()`, `failBackend`, or
   *  shell-error termination. Canvas unmount during screen switches only
   *  detaches and unconfigures the context: the runtime owns one host for its
   *  whole life and remounts it (New City / City Library round trips), so
   *  destroying per unmount would kill the device mid-session. */
  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    running = false;
    lastFrameTime = null;
    cancelPendingFrame();
    activeDetach?.();
    activeDetach = null;
    projectedSpritesCache = [null, null];
    // Destroy the renderer's GPU resources and, when the host owns the
    // device, the device too. The resulting deliberate "destroyed" loss is
    // ignored by the lost handler.
    renderer.destroy();
    device?.destroy();
  };

  // 10 Hz one-in-flight tick admission.
  let accumulatedMs = 0;
  let tickInFlight = false;
  // Wall-clock time of the last admission. While a tick is in flight the
  // accumulator can build a multi-interval backlog; pacing admissions by the
  // last-admission timestamp drains it at one tick per interval instead of
  // one per rAF.
  let lastTickAdmittedAtMs: number | null = null;

  // Observed presentation history for vehicle interpolation.
  let latestState: GameState | null = null;
  let previousState: GameState | null = null;
  let latestSceneRevision = 0;
  let latestObservedAtMs = 0;
  let previousObservedAtMs = 0;

  // World-space tessellation caches (the expensive part); vertex transforms
  // to clip space are applied per draw.
  let sceneCache: SceneBatch | null = null;
  let undergroundCache: {
    key: string;
    map: GameMap;
    vertices: Float32Array<ArrayBuffer>;
  } | null = null;
  let routeCache: BatchCache | null = null;
  let filteredArrowsCache: {
    key: string;
    preview: UiState["roadMutationPreview"];
    arrows: Float32Array<ArrayBuffer> | null;
  } | null = null;
  type ProjectedSprites = {
    source: Float32Array<ArrayBuffer>;
    sx: number;
    ox: number;
    sy: number;
    oy: number;
    projected: Float32Array<ArrayBuffer>;
  };
  let projectedSpritesCache: [
    ProjectedSprites | null,
    ProjectedSprites | null,
  ] = [null, null];

  let transform: ClipTransform | null = null;

  // Pick inputs the most recently drawn frame left behind. `revision` marks
  // the scene the frame drew: while it still matches the runtime's scene
  // revision the drawn transform and positions are what is on screen, so
  // every pointer path resolves against them; after a load/reset/scene change
  // the drawn world is stale and pointer paths fall back to the live mapping
  // with no pick candidates.
  let drawnTargets: {
    vehicleIds: string[];
    positions: Float32Array<ArrayBuffer>;
    state: GameState;
    revision: number;
    transform: BoardTransform;
  } | null = null;

  // Unexpected device loss is terminal: one loud fatal error, no recreation,
  // no hot swap — only the startup capability selection (HPA-1144) may pick
  // Canvas2D, and only when WebGPU setup fails before the first frame. A
  // deliberate destroy() loss is ignored. Renderers without a loss signal
  // (Canvas2D) never fire this path.
  void renderer.lost?.then((info) => {
    if (info.reason === "destroyed") return;
    ctx.onFatalError(
      new Error(
        info.message
          ? `WebGPU device lost: ${info.message}`
          : "WebGPU device lost",
      ),
    );
  });

  const observeState = (
    nowMs: number,
  ): { latest: GameState; previous: GameState | null; alpha: number } => {
    const state = ctx.getState();
    if (state !== latestState) {
      const revision = ctx.getSceneRevision();
      if (latestState === null || revision !== latestSceneRevision) {
        // First observation or scene change: no interpolation base.
        previousState = null;
        previousObservedAtMs = 0;
      } else {
        previousState = latestState;
        previousObservedAtMs = latestObservedAtMs;
      }
      latestState = state;
      latestSceneRevision = revision;
      latestObservedAtMs = nowMs;
    }
    return {
      latest: latestState,
      previous: previousState,
      alpha:
        previousState === null
          ? 1
          : interpolationAlpha(previousObservedAtMs, latestObservedAtMs, nowMs),
    };
  };

  const sceneBatch = (
    state: GameState,
    revision: number,
    gridMode: GridMode,
  ): SceneBatch => {
    const key = `scene:${revision}:${gridMode}`;
    if (
      sceneCache === null ||
      sceneCache.key !== key ||
      sceneCache.map !== state.map
    ) {
      sceneCache = {
        key,
        map: state.map,
        ...buildMapBatch(state, gridMode),
      };
    }
    return sceneCache;
  };

  const undergroundBatch = (
    state: GameState,
    ui: UiState,
    revision: number,
  ): Float32Array<ArrayBuffer> => {
    const underground = isUndergroundView(ui);
    const key = `underground:${revision}:${underground ? "u" : "n"}`;
    if (
      undergroundCache === null ||
      undergroundCache.key !== key ||
      undergroundCache.map !== state.map
    ) {
      const g = new SolidGeometry();
      if (underground) {
        drawUndergroundView(g, state, ui);
      }
      undergroundCache = {
        key,
        map: state.map,
        vertices: g.toFloat32Array(),
      };
    }
    return undergroundCache.vertices;
  };

  const routeBatch = (
    state: GameState,
    ui: UiState,
    revision: number,
  ): BatchCache => {
    const key = routeStyleKeyFor(ui, revision);
    if (routeCache === null || routeCache.key !== key) {
      const { vertices, sprites } = buildTransitBatch(state, ui, revision);
      routeCache = { key, vertices, sprites };
    }
    return routeCache;
  };

  /** One-way arrows with the selected route's own tiles and any accepted
   *  preview's avenue/junction tiles removed, cached beside the route batch.
   *  The cache key is the route emphasis, the tool mode, the held preview's
   *  freshness, and the preview object identity: each resolved preview
   *  response replaces `ui.roadMutationPreview`, so an unchanged held preview
   *  hits without rescanning tiles. */
  const filteredArrowBatch = (
    state: GameState,
    ui: UiState,
    revision: number,
    sceneArrows: Float32Array<ArrayBuffer>,
  ): Float32Array<ArrayBuffer> => {
    // The route emphasis key alone misses the tool and the held preview's
    // freshness: leaving Select mode with a retained selection must drop the
    // route exclusion, and a stale held answer draws no preview tiles, so its
    // arrow exclusion must lift too. Both ride along in the cache key.
    const preview = ui.roadMutationPreview;
    const previewStale = staleHeldRoadPreview(state, ui);
    const previewVisible = heldRoadPreviewVisible(ui);
    const key = `${routeStyleKeyFor(ui, revision)}:${isSelectMode(ui) ? "s" : "o"}:${previewStale ? "t" : "f"}:${previewVisible ? "v" : "h"}`;
    if (
      filteredArrowsCache !== null &&
      filteredArrowsCache.key === key &&
      filteredArrowsCache.preview === preview
    ) {
      return filteredArrowsCache.arrows ?? sceneArrows;
    }
    const exclude = new Set<string>();
    if (
      isSelectMode(ui) &&
      !isUndergroundView(ui) &&
      ui.selectedRouteId !== null
    ) {
      for (const tileKey of selectedRouteRoadTileKeys(
        state,
        ui.selectedRouteId,
      )) {
        exclude.add(tileKey);
      }
    }
    // Tiles becoming an avenue half or a structure-owned junction show no
    // arrow while the accepted preview is held; the yellow/dashes and the
    // map's own arrow state return on release (D5). A stale held answer
    // draws no preview tiles, so its exclusion lifts with it. Generated
    // junctions own footprint tiles that never appear in authoredTiles, so
    // their points exclude too — committing clears one_way on them
    // (road.rs).
    // The exclusion shadows the drawn preview, so its gate must match the
    // overlay's: a retained answer in inspect mode draws no overlay, and the
    // arrows must stay visible with nothing justifying their absence.
    if (
      preview !== null &&
      preview.rejection === null &&
      !previewStale &&
      previewVisible
    ) {
      for (const tile of preview.authoredTiles) {
        if (tile.avenueSide != null || tile.roadStructureId != null) {
          exclude.add(`${tile.point.x},${tile.point.y}`);
        }
      }
      for (const structure of preview.generatedStructures) {
        for (const point of structure.footprint) {
          exclude.add(`${point.x},${point.y}`);
        }
      }
    }
    filteredArrowsCache = {
      key,
      preview,
      arrows: exclude.size === 0 ? null : buildRoadSigns(state, exclude),
    };
    return filteredArrowsCache.arrows ?? sceneArrows;
  };

  const goalsInsetFor = (width: number): number =>
    chapterGoalsInset({
      width,
      isChapter: ctx.getState().chapter !== null,
      folded: ctx.getUi().goalsCardFolded,
    });

  const boardSizeFor = (width: number, height: number): BoardSize => ({
    width,
    height,
    leftInset: goalsInsetFor(width),
  });

  const sameDevicePixelSize = (
    aWidth: number,
    aHeight: number,
    bWidth: number,
    bHeight: number,
    dpr: number,
  ): boolean =>
    Math.round(aWidth * dpr) === Math.round(bWidth * dpr) &&
    Math.round(aHeight * dpr) === Math.round(bHeight * dpr);

  const syncSize = (target: HTMLCanvasElement): BoardTransform => {
    let cssWidth: number;
    let cssHeight: number;
    if (hasObservedSize) {
      cssWidth = observedCssWidth;
      cssHeight = observedCssHeight;
      applyCanvasPixelSize(target, cssWidth, cssHeight);
    } else {
      // Fallback when ResizeObserver is unavailable: one layout read per paint.
      const rect = target.getBoundingClientRect();
      cssWidth = rect.width;
      cssHeight = rect.height;
      syncCanvasSize(target);
    }
    const dpr = globalThis.devicePixelRatio ?? 1;
    if (
      boardCssWidth > 0 &&
      boardCssHeight > 0 &&
      sameDevicePixelSize(
        cssWidth,
        cssHeight,
        boardCssWidth,
        boardCssHeight,
        dpr,
      )
    ) {
      // Keep the effective reference and drawn transform fixed across
      // sub-device-pixel wobbles so gradual jitter cannot accumulate.
      cssWidth = boardCssWidth;
      cssHeight = boardCssHeight;
    }
    const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
    const map = ctx.getState().map;
    const leftInset = goalsInsetFor(cssWidth);
    if (
      boardCssWidth > 0 &&
      boardCssHeight > 0 &&
      leftInset !== boardLeftInset
    ) {
      // The canvas box did not change; only the goals-card inset did. Rebase
      // through the same camera path as a resize so a zoomed map keeps its
      // drawn pixels while a canonical Fit refits.
      rebaseForResize(cssWidth, cssHeight, leftInset);
    }
    if (fitScale({ width: cssWidth, height: cssHeight, leftInset }, map) > 0) {
      boardCssWidth = cssWidth;
      boardCssHeight = cssHeight;
      boardLeftInset = leftInset;
    }
    const board = getBoardTransform(
      { width: cssWidth, height: cssHeight, leftInset },
      map,
      ctx.getCamera(),
    );
    const nextTransform = {
      sx: (2 * board.scale * dpr) / pixelWidth,
      ox: (2 * board.offsetX * dpr) / pixelWidth - 1,
      sy: -(2 * board.scale * dpr) / pixelHeight,
      oy: 1 - (2 * board.offsetY * dpr) / pixelHeight,
    };
    if (
      transform === null ||
      transform.sx !== nextTransform.sx ||
      transform.ox !== nextTransform.ox ||
      transform.sy !== nextTransform.sy ||
      transform.oy !== nextTransform.oy
    ) {
      projectedSpritesCache = [null, null];
    }
    transform = nextTransform;
    renderer.resize(pixelWidth, pixelHeight);
    return board;
  };

  /** Passive dock/window resizes refit a canonical Fit (`null`) and preserve
   *  a non-null framed camera's drawn scale and offsets on the new board. The
   *  boardCss dimensions update here synchronously so a second observer batch
   *  before the next frame rebases against the latest size instead of
   *  double-rebasing against stale ones. First mount and zero-fit boxes (e.g.
   *  when HUD insets consume the board height) leave the usable reference
   *  untouched so restoration can still rebase from it. Returns true when a
   *  canonical Fit must repaint now (no camera to publish), including a
   *  usable size restored over a zero-fit draw, so the canvas and the DOM
   *  overlay agree. */
  const rebaseForResize = (
    nextWidth: number,
    nextHeight: number,
    nextLeftInset: number = goalsInsetFor(nextWidth),
  ): boolean => {
    if (!(boardCssWidth > 0 && boardCssHeight > 0)) {
      return false;
    }
    const map = ctx.getState().map;
    // Compare at device-pixel granularity: fractional CSS sizes (e.g. at
    // 110% browser zoom) can oscillate by sub-pixel amounts between observer
    // batches, and a spurious rebase parks a retained camera that turns the
    // Fit button on for a resize the eye cannot see.
    const dpr = globalThis.devicePixelRatio ?? 1;
    if (
      sameDevicePixelSize(
        nextWidth,
        nextHeight,
        boardCssWidth,
        boardCssHeight,
        dpr,
      ) &&
      nextLeftInset === boardLeftInset
    ) {
      // A zero-fit board painted the last observation while this usable
      // reference stayed put; restoring it must repaint now instead of
      // waiting a frame for an unchanged rebase.
      return (
        drawnTargets !== null &&
        !(drawnTargets.transform.scale > 0) &&
        fitScale(
          { width: nextWidth, height: nextHeight, leftInset: nextLeftInset },
          map,
        ) > 0
      );
    }
    if (
      !(
        fitScale(
          { width: nextWidth, height: nextHeight, leftInset: nextLeftInset },
          map,
        ) > 0
      )
    ) {
      return false;
    }
    const rebased = rebaseCameraForResize(
      {
        width: boardCssWidth,
        height: boardCssHeight,
        leftInset: boardLeftInset,
      },
      { width: nextWidth, height: nextHeight, leftInset: nextLeftInset },
      map,
      ctx.getCamera(),
    );
    boardCssWidth = nextWidth;
    boardCssHeight = nextHeight;
    boardLeftInset = nextLeftInset;
    if (rebased !== ctx.getCamera()) {
      ctx.onCameraChange(rebased);
      return rebased === null;
    }
    if (rebased === null) {
      // Canonical Fit refits when the refit is painted: re-pin a live stroke
      // after that paint instead of leaving it on the pre-resize geometry.
      requestDragCameraRepaint?.();
      return true;
    }
    return false;
  };

  const transformVertices = (
    vertices: Float32Array<ArrayBuffer>,
  ): Float32Array<ArrayBuffer> => {
    const t = transform;
    if (t === null || vertices.length === 0) {
      return vertices;
    }
    const out = new Float32Array(vertices.length) as Float32Array<ArrayBuffer>;
    for (let i = 0; i < vertices.length; i += SOLID_VERTEX_FLOATS) {
      out[i] = vertices[i] * t.sx + t.ox;
      out[i + 1] = vertices[i + 1] * t.sy + t.oy;
      out[i + 2] = vertices[i + 2];
      out[i + 3] = vertices[i + 3];
      out[i + 4] = vertices[i + 4];
      out[i + 5] = vertices[i + 5];
    }
    return out;
  };

  /** One projection loop for both instanced kinds: project the origin into
   *  clip space and write the world→clip factors into the row's two trailing
   *  slots (offset 9 for vehicles, offset 12 for sprites);
   *  angle, world-px extents, and color/uv/layer pass through in place. */
  const projectInstances = (
    instances: Float32Array<ArrayBuffer>,
    stride: number,
  ): Float32Array<ArrayBuffer> => {
    const t = transform;
    if (t === null || instances.length === 0) {
      return instances;
    }
    const clipOffset = stride - 2;
    const out = new Float32Array(instances.length) as Float32Array<ArrayBuffer>;
    for (let i = 0; i < instances.length; i += stride) {
      out[i] = instances[i]! * t.sx + t.ox;
      out[i + 1] = instances[i + 1]! * t.sy + t.oy;
      for (let j = 2; j < clipOffset; j += 1) {
        out[i + j] = instances[i + j]!;
      }
      out[i + clipOffset] = t.sx;
      out[i + clipOffset + 1] = t.sy;
    }
    return out;
  };

  const transformInstances = (
    instances: Float32Array<ArrayBuffer>,
  ): Float32Array<ArrayBuffer> =>
    projectInstances(instances, VEHICLE_INSTANCE_FLOATS);

  const transformSpriteInstances = (
    instances: Float32Array<ArrayBuffer>,
    slot: 0 | 1,
  ): Float32Array<ArrayBuffer> => {
    const t = transform;
    if (t === null || instances.length === 0) {
      return instances;
    }
    const cached = projectedSpritesCache[slot];
    if (
      cached !== null &&
      cached.source === instances &&
      cached.sx === t.sx &&
      cached.ox === t.ox &&
      cached.sy === t.sy &&
      cached.oy === t.oy
    ) {
      return cached.projected;
    }
    const projected = projectInstances(instances, SPRITE_INSTANCE_FLOATS);
    projectedSpritesCache[slot] = {
      source: instances,
      sx: t.sx,
      ox: t.ox,
      sy: t.sy,
      oy: t.oy,
      projected,
    };
    return projected;
  };

  /** Assembles the frame's batches from the observed state — the exact input
   *  both drawFrame and captureFrame hand to the renderer. `tileCssPx` is the
   *  drawn frame's on-screen tile size, feeding the grid's discrete band. */
  const buildFrame = (
    nowMs: number,
    tileCssPx: number,
  ): {
    frame: RenderFrame;
    vehicleIds: string[];
    positions: Float32Array<ArrayBuffer>;
    state: GameState;
    revision: number;
  } => {
    const { latest, previous, alpha } = observeState(nowMs);
    const ui = ctx.getUi();
    const revision = ctx.getSceneRevision();
    const gridMode = gridModeForUi(ui, tileCssPx);
    const overlays = buildOverlayRanges(latest, ui);
    const map = latest.map;
    const scene = sceneBatch(latest, revision, gridMode);
    const route = routeBatch(latest, ui, revision);
    // Select mode with a selected bus route hides only the one-way glyphs its
    // own path covers; a held accepted preview additionally hides the arrows
    // of tiles becoming avenues or junctions. Every other state keeps the
    // unfiltered scene arrows.
    const structuralArrows = filteredArrowBatch(
      latest,
      ui,
      revision,
      scene.roadSigns,
    );
    const underground = undergroundBatch(latest, ui, revision);
    const { instances, vehicleIds } = encodeVehicleInstances({
      previous,
      latest,
      ui,
      alpha,
      // Pause or speed 0: every vehicle snaps to its latest cursor.
      paused: latest.paused || latest.speed === 0,
      cssPxPerWorldPx: tileCssPx / tileSize,
      viewport: visibleWorldRect(
        {
          width: boardCssWidth,
          height: boardCssHeight,
          leftInset: boardLeftInset,
        },
        map,
        ctx.getCamera(),
      ),
    });
    const projectedVehicles = transformInstances(instances);
    const solidBatch = (
      role: "structural" | "route" | "dynamic",
      vertices: Float32Array<ArrayBuffer>,
    ) => ({
      role,
      vertices: transformVertices(vertices),
      shapeTriangleCounts: shapeTriangleCountsOf(vertices),
    });
    // The opaque reused-road patch is a ground-level solid drawn before
    // structural sprites.
    const solids = [solidBatch("structural", scene.vertices)];
    if (overlays.underSprites.length > 0) {
      solids.push(solidBatch("dynamic", overlays.underSprites));
    }
    const overSprites = [solidBatch("structural", structuralArrows)];
    if (underground.length > 0) {
      overSprites.push(solidBatch("dynamic", underground));
    }
    overSprites.push(
      solidBatch("dynamic", overlays.underRoutes),
      solidBatch("route", route.vertices),
    );
    return {
      frame: {
        // Structural sprites, signs, optional underground veil/tunnels,
        // overlays, committed routes, markers, draft, vehicles, handles.
        solids,
        sprites: {
          instances: transformSpriteInstances(scene.sprites, 0),
        },
        overSprites,
        markerSprites: {
          instances: transformSpriteInstances(route.sprites, 1),
        },
        overMarkers: [solidBatch("dynamic", overlays.routeDraft)],
        vehicles: [{ instances: projectedVehicles }],
        overVehicles: [solidBatch("dynamic", overlays.overVehicles)],
      },
      vehicleIds,
      positions: instances,
      state: latest,
      revision,
    };
  };

  const recordDrawnTargets = (
    built: ReturnType<typeof buildFrame>,
    board: BoardTransform,
  ): void => {
    const previousTransform = drawnTargets?.transform;
    const transformChanged =
      previousTransform === undefined ||
      previousTransform.scale !== board.scale ||
      previousTransform.offsetX !== board.offsetX ||
      previousTransform.offsetY !== board.offsetY;
    drawnTargets = {
      vehicleIds: built.vehicleIds,
      positions: built.positions,
      state: built.state,
      revision: built.revision,
      transform: board,
    };
    // An explicitly moved camera re-pins a drag here, before the redraw-aware
    // retrack below, so the release cannot actuate an unpainted camera.
    syncDragToDrawnFrame?.(board.scale > 0);
    if (transformChanged) {
      // The world the pointer paths resolve against just moved on screen:
      // re-aim a resting pointer's hover/drag at the tile now under it so it
      // agrees with a click instead of lingering on the previous mapping.
      retrackPointer?.();
    }
  };

  const drawFrame = (nowMs: number): void => {
    if (canvas === null || destroyed) {
      return;
    }
    try {
      const board = syncSize(canvas);
      const built = buildFrame(nowMs, board.scale * tileSize);
      renderer.render(built.frame);
      recordDrawnTargets(built, board);
    } catch (error) {
      running = false;
      cancelPendingFrame();
      ctx.onFatalError(error);
    }
  };

  const captureFrame = (): Promise<CapturedFrame | null> => {
    if (destroyed || canvas === null) {
      return Promise.resolve(null);
    }
    // Same sizing/transform prep as drawFrame so the capture is in the same
    // device-pixel space as the presented canvas.
    const board = syncSize(canvas);
    const built = buildFrame(performance.now(), board.scale * tileSize);
    const captured = renderer.captureFrame(built.frame);
    if (renderer.kind === "canvas2d") {
      // Canvas2D draws directly onto the visible mounted canvas, so update
      // click/pick targets to match what is now on screen.
      recordDrawnTargets(built, board);
    }
    return captured;
  };

  /** Cancel only a queued one-shot repaint; the active animation loop and its
   *  timing stay untouched. The epoch bump also disables a callback already
   *  delivered to the frame queue, where cancelAnimationFrame cannot reach. */
  const cancelPendingDraw = (): void => {
    if (pendingDrawId !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(pendingDrawId);
      }
      drawEpoch += 1;
      pendingDrawId = null;
    }
  };

  const cancelPendingFrame = (): void => {
    if (
      animationFrameId !== null &&
      typeof cancelAnimationFrame === "function"
    ) {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = null;
    }
    cancelPendingDraw();
    // A callback already delivered to the frame queue can still fire after
    // cancellation; the epoch check makes it a no-op.
    drawEpoch += 1;
    lastFrameTime = null;
    // No stale catch-up across pause/stop/remount boundaries.
    accumulatedMs = 0;
    lastTickAdmittedAtMs = null;
  };

  const canAnimate = (): boolean => {
    const state = ctx.getState();
    return running && !state.paused && state.speed !== 0;
  };

  const admitTick = (deltaSeconds: number): void => {
    tickInFlight = true;
    try {
      const result = ctx.onTick(deltaSeconds);
      if (result instanceof Promise) {
        void result
          .catch(() => {})
          .finally(() => {
            tickInFlight = false;
          });
      } else {
        tickInFlight = false;
      }
    } catch {
      tickInFlight = false;
    }
  };

  const syncAnimationLoop = (): void => {
    if (!destroyed && canAnimate()) {
      if (
        animationFrameId === null &&
        typeof requestAnimationFrame === "function"
      ) {
        animationFrameId = requestAnimationFrame(frame);
      }

      return;
    }

    cancelPendingFrame();
  };

  const render = (): void => {
    if (destroyed || canvas === null) {
      return;
    }
    // While an active rAF owns display it draws the latest state next frame;
    // drawing here too would double-render around every accepted tick. The
    // same applies to explicit repaints: callers can fire many per frame
    // (a pointermove commit each), so they coalesce into one frame-scheduled
    // draw instead of blocking input handling on a full frame build+submit.
    if (animationFrameId !== null || pendingDrawId !== null) {
      return;
    }
    if (typeof requestAnimationFrame !== "function") {
      drawFrame(performance.now());
      return;
    }
    const epoch = drawEpoch;
    pendingDrawId = requestAnimationFrame((timestamp) => {
      pendingDrawId = null;
      if (epoch !== drawEpoch || canvas === null || animationFrameId !== null) {
        return;
      }
      drawFrame(timestamp);
    });
  };

  const frame = (timestamp: number): void => {
    animationFrameId = null;

    if (!running) {
      return;
    }

    const previousTimestamp = lastFrameTime ?? timestamp;
    lastFrameTime = timestamp;
    accumulatedMs += Math.min(
      Math.max(0, timestamp - previousTimestamp),
      MAX_FRAME_DELTA_MS,
    );

    if (
      accumulatedMs >= TICK_INTERVAL_MS &&
      !tickInFlight &&
      (lastTickAdmittedAtMs === null ||
        timestamp - lastTickAdmittedAtMs >= TICK_INTERVAL_MS)
    ) {
      const submittedMs = Math.min(accumulatedMs, MAX_FRAME_DELTA_MS);
      accumulatedMs -= submittedMs;
      lastTickAdmittedAtMs = timestamp;
      admitTick(submittedMs / 1000);
    }

    drawFrame(timestamp);
    syncAnimationLoop();
  };

  const start = (): void => {
    if (destroyed || running) {
      return;
    }

    running = true;
    lastFrameTime = null;
    // Sync before render: on a paused start the sync pass must not cancel
    // the repaint render() schedules; while running, render() coalesces
    // into the loop's rAF.
    syncAnimationLoop();
    render();
  };

  const stop = (): void => {
    running = false;
    lastFrameTime = null;
    syncAnimationLoop();
  };

  const cameraForAction = (action: CameraAction): Camera | null | undefined => {
    if (!(boardCssWidth > 0 && boardCssHeight > 0)) {
      return undefined;
    }
    return applyCameraAction(
      {
        width: boardCssWidth,
        height: boardCssHeight,
        leftInset: boardLeftInset,
      },
      ctx.getState().map,
      ctx.getCamera(),
      action,
    );
  };

  const adjustCamera = (action: CameraAction): void => {
    const next = cameraForAction(action);
    if (next === undefined) {
      return;
    }
    requestDragCameraRepaint?.();
    ctx.onCameraChange(next);
    retrackPointer?.();
  };

  const isInspectorAnchorVisible = (point: Point): boolean => {
    const rect = surfaceHost?.getBoundingClientRect();
    if (rect === undefined || !(rect.width > 0) || !(rect.height > 0)) {
      return false;
    }
    // The goals card is a DOM sibling of the board surface; measure its real
    // box so only the card itself hides an anchor, not the whole left column.
    let occluder: InspectorOccluder | undefined;
    const goalsCard = surfaceHost
      ?.closest(".game-stage")
      ?.querySelector<HTMLElement>('[data-testid="goals-card"]');
    if (goalsCard !== null && goalsCard !== undefined) {
      const cardRect = goalsCard.getBoundingClientRect();
      if (cardRect.width > 0 && cardRect.height > 0) {
        occluder = {
          left: cardRect.left - rect.left,
          top: cardRect.top - rect.top,
          width: cardRect.width,
          height: cardRect.height,
        };
      }
    }
    return inspectorAnchorVisible({
      stage: {
        width: rect.width,
        height: rect.height,
        leftInset: goalsInsetFor(rect.width),
      },
      tile: point,
      map: ctx.getState().map,
      camera: ctx.getCamera(),
      occluder,
    });
  };

  const mount = (host: HTMLElement): (() => void) => {
    if (destroyed) {
      return () => {};
    }
    // Same host with an existing canvas: just refresh, reuse the live
    // detach. Returning this invocation's `detach` would hand back a cleanup
    // whose handler bindings were never initialized (the function returns
    // before their declarations run) — calling it throws and leaves the
    // canvas and listeners attached.
    if (surfaceHost === host && canvas !== null && activeDetach !== null) {
      render();
      return activeDetach;
    }

    // Different host (or first mount): detach any prior mount so its event
    // listeners, ResizeObserver, and window listener don't leak. GPU
    // resources survive every unmount and re-mount; only terminal destroy()
    // (runtime dispose or fatal failure) destroys them.
    activeDetach?.();
    activeDetach = null;

    const nextCanvas = document.createElement("canvas");
    nextCanvas.dataset.runtimeCanvas = "true";
    nextCanvas.dataset.renderer = renderer.kind;
    nextCanvas.style.width = "100%";
    nextCanvas.style.height = "100%";
    nextCanvas.style.display = "block";
    // Configure before touching mount state so a context failure leaves the
    // prior mount intact and the error surfaces synchronously to the caller.
    renderer.configure(nextCanvas);

    surfaceHost = host;
    host.innerHTML = "";
    canvas = nextCanvas;
    host.appendChild(canvas);
    // Draws are frame-scheduled, but pointer mapping scales client
    // coordinates by the backing store: size it now so a pointer event
    // landing before the first frame still maps to the right tile.
    syncSize(nextCanvas);

    // Map panning: middle-button or Space + left drag pans immediately under
    // every tool; with a click tool a plain left drag pans once it travels
    // past PAN_THRESHOLD_PX, and the click that follows is swallowed.
    let pan: {
      pointerId: number;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      moved: boolean;
    } | null = null;
    let dragPointerId: number | null = null;
    // A drag starts pinned to the geometry it began in: a passive resize or
    // scene flip mid-stroke must not re-anchor the remaining moves/release.
    // Explicit camera input re-pins it only after the new frame is painted;
    // until then the still-visible prior geometry remains authoritative.
    let dragMapping: ReturnType<typeof pointerMapping> | null = null;
    let dragCameraRepaintPin: ReturnType<typeof pointerMapping> | null = null;
    let suppressClick = false;
    // Click tools commit on release, so a Build shortcut must not turn the
    // held press into a different armed item's placement click.
    let pressBuildItemId: string | null | undefined;
    let spaceHeld = false;
    // Armed on the first eligible Space keydown and consumed by any canvas
    // pointerdown (a Space+pointer press is a pan, never a tap-to-pause);
    // keyup toggles pause once iff it is still armed.
    let spaceTap = false;
    let lastPointer: { clientX: number; clientY: number } | null = null;

    const boardRect = (): DOMRect => nextCanvas.getBoundingClientRect();

    // After a resize observation the board size is already updated: a
    // canonical Fit refit is painted synchronously in that callback, and a
    // framed camera is rebased to preserve its drawn pixels. Use the updated
    // size for zoom/pan math so wheel and drag gestures stay anchored.
    const cameraBoardSize = (rect: DOMRect): BoardSize =>
      boardCssWidth > 0 && boardCssHeight > 0
        ? {
            width: boardCssWidth,
            height: boardCssHeight,
            leftInset: boardLeftInset,
          }
        : boardSizeFor(rect.width, rect.height);

    /** The one position mapping every pointer path shares: the last drawn
     *  frame's transform and map while the drawn scene revision is current
     *  (a pointer actuates what is on screen), else the live state+camera —
     *  e.g. just after a city load, before the new scene's first frame. */
    const pointerMapping = (): {
      rect: DOMRect;
      transform: BoardTransform;
      map: GameMap;
    } => {
      if (
        drawnTargets !== null &&
        drawnTargets.revision === ctx.getSceneRevision()
      ) {
        return {
          rect: boardRect(),
          transform: drawnTargets.transform,
          map: drawnTargets.state.map,
        };
      }
      const liveState = ctx.getState();
      const rect = boardRect();
      return {
        rect,
        transform: getBoardTransform(
          boardSizeFor(rect.width, rect.height),
          liveState.map,
          ctx.getCamera(),
        ),
        map: liveState.map,
      };
    };

    /** Client position → {world, tile} under the shared pointer mapping;
     *  null when the position maps outside the board or the map. */
    const pointerTarget = (
      clientX: number,
      clientY: number,
      mapping: ReturnType<typeof pointerMapping> = pointerMapping(),
    ): { world: Point; tile: Point } | null =>
      canvasToWorld(
        nextCanvas,
        clientX,
        clientY,
        mapping.map,
        mapping.transform,
        mapping.rect,
      );

    const beginPan = (event: PointerEvent, moved: boolean): void => {
      pan = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        moved,
      };
      if (moved) {
        capturePointer(event.pointerId);
        nextCanvas.style.cursor = "grabbing";
      }
    };

    const endPan = (pointerId: number): void => {
      if (pan?.moved === true) {
        releasePointer(pointerId);
      }
      pan = null;
      nextCanvas.style.cursor = spaceHeld ? "grab" : "";
    };

    // Aim the pointer at the tile now under it, after a move or after the
    // camera moved beneath it. A live drag tracks its own `current`; otherwise
    // the hover tile (badge / building preview / hover highlight) follows.
    const trackPointer = (clientX: number, clientY: number): void => {
      lastPointer = { clientX, clientY };
      const dragging = ctx.getUi().drag !== null;
      const point =
        pointerTarget(
          clientX,
          clientY,
          dragging ? (dragMapping ?? undefined) : undefined,
        )?.tile ?? null;
      if (dragging) {
        ctx.onDragCurrent(point);
      } else {
        ctx.onHoverTile(point);
      }
    };

    // A held press, pan, or drag is driven by a pointer with a button down.
    // Zero-button events cannot advance that held gesture, and in headed
    // automation they can come from the real OS cursor sharing the synthetic
    // mouse pointerId. Ignore passive zero-button events rather than steering
    // or finishing early; explicit button releases remain deliberate.
    const foreignDuringGesture = (event: MouseEvent): boolean =>
      event.buttons === 0 && (pan !== null || ctx.getUi().drag !== null);

    const requestDragRepaint = (): void => {
      if (ctx.getUi().drag !== null && dragMapping !== null) {
        dragCameraRepaintPin = dragMapping;
      }
    };

    const handleWheel = (event: WheelEvent): void => {
      event.preventDefault();
      // Pinch can arrive as ctrl+wheel with zero buttons; unlike a foreign
      // pointer move, it is deliberate camera input even while a drag is held.
      if (
        event.deltaY === 0 ||
        (!event.ctrlKey && foreignDuringGesture(event))
      ) {
        return;
      }
      const rect = boardRect();
      const board = cameraBoardSize(rect);
      // deltaMode: 0 pixels, 1 lines, 2 pages (one board height).
      const pixels =
        event.deltaMode === 2
          ? event.deltaY * board.height
          : event.deltaMode === 1
            ? event.deltaY * 16
            : event.deltaY;
      const factor = Math.exp(
        -pixels * (event.ctrlKey ? PINCH_ZOOM_PER_PX : WHEEL_ZOOM_PER_PX),
      );
      requestDragRepaint();
      ctx.onCameraChange(
        zoomCameraAt(board, ctx.getState().map, ctx.getCamera(), factor, {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        }),
      );
      // Wheel zoom is deliberate navigation, unlike a passive resize or scene
      // flip: once its repaint lands, the rest of a live stroke resolves in
      // the zoomed frame the player sees. Keep the old pin until that paint;
      // a scene revision can otherwise make an immediate release actuate the
      // unpainted camera instead of the pixels still on screen.
      trackPointer(event.clientX, event.clientY);
    };

    const handleMouseDown = (event: MouseEvent): void => {
      // Stop middle-button autoscroll; the middle button pans the map.
      if (event.button === 1) {
        event.preventDefault();
      }
    };

    // Space pans/pauses only when the map has focus (body or .board, as in
    // App.svelte's isMapKeyTarget for arrows); elsewhere it belongs to the
    // focused control — including scrollable regions like the feedback
    // panel, which must keep their Space scroll.
    const isSpaceTarget = (target: EventTarget | null): boolean => {
      const onMap =
        target === document.body ||
        target === document.documentElement ||
        (target instanceof Element && target.closest(".board") !== null);
      return (
        onMap &&
        (!(target instanceof Element) ||
          target.closest(
            "input, textarea, select, button, a[href], [contenteditable='true']",
          ) === null)
      );
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== " " || !isSpaceTarget(event.target)) {
        return;
      }
      // A field editor's composing pass, a modifier chord, or a keydown some
      // other consumer already handled is not the pan modifier.
      if (
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.defaultPrevented
      ) {
        return;
      }
      // Hold Space to pan with the left button; keep every eligible keydown,
      // including auto-repeats, from scrolling before any repeat check.
      event.preventDefault();
      if (!spaceHeld) {
        // A repeat-only press (Space still held across a blur) resumes
        // panning but is not a fresh tap, so it must not arm pause.
        spaceHeld = true;
        spaceTap = !event.repeat;
        if (pan === null) nextCanvas.style.cursor = "grab";
      }
    };

    const handleKeyUp = (event: KeyboardEvent): void => {
      if (event.key === " ") {
        const tap = spaceTap;
        spaceHeld = false;
        spaceTap = false;
        if (pan === null) nextCanvas.style.cursor = "";
        // Reuse the focus predicate so a release on a focused native button
        // or field stays that control's keystroke, not a pause toggle.
        if (tap && isSpaceTarget(event.target)) {
          ctx.onTogglePause();
        }
      }
    };

    const handleWindowBlur = (): void => {
      spaceHeld = false;
      spaceTap = false;
      if (pan !== null) {
        endPan(pan.pointerId);
      }
      // Focus loss interrupts the gesture; it is not a deliberate release, so
      // the previewed stroke must not apply (a half-drawn demolish box would
      // remove everything under it on Alt-Tab). Cancel the drag and still
      // drop capture so nothing stays armed while the window is unfocused.
      if (ctx.getUi().drag !== null) {
        ctx.onDragCancel();
      }
      if (dragPointerId !== null) {
        releasePointer(dragPointerId);
        dragPointerId = null;
        // The press may still be held across the blur; its release must not
        // become a click for whatever tool is armed on return.
        suppressClick = true;
      }
      dragMapping = null;
      if (pan === null) nextCanvas.style.cursor = "";
    };

    const handleClick = (event: MouseEvent): void => {
      const startedBuildItemId = pressBuildItemId;
      pressBuildItemId = undefined;
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      const ui = ctx.getUi();
      if (DRAG_TOOLS.has(ui.activeTool)) {
        return; // drag tools are driven by pointerdown/up below.
      }
      if (
        startedBuildItemId !== undefined &&
        startedBuildItemId !== (activeBuildItem(ui)?.id ?? null)
      ) {
        return;
      }

      const target = pointerTarget(event.clientX, event.clientY);
      if (target === null) {
        return;
      }
      // Pick candidates exist only while the drawn frame's scene revision is
      // current — a click just after a city load maps onto the live world but
      // carries no stale samples — and only while the Select tool can consume
      // them (the same Select-mode gate handleTileClick applies).
      const drawn =
        drawnTargets !== null &&
        drawnTargets.revision === ctx.getSceneRevision()
          ? drawnTargets
          : null;
      ctx.onTileClick(
        target.tile,
        isSelectMode(ui)
          ? pickMapTarget(drawn, target.world, target.tile)
          : null,
      );
    };

    const handleContextMenu = (event: MouseEvent): void => {
      if (ctx.onRouteDraftContextMenu()) {
        event.preventDefault();
        return;
      }
      if (pan !== null) {
        endPan(pan.pointerId);
      }
      // The OS menu stealing the pointer mid-gesture is involuntary too:
      // cancel the stroke instead of committing whatever it happens to cover.
      if (ctx.getUi().drag !== null) {
        ctx.onDragCancel();
      }
      if (dragPointerId !== null) {
        releasePointer(dragPointerId);
        dragPointerId = null;
        // Same as blur: the interrupted press can still release on-canvas.
        suppressClick = true;
      }
      dragMapping = null;
    };

    const handlePointerMove = (event: PointerEvent): void => {
      if (foreignDuringGesture(event)) {
        return;
      }
      // Chorded mouse buttons report an intermediate primary release as a
      // pointermove while another button remains held; that is the drag's
      // release even though pointerup waits for the final button. When the
      // runtime drag was already abandoned mid-press, reclaim the orphaned
      // ownership now — before the pan branch can consume the move — so the
      // click Chromium synthesizes next cannot actuate the newly armed tool.
      if (
        event.pointerType === "mouse" &&
        event.button === 0 &&
        event.buttons !== 0 &&
        (event.buttons & 1) === 0
      ) {
        releaseOrphanedDragPointer(event.pointerId);
      }
      if (pan !== null && event.pointerId === pan.pointerId) {
        if (!pan.moved) {
          const travel = Math.hypot(
            event.clientX - pan.startX,
            event.clientY - pan.startY,
          );
          if (travel < PAN_THRESHOLD_PX) {
            return;
          }
          pan.moved = true;
          capturePointer(event.pointerId);
          nextCanvas.style.cursor = "grabbing";
        }
        const dx = event.clientX - pan.lastX;
        const dy = event.clientY - pan.lastY;
        pan.lastX = event.clientX;
        pan.lastY = event.clientY;
        ctx.onCameraChange(
          panCamera(
            cameraBoardSize(boardRect()),
            ctx.getState().map,
            ctx.getCamera(),
            dx,
            dy,
          ),
        );
        // A clamped camera stops the map while the cursor keeps moving.
        trackPointer(event.clientX, event.clientY);
        return;
      }
      if (dragPointerId !== null && event.pointerId !== dragPointerId) {
        return;
      }
      // Chorded mouse buttons report an intermediate primary release as a
      // pointermove while another button remains held; that is the drag's
      // release even though pointerup waits for the final button.
      if (
        ctx.getUi().drag !== null &&
        event.pointerType === "mouse" &&
        event.button === 0 &&
        event.buttons !== 0 &&
        (event.buttons & 1) === 0
      ) {
        finishDrag(event);
        return;
      }
      trackPointer(event.clientX, event.clientY);
    };

    const capturePointer = (pointerId: number): void => {
      // Capture so a release a pixel past the board edge still commits instead
      // of firing pointerleave -> cancelDrag (which would discard the road).
      if (typeof nextCanvas.setPointerCapture === "function") {
        try {
          nextCanvas.setPointerCapture(pointerId);
        } catch {
          // Some engines throw if the pointer is already inactive; a missed
          // capture only falls back to the pre-capture behavior, so ignore.
        }
      }
    };

    const releasePointer = (pointerId: number): void => {
      if (
        typeof nextCanvas.hasPointerCapture === "function" &&
        typeof nextCanvas.releasePointerCapture === "function" &&
        nextCanvas.hasPointerCapture(pointerId)
      ) {
        nextCanvas.releasePointerCapture(pointerId);
      }
    };

    /** Reclaim drag-pointer ownership whose runtime drag is already gone — a
     *  tool switch, Escape, or cancel cleared `ui.drag` while the press was
     *  still held. The press's tail click (release or chorded primary
     *  release) must never actuate the tool armed after the drag began, so
     *  the one-shot click suppression is armed here too. Returns true when
     *  `pointerId` owned the orphaned drag. */
    const releaseOrphanedDragPointer = (pointerId: number): boolean => {
      if (
        dragPointerId === null ||
        pointerId !== dragPointerId ||
        ctx.getUi().drag !== null
      ) {
        return false;
      }
      // A chorded middle-button press can share this pointerId — it began a
      // pan during the orphan window — and that gesture owns the capture
      // until its own release, so only drop capture when nothing else holds
      // the pointer.
      if (pan?.pointerId !== pointerId) {
        releasePointer(pointerId);
      }
      dragPointerId = null;
      dragMapping = null;
      suppressClick = true;
      return true;
    };

    const handlePointerDown = (event: PointerEvent): void => {
      // Space + pointer is a pan gesture, not a tap-to-pause: consume the
      // armed tap even for a press that never moves.
      if (spaceHeld) {
        spaceTap = false;
      }
      suppressClick = false;
      // Capture every primary press before the tool branches: a drag-tool
      // press outside the map starts no drag to reclaim, so only the captured
      // item can still tell that the release click belongs to a new tool.
      if (event.button === 0) {
        pressBuildItemId = activeBuildItem(ctx.getUi())?.id ?? null;
      }
      const dragTool = DRAG_TOOLS.has(ctx.getUi().activeTool);
      if (
        ctx.getUi().drag === null &&
        (event.button === 1 || (event.button === 0 && spaceHeld))
      ) {
        event.preventDefault();
        beginPan(event, true);
        return;
      }
      if (event.button === 0 && !dragTool && ctx.getUi().drag === null) {
        beginPan(event, false);
        return;
      }
      // Only the primary (left) button initiates a drag, and only while no
      // gesture is live: a second pointer down must not restart or steal the
      // stroke the first pointer still owns (two-finger contact).
      if (event.button !== 0 || !dragTool || ctx.getUi().drag !== null) {
        return;
      }
      const mapping = pointerMapping();
      const point =
        pointerTarget(event.clientX, event.clientY, mapping)?.tile ?? null;
      if (point === null) {
        return;
      }
      const dragStarted = ctx.onDragStart(point);
      if (dragStarted) {
        dragPointerId = event.pointerId;
        dragMapping = mapping;
        capturePointer(event.pointerId);
      }
    };

    const finishDrag = (event: PointerEvent): void => {
      const point =
        pointerTarget(event.clientX, event.clientY, dragMapping ?? undefined)
          ?.tile ?? null;
      // Snap the gesture to the release tile before committing, so a release on
      // a different tile than the last move builds to where the user let go.
      ctx.onDragCurrent(point);
      ctx.onDragCommit();
      releasePointer(event.pointerId);
      dragPointerId = null;
      dragMapping = null;
    };

    const handlePointerUp = (event: PointerEvent): void => {
      if (pan !== null && event.pointerId === pan.pointerId) {
        // A pan that moved swallows the click that follows this release; a
        // press that never moved is an ordinary click.
        suppressClick = pan.moved;
        endPan(event.pointerId);
        // A chorded drag press can share this pointer (a middle-button press
        // during the orphan window); its ownership ends with this release.
        releaseOrphanedDragPointer(event.pointerId);
        return;
      }
      // The runtime drag can be cleared while its pointer is still held — a
      // Build group hotkey or dock pick switches tools mid-stroke and
      // nextToolUiState drops `drag`. That release owns nothing to commit,
      // but it must not become a click for the newly armed tool either: the
      // press began as a drag stroke, not a placement click.
      if (releaseOrphanedDragPointer(event.pointerId)) {
        return;
      }
      // Only the primary button commits; a stray right/middle release mid-drag
      // must not place the road early.
      if (ctx.getUi().drag === null || event.button !== 0) {
        return;
      }
      if (dragPointerId !== null && event.pointerId !== dragPointerId) {
        return;
      }
      finishDrag(event);
    };

    const handlePointerLeave = (event: PointerEvent): void => {
      if (foreignDuringGesture(event)) {
        return;
      }
      lastPointer = null;
      if (pan !== null) {
        // A captured pan keeps tracking past the edge; an uncaptured press
        // that leaves never became a pan.
        if (!pan.moved) pan = null;
        ctx.onHoverTile(null);
        return;
      }
      // With pointer capture active the browser suppresses leave mid-drag, so
      // reaching here mid-drag means the engine lacks or lost capture. The
      // stroke was already previewed, so commit it at its last tracked tile
      // rather than discarding the gesture.
      if (ctx.getUi().drag !== null) {
        if (dragPointerId === null || event.pointerId === dragPointerId) {
          ctx.onDragCommit();
          if (dragPointerId !== null) {
            releasePointer(dragPointerId);
            dragPointerId = null;
          }
          dragMapping = null;
          // The press is still held: whatever release it ends in must not
          // turn into a click for a tool armed after this commit.
          suppressClick = true;
        }
      } else {
        // Orphaned drag pointer (runtime drag cleared mid-press) leaving
        // without capture: reclaim ownership without committing a stroke;
        // the helper keeps the press's release click suppressed.
        releaseOrphanedDragPointer(event.pointerId);
      }
      ctx.onHoverTile(null);
    };

    const handlePointerCancel = (event: PointerEvent): void => {
      lastPointer = null;
      if (pan !== null && event.pointerId === pan.pointerId) {
        endPan(event.pointerId);
        releaseOrphanedDragPointer(event.pointerId);
        return;
      }
      // pointercancel means the browser interrupted the stream (window focus
      // loss, OS-level steal) — it still fires under pointer capture and is
      // not a deliberate abort. A mouse stroke was fully previewed, so commit
      // it; touch/pen cancels can be a genuine UA gesture takeover, so those
      // still abort the drag.
      if (ctx.getUi().drag !== null) {
        if (dragPointerId === null || event.pointerId === dragPointerId) {
          if (event.pointerType === "mouse") {
            // Commit at the last tracked tile rather than pointercancel's
            // coordinates — browsers can dispatch pointercancel at (0, 0),
            // which would stretch a stroke or demolish box to the corner.
            ctx.onDragCommit();
          } else {
            ctx.onDragCancel();
          }
          if (dragPointerId !== null) {
            releasePointer(dragPointerId);
            dragPointerId = null;
          }
          dragMapping = null;
        }
      }
      // pointercancel ends the stream — no pointerup follows to reclaim an
      // orphaned drag pointer (runtime drag cleared mid-press), so drop its
      // ownership here or it would gate every later pointer's moves.
      releaseOrphanedDragPointer(event.pointerId);
      ctx.onHoverTile(null);
      releasePointer(event.pointerId);
    };

    const applyObservedResize = (
      nextWidth: number,
      nextHeight: number,
    ): void => {
      const dpr = globalThis.devicePixelRatio ?? 1;
      const sameAsBoard =
        boardCssWidth > 0 &&
        boardCssHeight > 0 &&
        sameDevicePixelSize(
          nextWidth,
          nextHeight,
          boardCssWidth,
          boardCssHeight,
          dpr,
        );
      observedCssWidth = sameAsBoard ? boardCssWidth : nextWidth;
      observedCssHeight = sameAsBoard ? boardCssHeight : nextHeight;
      hasObservedSize = true;
      const fitRefit = rebaseForResize(observedCssWidth, observedCssHeight);
      // Canonical Fit has no camera to publish, so paint the refit in this
      // callback: the canvas then refits in the same frame as the DOM card
      // and map labels instead of moving under them on the next frame. A
      // framed rebase keeps the drawn pixels, so its coalesced draw can wait.
      if (fitRefit) {
        // This paint replaces a queued one-shot; a draw requested after it
        // (new hover or drag state) still schedules normally.
        cancelPendingDraw();
        drawFrame(performance.now());
      } else {
        render();
      }
    };

    const handleResize = (): void => {
      // Window resize is a fallback when ResizeObserver is missing; with an
      // observer the size cache updates from contentRect without layout
      // thrash. `applyCanvasPixelSize` pins the canvas to fixed pixel
      // dimensions after the first paint, so read the board host's content
      // box on every resize to keep the backing store, board transform, and
      // pointer mapping in sync. A hidden host reports a 0×0 box: reject it
      // like the observer branch does, so the last positive size reference
      // survives until restoration and can still rebase the map.
      if (surfaceHost !== null) {
        const rect = surfaceHost.getBoundingClientRect();
        if (!(rect.width > 0 && rect.height > 0)) {
          return;
        }
        applyObservedResize(rect.width, rect.height);
        return;
      }
      if (!(observedCssWidth > 0 && observedCssHeight > 0)) {
        return;
      }
      rebaseForResize(observedCssWidth, observedCssHeight);
      render();
    };

    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver((entries) => {
        // A batch can carry several box changes; only the newest observation
        // describes the current host size.
        const entry = entries[entries.length - 1];
        if (
          entry === undefined ||
          entry.contentRect.width <= 0 ||
          entry.contentRect.height <= 0
        ) {
          return;
        }
        applyObservedResize(entry.contentRect.width, entry.contentRect.height);
      });
      // Observe the board host, not the canvas: `applyCanvasPixelSize`
      // converts the canvas's `100%` CSS size to fixed pixel dimensions on
      // the first render, so the canvas's own content box stops tracking the
      // host afterwards. The host's content box follows the layout.
      resizeObserver.observe(host);
    } else {
      // Seed once so the first paint still gets a correct backing store.
      const rect = canvas.getBoundingClientRect();
      observedCssWidth = rect.width;
      observedCssHeight = rect.height;
      hasObservedSize = true;
      globalThis.window?.addEventListener("resize", handleResize);
    }

    canvas.addEventListener("click", handleClick);
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    canvas.addEventListener("mousedown", handleMouseDown);
    globalThis.window?.addEventListener("keydown", handleKeyDown);
    globalThis.window?.addEventListener("keyup", handleKeyUp);
    globalThis.window?.addEventListener("blur", handleWindowBlur);
    canvas.addEventListener("contextmenu", handleContextMenu);
    canvas.addEventListener("pointermove", handlePointerMove);
    canvas.addEventListener("pointerdown", handlePointerDown);
    canvas.addEventListener("pointerup", handlePointerUp);
    canvas.addEventListener("pointerleave", handlePointerLeave);
    canvas.addEventListener("pointercancel", handlePointerCancel);
    // Prior detach cancels any pending rAF while leaving `running` true.
    // Reschedule so a remount of an already-started host keeps ticking.
    // Sync before render so the repaint coalesces into a live loop's rAF.
    syncAnimationLoop();
    render();

    function detach(): void {
      if (surfaceHost !== host || canvas === null) {
        return;
      }

      // Cancel any pending frame so unmount cannot leave a dangling rAF that
      // touches a detached canvas (contract: teardown is self-contained even
      // when the controller remains marked running until an explicit stop()).
      cancelPendingFrame();
      renderer.unconfigure();

      // Clear interaction state so a remount does not inherit a live drag or
      // hover from the destroyed canvas.
      if (ctx.getUi().drag !== null) {
        ctx.onDragCancel();
      }
      ctx.onHoverTile(null);

      resizeObserver?.disconnect();
      resizeObserver = null;
      hasObservedSize = false;
      observedCssWidth = 0;
      observedCssHeight = 0;
      // A newly mounted city must not rebase its fresh camera against the
      // previous city's rendered size.
      boardCssWidth = 0;
      boardCssHeight = 0;
      boardLeftInset = 0;

      canvas.removeEventListener("click", handleClick);
      canvas.removeEventListener("wheel", handleWheel);
      canvas.removeEventListener("mousedown", handleMouseDown);
      globalThis.window?.removeEventListener("keydown", handleKeyDown);
      globalThis.window?.removeEventListener("keyup", handleKeyUp);
      globalThis.window?.removeEventListener("blur", handleWindowBlur);
      canvas.removeEventListener("contextmenu", handleContextMenu);
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointerup", handlePointerUp);
      canvas.removeEventListener("pointerleave", handlePointerLeave);
      canvas.removeEventListener("pointercancel", handlePointerCancel);
      globalThis.window?.removeEventListener("resize", handleResize);
      host.innerHTML = "";
      canvas = null;
      surfaceHost = null;
      activeDetach = null;
      retrackPointer = null;
      syncDragToDrawnFrame = null;
      requestDragCameraRepaint = null;
      drawnTargets = null;
    }

    retrackPointer = () => {
      if (lastPointer !== null) {
        trackPointer(lastPointer.clientX, lastPointer.clientY);
      }
    };
    requestDragCameraRepaint = requestDragRepaint;
    syncDragToDrawnFrame = (transformUsable) => {
      if (!transformUsable || dragCameraRepaintPin === null) {
        return;
      }
      const unpaintedPin = dragCameraRepaintPin;
      dragCameraRepaintPin = null;
      // Compare with the stroke's visible geometry, not the previous recorded
      // frame: a zero-fit frame in between must not make an unchanged transform
      // look like navigation.
      const paintedMapping = pointerMapping();
      if (
        paintedMapping.transform.scale === unpaintedPin.transform.scale &&
        paintedMapping.transform.offsetX === unpaintedPin.transform.offsetX &&
        paintedMapping.transform.offsetY === unpaintedPin.transform.offsetY
      ) {
        return;
      }
      // drawnTargets has just been replaced with this painted frame. Re-pin
      // only the same stroke that asked for the camera remap; a finished stroke
      // or a newly started one must not inherit the earlier one-shot rebase.
      if (ctx.getUi().drag !== null && dragMapping === unpaintedPin) {
        dragMapping = paintedMapping;
      }
    };
    activeDetach = detach;
    return detach;
  };

  return {
    mount,
    render,
    start,
    stop,
    syncAnimationLoop,
    isRunning: () => running,
    cameraForAction,
    adjustCamera,
    isInspectorAnchorVisible,
    captureFrame,
    destroy,
  };
}

/**
 * One-shot startup WebGPU capability probe (HPA-1144): checks `navigator.gpu`,
 * requests the "webgpu" context on a disposable 16×16 canvas (so requesting
 * WebGPU cannot poison the real gameplay canvas's 2D mode), then the adapter,
 * device and preferred format, confirms the device is not already lost, and
 * inside a validation error scope configures the probe context, acquires the
 * current texture, submits one clear pass, checks the error scope and
 * `device.lost`, and unconfigures the probe context so swapchain/surface-setup
 * failures surface before the first frame. Returns the acquired device and
 * format, or null on any capability failure — with any acquired device already
 * destroyed. Deliberately narrow: sprite-asset, atlas-upload and pipeline
 * errors stay fatal outside this probe.
 */
async function probeWebGpuCapability(): Promise<{
  device: GPUDevice;
  format: GPUTextureFormat;
} | null> {
  let device: GPUDevice | null = null;
  const isDeviceLost = async (candidate: GPUDevice): Promise<boolean> =>
    (await Promise.race([candidate.lost, Promise.resolve(null)])) !== null;
  try {
    if (navigator.gpu === undefined) {
      return null;
    }
    const probeCanvas = document.createElement("canvas");
    probeCanvas.width = 16;
    probeCanvas.height = 16;
    const probeContext = probeCanvas.getContext("webgpu");
    if (probeContext === null) {
      return null;
    }
    const adapter = await navigator.gpu.requestAdapter();
    if (adapter === null) {
      return null;
    }
    device = await adapter.requestDevice();
    if (await isDeviceLost(device)) {
      device.destroy();
      return null;
    }
    const format = navigator.gpu.getPreferredCanvasFormat();
    device.pushErrorScope("validation");
    probeContext.configure({ device, format, alphaMode: "opaque" });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: probeContext.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.end();
    device.queue.submit([encoder.finish()]);
    const validationError = await device.popErrorScope();
    if (validationError !== null || (await isDeviceLost(device))) {
      device.destroy();
      return null;
    }
    probeContext.unconfigure();
    return { device, format };
  } catch {
    // Capability/setup failure: release the device the probe acquired (if
    // any) and let the caller select the Canvas2D fallback.
    device?.destroy();
    return null;
  }
}

/**
 * Production host factory. Decodes the shipped sprites first, outside the
 * fallback catch, so a bad asset stays fatal. Renderer selection then runs
 * once: a WebGPU capability/setup failure (absent API/context, rejected
 * adapter/device/format, failed probe configure/unconfigure) destroys any
 * acquired device and constructs the Canvas2D fallback; atlas upload and
 * GPU renderer/pipeline construction stay fatal and clean up the texture
 * and device they no longer hand out. There is no second fallback — a null
 * 2D context at mount reports a clear fatal error. Device creation happens
 * before returning so the runtime's public
 * `mountCanvas(host): () => void` contract stays synchronous.
 */
export async function createGameHost(ctx: GameHostContext): Promise<GameHost> {
  const spriteImages = await loadSpriteImages();
  const capability = await probeWebGpuCapability();
  if (capability === null) {
    return createGameHostWithRenderer(
      ctx,
      createCanvas2dRenderer(spriteImages),
    );
  }
  const { device, format } = capability;
  let spriteTexture: GPUTexture | null = null;
  try {
    spriteTexture = createSpriteAtlasTexture(device, spriteImages);
    const renderer = createWebGpuRenderer(device, format, spriteTexture);
    return createGameHostWithRenderer(ctx, renderer, device);
  } catch (error) {
    // Fatal GPU setup, never a capability failure: destroy the handed-over
    // atlas texture (the uploader already cleaned its own partial texture
    // when it threw) and the acquired device before rethrowing.
    spriteTexture?.destroy();
    device.destroy();
    throw error;
  }
}
