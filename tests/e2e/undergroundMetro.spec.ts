import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  clickMapTile,
  createDefaultCity,
  dragMapTiles,
  mapTileViewportPoint,
  openCommandDestination,
  runtimeSnapshot,
  sampleTilePixels,
  selectBuildLeaf,
  selectTool,
  settleLayout,
} from "./helpers";

function countTracks(
  tiles: ReadonlyArray<{ hasTrack?: boolean | undefined }>,
): number {
  return tiles.filter((tile) => tile.hasTrack === true).length;
}

function trackKeys(
  tiles: ReadonlyArray<{
    x: number;
    y: number;
    hasTrack?: boolean | undefined;
  }>,
): string[] {
  return tiles
    .filter((tile) => tile.hasTrack === true)
    .map((tile) => `${tile.x},${tile.y}`)
    .sort();
}

async function beginHeldDrag(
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
  await settleLayout(page);
  await expect
    .poll(async () => {
      const ui = (await runtimeSnapshot(page)).ui;
      return (
        !ui.roadMutationPreviewPending &&
        ui.roadMutationPreview !== null &&
        ui.drag !== null &&
        ui.drag.current.x === to.x &&
        ui.drag.current.y === to.y
      );
    })
    .toBe(true);
}

async function releaseDrag(page: Page): Promise<void> {
  await page.mouse.up();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      }),
  );
  await settleLayout(page);
}

test("lays underground track under water, streets, and houses on Standard West End", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(
    page,
    "West End Underground Standard",
    "westEnd",
    "webgpu",
    "small",
    "standard",
  );
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectBuildLeaf(page, "transit", "track");

  const startBudget = (await runtimeSnapshot(page)).state.budget;

  // (2, 33) to (2, 20): 14 tiles through English Bay and streets ($7,000).
  await beginHeldDrag(page, canvas, { x: 2, y: 33 }, { x: 2, y: 20 });
  const leg1Preview = (await runtimeSnapshot(page)).ui.roadMutationPreview!;
  expect(leg1Preview.rejection).toBeNull();
  expect(leg1Preview.skippedTiles).toHaveLength(0);
  expect(leg1Preview.cost).toBe(7_000);
  await releaseDrag(page);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.budget)
    .toBe(startBudget - 7_000);
  expect(countTracks((await runtimeSnapshot(page)).state.map.tiles)).toBe(14);

  // (2, 20) to (50, 20): 48 new tiles across streets and blocks ($24,000).
  // Starting tile (2, 20) already has track from leg 1 and is skipped free.
  await beginHeldDrag(page, canvas, { x: 2, y: 20 }, { x: 50, y: 20 });
  const leg2Preview = (await runtimeSnapshot(page)).ui.roadMutationPreview!;
  expect(leg2Preview.rejection).toBeNull();
  expect(leg2Preview.warnings).toHaveLength(0);
  expect(leg2Preview.skippedTiles).toEqual([{ x: 2, y: 20 }]);
  expect(leg2Preview.cost).toBe(24_000);
  await releaseDrag(page);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.budget)
    .toBe(startBudget - 31_000);
  expect(countTracks((await runtimeSnapshot(page)).state.map.tiles)).toBe(62);

  // (26, 20) to (26, 8): 12 new tiles under the houses at (26, 15) and (26, 19).
  // Starting tile (26, 20) already has track from leg 2 and is skipped free.
  await beginHeldDrag(page, canvas, { x: 26, y: 20 }, { x: 26, y: 8 });
  const leg3Preview = (await runtimeSnapshot(page)).ui.roadMutationPreview!;
  expect(leg3Preview.rejection).toBeNull();
  expect(leg3Preview.skippedTiles).toEqual([{ x: 26, y: 20 }]);
  expect(leg3Preview.warnings).toHaveLength(0);
  expect(leg3Preview.cost).toBe(6_000);

  const badge = page.locator('.map-text-item[data-kind="cursorBadge"]');
  await expect(badge).toContainText("$6,000");

  // Sample the held stroke over the two houses and a clear tile: none shows
  // the red invalid preview stroke (#e36d5b); the green valid border renders.
  const strokeSamples = await sampleTilePixels(page, [
    { tile: { x: 26, y: 19 }, dx: -14, dy: 0 },
    { tile: { x: 26, y: 15 }, dx: -14, dy: 0 },
    { tile: { x: 26, y: 12 }, dx: 0, dy: 0 },
  ]);
  for (const [index, sample] of strokeSamples.entries()) {
    expect(sample, `held stroke sample ${index}`).not.toBeNull();
    expect(
      sample![0] - sample![1] < 20,
      `held stroke sample ${index} is not red: ${JSON.stringify(sample)}`,
    ).toBe(true);
    expect(
      sample![1] > sample![2],
      `held stroke sample ${index} carries green valid preview: ${JSON.stringify(sample)}`,
    ).toBe(true);
  }

  await releaseDrag(page);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.budget)
    .toBe(startBudget - 37_000);

  const after = await runtimeSnapshot(page);
  expect(countTracks(after.state.map.tiles)).toBe(74);
  const houses = after.state.buildings.filter(
    (building) =>
      building.origin.x === 26 &&
      (building.origin.y === 15 || building.origin.y === 19),
  );
  expect(houses).toHaveLength(2);
});

test("runs, preserves across demolish and reload, and breaks underground metro on Creative West End", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const cityName = "West End Underground Creative";
  await createDefaultCity(
    page,
    cityName,
    "westEnd",
    "webgpu",
    "small",
    "creative",
  );
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  // Lay the same three underground track legs.
  await selectBuildLeaf(page, "transit", "track");
  await dragMapTiles(page, canvas, { x: 2, y: 33 }, { x: 2, y: 20 });
  await dragMapTiles(page, canvas, { x: 2, y: 20 }, { x: 50, y: 20 });
  await dragMapTiles(page, canvas, { x: 26, y: 20 }, { x: 26, y: 8 });
  await expect
    .poll(async () =>
      countTracks((await runtimeSnapshot(page)).state.map.tiles),
    )
    .toBe(74);

  // Stations on empty land with track below succeed; Bidwell St with or
  // without track is refused with empty-land copy.
  await selectBuildLeaf(page, "transit", "metroStation");
  const stationTiles = [
    { x: 6, y: 20 },
    { x: 23, y: 20 },
    { x: 40, y: 20 },
  ] as const;
  for (const station of stationTiles) {
    await clickMapTile(canvas, station);
  }
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.transit.stations.filter(
          (station) => station.status === "present",
        ).length,
    )
    .toBe(3);

  const feedback = page.getByTestId("action-feedback");
  await clickMapTile(canvas, { x: 9, y: 20 });
  await expect(feedback).toContainText(
    "Place the station on empty land, not on a road.",
  );
  await feedback.getByRole("button", { name: "Dismiss" }).click();
  await expect(feedback).toHaveCount(0);
  await clickMapTile(canvas, { x: 9, y: 23 });
  await expect(feedback).toContainText(
    "Place the station on empty land, not on a road.",
  );
  expect(
    (await runtimeSnapshot(page)).state.transit.stations.filter(
      (station) => station.status === "present",
    ),
  ).toHaveLength(3);

  // Create and run a metro line over the three stations.
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New metro line" }).click();
  for (const station of stationTiles) {
    await clickMapTile(canvas, station);
  }
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await expect
    .poll(
      async () => (await runtimeSnapshot(page)).state.transit.metroLines.length,
    )
    .toBe(1);

  const createdLine = (await runtimeSnapshot(page)).state.transit
    .metroLines[0]!;
  expect(createdLine.active).toBe(true);
  expect(createdLine.pathBroken).toBe(false);
  expect(createdLine.vehicleIds.length).toBeGreaterThan(0);

  // Advance two full game days (2400 s) in small steps and observe at least
  // one train of this line carrying passengers.
  const rideCheck = await page.evaluate(async (lineId) => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          getSnapshot: () => {
            state: {
              paused: boolean;
              time: number;
              transit: {
                vehicles: Array<{
                  id: string;
                  lineId: string;
                  passengerCount: number;
                }>;
                metroLines: Array<{
                  id: string;
                  active: boolean;
                  pathBroken: boolean;
                }>;
              };
            };
          };
          togglePause: () => Promise<unknown>;
          tick: (deltaSeconds: number) => Promise<unknown>;
        };
      }
    ).__caelumRuntime;
    if (!runtime) throw new Error("window.__caelumRuntime is unavailable");

    let snapshot = runtime.getSnapshot();
    if (snapshot.state.paused) {
      await runtime.togglePause();
      snapshot = runtime.getSnapshot();
    }

    const endTime = snapshot.state.time + 2_400;
    let sawPassengers = false;
    let maxPassengers = 0;
    while (snapshot.state.time < endTime) {
      const step = Math.min(15, endTime - snapshot.state.time);
      await runtime.tick(step);
      snapshot = runtime.getSnapshot();
      for (const vehicle of snapshot.state.transit.vehicles) {
        if (vehicle.lineId === lineId && vehicle.passengerCount > 0) {
          sawPassengers = true;
          maxPassengers = Math.max(maxPassengers, vehicle.passengerCount);
        }
      }
    }

    if (!snapshot.state.paused) {
      await runtime.togglePause();
      snapshot = runtime.getSnapshot();
    }
    const line = snapshot.state.transit.metroLines.find(
      (candidate) => candidate.id === lineId,
    );
    return {
      sawPassengers,
      maxPassengers,
      active: line?.active ?? false,
      pathBroken: line?.pathBroken ?? true,
    };
  }, createdLine.id);

  expect(
    rideCheck.sawPassengers,
    `expected riders on ${createdLine.id} during 2 game days (max=${rideCheck.maxPassengers})`,
  ).toBe(true);
  expect(rideCheck.active).toBe(true);
  expect(rideCheck.pathBroken).toBe(false);

  // Demolish the house at (26, 19) and street tile at (15, 20): track stays
  // untouched and the metro line keeps running.
  const beforeDemolish = await runtimeSnapshot(page);
  const trackCountBefore = countTracks(beforeDemolish.state.map.tiles);
  await selectTool(page, "demolish");
  await clickMapTile(canvas, { x: 26, y: 19 });
  await clickMapTile(canvas, { x: 15, y: 20 });

  await expect
    .poll(async () => {
      const { state } = await runtimeSnapshot(page);
      const houseGone = !state.buildings.some(
        (building) => building.origin.x === 26 && building.origin.y === 19,
      );
      const streetGone =
        state.map.tiles.find((tile) => tile.x === 15 && tile.y === 20)?.kind !==
        "road";
      return houseGone && streetGone;
    })
    .toBe(true);

  const afterDemolish = await runtimeSnapshot(page);
  expect(countTracks(afterDemolish.state.map.tiles)).toBe(trackCountBefore);
  const stillRunning = afterDemolish.state.transit.metroLines.find(
    (line) => line.id === createdLine.id,
  )!;
  expect(stillRunning.active).toBe(true);
  expect(stillRunning.pathBroken).toBe(false);

  // Build a house and a bus stop on free tiles above the track.
  await selectBuildLeaf(page, "buildings", "smallHouse");
  await clickMapTile(canvas, { x: 26, y: 19 });
  await selectBuildLeaf(page, "transit", "busStop");
  await clickMapTile(canvas, { x: 19, y: 20 });
  await expect
    .poll(async () => {
      const { state } = await runtimeSnapshot(page);
      const housePlaced = state.buildings.some(
        (building) =>
          building.type === "smallHouse" &&
          building.origin.x === 26 &&
          building.origin.y === 19,
      );
      const stopPlaced = state.transit.stops.some(
        (stop) =>
          stop.status === "present" &&
          stop.position.x === 19 &&
          stop.position.y === 20,
      );
      return housePlaced && stopPlaced;
    })
    .toBe(true);

  const savedTracks = trackKeys((await runtimeSnapshot(page)).state.map.tiles);
  const savedStations = (await runtimeSnapshot(page)).state.transit.stations
    .filter((station) => station.status === "present")
    .map(
      (station) => `${station.id}@${station.position.x},${station.position.y}`,
    )
    .sort();
  const savedLine = (await runtimeSnapshot(page)).state.transit.metroLines[0]!;

  // Save, reload, and reopen the city: track, stations, and line persist.
  await openCommandDestination(page, "city");
  const cityPanel = page.getByTestId("panel-city");
  await cityPanel.getByRole("button", { name: "Save Now" }).click();
  await expect(cityPanel.getByTestId("city-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );

  await page.reload();
  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  await library.getByRole("button", { name: `Continue ${cityName}` }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();

  const reloaded = await runtimeSnapshot(page);
  expect(trackKeys(reloaded.state.map.tiles)).toEqual(savedTracks);
  expect(
    reloaded.state.transit.stations
      .filter((station) => station.status === "present")
      .map(
        (station) =>
          `${station.id}@${station.position.x},${station.position.y}`,
      )
      .sort(),
  ).toEqual(savedStations);
  const reloadedLine = reloaded.state.transit.metroLines.find(
    (line) => line.id === savedLine.id,
  )!;
  expect(reloadedLine.stationIds).toEqual(savedLine.stationIds);
  expect(reloadedLine.active).toBe(true);
  expect(reloadedLine.pathBroken).toBe(false);

  // Drag Remove track across (30, 20) to (32, 20): preview names the line,
  // releasing removes the track and breaks the line while leaving the surface
  // (kind, oneWay, buildings, stops) unchanged across all three tiles.
  const removeTiles = [
    { x: 30, y: 20 },
    { x: 31, y: 20 },
    { x: 32, y: 20 },
  ] as const;
  const surfaceSnapshot = (
    state: Awaited<ReturnType<typeof runtimeSnapshot>>["state"],
  ) => {
    const keys = new Set(removeTiles.map((point) => `${point.x},${point.y}`));
    return {
      tiles: removeTiles.map(({ x, y }) => {
        const tile = state.map.tiles.find(
          (candidate) => candidate.x === x && candidate.y === y,
        );
        return { x, y, kind: tile?.kind ?? null, oneWay: tile?.oneWay ?? null };
      }),
      buildings: state.buildings
        .filter((building) =>
          building.occupiedTiles.some((tile) =>
            keys.has(`${tile.x},${tile.y}`),
          ),
        )
        .map(
          (building) =>
            `${building.id}:${building.type}@${building.origin.x},${building.origin.y}`,
        )
        .sort(),
      stops: state.transit.stops
        .filter((stop) => keys.has(`${stop.position.x},${stop.position.y}`))
        .map(
          (stop) =>
            `${stop.id}:${stop.status}@${stop.position.x},${stop.position.y}`,
        )
        .sort(),
    };
  };
  const surfaceBeforeRemove = surfaceSnapshot(
    (await runtimeSnapshot(page)).state,
  );
  await selectBuildLeaf(page, "transit", "removeTrack");
  await beginHeldDrag(page, canvas, { x: 30, y: 20 }, { x: 32, y: 20 });
  const removePreview = (await runtimeSnapshot(page)).ui.roadMutationPreview!;
  expect(
    removePreview.routeImpacts.some(
      (impact) => impact.routeId === savedLine.id,
    ),
  ).toBe(true);
  const badge = page.locator('.map-text-item[data-kind="cursorBadge"]');
  await expect(badge).toContainText(savedLine.name);
  await releaseDrag(page);

  await expect
    .poll(async () => {
      const { state } = await runtimeSnapshot(page);
      return removeTiles.every(
        ({ x, y }) =>
          state.map.tiles.find((tile) => tile.x === x && tile.y === y)
            ?.hasTrack !== true,
      );
    })
    .toBe(true);

  const afterRemove = await runtimeSnapshot(page);
  expect(surfaceSnapshot(afterRemove.state)).toEqual(surfaceBeforeRemove);
  expect(surfaceBeforeRemove.tiles[0]?.kind).toBe("road");
  expect(
    afterRemove.state.transit.metroLines.find(
      (line) => line.id === savedLine.id,
    )?.pathBroken,
  ).toBe(true);
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId(`route-status-${savedLine.id}`)).toHaveText(
    "Broken",
  );
  await page.getByRole("button", { name: "Close Lines" }).click();
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await settleLayout(page);

  // Remove track on a station tile alone is refused and leaves track + station.
  await clickMapTile(canvas, { x: 23, y: 20 });
  await expect(feedback).toContainText(
    "Demolish the station before removing its track.",
  );
  const finalState = (await runtimeSnapshot(page)).state;
  expect(
    finalState.map.tiles.find((tile) => tile.x === 23 && tile.y === 20)
      ?.hasTrack,
  ).toBe(true);
  expect(
    finalState.transit.stations.some(
      (station) =>
        station.status === "present" &&
        station.position.x === 23 &&
        station.position.y === 20,
    ),
  ).toBe(true);
});
