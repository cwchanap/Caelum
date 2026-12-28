import { expect, test } from "@playwright/test";
import {
  BOARD_FRAME_OUTSET_PX,
  HUD_INSET,
  tileSize,
} from "../../src/render/boardTransform";
import { MAP_SIZES } from "../../src/scenario/sandbox";
import {
  clickMapTile,
  createDefaultCity,
  debugSetBudget,
  dragMapTiles,
  drainGameplayQueue,
  hoverMapTile,
  mapBoardScale,
  mapTileViewportPoint,
  mapWorldViewportPoint,
  measureDrawnFrameBounds,
  openCommandDestination,
  runtimeSnapshot,
  selectBuildLeaf,
  settleLayout,
} from "./helpers";
import { measureTextLine } from "./textRanges";

const desktopViewports = [
  { name: "compact", width: 1024, height: 768 },
  { name: "primary", width: 1280, height: 800 },
  { name: "wide", width: 1440, height: 900 },
] as const;

const shelfButtonIds = [
  "command-destination-build",
  "command-destination-lines",
  "command-destination-data",
  "command-destination-city",
  "command-tool-select",
  "command-tool-demolish",
] as const;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function boxesIntersect(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function expectInsideViewport(
  box: { x: number; y: number; width: number; height: number } | null,
  viewport: { width: number; height: number },
  label: string,
): asserts box is { x: number; y: number; width: number; height: number } {
  expect(box, `${label} has a bounding box`).not.toBeNull();
  expect(box!.height, `${label} is at least 44px high`).toBeGreaterThanOrEqual(
    44,
  );
  expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(-1);
  expect(box!.y, `${label} top edge`).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, `${label} right edge`).toBeLessThanOrEqual(
    viewport.width + 1,
  );
  expect(box!.y + box!.height, `${label} bottom edge`).toBeLessThanOrEqual(
    viewport.height + 1,
  );
}

for (const viewport of desktopViewports) {
  test(`docks the workspace beside the fitted map at ${viewport.width}px and restores full width on close`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await createDefaultCity(page, "Dock Geometry", "blankGrid");
    const canvas = page.locator("canvas[data-runtime-canvas='true']");
    const dock = page.getByTestId("workspace-dock");
    await expect(canvas).toBeVisible();
    await expect(dock).toHaveCount(0);

    const map = MAP_SIZES.small;
    const mapZoomFit = page.getByTestId("map-zoom-fit");
    const expectCanonicalFit = async (label: string, rendered = false) => {
      await settleLayout(page);
      await expect
        .poll(async () => (await runtimeSnapshot(page)).camera)
        .toBeNull();
      await expect(
        mapZoomFit,
        `${label}: Fit is disabled at canonical Fit`,
      ).toBeDisabled();
      const canvasBox = await canvas.boundingBox();
      expect(canvasBox, `${label}: canvas has a bounding box`).not.toBeNull();
      const safe = {
        left: canvasBox!.x,
        top: canvasBox!.y + HUD_INSET.top,
        right: canvasBox!.x + canvasBox!.width,
        bottom: canvasBox!.y + canvasBox!.height - HUD_INSET.bottom,
      };
      const topLeft = await mapWorldViewportPoint(canvas, { x: 0, y: 0 });
      const bottomRight = await mapWorldViewportPoint(canvas, {
        x: map.width * tileSize,
        y: map.height * tileSize,
      });
      expect(
        topLeft.x,
        `${label}: map left fits in the safe stage`,
      ).toBeGreaterThanOrEqual(safe.left - 1);
      expect(
        topLeft.y,
        `${label}: map top fits in the safe stage`,
      ).toBeGreaterThanOrEqual(safe.top - 1);
      expect(
        bottomRight.x,
        `${label}: map right fits in the safe stage`,
      ).toBeLessThanOrEqual(safe.right + 1);
      expect(
        bottomRight.y,
        `${label}: map bottom fits in the safe stage`,
      ).toBeLessThanOrEqual(safe.bottom + 1);
      expect(
        Math.abs(
          (topLeft.x + bottomRight.x) / 2 - (safe.left + safe.right) / 2,
        ),
        `${label}: map is centred horizontally in the safe stage`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          (topLeft.y + bottomRight.y) / 2 - (safe.top + safe.bottom) / 2,
        ),
        `${label}: map is centred vertically in the safe stage`,
      ).toBeLessThanOrEqual(1);
      if (rendered) {
        // Corroborate the camera-derived outer corners (interior ±
        // outset×scale) against the frame rectangle the renderer actually
        // drew in a captured frame (not a helper recompute).
        const outsetPx = BOARD_FRAME_OUTSET_PX * (await mapBoardScale(canvas));
        const drawn = await measureDrawnFrameBounds(page);
        expect(
          drawn,
          `${label}: rendered frame has a measurable frame`,
        ).not.toBeNull();
        expect(
          Math.abs(drawn!.left - (topLeft.x - outsetPx)),
          `${label}: drawn frame left matches the mapped outer corner`,
        ).toBeLessThanOrEqual(2);
        expect(
          Math.abs(drawn!.top - (topLeft.y - outsetPx)),
          `${label}: drawn frame top matches the mapped outer corner`,
        ).toBeLessThanOrEqual(2);
        expect(
          Math.abs(drawn!.right - (bottomRight.x + outsetPx)),
          `${label}: drawn frame right matches the mapped outer corner`,
        ).toBeLessThanOrEqual(2);
        expect(
          Math.abs(drawn!.bottom - (bottomRight.y + outsetPx)),
          `${label}: drawn frame bottom matches the mapped outer corner`,
        ).toBeLessThanOrEqual(2);
      }
    };

    const closedCanvas = await canvas.boundingBox();
    expect(closedCanvas).not.toBeNull();
    expect(Math.abs(closedCanvas!.x)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(closedCanvas!.x + closedCanvas!.width - viewport.width),
    ).toBeLessThanOrEqual(1);
    await expectCanonicalFit("dock closed", true);

    // A road tool stays armed when the Build workspace opens, so a map click
    // beside the dock proves the clickable area reaches the right map column.
    await selectBuildLeaf(page, "roads", "road-twoWay");
    const stableTile = { x: 10, y: 9 };
    await openCommandDestination(page, "build");
    await expect(dock).toBeVisible();
    const dockLeft = (await dock.boundingBox())!.x;

    // The canvas follows the stage's measured width on its next frame.
    await expect
      .poll(async () => {
        const box = await canvas.boundingBox();
        return box === null ? Number.POSITIVE_INFINITY : box.x + box.width;
      })
      .toBeLessThanOrEqual(dockLeft + 1);

    const openCanvas = await canvas.boundingBox();
    const dockBox = await dock.boundingBox();
    expect(openCanvas).not.toBeNull();
    expect(dockBox).not.toBeNull();
    expect(
      openCanvas!.x + openCanvas!.width,
      "canvas ends at the dock",
    ).toBeLessThanOrEqual(dockBox!.x + 1);
    expect(
      dockBox!.x + dockBox!.width,
      "dock stays inside the viewport",
    ).toBeLessThanOrEqual(viewport.width + 1);
    expect(openCanvas!.width).toBeLessThan(closedCanvas!.width - 1);
    // Canonical Fit refits into the docked stage without a compensating Fit
    // click: the camera stays null, Fit stays disabled, and the whole map is
    // centred inside the HUD-safe stage.
    await expectCanonicalFit("fit with dock open", true);

    // Render and hit-test agree right after the resize. Each poll attempt
    // re-hovers from the live transform, healing a hover that raced the
    // resize publish.
    await expect
      .poll(async () => {
        await hoverMapTile(canvas, stableTile);
        return (await runtimeSnapshot(page)).ui.hoverTile;
      })
      .toEqual(stableTile);

    // The far-right column is reachable immediately after opening, not only
    // after a compensating Fit click.
    const rightMostColumn = { x: map.width - 1, y: 9 };
    await expect
      .poll(async () => {
        await hoverMapTile(canvas, rightMostColumn);
        return (await runtimeSnapshot(page)).ui.hoverTile;
      })
      .toEqual(rightMostColumn);
    const overlay = page.getByTestId("map-text-overlay");
    const badge = overlay.locator('.map-text-item[data-kind="cursorBadge"]');
    await expect(badge).toHaveCount(1);
    const overlayBox = await overlay.boundingBox();
    const badgePoint = await mapTileViewportPoint(canvas, rightMostColumn);
    expect(overlayBox).not.toBeNull();
    expect(
      await badge.evaluate((element) =>
        Number.parseFloat((element as HTMLElement).style.left),
      ),
    ).toBeCloseTo(badgePoint.x - overlayBox!.x, 0);
    await clickMapTile(canvas, rightMostColumn);
    await expect
      .poll(async () => {
        const tiles = (await runtimeSnapshot(page)).state.map.tiles;
        return tiles.find(
          (tile) =>
            tile.x === rightMostColumn.x && tile.y === rightMostColumn.y,
        )?.kind;
      })
      .toBe("road");

    // Switching destinations with the dock open keeps Fit canonical: the
    // stage width is unchanged, so the tile keeps its viewport position
    // through each switch, and render and hit-test still agree afterwards.
    const fitSwitchBefore = await mapTileViewportPoint(canvas, stableTile);
    const fitSwitchScaleBefore = await mapBoardScale(canvas);
    await openCommandDestination(page, "lines");
    const fitLinesPoint = await mapTileViewportPoint(canvas, stableTile);
    expect(
      fitLinesPoint.x,
      "dock switch to Lines: tile keeps viewport x",
    ).toBeCloseTo(fitSwitchBefore.x, 0);
    expect(
      fitLinesPoint.y,
      "dock switch to Lines: tile keeps viewport y",
    ).toBeCloseTo(fitSwitchBefore.y, 0);
    expect(
      await mapBoardScale(canvas),
      "dock switch to Lines keeps the drawn CSS scale",
    ).toBeCloseTo(fitSwitchScaleBefore, 6);
    expect(
      (await runtimeSnapshot(page)).camera,
      "dock switch to Lines stays at canonical Fit",
    ).toBeNull();
    await openCommandDestination(page, "data");
    const fitDataPoint = await mapTileViewportPoint(canvas, stableTile);
    expect(
      fitDataPoint.x,
      "dock switch to Data: tile keeps viewport x",
    ).toBeCloseTo(fitSwitchBefore.x, 0);
    expect(
      fitDataPoint.y,
      "dock switch to Data: tile keeps viewport y",
    ).toBeCloseTo(fitSwitchBefore.y, 0);
    expect(
      await mapBoardScale(canvas),
      "dock switch to Data keeps the drawn CSS scale",
    ).toBeCloseTo(fitSwitchScaleBefore, 6);
    expect(
      (await runtimeSnapshot(page)).camera,
      "dock switch to Data stays at canonical Fit",
    ).toBeNull();
    await openCommandDestination(page, "build");
    const fitBackPoint = await mapTileViewportPoint(canvas, stableTile);
    expect(
      fitBackPoint.x,
      "dock switch back to Build: tile keeps viewport x",
    ).toBeCloseTo(fitSwitchBefore.x, 0);
    expect(
      fitBackPoint.y,
      "dock switch back to Build: tile keeps viewport y",
    ).toBeCloseTo(fitSwitchBefore.y, 0);
    expect(
      await mapBoardScale(canvas),
      "dock switch back to Build keeps the drawn CSS scale",
    ).toBeCloseTo(fitSwitchScaleBefore, 6);
    expect(
      (await runtimeSnapshot(page)).camera,
      "dock switch back to Build stays at canonical Fit",
    ).toBeNull();
    await expect
      .poll(async () => {
        await hoverMapTile(canvas, stableTile);
        return (await runtimeSnapshot(page)).ui.hoverTile;
      })
      .toEqual(stableTile);
    await expectCanonicalFit("fit through dock switches");

    await page.getByRole("button", { name: "Close Build" }).click();
    await expect(dock).toHaveCount(0);
    await expect
      .poll(async () =>
        Math.abs(((await canvas.boundingBox())?.width ?? 0) - viewport.width),
      )
      .toBeLessThanOrEqual(1);
    await expectCanonicalFit("dock closed again");

    // An explicit Fit after zooming with the dock open restores canonical
    // Fit; closing the dock then refits the full stage, still without a
    // manual pixel-compensating click.
    await page.getByTestId("map-zoom-in").click();
    await expect
      .poll(async () => (await runtimeSnapshot(page)).camera?.zoom ?? 1)
      .toBeGreaterThan(1);
    await openCommandDestination(page, "build");
    await expect(dock).toBeVisible();
    await expect(mapZoomFit).toBeEnabled();
    await mapZoomFit.click();
    await expectCanonicalFit("explicit fit with dock open");
    await page.getByRole("button", { name: "Close Build" }).click();
    await expect(dock).toHaveCount(0);
    await expect
      .poll(async () =>
        Math.abs(((await canvas.boundingBox())?.width ?? 0) - viewport.width),
      )
      .toBeLessThanOrEqual(1);
    await expectCanonicalFit("explicit fit dock closed");

    // A zoomed view survives the dock round trip without moving either.
    await page.getByTestId("map-zoom-in").click();
    await page.getByTestId("map-zoom-in").click();
    await expect
      .poll(async () => (await runtimeSnapshot(page)).camera?.zoom ?? 1)
      .toBeGreaterThan(1);
    const zoomedTile = { x: 14, y: 9 };
    const zoomedBefore = await mapTileViewportPoint(canvas, zoomedTile);
    const zoomedScaleBefore = await mapBoardScale(canvas);
    await openCommandDestination(page, "build");
    const zoomedOpen = await mapTileViewportPoint(canvas, zoomedTile);
    expect(zoomedOpen.x, "zoomed dock open: tile keeps viewport x").toBeCloseTo(
      zoomedBefore.x,
      0,
    );
    expect(zoomedOpen.y, "zoomed dock open: tile keeps viewport y").toBeCloseTo(
      zoomedBefore.y,
      0,
    );
    expect(
      await mapBoardScale(canvas),
      "zoomed dock open keeps the drawn CSS scale",
    ).toBeCloseTo(zoomedScaleBefore, 6);
    await expect
      .poll(async () => {
        await hoverMapTile(canvas, zoomedTile);
        return (await runtimeSnapshot(page)).ui.hoverTile;
      })
      .toEqual(zoomedTile);
    // A destination switch keeps the zoomed view still too.
    await openCommandDestination(page, "lines");
    const zoomedLinesPoint = await mapTileViewportPoint(canvas, zoomedTile);
    expect(
      zoomedLinesPoint.x,
      "zoomed dock switch: tile keeps viewport x",
    ).toBeCloseTo(zoomedBefore.x, 0);
    expect(
      zoomedLinesPoint.y,
      "zoomed dock switch: tile keeps viewport y",
    ).toBeCloseTo(zoomedBefore.y, 0);
    expect(
      await mapBoardScale(canvas),
      "zoomed dock switch keeps the drawn CSS scale",
    ).toBeCloseTo(zoomedScaleBefore, 6);
    await openCommandDestination(page, "build");
    const zoomedBackPoint = await mapTileViewportPoint(canvas, zoomedTile);
    expect(
      zoomedBackPoint.x,
      "zoomed dock switch back: tile keeps viewport x",
    ).toBeCloseTo(zoomedBefore.x, 0);
    expect(
      zoomedBackPoint.y,
      "zoomed dock switch back: tile keeps viewport y",
    ).toBeCloseTo(zoomedBefore.y, 0);
    expect(
      await mapBoardScale(canvas),
      "zoomed dock switch back keeps the drawn CSS scale",
    ).toBeCloseTo(zoomedScaleBefore, 6);
    await expect
      .poll(async () => {
        await hoverMapTile(canvas, zoomedTile);
        return (await runtimeSnapshot(page)).ui.hoverTile;
      })
      .toEqual(zoomedTile);
    await page.getByRole("button", { name: "Close Build" }).click();
    await expect(dock).toHaveCount(0);
    await expect
      .poll(async () =>
        Math.abs(((await canvas.boundingBox())?.width ?? 0) - viewport.width),
      )
      .toBeLessThanOrEqual(1);
    const zoomedClosed = await mapTileViewportPoint(canvas, zoomedTile);
    expect(
      zoomedClosed.x,
      "zoomed dock close: tile keeps viewport x",
    ).toBeCloseTo(zoomedBefore.x, 0);
    expect(
      zoomedClosed.y,
      "zoomed dock close: tile keeps viewport y",
    ).toBeCloseTo(zoomedBefore.y, 0);
    expect(
      await mapBoardScale(canvas),
      "zoomed dock close keeps the drawn CSS scale",
    ).toBeCloseTo(zoomedScaleBefore, 6);
  });
}

const shelfBandViewports = [
  { width: 1024, height: 768 },
  { width: 1360, height: 768 },
] as const;

for (const viewport of shelfBandViewports) {
  test(`keeps the open dock shelf inside the bottom HUD band at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await createDefaultCity(page, "Shelf Band", "blankGrid");
    const canvas = page.locator("canvas[data-runtime-canvas='true']");
    const shelf = page.getByTestId("command-shelf");
    const dock = page.getByTestId("workspace-dock");
    await expect(canvas).toBeVisible();

    await openCommandDestination(page, "build");
    await expect(dock).toBeVisible();
    const dockLeft = (await dock.boundingBox())!.x;
    await expect
      .poll(async () => {
        const box = await canvas.boundingBox();
        return box === null ? Number.POSITIVE_INFINITY : box.x + box.width;
      })
      .toBeLessThanOrEqual(dockLeft + 1);

    const shelfButtonIds = [
      "command-destination-build",
      "command-destination-lines",
      "command-destination-data",
      "command-destination-city",
      "command-tool-select",
      "command-tool-demolish",
    ] as const;

    const expectShelfInSafeBand = async (label: string) => {
      const canvasBox = await canvas.boundingBox();
      const shelfBox = await shelf.boundingBox();
      const zoomBox = await page.locator(".board-zoom").boundingBox();
      expect(canvasBox, `${label}: canvas has a bounding box`).not.toBeNull();
      expect(shelfBox, `${label}: shelf has a bounding box`).not.toBeNull();
      expect(
        zoomBox,
        `${label}: zoom controls have a bounding box`,
      ).not.toBeNull();
      const canvasBottom = canvasBox!.y + canvasBox!.height;
      expect(
        boxesIntersect(shelfBox!, zoomBox!),
        `${label}: shelf stays clear of the zoom controls`,
      ).toBe(false);
      expect(
        shelfBox!.y,
        `${label}: shelf top stays inside the bottom HUD band`,
      ).toBeGreaterThanOrEqual(canvasBottom - HUD_INSET.bottom - 1);
      expect(
        shelfBox!.y + shelfBox!.height,
        `${label}: shelf bottom stays above the stage floor`,
      ).toBeLessThanOrEqual(canvasBottom - 12 + 1);
      for (const id of shelfButtonIds) {
        const buttonBox = await page.getByTestId(id).boundingBox();
        expect(buttonBox, `${label}: ${id} is visible`).not.toBeNull();
        expect(
          buttonBox!.height,
          `${label}: ${id} keeps its 44px target`,
        ).toBeGreaterThanOrEqual(43.5);
        expect(
          buttonBox!.width,
          `${label}: ${id} keeps a 44px-wide target`,
        ).toBeGreaterThanOrEqual(43.5);
        expect(
          buttonBox!.y + buttonBox!.height,
          `${label}: ${id} stays inside the shelf band`,
        ).toBeLessThanOrEqual(shelfBox!.y + shelfBox!.height + 1);
      }
    };

    const expectTileClearOfShelf = async (
      tile: { x: number; y: number },
      label: string,
    ) => {
      const point = await mapTileViewportPoint(canvas, tile);
      const top = await page.evaluate(({ x, y }) => {
        const element = document.elementFromPoint(x, y);
        return {
          shelf: element?.closest('[data-testid="command-shelf"]') !== null,
          canvas: element?.tagName === "CANVAS",
        };
      }, point);
      expect(
        top.shelf,
        `${label}: tile ${tile.x},${tile.y} is not covered by the shelf`,
      ).toBe(false);
      expect(
        top.canvas,
        `${label}: tile ${tile.x},${tile.y} hit-tests to the canvas`,
      ).toBe(true);
    };

    await expectShelfInSafeBand("fit");
    await expectTileClearOfShelf({ x: 14, y: 17 }, "fit");

    await page.getByTestId("map-zoom-in").click();
    await page.getByTestId("map-zoom-in").click();
    const zoomedCamera = (await runtimeSnapshot(page)).camera;
    expect(zoomedCamera?.zoom ?? 1).toBeGreaterThan(1);
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(async () => (await runtimeSnapshot(page)).camera?.center.y ?? 0)
      .toBeGreaterThan(zoomedCamera!.center.y);

    await expectShelfInSafeBand("zoomed and panned");
    // At 1360 the zoomed/panned map legitimately draws under the bottom HUD
    // band; the reproduced regression is the 1024px case where the old
    // two-row shelf extended above that band and covered this tile.
    if (viewport.width === 1024) {
      await expectTileClearOfShelf({ x: 14, y: 17 }, "zoomed and panned");
    }

    const preservedCamera = (await runtimeSnapshot(page)).camera;
    // HPA-977 passive resize: dock transitions rebase the camera to preserve
    // the drawn pixels, so the camera object legitimately changes while the
    // view's center point keeps its exact viewport position.
    const anchorWorld = {
      x: preservedCamera!.center.x * tileSize,
      y: preservedCamera!.center.y * tileSize,
    };
    const anchorBefore = await mapWorldViewportPoint(canvas, anchorWorld);
    const anchorScaleBefore = await mapBoardScale(canvas);
    await page.getByRole("button", { name: "Close Build" }).click();
    await expect(dock).toHaveCount(0);
    await expect
      .poll(async () =>
        Math.abs(((await canvas.boundingBox())?.width ?? 0) - viewport.width),
      )
      .toBeLessThanOrEqual(1);
    const anchorAfterClose = await mapWorldViewportPoint(canvas, anchorWorld);
    expect(
      anchorAfterClose.x,
      "dock close keeps the view's viewport x",
    ).toBeCloseTo(anchorBefore.x, 0);
    expect(
      anchorAfterClose.y,
      "dock close keeps the view's viewport y",
    ).toBeCloseTo(anchorBefore.y, 0);
    expect(
      await mapBoardScale(canvas),
      "dock close keeps the drawn CSS scale",
    ).toBeCloseTo(anchorScaleBefore, 6);

    await openCommandDestination(page, "build");
    await expect(dock).toBeVisible();
    const anchorAfterReopen = await mapWorldViewportPoint(canvas, anchorWorld);
    expect(
      anchorAfterReopen.x,
      "dock reopen keeps the view's viewport x",
    ).toBeCloseTo(anchorBefore.x, 0);
    expect(
      anchorAfterReopen.y,
      "dock reopen keeps the view's viewport y",
    ).toBeCloseTo(anchorBefore.y, 0);
    expect(
      await mapBoardScale(canvas),
      "dock reopen keeps the drawn CSS scale",
    ).toBeCloseTo(anchorScaleBefore, 6);
    await expectShelfInSafeBand("reopened");
  });
}

test("keeps Fit clickable at 1366px with the dock open and a Coverage badge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await createDefaultCity(page, "Shelf Clearance", "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const shelf = page.getByTestId("command-shelf");
  const fit = page.getByTestId("map-zoom-fit");
  await expect(canvas).toBeVisible();

  await openCommandDestination(page, "data");
  await page.locator('[data-overlay="coverage"]').click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).ui.activeOverlay)
    .toBe("coverage");
  await settleLayout(page);

  // The reported gesture: zoom in, then click Fit's right edge, which the
  // centred shelf used to cover. The raw pointer click proves the hit test.
  await page.getByTestId("map-zoom-in").click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).camera?.zoom ?? 1)
    .toBeGreaterThan(1);
  const fitBox = await fit.boundingBox();
  expect(fitBox, "Fit has a bounding box").not.toBeNull();
  const insideFit = {
    x: fitBox!.x + fitBox!.width - 4,
    y: fitBox!.y + fitBox!.height / 2,
  };
  expect(
    await page.evaluate(
      ({ x, y }) =>
        document
          .elementFromPoint(x, y)
          ?.closest('[data-testid="map-zoom-fit"]') !== null,
      insideFit,
    ),
    "Fit's right edge hit-tests to Fit, not the shelf",
  ).toBe(true);
  await page.mouse.click(insideFit.x, insideFit.y);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).camera)
    .toBeNull();

  const canvasBox = await canvas.boundingBox();
  const shelfBox = await shelf.boundingBox();
  const zoomBox = await page.locator(".board-zoom").boundingBox();
  expect(canvasBox).not.toBeNull();
  expect(shelfBox).not.toBeNull();
  expect(zoomBox).not.toBeNull();
  expect(
    boxesIntersect(shelfBox!, zoomBox!),
    "shelf stays clear of the bottom-left zoom controls with the overlay badge active",
  ).toBe(false);
  expect(
    shelfBox!.x,
    "shelf keeps clear spacing from the zoom controls",
  ).toBeGreaterThanOrEqual(zoomBox!.x + zoomBox!.width + 8);

  const canvasBottom = canvasBox!.y + canvasBox!.height;
  expect(
    shelfBox!.y,
    "shelf top stays inside the bottom HUD band",
  ).toBeGreaterThanOrEqual(canvasBottom - HUD_INSET.bottom - 1);
  expect(
    shelfBox!.y + shelfBox!.height,
    "shelf bottom stays above the stage floor",
  ).toBeLessThanOrEqual(canvasBottom - 12 + 1);
  for (const id of shelfButtonIds) {
    const buttonBox = await page.getByTestId(id).boundingBox();
    expect(buttonBox, `${id} is visible`).not.toBeNull();
    expect(
      buttonBox!.height,
      `${id} keeps its 44px target`,
    ).toBeGreaterThanOrEqual(43.5);
    expect(
      buttonBox!.width,
      `${id} keeps a 44px-wide target`,
    ).toBeGreaterThanOrEqual(43.5);
  }
});

for (const viewport of desktopViewports) {
  test(`keeps the command shelf and panel inside the ${viewport.name} desktop width (${viewport.width}x${viewport.height})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await createDefaultCity(page);

    await expect(page.getByTestId("game-shell")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth <= window.innerWidth &&
            document.documentElement.scrollHeight <= window.innerHeight,
        ),
      )
      .toBe(true);

    await expect(page.getByTestId("command-tool-select")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    for (const destination of ["build", "lines", "data", "city"] as const) {
      await expect(
        page.getByTestId(`command-destination-${destination}`),
      ).toBeVisible();
    }
    await expect(page.getByTestId("command-panel")).toHaveCount(0);

    // The topbar slide-in can still be unwinding a sub-pixel transform when
    // the boxes below are read; wait for it so heights report the settled
    // 44px rather than a mid-flight compositor quad.
    await page.getByTestId("topbar").evaluate(async (topbar) => {
      await Promise.all(
        topbar
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished.catch(() => undefined)),
      );
    });

    const shelf = page.getByTestId("command-shelf");
    for (const id of [
      "command-destination-build",
      "command-destination-lines",
      "command-destination-data",
      "command-destination-city",
      "command-tool-select",
      "command-tool-demolish",
    ]) {
      expectInsideViewport(
        await page.getByTestId(id).boundingBox(),
        viewport,
        id,
      );
    }
    expectInsideViewport(
      await page.locator('[data-action="pause"]').boundingBox(),
      viewport,
      "pause",
    );
    for (const speed of [1, 2, 4]) {
      expectInsideViewport(
        await page.locator(`[data-speed="${speed}"]`).boundingBox(),
        viewport,
        `${speed}x speed`,
      );
    }

    const canvas = page.locator("canvas[data-runtime-canvas='true']");
    const canvasBox = await canvas.boundingBox();
    const shelfBox = await shelf.boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(shelfBox).not.toBeNull();
    expect(canvasBox!.height).toBeGreaterThanOrEqual(viewport.height - 1);
    expect(shelfBox!.y).toBeGreaterThanOrEqual(
      viewport.height - HUD_INSET.bottom - 1,
    );
    expect(shelfBox!.y + shelfBox!.height).toBeLessThanOrEqual(
      viewport.height + 1,
    );

    await openCommandDestination(page, "build");
    const panel = page.getByTestId("command-panel");
    const dock = page.getByTestId("workspace-dock");
    const panelBox = await panel.boundingBox();
    const dockBox = await dock.boundingBox();
    const topbarBox = await page.getByTestId("topbar").boundingBox();
    const openShelfBox = await shelf.boundingBox();
    expect(panelBox).not.toBeNull();
    expect(dockBox).not.toBeNull();
    expect(topbarBox).not.toBeNull();
    expect(openShelfBox).not.toBeNull();
    expect(panelBox!.y).toBeGreaterThanOrEqual(
      topbarBox!.y + topbarBox!.height - 1,
    );
    expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(
      viewport.height + 1,
    );
    expect(panelBox!.x).toBeGreaterThanOrEqual(-1);
    expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(
      viewport.width + 1,
    );
    expect(
      boxesIntersect(openShelfBox!, dockBox!),
      "the shelf stays in the map column, clear of the dock",
    ).toBe(false);

    await expect(page.getByTestId("command-plate-grid")).toBeVisible();
    await expect
      .poll(() =>
        page
          .getByTestId("command-plate-grid")
          .locator("img")
          .evaluateAll((images) =>
            images.map((image) => {
              const plate = image as HTMLImageElement;
              return {
                complete: plate.complete,
                naturalWidth: plate.naturalWidth,
                naturalHeight: plate.naturalHeight,
              };
            }),
          ),
      )
      .toEqual([
        { complete: true, naturalWidth: 256, naturalHeight: 256 },
        { complete: true, naturalWidth: 256, naturalHeight: 256 },
        { complete: true, naturalWidth: 256, naturalHeight: 256 },
        { complete: true, naturalWidth: 256, naturalHeight: 256 },
      ]);
    await expect(
      page.getByTestId("command-plate-grid").getByRole("button"),
    ).toHaveText(["Roads", "Transit", "Zones", "Buildings"]);

    const population = page.getByTestId("topbar").locator(".readout", {
      hasText: "Population",
    });
    const avgWait = page.getByTestId("topbar").locator(".readout", {
      hasText: "Avg Wait",
    });
    await expect(population).toBeVisible();
    await expect(avgWait).toBeVisible();
  });

  test(`keeps the map zoom controls clickable clear of the dock at ${viewport.name} (${viewport.width}x${viewport.height})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await createDefaultCity(page);

    const zoomControls = [
      page.getByTestId("map-zoom-in"),
      page.getByTestId("map-zoom-out"),
      page.getByTestId("map-zoom-fit"),
    ] as const;
    const zoomFit = page.getByTestId("map-zoom-fit");
    const board = page.getByTestId("game-canvas-host");
    const shelf = page.getByTestId("command-shelf");
    const camera = async () => (await runtimeSnapshot(page)).camera;

    await expect(zoomFit).toBeDisabled();
    await page.getByTestId("map-zoom-in").click();
    await expect(zoomFit).toBeEnabled();
    await expect.poll(camera).not.toBeNull();

    await page.getByTestId("map-zoom-out").click();
    await expect.poll(camera).toBeNull();
    await expect(zoomFit).toBeDisabled();
    await page.getByTestId("map-zoom-in").click();
    await expect(zoomFit).toBeEnabled();

    const expectZoomControlsClear = async () => {
      const boardBox = await board.boundingBox();
      const shelfBox = await shelf.boundingBox();
      expect(boardBox).not.toBeNull();
      expect(shelfBox).not.toBeNull();
      const boardBottom = boardBox!.y + boardBox!.height;
      const safeBandTop = boardBottom - HUD_INSET.bottom;
      // The zoom group is a vertical bottom-left stack (+, −, Fit top to
      // bottom at one left edge), entirely inside the bottom HUD band.
      const zoomBoxes = await Promise.all(
        zoomControls.map((control) => control.boundingBox()),
      );
      for (const box of zoomBoxes) {
        expect(box, "zoom button has a bounding box").not.toBeNull();
      }
      for (let index = 1; index < zoomBoxes.length; index += 1) {
        expect(
          zoomBoxes[index]!.y,
          "zoom buttons stack vertically in order",
        ).toBeGreaterThanOrEqual(
          zoomBoxes[index - 1]!.y + zoomBoxes[index - 1]!.height - 1,
        );
        expect(
          Math.abs(zoomBoxes[index]!.x - zoomBoxes[0]!.x),
          "zoom buttons share one left edge",
        ).toBeLessThanOrEqual(1);
      }
      for (const button of zoomControls) {
        const testid = await button.getAttribute("data-testid");
        const box = await button.boundingBox();
        expect(box, `${testid} has a bounding box`).not.toBeNull();
        expect(
          box!.y,
          `${testid} stays inside the bottom safe band`,
        ).toBeGreaterThanOrEqual(safeBandTop - 1);
        expect(
          box!.y + box!.height,
          `${testid} stays inside the bottom safe band`,
        ).toBeLessThanOrEqual(boardBottom + 1);
        expect(
          boxesIntersect(box!, shelfBox!),
          `${testid} must not intersect the command shelf`,
        ).toBe(false);
        const hit = await button.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const target = document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          );
          return target === element || element.contains(target);
        });
        expect(hit, `${testid} is the hit target at its centre`).toBe(true);
      }
    };
    await expectZoomControlsClear();

    await openCommandDestination(page, "data");
    const dataPanel = page.getByTestId("panel-data");
    // Overlay tiles carry their meaning text straight from the catalog.
    await expect(
      dataPanel.getByText(
        "Darker red means private cars fill more of this road's room.",
      ),
    ).toBeVisible();
    await dataPanel
      .getByRole("group", { name: "Overlays" })
      .getByRole("button", { name: /^Traffic/ })
      .click();
    await expect(
      page.getByTestId("command-destination-data").locator(".chip"),
    ).toBeVisible();
    await expectZoomControlsClear();
    await page.getByRole("button", { name: "Close Data" }).click();

    await expect(page.getByTestId("command-active-mode")).toBeVisible();
    await zoomFit.click();
    await expect.poll(camera).toBeNull();
    await expectZoomControlsClear();
  });
}

test("navigates the command shelf and plate grid with the keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);

  const destinations = ["build", "lines", "data", "city"] as const;
  await page.getByTestId("command-destination-build").focus();
  await expect(page.getByTestId("command-destination-build")).toBeFocused();
  for (const destination of destinations.slice(1)) {
    await page.keyboard.press("Tab");
    await expect(
      page.getByTestId(`command-destination-${destination}`),
    ).toBeFocused();
  }

  const build = page.getByTestId("command-destination-build");
  await build.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "build",
  );

  const roads = page.getByTestId("command-plate-roads");
  const transit = page.getByTestId("command-plate-transit");
  const zones = page.getByTestId("command-plate-zones");
  const buildings = page.getByTestId("command-plate-buildings");
  await roads.focus();
  await page.keyboard.press("ArrowRight");
  await expect(transit).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(buildings).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(zones).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(roads).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await expect(build).toBeFocused();
});

test("completes a Lines lifecycle while the destination stays pinned", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  const stops = [
    { x: 5, y: 3 },
    { x: 9, y: 3 },
  ] as const;
  for (const stop of stops) await clickMapTile(canvas, stop);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  // The dock header is the only title: the draft retitles it.
  await expect(
    page.getByRole("heading", { name: "New bus line" }),
  ).toBeVisible();
  for (const destination of ["build", "data", "city"] as const) {
    await expect(
      page.getByTestId(`command-destination-${destination}`),
    ).toHaveAttribute("aria-disabled", "true");
  }
  for (const tool of ["select", "demolish"] as const) {
    await expect(page.getByTestId(`command-tool-${tool}`)).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  }

  for (const stop of stops) await clickMapTile(canvas, stop);
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    /connected/i,
  );
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await expect(page.getByTestId("command-tool-select")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("lines-list")).toBeFocused();

  const created = (await runtimeSnapshot(page)).state.transit.routes.at(-1);
  expect(created).toBeDefined();
  const routeId = created!.id;
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.find(
        (candidate) => candidate.id === routeId,
      );
      return route?.vehicleIds.length ?? 0;
    })
    .toBeGreaterThan(0);
  const routeName = page.getByTestId(`route-name-${routeId}`);
  await expect(routeName).toHaveText(created!.name);
  await page.getByRole("button", { name: `Rename ${created!.name}` }).click();
  await page.getByTestId(`route-name-${routeId}`).fill("Harbour Shuttle");
  await page.keyboard.press("Enter");
  const differentColor = created!.color === "#2867b2" ? "#2e9e5b" : "#2867b2";
  await page.getByTestId(`route-recolor-${routeId}`).click();
  await page.getByTestId(`route-color-${routeId}-${differentColor}`).click();
  await page.getByTestId(`route-toggle-${routeId}`).click();
  await expect
    .poll(async () => {
      const snapshot = await runtimeSnapshot(page);
      const route = snapshot.state.transit.routes.find(
        (candidate) => candidate.id === routeId,
      );
      return {
        name: route?.name,
        color: route?.color,
        active: route?.active,
      };
    })
    .toEqual({ name: "Harbour Shuttle", color: differentColor, active: false });

  await page
    .getByRole("button", { name: "Edit route Harbour Shuttle" })
    .click();
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("route-draft")).toHaveCount(0);
  await expect(page.getByTestId("lines-list")).toBeFocused();

  await page.getByRole("button", { name: "Rename Harbour Shuttle" }).click();
  const renamed = page.getByTestId(`route-name-${routeId}`);
  await renamed.fill("Temporary Name");
  await renamed.press("Escape");
  await expect(page.getByTestId(`route-name-${routeId}`)).toHaveText(
    "Harbour Shuttle",
  );
  await expect(page.getByTestId("panel-lines")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await settleLayout(page);
  await clickMapTile(canvas, stops[0]);
  await expect(page.getByTestId("panel-inspect")).toBeVisible();
  await clickMapTile(canvas, { x: 1, y: 1 });
  await expect(page.getByTestId("panel-inspect")).toHaveCount(0);
  await expect(page.getByTestId("command-panel")).toHaveCount(0);

  await openCommandDestination(page, "lines");
  await page.getByTestId(`route-toggle-${routeId}`).click();
  // Reactivating the line keeps the fleet started by Save & run.
  await expect(page.getByTestId(`route-status-${routeId}`)).toHaveText(
    "Running",
  );
  const deleteButton = page.getByTestId(`route-delete-${routeId}`);
  await deleteButton.click();
  await deleteButton.click();
  await expect(page.getByTestId(`route-name-${routeId}`)).toHaveCount(0);
  await expect
    .poll(async () =>
      (await runtimeSnapshot(page)).state.transit.routes.some(
        (route) => route.id === routeId,
      ),
    )
    .toBe(false);
});

test("hints blocked shelf commands while a route draft owns the dock", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  const stops = [
    { x: 5, y: 3 },
    { x: 9, y: 3 },
  ] as const;
  for (const stop of stops) await clickMapTile(canvas, stop);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  await expect(
    page.getByRole("heading", { name: "New bus line" }),
  ).toBeVisible();

  const stageNotice = page.getByTestId("route-draft-blocked-notice");
  const shelf = page.getByTestId("command-shelf");
  const shelfHeight = (await shelf.boundingBox())!.height;

  // The live region stays mounted but silent before any blocked attempt.
  await expect(stageNotice).toHaveText("");

  // × collapses the dock without cancelling; the draft and the nonempty
  // sr-only gate description survive.
  await page.getByRole("button", { name: "Close Lines" }).click();
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  const gate = page.getByTestId("route-draft-shelf-gate");
  await expect(gate).toBeAttached();
  expect((await gate.textContent())!.trim().length).toBeGreaterThan(0);

  // A real keyboard activation of the aria-disabled Build trigger surfaces
  // the live notice while the dock is closed, without moving the shelf.
  const build = page.getByTestId("command-destination-build");
  await expect(build).toHaveAttribute("aria-disabled", "true");
  await build.focus();
  await page.keyboard.press("Enter");
  await expect(stageNotice).toHaveText(
    "Save or cancel this line before changing commands",
  );
  expect((await shelf.boundingBox())!.height).toBe(shelfHeight);

  // The window keyboard shortcut (Demolish key) is blocked the same way:
  // the shortcut path routes to the runtime's draft guard like the shelf
  // activation above. Reopen first so the notice must come from this path.
  await openCommandDestination(page, "lines");
  await expect(stageNotice).toHaveText("");
  await page.getByRole("button", { name: "Close Lines" }).click();
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await page.keyboard.press("d");
  await expect(stageNotice).toHaveText(
    "Save or cancel this line before changing commands",
  );

  // Reopening Lines is allowed and clears the stale notice.
  await openCommandDestination(page, "lines");
  await expect(
    page.getByRole("heading", { name: "New bus line" }),
  ).toBeVisible();
  await expect(stageNotice).toHaveText("");
});

test("shows road previews at the cursor and a dismissible failed commit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const tile = { x: 2, y: 10 } as const;
  const dragEnd = { x: 4, y: 10 } as const;

  await selectBuildLeaf(page, "roads", "road-twoWay");
  const overlay = page.getByTestId("map-text-overlay");
  const badge = overlay.locator('.map-text-item[data-kind="cursorBadge"]');
  const feedback = page.getByTestId("action-feedback");

  async function expectBadgeAt(currentTile: { x: number; y: number }) {
    await expect
      .poll(async () => {
        const ui = (await runtimeSnapshot(page)).ui;
        return ui.drag?.current ?? ui.hoverTile;
      })
      .toEqual(currentTile);
    await expect(badge).toHaveCount(1);
    const point = await mapTileViewportPoint(canvas, currentTile);
    const overlayBox = await overlay.boundingBox();
    expect(overlayBox).not.toBeNull();
    const anchorX = await badge.evaluate((element) =>
      Number.parseFloat((element as HTMLElement).style.left),
    );
    expect(anchorX).toBeCloseTo(point.x - overlayBox!.x, 0);
  }

  await hoverMapTile(canvas, tile);
  await expect(badge).toContainText("$100");
  await expectBadgeAt(tile);
  await expect(feedback).toHaveCount(0);
  await expect(page.getByTestId("rejection-banner")).toHaveCount(0);
  await expect(page.getByTestId("road-mutation-notice")).toHaveCount(0);

  const startPoint = await mapTileViewportPoint(canvas, tile);
  const endPoint = await mapTileViewportPoint(canvas, dragEnd);
  await page.mouse.move(startPoint.x, startPoint.y);
  await page.mouse.down();
  await page.mouse.move(endPoint.x, endPoint.y, { steps: 8 });
  await expect(badge).toContainText("$300");
  await expectBadgeAt(dragEnd);
  await page.mouse.up();
  await expect(feedback).toHaveCount(0);

  const rejectedTile = { x: 8, y: 10 };
  await hoverMapTile(canvas, rejectedTile);
  await expect(badge).toContainText("$100");
  await expectBadgeAt(rejectedTile);

  // Zeroing the budget changes the world the resolved preview was computed
  // against: the runtime re-requests the armed mutation and the badge flips
  // to the rejection on the same tile, without the pointer moving again.
  await debugSetBudget(page, 0);
  await expect(badge).toHaveClass(/map-text-warning/);
  await expect(badge).toContainText("Needs $100; only $0 is available. ⊘");
  await expectBadgeAt(rejectedTile);
  await expect(feedback).toHaveCount(0);

  await clickMapTile(canvas, rejectedTile);
  await expect(feedback).toHaveCount(1);
  await expect(feedback).toHaveAttribute("data-source", "rejection");
  await expect(feedback).toContainText("available");
  await expect(feedback.getByRole("button", { name: "Dismiss" })).toHaveCount(
    1,
  );
  await expect(page.getByTestId("rejection-banner")).toHaveCount(0);
  await expect(page.getByTestId("road-mutation-notice")).toHaveCount(0);

  await feedback.getByRole("button", { name: "Dismiss" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-tool-select")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("action-feedback")).toHaveCount(0);
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
});

test("keeps the Dismiss control inside the feedback band with long details", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const slot = page.getByTestId("action-feedback-slot");
  const feedback = page.getByTestId("action-feedback");
  const dismiss = feedback.getByRole("button", { name: "Dismiss" });

  const expectDismissContained = async () => {
    const slotBox = await slot.boundingBox();
    const toastBox = await feedback.boundingBox();
    const dismissBox = await dismiss.boundingBox();
    expect(slotBox, "feedback band has a bounding box").not.toBeNull();
    expect(toastBox, "feedback toast has a bounding box").not.toBeNull();
    expect(dismissBox, "Dismiss has a bounding box").not.toBeNull();
    expect(
      dismissBox!.x,
      "Dismiss left inside the toast",
    ).toBeGreaterThanOrEqual(toastBox!.x);
    expect(
      dismissBox!.x + dismissBox!.width,
      "Dismiss right inside the toast",
    ).toBeLessThanOrEqual(toastBox!.x + toastBox!.width);
    expect(
      dismissBox!.y,
      "Dismiss top inside the toast",
    ).toBeGreaterThanOrEqual(toastBox!.y);
    expect(
      dismissBox!.y + dismissBox!.height,
      "Dismiss bottom inside the toast",
    ).toBeLessThanOrEqual(toastBox!.y + toastBox!.height);
    expect(toastBox!.x, "toast left inside the band").toBeGreaterThanOrEqual(
      slotBox!.x,
    );
    expect(
      toastBox!.x + toastBox!.width,
      "toast right inside the band",
    ).toBeLessThanOrEqual(slotBox!.x + slotBox!.width);
    expect(toastBox!.y, "toast top inside the band").toBeGreaterThanOrEqual(
      slotBox!.y,
    );
    expect(
      toastBox!.y + toastBox!.height,
      "toast bottom inside the band",
    ).toBeLessThanOrEqual(slotBox!.y + slotBox!.height);
    expect(
      dismissBox!.y + dismissBox!.height,
      "Dismiss inside the viewport",
    ).toBeLessThanOrEqual(800);
  };

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await debugSetBudget(page, 0);
  await clickMapTile(canvas, { x: 2, y: 10 });
  await expect(feedback).toHaveAttribute("data-source", "rejection");
  await expect(dismiss).toBeVisible();
  await expectDismissContained();

  await dismiss.focus();
  await page.keyboard.press("Enter");
  await expect(feedback).toHaveCount(0);

  await debugSetBudget(page, 120_000);
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  await clickMapTile(canvas, { x: 5, y: 3 });
  await clickMapTile(canvas, { x: 9, y: 3 });
  await page.evaluate(async () => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          setTool: (tool: string) => unknown;
          setRoutePattern: (pattern: string) => unknown;
          handleTileClick: (point: { x: number; y: number }) => unknown;
          saveRouteDraft: () => Promise<unknown>;
          getSnapshot: () => {
            shell: { routeDraft: { canSave: boolean } | null };
          };
        };
      }
    ).__caelumRuntime;
    if (!runtime) {
      throw new Error("window.__caelumRuntime is unavailable");
    }
    for (let route = 0; route < 4; route += 1) {
      runtime.setTool("busRoute");
      runtime.setRoutePattern("shuttle");
      await runtime.handleTileClick({ x: 5, y: 3 });
      await runtime.handleTileClick({ x: 9, y: 3 });
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (runtime.getSnapshot().shell.routeDraft?.canSave === true) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await runtime.saveRouteDraft();
    }
  });
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.transit.routes.length)
    .toBe(4);

  await selectBuildLeaf(page, "roads", "road-oneWay");
  await clickMapTile(canvas, { x: 7, y: 4 });
  await expect(feedback).toHaveAttribute("data-source", "roadDirection");
  await expect(feedback.locator("li")).toHaveCount(4);

  const body = feedback.locator(".action-feedback-body");
  await expect(body).toHaveCount(1);
  expect(
    await body.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
    "long details overflow the message body",
  ).toBe(true);
  expect(
    await feedback.evaluate(
      (element) => element.scrollHeight === element.clientHeight,
    ),
    "the toast itself does not scroll",
  ).toBe(true);
  await expectDismissContained();

  const toastBeforeScroll = await feedback.boundingBox();
  const dismissBeforeScroll = await dismiss.boundingBox();
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await feedback.boundingBox()).toEqual(toastBeforeScroll);
  expect(await dismiss.boundingBox()).toEqual(dismissBeforeScroll);
  await expectDismissContained();

  await dismiss.click();
  await expect(feedback).toHaveCount(0);
});

test("keeps visible Data labels owned while a road tool is armed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await openCommandDestination(page, "data");
  const before = await runtimeSnapshot(page);

  const lateMetric = page
    .getByTestId("panel-data")
    .getByRole("button", { name: /Late \d+.*show Traffic overlay/ });
  const lateBox = await lateMetric.boundingBox();
  expect(lateBox).not.toBeNull();
  await page.mouse.click(
    lateBox!.x + lateBox!.width / 2,
    lateBox!.y + lateBox!.height / 2,
  );

  const afterMetricClick = await runtimeSnapshot(page);
  expect(afterMetricClick.state.map.tiles).toEqual(before.state.map.tiles);
  expect(afterMetricClick.ui.activeOverlay).toBe("traffic");
  expect(afterMetricClick.ui.activeTool).toBe("road");
  const legend = page.getByRole("region", { name: "Traffic legend" });
  await expect(legend).toBeVisible();
  await expect(page.getByTestId("panel-data")).toBeVisible();

  const legendBox = await legend.boundingBox();
  expect(legendBox).not.toBeNull();
  let legendTile: (typeof afterMetricClick.state.map.tiles)[number] | undefined;
  for (const tile of afterMetricClick.state.map.tiles) {
    if (
      tile.kind !== "empty" ||
      afterMetricClick.state.buildings.some((building) =>
        building.occupiedTiles.some(
          (occupied) => occupied.x === tile.x && occupied.y === tile.y,
        ),
      )
    ) {
      continue;
    }
    const point = await mapTileViewportPoint(canvas, tile);
    if (
      point.x >= legendBox!.x &&
      point.x <= legendBox!.x + legendBox!.width &&
      point.y >= legendBox!.y &&
      point.y <= legendBox!.y + legendBox!.height
    ) {
      legendTile = tile;
      break;
    }
  }
  if (legendTile === undefined) {
    throw new Error("No empty map tile lies beneath the legend");
  }

  await clickMapTile(canvas, legendTile);
  // The road build travels through the async gameplay queue, so poll the
  // snapshot until the dispatch lands.
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.map.tiles.find(
          (tile) => tile.id === legendTile.id,
        )?.kind,
    )
    .toBe("road");
  expect((await runtimeSnapshot(page)).ui.activeTool).toBe("road");
});

test("keeps RouteEditor labels owned while a line draft is pinned", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  const stops = [
    { x: 5, y: 3 },
    { x: 9, y: 3 },
  ] as const;
  for (const stop of stops) await clickMapTile(canvas, stop);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  await expect(
    page.getByRole("heading", { name: "New bus line" }),
  ).toBeVisible();
  for (const stop of stops) await clickMapTile(canvas, stop);
  await expect(page.getByTestId("route-draft")).toBeVisible();

  const shuttleLabel = page.getByTestId("route-draft").getByText("Shuttle", {
    exact: true,
  });
  const shuttleBox = await shuttleLabel.boundingBox();
  expect(shuttleBox).not.toBeNull();
  await page.mouse.click(
    shuttleBox!.x + shuttleBox!.width / 2,
    shuttleBox!.y + shuttleBox!.height / 2,
  );
  await expect(page.getByRole("radio", { name: "Shuttle" })).toBeChecked();
});

test("gates road clicks by preset and clears stale badge answers on retraction", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const overlay = page.getByTestId("map-text-overlay");
  const badge = overlay.locator('.map-text-item[data-kind="cursorBadge"]');
  const feedback = page.getByTestId("action-feedback");
  const existingRoad = { x: 5, y: 8 } as const;
  const tileAt = async (point: { x: number; y: number }) =>
    (await runtimeSnapshot(page)).state.map.tiles.find(
      (tile) => tile.x === point.x && tile.y === point.y,
    );

  await selectBuildLeaf(page, "roads", "road-twoWay");
  const authoredRoad = await tileAt(existingRoad);
  expect(authoredRoad).toMatchObject({ kind: "road", oneWay: "west" });

  await hoverMapTile(canvas, existingRoad);
  await expect(badge).toContainText("Already road");
  await expect(badge).not.toHaveClass(/map-text-warning/);

  await clickMapTile(canvas, existingRoad);
  await drainGameplayQueue(page);
  expect(await tileAt(existingRoad)).toEqual(authoredRoad);
  expect((await runtimeSnapshot(page)).state.budget).toBe(120_000);
  await expect(feedback).toHaveCount(0);

  await clickMapTile(canvas, { x: 3, y: 13 });
  await expect
    .poll(async () => (await tileAt({ x: 3, y: 13 }))?.kind)
    .toBe("road");
  expect(await tileAt(existingRoad)).toEqual(authoredRoad);
  expect((await runtimeSnapshot(page)).state.budget).toBe(119_900);
  await expect(feedback).toHaveCount(0);

  await dragMapTiles(page, canvas, { x: 3, y: 2 }, { x: 7, y: 2 });
  await dragMapTiles(page, canvas, { x: 7, y: 2 }, { x: 7, y: 5 });
  await expect
    .poll(async () =>
      [...((await tileAt({ x: 7, y: 2 }))?.roadConnections ?? [])].sort(),
    )
    .toEqual(["south", "west"]);

  await selectBuildLeaf(page, "roads", "road-oneWay");
  await hoverMapTile(canvas, { x: 7, y: 2 });
  await expect(badge).toContainText("Only straight roads can be one-way.");
  await expect(badge).toHaveClass(/map-text-warning/);
  await expect(feedback).toHaveCount(0);

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await hoverMapTile(canvas, { x: 7, y: 2 });
  await expect(badge).toContainText("Already road");
  await expect(badge).not.toHaveClass(/map-text-warning/);

  const startPoint = await mapTileViewportPoint(canvas, existingRoad);
  const extendedPoint = await mapTileViewportPoint(canvas, { x: 5, y: 6 });
  await page.mouse.move(startPoint.x, startPoint.y);
  await page.mouse.down();
  await page.mouse.move(extendedPoint.x, extendedPoint.y, { steps: 4 });
  await expect(badge).toContainText("$200");
  await page.mouse.move(startPoint.x, startPoint.y, { steps: 4 });
  await expect(badge).toContainText("Already road");
  await expect(badge).not.toHaveClass(/map-text-warning/);
  await page.mouse.up();
  await drainGameplayQueue(page);
  expect(await tileAt(existingRoad)).toEqual(authoredRoad);
  expect((await runtimeSnapshot(page)).state.budget).toBe(119_100);
  await expect(feedback).toHaveCount(0);

  await clickMapTile(canvas, { x: 4, y: 13 });
  await expect
    .poll(async () => (await tileAt({ x: 4, y: 13 }))?.kind)
    .toBe("road");
  expect(await tileAt(existingRoad)).toEqual(authoredRoad);
  expect((await runtimeSnapshot(page)).state.budget).toBe(119_000);
  await expect(feedback).toHaveCount(0);
});

test("requires a two-tile track drag and charges only laid tiles", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const overlay = page.getByTestId("map-text-overlay");
  const badge = overlay.locator('.map-text-item[data-kind="cursorBadge"]');
  const feedback = page.getByTestId("action-feedback");

  await selectBuildLeaf(page, "transit", "track");
  const strokeStart = { x: 14, y: 4 } as const;
  const strokeEnd = { x: 14, y: 11 } as const;
  const hasTrack = async (point: { x: number; y: number }) =>
    (await runtimeSnapshot(page)).state.map.tiles.find(
      (tile) => tile.x === point.x && tile.y === point.y,
    )?.hasTrack === true;

  await hoverMapTile(canvas, strokeStart);
  await expect(badge).toContainText("Drag at least two tiles");
  await expect(badge).not.toContainText("$500");
  const startingBudget = (await runtimeSnapshot(page)).state.budget;

  // A plain click, same-tile pointer jitter, and a stroke retracted back to
  // its start are explicit no-ops: no intent, charge, or stale purchase
  // quote — and none of them may dirty the clean active save.
  await clickMapTile(canvas, strokeStart);
  await drainGameplayQueue(page);
  expect(await hasTrack(strokeStart)).toBe(false);
  expect((await runtimeSnapshot(page)).state.budget).toBe(startingBudget);
  expect((await runtimeSnapshot(page)).persistence.dirty).toBe(false);

  const startPoint = await mapTileViewportPoint(canvas, strokeStart);
  const endPoint = await mapTileViewportPoint(canvas, strokeEnd);
  await page.mouse.move(startPoint.x, startPoint.y);
  await page.mouse.down();
  await page.mouse.move(startPoint.x + 3, startPoint.y + 2, { steps: 2 });
  await page.mouse.up();
  await drainGameplayQueue(page);
  expect(await hasTrack(strokeStart)).toBe(false);
  expect((await runtimeSnapshot(page)).state.budget).toBe(startingBudget);
  expect((await runtimeSnapshot(page)).persistence.dirty).toBe(false);

  await page.mouse.move(startPoint.x, startPoint.y);
  await page.mouse.down();
  await page.mouse.move(endPoint.x, endPoint.y, { steps: 8 });
  await expect(badge).toContainText("$3,000");
  await page.mouse.move(startPoint.x, startPoint.y, { steps: 8 });
  await expect(badge).toContainText("Drag at least two tiles");
  await expect(badge).not.toContainText("$3,000");
  await page.mouse.up();
  await drainGameplayQueue(page);
  expect(await hasTrack(strokeStart)).toBe(false);
  expect((await runtimeSnapshot(page)).state.budget).toBe(startingBudget);
  expect((await runtimeSnapshot(page)).persistence.dirty).toBe(false);

  await page.mouse.move(startPoint.x, startPoint.y);
  await page.mouse.down();
  await page.mouse.move(endPoint.x, endPoint.y, { steps: 8 });
  await expect(badge).toContainText("$3,000");
  await expect(badge).toContainText("2 tiles blocked");
  await expect(badge).toHaveClass(/map-text-warning/);
  await page.mouse.up();

  const laid = [
    { x: 14, y: 4 },
    { x: 14, y: 5 },
    { x: 14, y: 6 },
    { x: 14, y: 7 },
    { x: 14, y: 10 },
    { x: 14, y: 11 },
  ];
  await expect
    .poll(async () => Promise.all(laid.map((point) => hasTrack(point))))
    .toEqual([true, true, true, true, true, true]);
  const settled = await runtimeSnapshot(page);
  for (const point of [
    { x: 14, y: 8 },
    { x: 14, y: 9 },
  ]) {
    expect(
      settled.state.map.tiles.find(
        (tile) => tile.x === point.x && tile.y === point.y,
      )?.hasTrack ?? false,
    ).toBe(false);
  }
  expect(settled.state.budget).toBe(117_000);
  await expect(feedback).toHaveCount(0);

  const secondStart = await mapTileViewportPoint(canvas, { x: 12, y: 10 });
  const secondEnd = await mapTileViewportPoint(canvas, { x: 16, y: 10 });
  await page.mouse.move(secondStart.x, secondStart.y);
  await page.mouse.down();
  await page.mouse.move(secondEnd.x, secondEnd.y, { steps: 8 });
  await expect(badge).toContainText("$2,000");
  await expect(badge).not.toHaveClass(/map-text-warning/);
  await page.mouse.up();

  await expect
    .poll(async () => {
      const snapshot = await runtimeSnapshot(page);
      return [12, 13, 14, 15, 16].map(
        (x) =>
          snapshot.state.map.tiles.find((tile) => tile.x === x && tile.y === 10)
            ?.hasTrack ?? null,
      );
    })
    .toEqual([true, true, true, true, true]);
  expect((await runtimeSnapshot(page)).state.budget).toBe(115_000);
  await expect(feedback).toHaveCount(0);

  // A short gesture after a valid stroke is still a no-op: it must not
  // consume or corrupt the undo stack — the stroke stays undoable and the
  // undo refunds the full $2,000 charge.
  await clickMapTile(canvas, { x: 13, y: 10 });
  await drainGameplayQueue(page);
  expect((await runtimeSnapshot(page)).state.budget).toBe(115_000);
  await page.keyboard.press("Control+Z");
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.budget)
    .toBe(117_000);
  // Tiles unique to the undone stroke lose their track; x=14 was already
  // laid by the first stroke and is outside this assertion on purpose.
  await expect
    .poll(async () =>
      Promise.all([12, 13, 15, 16].map((x) => hasTrack({ x, y: 10 }))),
    )
    .toEqual([false, false, false, false]);
});

test("Select-all selects no HUD text but still selects editable field text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "Selection Scope", "blankGrid");
  await expect(page.getByTestId("command-shelf")).toBeVisible();

  // Reproduced HUD-selection regression (L9): Select All over the
  // non-selectable workspace must produce no document selection.
  // ControlOrMeta resolves to Cmd on macOS, Ctrl elsewhere.
  await page.getByTestId("topbar-city-name").click();
  await page.keyboard.press("ControlOrMeta+A");
  expect(
    await page.evaluate(() => {
      const selection = window.getSelection();
      return {
        text: selection?.toString() ?? "",
        ranges: selection?.rangeCount ?? 0,
      };
    }),
    "Select-all over HUD text selects nothing",
  ).toEqual({ text: "", ranges: 0 });

  // The inline city-name editor inside the workspace stays editable:
  // its input still selects all of its text.
  await openCommandDestination(page, "city");
  await page.getByRole("button", { name: "Rename Selection Scope" }).click();
  const input = page.getByTestId("active-city-name");
  await expect(input).toBeVisible();
  await input.press("ControlOrMeta+A");
  expect(
    await input.evaluate((element) => {
      const field = element as HTMLInputElement;
      return {
        start: field.selectionStart,
        end: field.selectionEnd,
        value: field.value,
      };
    }),
    "Select-all inside the name editor selects the field text",
  ).toEqual({
    start: 0,
    end: "Selection Scope".length,
    value: "Selection Scope",
  });
  await page.keyboard.press("Escape");
});

test("overlay badge ellipsizes at 1024px with the dock open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await createDefaultCity(page, "Badge Ellipsis", "blankGrid");
  await openCommandDestination(page, "data");
  await page.locator('[data-overlay="coverage"]').click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).ui.activeOverlay)
    .toBe("coverage");

  // At this stage width the badge is capped at 48px: the label must
  // ellipsize (block container with text-overflow) instead of clipping
  // mid-word, which was broken while .chip's inline-flex applied.
  const badge = page.locator(
    '[data-testid="command-destination-data"] .command-shelf__badge--overlay',
  );
  await expect(badge).toBeVisible();
  await expect(badge).toContainText("Coverage");
  const metrics = await badge.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      display: style.display,
      textOverflow: style.textOverflow,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    };
  });
  expect(metrics.display, "badge is a block container").toBe("block");
  expect(metrics.textOverflow, "badge ellipsizes overflow").toBe("ellipsis");
  expect(
    metrics.scrollWidth,
    "badge content overflows its cap (truncated, not clipped bare)",
  ).toBeGreaterThan(metrics.clientWidth);
});

test("keeps the Build dock open on Zones across tile and hotkey switches", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "Zone Dock", "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  await openCommandDestination(page, "build");
  await page.getByTestId("command-plate-zones").click();
  await expect(page.getByTestId("build-back")).toBeVisible();

  const panel = page.getByTestId("command-panel");
  const buildShelf = page.getByTestId("command-destination-build");
  const eyebrow = page
    .getByTestId("command-active-mode")
    .locator(".command-shelf__eyebrow");
  const modeValue = page
    .getByTestId("command-active-mode")
    .locator(".command-shelf__mode-value");

  const expectZoneArmed = async (
    area: "residential" | "commercial",
    zoneLabel: string,
  ) => {
    const item = page.getByTestId(`build-item-${area}`);
    // The dock stays open on the Zones drill-down and the shelf Build
    // button stays lit while the zone paint tool is armed.
    await expect(panel).toHaveAttribute("data-command-panel", "build");
    await expect(page.getByTestId("build-back")).toBeVisible();
    await expect(buildShelf).toHaveClass(/is-active/);
    await expect(item).toHaveClass(/active/);
    await expect(item).toHaveAttribute("aria-pressed", "true");
    await expect(
      item.locator('[data-testid="build-item-active-badge"]'),
    ).toHaveText("Painting");
    await expect(
      page
        .getByTestId("panel-build")
        .locator('[data-testid="build-item-active-badge"]'),
    ).toHaveCount(1);
    await expect(eyebrow).toHaveText("Painting");
    await expect(modeValue).toHaveText(`${zoneLabel} zone`);
    const ui = (await runtimeSnapshot(page)).ui;
    expect(ui.activeCommandDestination).toBe("build");
    expect(ui.activeBuildGroup).toBe("zones");
    expect(ui.activeTool).toBe("area");
    expect(ui.selectedArea).toBe(area);
  };

  await page.getByTestId("build-item-residential").click();
  await expectZoneArmed("residential", "Residential");

  // The armed paint tool still paints with the dock open.
  await dragMapTiles(page, canvas, { x: 4, y: 4 }, { x: 5, y: 5 });
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.map.tiles.filter(
          (tile) => tile.area === "residential",
        ).length,
    )
    .toBe(4);

  // One click on the next zone tile switches the armed zone in place: no
  // Back, no group re-navigation, and the dock never closes.
  await page.getByTestId("build-item-commercial").click();
  await expectZoneArmed("commercial", "Commercial");

  await page.getByTestId("build-item-residential").click();
  await expectZoneArmed("residential", "Residential");

  // Digit 2 is the Zones group's Commercial shortcut; it switches the armed
  // zone through the same open-dock path as the tile click.
  await page.keyboard.press("2");
  await expectZoneArmed("commercial", "Commercial");
});

const buildGridViewports = [
  { width: 1440, height: 900 },
  { width: 1240, height: 800 },
  { width: 1024, height: 768 },
] as const;

for (const viewport of buildGridViewports) {
  test(`keeps Build tiles on a three-column grid with single-line card meta at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await createDefaultCity(page, "Build Grid", "blankGrid");
    await openCommandDestination(page, "build");
    // Card text width depends on the bundled display/body fonts; wait for
    // the font set so the meta measurements are not taken mid-swap.
    await page.evaluate(() => document.fonts.ready.then(() => null));
    const panel = page.getByTestId("panel-build");

    const expectedItems = {
      roads: 6,
      transit: 4,
      zones: 6,
      buildings: 11,
    } as const;

    for (const group of ["roads", "transit", "zones", "buildings"] as const) {
      const back = page.getByTestId("build-back");
      if (await back.isVisible()) await back.click();
      await page.getByTestId(`command-plate-${group}`).click();
      const items = panel.locator(".build-items .build-item");
      await expect(items).toHaveCount(expectedItems[group]);

      const measurements = await items.evaluateAll((els) =>
        els.map((el) => {
          const item = el as HTMLElement;
          const metaLine = item.querySelector<HTMLElement>(
            ".build-item__meta-line",
          );
          if (metaLine === null) {
            throw new Error("build item is missing its meta line");
          }
          const range = document.createRange();
          range.selectNodeContents(metaLine);
          const itemRect = item.getBoundingClientRect();
          const itemStyle = getComputedStyle(item);
          const metaRect = metaLine.getBoundingClientRect();
          // Range.getClientRects() returns one rect per inline fragment
          // (footprint span, "·" text, price span), not per line; the meta
          // text is single-line iff every fragment shares one line box.
          const textRects = [...range.getClientRects()];
          const singleLine =
            textRects.length > 0 &&
            textRects.every(
              (rect) =>
                Math.abs(rect.top - textRects[0].top) <= 1 &&
                Math.abs(rect.height - textRects[0].height) <= 1,
            );
          // Union of the fragment bounds: the element box alone can sit
          // inside the card while nowrap glyphs overflow it, so the text
          // bounds get their own containment check below.
          const textLeft =
            textRects.length === 0
              ? metaRect.left
              : Math.min(...textRects.map((rect) => rect.left));
          const textRight =
            textRects.length === 0
              ? metaRect.right
              : Math.max(...textRects.map((rect) => rect.right));
          const textTop =
            textRects.length === 0
              ? metaRect.top
              : Math.min(...textRects.map((rect) => rect.top));
          const textBottom =
            textRects.length === 0
              ? metaRect.bottom
              : Math.max(...textRects.map((rect) => rect.bottom));
          // Containment is not enough: an ancestor between the meta line
          // and the card could clip the nowrap glyphs while every box still
          // measures inside. Walk that short chain and compare the text
          // union against each clipping ancestor's padding box (border box
          // minus border widths). The walk stops at the card itself —
          // outer scroll containers are deliberately out of scope so an
          // offscreen-but-scrollable card cannot false-fail.
          const clippedBy: string[] = [];
          let clipAncestor: HTMLElement | null = metaLine;
          while (clipAncestor !== null && clipAncestor !== item) {
            const style = getComputedStyle(clipAncestor);
            const rect = clipAncestor.getBoundingClientRect();
            const clipLeft = rect.left + parseFloat(style.borderLeftWidth);
            const clipTop = rect.top + parseFloat(style.borderTopWidth);
            const clipRight = rect.right - parseFloat(style.borderRightWidth);
            const clipBottom =
              rect.bottom - parseFloat(style.borderBottomWidth);
            const name =
              clipAncestor.className.trim().split(/\s+/)[0] ||
              clipAncestor.tagName.toLowerCase();
            if (
              ["hidden", "clip", "auto", "scroll"].includes(style.overflowX) &&
              (textLeft < clipLeft - 1 || textRight > clipRight + 1)
            ) {
              clippedBy.push(`${name} overflow-x`);
            }
            if (
              ["hidden", "clip", "auto", "scroll"].includes(style.overflowY) &&
              (textTop < clipTop - 1 || textBottom > clipBottom + 1)
            ) {
              clippedBy.push(`${name} overflow-y`);
            }
            clipAncestor = clipAncestor.parentElement;
          }
          const price = item.querySelector<HTMLElement>(".build-item__price");
          return {
            id: item.dataset.buildItem ?? "?",
            elementRects: metaLine.getClientRects().length,
            singleLine,
            metaLeft: metaRect.left,
            metaRight: metaRect.right,
            textLeft,
            textRight,
            clippedBy: clippedBy.length === 0 ? null : clippedBy.join(", "),
            priceText: price?.textContent?.trim() ?? "",
            contentLeft:
              itemRect.left +
              parseFloat(itemStyle.borderLeftWidth) +
              parseFloat(itemStyle.paddingLeft),
            contentRight:
              itemRect.right -
              parseFloat(itemStyle.borderRightWidth) -
              parseFloat(itemStyle.paddingRight),
            x: itemRect.left,
            y: itemRect.top,
          };
        }),
      );
      for (const measured of measurements) {
        const label = `${group}/${measured.id}`;
        expect(measured.elementRects, `${label} meta rects`).toBe(1);
        expect(measured.singleLine, `${label} meta stays on one line`).toBe(
          true,
        );
        expect(
          measured.metaLeft,
          `${label} meta left inside the card content box`,
        ).toBeGreaterThanOrEqual(measured.contentLeft - 1);
        expect(
          measured.metaRight,
          `${label} meta right inside the card content box`,
        ).toBeLessThanOrEqual(measured.contentRight + 1);
        expect(
          measured.textLeft,
          `${label} meta glyphs left inside the card content box`,
        ).toBeGreaterThanOrEqual(measured.contentLeft - 1);
        expect(
          measured.textRight,
          `${label} meta glyphs right inside the card content box`,
        ).toBeLessThanOrEqual(measured.contentRight + 1);
        expect(
          measured.clippedBy,
          `${label} meta glyphs are not clipped by an ancestor`,
        ).toBeNull();
      }
      // Pin the longest price strings so the single-line measurement is
      // proven on the cases that actually stress the card width.
      const prices = new Map(
        measurements.map((measured) => [measured.id, measured.priceText]),
      );
      if (group === "transit") {
        expect(
          prices.get("track"),
          "track keeps the longest per-tile price",
        ).toBe("$500/tile");
        expect(
          prices.get("metroStation"),
          "metro station keeps the longest transit price",
        ).toBe("$25,000");

        // The Metro Station train quote rides its own meta row (L11),
        // outside .build-item__meta-line: it must hold one line inside the
        // tile at both dock widths, measured with the same text-range +
        // containment check as the meta line.
        const vehicleLine = panel
          .getByTestId("build-item-metroStation")
          .locator(".build-item__vehicles");
        await expect(vehicleLine).toHaveCount(1);
        await expect(vehicleLine).toContainText("Trains $50,000");
        const vehicleMeasurement = await vehicleLine.evaluate(
          measureTextLine,
          ".build-item",
        );
        expect(
          vehicleMeasurement.singleLine,
          "metro train line stays on one line",
        ).toBe(true);
        expect(
          vehicleMeasurement.textBox.left,
          "metro train glyphs stay inside the tile's left edge",
        ).toBeGreaterThanOrEqual(vehicleMeasurement.contentBox.left - 1);
        expect(
          vehicleMeasurement.textBox.right,
          "metro train glyphs stay inside the tile's right edge",
        ).toBeLessThanOrEqual(vehicleMeasurement.contentBox.right + 1);
        expect(
          vehicleMeasurement.clippedBy,
          "metro train glyphs are not clipped by an ancestor",
        ).toBeNull();
      }
      if (group === "buildings") {
        expect(prices.get("officeTower"), "office tower keeps $18,000").toBe(
          "$18,000",
        );
        expect(prices.get("school"), "school keeps $18,000").toBe("$18,000");
      }

      if (group === "buildings") {
        // With nothing armed, only Buildings uses the footer for Rotate; the
        // other groups carry the soft-accent placement tip in its place.
        const rotate = panel.locator(".rotate-control");
        await expect(rotate).toHaveCount(1);
        await expect(rotate).toBeVisible();
        await expect(page.getByTestId("build-group-tip")).toHaveCount(0);
        // Three columns: the first grid row's cards sit at three distinct
        // x positions on the same row, and the fourth card drops to the
        // next row — together these rule out both narrower and wider
        // grids.
        const firstRow = measurements.slice(0, 3);
        const firstRowMaxY = Math.max(
          ...firstRow.map((measured) => measured.y),
        );
        expect(
          new Set(firstRow.map((measured) => Math.round(measured.x))).size,
          "first Buildings row spans three columns",
        ).toBe(3);
        expect(
          firstRowMaxY - Math.min(...firstRow.map((measured) => measured.y)),
          "first Buildings row cards share one row",
        ).toBeLessThanOrEqual(1);
        expect(
          measurements[3].y,
          "the fourth Buildings card starts the next row",
        ).toBeGreaterThan(firstRowMaxY + 1);
      } else {
        await expect(panel.locator(".rotate-control")).toHaveCount(0);
        await expect(page.getByTestId("build-group-tip")).toBeVisible();
      }
    }
  });
}
