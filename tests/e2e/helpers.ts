import { expect, type Locator, type Page } from "@playwright/test";
import {
  chapterGoalsInset,
  getBoardTransform,
  tileSize,
  type BoardTransform,
  type Camera,
} from "../../src/render/boardTransform";
import type { RuntimeSnapshot } from "../../src/runtime/types";
import type { SandboxTemplateId } from "../../src/domain/types";
import { SANDBOX_TEMPLATE_LABELS } from "../../src/domain/catalog/sandboxTemplates";
import type { BuildGroup } from "../../src/domain/catalog/buildGroups";
import type { CommandDestination } from "../../src/ui/uiState";
export interface DecodedPng {
  width: number;
  height: number;
  /** RGBA bytes, 4 per pixel, row-major. */
  data: Uint8Array;
}

export interface RequiredControl {
  /** CSS selector matching the required controls. */
  selector: string;
  /** Exact matched-element count when the composition fixes it. */
  count?: number;
}

/** The reference compositions must fit their viewport without clipping:
 *  no document overflow, and every required control's box inside the
 *  viewport and inside every clipping (overflow) ancestor. Radio counts
 *  alone do not prove visibility — each element is measured. */
export async function assertCompositionFits(
  page: Page,
  controls: RequiredControl[],
): Promise<void> {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return {
      horizontal: root.scrollWidth > root.clientWidth,
      vertical: root.scrollHeight > root.clientHeight,
    };
  });
  expect(overflow.horizontal).toBe(false);
  expect(overflow.vertical).toBe(false);

  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const results = await page.evaluate(
    ({ size, selectors }) => {
      const clippingAncestor = (element: Element): string | null => {
        const box = element.getBoundingClientRect();
        for (
          let node = element.parentElement;
          node !== null;
          node = node.parentElement
        ) {
          const style = window.getComputedStyle(node);
          const clipsX = ["hidden", "clip", "auto", "scroll"].includes(
            style.overflowX,
          );
          const clipsY = ["hidden", "clip", "auto", "scroll"].includes(
            style.overflowY,
          );
          if (!clipsX && !clipsY) continue;
          const clipBox = node.getBoundingClientRect();
          if (
            box.left < clipBox.left - 1 ||
            box.right > clipBox.right + 1 ||
            box.top < clipBox.top - 1 ||
            box.bottom > clipBox.bottom + 1
          ) {
            const label =
              typeof node.className === "string" && node.className.length > 0
                ? node.className.split(" ")[0]
                : node.id || node.tagName.toLowerCase();
            return `${node.tagName.toLowerCase()}.${label}`;
          }
        }
        return null;
      };
      return selectors.map((selector) => {
        const elements = [...document.querySelectorAll(selector)];
        let clipped: string | null = null;
        let outsideViewport = 0;
        let zeroSized = 0;
        for (const element of elements) {
          const box = element.getBoundingClientRect();
          if (box.width <= 0 || box.height <= 0) {
            zeroSized += 1;
            continue;
          }
          if (
            box.left < 0 ||
            box.top < 0 ||
            box.right > size.width ||
            box.bottom > size.height
          ) {
            outsideViewport += 1;
          }
          clipped ??= clippingAncestor(element);
        }
        return {
          selector,
          matched: elements.length,
          clipped,
          outsideViewport,
          zeroSized,
        };
      });
    },
    { size: viewport!, selectors: controls.map((control) => control.selector) },
  );
  for (const [index, control] of controls.entries()) {
    const result = results[index]!;
    const expected = control.count ?? 1;
    expect(result.matched, `${control.selector} matched`).toBe(expected);
    expect(result.zeroSized, `${control.selector} zero-sized controls`).toBe(0);
    expect(
      result.outsideViewport,
      `${control.selector} outside the ${viewport!.width}x${viewport!.height} viewport`,
    ).toBe(0);
    expect(
      result.clipped,
      `${control.selector} clipped by a container`,
    ).toBeNull();
  }
}

/** Decode a real painted browser screenshot into RGBA pixels so tests can
 *  assert on observable output. pngjs ships inside playwright-core's
 *  bundled utils, so this adds no new dependency — but it is a private
 *  export, so it is imported lazily inside the only two pixel-checking
 *  callers instead of eagerly breaking spec discovery for every suite. */
export async function decodePng(buffer: Uint8Array): Promise<DecodedPng> {
  const { PNG } = await import("playwright-core/lib/utilsBundle");
  const png = PNG.sync.read(buffer);
  return { width: png.width, height: png.height, data: png.data };
}

export async function runtimeSnapshot(page: Page): Promise<RuntimeSnapshot> {
  return page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: { getSnapshot: () => RuntimeSnapshot };
      }
    ).__caelumRuntime;
    if (!runtime) {
      throw new Error("window.__caelumRuntime is unavailable");
    }
    return runtime.getSnapshot();
  });
}

interface IdbPutFailureHarness {
  armed: boolean;
}

/**
 * Install (but do not arm) a test-only interception of IndexedDB `put` calls.
 * Playwright arms it through `armOneShotCitySaveFailure`; the first armed
 * `put` into the city store throws a DOMException, then disarms itself so the
 * retry uses the untouched real store method. `addInitScript` must run before
 * navigation so the live browser bundle never needs a failure hook.
 */
export async function installOneShotCitySaveFailure(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const harness = { armed: false };
    Object.defineProperty(window, "__caelumE2EIdbPutFailure", {
      configurable: true,
      value: harness,
    });
    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (harness.armed && this.name === "cities") {
        harness.armed = false;
        throw new DOMException(
          "Test-only IndexedDB put failure",
          "UnknownError",
        );
      }
      return originalPut.call(this, value, key);
    };
  });
}

/** Arm the installed interception for exactly the next city-store put. */
export async function armOneShotCitySaveFailure(page: Page): Promise<void> {
  await page.evaluate(() => {
    const harness = (
      window as unknown as { __caelumE2EIdbPutFailure?: IdbPutFailureHarness }
    ).__caelumE2EIdbPutFailure;
    if (harness === undefined) {
      throw new Error(
        "installOneShotCitySaveFailure must run before navigation",
      );
    }
    harness.armed = true;
  });
}

export async function createDefaultCity(
  page: Page,
  name = "E2E City",
  templateId: SandboxTemplateId = "crossroads",
  expectedRenderer: "webgpu" | "canvas2d" = "webgpu",
  mapSize: "small" | "large" = "small",
  economy: "standard" | "creative" = "standard",
): Promise<void> {
  await page.goto("/");
  const newCityScreen = page.getByTestId("new-city-screen");
  const libraryNewCityButton = page
    .getByTestId("city-library-screen")
    .getByRole("button", { name: /^New City/ });
  // The initial screen waits for WASM, sprite decoding, and IndexedDB.
  await expect(newCityScreen.or(libraryNewCityButton)).toBeVisible({
    timeout: 15_000,
  });
  if (await libraryNewCityButton.isVisible()) {
    await libraryNewCityButton.click();
  }
  await expect(newCityScreen).toBeVisible();
  await page.getByLabel("City name").fill(name);
  await page
    .getByRole("radio", { name: SANDBOX_TEMPLATE_LABELS[templateId] })
    .check();
  if (mapSize === "large") {
    await page.getByRole("radio", { name: "Large 84×54" }).check();
  }
  if (economy === "creative") {
    await page
      .getByRole("group", { name: "Economy" })
      .getByRole("radio", { name: "Creative" })
      .check();
  }
  await page.getByRole("button", { name: /^Create city\b/i }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expect(
    page.locator("canvas[data-runtime-canvas='true']"),
  ).toHaveAttribute("data-renderer", expectedRenderer);
}

export async function openCommandDestination(
  page: Page,
  destination: CommandDestination,
): Promise<void> {
  const trigger = page.getByTestId(`command-destination-${destination}`);
  const expanded = await trigger.getAttribute("aria-expanded");
  // Active route drafts keep Lines enabled so it can collapse/reopen. Other
  // command destinations remain aria-disabled; fail fast when one of those is
  // closed instead of clicking a known no-op and waiting for aria-expanded.
  if (
    expanded !== "true" &&
    (await trigger.getAttribute("aria-disabled")) === "true"
  ) {
    throw new Error(
      `Command destination "${destination}" is disabled (aria-disabled="true") and closed; resolve the active route draft before opening it.`,
    );
  }
  if (expanded !== "true") {
    await trigger.click();
  }
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    destination,
  );
  await settleLayout(page);
}

/** Let the render host observe a stage resize before map geometry is measured. */
export async function settleLayout(page: Page): Promise<void> {
  // The render loop pins the canvas to the observed host size inside
  // drawFrame; a queued resize lands on some later frame, so fixed rAF waits
  // can measure a box the next drawFrame is about to replace. Wait until the
  // pinned canvas box matches the live host box — i.e. the drawn transform
  // pointer events resolve against is the one measured below.
  await page.waitForFunction(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      "canvas[data-runtime-canvas='true']",
    );
    const host = canvas?.parentElement;
    if (canvas == null || host == null) return true;
    const canvasBox = canvas.getBoundingClientRect();
    const hostBox = host.getBoundingClientRect();
    return (
      Math.abs(canvasBox.width - hostBox.width) < 1 &&
      Math.abs(canvasBox.height - hostBox.height) < 1
    );
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

/** Center a world point at maximum zoom and settle the resulting frame. */
export async function centerAtMaxZoom(
  page: Page,
  point: { x: number; y: number },
): Promise<void> {
  await page.evaluate((center) => {
    const runtime = (
      window as unknown as {
        __caelumRuntime: {
          adjustCamera(
            action:
              | { kind: "zoomIn" }
              | { kind: "centerOn"; point: { x: number; y: number } },
          ): unknown;
        };
      }
    ).__caelumRuntime;
    for (let step = 0; step < 24; step += 1) {
      runtime.adjustCamera({ kind: "zoomIn" });
    }
    runtime.adjustCamera({ kind: "centerOn", point: center });
  }, point);
  await settleLayout(page);
}

export async function selectBuildLeaf(
  page: Page,
  group: BuildGroup,
  item: string,
): Promise<void> {
  await openCommandDestination(page, "build");
  const back = page.getByTestId("build-back");
  if (await back.isVisible()) await back.click();
  await page.getByTestId(`build-group-${group}`).click();
  await page.getByTestId(`build-item-${item}`).click();
  // Picking a Build item keeps the dock open on its group; callers get the
  // same end state (Build closed) via the panel's close button, never Escape.
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "build",
  );
  await page.getByRole("button", { name: "Close Build" }).click();
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await settleLayout(page);
}

export async function selectTool(
  page: Page,
  tool: "select" | "demolish",
): Promise<void> {
  const trigger = page.getByTestId(`command-tool-${tool}`);
  if ((await trigger.getAttribute("aria-pressed")) !== "true") {
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-pressed", "true");
    await settleLayout(page);
  }
}

/** The live map size, camera, chapter and goals-card fold state, read from
 *  the runtime (not the whole snapshot, which is large on bigger maps). */
interface BoardView {
  map: { width: number; height: number };
  camera: Camera | null;
  isChapter: boolean;
  folded: boolean | null;
}

async function boardView(page: Page): Promise<BoardView> {
  return page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: { getSnapshot: () => RuntimeSnapshot };
      }
    ).__caelumRuntime;
    if (!runtime) {
      throw new Error("window.__caelumRuntime is unavailable");
    }
    const snapshot = runtime.getSnapshot();
    return {
      map: {
        width: snapshot.state.map.width,
        height: snapshot.state.map.height,
      },
      camera: snapshot.camera,
      isChapter: snapshot.state.chapter !== null,
      folded: snapshot.ui.goalsCardFolded,
    };
  });
}

function boardSizeForView(
  box: { width: number; height: number },
  view: BoardView,
) {
  return {
    width: box.width,
    height: box.height,
    leftInset: chapterGoalsInset({
      width: box.width,
      isChapter: view.isChapter,
      folded: view.folded,
    }),
  };
}

/** The expected CSS board transform computed from this canvas box, the
 *  current map size, and the snapshot camera (not read back from the
 *  renderer). */
async function boardTransform(
  page: Page,
  box: { width: number; height: number },
): Promise<BoardTransform> {
  const view = await boardView(page);
  return getBoardTransform(boardSizeForView(box, view), view.map, view.camera);
}

export async function mapTileViewportPoint(
  canvas: Locator,
  tile: { x: number; y: number },
): Promise<{ x: number; y: number }> {
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("Game canvas does not have a visible bounding box");
  }
  const { scale, offsetX, offsetY } = await boardTransform(canvas.page(), box);
  return {
    x: box.x + offsetX + (tile.x + 0.5) * tileSize * scale,
    y: box.y + offsetY + (tile.y + 0.5) * tileSize * scale,
  };
}

export async function mapWorldViewportPoint(
  canvas: Locator,
  world: { x: number; y: number },
): Promise<{ x: number; y: number }> {
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("Game canvas does not have a visible bounding box");
  }
  const { scale, offsetX, offsetY } = await boardTransform(canvas.page(), box);
  return {
    x: box.x + offsetX + world.x * scale,
    y: box.y + offsetY + world.y * scale,
  };
}

/** The expected CSS scale computed from the current canvas box and the runtime
 *  snapshot's map and camera (not read back from the renderer). A single map
 *  point can stay put under an anchored zoom, so position checks prove scale
 *  stability only alongside this. */
export async function mapBoardScale(canvas: Locator): Promise<number> {
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("Game canvas does not have a visible bounding box");
  }
  return (await boardTransform(canvas.page(), box)).scale;
}

/**
 * Click the centre of the given map tile on the runtime canvas. The `position`
 * is element-relative (Playwright `click`), so it does not include the canvas's
 * viewport offset.
 */
export async function clickMapTile(
  canvas: Locator,
  tile: { x: number; y: number },
): Promise<void> {
  const point = await mapTileViewportPoint(canvas, tile);
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("Game canvas does not have a visible bounding box");
  }

  await canvas.click({
    position: { x: point.x - box.x, y: point.y - box.y },
  });
}

export async function clickWorldPoint(
  canvas: Locator,
  world: { x: number; y: number },
): Promise<void> {
  const point = await mapWorldViewportPoint(canvas, world);
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("Game canvas does not have a visible bounding box");
  }
  await canvas.click({
    position: { x: point.x - box.x, y: point.y - box.y },
  });
}

export async function hoverMapTile(
  canvas: Locator,
  tile: { x: number; y: number },
): Promise<void> {
  const point = await mapTileViewportPoint(canvas, tile);
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("Game canvas does not have a visible bounding box");
  }

  await canvas.hover({
    position: { x: point.x - box.x, y: point.y - box.y },
  });
}

/** Press-drag from one map tile to another on the runtime canvas. */
export async function dragMapTiles(
  page: Page,
  canvas: Locator,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("Game canvas does not have a visible bounding box");
  }
  const { scale, offsetX, offsetY } = await boardTransform(page, box);
  // `page.mouse` uses viewport coordinates, so add the canvas's bounding-box
  // origin (box.x/box.y) on top of the element-relative board transform.
  const at = (tile: { x: number; y: number }) => ({
    x: box.x + offsetX + (tile.x + 0.5) * tileSize * scale,
    y: box.y + offsetY + (tile.y + 0.5) * tileSize * scale,
  });
  const start = at(from);
  const end = at(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
  // `page.mouse` methods dispatch low-level events without waiting for the
  // browser to fully process handlers. Yield one animation frame so the
  // runtime's commitDrag (pointerup → paint/render) settles before the next
  // action — especially on slower CI runners.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      }),
  );
}

export async function removeMapTile(
  page: Page,
  canvas: Locator,
  tile: { x: number; y: number },
): Promise<void> {
  await selectTool(page, "demolish");
  await clickMapTile(canvas, tile);
}

export async function rebuildRoadTile(
  page: Page,
  canvas: Locator,
  tile: { x: number; y: number },
): Promise<void> {
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await clickMapTile(canvas, tile);
}

export async function drainGameplayQueue(page: Page): Promise<void> {
  await page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: { tick: (delta: number) => Promise<unknown> };
      }
    ).__caelumRuntime;
    if (!runtime) {
      throw new Error("window.__caelumRuntime is unavailable");
    }
    return runtime.tick(0);
  });
}

/**
 * Set the budget to a specific amount via the debug SetBudget intent.
 * Used by e2e tests that need to top up the budget when the normal
 * gameplay flow would exhaust it (e.g. metro tombstone rebuild after
 * 2 stations + 1 vehicle = 100k of 120k starting budget).
 */
export async function debugSetBudget(
  page: Page,
  budget: number,
): Promise<void> {
  await page.evaluate((amount) => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          debugSetBudget?: (budget: number) => Promise<unknown>;
        };
      }
    ).__caelumRuntime;
    if (runtime?.debugSetBudget === undefined) {
      throw new Error(
        "debugSetBudget is unavailable on window.__caelumRuntime",
      );
    }
    return runtime.debugSetBudget(amount);
  }, budget);
}

export interface PixelProbe {
  tile: { x: number; y: number };
  /** World-pixel offsets from the tile center. */
  dx: number;
  dy: number;
}

export interface SampleFrameTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  /** Capture device pixels per CSS pixel (debugCaptureFrame / canvas rect). */
  dpr: number;
}

/** The exact world→CSS transform and capture density sampleTilePixels uses,
 *  for tests that need to compute expectations at capture-pixel precision
 *  (e.g. filtered sprite-texel composites). Returns null without a canvas
 *  or a frame, mirroring sampleTilePixels' null probes. */
export async function sampleFrameTransform(
  page: Page,
): Promise<SampleFrameTransform | null> {
  const box = await page
    .locator("canvas[data-runtime-canvas='true']")
    .boundingBox();
  if (box === null) return null;
  const view = await boardView(page);
  const { scale, offsetX, offsetY } = getBoardTransform(
    boardSizeForView(box, view),
    view.map,
    view.camera,
  );
  const rectWidth = await page.evaluate(() => {
    const canvas = document.querySelector("canvas[data-runtime-canvas='true']");
    return canvas instanceof HTMLCanvasElement
      ? canvas.getBoundingClientRect().width
      : 0;
  });
  const shot = await page.evaluate(async () => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          debugCaptureFrame?: () => Promise<{
            width: number;
          } | null>;
        };
      }
    ).__caelumRuntime;
    return runtime?.debugCaptureFrame === undefined
      ? null
      : runtime.debugCaptureFrame();
  });
  if (rectWidth === 0 || shot === null || shot.width === 0) return null;
  return { scale, offsetX, offsetY, dpr: shot.width / rectWidth };
}

export interface DrawnFrameBounds {
  /** Viewport CSS px of the drawn outer frame rectangle. */
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// colors.empty — the renderer clears the board to this outside the frame,
// and both frame tones contrast well above the scan threshold from it, so a
// captured frame can locate the drawn outer frame by scanning in from each
// edge along the centre lines.
const CLEAR_RGB = [0xc3, 0xd9, 0x9a] as const;

/**
 * Measure the drawn outer frame rectangle from a captured gameplay frame:
 * scan inward from each canvas edge along the centre lines for the first
 * pixel that is not the renderer's clear colour. This reads the actual
 * rendered bounds (rim included), so a renderer-only shift or crop disagrees
 * with the camera-derived outer corners the board-transform helpers compute.
 * Returns null without a canvas or frame.
 */
export async function measureDrawnFrameBounds(
  page: Page,
): Promise<DrawnFrameBounds | null> {
  return page.evaluate(async (clear) => {
    const canvas = document.querySelector("canvas[data-runtime-canvas='true']");
    if (!(canvas instanceof HTMLCanvasElement)) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          debugCaptureFrame?: () => Promise<{
            width: number;
            height: number;
            pixels: Uint8ClampedArray;
          } | null>;
        };
      }
    ).__caelumRuntime;
    const shot = await runtime?.debugCaptureFrame?.();
    if (shot === null || shot === undefined || shot.width === 0) return null;
    const { width, height, pixels } = shot;
    const dpr = width / rect.width;
    // Both frame tones stay far more than 8 RGB units from the clear fill,
    // so the first matching edge pixel is the rim's outer edge.
    const isMapPixel = (x: number, y: number): boolean => {
      const index = (y * width + x) * 4;
      const dr = pixels[index]! - clear[0];
      const dg = pixels[index + 1]! - clear[1];
      const db = pixels[index + 2]! - clear[2];
      return dr * dr + dg * dg + db * db > 64;
    };
    const middleX = Math.floor(width / 2);
    const middleY = Math.floor(height / 2);
    let left = -1;
    for (let x = 0; x < width; x += 1) {
      if (isMapPixel(x, middleY)) {
        left = x;
        break;
      }
    }
    let right = -1;
    for (let x = width - 1; x >= 0; x -= 1) {
      if (isMapPixel(x, middleY)) {
        right = x;
        break;
      }
    }
    let top = -1;
    for (let y = 0; y < height; y += 1) {
      if (isMapPixel(middleX, y)) {
        top = y;
        break;
      }
    }
    let bottom = -1;
    for (let y = height - 1; y >= 0; y -= 1) {
      if (isMapPixel(middleX, y)) {
        bottom = y;
        break;
      }
    }
    if (left < 0 || right < 0 || top < 0 || bottom < 0) return null;
    return {
      left: rect.left + left / dpr,
      top: rect.top + top / dpr,
      right: rect.left + (right + 1) / dpr,
      bottom: rect.top + (bottom + 1) / dpr,
    };
  }, CLEAR_RGB);
}

/**
 * Samples RGB triples from the rendered gameplay frame at world-space points
 * expressed as tile + world-pixel offsets. One capture covers every probe;
 * off-board probes return null.
 *
 * The capture comes from `RuntimeTestSeam.debugCaptureFrame`: the host
 * re-renders the current frame into an offscreen target and reads it back via
 * copyTextureToBuffer. Canvas-side readbacks (toDataURL, drawImage,
 * screenshots) cannot be used for this — under software-Vulkan CI Chromium a
 * WebGPU canvas never reaches the compositor, so they only ever read blank.
 */
export async function sampleTilePixels(
  page: Page,
  probes: PixelProbe[],
): Promise<Array<[number, number, number] | null>> {
  // page.evaluate cannot capture Node-scope imports, so resolve the board
  // transform here and pass it in.
  const box = await page
    .locator("canvas[data-runtime-canvas='true']")
    .boundingBox();
  if (box === null) {
    return probes.map(() => null);
  }
  const view = await boardView(page);
  const { scale, offsetX, offsetY } = getBoardTransform(
    boardSizeForView(box, view),
    view.map,
    view.camera,
  );
  const width = view.map.width * tileSize;
  const height = view.map.height * tileSize;
  return page.evaluate(
    async ({ points, size, width, height, scale, offsetX, offsetY }) => {
      const canvas = document.querySelector(
        "canvas[data-runtime-canvas='true']",
      );
      if (!(canvas instanceof HTMLCanvasElement)) {
        throw new Error("Runtime canvas is unavailable");
      }
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        return points.map(() => null);
      }
      const runtime = (
        window as unknown as {
          __caelumRuntime?: {
            debugCaptureFrame?: () => Promise<{
              width: number;
              height: number;
              pixels: Uint8ClampedArray;
            } | null>;
          };
        }
      ).__caelumRuntime;
      if (runtime?.debugCaptureFrame === undefined) {
        throw new Error(
          "debugCaptureFrame is unavailable on window.__caelumRuntime",
        );
      }
      const shot = await runtime.debugCaptureFrame();
      if (shot === null || shot.width === 0 || shot.height === 0) {
        return points.map(() => null);
      }
      const dpr = shot.width / rect.width;
      return points.map(({ tile, dx, dy }) => {
        const worldX = (tile.x + 0.5) * size + dx;
        const worldY = (tile.y + 0.5) * size + dy;
        if (worldX < 0 || worldY < 0 || worldX >= width || worldY >= height) {
          return null;
        }
        const cssX = offsetX + worldX * scale;
        const cssY = offsetY + worldY * scale;
        const px = Math.round(cssX * dpr);
        const py = Math.round(cssY * dpr);
        if (px < 0 || py < 0 || px >= shot.width || py >= shot.height) {
          return null;
        }
        const index = (py * shot.width + px) * 4;
        return [
          shot.pixels[index],
          shot.pixels[index + 1],
          shot.pixels[index + 2],
        ] as [number, number, number];
      });
    },
    { points: probes, size: tileSize, width, height, scale, offsetX, offsetY },
  );
}

/**
 * Samples RGB triples from one captured frame at world-pixel points (which
 * may sit in the rim outset, unlike sampleTilePixels' interior probes).
 * Off-board probes return null.
 */
export async function sampleWorldPixels(
  page: Page,
  points: Array<{ x: number; y: number }>,
): Promise<Array<[number, number, number] | null>> {
  const box = await page
    .locator("canvas[data-runtime-canvas='true']")
    .boundingBox();
  if (box === null) {
    return points.map(() => null);
  }
  const view = await boardView(page);
  const { scale, offsetX, offsetY } = getBoardTransform(
    boardSizeForView(box, view),
    view.map,
    view.camera,
  );
  return page.evaluate(
    async ({ points: probes, scale, offsetX, offsetY }) => {
      const canvas = document.querySelector(
        "canvas[data-runtime-canvas='true']",
      );
      if (!(canvas instanceof HTMLCanvasElement)) {
        throw new Error("Runtime canvas is unavailable");
      }
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        return probes.map(() => null);
      }
      const runtime = (
        window as unknown as {
          __caelumRuntime?: {
            debugCaptureFrame?: () => Promise<{
              width: number;
              height: number;
              pixels: Uint8ClampedArray;
            } | null>;
          };
        }
      ).__caelumRuntime;
      if (runtime?.debugCaptureFrame === undefined) {
        throw new Error(
          "debugCaptureFrame is unavailable on window.__caelumRuntime",
        );
      }
      const shot = await runtime.debugCaptureFrame();
      if (shot === null || shot.width === 0 || shot.height === 0) {
        return probes.map(() => null);
      }
      const dpr = shot.width / rect.width;
      return probes.map(({ x, y }) => {
        const px = Math.round((offsetX + x * scale) * dpr);
        const py = Math.round((offsetY + y * scale) * dpr);
        if (px < 0 || py < 0 || px >= shot.width || py >= shot.height) {
          return null;
        }
        const index = (py * shot.width + px) * 4;
        return [
          shot.pixels[index],
          shot.pixels[index + 1],
          shot.pixels[index + 2],
        ] as [number, number, number];
      });
    },
    { points, scale, offsetX, offsetY },
  );
}
