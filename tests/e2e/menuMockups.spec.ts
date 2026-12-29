import { expect, test } from "@playwright/test";
import {
  assertCompositionFits,
  createDefaultCity,
  decodePng,
  openCommandDestination,
  type DecodedPng,
} from "./helpers";

const VIEWPORTS = [
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
];

/** The New City composition must also hold at 1280x720, the second V1
 *  acceptance viewport where the actions previously fell below the fold. */
const NEW_CITY_VIEWPORTS = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
];

/** The template WebPs bake a wide cream letterbox around the map. Match the
 *  measured cream tone (r>230, g>225, b>200) so its remaining share of the
 *  painted preview frame can be counted. */
function isCreamPixel(r: number, g: number, b: number): boolean {
  return r > 230 && g > 225 && b > 200;
}

/** Share of a painted frame that is still letterbox cream, plus a rough
 *  content check so a blank/broken image cannot pass. Element screenshots
 *  snap to device pixels and can sample the img's own 1px border rows at
 *  fractional layout positions, so the 2px inset measures only the painted
 *  image content. */
function paintedPreviewStats(png: DecodedPng): {
  creamFraction: number;
  distinctColors: number;
} {
  const colors = new Set<number>();
  let cream = 0;
  let total = 0;
  const inset = 2;
  for (let y = inset; y < png.height - inset; y += 1) {
    for (let x = inset; x < png.width - inset; x += 1) {
      const offset = (y * png.width + x) * 4;
      const r = png.data[offset]!;
      const g = png.data[offset + 1]!;
      const b = png.data[offset + 2]!;
      if (isCreamPixel(r, g, b)) cream += 1;
      colors.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
      total += 1;
    }
  }
  return { creamFraction: cream / total, distinctColors: colors.size };
}

test.describe("New City reference composition", () => {
  for (const viewport of NEW_CITY_VIEWPORTS) {
    test(`fits and captures at ${viewport.width}x${viewport.height}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const screen = page.getByTestId("new-city-screen");
      await expect(screen).toBeVisible();
      await expect(page.getByTestId("new-city-preview")).toBeVisible();
      const groupCounts: Record<string, number> = {
        Template: 4,
        "Map size": 3,
        Economy: 2,
        "Drive on the": 2,
      };
      for (const [group, count] of Object.entries(groupCounts)) {
        await expect(
          page
            .getByRole("group", { name: group })
            .locator("input[type='radio']"),
        ).toHaveCount(count, { timeout: 5000 });
      }
      // Every required control, not just the first radio: all eleven
      // radios, the name field and the action button must sit inside the
      // viewport and inside every clipping container.
      await assertCompositionFits(page, [
        { selector: "[data-testid='new-city-screen']", count: 1 },
        { selector: "[data-testid='new-city-preview']", count: 1 },
        { selector: "input[name='template']", count: 4 },
        { selector: "input[name='mapSize']", count: 3 },
        { selector: "input[name='economy']", count: 2 },
        { selector: "input[name='drivingSide']", count: 2 },
        // The radios are visually hidden; their card labels are the visible
        // controls and must also fit the composition.
        { selector: ".choice-tile--template", count: 4 },
        { selector: ".choice-tile", count: 11 },
        { selector: "input[autocomplete='off']", count: 1 },
        { selector: "button[type='submit']", count: 1 },
        // The standalone screen renders only Create; Cancel exists solely in
        // the City-panel flow.
        { selector: ".new-city-actions button", count: 1 },
      ]);
      await expect(page.getByTestId("new-city-preview")).toBeVisible();
      const previewLoaded = await page.evaluate(() => {
        const image = document.querySelector(
          "[data-testid='new-city-preview']",
        ) as HTMLImageElement | null;
        return image === null || image.complete;
      });
      expect(previewLoaded).toBe(true);

      // The preview must be filled with map content for every template:
      // decode the painted frame and measure the baked cream letterbox
      // instead of trusting object-fit declarations.
      const preview = page.getByTestId("new-city-preview");
      for (const templateName of [
        "Blank Grid",
        "Crossroads",
        "Small Town",
        "West End, Vancouver",
      ]) {
        await page
          .getByRole("group", { name: "Template" })
          .getByRole("radio", { name: templateName })
          .check();
        await expect
          .poll(async () =>
            preview.evaluate((image: HTMLImageElement) => image.complete),
          )
          .toBe(true);
        const stats = paintedPreviewStats(
          await decodePng(await preview.screenshot()),
        );
        expect(
          stats.creamFraction,
          `${templateName} preview cream letterbox at ` +
            `${viewport.width}x${viewport.height}`,
        ).toBeLessThan(0.02);
        expect(
          stats.distinctColors,
          `${templateName} preview painted content`,
        ).toBeGreaterThan(16);
      }

      // The same letterbox rule applies to the four illustrated radio-card
      // thumbnails: a stretched image row previously repainted cream bands.
      const thumbs = page.locator(".choice-tile--template img");
      for (let i = 0; i < 4; i += 1) {
        const thumb = thumbs.nth(i);
        await expect
          .poll(async () =>
            thumb.evaluate((image: HTMLImageElement) => image.complete),
          )
          .toBe(true);
        const stats = paintedPreviewStats(
          await decodePng(await thumb.screenshot()),
        );
        expect(
          stats.creamFraction,
          `template thumbnail ${i} cream letterbox at ` +
            `${viewport.width}x${viewport.height}`,
        ).toBeLessThan(0.02);
        expect(
          stats.distinctColors,
          `template thumbnail ${i} painted content`,
        ).toBeGreaterThan(16);
      }

      await page.screenshot({
        path: testInfo.outputPath(
          `new-city-${viewport.width}x${viewport.height}.png`,
        ),
      });
    });
  }

  // When New City is opened over gameplay both actions exist; below the
  // 800 px row breakpoint (1024x768, 1280x720) they share one row and all
  // eleven tiles must still sit inside the card and viewport.
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
  ]) {
    test(`keeps Create and Cancel in bounds at ${viewport.width}x${viewport.height} from gameplay`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await createDefaultCity(page, "New City Actions");
      await openCommandDestination(page, "city");
      await page
        .getByTestId("panel-city")
        .getByRole("button", { name: "New City", exact: true })
        .click();
      await expect(page.getByTestId("new-city-screen")).toBeVisible();
      await assertCompositionFits(page, [
        { selector: ".choice-tile", count: 11 },
        { selector: ".new-city-actions button", count: 2 },
      ]);
    });
  }

  // Below the card's fit threshold the form column must scroll internally
  // (never overflow the card or document) and every action stays reachable.
  // body pins min-width:1024, so the tight case is a short viewport.
  test("scrolls internally and keeps actions reachable at 1024x560", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 560 });
    await page.goto("/");
    await expect(page.getByTestId("new-city-screen")).toBeVisible();
    const overflow = await page.evaluate(() => {
      const root = document.documentElement;
      return {
        horizontal: root.scrollWidth > root.clientWidth,
        vertical: root.scrollHeight > root.clientHeight,
      };
    });
    expect(overflow.horizontal).toBe(false);
    expect(overflow.vertical).toBe(false);
    const cardBox = await page.locator(".new-city-card").boundingBox();
    expect(cardBox).not.toBeNull();
    const create = page.getByRole("button", { name: /^Create city\b/i });
    await create.scrollIntoViewIfNeeded();
    const buttonBox = await create.boundingBox();
    expect(buttonBox).not.toBeNull();
    // Reachable means fully inside the card, not just technically scrollable.
    expect(buttonBox!.y).toBeGreaterThanOrEqual(cardBox!.y);
    expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(
      cardBox!.y + cardBox!.height,
    );
  });
});

test.describe("City Library reference composition", () => {
  for (const viewport of VIEWPORTS) {
    test(`fits and captures at ${viewport.width}x${viewport.height}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      // Multiple saved cities so the library list (and every row's rename,
      // Load, Delete, avatar and saved-time control) is measured, not just
      // a single-row card.
      await createDefaultCity(page, "Library Shot A");
      await createDefaultCity(page, "Library Shot B");
      await createDefaultCity(page, "Library Shot C");
      await page.goto("/");
      const library = page.getByTestId("city-library-screen");
      await expect(library).toBeVisible();
      await expect(library).toHaveCSS("background-image", /city-library\.webp/);
      await expect(library.locator("img[src*='app-icon']")).toBeVisible();
      const continueCard = library.locator(".city-library-continue");
      await expect(continueCard).toHaveText(/^\s*Continue /);
      // The Continue card names the newest saved city and its saved time.
      await expect(continueCard).toContainText("Library Shot C");
      await expect(continueCard.locator("time[datetime]")).toHaveCount(1);
      await expect(library.getByText("Your cities")).toBeVisible();
      // After a fresh reload no session is active, so every row carries a
      // Load button.
      await assertCompositionFits(page, [
        { selector: "[data-testid='city-library-screen']", count: 1 },
        { selector: ".city-library-card", count: 1 },
        { selector: "img[src*='app-icon']", count: 1 },
        { selector: ".city-library-continue", count: 1 },
        { selector: ".city-library-actions button", count: 2 },
        { selector: "[data-testid^='city-row-']", count: 3 },
        { selector: "[data-testid='city-avatar']", count: 3 },
        { selector: ".inline-name-value", count: 3 },
        { selector: ".inline-name-pencil", count: 3 },
        // One saved-time per row plus the Continue card timestamp.
        { selector: "time[datetime]", count: 4 },
        { selector: "button[aria-label^='Load ']", count: 3 },
        { selector: "[data-testid^='city-delete-']", count: 3 },
      ]);
      await page.screenshot({
        path: testInfo.outputPath(
          `city-library-${viewport.width}x${viewport.height}.png`,
        ),
      });
    });
  }
});

test.describe("Map sprite screenshots", () => {
  test("captures a Large map at Fit and at max zoom", async ({
    page,
  }, testInfo) => {
    await page.goto("/");
    await expect(page.getByTestId("new-city-screen")).toBeVisible();
    await page.getByLabel("City name").fill("Map Shot");
    await page.getByRole("radio", { name: "Small Town" }).check();
    await page
      .getByRole("group", { name: "Map size" })
      .getByRole("radio", { name: "Large" })
      .check();
    await page.getByRole("button", { name: /^Create city\b/i }).click();
    const canvas = page.locator("canvas[data-runtime-canvas='true']");
    await expect(canvas).toBeVisible();
    await page.waitForTimeout(500);

    // Large Fit: the whole 84x54 map at its strongest minification.
    const fit = await runtimeSnapshotOrNull(page);
    expect(fit?.camera ?? null).toBeNull();
    await captureFramePng(page, testInfo.outputPath("map-large-fit.png"));

    // Max zoom detail on a sprite-bearing area of the town.
    for (let step = 0; step < 24; step += 1) {
      await page.evaluate(() => {
        const runtime = (
          window as unknown as {
            __caelumRuntime?: {
              adjustCamera?: (action: { kind: "zoomIn" }) => unknown;
            };
          }
        ).__caelumRuntime;
        runtime?.adjustCamera?.({ kind: "zoomIn" });
      });
    }
    await page.evaluate(() => {
      const runtime = (
        window as unknown as {
          __caelumRuntime?: {
            adjustCamera?: (action: {
              kind: "centerOn";
              point: { x: number; y: number };
            }) => unknown;
          };
        }
      ).__caelumRuntime;
      runtime?.adjustCamera?.({ kind: "centerOn", point: { x: 49, y: 24 } });
    });
    await page.waitForTimeout(500);
    const zoomed = await runtimeSnapshotOrNull(page);
    expect(zoomed?.camera?.zoom).toBeGreaterThan(1);
    await captureFramePng(page, testInfo.outputPath("map-large-max-zoom.png"));
  });
});

/** Save the real rendered frame through the runtime capture seam. Page
 *  screenshots of the WebGPU canvas stay blank under software-rendering
 *  Chromium (the canvas never reaches the compositor), while
 *  debugCaptureFrame returns the true device output the pixel oracles use.
 *  The frame is mounted as a plain 2D canvas and screenshotted as DOM. */
async function captureFramePng(
  page: import("@playwright/test").Page,
  path: string,
): Promise<void> {
  const handle = await page.evaluateHandle(async () => {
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
    if (!shot) throw new Error("debugCaptureFrame returned no frame");
    const canvas = document.createElement("canvas");
    canvas.id = "capture-frame-view";
    canvas.width = shot.width;
    canvas.height = shot.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("2D context unavailable");
    const image = context.createImageData(shot.width, shot.height);
    image.data.set(shot.pixels);
    context.putImageData(image, 0, 0);
    document.body.appendChild(canvas);
    return canvas;
  });
  const canvasEl = handle.asElement();
  expect(canvasEl).not.toBeNull();
  await canvasEl!.screenshot({ path });
}

async function runtimeSnapshotOrNull(
  page: import("@playwright/test").Page,
): Promise<{ camera: { zoom: number } | null } | null> {
  return page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          getSnapshot?: () => { camera: { zoom: number } | null };
        };
      }
    ).__caelumRuntime;
    if (runtime?.getSnapshot === undefined) return null;
    return { camera: runtime.getSnapshot().camera };
  });
}
