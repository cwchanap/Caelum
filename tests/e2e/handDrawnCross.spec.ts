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
  settleLayout,
  type PixelProbe,
} from "./helpers";

// HPA-862 acceptance 2: one real-WASM flow over a hand-drawn crossroads.
// A T of Avenue strokes becomes a cross by dragging the fourth arm
// onto the automatic junction — the held badge quotes only the new tiles and
// says "Joins junction" — a four-stop loop drives left turns through the
// cross, cutting an arm beside the cross breaks the line (the same report the
// road-repair specs assert) and dragging back up to the cross repairs the
// same line, and the repaired city survives save + load still connected.
//
// An Avenue stroke lays its reverse lane beside the drag line (canonical East
// offsets north, canonical South offsets east), so:
//
//   trunk drag (3,8)→(13,8) occupies rows 7,8;  arm drags occupy two columns.
//
//              N stop (7,4)          north arm columns 8,9, rows 4..6
//                │                       + junction tiles rows 7,8
//   W stop ─ (3,8) ━━━ junction ━━━ (13,8) ─ E stop (12,9)
//   (4,9)      (8,7)-(9,7)
//              (8,8)-(9,8)   2×2 automatic junction
//                │
//              S stop (7,12)     south arm columns 8,9, rows 9..12
//
// The loop drafts west → north → east → south; every leg turns left through
// the junction and each curved left turn (D3) carries one quadratic bezier
// whose control point sits on the junction footprint.
const JUNCTION_TILES = [
  { x: 8, y: 7 },
  { x: 9, y: 7 },
  { x: 8, y: 8 },
  { x: 9, y: 8 },
] as const;
const TRUNK_FROM = { x: 3, y: 8 } as const;
const TRUNK_TO = { x: 13, y: 8 } as const;
const SOUTH_ARM_FROM = { x: 8, y: 8 } as const;
const SOUTH_ARM_TO = { x: 8, y: 12 } as const;
const NORTH_ARM_FROM = { x: 8, y: 4 } as const;
const GAP = { x: 8, y: 6 } as const; // demolished cut tile beside the cross
const STOPS = [
  { x: 4, y: 9 }, // west arm, south of the eastbound lane
  { x: 7, y: 4 }, // north arm, west of the southbound lane
  { x: 12, y: 9 }, // east arm, south of the eastbound lane
  { x: 7, y: 12 }, // south arm, west of the southbound lane
] as const;
const TRUNK_TILES = 22; // rows 7,8 × x=3..13
const SOUTH_ARM_TILES = 8; // columns 8,9 × rows 9..12
const FOURTH_ARM_COST = 600; // six new lane tiles; junction tiles uncharged
const REPAIR_COST = 100; // only the demolished tile is rebuilt
const CROSS_TILES = 36;
const CUT_GUIDANCE =
  "The road is cut. A road tile is missing on this leg. Drag a road across the gap to reconnect it.";
const CITY_NAME = "Hand Drawn Cross";

// A whole badge segment, bracketed by start/end or the separator, so neither
// "Joins junctions" nor "Not Joins junction" passes. (" · " and ", " hold no
// regex metacharacters.)
const joinsJunctionSegment = (separator: string) =>
  new RegExp(`(?:^|${separator})Joins junction(?=$|${separator})`);

// The held fourth-arm preview greens the new lane tiles it lays (D2). Probes
// sit mid-tile, away from the silhouette edge bands. The neutral reuse outline
// is asserted on an existing T-junction tile, appended in-test from the
// junction's snapshot footprint so the probe cannot drift off the junction.
const FOURTH_ARM_NEW_TILE_PROBES: PixelProbe[] = [
  { tile: { x: 8, y: 5 }, dx: 0, dy: 8 },
  { tile: { x: 9, y: 6 }, dx: 0, dy: 8 },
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

/** The automatic junction covering `tile`, as sorted footprint and port edges
 *  (duplicated edges are real: a 2×2 cross junction has two ports per side). */
async function junctionAt(
  page: Page,
  tile: { x: number; y: number },
): Promise<{ footprint: string[]; portEdges: string[] } | null> {
  const snapshot = await runtimeSnapshot(page);
  const structure = snapshot.state.map.roadStructures.find(
    (candidate) =>
      candidate.kind === "automaticJunction" &&
      candidate.footprint.some(
        (point) => point.x === tile.x && point.y === tile.y,
      ),
  );
  return structure === undefined
    ? null
    : {
        footprint: structure.footprint
          .map((point) => `${point.x},${point.y}`)
          .sort(),
        portEdges: structure.ports.map((port) => port.edge).sort(),
      };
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

async function waitForRoutePreview(
  page: Page,
  waypointCount: number,
): Promise<void> {
  await expect
    .poll(async () => {
      const draft = (await runtimeSnapshot(page)).ui.routeDraft;
      return {
        waypointCount: draft?.waypointIds.length ?? -1,
        pending: draft?.previewPending ?? true,
        previewMatchesDraft:
          draft?.preview?.generation === draft?.generation &&
          draft?.preview !== null,
      };
    })
    .toEqual({ waypointCount, pending: false, previewMatchesDraft: true });
}

test("draws a cross from a T, runs a left-turn loop, repairs a cut arm, and survives save and load", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, CITY_NAME, "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toHaveAttribute("data-renderer", "webgpu");

  // ── Draw a T with Avenue roads ─────────────────────────────────────────
  await selectBuildLeaf(page, "roads", "road-dual");
  await dragMapTiles(page, canvas, TRUNK_FROM, TRUNK_TO);
  await expect
    .poll(async () => (await roadTiles(page)).length, { timeout: 15_000 })
    .toBe(TRUNK_TILES);
  await dragMapTiles(page, canvas, SOUTH_ARM_FROM, SOUTH_ARM_TO);
  await expect
    .poll(async () => (await roadTiles(page)).length, { timeout: 15_000 })
    .toBe(TRUNK_TILES + SOUTH_ARM_TILES);
  // The T made a three-sided automatic junction where the arm meets the trunk
  // — the junction the fourth arm will join.
  await expect
    .poll(async () => (await junctionAt(page, { x: 8, y: 8 }))?.portEdges)
    .toEqual(["east", "south", "south", "west"]);

  // ── Drag the fourth arm onto it, badge held mid-drag ───────────────────
  await page.mouse.move(1, 1);
  await settleLayout(page);
  // D2's neutral outline must hold on a real junction tile, so take the probe
  // tile from the T junction's footprint (away from the drag end).
  const tJunction = await junctionAt(page, { x: 8, y: 8 });
  expect(tJunction, "the T junction to probe exists").not.toBeNull();
  const [junctionX, junctionY] = tJunction!.footprint
    .at(-1)!
    .split(",")
    .map(Number);
  const heldProbes: PixelProbe[] = [
    ...FOURTH_ARM_NEW_TILE_PROBES,
    { tile: { x: junctionX, y: junctionY }, dx: 0, dy: 8 },
  ];
  const baseline = await sampleTilePixels(page, heldProbes);
  const start = await mapTileViewportPoint(canvas, NORTH_ARM_FROM);
  const end = await mapTileViewportPoint(canvas, { x: 8, y: 8 });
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
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      dragging: true,
      accepted: true,
      type: "layRoadLine",
      cost: FOURTH_ARM_COST,
      changed: [
        "8,4",
        "8,5",
        "8,6",
        "8,7",
        "8,8",
        "9,4",
        "9,5",
        "9,6",
        "9,7",
        "9,8",
      ],
      skipped: 0,
      warnings: [],
    });

  // The held badge quotes exactly the six new lane tiles — the junction tiles
  // are reused for free — and says the stroke joins the junction, on screen
  // and in the spoken readout.
  const badge = page
    .getByTestId("map-text-overlay")
    .locator('.map-text-item[data-kind="cursorBadge"]');
  await expect(badge).toHaveText(
    new RegExp(`\\$${FOURTH_ARM_COST}(?:\\s*·|$)`),
  );
  // Anchor the segment like the price above, on both boundaries, so
  // "Joins junctions" and "Not Joins junction" fail.
  await expect(badge).toHaveText(joinsJunctionSegment(" · "));
  await expect(page.getByTestId("map-text-cursor-readout")).toHaveText(
    `Avenue, $${FOURTH_ARM_COST}, Joins junction`,
  );

  // The new tiles read as the green candidate fill against their grass
  // baseline; the junction tile keeps its neutral reused asphalt (D2).
  const held = await sampleTilePixels(page, heldProbes);
  for (const index of [0, 1]) {
    const before = baseline[index] ?? null;
    const during = held[index] ?? null;
    expect(before, `new tile ${index} baseline`).not.toBeNull();
    expect(during, `new tile ${index} held`).not.toBeNull();
    if (before === null || during === null) throw new Error("new tile probes");
    expect(during[1], `new tile ${index} green rises`).toBeGreaterThan(
      before[1] + 8,
    );
    expect(during[2], `new tile ${index} blue falls`).toBeLessThan(
      before[2] - 12,
    );
  }
  const junctionBefore = baseline[2] ?? null;
  const junctionHeld = held[2] ?? null;
  expect(junctionBefore, "junction tile baseline sample").not.toBeNull();
  expect(junctionHeld, "junction tile held sample").not.toBeNull();
  if (junctionBefore === null || junctionHeld === null)
    throw new Error("junction tile probes");
  expect(
    maxChannelDelta(junctionBefore, junctionHeld),
    "existing junction tile stays neutral",
  ).toBeLessThanOrEqual(8);
  await attachScreenshot(page, testInfo, "cross-fourth-arm-held");

  const budgetBeforeRelease = (await runtimeSnapshot(page)).state.budget;
  await page.mouse.up();

  // Releasing makes a cross: the junction gains its fourth side and the debit
  // matches the quoted new-tile price exactly.
  await expect
    .poll(
      async () => ({
        budget: (await runtimeSnapshot(page)).state.budget,
        tiles: (await roadTiles(page)).length,
        junction: await junctionAt(page, { x: 8, y: 7 }),
      }),
      { timeout: 15_000 },
    )
    .toEqual({
      budget: budgetBeforeRelease - FOURTH_ARM_COST,
      tiles: CROSS_TILES,
      junction: {
        footprint: ["8,7", "8,8", "9,7", "9,8"],
        portEdges: [
          "east",
          "east",
          "north",
          "north",
          "south",
          "south",
          "west",
          "west",
        ],
      },
    });

  // ── Add a stop per arm and run a loop ──────────────────────────────────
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
  await waitForRoutePreview(page, STOPS.length);
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Loop" }).check();
  await expect
    .poll(async () => {
      const draft = (await runtimeSnapshot(page)).ui.routeDraft;
      return draft?.preview?.legs.map((leg) => leg.status) ?? null;
    })
    .toEqual(["connected", "connected", "connected", "connected"]);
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
    .toEqual({ routes: 1, draftClosed: true, connected: true });

  // The bus moves through left turns: every service leg turns left at the
  // cross, each turn is D3's curved path with its bezier control point on the
  // junction footprint, and the deployed vehicle advances along it.
  const route = (await runtimeSnapshot(page)).state.transit.routes[0]!;
  expect(route.legs).toHaveLength(STOPS.length);
  for (const leg of route.legs) {
    const steps = leg.currentPath?.kind === "road" ? leg.currentPath.steps : [];
    expect(
      steps.some((step) => step.movement === "leftTurn"),
      "leg turns left at the cross",
    ).toBe(true);
    const curved = steps.filter(
      (step) =>
        step.movement === "leftTurn" &&
        step.geometry.kind === "quadraticBezier",
    );
    expect(curved, "one curved left turn per leg").toHaveLength(1);
    const control =
      curved[0]?.geometry.kind === "quadraticBezier"
        ? curved[0].geometry.control
        : null;
    expect(control).not.toBeNull();
    expect(
      JUNCTION_TILES.some(
        (tile) =>
          control !== null &&
          Math.abs(control.x - tile.x) <= 0.01 &&
          Math.abs(control.y - tile.y) <= 0.01,
      ),
      "the curved left turn bends over the junction",
    ).toBe(true);
  }
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.transit.vehicles.filter(
          (vehicle) => vehicle.lineId === route.id,
        ).length,
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);
  const vehicleProgress = async () =>
    (await runtimeSnapshot(page)).state.transit.vehicles.map(
      (vehicle) =>
        `${vehicle.id}:${vehicle.itineraryIndex}:${vehicle.pathStepIndex}:${vehicle.stepProgress}`,
    );
  const initialProgress = await vehicleProgress();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect
    .poll(vehicleProgress, { timeout: 15_000 })
    .not.toEqual(initialProgress);
  // The bus must traverse a curved left turn, not only straight steps: poll
  // the same itinerary/step/progress seam until a vehicle sits on a step
  // with movement "leftTurn" and its progress within that step advances.
  let turnCursor: { key: string; progress: number } | null = null;
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        for (const vehicle of snapshot.state.transit.vehicles) {
          const route = snapshot.state.transit.routes.find(
            (candidate) => candidate.id === vehicle.lineId,
          );
          const leg = route?.legs.length
            ? route.legs[vehicle.itineraryIndex % route.legs.length]
            : undefined;
          const step =
            leg?.currentPath?.kind === "road"
              ? leg.currentPath.steps[vehicle.pathStepIndex]
              : undefined;
          if (step?.movement !== "leftTurn") continue;
          const key = `${vehicle.id}:${vehicle.itineraryIndex}:${vehicle.pathStepIndex}`;
          if (
            turnCursor?.key === key &&
            vehicle.stepProgress > turnCursor.progress
          ) {
            return true;
          }
          turnCursor = { key, progress: vehicle.stepProgress };
        }
        return false;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  await page.getByRole("button", { name: "Pause", exact: true }).click();

  // ── Demolish the arm next to the cross: the line reports the cut ───────
  await removeMapTile(page, canvas, GAP);
  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const cut = snapshot.state.transit.routes.find(
          (candidate) => candidate.id === route.id,
        );
        const cutLeg = cut?.legs.find(
          (leg) =>
            leg.status !== "connected" &&
            leg.failureReason === "roadCut" &&
            leg.currentPath === null &&
            leg.lastValidPath !== null,
        );
        return {
          roadTiles: (await roadTiles(page)).length,
          pathBroken: cut?.pathBroken,
          reportedCut: cutLeg !== undefined,
          brokenLegReasons:
            cut?.legs
              .filter((leg) => leg.status !== "connected")
              .map((leg) => leg.failureReason)
              .sort() ?? [],
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      roadTiles: CROSS_TILES - 1,
      pathBroken: true,
      reportedCut: true,
      brokenLegReasons: ["oneWayNoReturn", "roadCut"],
    });
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId(`route-status-${route.id}`)).toHaveText(
    "Broken",
  );
  // Two legs fail: the northbound one loses its return path to the cut lane
  // (oneWayNoReturn — the surviving column can't legally turn back) and the
  // roadCut leg carries the same cut guidance the road-repair specs assert.
  const cutFailure = page
    .locator(".route-failure")
    .filter({ hasText: CUT_GUIDANCE });
  await expect(cutFailure).toHaveCount(1);
  await expect(cutFailure.locator(".route-repair-guidance")).toHaveText(
    CUT_GUIDANCE,
  );
  await expect(
    cutFailure.getByRole("button", { name: /^Focus/ }),
  ).toBeVisible();
  await attachScreenshot(page, testInfo, "cut-card");

  // ── Dragging back up to the cross repairs the same line ────────────────
  await selectBuildLeaf(page, "roads", "road-dual");
  await page.mouse.move(1, 1);
  await settleLayout(page);
  const repairStart = await mapTileViewportPoint(canvas, NORTH_ARM_FROM);
  const repairEnd = await mapTileViewportPoint(canvas, { x: 8, y: 8 });
  await page.mouse.move(repairStart.x, repairStart.y);
  await page.mouse.down();
  await page.mouse.move(repairEnd.x, repairEnd.y, { steps: 8 });
  await expect
    .poll(
      async () => {
        const preview = (await runtimeSnapshot(page)).ui.roadMutationPreview;
        return {
          accepted: preview !== null && preview.rejection === null,
          type: preview?.mutation?.type ?? null,
          cost: preview?.cost ?? null,
          changed: (preview?.changedTiles ?? [])
            .map((point) => `${point.x},${point.y}`)
            .sort(),
          skipped: (preview?.skippedTiles ?? [])
            .map((point) => `${point.x},${point.y}`)
            .sort(),
          warnings: (preview?.warnings ?? []).map((warning) => warning.code),
          impacts: (preview?.routeImpacts ?? []).map((impact) => impact.kind),
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      accepted: true,
      type: "layRoadLine",
      cost: REPAIR_COST,
      // The cut broke the arm's lane-pair evidence, so re-stroking rewrites
      // the surviving column tiles too — nothing on the stroke is a no-op.
      changed: [
        "8,4",
        "8,5",
        "8,6",
        "8,7",
        "8,8",
        "9,4",
        "9,5",
        "9,6",
        "9,7",
        "9,8",
      ],
      skipped: [],
      warnings: ["routeWillReroute"],
      impacts: ["rerouted"],
    });
  await expect(badge).toHaveText(new RegExp(`\\$${REPAIR_COST}(?:\\s*·|$)`));
  await expect(badge).toHaveText(joinsJunctionSegment(" · "));
  await expect(page.getByTestId("map-text-cursor-readout")).toHaveText(
    `Avenue, $${REPAIR_COST}, Bus 1 will reroute, Joins junction`,
  );
  const budgetBeforeRepair = (await runtimeSnapshot(page)).state.budget;
  await page.mouse.up();

  await expect
    .poll(
      async () => {
        const snapshot = await runtimeSnapshot(page);
        const repaired = snapshot.state.transit.routes.find(
          (candidate) => candidate.id === route.id,
        );
        return {
          routes: snapshot.state.transit.routes.length,
          budget: snapshot.state.budget,
          roadTiles: (await roadTiles(page)).length,
          pathBroken: repaired?.pathBroken,
          connected:
            repaired?.legs.every((leg) => leg.status === "connected") ?? false,
          stopIds: repaired?.stopIds,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      routes: 1,
      budget: budgetBeforeRepair - REPAIR_COST,
      roadTiles: CROSS_TILES,
      pathBroken: false,
      connected: true,
      stopIds: route.stopIds,
    });
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId(`route-status-${route.id}`)).toHaveText(
    "Running",
  );
  await expect(page.locator(".route-repair-guidance")).toHaveCount(0);

  // ── Save and load the city: the line is still connected ────────────────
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
        const loaded = snapshot.state.transit.routes.find(
          (candidate) => candidate.id === route.id,
        );
        return {
          activeCity: snapshot.persistence.activeCity?.name ?? null,
          busy: snapshot.persistence.busy,
          routes: snapshot.state.transit.routes.length,
          pathBroken: loaded?.pathBroken,
          connected:
            loaded?.legs.every((leg) => leg.status === "connected") ?? false,
          stopIds: loaded?.stopIds,
        };
      },
      { timeout: 15_000 },
    )
    .toEqual({
      activeCity: CITY_NAME,
      busy: false,
      routes: 1,
      pathBroken: false,
      connected: true,
      stopIds: route.stopIds,
    });
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId(`route-status-${route.id}`)).toHaveText(
    "Running",
  );
  await attachScreenshot(page, testInfo, "loaded-connected");
});
