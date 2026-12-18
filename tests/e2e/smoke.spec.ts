import { expect, test } from "@playwright/test";
import {
  selectBuildLeaf,
  clickMapTile,
  createDefaultCity,
  dragMapTiles,
  hoverMapTile,
  runtimeSnapshot,
  openCommandDestination,
  selectTool,
  centerAtMaxZoom,
} from "./helpers";

test("loads the svelte shell and supports area painting and zoned buildings", async ({
  page,
}) => {
  await createDefaultCity(page);

  const faviconHref = await page
    .locator('link[rel="icon"]')
    .first()
    .getAttribute("href");
  expect(faviconHref).toMatch(/app-icon\.png/);
  const faviconResponse = await page.request.get(faviconHref ?? "");
  expect(faviconResponse.ok()).toBe(true);
  // The served asset is a real PNG: image/png MIME plus the 8-byte signature.
  expect(faviconResponse.headers()["content-type"]).toMatch(/image\/png/);
  const faviconBody = await faviconResponse.body();
  expect([...faviconBody.subarray(0, 8)]).toEqual([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);

  await expect(page.getByTestId("game-shell")).toBeVisible();
  const topbar = page.getByTestId("topbar");
  const timeReadout = topbar.locator(".readout", {
    hasText: "Time",
  });
  const populationReadout = topbar.locator(".readout", {
    hasText: "Population",
  });
  await expect(topbar).toBeVisible();
  await expect(topbar.getByText("$120,000")).toBeVisible();
  await expect(timeReadout.getByText("Day 1 00:00")).toBeVisible();
  await expect(populationReadout.getByText("0")).toBeVisible();
  await openCommandDestination(page, "city");
  const city = page.getByTestId("panel-city");
  await expect(city.getByText("Standard Sandbox")).toBeVisible();
  await expect(
    city.locator(".dispatch-val", { hasText: "Crossroads" }),
  ).toBeVisible();

  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  await selectBuildLeaf(page, "zones", "residential");
  await dragMapTiles(page, canvas, { x: 1, y: 1 }, { x: 3, y: 2 });

  await selectBuildLeaf(page, "zones", "commercial");
  await dragMapTiles(page, canvas, { x: 5, y: 1 }, { x: 7, y: 3 });

  await selectBuildLeaf(page, "buildings", "supermarket");
  await clickMapTile(canvas, { x: 5, y: 1 });
  await expect(topbar.getByText("$112,000")).toBeVisible();

  await selectBuildLeaf(page, "buildings", "smallHouse");
  await clickMapTile(canvas, { x: 1, y: 1 });

  await expect(topbar.getByText("$108,000")).toBeVisible();
  await expect(populationReadout.getByText("0")).toBeVisible();

  await selectTool(page, "select");
  await clickMapTile(canvas, { x: 5, y: 1 });
  const inspector = page.getByTestId("panel-inspect");
  await expect(inspector.getByTestId("building-panel")).toBeVisible();
  await expect(inspector.getByText("Workplace · 0 of 4 jobs")).toBeVisible();

  await clickMapTile(canvas, { x: 1, y: 1 });
  await expect(inspector.getByText("Home · 0 of 4 residents")).toBeVisible();

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 1, y: 0 }, { x: 7, y: 0 });
  await expect(topbar.getByText("$107,300")).toBeVisible();

  await openCommandDestination(page, "data");
  const data = page.getByTestId("panel-data");
  const traffic = data
    .getByRole("group", { name: "Overlays" })
    .getByRole("button", { name: /^Traffic/ });
  await expect(traffic).toBeVisible();
  await traffic.click();
  await expect(traffic).toHaveAttribute("aria-pressed", "true");
  await traffic.click();
  await expect(traffic).toHaveAttribute("aria-pressed", "false");

  await selectBuildLeaf(page, "transit", "busTerminal");
  await page.keyboard.press("r");
  await expect(
    page
      .getByTestId("command-active-mode")
      .locator(".command-shelf__mode-value"),
  ).toHaveText("Bus Terminal · 90°");

  await page.getByRole("button", { name: "Resume" }).click();
  const populationValue = populationReadout.locator(".readout-value");
  await expect
    .poll(async () => (await populationValue.textContent())?.trim() ?? "")
    .toBe("1");
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();

  await selectTool(page, "select");
  await clickMapTile(canvas, { x: 1, y: 1 });
  await expect(inspector.getByText("Home · 1 of 4 residents")).toBeVisible();
  await clickMapTile(canvas, { x: 5, y: 1 });
  await expect(inspector.getByText("Workplace · 1 of 4 jobs")).toBeVisible();

  await page.getByRole("button", { name: "Resume" }).click();
  const clockValue = timeReadout.locator(".readout-value");
  // Poll for a real advance: the value must match the clock format AND must not
  // be the initial "Day 1 00:00" (the `(?!00:00$)` lookahead). Without the
  // lookahead an empty/transient text or the initial value could satisfy a
  // loose `.not.toBe`, false-passing the test.
  await expect
    .poll(async () => (await clockValue.textContent())?.trim() ?? "")
    .toMatch(/^Day 1 (?!00:00$)\d{2}:\d{2}$/);
  await expect(clockValue).toHaveText(/^Day 1 \d{2}:\d{2}$/);
});

test("demolishes an inclusive rectangle in Blank Grid", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createDefaultCity(page, "E2E City", "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 4, y: 4 }, { x: 8, y: 4 });
  await dragMapTiles(page, canvas, { x: 4, y: 6 }, { x: 8, y: 6 });

  await selectTool(page, "demolish");
  await dragMapTiles(page, canvas, { x: 4, y: 4 }, { x: 7, y: 6 });

  await expect
    .poll(async () => {
      const tiles = (await runtimeSnapshot(page)).state.map.tiles;
      const kind = (x: number, y: number) =>
        tiles.find((tile) => tile.x === x && tile.y === y)?.kind;
      return {
        top: [4, 5, 6, 7].map((x) => kind(x, 4)),
        bottom: [4, 5, 6, 7].map((x) => kind(x, 6)),
        outsideTop: kind(8, 4),
        outsideBottom: kind(8, 6),
      };
    })
    .toEqual({
      top: ["empty", "empty", "empty", "empty"],
      bottom: ["empty", "empty", "empty", "empty"],
      outsideTop: "road",
      outsideBottom: "road",
    });
});

test("Space toggles pause and Space+drag pans without building roads", async ({
  page,
}) => {
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const timeReadout = page
    .getByTestId("topbar")
    .locator(".readout", { hasText: "Time" });
  const clockValue = timeReadout.locator(".readout-value");
  const pauseButton = page.getByRole("button", { name: "Pause" });
  const resumeButton = page.getByRole("button", { name: "Resume" });

  // A new city starts paused. Focus the map with a plain select click on an
  // empty tile first: Space belongs to whatever has focus, and the canvas
  // click leaves it on the body.
  await selectTool(page, "select");
  await clickMapTile(canvas, { x: 2, y: 2 });
  await expect(resumeButton).toBeVisible();

  // Space tap 1: the city runs and the clock actually advances.
  await page.keyboard.press("Space");
  await expect(pauseButton).toBeVisible();
  expect((await runtimeSnapshot(page)).state.paused).toBe(false);
  await expect
    .poll(async () => (await clockValue.textContent())?.trim() ?? "")
    .toMatch(/^Day 1 (?!00:00$)\d{2}:\d{2}$/);

  // Space tap 2: back to paused.
  await page.keyboard.press("Space");
  await expect(resumeButton).toBeVisible();
  expect((await runtimeSnapshot(page)).state.paused).toBe(true);

  // Space+drag under the road tool on a zoomed map pans; it must neither
  // toggle pause nor build the previewed road stroke. The click on the
  // topbar readout returns focus to the body after the tool buttons.
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await timeReadout.click();
  await centerAtMaxZoom(page, { x: 14, y: 9 });
  const camera = async () => (await runtimeSnapshot(page)).camera;
  await expect.poll(camera).not.toBeNull();
  // Full road state, not just coordinates: one-way flags, connections,
  // structure ownership, track, zoning, and road structures must all survive
  // the Space+drag gesture untouched.
  const roadState = async () => {
    const map = (await runtimeSnapshot(page)).state.map;
    return {
      roads: map.tiles
        .filter((tile) => tile.kind === "road")
        .map(
          ({
            id,
            x,
            y,
            kind,
            area,
            hasTrack,
            oneWay,
            roadConnections,
            roadStructureId,
          }) => ({
            id,
            x,
            y,
            kind,
            area,
            hasTrack,
            oneWay,
            roadConnections,
            roadStructureId,
          }),
        )
        .sort((a, b) => a.id.localeCompare(b.id)),
      roadStructures: [...map.roadStructures].sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
    };
  };
  const roadsBefore = await roadState();
  const cameraBefore = (await camera())!;

  const box = await canvas.boundingBox();
  expect(box, "game canvas has a bounding box").not.toBeNull();
  const centerX = box!.x + box!.width / 2;
  const centerY = box!.y + box!.height / 2;
  await page.keyboard.down("Space");
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + 160, centerY + 120, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Space");

  await expect
    .poll(async () => {
      const current = await camera();
      if (current === null) return 0;
      return Math.hypot(
        current.center.x - cameraBefore.center.x,
        current.center.y - cameraBefore.center.y,
      );
    }, "Space+drag pans the camera")
    .toBeGreaterThan(0.5);
  expect(await roadState(), "Space+drag leaves road state unchanged").toEqual(
    roadsBefore,
  );
  expect(
    (await runtimeSnapshot(page)).state.paused,
    "Space+drag leaves the paused state unchanged",
  ).toBe(true);
  await expect(resumeButton).toBeVisible();
});

test("P toggles pause and resume while the clock stops and advances", async ({
  page,
}) => {
  await createDefaultCity(page);
  const pauseButton = page.locator('[data-action="pause"]');
  const clockValue = page
    .getByTestId("topbar")
    .locator(".readout", { hasText: "Time" })
    .locator(".readout-value");

  // A new city starts paused on the initial clock; P is the plain-letter
  // pause shortcut.
  await expect(pauseButton).toHaveAttribute("aria-label", "Resume");
  expect((await runtimeSnapshot(page)).state.paused).toBe(true);
  const initialClockText = (await clockValue.textContent())?.trim() ?? "";
  expect(initialClockText).toBe("Day 1 00:00");

  await page.keyboard.press("p");
  await expect(pauseButton).toHaveAttribute("aria-label", "Pause");
  expect((await runtimeSnapshot(page)).state.paused).toBe(false);
  const resumedTime = (await runtimeSnapshot(page)).state.time;
  // The live frame loop advances the simulation clock while resumed; the
  // displayed readout must show a real advanced clock, not just any
  // non-empty or transient text.
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.time)
    .toBeGreaterThan(resumedTime);
  await expect
    .poll(async () => (await clockValue.textContent())?.trim() ?? "")
    .toMatch(/^Day 1 (?!00:00$)\d{2}:\d{2}$/);
  const resumedClockText = (await clockValue.textContent())?.trim() ?? "";
  expect(resumedClockText).toMatch(/^Day 1 (?!00:00$)\d{2}:\d{2}$/);
  expect(resumedClockText).not.toBe(initialClockText);

  await page.keyboard.press("p");
  await expect(pauseButton).toHaveAttribute("aria-label", "Resume");
  expect((await runtimeSnapshot(page)).state.paused).toBe(true);
  // The displayed clock at pause is a valid reading and becomes the value
  // that must not move while paused.
  const pausedClockText = (await clockValue.textContent())?.trim() ?? "";
  expect(pausedClockText).toMatch(/^Day 1 \d{2}:\d{2}$/);
  const pausedTime = (await runtimeSnapshot(page)).state.time;
  const pausedClock = (await runtimeSnapshot(page)).state.clockMinutes;
  // Real elapsed time changes nothing while paused — state and display.
  await page.waitForTimeout(1_500);
  const settled = await runtimeSnapshot(page);
  expect(settled.state.time).toBe(pausedTime);
  expect(settled.state.clockMinutes).toBe(pausedClock);
  expect((await clockValue.textContent())?.trim() ?? "").toBe(pausedClockText);
  // Even a manual tick through the same WASM path cannot advance a paused
  // city.
  await page.evaluate(async () => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: { tick: (delta: number) => Promise<unknown> };
      }
    ).__caelumRuntime;
    if (runtime === undefined) {
      throw new Error("window.__caelumRuntime is unavailable");
    }
    await runtime.tick(30);
  });
  const afterTick = await runtimeSnapshot(page);
  expect(afterTick.state.time).toBe(pausedTime);
  expect(afterTick.state.paused).toBe(true);
  expect((await clockValue.textContent())?.trim() ?? "").toBe(pausedClockText);
});

test("previews and rejects a wrong-zone building with plain player-facing labels", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "Wrong Zone", "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  // A 3x2 Residential block matching the Factory footprint.
  await selectBuildLeaf(page, "zones", "residential");
  await dragMapTiles(page, canvas, { x: 8, y: 8 }, { x: 10, y: 9 });
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.map.tiles.filter(
          (tile) => tile.area === "residential",
        ).length,
    )
    .toBe(6);

  const badge = page.locator('.map-text-item[data-kind="cursorBadge"]');
  const readout = page.getByTestId("map-text-cursor-readout");
  const mode = page.getByTestId("command-active-mode");
  // No player-facing surface may leak the retired technical labels: no
  // "Area Residential"/"AREA RESIDENTIAL" zone ids and no "FACTORY 0" tool
  // ids. Scoped to the mode/hover/building/toast surfaces so speed digits
  // and shortcut chips elsewhere on the shelf cannot false-positive.
  const expectNoTechnicalLabels = async () => {
    const surfaces = await page.evaluate(() => {
      const selectors = [
        '[data-testid="command-active-mode"]',
        '[data-testid="map-text-overlay"]',
        '[data-testid="map-text-cursor-readout"]',
        '[data-testid="panel-build"]',
        '[data-testid="action-feedback"]',
        '[data-testid="panel-inspect"]',
      ];
      return selectors.flatMap((selector) =>
        [...document.querySelectorAll(selector)].map(
          (element) => element.textContent ?? "",
        ),
      );
    });
    for (const text of surfaces) {
      expect(text).not.toMatch(/area residential/i);
      expect(text).not.toMatch(/factory\s+0/i);
    }
  };

  // Residential is still armed with the dock closed: hovering painted land
  // shows the plain zone chip, and the same surfaces already stay free of
  // technical labels before the wrong-zone preview even begins.
  await hoverMapTile(canvas, { x: 8, y: 8 });
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText("⦿ Residential zone · Free");
  await expect(readout).toHaveText("Residential zone, Free");
  await expectNoTechnicalLabels();

  // Picking Factory keeps the Build dock open on Buildings, so the armed
  // tile badge, facts footer, and shelf mode readout are all on screen.
  await openCommandDestination(page, "build");
  await page.getByTestId("command-plate-buildings").click();
  await page.getByTestId("build-item-factory").click();
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "build",
  );
  const factoryTile = page.getByTestId("build-item-factory");
  await expect(factoryTile).toHaveClass(/active/);
  await expect(
    factoryTile.locator('[data-testid="build-item-active-badge"]'),
  ).toHaveText("Placing");

  await hoverMapTile(canvas, { x: 8, y: 8 });
  await expect(badge).toBeVisible();
  await expect(badge).toHaveClass(/map-text-danger/);
  await expect(badge).toHaveText("⊘ Factory · $16,000 · Needs Industrial zone");
  await expect(readout).toHaveText("Factory, $16,000, Needs Industrial zone");
  await expect(mode.locator(".command-shelf__eyebrow")).toHaveText("Placing");
  await expect(mode.locator(".command-shelf__mode-value")).toHaveText(
    "Factory · 0°",
  );
  await expect(page.getByTestId("command-destination-build")).toHaveClass(
    /is-active/,
  );

  await clickMapTile(canvas, { x: 8, y: 8 });
  const feedback = page.getByTestId("action-feedback");
  await expect(feedback).toBeVisible();
  await expect(feedback).toHaveAttribute("data-source", "rejection");
  await expect(feedback.locator(".action-feedback-message")).toHaveText(
    "A factory needs Industrial land. Paint an Industrial zone here first, or pick a home for Residential land.",
  );
  const afterReject = await runtimeSnapshot(page);
  expect(afterReject.state.buildings).toHaveLength(0);
  expect(afterReject.state.budget).toBe(120_000);

  // The rejected click changes nothing about the armed tool or the dock.
  await expect(page.getByTestId("command-panel")).toHaveAttribute(
    "data-command-panel",
    "build",
  );
  await expect(mode.locator(".command-shelf__mode-value")).toHaveText(
    "Factory · 0°",
  );

  // The unrotated hover chip carries no rotation at all.
  await expectNoTechnicalLabels();
  expect(await badge.textContent()).not.toContain("°");
  expect(await readout.textContent()).not.toContain("°");
});
