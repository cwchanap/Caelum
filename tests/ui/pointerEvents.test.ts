import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { samePoint, type GameMap, type Point } from "../../src/domain/types";
import type {
  GameBackend,
  GameIntent,
  RustGameSnapshot,
} from "../../src/runtime/backend/types";
import { createGameRuntime } from "../../src/runtime/createGameRuntime";
import { createJsdomGameHost } from "../helpers/gameHost";
import type { RuntimeController } from "../../src/runtime/types";
import {
  BOARD_FRAME_OUTSET_PX,
  HUD_INSET,
  tileSize,
} from "../../src/render/boardTransform";
import { createTestGameState } from "../helpers/gameState";
import {
  createPresentationUpdate,
  createRustSnapshot,
  previewBackendStubs,
} from "../fixtures/rustSnapshot";

// jsdom ships no PointerEvent and no Pointer Capture API. The runtime guards
// those, but to exercise the real pointer -> commit wiring we stub them here
// so a genuine PointerEvent flows through mountCanvas's listeners.

class FakePointerEvent extends Event {
  button: number;
  buttons: number;
  clientX: number;
  clientY: number;
  pointerId: number;
  pointerType: string;
  constructor(
    type: string,
    init: {
      button?: number;
      buttons?: number;
      clientX?: number;
      clientY?: number;
      pointerId?: number;
      pointerType?: string;
      bubbles?: boolean;
    } = {},
  ) {
    super(type, { bubbles: init.bubbles ?? true });
    this.button = init.button ?? 0;
    this.buttons = init.buttons ?? 0;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "mouse";
  }
}

interface Stubbed {
  getBoundingClientRect: typeof Element.prototype.getBoundingClientRect;
  setPointerCapture: typeof Element.prototype.setPointerCapture;
  releasePointerCapture: typeof Element.prototype.releasePointerCapture;
  hasPointerCapture: typeof Element.prototype.hasPointerCapture;
  pointerEvent: typeof PointerEvent;
  devicePixelRatio: number | undefined;
}

let stubs: Stubbed;
let restore: (() => void) | null = null;
// Tracked so afterEach can tear down the mounted canvas even when a test's
// assertion throws before reaching inline cleanup.
let currentDetach: (() => void) | null = null;

beforeEach(() => {
  stubs = {
    getBoundingClientRect: Element.prototype.getBoundingClientRect,
    setPointerCapture: Element.prototype.setPointerCapture,
    releasePointerCapture: Element.prototype.releasePointerCapture,
    hasPointerCapture: Element.prototype.hasPointerCapture,
    pointerEvent: globalThis.PointerEvent,
    devicePixelRatio: globalThis.devicePixelRatio,
  };

  vi.stubGlobal("PointerEvent", FakePointerEvent);
  vi.stubGlobal("devicePixelRatio", 1);

  const setCapture = vi.fn();
  const releaseCapture = vi.fn();
  Element.prototype.setPointerCapture = setCapture as never;
  Element.prototype.releasePointerCapture = releaseCapture as never;
  Element.prototype.hasPointerCapture = vi.fn(() => true) as never;

  restore = () => {
    Element.prototype.getBoundingClientRect = stubs.getBoundingClientRect;
    Element.prototype.setPointerCapture = stubs.setPointerCapture as never;
    Element.prototype.releasePointerCapture =
      stubs.releasePointerCapture as never;
    Element.prototype.hasPointerCapture = stubs.hasPointerCapture as never;
    vi.unstubAllGlobals();
  };
});

afterEach(() => {
  // Runs even when a test assertion threw, so a failing test cannot leak a
  // mounted runtime (event listeners/canvas) or DOM into the next one.
  currentDetach?.();
  currentDetach = null;
  restore?.();
  restore = null;
  document.body.innerHTML = "";
});

function updateTile(
  map: GameMap,
  point: Point,
  update: (tile: GameMap["tiles"][number]) => GameMap["tiles"][number],
): GameMap {
  return {
    ...map,
    tiles: map.tiles.map((tile) =>
      samePoint(tile, point) ? update(tile) : tile,
    ),
  };
}

function applyIntent(
  snapshot: RustGameSnapshot,
  intent: GameIntent,
): RustGameSnapshot {
  if (intent.type !== "layRoadLine") {
    return snapshot;
  }
  return {
    ...snapshot,
    map: intent.points.reduce(
      (map, point) =>
        updateTile(map, point, (tile) => ({
          ...tile,
          kind: "road",
        })),
      snapshot.map,
    ),
  };
}

function backendSpy(): GameBackend {
  const initial = createTestGameState();
  let snapshot = createRustSnapshot({
    map: initial.map,
    budget: initial.budget,
  });

  return {
    ...previewBackendStubs(),
    async dispatch(intent) {
      snapshot = applyIntent(snapshot, intent);
      return {
        update: createPresentationUpdate(snapshot),
        applied: true,
        rejection: null,
      };
    },
    async tick() {
      return {
        update: createPresentationUpdate(snapshot, false),
        applied: false,
        rejection: null,
      };
    },
    async reset() {
      snapshot = createRustSnapshot({
        map: initial.map,
        budget: initial.budget,
      });
      return { ok: true, update: createPresentationUpdate(snapshot) };
    },
  };
}

async function flushRuntime(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

/** Mount the runtime canvas against the real board size and return it. */
async function mount(backend: GameBackend = backendSpy()) {
  const runtime = await createGameRuntime({
    hoverPreviewDebounceMs: 0,
    backend,
    // This test's subject is the real host pointer lifecycle, so it injects
    // the real WebGPU host logic over a no-op renderer (jsdom-safe).
    createHost: createJsdomGameHost,
  });
  const map = runtime.getSnapshot().state.map;
  const boardWidth = map.width * tileSize + 2 * BOARD_FRAME_OUTSET_PX;
  const boardHeight =
    map.height * tileSize +
    2 * BOARD_FRAME_OUTSET_PX +
    HUD_INSET.top +
    HUD_INSET.bottom;

  // Map client coords 1:1 onto tiles: clientX = e + tileX * tileSize + half,
  // clientY offset by the top HUD band plus the rim outset.
  Element.prototype.getBoundingClientRect = vi.fn(
    () =>
      ({
        width: boardWidth,
        height: boardHeight,
        left: 0,
        top: 0,
        right: boardWidth,
        bottom: boardHeight,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  );

  const host = document.createElement("div");
  host.style.width = `${boardWidth}px`;
  host.style.height = `${boardHeight}px`;
  document.body.appendChild(host);

  const detach = runtime.mountCanvas(host);
  currentDetach = detach;
  const canvas = host.querySelector("canvas") as HTMLCanvasElement;

  return { runtime, canvas, detach };
}

const center = (tile: { x: number; y: number }) => ({
  clientX: BOARD_FRAME_OUTSET_PX + tile.x * tileSize + tileSize / 2,
  clientY:
    BOARD_FRAME_OUTSET_PX + tile.y * tileSize + tileSize / 2 + HUD_INSET.top,
});

function dispatch(canvas: HTMLCanvasElement, type: string, init: object) {
  canvas.dispatchEvent(new FakePointerEvent(type, init));
}

function tileKind(runtime: RuntimeController, x: number, y: number) {
  return runtime
    .getSnapshot()
    .state.map.tiles.find((t) => t.x === x && t.y === y)?.kind;
}

describe("runtime canvas pointer wiring", () => {
  it("builds a road line from a real pointerdown -> move -> pointerup", async () => {
    const { runtime, canvas } = await mount();
    runtime.setTool("road");
    runtime.setRoadPreset("twoWay");

    dispatch(canvas, "pointerdown", { ...center({ x: 1, y: 0 }), buttons: 1 });
    dispatch(canvas, "pointermove", { ...center({ x: 3, y: 0 }), buttons: 1 });
    dispatch(canvas, "pointerup", { ...center({ x: 4, y: 0 }), buttons: 0 });
    await flushRuntime();

    // The release tile snaps the final hover, so the line covers 1..4 (not 1..3).
    for (const x of [1, 2, 3, 4]) {
      expect(tileKind(runtime, x, 0)).toBe("road");
    }
    expect(runtime.getSnapshot().ui.drag).toBeNull();
  });

  it("requests pointer capture on drag start so an edge release still commits", async () => {
    const setCapture = Element.prototype.setPointerCapture as unknown as {
      mock: { calls: number[][] };
    };
    const { runtime, canvas } = await mount();
    runtime.setTool("road");

    dispatch(canvas, "pointerdown", {
      ...center({ x: 1, y: 0 }),
      pointerId: 7,
      buttons: 1,
    });

    expect(setCapture.mock.calls).toContainEqual([7]);
    // And is released on commit.
    const releaseCapture = Element.prototype
      .releasePointerCapture as unknown as { mock: { calls: number[][] } };
    dispatch(canvas, "pointerup", {
      ...center({ x: 3, y: 0 }),
      pointerId: 7,
      buttons: 0,
    });
    await flushRuntime();
    expect(releaseCapture.mock.calls).toContainEqual([7]);
  });

  it("does not capture the pointer when startDrag is a no-op", async () => {
    // Guards the conditional-capture branch in handlePointerDown: a regression
    // to unconditional setPointerCapture would capture a pointer with no drag
    // to commit, leaking capture state across tool switches. The trigger is
    // `setTool("area")` without `setArea`, which leaves selectedArea null so
    // startDrag returns the unchanged state (drag stays null).
    const setCapture = Element.prototype.setPointerCapture as unknown as {
      mock: { calls: number[][] };
    };
    const { runtime, canvas } = await mount();
    runtime.setTool("area");

    expect(runtime.getSnapshot().ui.selectedArea).toBeNull();

    dispatch(canvas, "pointerdown", {
      ...center({ x: 1, y: 0 }),
      pointerId: 9,
      buttons: 1,
    });

    expect(setCapture.mock.calls).not.toContainEqual([9]);
    expect(runtime.getSnapshot().ui.drag).toBeNull();
  });

  it("ignores a non-primary (right) button press so no drag starts", async () => {
    const { runtime, canvas } = await mount();
    runtime.setTool("road");

    dispatch(canvas, "pointerdown", {
      ...center({ x: 1, y: 0 }),
      button: 2,
      buttons: 2,
    });
    dispatch(canvas, "pointerup", { ...center({ x: 3, y: 0 }), buttons: 0 });

    expect(runtime.getSnapshot().ui.drag).toBeNull();
    expect(tileKind(runtime, 1, 0)).toBe("empty");
    expect(tileKind(runtime, 3, 0)).toBe("empty");
  });

  it("does not commit on a non-primary button release mid-drag", async () => {
    const { runtime, canvas } = await mount();
    runtime.setTool("road");

    dispatch(canvas, "pointerdown", { ...center({ x: 1, y: 0 }), buttons: 1 });
    dispatch(canvas, "pointermove", { ...center({ x: 3, y: 0 }), buttons: 1 });
    // A stray right-button release must not place the road early.
    dispatch(canvas, "pointerup", { ...center({ x: 3, y: 0 }), button: 2 });

    expect(runtime.getSnapshot().ui.drag).not.toBeNull();
    expect(tileKind(runtime, 1, 0)).toBe("empty");

    // The primary release then commits normally.
    dispatch(canvas, "pointerup", { ...center({ x: 3, y: 0 }), buttons: 0 });
    await flushRuntime();
    expect(tileKind(runtime, 1, 0)).toBe("road");
  });

  it("commits an in-flight mouse drag at the last tracked tile on pointercancel and releases capture", async () => {
    const releaseCapture = Element.prototype
      .releasePointerCapture as unknown as { mock: { calls: number[][] } };
    const { runtime, canvas } = await mount();
    runtime.setTool("road");

    dispatch(canvas, "pointerdown", {
      ...center({ x: 1, y: 0 }),
      pointerId: 5,
      buttons: 1,
    });
    dispatch(canvas, "pointermove", {
      ...center({ x: 3, y: 0 }),
      pointerId: 5,
      buttons: 1,
    });
    // Chromium can send pointercancel at (0, 0) (no coordinates); committing
    // must keep the last tracked tile (3, 0) rather than stretching to (0, 0).
    dispatch(canvas, "pointercancel", {
      clientX: 0,
      clientY: 0,
      pointerId: 5,
      pointerType: "mouse",
    });

    expect(runtime.getSnapshot().ui.drag).toBeNull();
    await flushRuntime();
    expect(tileKind(runtime, 0, 0)).toBe("empty");
    expect(tileKind(runtime, 1, 0)).toBe("road");
    expect(tileKind(runtime, 3, 0)).toBe("road");
    expect(releaseCapture.mock.calls).toContainEqual([5]);
  });

  it("tears a non-mouse drag down on pointercancel without committing", async () => {
    const { runtime, canvas } = await mount();
    runtime.setTool("road");

    dispatch(canvas, "pointerdown", {
      ...center({ x: 1, y: 0 }),
      pointerId: 6,
      pointerType: "touch",
      buttons: 1,
    });
    dispatch(canvas, "pointermove", {
      ...center({ x: 3, y: 0 }),
      pointerId: 6,
      pointerType: "touch",
      buttons: 1,
    });
    dispatch(canvas, "pointercancel", {
      ...center({ x: 3, y: 0 }),
      pointerId: 6,
      pointerType: "touch",
    });

    expect(runtime.getSnapshot().ui.drag).toBeNull();
    await flushRuntime();
    expect(tileKind(runtime, 1, 0)).toBe("empty");
  });

  it("commits an in-flight drag and clears hover on pointerleave", async () => {
    const { runtime, canvas } = await mount();
    runtime.setTool("road");

    dispatch(canvas, "pointerdown", { ...center({ x: 1, y: 0 }), buttons: 1 });
    dispatch(canvas, "pointermove", { ...center({ x: 3, y: 0 }), buttons: 1 });

    expect(runtime.getSnapshot().ui.drag).not.toBeNull();

    // Only reachable mid-drag when pointer capture is missing or lost; the
    // previewed stroke still commits at its last tracked tile.
    dispatch(canvas, "pointerleave", { ...center({ x: 5, y: 0 }), buttons: 1 });

    expect(runtime.getSnapshot().ui.drag).toBeNull();
    expect(runtime.getSnapshot().ui.hoverTile).toBeNull();
    await flushRuntime();
    expect(tileKind(runtime, 1, 0)).toBe("road");
  });

  it("clears the hover tile on pointerleave when no drag is active", async () => {
    const { runtime, canvas } = await mount();
    runtime.setTool("inspect");

    dispatch(canvas, "pointermove", center({ x: 5, y: 5 }));

    expect(runtime.getSnapshot().ui.hoverTile).toEqual({ x: 5, y: 5 });

    dispatch(canvas, "pointerleave", center({ x: 10, y: 10 }));

    expect(runtime.getSnapshot().ui.hoverTile).toBeNull();
  });

  it("a building switch mid-press swallows only that click", async () => {
    const backend = backendSpy();
    const dispatched: GameIntent[] = [];
    const { runtime, canvas } = await mount({
      ...backend,
      dispatch: (intent: GameIntent) => {
        dispatched.push(intent);
        return backend.dispatch(intent);
      },
    });
    const buildingDispatches = () =>
      dispatched.filter((intent) => intent.type === "placeBuilding");
    runtime.setBuilding("smallHouse");

    dispatch(canvas, "pointerdown", {
      ...center({ x: 2, y: 3 }),
      buttons: 1,
    });
    runtime.setBuilding("largeHouse");
    dispatch(canvas, "pointerup", {
      ...center({ x: 2, y: 3 }),
      buttons: 0,
    });
    canvas.dispatchEvent(
      new MouseEvent("click", { ...center({ x: 2, y: 3 }), bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();

    expect(buildingDispatches()).toHaveLength(0);

    dispatch(canvas, "pointerdown", {
      ...center({ x: 2, y: 3 }),
      buttons: 1,
    });
    dispatch(canvas, "pointerup", {
      ...center({ x: 2, y: 3 }),
      buttons: 0,
    });
    canvas.dispatchEvent(
      new MouseEvent("click", { ...center({ x: 2, y: 3 }), bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();

    expect(buildingDispatches()).toEqual([
      {
        type: "placeBuilding",
        buildingType: "largeHouse",
        origin: { x: 2, y: 3 },
        rotation: 0,
      },
    ]);
  });

  it("a drag-tool press that misses the map swallows a mid-press tool switch", async () => {
    const backend = backendSpy();
    const dispatched: GameIntent[] = [];
    const { runtime, canvas } = await mount({
      ...backend,
      dispatch: (intent: GameIntent) => {
        dispatched.push(intent);
        return backend.dispatch(intent);
      },
    });
    const roundaboutDispatches = () =>
      dispatched.filter((intent) => intent.type === "placeRoundabout");
    runtime.setTool("road");

    // A press in the canvas rim outside the map starts no drag, so there is
    // no drag pointer to reclaim when the Build hotkey changes the tool.
    dispatch(canvas, "pointerdown", {
      clientX: 2,
      clientY: center({ x: 1, y: 0 }).clientY,
      buttons: 1,
    });
    runtime.armRoundabout("compact2x2");
    const release = center({ x: 3, y: 0 });
    dispatch(canvas, "pointerup", { ...release, buttons: 0 });
    canvas.dispatchEvent(
      new MouseEvent("click", { ...release, bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();

    expect(roundaboutDispatches()).toHaveLength(0);

    // Suppression is one release only: the next fresh click still places.
    dispatch(canvas, "pointerdown", { ...release, buttons: 1 });
    dispatch(canvas, "pointerup", { ...release, buttons: 0 });
    canvas.dispatchEvent(
      new MouseEvent("click", { ...release, bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();

    expect(roundaboutDispatches()).toHaveLength(1);
  });

  it("a tool switch mid-drag abandons the stroke and swallows only its release click", async () => {
    const backend = backendSpy();
    const dispatched: GameIntent[] = [];
    const { runtime, canvas } = await mount({
      ...backend,
      dispatch: (intent: GameIntent) => {
        dispatched.push(intent);
        return backend.dispatch(intent);
      },
    });
    const roundaboutDispatches = () =>
      dispatched.filter((intent) => intent.type === "placeRoundabout");
    const releaseCapture = Element.prototype
      .releasePointerCapture as unknown as { mock: { calls: number[][] } };
    runtime.setTool("road");

    dispatch(canvas, "pointerdown", {
      ...center({ x: 1, y: 0 }),
      pointerId: 3,
      buttons: 1,
    });
    dispatch(canvas, "pointermove", {
      ...center({ x: 3, y: 0 }),
      pointerId: 3,
      buttons: 1,
    });
    expect(runtime.getSnapshot().ui.drag).not.toBeNull();

    // The Build group hotkey path: arming another tool clears ui.drag while
    // the press is still held, orphaning the host's drag pointer ownership.
    runtime.armRoundabout("compact2x2");
    expect(runtime.getSnapshot().ui.drag).toBeNull();
    expect(runtime.getSnapshot().ui.activeTool).toBe("roundabout");

    dispatch(canvas, "pointerup", {
      ...center({ x: 3, y: 0 }),
      pointerId: 3,
      buttons: 0,
    });
    await flushRuntime();
    await flushRuntime();

    // The abandoned stroke commits nothing, capture is reclaimed, and the
    // release's synthesized click must not place the newly armed roundabout.
    expect(tileKind(runtime, 1, 0)).toBe("empty");
    expect(tileKind(runtime, 3, 0)).toBe("empty");
    expect(releaseCapture.mock.calls).toContainEqual([3]);
    canvas.dispatchEvent(
      new MouseEvent("click", { ...center({ x: 3, y: 0 }), bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();
    expect(roundaboutDispatches()).toHaveLength(0);

    // Suppression is one release only: a fresh click still places.
    dispatch(canvas, "pointerdown", {
      ...center({ x: 5, y: 0 }),
      buttons: 1,
    });
    dispatch(canvas, "pointerup", {
      ...center({ x: 5, y: 0 }),
      buttons: 0,
    });
    canvas.dispatchEvent(
      new MouseEvent("click", { ...center({ x: 5, y: 0 }), bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();
    expect(roundaboutDispatches()).toHaveLength(1);
  });

  it("a chorded mouse release of an abandoned drag swallows the imminent click", async () => {
    const backend = backendSpy();
    const dispatched: GameIntent[] = [];
    const { runtime, canvas } = await mount({
      ...backend,
      dispatch: (intent: GameIntent) => {
        dispatched.push(intent);
        return backend.dispatch(intent);
      },
    });
    const roundaboutDispatches = () =>
      dispatched.filter((intent) => intent.type === "placeRoundabout");
    const releaseCapture = Element.prototype
      .releasePointerCapture as unknown as { mock: { calls: number[][] } };
    runtime.setTool("road");

    dispatch(canvas, "pointerdown", {
      ...center({ x: 1, y: 0 }),
      pointerId: 3,
      buttons: 1,
    });
    dispatch(canvas, "pointermove", {
      ...center({ x: 3, y: 0 }),
      pointerId: 3,
      buttons: 1,
    });
    expect(runtime.getSnapshot().ui.drag).not.toBeNull();

    // The hotkey orphans the host's drag ownership. Real Chromium reports
    // the chorded middle press as pointermove(button=1, buttons=5), not a
    // pointerdown; this pointerdown is deliberate defensive coverage of the
    // shared-pan ownership path for engines that deliver chorded presses
    // that way — it begins a pan on the same pointer.
    runtime.armRoundabout("compact2x2");
    dispatch(canvas, "pointerdown", {
      ...center({ x: 3, y: 0 }),
      pointerId: 3,
      button: 1,
      buttons: 5,
    });

    // Chromium reports the primary release as a pointermove (button 0, middle
    // still held) and synthesizes the click before the final pointerup.
    dispatch(canvas, "pointermove", {
      ...center({ x: 3, y: 0 }),
      pointerId: 3,
      button: 0,
      buttons: 4,
    });

    canvas.dispatchEvent(
      new MouseEvent("click", { ...center({ x: 3, y: 0 }), bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();
    expect(roundaboutDispatches()).toHaveLength(0);
    // The chorded pan still owns the capture until its own release.
    expect(releaseCapture.mock.calls).not.toContainEqual([3]);

    // The final release ends the pan and reclaims the orphaned ownership.
    dispatch(canvas, "pointerup", {
      ...center({ x: 3, y: 0 }),
      pointerId: 3,
      button: 1,
      buttons: 0,
    });
    await flushRuntime();
    expect(releaseCapture.mock.calls).toContainEqual([3]);

    // The abandoned stroke committed nothing.
    expect(tileKind(runtime, 1, 0)).toBe("empty");
    expect(tileKind(runtime, 3, 0)).toBe("empty");

    // A fresh click still places.
    dispatch(canvas, "pointerdown", {
      ...center({ x: 5, y: 0 }),
      buttons: 1,
    });
    dispatch(canvas, "pointerup", {
      ...center({ x: 5, y: 0 }),
      buttons: 0,
    });
    canvas.dispatchEvent(
      new MouseEvent("click", { ...center({ x: 5, y: 0 }), bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();
    expect(roundaboutDispatches()).toHaveLength(1);
  });

  it("pointerleave reclaims an orphaned drag pointer without committing a stroke", async () => {
    const backend = backendSpy();
    const dispatched: GameIntent[] = [];
    const { runtime, canvas } = await mount({
      ...backend,
      dispatch: (intent: GameIntent) => {
        dispatched.push(intent);
        return backend.dispatch(intent);
      },
    });
    const roundaboutDispatches = () =>
      dispatched.filter((intent) => intent.type === "placeRoundabout");
    const releaseCapture = Element.prototype
      .releasePointerCapture as unknown as { mock: { calls: number[][] } };
    runtime.setTool("road");

    dispatch(canvas, "pointerdown", {
      ...center({ x: 1, y: 0 }),
      pointerId: 3,
      buttons: 1,
    });
    dispatch(canvas, "pointermove", {
      ...center({ x: 3, y: 0 }),
      pointerId: 3,
      buttons: 1,
    });
    expect(runtime.getSnapshot().ui.drag).not.toBeNull();

    runtime.armRoundabout("compact2x2");

    // Capture missing or lost lets pointerleave reach the host mid-press;
    // the orphaned ownership is reclaimed without committing the stroke.
    dispatch(canvas, "pointerleave", {
      ...center({ x: 3, y: 0 }),
      pointerId: 3,
      buttons: 1,
    });
    await flushRuntime();

    expect(tileKind(runtime, 1, 0)).toBe("empty");
    expect(tileKind(runtime, 3, 0)).toBe("empty");
    expect(releaseCapture.mock.calls).toContainEqual([3]);

    // The still-held press's release and click stay swallowed.
    dispatch(canvas, "pointerup", {
      ...center({ x: 3, y: 0 }),
      pointerId: 3,
      buttons: 0,
    });
    canvas.dispatchEvent(
      new MouseEvent("click", { ...center({ x: 3, y: 0 }), bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();
    expect(roundaboutDispatches()).toHaveLength(0);

    // A fresh click still places.
    dispatch(canvas, "pointerdown", {
      ...center({ x: 5, y: 0 }),
      buttons: 1,
    });
    dispatch(canvas, "pointerup", {
      ...center({ x: 5, y: 0 }),
      buttons: 0,
    });
    canvas.dispatchEvent(
      new MouseEvent("click", { ...center({ x: 5, y: 0 }), bubbles: true }),
    );
    await flushRuntime();
    await flushRuntime();
    expect(roundaboutDispatches()).toHaveLength(1);
  });
});
