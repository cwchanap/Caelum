import { expect, test } from "@playwright/test";
import {
  selectBuildLeaf,
  clickMapTile,
  createDefaultCity,
  dragMapTiles,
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
  await expect(inspector.getByText("Jobs 0 / 4")).toBeVisible();

  await clickMapTile(canvas, { x: 1, y: 1 });
  await expect(inspector.getByText("Residents 0 / 4")).toBeVisible();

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
  await expect(inspector.getByText("Residents 1 / 4")).toBeVisible();
  await clickMapTile(canvas, { x: 5, y: 1 });
  await expect(inspector.getByText("Jobs 1 / 4")).toBeVisible();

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
