import { expect, test, type Page } from "@playwright/test";
import {
  fitScale,
  HUD_INSET,
  maxZoom,
  tileSize,
} from "../../src/render/boardTransform";
import { BUILDING_CATALOG } from "../../src/domain/catalog/buildings";
import { VEHICLE_INSTANCE_FLOATS } from "../../src/render/gameplayRenderer";
import { INSPECTOR_POPOVER_EDGE } from "../../src/render/inspectorPlacement";
import { encodeVehicleInstances } from "../../src/render/webgpu/vehicleInstances";
import type { Point } from "../../src/domain/types";
import type { RuntimeSnapshot } from "../../src/runtime/types";
import {
  centerAtMaxZoom,
  clickMapTile,
  clickWorldPoint,
  createDefaultCity,
  dragMapTiles,
  mapTileViewportPoint,
  mapWorldViewportPoint,
  openCommandDestination,
  runtimeSnapshot,
  selectBuildLeaf,
  selectTool,
} from "./helpers";

const ROUTE_STOPS = [
  { x: 3, y: 3 },
  { x: 7, y: 3 },
  { x: 11, y: 3 },
] as const;

const LINE_PATH_TILES = [
  { x: 5, y: 4 },
  { x: 9, y: 4 },
] as const;

/** Post-cull drawn samples in the {id, point} shape the click picker reads
 *  back out of the frame's instance buffer. */
function pausedVehicleSamples(
  snapshot: RuntimeSnapshot,
): { id: string; point: Point; angle: number }[] {
  const { instances, vehicleIds } = encodeVehicleInstances({
    previous: null,
    latest: snapshot.state,
    ui: snapshot.ui,
    alpha: 1,
    paused: true,
    // Only the post-cull centers are read back; at this scale the cull
    // margin stays the one-tile minimum.
    cssPxPerWorldPx: 1,
    viewport: {
      minX: -tileSize,
      minY: -tileSize,
      maxX: (snapshot.state.map.width + 1) * tileSize,
      maxY: (snapshot.state.map.height + 1) * tileSize,
    },
  });
  return vehicleIds.map((id, index) => ({
    id,
    point: {
      x: instances[index * VEHICLE_INSTANCE_FLOATS]!,
      y: instances[index * VEHICLE_INSTANCE_FLOATS + 1]!,
    },
    angle: instances[index * VEHICLE_INSTANCE_FLOATS + 2]!,
  }));
}

function renderedBodyCenter(sample: { point: Point }): Point {
  return sample.point;
}

/** Geometry proof that the Inspector arrow actually renders: probe the
 * painted triangle interior (an 8px-border CSS triangle offset up to 15px
 * past the card edge) with elementFromPoint. The probe sits strictly outside
 * the card's border box, so only an unclipped pseudo-element can satisfy it;
 * overflow clipping on the card would yield the canvas underneath instead. */
async function probedArrowHit(
  page: Page,
): Promise<{ side: string; hit: string }> {
  return page.evaluate(() => {
    const card = document.querySelector<HTMLElement>(
      '[data-testid="panel-inspect"]',
    );
    if (card === null) {
      throw new Error("inspector card is not mounted");
    }
    const side = card.getAttribute("data-side");
    if (side === null || side === "") {
      throw new Error("card carries no arrow side");
    }
    const rect = card.getBoundingClientRect();
    const style = getComputedStyle(card);
    // The arrow slides along its edge toward the selected tile: read the
    // placement offset instead of assuming the edge midpoint.
    const border = parseFloat(style.borderTopWidth) || 0;
    const offset = parseFloat(style.getPropertyValue("--arrow-offset")) || 0;
    const along = border + offset;
    // 3px into the painted triangle, always past the card border box.
    const probe =
      side === "left"
        ? { x: rect.left - 3, y: rect.top + along }
        : side === "right"
          ? { x: rect.right + 3, y: rect.top + along }
          : { x: rect.left + along, y: rect.bottom + 3 };
    const hit = document.elementFromPoint(probe.x, probe.y);
    return {
      side,
      hit:
        hit === card
          ? "card"
          : (hit?.getAttribute("data-testid") ?? hit?.tagName ?? "none"),
    };
  });
}

async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      }),
  );
}

function linePathClicks(
  samples: { id: string; point: Point }[],
): { x: number; y: number }[] {
  return LINE_PATH_TILES.flatMap((tile) => {
    const world = {
      x: (tile.x + 0.5) * tileSize,
      y: (tile.y + 0.5) * tileSize,
    };
    const vehicleCovered = samples.some(
      (sample) =>
        (sample.point.x - world.x) ** 2 + (sample.point.y - world.y) ** 2 <=
        (tileSize / 2) ** 2,
    );
    return vehicleCovered ? [] : [world];
  });
}

test("selects a displayed vehicle and opens Lines from its path", async ({
  page,
}) => {
  await createDefaultCity(page);
  await expect(page.getByTestId("game-shell")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });

  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect
    .poll(async () => {
      const { state } = await runtimeSnapshot(page);
      return ROUTE_STOPS.every((position) =>
        state.transit.stops.some(
          (stop) =>
            stop.status === "present" &&
            stop.position.x === position.x &&
            stop.position.y === position.y,
        ),
      );
    })
    .toBe(true);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await page.getByRole("button", { name: /^Save & run/ }).click();

  await expect
    .poll(
      async () => (await runtimeSnapshot(page)).state.transit.vehicles.length,
    )
    .toBeGreaterThan(0);

  const deployed = await runtimeSnapshot(page);
  const route = deployed.state.transit.routes.at(0);
  if (route === undefined) {
    throw new Error("Saved route is missing from the runtime snapshot");
  }
  const linesList = page.getByTestId("panel-lines");
  const selectRoute = linesList.getByRole("button", {
    name: `Select ${route.name}`,
  });
  // An accepted create selects its new route; the saved service card is the
  // post-save summary, so the map path click below reopens the same selection.
  await expect(selectRoute).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Close Lines" }).click();
  await expect(page.getByTestId("command-panel")).toHaveCount(0);

  const pauseButton = page.getByRole("button", { name: "Pause", exact: true });
  if ((await pauseButton.count()) > 0) {
    await pauseButton.click();
  }
  await expect(
    page.getByRole("button", { name: "Resume", exact: true }),
  ).toBeVisible();

  const presented = await runtimeSnapshot(page);
  const samples = pausedVehicleSamples(presented);
  const sample =
    samples.find((candidate) => {
      const center = renderedBodyCenter(candidate);
      return (
        Math.floor(center.x / tileSize) ===
          Math.floor(candidate.point.x / tileSize) &&
        Math.floor(center.y / tileSize) ===
          Math.floor(candidate.point.y / tileSize)
      );
    }) ?? samples.at(0);
  const vehicle = presented.state.transit.vehicles.find(
    (candidate) => candidate.id === sample?.id,
  );
  if (
    sample === undefined ||
    vehicle === undefined ||
    vehicle.lineId !== route.id
  ) {
    throw new Error("Displayed bus is missing or not on the saved route");
  }

  await nextFrame(page);
  await clickWorldPoint(canvas, renderedBodyCenter(sample));

  const inspector = page.getByTestId("panel-inspect");
  const vehiclePanel = inspector.getByTestId("vehicle-panel");
  await expect(vehiclePanel).toBeVisible();
  await expect(vehiclePanel).toContainText(route.name);
  await expect(vehiclePanel.getByTestId("vehicle-load")).toHaveText(
    `0 / ${vehicle.capacity}`,
  );

  const inspectBox = await inspector.boundingBox();
  const candidates = linePathClicks(samples);
  let clicked = false;
  for (const world of candidates) {
    const viewport = await mapWorldViewportPoint(canvas, world);
    const covered =
      inspectBox !== null &&
      viewport.x >= inspectBox.x &&
      viewport.x <= inspectBox.x + inspectBox.width &&
      viewport.y >= inspectBox.y &&
      viewport.y <= inspectBox.y + inspectBox.height;
    if (covered) continue;
    await clickWorldPoint(canvas, world);
    clicked = true;
    break;
  }
  expect(clicked, "expected an uncovered line-path click point").toBe(true);

  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "lines",
  );
  await expect(linesList).toBeVisible();
  await expect(selectRoute).toHaveAttribute("aria-pressed", "true");
});

test("reaches the bottom-right and top-left edge tiles at maximum zoom", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();
  const canvasBox = await canvas.boundingBox();
  expect(canvasBox).not.toBeNull();

  await selectBuildLeaf(page, "roads", "road-twoWay");

  for (let step = 0; step < 12; step += 1) {
    await page.getByTestId("map-zoom-in").click();
  }
  const { state, camera } = await runtimeSnapshot(page);
  expect(camera).not.toBeNull();
  const board = { width: canvasBox!.width, height: canvasBox!.height };
  const peak = maxZoom(board, state.map);
  expect(camera!.zoom, "camera reaches the maximum zoom").toBeCloseTo(peak, 6);

  await page.getByTestId("game-canvas-host").focus();
  const panWithArrows = async (x: number, y: number) => {
    for (let step = 0; step < 10; step += 1) {
      if (x > 0) await page.keyboard.press("ArrowRight");
      if (x < 0) await page.keyboard.press("ArrowLeft");
      if (y > 0) await page.keyboard.press("ArrowDown");
      if (y < 0) await page.keyboard.press("ArrowUp");
    }
  };

  const tilePx = fitScale(board, state.map) * peak * tileSize;
  const safe = {
    width: board.width,
    height: board.height - HUD_INSET.top - HUD_INSET.bottom,
  };
  const half = { x: safe.width / (2 * tilePx), y: safe.height / (2 * tilePx) };
  const clampedCenter = (corner: { x: number; y: number }) => ({
    x: corner.x === 0 ? half.x : state.map.width - half.x,
    y: corner.y === 0 ? half.y : state.map.height - half.y,
  });

  const tileAt = async (point: { x: number; y: number }) =>
    (await runtimeSnapshot(page)).state.map.tiles.find(
      (tile) => tile.x === point.x && tile.y === point.y,
    );

  const corners = [
    {
      tile: { x: state.map.width - 1, y: state.map.height - 1 },
      pan: { x: 1, y: 1 },
    },
    { tile: { x: 0, y: 0 }, pan: { x: -1, y: -1 } },
  ] as const;
  for (const { tile, pan } of corners) {
    await panWithArrows(pan.x, pan.y);
    const panned = (await runtimeSnapshot(page)).camera;
    expect(panned).not.toBeNull();
    expect(panned!.zoom).toBeCloseTo(peak, 6);
    const expected = clampedCenter(tile);
    expect(
      panned!.center,
      `keyboard pan clamps onto the ${tile.x === 0 ? "top-left" : "bottom-right"} corner`,
    ).toEqual({
      x: expect.closeTo(expected.x, 5),
      y: expect.closeTo(expected.y, 5),
    });

    const point = await mapTileViewportPoint(canvas, tile);
    expect(point.x).toBeGreaterThanOrEqual(0);
    expect(point.x).toBeLessThanOrEqual(canvasBox!.width);
    expect(point.y).toBeGreaterThanOrEqual(HUD_INSET.top);
    expect(point.y).toBeLessThanOrEqual(canvasBox!.height - HUD_INSET.bottom);

    await clickMapTile(canvas, tile);
    await expect.poll(async () => (await tileAt(tile))?.kind).toBe("road");
  }
});

test("keeps the fitted bottom-left edge tile clickable at the compact width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  await selectBuildLeaf(page, "roads", "road-twoWay");
  const tile = { x: 0, y: 17 };
  const point = await mapTileViewportPoint(canvas, tile);
  const covered = await page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y);
    return (
      target !== null && target.closest(".board-zoom, .command-shelf") !== null
    );
  }, point);
  expect(covered, "fitted edge tile must not be covered by HUD controls").toBe(
    false,
  );

  await clickMapTile(canvas, tile);
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.map.tiles.find(
          (candidate) => candidate.x === tile.x && candidate.y === tile.y,
        )?.kind,
    )
    .toBe("road");
});

test("scrolls an overflowing anchored Inspector instead of zooming the map", async ({
  page,
}) => {
  // A short stage makes the card exceed its CSS max-height. Transit cards grow
  // with platform/route rows, so overflow is a real state, not a test-only one.
  await page.setViewportSize({ width: 1024, height: 360 });
  await createDefaultCity(page, "Inspector Scroll", "smallTown");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectTool(page, "select");
  await clickMapTile(canvas, { x: 21, y: 6 });

  const inspector = page.getByTestId("panel-inspect");
  await expect(inspector.getByText("Office Tower")).toBeVisible();
  // The inner region owns the overflow; the card itself stays non-clipping
  // so the arrow placed outside its edge can render.
  const scrollRegion = inspector.locator(".inspection-scroll");
  const overflow = await scrollRegion.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    scrollTop: element.scrollTop,
  }));
  expect(overflow.scrollHeight).toBeGreaterThan(overflow.clientHeight);
  expect(overflow.scrollTop).toBe(0);
  const cardScroll = await inspector.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(cardScroll.scrollHeight).toBe(cardScroll.clientHeight);

  const box = (await inspector.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 12);
  await page.mouse.wheel(0, 160);
  await expect
    .poll(async () => scrollRegion.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect((await runtimeSnapshot(page)).camera).toBeNull();
  await expect(inspector).toBeVisible();
  // Scrolled and clamped, the arrow still renders outside the card edge.
  await expect.poll(async () => (await probedArrowHit(page)).hit).toBe("card");
});

test("Escape closes Lines when the Inspector anchor is panned off-stage", async ({
  page,
}) => {
  await createDefaultCity(page, "Hidden Inspector Escape", "smallTown");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const inspector = page.getByTestId("panel-inspect");

  await selectTool(page, "select");
  await clickMapTile(canvas, { x: 21, y: 6 });
  await expect(inspector).toBeVisible();
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("command-panel")).toBeVisible();

  await centerAtMaxZoom(page, { x: 0, y: 0 });
  await expect(inspector).toHaveClass(/inspection-card--hidden/);

  await page.keyboard.press("Escape");

  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  expect((await runtimeSnapshot(page)).ui.selectedId).toBe("21,6");
});

test("inspects a stop, building and vacant zoned land, then dismisses", async ({
  page,
}) => {
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });

  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect
    .poll(async () => {
      const { state } = await runtimeSnapshot(page);
      return ROUTE_STOPS.every((position) =>
        state.transit.stops.some(
          (stop) =>
            stop.status === "present" &&
            stop.position.x === position.x &&
            stop.position.y === position.y,
        ),
      );
    })
    .toBe(true);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await page.getByRole("button", { name: /^Save & run/ }).click();

  await expect
    .poll(
      async () => (await runtimeSnapshot(page)).state.transit.vehicles.length,
    )
    .toBeGreaterThan(0);

  // Vacant land inside the first stop's coverage square for the proximity
  // hint. The blank inspection target is read after the building exists.
  const saved = await runtimeSnapshot(page);
  const route = saved.state.transit.routes.at(0);
  if (route === undefined) {
    throw new Error("Saved route is missing from the runtime snapshot");
  }
  const home = ROUTE_STOPS[0];
  const zonedTile = { x: home.x, y: home.y + 2 };
  // A two-tile lot at the map's right edge: once the Lines dock narrows the
  // stage, its anchored Inspector has to stay clear of the dock.
  const houseOrigin = { x: 26, y: 6 };
  const houseEdgeTile = { x: houseOrigin.x + 1, y: houseOrigin.y };
  // A second two-tile lot inside the first stop's radius-2 coverage square
  // for the served-by card; zonedTile itself stays vacant land for the
  // zone inspection below.
  const coveredOrigin = { x: 4, y: 5 };
  const coveredHouseTile = { x: coveredOrigin.x + 1, y: coveredOrigin.y };

  // Residential land near the stop, and the two-tile lots for a covered
  // house and a hand-placed house off the covered land.
  await selectBuildLeaf(page, "zones", "residential");
  await clickMapTile(canvas, zonedTile);
  await dragMapTiles(page, canvas, coveredOrigin, coveredHouseTile);
  await dragMapTiles(page, canvas, houseOrigin, {
    x: houseOrigin.x + 1,
    y: houseOrigin.y,
  });
  await selectBuildLeaf(page, "buildings", "smallHouse");
  await clickMapTile(canvas, coveredOrigin);
  await clickMapTile(canvas, houseOrigin);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.buildings.length)
    .toBe(2);

  const pauseButton = page.getByRole("button", { name: "Pause", exact: true });
  if ((await pauseButton.count()) > 0) {
    await pauseButton.click();
  }
  await expect(
    page.getByRole("button", { name: "Resume", exact: true }),
  ).toBeVisible();

  const blankState = await runtimeSnapshot(page);
  const blankTile = blankState.state.map.tiles.find(
    (tile) =>
      tile.kind === "empty" &&
      tile.area === undefined &&
      blankState.state.transit.stops.every(
        (stop) =>
          Math.max(
            Math.abs(stop.position.x - tile.x),
            Math.abs(stop.position.y - tile.y),
          ) > 2,
      ) &&
      !blankState.state.buildings.some((building) =>
        building.occupiedTiles.some(
          (point) => point.x === tile.x && point.y === tile.y,
        ),
      ),
  );
  if (blankTile === undefined) {
    throw new Error("Fixture map is missing a blank inspection target");
  }

  await selectTool(page, "select");
  const inspector = page.getByTestId("panel-inspect");
  const selectRoute = page
    .getByTestId("panel-lines")
    .getByRole("button", { name: `Select ${route.name}` });

  // Stop click beside the open Lines dock: the anchored card keeps its label
  // header and kind subtitle, node queue bar, and the route chip still works.
  await openCommandDestination(page, "lines");
  await clickMapTile(canvas, ROUTE_STOPS[1]);
  await expect(inspector).toBeVisible();
  await expect(inspector.getByTestId("inspect-title")).toHaveText("Stop B");
  await expect(inspector.getByTestId("inspect-subtitle")).toHaveText(
    "Bus stop · 1 platform",
  );
  await expect(inspector.getByTestId("inspect-queue-bar")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  await expect(inspector.getByTestId("inspect-queue-text")).toHaveText(
    /Queue \d+\/\d+/,
  );
  // One platform means exactly one queue row: the per-platform head rows
  // (with their second Queue readout) only render for multi-platform nodes.
  await expect(
    inspector.locator("[data-testid^='platform-queue-']"),
  ).toHaveCount(0);
  // The arrow must actually render past the card edge, not merely exist in
  // CSS: probe the painted triangle with elementFromPoint. Overflow would
  // clip it, so the hit lands on the canvas underneath instead of the card.
  const arrow = await probedArrowHit(page);
  expect(arrow.hit).toBe("card");
  const clip = await inspector.evaluate((element) => ({
    cardOverflowY: getComputedStyle(element).overflowY,
    regionOverflowY: getComputedStyle(
      element.querySelector(".inspection-scroll")!,
    ).overflowY,
  }));
  expect(clip.cardOverflowY).toBe("visible");
  expect(clip.regionOverflowY).toBe("auto");
  // The route is unselected before the chip click, so the click must select it
  // and keep both surfaces open.
  await expect(selectRoute).toHaveAttribute("aria-pressed", "false");
  await inspector.getByTestId(`open-service-${route.id}`).click();
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "lines",
  );
  await expect(selectRoute).toHaveAttribute("aria-pressed", "true");
  await expect(inspector).toBeVisible();

  // Closing Inspect clears only the selection; Lines stays open.
  await inspector.getByTestId("inspect-close").click();
  await expect(page.getByTestId("panel-inspect")).toHaveCount(0);
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "lines",
  );

  // Escape clears the Inspect popover first; the second press closes Lines.
  await clickMapTile(canvas, ROUTE_STOPS[1]);
  await expect(inspector).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("panel-inspect")).toHaveCount(0);
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "lines",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-panel")).toHaveCount(0);

  // One dock round trip covers the building and the vacant zone: the
  // dock-side building card must stay inside the visible stage and HUD-safe
  // bounds, and the zone keeps its coverage copy beside the dock.
  await openCommandDestination(page, "lines");
  await clickMapTile(canvas, houseEdgeTile);
  await expect(inspector).toBeVisible();
  await expect(inspector.getByTestId("inspect-title")).toHaveText(
    BUILDING_CATALOG.smallHouse.label,
  );
  // The edge lot sits outside every stop's coverage square: the compact
  // card shows the shared uncovered hint instead of a served-by line.
  await expect(inspector.getByTestId("coverage-quiet")).toHaveText(
    "Outside running transit coverage.",
  );
  const cardBox = await inspector.boundingBox();
  const stageBox = await page.getByTestId("game-stage").boundingBox();
  expect(cardBox, "docked Inspector has a bounding box").not.toBeNull();
  expect(stageBox, "game stage has a bounding box").not.toBeNull();
  const safe = {
    left: stageBox!.x,
    top: stageBox!.y + HUD_INSET.top,
    right: stageBox!.x + stageBox!.width,
    bottom: stageBox!.y + stageBox!.height - HUD_INSET.bottom,
  };
  expect(
    cardBox!.x,
    "Inspector left edge stays inside the dock-side stage",
  ).toBeGreaterThanOrEqual(safe.left - 1);
  expect(
    cardBox!.y,
    "Inspector top edge stays inside the HUD-safe stage",
  ).toBeGreaterThanOrEqual(safe.top - 1);
  expect(
    cardBox!.x + cardBox!.width,
    "Inspector right edge stays inside the dock-side stage",
  ).toBeLessThanOrEqual(safe.right + 1);
  expect(
    cardBox!.y + cardBox!.height,
    "Inspector bottom edge stays inside the HUD-safe stage",
  ).toBeLessThanOrEqual(safe.bottom + 1);
  await inspector.getByTestId("inspect-close").click();
  await expect(page.getByTestId("panel-inspect")).toHaveCount(0);
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "lines",
  );

  // The covered house reads compact: kind and occupancy, the serving line
  // and a card sized to its content — well under the old 360px floor.
  await clickMapTile(canvas, coveredHouseTile);
  await expect(inspector).toBeVisible();
  await expect(inspector.getByTestId("inspect-title")).toHaveText(
    BUILDING_CATALOG.smallHouse.label,
  );
  // The compact card wraps "residents" onto a second line — match the copy,
  // not the line break.
  await expect(inspector.getByTestId("building-occupancy")).toHaveText(
    /Home · \d+ of 4\s+residents/,
  );
  await expect(inspector.getByTestId("building-served-by")).toContainText(
    "Served by",
  );
  await expect(inspector.getByTestId("building-served-by")).toContainText(
    route.name,
  );
  const coveredCardBox = await inspector.boundingBox();
  expect(
    coveredCardBox?.width ?? 360,
    "covered building card stays content-sized",
  ).toBeLessThan(360);
  await inspector.getByTestId("inspect-close").click();
  await expect(page.getByTestId("panel-inspect")).toHaveCount(0);
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "lines",
  );

  await clickMapTile(canvas, zonedTile);
  await expect(inspector).toBeVisible();
  await expect(inspector.getByTestId("inspect-title")).toHaveText(
    "Residential Zone",
  );
  await expect(inspector.getByTestId("inspect-subtitle")).toHaveText(
    "Zoned land · Empty",
  );
  await expect(inspector.getByTestId("zone-hint-route")).toHaveText(route.name);
  await expect(inspector.getByTestId("zone-hint")).toContainText(
    "Land near running transit can develop over time.",
  );
  await inspector.getByTestId("inspect-close").click();
  await expect(page.getByTestId("panel-inspect")).toHaveCount(0);
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "lines",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-panel")).toHaveCount(0);

  // Blank uncovered land stays quiet.
  await clickMapTile(canvas, blankTile);
  await expect(page.getByTestId("panel-inspect")).toHaveCount(0);
});

test("keeps Inspector placement writes bounded when card content grows at the stage edge", async ({
  page,
}) => {
  // A narrower window plus the Lines dock reserve leaves a ~560px stage:
  // the band where the card's right edge clamps against safeRight, the
  // placement boundary the sizing/placement feedback loop needs.
  await page.setViewportSize({ width: 920, height: 800 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  // Same running-line fixture as the inspection spec above: one road, three
  // stops, one saved bus line. A covered house inside the last stop's
  // radius-2 square and an uncovered house a few tiles south of it, still
  // left of stage centre so its card clamps on the right.
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });

  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect
    .poll(async () => {
      const { state } = await runtimeSnapshot(page);
      return ROUTE_STOPS.every((position) =>
        state.transit.stops.some(
          (stop) =>
            stop.status === "present" &&
            stop.position.x === position.x &&
            stop.position.y === position.y,
        ),
      );
    })
    .toBe(true);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await expect
    .poll(
      async () => (await runtimeSnapshot(page)).state.transit.vehicles.length,
    )
    .toBeGreaterThan(0);

  // Covered lot inside the last stop's radius-2 square: (12,4) is one tile
  // off stop (11,3) diagonally, (13,4) sits on the square's edge. The
  // uncovered lot at y=6 is three tiles off the stop vertically.
  const coveredOrigin = { x: 12, y: 4 };
  const coveredTile = { x: coveredOrigin.x + 1, y: coveredOrigin.y };
  const uncoveredOrigin = { x: 12, y: 6 };
  const uncoveredTile = { x: uncoveredOrigin.x + 1, y: uncoveredOrigin.y };

  await selectBuildLeaf(page, "zones", "residential");
  await dragMapTiles(page, canvas, coveredOrigin, uncoveredTile);
  await selectBuildLeaf(page, "buildings", "smallHouse");
  await clickMapTile(canvas, coveredOrigin);
  await clickMapTile(canvas, uncoveredOrigin);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.buildings.length)
    .toBe(2);

  const pauseButton = page.getByRole("button", { name: "Pause", exact: true });
  if ((await pauseButton.count()) > 0) {
    await pauseButton.click();
  }
  await expect(
    page.getByRole("button", { name: "Resume", exact: true }),
  ).toBeVisible();

  await selectTool(page, "select");
  // The dock stays open for both inspections so the stage keeps its narrow
  // width while the selection swaps.
  await openCommandDestination(page, "lines");
  const inspector = page.getByTestId("panel-inspect");

  // Covered card first: compact "Served by" content on a mid-map anchor.
  await clickMapTile(canvas, coveredTile);
  await expect(inspector.getByTestId("building-served-by")).toBeVisible();

  // Every placement write lands on the card's style attribute (left, top and
  // --arrow-offset together). A card whose width depends on its own `left`
  // re-measures after each placement, so a content swap near the stage edge
  // feeds placement -> measure -> placement until the values stop moving.
  await page.evaluate(() => {
    const card = document.querySelector<HTMLElement>(
      '[data-testid="panel-inspect"]',
    );
    if (card === null) {
      throw new Error("inspector card is not mounted");
    }
    const target = window as Window & {
      __inspectStyleMutations?: number;
      __inspectCard?: HTMLElement;
      __inspectCardHeight?: number;
    };
    target.__inspectStyleMutations = 0;
    target.__inspectCard = card;
    target.__inspectCardHeight = card.offsetHeight;
    new MutationObserver((records) => {
      target.__inspectStyleMutations =
        (target.__inspectStyleMutations ?? 0) + records.length;
    }).observe(card, { attributes: true, attributeFilter: ["style"] });
  });
  const styleMutations = () =>
    page.evaluate(
      () =>
        (window as Window & { __inspectStyleMutations?: number })
          .__inspectStyleMutations ?? 0,
    );

  // The uncovered house grows the card (two hint paragraphs) on an anchor
  // whose placement clamps against the dock-narrowed stage's right edge.
  await clickMapTile(canvas, uncoveredTile);
  await expect(inspector.getByTestId("coverage-quiet")).toBeVisible();

  // Placement writes arrive over consecutive frames; wait until the counter
  // holds still across two reads so a still-running feedback loop fails the
  // poll instead of slipping under a fixed sleep.
  await expect
    .poll(
      async () => {
        const before = await styleMutations();
        await page.waitForTimeout(150);
        const after = await styleMutations();
        return before === after;
      },
      { timeout: 15_000 },
    )
    .toBe(true);

  // The observer kept watching the pre-swap node: prove the card is that
  // same still-connected element (the observer alone cannot prove which node
  // its counted writes belong to), that placement reacted on it, that the
  // uncovered content made it taller, and that its right edge sits on the
  // clamp this test claims to exercise — stage right minus the popover
  // edge margin.
  const oracle = await page.evaluate(() => {
    const card = document.querySelector<HTMLElement>(
      '[data-testid="panel-inspect"]',
    );
    const stage = document.querySelector<HTMLElement>(
      '[data-testid="game-stage"]',
    );
    const target = window as Window & {
      __inspectCard?: HTMLElement;
      __inspectCardHeight?: number;
    };
    return {
      sameNode: card !== null && card === target.__inspectCard,
      isConnected: card?.isConnected === true,
      heightBefore: target.__inspectCardHeight ?? 0,
      heightAfter: card?.offsetHeight ?? -1,
      rightEdge: card?.getBoundingClientRect().right ?? Number.NaN,
      stageRight: stage?.getBoundingClientRect().right ?? Number.NaN,
    };
  });
  expect(oracle.sameNode, "inspector card remounted during the swap").toBe(
    true,
  );
  expect(oracle.isConnected, "inspector card is connected").toBe(true);

  // One content swap settles in a handful of writes (new size measured, one
  // placement pass, at most a follow-up correction). A width that tracks
  // `left` rewrites the style attribute once per oscillation step instead.
  const mutations = await styleMutations();
  expect(mutations).toBeGreaterThan(0);
  expect(mutations).toBeLessThanOrEqual(8);

  expect(
    oracle.heightAfter,
    "uncovered card is taller than the covered card",
  ).toBeGreaterThan(oracle.heightBefore);
  expect(
    Math.abs(oracle.rightEdge - (oracle.stageRight - INSPECTOR_POPOVER_EDGE)),
    "inspector card right edge sits on the stage-edge clamp",
  ).toBeLessThanOrEqual(1);
});
