import { expect, test, type Page, type TestInfo } from "@playwright/test";
import {
  clickMapTile,
  createDefaultCity,
  dragMapTiles,
  mapTileViewportPoint,
  openCommandDestination,
  removeMapTile,
  runtimeSnapshot,
  sampleTilePixels,
  selectBuildLeaf,
  selectTool,
  settleLayout,
  type PixelProbe,
} from "./helpers";

// HPA-982 acceptance: a real WASM bus loop loses a non-stop road tile, the
// lines card reports the cut, and a 1-Lane (directionless TwoWay) drag across
// both surviving ends repairs it. The preview must reuse the existing asphalt
// neutrally (no green on surviving tiles), quote only the missing tile, and
// the commit must reconnect the same line for that exact debit. Detailed
// dual-carriageway, undo and one-way diagnosis stay in the Rust suites.
const ROAD_Y = 4;
const ROAD_XS = [3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
const GAP = { x: 5, y: ROAD_Y } as const;
const REPAIR_START = { x: 4, y: ROAD_Y } as const;
const REPAIR_END = { x: 6, y: ROAD_Y } as const;
const STOPS = [
  { x: 3, y: 3 },
  { x: 7, y: 3 },
  { x: 11, y: 3 },
] as const;
const CUT_GUIDANCE =
  "The road is cut. A road tile is missing on this leg. Drag a road across the gap to reconnect it.";
const ROAD_COST = 100;
const ROAD_FILL = [95, 109, 117] as const;

// Surviving endpoints are sampled away from the centerline, kerb band and the
// neutral reuse outline; the gap is sampled dead centre, where the preview's
// green fill is the only layer above the shaded ground.
const REPAIR_PROBES: PixelProbe[] = [
  { tile: GAP, dx: 0, dy: 8 },
  { tile: REPAIR_START, dx: -9, dy: 8 },
  { tile: REPAIR_END, dx: 9, dy: 8 },
];

function maxChannelDelta(
  a: [number, number, number],
  b: [number, number, number],
): number {
  return Math.max(
    Math.abs(a[0] - b[0]),
    Math.abs(a[1] - b[1]),
    Math.abs(a[2] - b[2]),
  );
}

async function roadTiles(page: Page) {
  const snapshot = await runtimeSnapshot(page);
  return snapshot.state.map.tiles.filter((tile) => tile.kind === "road");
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

test("repairs a cut bus loop over both surviving ends at the missing-tile price", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "Road Repair", "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toHaveAttribute("data-renderer", "webgpu");

  // One corridor with no alternate road: a loop of three roadside stops.
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(
    page,
    canvas,
    { x: ROAD_XS[0], y: ROAD_Y },
    { x: ROAD_XS[ROAD_XS.length - 1], y: ROAD_Y },
  );
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect
    .poll(async () => (await roadTiles(page)).length, { timeout: 15_000 })
    .toBe(ROAD_XS.length);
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
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Loop" }).check();
  await page.getByRole("button", { name: /^Save & run/ }).click();

  await expect
    .poll(async () => {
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
    })
    .toEqual({ routes: 1, draftClosed: true, connected: true });
  const line = (await runtimeSnapshot(page)).state.transit.routes[0]!;

  // Demolish a non-stop tile: the only path between the outer stops is cut.
  await removeMapTile(page, canvas, GAP);
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const route = snapshot.state.transit.routes.find(
          (candidate) => candidate.id === line.id,
        );
        return {
          roadTiles: snapshot.state.map.tiles.filter(
            (tile) => tile.kind === "road",
          ).length,
          // Every remaining road tile is on this one corridor: there is no
          // alternative legal route around the cut.
          oneCorridor: snapshot.state.map.tiles
            .filter((tile) => tile.kind === "road")
            .every(
              (tile) =>
                tile.y === ROAD_Y &&
                tile.x >= ROAD_XS[0] &&
                tile.x <= ROAD_XS[ROAD_XS.length - 1]!,
            ),
          pathBroken: route?.pathBroken,
          cutLegs:
            route?.legs.filter(
              (leg) =>
                leg.status !== "connected" &&
                leg.failureReason === "roadCut" &&
                leg.currentPath === null &&
                leg.lastValidPath !== null,
            ).length ?? 0,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      roadTiles: ROAD_XS.length - 1,
      oneCorridor: true,
      pathBroken: true,
      cutLegs: 2,
    });

  // The lines card names the real reason, offers Focus and focuses that leg.
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId(`route-status-${line.id}`)).toHaveText(
    "Broken",
  );
  const failure = page.locator(".route-failure").first();
  await expect(failure.locator(".route-repair-guidance")).toHaveText(
    CUT_GUIDANCE,
  );
  await expect(failure.getByRole("button", { name: /^Focus/ })).toBeVisible();
  const cutRoute = (await runtimeSnapshot(page)).state.transit.routes.find(
    (candidate) => candidate.id === line.id,
  )!;
  const cutLegIndex = cutRoute.legs.findIndex(
    (leg) => leg.failureReason === "roadCut",
  );
  expect(cutLegIndex, "cut leg index").toBeGreaterThanOrEqual(0);
  await failure.getByRole("button", { name: /^Focus/ }).click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).ui.routeFailureFocus)
    .toEqual({ routeId: line.id, legIndex: cutLegIndex });
  await attachScreenshot(page, testInfo, "cut-card");

  // Baseline pixels before pointing at the gap; the pointer off the board
  // keeps hover and previews out of the comparison.
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await page.mouse.move(1, 1);
  await settleLayout(page);
  const baseline = await sampleTilePixels(page, REPAIR_PROBES);

  // Drag the 1-Lane tool across both surviving ends and hold the preview.
  const start = await mapTileViewportPoint(canvas, REPAIR_START);
  const end = await mapTileViewportPoint(canvas, REPAIR_END);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const preview = snapshot.ui.roadMutationPreview;
        return {
          dragging: snapshot.ui.drag !== null,
          accepted: preview !== null && preview.rejection === null,
          type: preview?.mutation?.type ?? null,
          cost: preview?.cost ?? null,
          changed: (preview?.changedTiles ?? [])
            .map((point) => `${point.x},${point.y}`)
            .sort(),
          skipped: (preview?.skippedTiles ?? []).length,
          warnings: (preview?.warnings ?? []).map((warning) => warning.code),
          impacts: (preview?.routeImpacts ?? []).map((impact) => impact.kind),
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      dragging: true,
      accepted: true,
      type: "layRoadLine",
      cost: ROAD_COST,
      changed: [
        `${REPAIR_START.x},${ROAD_Y}`,
        `${GAP.x},${ROAD_Y}`,
        `${REPAIR_END.x},${ROAD_Y}`,
      ],
      skipped: 0,
      // No blocked/unaffordable footprint; the existing line is rerouted back
      // onto its repaired path.
      warnings: ["routeWillReroute"],
      impacts: ["rerouted"],
    });
  // The cursor badge quotes the same authoritative one-tile price; require
  // the badge separator or end of text so $1000, $100,000 and $100.50 fail.
  await expect(
    page
      .getByTestId("map-text-overlay")
      .locator('.map-text-item[data-kind="cursorBadge"]'),
  ).toHaveText(/\$100(?:\s*·|$)/);

  const held = await sampleTilePixels(page, REPAIR_PROBES);
  const gapBaseline = baseline[0] ?? null;
  const gapHeld = held[0] ?? null;
  expect(gapBaseline, "gap baseline").not.toBeNull();
  expect(gapHeld, "gap held").not.toBeNull();
  if (gapBaseline === null || gapHeld === null) throw new Error("gap probes");
  // Green gap-only highlight: more green, less blue than the shaded ground.
  expect(gapHeld[1], "gap green rises").toBeGreaterThan(gapBaseline[1] + 8);
  expect(gapHeld[2], "gap blue falls").toBeLessThan(gapBaseline[2] - 12);
  // Surviving asphalt stays neutral: no green/red fill on reused tiles.
  for (const index of [1, 2]) {
    const before = baseline[index] ?? null;
    const during = held[index] ?? null;
    expect(before, `reuse ${index} baseline`).not.toBeNull();
    expect(during, `reuse ${index} held`).not.toBeNull();
    if (before === null || during === null) throw new Error("reuse probes");
    expect(
      maxChannelDelta(before, during),
      `reuse ${index} baseline=${JSON.stringify(before)} held=${JSON.stringify(during)}`,
    ).toBeLessThanOrEqual(8);
  }
  await attachScreenshot(page, testInfo, "repair-preview");

  const budgetBefore = (await runtimeSnapshot(page)).state.budget;
  await page.mouse.up();

  // Same line reconnected, charged exactly the quoted missing tile.
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const route = snapshot.state.transit.routes.find(
          (candidate) => candidate.id === line.id,
        );
        return {
          budget: snapshot.state.budget,
          roadTiles: snapshot.state.map.tiles.filter(
            (tile) => tile.kind === "road",
          ).length,
          pathBroken: route?.pathBroken,
          connected:
            route?.legs.every((leg) => leg.status === "connected") ?? false,
          stopIds: route?.stopIds,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      budget: budgetBefore - ROAD_COST,
      roadTiles: ROAD_XS.length,
      pathBroken: false,
      connected: true,
      stopIds: line.stopIds,
    });

  // The repaired tile reads as asphalt once committed.
  await selectTool(page, "select");
  await page.mouse.move(1, 1);
  await settleLayout(page);
  const committed = await sampleTilePixels(page, [{ tile: GAP, dx: 0, dy: 8 }]);
  const asphalt = committed[0] ?? null;
  expect(asphalt, "repaired tile").not.toBeNull();
  if (asphalt === null) throw new Error("repaired tile probe");
  for (let channel = 0; channel < 3; channel += 1) {
    expect(
      Math.abs(asphalt[channel]! - ROAD_FILL[channel]!),
      `repaired tile channel ${channel}`,
    ).toBeLessThanOrEqual(8);
  }

  await openCommandDestination(page, "lines");
  await expect(page.getByTestId(`route-status-${line.id}`)).toHaveText(
    "Running",
  );
  await expect(page.locator(".route-repair-guidance")).toHaveCount(0);
  await attachScreenshot(page, testInfo, "repaired-running");
});
