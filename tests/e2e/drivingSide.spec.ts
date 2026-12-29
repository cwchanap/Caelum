import { expect, test, type Page } from "@playwright/test";
import type { Heading, Point, RouteLegPath } from "../../src/domain/types";
import type { RuntimeSnapshot } from "../../src/runtime/types";
import {
  clickMapTile,
  dragMapTiles,
  drainGameplayQueue,
  openCommandDestination,
  runtimeSnapshot,
  selectBuildLeaf,
} from "./helpers";

// CAELUM-70 acceptance flow: a player creates a city that drives on the
// left, and every road rule and sign follows. The plan's two lines run on
// the Small Crossroads map (junction origin (14,8)): the E-W avenue is rows
// 8 (north/upper) and 9 (south/lower), the N-S avenue columns 14 and 15.

const LEFT_CITY = "Leftside Crossroads";
const RIGHT_CITY = "Rightside Crossroads";

/** The second-avenue crossing and its ports sit inside this window, as do
 *  the street-joins-avenue and roundabout-at-a-road-end strokes. The two
 *  lines' roads (west arm row 9, ring row 3, stops) all stay outside it, so
 *  the same strokes on both sides must cover exactly the same tiles. */
const STROKE_REGION = { minX: 16, maxX: 26, minY: 2, maxY: 15 } as const;

const OPPOSITE_HEADING: Record<Heading, Heading> = {
  north: "south",
  south: "north",
  east: "west",
  west: "east",
};

function tileAt(snapshot: RuntimeSnapshot, position: Point) {
  return snapshot.state.map.tiles.find(
    (tile) => tile.x === position.x && tile.y === position.y,
  );
}

function roadSteps(leg: RouteLegPath) {
  return leg.currentPath?.kind === "road" ? leg.currentPath.steps : [];
}

async function createCityOnScreen(
  page: Page,
  name: string,
  drivingSide: "left" | "right" | null,
  template: "crossroads" | "westEnd",
): Promise<void> {
  await expect(page.getByTestId("new-city-screen")).toBeVisible();
  await page.getByLabel("City name").fill(name);
  await page
    .getByRole("radio", {
      name: template === "westEnd" ? "West End, Vancouver" : "Crossroads",
    })
    .check();
  if (template === "westEnd") {
    // The group leaves the DOM for West End entirely: its traced streets
    // drive on the right like the real ones.
    await expect(page.getByRole("group", { name: "Drive on the" })).toHaveCount(
      0,
    );
  } else if (drivingSide !== null) {
    await page
      .getByRole("group", { name: "Drive on the" })
      .getByRole("radio", {
        name:
          drivingSide === "left"
            ? "Left Like Tokyo or London"
            : "Right Like Vancouver",
      })
      .check();
  }
  await page.getByRole("button", { name: /^Create city\b/i }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expect(
    page.locator("canvas[data-runtime-canvas='true']"),
  ).toHaveAttribute("data-renderer", "webgpu");
}

function canvasOf(page: Page) {
  return page.locator("canvas[data-runtime-canvas='true']");
}

async function openNewCityFromGame(page: Page): Promise<void> {
  await openCommandDestination(page, "city");
  await page.getByRole("button", { name: "New City" }).click();
}

/** One player stroke, with the budget drop recorded as its price. A refusal
 *  never charges, so a passing poll here is the stroke's `applied` answer. */
async function applyStroke(
  page: Page,
  apply: (canvas: ReturnType<typeof canvasOf>) => Promise<void>,
): Promise<number> {
  const canvas = canvasOf(page);
  const before = (await runtimeSnapshot(page)).state.budget;
  await apply(canvas);
  await drainGameplayQueue(page);
  await expect
    .poll(() => runtimeSnapshot(page).then((snapshot) => snapshot.state.budget))
    .toBeLessThan(before);
  const after = (await runtimeSnapshot(page)).state.budget;
  return before - after;
}

interface StrokeRecord {
  delta: number;
}

/** The four acceptance strokes east of the crossing: a second avenue
 *  across the first one, a street that joins an avenue, a road end east of
 *  that street, and a roundabout on the road end. The roundabout is its own
 *  record so a refused street is not hidden by the roundabout's cost. */
async function recordStrokes(page: Page): Promise<StrokeRecord[]> {
  const records: StrokeRecord[] = [];
  records.push({
    delta: await applyStroke(page, async (canvas) => {
      await selectBuildLeaf(page, "roads", "road-dual");
      await dragMapTiles(page, canvas, { x: 20, y: 3 }, { x: 20, y: 14 });
    }),
  });
  records.push({
    delta: await applyStroke(page, async (canvas) => {
      await selectBuildLeaf(page, "roads", "road-twoWay");
      await dragMapTiles(page, canvas, { x: 16, y: 3 }, { x: 19, y: 3 });
    }),
  });
  records.push({
    delta: await applyStroke(page, async (canvas) => {
      await selectBuildLeaf(page, "roads", "road-twoWay");
      await dragMapTiles(page, canvas, { x: 22, y: 12 }, { x: 24, y: 12 });
    }),
  });
  records.push({
    delta: await applyStroke(page, async (canvas) => {
      await selectBuildLeaf(page, "roads", "compactRoundabout");
      await clickMapTile(canvas, { x: 24, y: 12 });
    }),
  });
  return records;
}

interface RegionalTile {
  position: Point;
  kind: string | undefined;
  /** The lane arrow, with `null` for two-way and non-road tiles. */
  oneWay: Heading | null;
  busLane: boolean;
  hasStructure: boolean;
  avenueSide: Heading | null;
  connections: Heading[];
}

async function strokeRegionTiles(page: Page): Promise<RegionalTile[]> {
  const snapshot = await runtimeSnapshot(page);
  const tiles: RegionalTile[] = [];
  for (let y = STROKE_REGION.minY; y <= STROKE_REGION.maxY; y += 1) {
    for (let x = STROKE_REGION.minX; x <= STROKE_REGION.maxX; x += 1) {
      const tile = tileAt(snapshot, { x, y });
      tiles.push({
        position: { x, y },
        kind: tile?.kind,
        oneWay: tile?.oneWay ?? null,
        busLane: tile?.busLane === true,
        hasStructure: tile?.roadStructureId != null,
        avenueSide: tile?.avenueSide ?? null,
        connections: [...(tile?.roadConnections ?? [])].sort(),
      });
    }
  }
  return tiles;
}

function withReversedArrows(tiles: RegionalTile[]): RegionalTile[] {
  return tiles.map((tile) => ({
    ...tile,
    oneWay: tile.oneWay === null ? null : OPPOSITE_HEADING[tile.oneWay],
  }));
}

/** Every leg's steps along the marked stretch (rows 8/9, x=3..11) run on
 *  bus-lane tiles, and each leg uses the stretch — "Both legs use the bus
 *  lanes". Legs legitimately continue past the stretch toward their stops,
 *  so the assertion covers the stretch, not every step of the leg. */
function expectLegsUseBusLanes(
  snapshot: RuntimeSnapshot,
  legs: RouteLegPath[],
): void {
  for (const [index, leg] of legs.entries()) {
    const steps = roadSteps(leg);
    const onStretch = steps.filter(
      (step) =>
        (step.position.y === 8 || step.position.y === 9) &&
        step.position.x >= 3 &&
        step.position.x <= 11,
    );
    expect(
      onStretch.length,
      `leg ${index} runs along the marked stretch`,
    ).toBeGreaterThan(0);
    for (const step of onStretch) {
      expect(
        tileAt(snapshot, step.position)?.busLane,
        `bus lane under ${step.position.x},${step.position.y} (leg ${index})`,
      ).toBe(true);
    }
  }
}

const RING_TILES = [
  { x: 7, y: 3 },
  { x: 8, y: 3 },
  { x: 8, y: 4 },
  { x: 7, y: 4 },
] as const;

function ringStepOrder(leg: RouteLegPath): string[] {
  return roadSteps(leg)
    .filter((step) =>
      RING_TILES.some(
        (tile) => tile.x === step.position.x && tile.y === step.position.y,
      ),
    )
    .map((step) => `${step.position.x},${step.position.y}`);
}

/** Stop-and-line scaffolding shared by the two lines: place the stops, open
 *  the editor, and wait for the connected preview. */
async function draftLineThrough(
  page: Page,
  stops: Point[],
  expectedStopCount: number,
): Promise<void> {
  const canvas = canvasOf(page);
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of stops) await clickMapTile(canvas, stop);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.transit.stops.length)
    .toBe(expectedStopCount);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of stops) await clickMapTile(canvas, stop);
  await expect
    .poll(async () => {
      const draft = (await runtimeSnapshot(page)).ui.routeDraft;
      return {
        pending: draft?.previewPending ?? true,
        connected: draft?.preview != null && draft.preview.rejection === null,
      };
    })
    .toEqual({ pending: false, connected: true });
}

async function saveAndRunLine(
  page: Page,
  expectedRoutes: number,
  expectedVehicles: number,
): Promise<void> {
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.transit.routes.length)
    .toBe(expectedRoutes);
  await expect
    .poll(
      async () => (await runtimeSnapshot(page)).state.transit.vehicles.length,
    )
    .toBe(expectedVehicles);
}

test("a left-side city runs both lines as listed, prices like the right, and reloads left", async ({
  page,
}) => {
  // Two full bus rounds via the tick seam dominate the run; like busLanes,
  // the whole flow gets a generous ceiling.
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });

  // -- In New City choose Crossroads, Small and Left, and create the city.
  await page.goto("/");
  await createCityOnScreen(page, LEFT_CITY, "left", "crossroads");
  const created = await runtimeSnapshot(page);
  expect(created.state.map.drivingSide).toBe("left");
  expect(created.state.map.width).toBe(28);
  // The upper lane of the east-west avenue runs east and the lower one west.
  for (const x of [4, 24]) {
    expect(tileAt(created, { x, y: 8 })?.oneWay).toBe("east");
    expect(tileAt(created, { x, y: 9 })?.oneWay).toBe("west");
  }

  // -- The Avenue line: "Avenue + bus lanes" from (3, 9) to (11, 9), stops
  // (5, 7) and (13, 5); the preview shows the listed steps.
  const canvas = canvasOf(page);
  await selectBuildLeaf(page, "roads", "road-dualBus");
  await dragMapTiles(page, canvas, { x: 3, y: 9 }, { x: 11, y: 9 });
  await drainGameplayQueue(page);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.map.tiles)
    // Nine avenue positions carry the mark on both rows after the takeover.
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ x: 3, y: 8, busLane: true }),
        expect.objectContaining({ x: 11, y: 8, busLane: true }),
        expect.objectContaining({ x: 3, y: 9, busLane: true }),
        expect.objectContaining({ x: 11, y: 9, busLane: true }),
      ]),
    );
  await draftLineThrough(
    page,
    [
      { x: 5, y: 7 },
      { x: 13, y: 5 },
    ],
    2,
  );
  {
    const draft = (await runtimeSnapshot(page)).ui.routeDraft;
    const preview = draft?.preview;
    expect(preview?.legs).toHaveLength(2);
    expect(preview?.legs.every((leg) => leg.status === "connected")).toBe(true);
    const snapshot = await runtimeSnapshot(page);
    // Out: left turn at (14, 8) — east along the upper lane, north onto the
    // west column of the crossing.
    expect(
      roadSteps(preview!.legs[0]).find(
        (step) => step.position.x === 14 && step.position.y === 8,
      ),
    ).toMatchObject({
      movement: "leftTurn",
      enteringHeading: "east",
      leavingHeading: "north",
    });
    // Back: right turn at (15, 8).
    expect(
      roadSteps(preview!.legs[1]).find(
        (step) => step.position.x === 15 && step.position.y === 8,
      ),
    ).toMatchObject({
      movement: "rightTurn",
      enteringHeading: "south",
      leavingHeading: "west",
    });
    expectLegsUseBusLanes(snapshot, preview!.legs);
  }
  await saveAndRunLine(page, 1, 1);

  // -- The Ring line: streets (2,3)-(6,3) and (9,3)-(12,3), a compact
  // roundabout at (7, 3); stops (3, 2) and (11, 2).
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 2, y: 3 }, { x: 6, y: 3 });
  await drainGameplayQueue(page);
  await dragMapTiles(page, canvas, { x: 9, y: 3 }, { x: 12, y: 3 });
  await drainGameplayQueue(page);
  await selectBuildLeaf(page, "roads", "compactRoundabout");
  await clickMapTile(canvas, { x: 7, y: 3 });
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.map.roadStructures)
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "roundabout",
          origin: { x: 7, y: 3 },
        }),
      ]),
    );
  await draftLineThrough(
    page,
    [
      { x: 3, y: 2 },
      { x: 11, y: 2 },
    ],
    4,
  );
  {
    const preview = (await runtimeSnapshot(page)).ui.routeDraft?.preview;
    expect(preview?.legs).toHaveLength(2);
    // Out circulates (7, 3), (8, 3); back (8, 3), (8, 4), (7, 4), (7, 3) —
    // clockwise on the left. The order of the positions is the assertion;
    // the movement names are the same in both directions.
    expect(ringStepOrder(preview!.legs[0])).toEqual(["7,3", "8,3"]);
    expect(ringStepOrder(preview!.legs[1])).toEqual([
      "8,3",
      "8,4",
      "7,4",
      "7,3",
    ]);
  }
  await saveAndRunLine(page, 2, 2);

  // -- The four strokes, drawn in the left city first, with the setup's
  // joins pinned before the right-side comparison: parity must not pass if
  // the street silently failed to join the avenue or the roundabout failed
  // to attach to the road end.
  const leftRecords = await recordStrokes(page);
  const leftTiles = await strokeRegionTiles(page);
  // The street tile (19, 3) connects east into the avenue end piece at
  // (20, 3).
  expect(
    leftTiles.find((tile) => tile.position.x === 19 && tile.position.y === 3)
      ?.connections,
  ).toContain("east");
  const leftRoundabout = (
    await runtimeSnapshot(page)
  ).state.map.roadStructures.find(
    (structure) =>
      structure.kind === "roundabout" &&
      structure.origin.x === 24 &&
      structure.origin.y === 12,
  );
  expect(leftRoundabout?.footprint).toContainEqual({ x: 24, y: 12 });
  // A port's point is a footprint tile and its edge points at the attached
  // road: this port joins the ring to the road end at (23, 12).
  expect(leftRoundabout?.ports).toContainEqual(
    expect.objectContaining({ point: { x: 24, y: 12 }, edge: "west" }),
  );

  // -- The same strokes in a right-side city: same applied answers, same
  // prices, same tiles (only the arrows reverse).
  await openNewCityFromGame(page);
  await createCityOnScreen(page, RIGHT_CITY, "right", "crossroads");
  expect((await runtimeSnapshot(page)).state.map.drivingSide).toBe("right");
  const rightRecords = await recordStrokes(page);
  const rightTiles = await strokeRegionTiles(page);
  expect(rightRecords).toEqual(leftRecords);
  expect(rightTiles).toEqual(withReversedArrows(leftTiles));

  // -- Back to the left city, unpause, and let each bus drive a full round.
  await openCommandDestination(page, "city");
  await page.getByRole("button", { name: `Load ${LEFT_CITY}` }).click();
  await expect
    .poll(
      async () => (await runtimeSnapshot(page)).persistence.activeCity?.name,
    )
    .toBe(LEFT_CITY);
  const reloaded = await runtimeSnapshot(page);
  expect(reloaded.state.map.drivingSide).toBe("left");
  expect(reloaded.state.transit.routes).toHaveLength(2);

  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.paused)
    .toBe(false);

  // Advance through the runtime tick seam in bounded 10-game-second chunks
  // — clear of the Ring's ~27 s round period, so a step-duration change
  // cannot alias the sampler into the cap — until each vehicle has been on
  // its second leg and back on the first: a completed round. Legs stay
  // connected throughout.
  const tracked = new Map<
    string,
    { sawSecondLeg: boolean; roundDone: boolean }
  >();
  const seamTick = (deltaSeconds: number) =>
    page.evaluate((delta) => {
      const runtime = (
        window as unknown as {
          __caelumRuntime?: { tick: (delta: number) => Promise<unknown> };
        }
      ).__caelumRuntime;
      if (!runtime) throw new Error("window.__caelumRuntime is unavailable");
      return runtime.tick(delta);
    }, deltaSeconds);
  const tickBudget = 900;
  let ticked = 0;
  let allRoundsDone = false;
  while (ticked < tickBudget) {
    const snapshot = await runtimeSnapshot(page);
    for (const route of snapshot.state.transit.routes) {
      expect(route.pathBroken, `${route.name} path stays whole`).toBe(false);
      expect(route.legs.map((leg) => leg.status)).toEqual([
        "connected",
        "connected",
      ]);
    }
    expect(snapshot.state.transit.vehicles).toHaveLength(2);
    allRoundsDone = true;
    for (const vehicle of snapshot.state.transit.vehicles) {
      const track = tracked.get(vehicle.id) ?? {
        sawSecondLeg: false,
        roundDone: false,
      };
      if (vehicle.itineraryIndex === 1) track.sawSecondLeg = true;
      else if (vehicle.itineraryIndex === 0 && track.sawSecondLeg) {
        track.roundDone = true;
      }
      tracked.set(vehicle.id, track);
      allRoundsDone &&= track.roundDone;
    }
    if (allRoundsDone) break;
    await seamTick(10);
    ticked += 10;
  }
  expect(
    allRoundsDone,
    `each bus completes a full round within ${tickBudget} game-seconds`,
  ).toBe(true);

  // -- Save, reload the page and load the city.
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.paused)
    .toBe(true);
  await openCommandDestination(page, "city");
  await page.getByRole("button", { name: "Save Now" }).click();
  await expect
    .poll(async () => {
      const persistence = (await runtimeSnapshot(page)).persistence;
      return { busy: persistence.busy, dirty: persistence.dirty };
    })
    .toEqual({ busy: false, dirty: false });
  await page.reload();
  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  await library
    .getByRole("button", { name: new RegExp(`^Continue ${LEFT_CITY}`) })
    .click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();

  const loaded = await runtimeSnapshot(page);
  // The side, the roads and the lines are still there.
  expect(loaded.state.map.drivingSide).toBe("left");
  expect(tileAt(loaded, { x: 4, y: 8 })?.oneWay).toBe("east");
  expect(tileAt(loaded, { x: 4, y: 9 })?.oneWay).toBe("west");
  expect(
    loaded.state.map.roadStructures
      .filter((structure) => structure.kind === "roundabout")
      .map((structure) => structure.origin)
      .sort((a, b) => a.x - b.x || a.y - b.y),
  ).toEqual([
    { x: 7, y: 3 },
    { x: 24, y: 12 },
  ]);
  expect(tileAt(loaded, { x: 20, y: 8 })?.roadStructureId).toBeDefined();
  expect(
    loaded.state.map.tiles.filter((tile) => tile.busLane === true),
  ).toHaveLength(18);
  for (const position of [
    { x: 2, y: 3 },
    { x: 12, y: 3 },
    { x: 16, y: 3 },
    { x: 19, y: 3 },
    { x: 22, y: 12 },
  ]) {
    expect(tileAt(loaded, position)?.kind).toBe("road");
  }
  expect(loaded.state.transit.routes).toHaveLength(2);
  expect(loaded.state.transit.stops).toHaveLength(4);
  for (const route of loaded.state.transit.routes) {
    expect(route.stopIds).toHaveLength(2);
    expect(route.vehicleIds).toHaveLength(1);
    expect(route.pathBroken).toBe(false);
    expect(route.legs.map((leg) => leg.status)).toEqual([
      "connected",
      "connected",
    ]);
  }

  // -- Choose Left and then the West End: the group is gone, and the created
  // city drives on the right.
  await openNewCityFromGame(page);
  const drivingGroup = page.getByRole("group", { name: "Drive on the" });
  await expect(drivingGroup).toBeVisible();
  await drivingGroup
    .getByRole("radio", { name: "Left Like Tokyo or London" })
    .check();
  await page.getByRole("radio", { name: "West End, Vancouver" }).check();
  await expect(drivingGroup).toHaveCount(0);
  await createCityOnScreen(page, "West End Final", null, "westEnd");
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.map.drivingSide)
    .toBe("right");
});
