import { expect, test, type Page } from "@playwright/test";
import { formatBudget } from "../../src/runtime/runtimeSelectors";
import {
  clickMapTile,
  createDefaultCity,
  dragMapTiles,
  drainGameplayQueue,
  mapTileViewportPoint,
  openCommandDestination,
  runtimeSnapshot,
  sampleTilePixels,
  selectBuildLeaf,
} from "./helpers";

// CAELUM-75: bus lanes come and go on an avenue that is there already, while a
// line runs along it.
//
//   avenue rows y=5 (westbound) + y=6 (eastbound), x=2..25
//   stops at (4,7) and (23,7); bus lanes on the twelve tiles x=8..19
const AVENUE = [
  { x: 2, y: 6 },
  { x: 25, y: 6 },
] as const;
const STOPS = [
  { x: 4, y: 7 },
  { x: 23, y: 7 },
] as const;
const LANES_COST = 1_200;

/** The two outer lanes and the grey inner lane beside the southern one. */
const LANE_PROBES = [
  { tile: { x: 13, y: 5 }, dx: 0, dy: -6 },
  { tile: { x: 13, y: 6 }, dx: 0, dy: 6 },
  { tile: { x: 13, y: 6 }, dx: 0, dy: -6 },
];

async function busLanes(page: Page) {
  const { state } = await runtimeSnapshot(page);
  return {
    tiles: state.map.tiles.filter((tile) => tile.busLane === true).length,
    budget: state.budget,
    lineRuns: state.transit.routes.every(
      (route) =>
        !route.pathBroken &&
        route.legs.every((leg) => leg.status === "connected"),
    ),
    buses: state.transit.vehicles.length,
  };
}

/** Which probes show the red-brown bus lane rather than grey asphalt. */
async function redProbes(page: Page): Promise<boolean[]> {
  const samples = await sampleTilePixels(page, LANE_PROBES);
  return samples.map((rgb) => rgb !== null && rgb[0] - rgb[2] > 60);
}

test("adds bus lanes along an avenue, undoes them, and takes them out for free", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "Bus Lanes", "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  await selectBuildLeaf(page, "roads", "road-dual");
  await dragMapTiles(page, canvas, ...AVENUE);
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of STOPS) await clickMapTile(canvas, stop);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.transit.stops.length)
    .toBe(STOPS.length);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of STOPS) await clickMapTile(canvas, stop);
  await expect
    .poll(async () => {
      const draft = (await runtimeSnapshot(page)).ui.routeDraft;
      return {
        pending: draft?.previewPending ?? true,
        connected: draft?.preview != null && draft.preview.rejection === null,
      };
    })
    .toEqual({ pending: false, connected: true });
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await expect
    .poll(async () => (await busLanes(page)).buses)
    .toBeGreaterThan(0);

  const pause = page.getByRole("button", { name: "Pause", exact: true });
  if (await pause.isVisible()) await pause.click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.paused)
    .toBe(true);
  const before = await busLanes(page);

  // Drag along the far side of the avenue: the preview has the price of the
  // lanes alone, and covers both sides.
  await selectBuildLeaf(page, "roads", "road-dualBus");
  const from = await mapTileViewportPoint(canvas, { x: 8, y: 5 });
  const to = await mapTileViewportPoint(canvas, { x: 19, y: 5 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await expect
    .poll(async () => {
      const preview = (await runtimeSnapshot(page)).ui.roadMutationPreview;
      return { cost: preview?.cost, tiles: preview?.changedTiles.length };
    })
    .toEqual({ cost: LANES_COST, tiles: 24 });
  const badge = page
    .getByTestId("map-text-overlay")
    .locator('.map-text-item[data-kind="cursorBadge"]');
  await expect(badge).toContainText("Avenue + bus lanes");
  await expect(badge).toContainText(formatBudget(LANES_COST));
  await page.mouse.up();
  await drainGameplayQueue(page);

  const withLanes = {
    ...before,
    tiles: 24,
    budget: before.budget - LANES_COST,
  };
  await expect.poll(() => busLanes(page)).toEqual(withLanes);
  await expect.poll(() => redProbes(page)).toEqual([true, true, false]);

  // Undo last build gives the money and the plain avenue back.
  const mac = (await page.evaluate(() => navigator.platform)).includes("Mac");
  await page.keyboard.press(mac ? "Meta+Z" : "Control+Z");
  await drainGameplayQueue(page);
  await expect.poll(() => busLanes(page)).toEqual(before);

  // Add them again, along the other side this time, then drag a plain Avenue
  // over half of them.
  await dragMapTiles(page, canvas, { x: 8, y: 6 }, { x: 19, y: 6 });
  await drainGameplayQueue(page);
  await expect.poll(() => busLanes(page)).toEqual(withLanes);
  await selectBuildLeaf(page, "roads", "road-dual");
  await dragMapTiles(page, canvas, { x: 13, y: 6 }, { x: 19, y: 6 });
  await drainGameplayQueue(page);
  await expect.poll(() => busLanes(page)).toEqual({ ...withLanes, tiles: 10 });
  await expect.poll(() => redProbes(page)).toEqual([false, false, false]);
});
