import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { formatBudget } from "../../src/runtime/runtimeSelectors";
import {
  clickMapTile,
  createDefaultCity,
  dragMapTiles,
  drainGameplayQueue,
  hoverMapTile,
  mapTileViewportPoint,
  openCommandDestination,
  removeMapTile,
  runtimeSnapshot,
  selectBuildLeaf,
} from "./helpers";

// CAELUM-72 D6 acceptance 2: one real-WASM flow over street -> avenue widening.
// A two-way street with a side street crossing, two stops and a shuttle line
// is widened by dragging the Avenue tool along the street row: the taken-over
// row is reused for free, only the new lane tiles are charged, and the chip
// names the stroke "Avenue" before release. Undo restores the street, the
// second widening keeps the line connected both ways, save + load persists
// the derived avenue sides, a one-tile click under the Avenue tool still
// builds a plain street, an avenue stroke over a stop is refused whole with
// "A stop is in the way.", demolishing one lane leaves a one-way street, and
// no "1-Lane"/"2-Lane" name survives anywhere in the UI.
//
//   main street y=6, x=4..14; side street x=8, y=3..9 crosses it at (8,6).
//   stops (4,7) and (14,7) sit south of the street ends; the shuttle runs
//   stop A -> stop B -> stop A through the widened middle x=6..12.
//   The avenue occupies rows y=5 (new westbound) + y=6 (taken-over
//   eastbound); x=6 and x=12 are the narrowings where the lanes fold back
//   into the two-way street, and (8,5)+(8,6) junction with the side street.
const MAIN_Y = 6;
const STREET_FROM = { x: 4, y: MAIN_Y } as const;
const STREET_TO = { x: 14, y: MAIN_Y } as const;
const SIDE_FROM = { x: 8, y: 3 } as const;
const SIDE_TO = { x: 8, y: 9 } as const;
const STOPS = [
  { x: 4, y: 7 },
  { x: 14, y: 7 },
] as const;
const WIDEN_FROM = { x: 6, y: MAIN_Y } as const;
const WIDEN_TO = { x: 12, y: MAIN_Y } as const;
// New lane tiles on row y=5 for x=6..12, minus (8,5) which the side street
// already owns: six tiles at the shared $100 lane price.
const WIDEN_COST = 600;
const EASTBOUND_LANE = { x: 10, y: 6 } as const;
const WESTBOUND_LANE = { x: 10, y: 5 } as const;
const EMPTY_TILE = { x: 24, y: 15 } as const;
const EMPTY_TILE_2 = { x: 25, y: 16 } as const;
const BLOCK_STREET_FROM = { x: 16, y: 14 } as const;
const BLOCK_STREET_TO = { x: 22, y: 14 } as const;
const BLOCK_STOP = { x: 19, y: 15 } as const;
const BLOCK_DRAG_FROM = { x: 17, y: 15 } as const;
const BLOCK_DRAG_TO = { x: 21, y: 15 } as const;
const CITY_NAME = "Avenue Widening";

async function roadTiles(page: Page) {
  const snapshot = await runtimeSnapshot(page);
  return snapshot.state.map.tiles.filter((tile) => tile.kind === "road");
}

async function tileAt(page: Page, point: { x: number; y: number }) {
  const snapshot = await runtimeSnapshot(page);
  return snapshot.state.map.tiles.find(
    (tile) => tile.x === point.x && tile.y === point.y,
  );
}

/** Keep the acceptance frames in the Playwright report artifact (CI uploads
 *  `playwright-report/` and `test-results/`); nothing is committed. */
async function attachScreenshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await testInfo.attach(name, {
    body: await page.screenshot(),
    contentType: "image/png",
  });
}

/** Press-drag from one map tile to another and hold the end point so the
 *  caller can read the held preview and badge before releasing. */
async function holdRoadDrag(
  page: Page,
  canvas: Locator,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  const start = await mapTileViewportPoint(canvas, from);
  const end = await mapTileViewportPoint(canvas, to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
}

/** Click Pause only while the sim runs — a fresh or restored city may
 *  already be paused, in which case there is no Pause button to click. */
async function pauseIfRunning(page: Page): Promise<void> {
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  if (await pause.isVisible()) await pause.click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.paused)
    .toBe(true);
}

/** Resume only while paused so the sim is running for live assertions. */
async function resumeIfPaused(page: Page): Promise<void> {
  if ((await runtimeSnapshot(page)).state.paused) {
    await page.getByRole("button", { name: "Resume" }).click();
  }
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.paused)
    .toBe(false);
}

test("widens a street into an avenue across a side street and keeps the line running", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, CITY_NAME, "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toHaveAttribute("data-renderer", "webgpu");

  // ── Draw the street, its side street, two stops and a shuttle line ─────
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, STREET_FROM, STREET_TO);
  await dragMapTiles(page, canvas, SIDE_FROM, SIDE_TO);
  await expect
    .poll(async () => (await roadTiles(page)).length, { timeout: 15_000 })
    .toBe(17); // 11 street + 6 side-street tiles; (8,6) is the shared crossing

  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.transit.stops.filter(
          (stop) => stop.status === "present",
        ).length,
      { timeout: 15_000 },
    )
    .toBe(STOPS.length);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect
    .poll(async () => {
      const draft = (await runtimeSnapshot(page)).ui.routeDraft;
      return draft?.previewPending ?? true;
    })
    .toBe(false);
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Shuttle" }).check();
  await expect
    .poll(async () => {
      const draft = (await runtimeSnapshot(page)).ui.routeDraft;
      return {
        pending: draft?.previewPending ?? true,
        rejection: draft?.preview?.rejection?.code ?? null,
      };
    })
    .toEqual({ pending: false, rejection: null });
  await page.getByRole("button", { name: /^Save & run/ }).click();

  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const route = snapshot.state.transit.routes.at(-1);
        return {
          routes: snapshot.state.transit.routes.length,
          draftClosed: snapshot.ui.routeDraft === null,
          connected:
            route !== undefined &&
            !route.pathBroken &&
            route.legs.every((leg) => leg.status === "connected"),
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      routes: 1,
      draftClosed: true,
      connected: true,
    });
  const line = (await runtimeSnapshot(page)).state.transit.routes[0]!;
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.transit.vehicles.filter(
          (vehicle) => vehicle.lineId === line.id,
        ).length,
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);

  // Pause before any widening so the assertions below are deterministic.
  await pauseIfRunning(page);

  // ── First widening, held mid-drag: the chip names the stroke ──────────
  await selectBuildLeaf(page, "roads", "road-dual");
  await holdRoadDrag(page, canvas, WIDEN_FROM, WIDEN_TO);
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const preview = snapshot.ui.roadMutationPreview;
        return {
          dragging: snapshot.ui.drag !== null,
          accepted: preview !== null && preview.rejection === null,
          type: preview?.mutation?.type ?? null,
          preset:
            preview?.mutation?.type === "layRoadLine"
              ? preview.mutation.preset
              : null,
          cost: preview?.cost ?? null,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      dragging: true,
      accepted: true,
      type: "layRoadLine",
      preset: "dualBidirectional",
      cost: WIDEN_COST,
    });

  // Before release the chip says "Avenue" with the new-tiles-only price.
  const badge = page
    .getByTestId("map-text-overlay")
    .locator('.map-text-item[data-kind="cursorBadge"]');
  await expect(badge).toContainText("Avenue");
  await expect(badge).toContainText(formatBudget(WIDEN_COST));
  await attachScreenshot(page, testInfo, "avenue-widening-held");

  const budgetBeforeWiden = (await runtimeSnapshot(page)).state.budget;
  await page.mouse.up();
  await drainGameplayQueue(page);

  // The street row is taken over for free; only the six new lane tiles are
  // charged, and the interior columns carry the one-way arrows.
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        return {
          budget: snapshot.state.budget,
          eastbound: snapshot.state.map.tiles.find(
            (tile) =>
              tile.x === EASTBOUND_LANE.x && tile.y === EASTBOUND_LANE.y,
          )?.oneWay,
          westbound: snapshot.state.map.tiles.find(
            (tile) =>
              tile.x === WESTBOUND_LANE.x && tile.y === WESTBOUND_LANE.y,
          )?.oneWay,
          avenueSides: [EASTBOUND_LANE, WESTBOUND_LANE].map(
            (point) =>
              snapshot.state.map.tiles.find(
                (tile) => tile.x === point.x && tile.y === point.y,
              )?.avenueSide,
          ),
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      budget: budgetBeforeWiden - WIDEN_COST,
      eastbound: "east",
      westbound: "west",
      avenueSides: ["north", "south"],
    });
  await attachScreenshot(page, testInfo, "avenue-widened");

  // ── Undo last build, still paused: the street comes back ──────────────
  const undoShortcut = (await page.evaluate(() => navigator.platform)).includes(
    "Mac",
  )
    ? "Meta+Z"
    : "Control+Z";
  await page.keyboard.press(undoShortcut);
  await drainGameplayQueue(page);
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const newLane = snapshot.state.map.tiles.find(
          (tile) => tile.x === WESTBOUND_LANE.x && tile.y === WESTBOUND_LANE.y,
        );
        const streetRow = snapshot.state.map.tiles.find(
          (tile) => tile.x === EASTBOUND_LANE.x && tile.y === EASTBOUND_LANE.y,
        );
        return {
          newLaneKind: newLane?.kind ?? null,
          streetOneWay: streetRow?.oneWay ?? null,
          streetAvenueSide: streetRow?.avenueSide ?? null,
          budget: snapshot.state.budget,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      newLaneKind: "empty",
      streetOneWay: null,
      streetAvenueSide: null,
      budget: budgetBeforeWiden,
    });

  // ── Widen again and unpause: the line stays connected, both ways ──────
  await holdRoadDrag(page, canvas, WIDEN_FROM, WIDEN_TO);
  await page.mouse.up();
  await drainGameplayQueue(page);
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const route = snapshot.state.transit.routes.find(
          (candidate) => candidate.id === line.id,
        );
        return {
          budget: snapshot.state.budget,
          eastbound: snapshot.state.map.tiles.find(
            (tile) =>
              tile.x === EASTBOUND_LANE.x && tile.y === EASTBOUND_LANE.y,
          )?.oneWay,
          westbound: snapshot.state.map.tiles.find(
            (tile) =>
              tile.x === WESTBOUND_LANE.x && tile.y === WESTBOUND_LANE.y,
          )?.oneWay,
          pathBroken: route?.pathBroken,
          connected:
            route?.legs.every((leg) => leg.status === "connected") ?? false,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      budget: budgetBeforeWiden - WIDEN_COST,
      eastbound: "east",
      westbound: "west",
      pathBroken: false,
      connected: true,
    });

  await resumeIfPaused(page);
  await page.locator('[data-speed="4"]').click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.speed)
    .toBe(4);

  // The shuttle's bus keeps moving and serves legs in both directions —
  // outbound on the eastbound lane, return on the westbound one.
  const vehicleProgress = async () =>
    (await runtimeSnapshot(page)).state.transit.vehicles.map(
      (vehicle) =>
        `${vehicle.id}:${vehicle.itineraryIndex}:${vehicle.pathStepIndex}:${vehicle.stepProgress}`,
    );
  const initialProgress = await vehicleProgress();
  await expect
    .poll(vehicleProgress, { timeout: 30_000 })
    .not.toEqual(initialProgress);
  const legDirections = new Set<string>();
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const route = snapshot.state.transit.routes.find(
          (candidate) => candidate.id === line.id,
        );
        for (const vehicle of snapshot.state.transit.vehicles) {
          if (vehicle.lineId !== line.id || route === undefined) continue;
          const leg = route.legs[vehicle.itineraryIndex % route.legs.length];
          if (leg !== undefined) legDirections.add(leg.direction);
        }
        return [...legDirections].sort();
      },
      { timeout: 120_000 },
    )
    .toEqual(["outbound", "return"]);
  await pauseIfRunning(page);

  // ── Save and load: the avenue and the line persist ────────────────────
  await openCommandDestination(page, "city");
  const cityPanel = page.getByTestId("panel-city");
  await cityPanel.getByRole("button", { name: "Save Now" }).click();
  await expect(cityPanel.getByTestId("city-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await page.reload();
  await expect(page.getByTestId("city-library-screen")).toBeVisible();
  await page
    .getByRole("button", { name: new RegExp(`^Continue ${CITY_NAME}`) })
    .click();
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const route = snapshot.state.transit.routes.find(
          (candidate) => candidate.id === line.id,
        );
        return {
          activeCity: snapshot.persistence.activeCity?.name ?? null,
          busy: snapshot.persistence.busy,
          eastbound: snapshot.state.map.tiles.find(
            (tile) =>
              tile.x === EASTBOUND_LANE.x && tile.y === EASTBOUND_LANE.y,
          )?.oneWay,
          westbound: snapshot.state.map.tiles.find(
            (tile) =>
              tile.x === WESTBOUND_LANE.x && tile.y === WESTBOUND_LANE.y,
          )?.oneWay,
          avenueSide: snapshot.state.map.tiles.find(
            (tile) =>
              tile.x === EASTBOUND_LANE.x && tile.y === EASTBOUND_LANE.y,
          )?.avenueSide,
          pathBroken: route?.pathBroken,
          connected:
            route?.legs.every((leg) => leg.status === "connected") ?? false,
        };
      },
      { timeout: 30_000 },
    )
    .toEqual({
      activeCity: CITY_NAME,
      busy: false,
      eastbound: "east",
      westbound: "west",
      avenueSide: "north",
      pathBroken: false,
      connected: true,
    });

  // Keep the rest of the flow deterministic: the loaded city may resume the
  // simulation, so pause again before touching the budget.
  await pauseIfRunning(page);

  // ── Hover empty land with the Avenue tool: the chip says Street ───────
  await selectBuildLeaf(page, "roads", "road-dual");
  await hoverMapTile(canvas, EMPTY_TILE);
  await expect(badge).toContainText("Street");
  await clickMapTile(canvas, EMPTY_TILE);
  await expect
    .poll(async () => {
      const tile = await tileAt(page, EMPTY_TILE);
      return {
        kind: tile?.kind ?? null,
        oneWay: tile?.oneWay ?? null,
        avenueSide: tile?.avenueSide ?? null,
      };
    })
    .toEqual({ kind: "road", oneWay: null, avenueSide: null });

  // ── An avenue stroke over a stop is refused whole ─────────────────────
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, BLOCK_STREET_FROM, BLOCK_STREET_TO);
  await selectBuildLeaf(page, "transit", "busStop");
  await clickMapTile(canvas, BLOCK_STOP);
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.transit.stops.filter(
          (stop) => stop.status === "present",
        ).length,
      { timeout: 15_000 },
    )
    .toBe(STOPS.length + 1);

  await selectBuildLeaf(page, "roads", "road-dual");
  const budgetBeforeBlocked = (await runtimeSnapshot(page)).state.budget;
  await holdRoadDrag(page, canvas, BLOCK_DRAG_FROM, BLOCK_DRAG_TO);
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const preview = snapshot.ui.roadMutationPreview;
        return {
          dragging: snapshot.ui.drag !== null,
          type: preview?.mutation?.type ?? null,
          code: preview?.rejection?.code ?? null,
          blockedReason: preview?.rejection?.context.blockedReason ?? null,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      dragging: true,
      type: "layRoadLine",
      code: "blockedTile",
      blockedReason: "busStop",
    });
  await expect(badge).toContainText("A stop is in the way.");
  await expect(badge).not.toContainText("1-Lane");
  await expect(badge).not.toContainText("2-Lane");
  await page.mouse.up();
  await drainGameplayQueue(page);

  // The rejected commit reports the same message on the feedback card;
  // check it for old preset names while it is on screen.
  const feedback = page.getByTestId("action-feedback");
  await expect(feedback).toBeVisible();
  await expect(feedback).toContainText("A stop is in the way.");
  await expect(feedback).not.toContainText("1-Lane");
  await expect(feedback).not.toContainText("2-Lane");

  // All-or-nothing: nothing was built and nothing was charged.
  await expect
    .poll(async () => {
      const snapshot = await runtimeSnapshot(page);
      return {
        budget: snapshot.state.budget,
        laneTile: (await tileAt(page, BLOCK_DRAG_FROM))?.kind ?? null,
        stopPresent: snapshot.state.transit.stops.some(
          (stop) =>
            stop.status === "present" &&
            stop.position.x === BLOCK_STOP.x &&
            stop.position.y === BLOCK_STOP.y,
        ),
      };
    })
    .toEqual({
      budget: budgetBeforeBlocked,
      laneTile: "empty",
      stopPresent: true,
    });

  // ── Demolish one side of the avenue: the other is a one-way street ────
  await removeMapTile(page, canvas, WESTBOUND_LANE);
  await expect
    .poll(async () => {
      const survivor = await tileAt(page, EASTBOUND_LANE);
      const demolished = await tileAt(page, WESTBOUND_LANE);
      return {
        survivorKind: survivor?.kind ?? null,
        survivorOneWay: survivor?.oneWay ?? null,
        survivorAvenueSide: survivor?.avenueSide ?? null,
        demolishedKind: demolished?.kind ?? null,
      };
    })
    .toEqual({
      survivorKind: "road",
      survivorOneWay: "east",
      survivorAvenueSide: null,
      demolishedKind: "empty",
    });
  await attachScreenshot(page, testInfo, "one-way-street-survivor");

  // ── No "1-Lane"/"2-Lane" name survives in panel, chip or messages ─────
  await openCommandDestination(page, "build");
  const panel = page.getByTestId("panel-build");
  await expect(panel).toBeVisible();
  // The panel restores the last open group; step back to the group list
  // first when it reopens inside Roads.
  const buildBack = page.getByTestId("build-back");
  if (await buildBack.isVisible()) await buildBack.click();
  await page.getByTestId("build-group-roads").click();
  await expect(panel).toContainText("Street");
  await expect(panel).toContainText("One-way street");
  await expect(panel).toContainText("Avenue");
  await expect(panel).not.toContainText("1-Lane");
  await expect(panel).not.toContainText("2-Lane");
  await page.getByRole("button", { name: "Close Build" }).click();
  await selectBuildLeaf(page, "roads", "road-dual");
  await hoverMapTile(canvas, EMPTY_TILE_2);
  await expect(badge).toContainText("Street");
  await expect(badge).not.toContainText("1-Lane");
  await expect(badge).not.toContainText("2-Lane");
  await attachScreenshot(page, testInfo, "final");
});
