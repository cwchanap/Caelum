import { expect, test, type Locator } from "@playwright/test";
import type { MovementKind, RouteLegPath } from "../../src/domain/types";
import {
  DATABASE_VERSION,
  DEFAULT_DATABASE_NAME,
} from "../../src/persistence/indexedDbCitySaveStore";
import { formatClockDuration, GAME_DAY_SECONDS } from "../../src/format";
import {
  BOARD_FRAME_OUTSET_PX,
  tileSize,
} from "../../src/render/boardTransform";
import { colors } from "../../src/render/colors";
import type { InitialFleetPreview } from "../../src/runtime/backend/types";
import { formatBudget } from "../../src/runtime/runtimeSelectors";
import {
  assertCompositionFits,
  selectBuildLeaf,
  clickMapTile,
  createDefaultCity,
  debugSetBudget,
  drainGameplayQueue,
  dragMapTiles,
  hoverMapTile,
  mapBoardScale,
  mapTileViewportPoint,
  mapWorldViewportPoint,
  measureDrawnFrameBounds,
  openCommandDestination,
  rebuildRoadTile,
  removeMapTile,
  runtimeSnapshot,
  sampleWorldPixels,
  selectTool,
  settleLayout,
} from "./helpers";
import { expectRoadsideStopAnchors } from "./stopAnchors";
import {
  measureTextLine,
  measureTextLineGroup,
  type TextLineGroupResult,
} from "./textRanges";

const TURN_ROUTE_STOPS = [
  { x: 7, y: 3 },
  { x: 9, y: 5 },
] as const;
const EXTRA_TURN_STOP = { x: 12, y: 3 } as const;
const DAMAGE_ROUTE_STOPS = [
  { x: 4, y: 3 },
  { x: 12, y: 3 },
] as const;
const SIMPLE_ROUTE_STOPS = [
  { x: 3, y: 3 },
  { x: 7, y: 3 },
  { x: 11, y: 3 },
] as const;
const FARTHER_ROUTE_STOP = { x: 19, y: 12 } as const;
const DRAFT_ROUTE_STOPS = SIMPLE_ROUTE_STOPS.slice(0, 2);
const OCCLUSION_ROUTE_STOPS = [
  { x: 3, y: 3 },
  { x: 7, y: 3 },
  { x: 11, y: 3 },
  { x: 15, y: 3 },
  { x: 19, y: 3 },
] as const;
const OCCLUSION_COVERED_STOP = { x: 21, y: 5 } as const;
const PRIMARY_ROAD_TILE = { x: 8, y: 4 } as const;
const ALTERNATE_ROAD_TILE = { x: 8, y: 6 } as const;
// The default Crossroads' built-in west arm: y=8 is westbound, y=9 eastbound,
// and the x=0 two-way cap joins them. Stops sit on opposite sides of the arm.
const CROSSROADS_ARM_STOPS = [
  { x: 5, y: 7 },
  { x: 5, y: 10 },
] as const;
// Two stops beside a hand-laid eastbound one-way street: the forward leg
// connects but the return leg has no legal path, so the draft preview must
// name the one-way fix.
const ONE_WAY_LOOP_STOPS = [
  { x: 5, y: 5 },
  { x: 11, y: 5 },
] as const;
const ONE_WAY_STREET_FROM = { x: 4, y: 6 } as const;
const ONE_WAY_STREET_TO = { x: 12, y: 6 } as const;

function roadMovements(leg: RouteLegPath): MovementKind[] {
  return leg.currentPath?.kind === "road"
    ? leg.currentPath.steps.map((step) => step.movement)
    : [];
}

async function waitForRoutePreview(
  page: import("@playwright/test").Page,
  waypointCount: number,
): Promise<number> {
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
    .toEqual({
      waypointCount,
      pending: false,
      previewMatchesDraft: true,
    });
  return (await runtimeSnapshot(page)).ui.routeDraft!.generation;
}

async function seedRouteWithPrimaryAndAlternateRoad(
  page: import("@playwright/test").Page,
): Promise<void> {
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 13, y: 4 });
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 6 }, { x: 13, y: 6 });
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 3, y: 6 });
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 13, y: 4 }, { x: 13, y: 6 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of DAMAGE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, DAMAGE_ROUTE_STOPS);
}

async function createDamageRoute(
  page: import("@playwright/test").Page,
): Promise<void> {
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of DAMAGE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Loop" }).check();
  await page.getByRole("button", { name: /^Save & run/ }).click();
}

async function newestBusRoute(page: import("@playwright/test").Page) {
  const snapshot = await runtimeSnapshot(page);
  return snapshot.state.transit.routes.at(-1)!;
}

/** Poll the runtime snapshot until the newest bus route satisfies `predicate`.
 *  Save-route dispatches and map-mutation intents are async; reading the
 *  route immediately after a click can race the runtime commit. Returns the
 *  route that matched so callers can make follow-up assertions. */
async function pollNewestBusRoute(
  page: import("@playwright/test").Page,
  predicate: (route: {
    id: string;
    pathBroken: boolean;
    legs: RouteLegPath[];
    stopIds: string[];
  }) => boolean,
): Promise<NonNullable<Awaited<ReturnType<typeof newestBusRoute>>>> {
  await expect
    .poll(async () => {
      const snapshot = await runtimeSnapshot(page);
      const route = snapshot.state.transit.routes.at(-1);
      if (!route) return false;
      return predicate(route);
    })
    .toBe(true);
  return newestBusRoute(page);
}

// Read the live Rust-derived transit state exposed on `window` in dev mode.
// `src/main.ts` only assigns `window.__caelumRuntime` under
// `import.meta.env.DEV`, so this helper depends on the Playwright webServer
// running the Vite dev server (`bun run dev` in `playwright.config.ts`).
// Used to assert gameplay facts the DOM does not surface — here, that
// finishing a bus route or Metro line leaves deployment explicit in the core.
async function readRuntimeTransit(
  page: import("@playwright/test").Page,
): Promise<{
  vehicles: { id: string; lineId: string; mode: string }[];
  routes: { id: string; vehicleIds: string[] }[];
  metroLines: { id: string; vehicleIds: string[] }[];
}> {
  return page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          getSnapshot: () => {
            state: {
              transit: {
                vehicles: { id: string; lineId: string; mode: string }[];
                routes: { id: string; vehicleIds: string[] }[];
                metroLines: { id: string; vehicleIds: string[] }[];
              };
            };
          };
        };
      }
    ).__caelumRuntime;
    if (!runtime) {
      throw new Error(
        "window.__caelumRuntime is not exposed — e2e must run against the Vite dev server " +
          "(playwright.config.ts webServer.command === 'bun run dev') because " +
          "src/main.ts only assigns the hook under import.meta.env.DEV",
      );
    }
    const transit = runtime.getSnapshot().state.transit;
    return {
      vehicles: transit.vehicles,
      routes: transit.routes,
      metroLines: transit.metroLines,
    };
  });
}

/** Assert a measured −/value/+ stepper group: every control's text stays
 *  on one line inside the split row's content box with no clipping
 *  ancestor, all three share one line box, and each control's ELEMENT
 *  box stays inside too — centered glyphs can measure inside while a
 *  widened control (the 26px stepper floor) overflows the row. Element
 *  client rects alone are not enough — a wrapped control can remain
 *  inside an expanded row — so this consumes measureTextLineGroup's
 *  text ranges and border boxes (plan-mandated). */
function expectStepperTextLinesInsideRow(
  group: TextLineGroupResult,
  labels: readonly string[],
): void {
  expect(group.sharedLine, "stepper controls share one line box").toBe(true);
  expect(group.results).toHaveLength(labels.length);
  for (const [index, measured] of group.results.entries()) {
    const label = labels[index] ?? `control ${index}`;
    expect(measured.singleLine, `${label} stays on one line`).toBe(true);
    for (const [boxName, box] of [
      ["text", measured.textBox],
      ["element", measured.elementBox],
    ] as const) {
      expect(
        box.left,
        `${label} ${boxName} box stays inside the row's left edge`,
      ).toBeGreaterThanOrEqual(measured.contentBox.left - 1);
      expect(
        box.right,
        `${label} ${boxName} box stays inside the row's right edge`,
      ).toBeLessThanOrEqual(measured.contentBox.right + 1);
      expect(
        box.top,
        `${label} ${boxName} box stays inside the row's top edge`,
      ).toBeGreaterThanOrEqual(measured.contentBox.top - 1);
      expect(
        box.bottom,
        `${label} ${boxName} box stays inside the row's bottom edge`,
      ).toBeLessThanOrEqual(measured.contentBox.bottom + 1);
    }
    expect(
      measured.clippedBy,
      `${label} glyphs are not clipped by an ancestor`,
    ).toBeNull();
  }
}

/** The shared shortfall card must paint the amber warning surface, not the
 *  removed red `.route-shortfall` text (L5). Chromium serializes
 *  color-mix() as color(srgb …), so resolve the exact mixes in-page and
 *  compare computed values — the cityLibrary armed-row pattern. */
async function expectAmberShortfallSurface(card: Locator): Promise<void> {
  const surface = await card.evaluate((element) => {
    const probe = document.createElement("span");
    document.body.appendChild(probe);
    const mix = (percent: number) => {
      probe.style.backgroundColor = `color-mix(in srgb, var(--warning) ${percent}%, transparent)`;
      return getComputedStyle(probe).backgroundColor;
    };
    const expectedBackground = mix(10);
    const expectedBorder = mix(45);
    probe.style.color = "var(--warning-ink)";
    const expectedInk = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      border: style.borderTopColor,
      color: style.color,
      expectedBackground,
      expectedBorder,
      expectedInk,
    };
  });
  expect(surface.background, "shortfall card paints the warning mix").toBe(
    surface.expectedBackground,
  );
  expect(surface.border, "shortfall card border paints the warning mix").toBe(
    surface.expectedBorder,
  );
  expect(surface.color, "shortfall card text uses --warning-ink").toBe(
    surface.expectedInk,
  );
}

test("create, manage, and delete a bus route", async ({ page }) => {
  await createDefaultCity(page);
  await expect(page.getByTestId("game-shell")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  // Lay a two-way road and place three roadside bus stops beside it.
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });

  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, SIMPLE_ROUTE_STOPS);

  // Draft a route: add three stops, remove the middle one, then finish.
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await page.getByTestId("route-waypoint-1").click();
  await page.getByTestId("route-waypoint-remove-1").click();

  await waitForRoutePreview(page, 2);
  const fleetQuote = (await runtimeSnapshot(page)).ui.routeDraft?.preview
    ?.initialFleet?.cost;
  expect(fleetQuote).toBeGreaterThan(0);
  const saveAndRun = page.getByRole("button", {
    name: `Save & run · ${formatBudget(fleetQuote!)}`,
    exact: true,
  });
  await expect(saveAndRun).toBeVisible();
  await saveAndRun.click();

  // The route now appears in the management panel.
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("panel-lines")).toBeVisible();
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();
  await openCommandDestination(page, "data");
  const metrics = page.getByTestId("panel-data").getByRole("region", {
    name: "Metrics",
  });
  // The Data panel renders the average wait on the shared game clock (D2);
  // the underlying average drifts while service runs, so compare the
  // rendered readout against a concurrently read authoritative snapshot,
  // retrying past tick boundaries rather than hardcoding a value.
  const avgWaitButton = metrics.getByRole("button", { name: /Avg Wait/ });
  await expect(avgWaitButton).toBeVisible();
  await expect
    .poll(async () => {
      const rendered = ((await avgWaitButton.textContent()) ?? "")
        .replace(/\s+/g, " ")
        .trim();
      const snapshot = await runtimeSnapshot(page);
      return (
        rendered ===
        `Avg Wait ${formatClockDuration(snapshot.state.metrics.averageWaitSeconds)} — show Crowding overlay`
      );
    })
    .toBe(true);
  await expect(
    metrics.getByRole("button", {
      name: /Unserved \d+.*show Coverage overlay/,
    }),
  ).toBeVisible();
  await expect(
    metrics.getByRole("button", {
      name: /Late \d+.*show Traffic overlay/,
    }),
  ).toBeVisible();
  await openCommandDestination(page, "lines");

  // Toggle inactive, then delete (two clicks for confirm).
  await page.getByTestId("route-toggle-route-001").click();
  await page.getByTestId("route-delete-route-001").click();
  await page.getByTestId("route-delete-route-001").click();
  await expect(page.getByTestId("route-name-route-001")).toHaveCount(0);
});

test("fits the six drafting tools on one unclipped row at 1440×900", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect(page.getByTestId("route-draft")).toBeVisible();

  // Dock composition at the target size (CP5 reuses this shape): all six
  // tools share one row, no label spills its button, and every control
  // keeps the 26×26px floor.
  const tools = page
    .getByRole("group", { name: "Route drafting tools" })
    .getByRole("button");
  await expect(tools).toHaveCount(6);
  const toolBoxes = await tools.evaluateAll((buttons) =>
    buttons.map((button) => {
      const box = button.getBoundingClientRect();
      return {
        top: Math.round(box.top),
        width: box.width,
        height: box.height,
        clientWidth: button.clientWidth,
        scrollWidth: button.scrollWidth,
      };
    }),
  );
  expect(new Set(toolBoxes.map((tool) => tool.top)).size).toBe(1);
  for (const tool of toolBoxes) {
    expect(Math.round(tool.width)).toBeGreaterThanOrEqual(26);
    expect(Math.round(tool.height)).toBeGreaterThanOrEqual(26);
    expect(tool.scrollWidth).toBeLessThanOrEqual(tool.clientWidth + 1);
  }
});

test("runs a first Crossroads loop on the built-in arm caps", async ({
  page,
}, testInfo) => {
  await createDefaultCity(page, "Crossroads First Line");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();
  // No road is built: the default arm lanes and their new x=0 cap are the
  // whole fixture. The stops sit on opposite sides of the west arm.
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of CROSSROADS_ARM_STOPS) {
    await clickMapTile(canvas, stop);
  }
  const afterStopsBudget = (await runtimeSnapshot(page)).state.budget;
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of CROSSROADS_ARM_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Loop" }).check();

  // A two-stop Loop has both service legs; both must connect over the cap.
  await waitForRoutePreview(page, 2);
  await expect
    .poll(async () => {
      const draft = (await runtimeSnapshot(page)).ui.routeDraft;
      return draft?.preview?.legs.map((leg) => leg.status) ?? null;
    })
    .toEqual(["connected", "connected"]);
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    "Connected",
  );
  await expect(page.getByTestId("route-preview-failures")).toHaveCount(0);

  // Permanent affordability gate: the Rust initial-fleet quote must fit the
  // live pre-save balance, the editor target label must render the quoted
  // default on the game clock, and the deployment must charge exactly the
  // quote for exactly the quoted fleet.
  const quote = (await runtimeSnapshot(page)).ui.routeDraft?.preview
    ?.initialFleet;
  expect(quote).not.toBeNull();
  expect(quote!.cost).toBeLessThanOrEqual(afterStopsBudget);
  await expect(page.getByTestId("route-after-save-target")).toContainText(
    `Every ${formatClockDuration(quote!.targetHeadwaySeconds)}`,
  );
  await page.getByRole("button", { name: /^Save & run/ }).click();

  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();
  await expect(page.getByTestId("route-status-route-001")).toHaveText(
    "Running",
  );
  await expect
    .poll(async () => {
      const transit = await readRuntimeTransit(page);
      const route = transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return route?.vehicleIds.length ?? 0;
    })
    .toBe(quote!.vehicles);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.budget)
    .toBe(afterStopsBudget - quote!.cost);

  // The deployed buses actually operate: resuming changes their itinerary
  // progress over the arm and its cap.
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
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.screenshot({
    path: testInfo.outputPath("crossroads-first-loop.png"),
  });
});

test("names the one-way fix when a loop cannot return on a one-way street", async ({
  page,
}, testInfo) => {
  await createDefaultCity(page, "One Way Loop", "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  // A single eastbound one-way street: street ends grow no turnaround, so
  // the return leg has no legal path even though the relaxed probe reaches
  // back — the editor must identify and explain the one-way block.
  await selectBuildLeaf(page, "roads", "road-oneWay");
  await dragMapTiles(page, canvas, ONE_WAY_STREET_FROM, ONE_WAY_STREET_TO);
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of ONE_WAY_LOOP_STOPS) {
    await clickMapTile(canvas, stop);
  }

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of ONE_WAY_LOOP_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Loop" }).check();
  await expect(page.getByTestId("route-preview-failures")).toContainText(
    "One-way streets block this leg. Add a turnaround, a roundabout or a two-way road.",
  );
  await expect(page.locator(".route-failure")).toHaveCount(1);
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    /cannot connect/,
  );
  await expect(page.locator("button.route-save")).toBeDisabled();
  await page.screenshot({
    path: testInfo.outputPath("one-way-loop-warning.png"),
  });
});

test("proves route drafting can reach a stop beneath the Lines panel", async ({
  page,
}) => {
  await createDefaultCity(page, "Route Occlusion", "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 2, y: 4 }, { x: 21, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  const stops = [...OCCLUSION_ROUTE_STOPS, OCCLUSION_COVERED_STOP];
  for (const stop of stops) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, stops);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  await expect(page.getByTestId("command-panel")).toBeVisible();
  // Canonical Fit refits into the docked stage as the Lines dock opens, so the
  // stop that sat under the old centred panel stays clickable without an
  // explicit Fit click.
  await expect
    .poll(async () => (await runtimeSnapshot(page)).camera)
    .toBeNull();

  const waypointCount = async () =>
    (await runtimeSnapshot(page)).ui.routeDraft?.waypointIds.length ?? 0;

  await clickMapTile(canvas, OCCLUSION_ROUTE_STOPS[0]);
  await expect.poll(waypointCount).toBe(1);

  // This stop sits where the old centred Lines panel covered the map. It must
  // stay clickable with the Lines dock still open.
  await clickMapTile(canvas, OCCLUSION_COVERED_STOP);
  await expect.poll(waypointCount).toBe(2);

  await expect(page.getByTestId("route-draft")).toBeVisible();
  await expect(page.getByTestId("route-waypoint-0")).toBeVisible();
  await expect(page.getByTestId("route-waypoint-1")).toBeVisible();
});

const ROUTE_PATH_DOCK_STOPS = [
  { x: 3, y: 3 },
  { x: 11, y: 3 },
] as const;

test("a route-path click that opens Lines refits canonical Fit and keeps a zoomed view still", async ({
  page,
}) => {
  await createDefaultCity(page, "Route Path Dock", "blankGrid");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const dock = page.getByTestId("workspace-dock");
  await expect(canvas).toBeVisible();

  // Pausing up front keeps every later commit intent-driven and parks the
  // deployed fleet at its spawn cursor for the whole test. A restored city
  // may already be paused, so only click when the Pause label is showing.
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  if (await pause.isVisible()) await pause.click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.paused)
    .toBe(true);

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 20, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of ROUTE_PATH_DOCK_STOPS) {
    await clickMapTile(canvas, stop);
  }

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of ROUTE_PATH_DOCK_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return route?.vehicleIds.length ?? 0;
    })
    .toBeGreaterThan(0);
  await page.getByRole("button", { name: "Close Lines" }).click();
  await expect(dock).toHaveCount(0);
  await settleLayout(page);

  // Pick a route-path tile no parked bus occupies or is driving into, so
  // the Inspect click resolves the line rather than a vehicle.
  const snapshot = await runtimeSnapshot(page);
  const route = snapshot.state.transit.routes.find(
    (candidate) => candidate.id === "route-001",
  );
  if (route === undefined) {
    throw new Error("Committed route is missing from the runtime snapshot");
  }
  const taken = new Set<string>();
  for (const vehicle of snapshot.state.transit.vehicles) {
    const steps: readonly { position: { x: number; y: number } }[] | undefined =
      route.legs[vehicle.itineraryIndex % route.legs.length]?.currentPath
        ?.steps;
    if (steps === undefined) continue;
    for (const index of [vehicle.pathStepIndex, vehicle.pathStepIndex + 1]) {
      const step = steps[index];
      if (step !== undefined) {
        taken.add(`${step.position.x},${step.position.y}`);
      }
    }
  }
  const pathPositions: { x: number; y: number }[] = [];
  for (const leg of route.legs) {
    for (const step of leg.currentPath?.steps ?? []) {
      pathPositions.push(step.position);
    }
  }
  const pathTile = pathPositions.find(
    (position) =>
      position.x >= 5 &&
      position.x <= 10 &&
      !taken.has(`${position.x},${position.y}`),
  );
  if (pathTile === undefined) {
    throw new Error("No vehicle-free route-path tile between the stops");
  }
  await selectTool(page, "select");

  // At Fit, clicking the route path opens the Lines dock: canonical Fit stays
  // null and the map refits into the narrower stage.
  const fitScaleBefore = await mapBoardScale(canvas);
  await clickMapTile(canvas, pathTile);
  await expect(dock).toBeVisible();
  await expect(page.getByTestId("panel-lines")).toBeVisible();
  // The canvas follows the dock resize on its next frame; measure the settled
  // stage rather than a mid-resize box.
  await settleLayout(page);
  expect(
    (await runtimeSnapshot(page)).camera,
    "canonical Fit stays null through the dock opening",
  ).toBeNull();
  const fitCanvas = await canvas.boundingBox();
  expect(fitCanvas).not.toBeNull();
  const openedMap = (await runtimeSnapshot(page)).state.map;
  const fitTopLeft = await mapWorldViewportPoint(canvas, { x: 0, y: 0 });
  const fitBottomRight = await mapWorldViewportPoint(canvas, {
    x: openedMap.width * tileSize,
    y: openedMap.height * tileSize,
  });
  expect(
    fitTopLeft.x,
    "refit map left stays in the docked stage",
  ).toBeGreaterThanOrEqual(fitCanvas!.x - 1);
  expect(
    fitTopLeft.y,
    "refit map top stays in the docked stage",
  ).toBeGreaterThanOrEqual(fitCanvas!.y - 1);
  expect(
    fitBottomRight.x,
    "refit map right stays in the docked stage",
  ).toBeLessThanOrEqual(fitCanvas!.x + fitCanvas!.width + 1);
  expect(
    fitBottomRight.y,
    "refit map bottom stays in the docked stage",
  ).toBeLessThanOrEqual(fitCanvas!.y + fitCanvas!.height + 1);
  expect(
    await mapBoardScale(canvas),
    "refit map shrinks into the docked stage",
  ).toBeLessThan(fitScaleBefore - 1e-6);
  // The camera-derived outer corners (interior ± outset×scale) must agree
  // with the frame rectangle the renderer actually drew in a captured frame,
  // not just with a helper recompute.
  const refitScale = await mapBoardScale(canvas);
  const outsetPx = BOARD_FRAME_OUTSET_PX * refitScale;
  const drawn = await measureDrawnFrameBounds(page);
  expect(drawn, "refit rendered frame has a measurable frame").not.toBeNull();
  expect(
    Math.abs(drawn!.left - (fitTopLeft.x - outsetPx)),
    "drawn refit frame left matches the mapped outer corner",
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs(drawn!.top - (fitTopLeft.y - outsetPx)),
    "drawn refit frame top matches the mapped outer corner",
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs(drawn!.right - (fitBottomRight.x + outsetPx)),
    "drawn refit frame right matches the mapped outer corner",
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs(drawn!.bottom - (fitBottomRight.y + outsetPx)),
    "drawn refit frame bottom matches the mapped outer corner",
  ).toBeLessThanOrEqual(2);
  // One representative rim pixel at the top-edge midpoint: the WebGPU
  // renderer actually paints a frame tone there at canonical Fit.
  await expect(canvas).toHaveAttribute("data-renderer", "webgpu");
  const rimPixel = (
    await sampleWorldPixels(page, [
      {
        x: (openedMap.width * tileSize) / 2,
        y: (-BOARD_FRAME_OUTSET_PX * 3) / 4,
      },
    ])
  )[0];
  expect(rimPixel, "rim pixel probe returns a colour").not.toBeNull();
  const rgbOf = (hex: string): [number, number, number] => [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
  const rimDistance = (hex: string): number => {
    const expected = rgbOf(hex);
    return Math.hypot(
      rimPixel![0]! - expected[0]!,
      rimPixel![1]! - expected[1]!,
      rimPixel![2]! - expected[2]!,
    );
  };
  expect(
    Math.min(
      rimDistance(colors.boardFrame),
      rimDistance(colors.boardFrameBevel),
    ),
    "rim pixel matches a frame tone",
  ).toBeLessThan(24);
  await expect
    .poll(async () => {
      await hoverMapTile(canvas, pathTile);
      return (await runtimeSnapshot(page)).ui.hoverTile;
    })
    .toEqual(pathTile);

  // Zoomed, the same route-path click must keep the view still too.
  await page.getByRole("button", { name: "Close Lines" }).click();
  await expect(dock).toHaveCount(0);
  await settleLayout(page);
  await page.getByTestId("map-zoom-in").click();
  await page.getByTestId("map-zoom-in").click();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).camera?.zoom ?? 1)
    .toBeGreaterThan(1);
  const zoomedBefore = await mapTileViewportPoint(canvas, pathTile);
  const zoomedScaleBefore = await mapBoardScale(canvas);
  await clickMapTile(canvas, pathTile);
  await expect(page.getByTestId("panel-lines")).toBeVisible();
  await settleLayout(page);
  const zoomedAfter = await mapTileViewportPoint(canvas, pathTile);
  expect(
    zoomedAfter.x,
    "zoomed route-path dock open: tile keeps viewport x",
  ).toBeCloseTo(zoomedBefore.x, 0);
  expect(
    zoomedAfter.y,
    "zoomed route-path dock open: tile keeps viewport y",
  ).toBeCloseTo(zoomedBefore.y, 0);
  expect(
    await mapBoardScale(canvas),
    "zoomed route-path dock open keeps the drawn CSS scale",
  ).toBeCloseTo(zoomedScaleBefore, 6);
  await expect
    .poll(async () => {
      await hoverMapTile(canvas, pathTile);
      return (await runtimeSnapshot(page)).ui.hoverTile;
    })
    .toEqual(pathTile);
});

test("undoes and redoes a roadside route draft while preview is pending", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const harness = {
      deferRoutePreviews: true,
      releaseRoutePreviews: undefined as (() => void) | undefined,
    };
    Object.defineProperty(window, "__caelumE2E", {
      configurable: true,
      value: harness,
    });
  });
  await createDefaultCity(page);
  await expect(page.getByTestId("game-shell")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of DRAFT_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, DRAFT_ROUTE_STOPS);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of DRAFT_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  const draft = page.getByTestId("route-draft");
  const previewStatus = page.getByTestId("route-preview-status");
  const save = page.locator("button.route-save");
  await expect(draft).toBeVisible();
  await expect
    .poll(async () => {
      const current = (await runtimeSnapshot(page)).ui.routeDraft;
      return {
        waypointCount: current?.waypointIds.length ?? -1,
        previewPending: current?.previewPending ?? false,
      };
    })
    .toEqual({ waypointCount: 2, previewPending: true });
  await expect(save).toBeDisabled();
  await page.evaluate(() => {
    const harness = (
      window as unknown as {
        __caelumE2E?: { releaseRoutePreviews?: () => void };
      }
    ).__caelumE2E;
    if (harness?.releaseRoutePreviews === undefined) {
      throw new Error("Deferred route-preview harness is unavailable");
    }
    harness.releaseRoutePreviews();
  });
  const firstPreviewGeneration = await waitForRoutePreview(page, 2);
  await expect(previewStatus).toHaveText(/connected/i);
  await expect(save).toBeEnabled();

  // The canvas context-menu handler is the browser-facing undo affordance.
  await canvas.click({ button: "right", position: { x: 640, y: 400 } });
  await expect(save).toBeDisabled();
  const undonePreviewGeneration = await waitForRoutePreview(page, 1);
  expect(undonePreviewGeneration).toBeGreaterThan(firstPreviewGeneration);
  await expect(page.getByTestId("route-waypoint-1")).toHaveCount(0);

  await clickMapTile(canvas, DRAFT_ROUTE_STOPS[1]);
  const readdedPreviewGeneration = await waitForRoutePreview(page, 2);
  expect(readdedPreviewGeneration).toBeGreaterThan(undonePreviewGeneration);
  await expect(previewStatus).toHaveText(/connected/i);
  await expect(save).toBeEnabled();

  const undoShortcut = (await page.evaluate(() => navigator.platform)).includes(
    "Mac",
  )
    ? "Meta+Z"
    : "Control+Z";
  await page.keyboard.press(undoShortcut);
  await expect(save).toBeDisabled();
  const keyboardUndoGeneration = await waitForRoutePreview(page, 1);
  expect(keyboardUndoGeneration).toBeGreaterThan(readdedPreviewGeneration);
  await expect(page.getByTestId("route-waypoint-1")).toHaveCount(0);

  const redo = page.getByRole("button", { name: "Redo" });
  await expect(redo).toBeEnabled();
  await redo.click();
  const redoGeneration = await waitForRoutePreview(page, 2);
  expect(redoGeneration).toBeGreaterThan(keyboardUndoGeneration);
  await expect(previewStatus).toHaveText(/connected/i);
  await expect(save).toBeEnabled();
});

/** Lay the 5-tile track run with a station on each end and draft a metro
 *  line through them, returning the settled Rust whole-fleet quote. Shared
 *  by the affordable metro save and the low-budget shortfall save. */
async function draftMetroLineOnTrack(
  page: import("@playwright/test").Page,
): Promise<InitialFleetPreview> {
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectBuildLeaf(page, "transit", "track");
  await dragMapTiles(page, canvas, { x: 8, y: 2 }, { x: 12, y: 2 });

  // Stations on the track ends (Metro Station building requires track).
  await selectBuildLeaf(page, "transit", "metroStation");
  await clickMapTile(canvas, { x: 8, y: 2 });
  await clickMapTile(canvas, { x: 12, y: 2 });

  // Connect them with a metro line.
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New metro line" }).click();
  await expect(
    page.getByRole("heading", { name: "New metro line" }),
  ).toBeVisible();
  await clickMapTile(canvas, { x: 8, y: 2 });
  await clickMapTile(canvas, { x: 12, y: 2 });
  await expect(page.getByTestId("route-draft")).toBeVisible();

  // Metro gets the same Rust-quote affordability gate as the first bus; the
  // quote must come from the settled preview of the current draft.
  await waitForRoutePreview(page, 2);
  const quote = (await runtimeSnapshot(page)).ui.routeDraft?.preview
    ?.initialFleet;
  if (quote === null || quote === undefined) {
    throw new Error("Rust did not quote an initial fleet for the metro draft");
  }
  return quote;
}

test("create a metro line on laid track", async ({ page }) => {
  await createDefaultCity(page);
  await expect(page.getByTestId("game-shell")).toBeVisible();

  const quote = await draftMetroLineOnTrack(page);
  const preSaveBudget = (await runtimeSnapshot(page)).state.budget;
  expect(quote.cost).toBeLessThanOrEqual(preSaveBudget);
  expect(quote.vehicles).toBeGreaterThan(0);
  await expect(page.getByTestId("route-after-save-target")).toContainText(
    `Every ${formatClockDuration(quote.targetHeadwaySeconds)}`,
  );
  await page.getByRole("button", { name: /^Save & run/ }).click();

  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("panel-lines")).toBeVisible();
  await expect(page.getByTestId("route-name-metro-001")).toBeVisible();
  await expect
    .poll(async () => {
      const line = (await readRuntimeTransit(page)).metroLines.find(
        (candidate) => candidate.id === "metro-001",
      );
      return line?.vehicleIds.length ?? 0;
    })
    .toBe(quote.vehicles);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.budget)
    .toBe(preSaveBudget - quote.cost);
});

test("warns before a metro save the budget cannot cover and recovers on the line card", async ({
  page,
}) => {
  await createDefaultCity(page, "Low Money Metro");
  await expect(page.getByTestId("game-shell")).toBeVisible();

  const quote = await draftMetroLineOnTrack(page);

  // Undercut the whole-fleet quote after drafting: the editor raises the
  // shared amber card with the metro wording, the quoted total and the
  // live balance.
  const lowBudget = quote.cost - 1;
  await debugSetBudget(page, lowBudget);
  const editorCard = page.getByTestId("shortfall-card");
  await expect(editorCard).toBeVisible();
  await expect(editorCard).toContainText(
    quote.vehicles === 1
      ? "Saves without a train"
      : `Saves without its ${quote.vehicles} trains`,
  );
  await expect(editorCard).toContainText(`Needs ${formatBudget(quote.cost)}`);
  await expect(editorCard).toContainText(`you have ${formatBudget(lowBudget)}`);
  await expect(
    page.getByRole("button", { name: "Save without fleet" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Save without fleet" }).click();

  // The saved metro card raises the same card with the train noun, the
  // quoted total and balance, and the disabled Deploy inside it.
  await expect(page.getByTestId("route-name-metro-001")).toBeVisible();
  const lineCard = page
    .getByTestId("route-item-metro-001")
    .getByTestId("shortfall-card");
  await expect(lineCard).toBeVisible();
  await expect(lineCard).toContainText(
    quote.vehicles === 1
      ? "Not enough money for a train"
      : `Not enough money for ${quote.vehicles} trains`,
  );
  await expect(lineCard).toContainText(formatBudget(quote.cost));
  await expect(lineCard).toContainText(formatBudget(lowBudget));
  await expect(lineCard).toContainText("you have");
  const deploy = lineCard.getByTestId("route-deploy-metro-001");
  await expect(deploy).toBeVisible();
  await expect(deploy).toBeDisabled();

  // Saving without fleet really bought nothing.
  const transit = await readRuntimeTransit(page);
  expect(
    transit.metroLines.find((line) => line.id === "metro-001")?.vehicleIds ??
      [],
  ).toEqual([]);
});

test("finishing a bus route starts its initial fleet", async ({ page }) => {
  await createDefaultCity(page);
  await expect(page.getByTestId("game-shell")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  // Road + three roadside bus stops beside it.
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });

  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, SIMPLE_ROUTE_STOPS);

  // Draft + finish a route over all three stops.
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await waitForRoutePreview(page, SIMPLE_ROUTE_STOPS.length);

  // An affordable Standard draft quotes the whole pre-save fleet picture.
  await expect(page.getByTestId("route-after-save-fleet")).toHaveText(
    /\d+ bus(es)?/,
  );
  await expect(page.getByTestId("route-after-save-running")).toHaveText(
    /\$[\d,]+\/day/,
  );
  await expect(
    page.getByRole("button", { name: /^Save & run · \$/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Save & run/ }).click();

  // Save & run commits the route before the initial fleet dispatch. Poll the
  // live Rust-derived transit state until both commits are observable.
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();
  await expect
    .poll(async () => {
      const transit = await readRuntimeTransit(page);
      const route = transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return route?.vehicleIds.length ?? 0;
    })
    .toBeGreaterThan(0);
  const transit = await readRuntimeTransit(page);
  expect(transit.routes).toHaveLength(1);
  const route = transit.routes.find(
    (candidate) => candidate.id === "route-001",
  );
  expect(route?.vehicleIds.length).toBeGreaterThan(0);
  expect(transit.vehicles).toHaveLength(route!.vehicleIds.length);
  expect(transit.vehicles.every((vehicle) => vehicle.mode === "bus")).toBe(
    true,
  );
});

async function draftTwoStopBusRoute(
  page: import("@playwright/test").Page,
): Promise<number> {
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of DRAFT_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, DRAFT_ROUTE_STOPS);
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of DRAFT_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await waitForRoutePreview(page, DRAFT_ROUTE_STOPS.length);
  const quote = (await runtimeSnapshot(page)).ui.routeDraft?.preview
    ?.initialFleet?.cost;
  if (quote === undefined || quote === null || quote <= 0) {
    throw new Error("Rust did not quote an initial fleet for the draft");
  }
  return quote;
}

async function createCityWithEconomy(
  page: import("@playwright/test").Page,
  name: string,
  economyLabel: "Standard" | "Creative",
): Promise<void> {
  await page.goto("/");
  const newCityScreen = page.getByTestId("new-city-screen");
  const libraryNewCityButton = page
    .getByTestId("city-library-screen")
    .getByRole("button", { name: "New City", exact: true });
  await expect(newCityScreen.or(libraryNewCityButton)).toBeVisible();
  if (await libraryNewCityButton.isVisible()) {
    await libraryNewCityButton.click();
  }
  await expect(newCityScreen).toBeVisible();
  await page.getByLabel("City name").fill(name);
  await page
    .getByRole("radio", { name: new RegExp(`^${economyLabel}`) })
    .check();
  await page.getByRole("radio", { name: "Crossroads" }).check();
  await page.getByRole("button", { name: /^Create city\b/i }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expect(
    page.locator("canvas[data-runtime-canvas='true']"),
  ).toBeVisible();
}

/** Resume the paused fresh sandbox at speed 1, advance past the next 1,200-s
 *  game-day boundary through the runtime tick seam, and pause again — all in
 *  one evaluate, so background rAF ticks cannot interleave between the
 *  resume, the boundary tick, and the pause. Returns the money facts read
 *  before and after the rollover for the callers' assertions. */
async function rollAcrossNextDayBoundary(
  page: import("@playwright/test").Page,
): Promise<{
  dayBefore: number;
  budgetBefore: number;
  fleetCost: number;
  closedBefore: {
    day: number;
    fares: number;
    runningCosts: number;
    trips: number;
    transitTrips: number;
  } | null;
  dayAfter: number;
  timeAfter: number;
  budgetAfter: number;
  closedAfter: {
    day: number;
    fares: number;
    runningCosts: number;
    trips: number;
    transitTrips: number;
  } | null;
  pausedAfter: boolean;
}> {
  return page.evaluate(async (daySeconds) => {
    type ClosedDay = {
      day: number;
      fares: number;
      runningCosts: number;
      trips: number;
      transitTrips: number;
    };
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          getSnapshot: () => {
            state: {
              time: number;
              day: number;
              budget: number;
              paused: boolean;
              lastClosedDay: ClosedDay | null;
              transit: {
                routes: {
                  serviceMetrics: { dailyOperatingCost: number } | null;
                }[];
                metroLines: {
                  serviceMetrics: { dailyOperatingCost: number } | null;
                }[];
              };
            };
          };
          togglePause: () => Promise<unknown>;
          setSpeed: (speed: 1) => Promise<unknown>;
          tick: (deltaSeconds: number) => Promise<unknown>;
        };
      }
    ).__caelumRuntime;
    if (!runtime) {
      throw new Error("window.__caelumRuntime is unavailable");
    }
    await runtime.setSpeed(1);
    let snapshot = runtime.getSnapshot();
    if (snapshot.state.paused) await runtime.togglePause();
    snapshot = runtime.getSnapshot();
    const transit = snapshot.state.transit;
    const before = {
      dayBefore: snapshot.state.day,
      budgetBefore: snapshot.state.budget,
      fleetCost: [...transit.routes, ...transit.metroLines].reduce(
        (total, line) => total + (line.serviceMetrics?.dailyOperatingCost ?? 0),
        0,
      ),
      closedBefore: snapshot.state.lastClosedDay,
    };
    const boundary =
      (Math.floor(snapshot.state.time / daySeconds) + 1) * daySeconds;
    // Five seconds past the boundary: never a floating-point early stop,
    // never a second crossed day.
    await runtime.tick(boundary - snapshot.state.time + 5);
    snapshot = runtime.getSnapshot();
    const after = {
      dayAfter: snapshot.state.day,
      timeAfter: snapshot.state.time,
      budgetAfter: snapshot.state.budget,
      closedAfter: snapshot.state.lastClosedDay,
    };
    if (!snapshot.state.paused) await runtime.togglePause();
    snapshot = runtime.getSnapshot();
    return { ...before, ...after, pausedAfter: snapshot.state.paused };
  }, GAME_DAY_SECONDS);
}

test("operates the route editor with the keyboard", async ({ page }) => {
  await createDefaultCity(page, "Keyboard Drafting");
  await expect(page.getByTestId("game-shell")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of DRAFT_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, DRAFT_ROUTE_STOPS);
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of DRAFT_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await waitForRoutePreview(page, DRAFT_ROUTE_STOPS.length);

  // Actual native radio-group arrow navigation on the segmented control:
  // the focused radio moves selection and fires the pattern change.
  const loop = page.getByRole("radio", { name: "Loop" });
  const shuttle = page.getByRole("radio", { name: "Shuttle" });
  await loop.focus();
  await expect(loop).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(shuttle).toBeChecked();
  await expect(loop).not.toBeChecked();
  expect((await runtimeSnapshot(page)).ui.routeDraft?.pattern).toBe("shuttle");
  await page.keyboard.press("ArrowLeft");
  await expect(loop).toBeChecked();
  expect((await runtimeSnapshot(page)).ui.routeDraft?.pattern).toBe("loop");

  // Save is keyboard-operable through the ordinary focused-button path.
  const save = page.getByRole("button", { name: /^Save & run/ });
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();

  // Escape cancels an edit draft exactly like the Cancel button.
  await page.getByRole("button", { name: "Edit route Bus 1" }).click();
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("route-draft")).toHaveCount(0);

  // Draft undo/redo keyboard shortcuts keep working on a fresh draft.
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of DRAFT_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await waitForRoutePreview(page, DRAFT_ROUTE_STOPS.length);
  const mac = (await page.evaluate(() => navigator.platform)).includes("Mac");
  const undoShortcut = mac ? "Meta+Z" : "Control+Z";
  // Shift must precede Z: Playwright presses chord keys in order, so
  // "Control+Z+Shift" would fire the Z keydown before Shift is held and
  // repeat the undo instead of redoing.
  const redoShortcut = mac ? "Meta+Shift+Z" : "Control+Shift+Z";
  await page.keyboard.press(undoShortcut);
  await waitForRoutePreview(page, 1);
  await page.keyboard.press(redoShortcut);
  await waitForRoutePreview(page, DRAFT_ROUTE_STOPS.length);
});

test("warns before save when the fleet is unaffordable and recovers without fleet", async ({
  page,
}) => {
  await createDefaultCity(page, "Low Money Lines");
  await expect(page.getByTestId("game-shell")).toBeVisible();

  const quote = await draftTwoStopBusRoute(page);

  // Undercut the quoted fleet price before any click: the editor must show
  // the low-money summary and the Save-without-fleet affordance first.
  await debugSetBudget(page, quote - 1);
  await expect(page.getByTestId("route-after-save-fleet")).toHaveText(
    "None yet",
  );
  await expect(page.getByTestId("route-after-save-running")).toHaveText(
    "$0/day",
  );
  await expect(page.getByTestId("shortfall-card")).toContainText(
    `Needs ${formatBudget(quote)}`,
  );
  await expect(page.getByTestId("shortfall-card")).toContainText(
    "Saves without",
  );
  // The editor raises the shared amber card — the red .route-shortfall
  // paragraph is gone from the markup entirely.
  await expectAmberShortfallSurface(page.getByTestId("shortfall-card"));
  await expect(page.locator(".route-shortfall")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Save without fleet" }),
  ).toBeVisible();

  // The warning stripe must actually render: the dock's button chrome
  // declares the `border` shorthand, which resets border-left and
  // outranks the deferred class — the stripe rides on an inset warning
  // box-shadow instead. (--warning is #a86f0e.)
  const stripe = await page
    .getByRole("button", { name: "Save without fleet" })
    .evaluate((button) => getComputedStyle(button).boxShadow);
  expect(stripe).toContain("inset");
  expect(stripe).toContain("168, 111, 14");

  await page.getByRole("button", { name: "Save without fleet" }).click();

  // The line exists, is selected, and has no fleet — without a redundant
  // toast repeating the warning the editor already showed. Drain the queue
  // first: the visible line publishes before the deferred deployment does,
  // and the no-alert claim is only meaningful once it has landed.
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();
  await drainGameplayQueue(page);
  await expect(page.getByTestId("action-feedback")).toHaveCount(0);
  await expect(page.getByText("Saved without fleet")).toHaveCount(0);

  // The selected no-fleet card raises the shared shortfall card: the
  // whole-fleet price and live balance as the visible body — exactly what
  // the disabled Deploy's aria-describedby reads out. The dock is back on
  // the plain list, so the outer command panel is the only title owner:
  // the inner Lines heading was removed with the draft-aware dock header.
  const shortfallCard = page
    .getByTestId("route-item-route-001")
    .getByTestId("shortfall-card");
  await expect(shortfallCard).toBeVisible();
  await expect(shortfallCard).toContainText(
    /Not enough money for (a bus|\d+ buses)/,
  );
  await expect(shortfallCard).toContainText(formatBudget(quote));
  await expect(shortfallCard).toContainText(formatBudget(quote - 1));
  await expect(shortfallCard).toContainText("you have");
  // The whole-fleet quote, the live balance and the disabled Deploy all
  // live inside the one amber card — no red shortfall text anywhere.
  const cardDeploy = shortfallCard.getByTestId("route-deploy-route-001");
  await expect(cardDeploy).toBeVisible();
  await expect(cardDeploy).toBeDisabled();
  await expectAmberShortfallSurface(shortfallCard);
  await expect(page.locator(".route-shortfall")).toHaveCount(0);
  const linesHeading = page
    .getByTestId("command-panel")
    .getByRole("heading", { name: "Lines" });
  await expect(linesHeading).toHaveText("Lines");

  // Replenishing the budget clears the shortfall on the card itself; the
  // always-rendered deploy note truthfully flips to its ready state.
  await debugSetBudget(page, 200_000);
  await expect(page.getByTestId("route-deploy-shortfall-route-001")).toHaveText(
    "Ready to deploy.",
  );
  const saved = await readRuntimeTransit(page);
  expect(
    saved.routes.find((route) => route.id === "route-001")?.vehicleIds ?? [],
  ).toEqual([]);

  // A balance that cannot cover the Rust quote gates the manual Deploy on
  // the card itself: the button disables inside the shortfall card, and a
  // click must not dispatch. Rust stays the race authority behind the gate.
  await debugSetBudget(page, 0);
  const gatedDeploy = page.getByTestId("route-deploy-route-001");
  await expect(gatedDeploy).toBeDisabled();
  const gatedShortfall = page.locator("#route-deploy-shortfall-route-001");
  await expect(gatedShortfall).toContainText(formatBudget(quote));
  await expect(gatedShortfall).toContainText("you have $0");
  await gatedDeploy.click({ force: true });
  await expect(
    (await readRuntimeTransit(page)).routes.find(
      (route) => route.id === "route-001",
    )?.vehicleIds ?? [],
  ).toEqual([]);

  // Replenishing the budget re-enables Deploy, which then actually deploys.
  await debugSetBudget(page, 200_000);
  await page.getByTestId("route-deploy-route-001").click();
  await expect
    .poll(
      async () =>
        (await readRuntimeTransit(page)).routes.find(
          (route) => route.id === "route-001",
        )?.vehicleIds.length ?? 0,
    )
    .toBeGreaterThan(0);
});

test("tags a save-path late shortage when the budget drains before deployment", async ({
  page,
}) => {
  await createDefaultCity(page, "Late Shortage Save");
  await expect(page.getByTestId("game-shell")).toBeVisible();

  const quote = await draftTwoStopBusRoute(page);

  // Deterministic lateness on the real Save → create → deployment path: the
  // Save click reads the budget synchronously (still full, no known
  // shortage) while the serialized save authorizes the deployment against
  // the live budget afterwards. The budget change and the save enqueue on
  // the same FIFO gameplay queue, so issuing both in one browser turn
  // guarantees the deployment executes against the drained budget — no
  // timing race.
  await page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          debugSetBudget?: (budget: number) => Promise<unknown>;
          saveRouteDraft?: () => Promise<unknown>;
        };
      }
    ).__caelumRuntime;
    if (
      runtime?.debugSetBudget === undefined ||
      runtime.saveRouteDraft === undefined
    ) {
      throw new Error(
        "debugSetBudget/saveRouteDraft unavailable on window.__caelumRuntime",
      );
    }
    void runtime.debugSetBudget(0);
    void runtime.saveRouteDraft();
  });

  // The save created the line, its deployment hit the drained budget, and
  // the shortage is tagged as the savedWithoutFleet recovery fallback.
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();
  await expect(page.getByTestId("action-feedback")).toContainText(
    `Saved without fleet: Needs ${formatBudget(quote)}; only $0 is available.`,
  );
  const lateSaved = await readRuntimeTransit(page);
  expect(
    lateSaved.routes.find((route) => route.id === "route-001")?.vehicleIds ??
      [],
  ).toEqual([]);

  // Replenish the budget and deploy the fleet from the Lines card.
  await debugSetBudget(page, 200_000);
  await page.getByTestId("route-deploy-route-001").click();
  await expect
    .poll(
      async () =>
        (await readRuntimeTransit(page)).routes.find(
          (route) => route.id === "route-001",
        )?.vehicleIds.length ?? 0,
    )
    .toBeGreaterThan(0);
});

test("rolls over a real Standard day and posts the fleet charge once", async ({
  page,
}) => {
  // Blank Grid keeps the ledger pure: no zones or residents, so the only
  // money flow at the boundary is the operating fleet's daily charge.
  await createDefaultCity(page, "Rollover Ledger", "blankGrid");
  await expect(page.getByTestId("game-shell")).toBeVisible();

  await draftTwoStopBusRoute(page);
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await drainGameplayQueue(page);
  await expect
    .poll(
      async () =>
        (await readRuntimeTransit(page)).routes.find(
          (route) => route.id === "route-001",
        )?.vehicleIds.length ?? 0,
    )
    .toBeGreaterThan(0);

  // Resume at speed 1, cross the next 1,200-s boundary with the runtime
  // tick seam, and pause again — one evaluate, no wall-clock wait.
  const rollover = await rollAcrossNextDayBoundary(page);
  expect(rollover.closedBefore).toBeNull();
  expect(rollover.dayBefore).toBe(0);
  expect(rollover.fleetCost).toBeGreaterThan(0);
  expect(rollover.dayAfter).toBe(1);
  expect(rollover.timeAfter).toBeGreaterThanOrEqual(GAME_DAY_SECONDS);
  expect(rollover.pausedAfter).toBe(true);
  // The posted debit is exactly the known fleet charge, with no fares.
  expect(rollover.closedAfter).toEqual({
    day: rollover.dayBefore,
    fares: 0,
    runningCosts: rollover.fleetCost,
    trips: 0,
    transitTrips: 0,
  });
  expect(rollover.budgetAfter).toBe(rollover.budgetBefore - rollover.fleetCost);

  // A single day-end note, asserted inside its four-second real-time
  // lifetime (pausing does not suspend the timer).
  const notice = page.getByTestId("day-end-notice");
  await expect(notice).toHaveCount(1);
  await expect(notice).toBeVisible();
  // Expected money text is built here from the rollover numbers, not from
  // the production formatters, so a formatter regression cannot satisfy
  // its own expectation.
  const formattedCost = `$${rollover.fleetCost.toLocaleString("en-US")}`;
  await expect(notice).toHaveText(
    `Day ${rollover.dayBefore + 1} closed. Fares +$0 · running costs \u2212${formattedCost}`,
  );
  // The money card's negative net matches the closed-day summary.
  const money = page.getByTestId("topbar-metric-money");
  const netLine = money.locator(".readout-sub");
  await expect(netLine).toHaveText(`\u2212${formattedCost} / day`);
  await expect(netLine).toHaveAttribute(
    "title",
    `Day ${rollover.dayBefore + 1} closed: fares $0, running costs ${formattedCost}`,
  );
  await expect(money).not.toContainText("Daily cost");
  // The timer keeps running under pause: the note expires on its own.
  await expect(notice).toBeHidden({ timeout: 6_000 });
});

test("creative sandbox prices the fleet nominally and never warns", async ({
  page,
}) => {
  await createCityWithEconomy(page, "Creative Lines", "Creative");
  await expect(page.getByTestId("game-shell")).toBeVisible();

  await debugSetBudget(page, 0);
  const quote = await draftTwoStopBusRoute(page);
  // The nominal quote was produced internally (draftTwoStopBusRoute throws
  // otherwise); nothing below may render it as currency.
  expect(quote).toBeGreaterThan(0);

  // Creative shows the nominal projection even at zero budget: no shortfall,
  // no Save-without-fleet relabel, and no price text anywhere in the editor.
  await expect(page.getByTestId("route-after-save-fleet")).toHaveText(
    /\d+ bus(es)?/,
  );
  await expect(page.getByTestId("route-after-save-running")).toHaveCount(0);
  await expect(
    page.getByTestId("route-after-save-qualifier"),
  ).not.toContainText("$");
  await expect(page.getByTestId("shortfall-card")).toHaveCount(0);
  const save = page.getByRole("button", { name: "Save & run", exact: true });
  await expect(save).toBeVisible();
  await save.click();

  await expect(page.getByTestId("route-name-route-001")).toBeVisible();
  // Drain the deferred deployment before claiming no feedback at all.
  await drainGameplayQueue(page);
  await expect(page.getByTestId("action-feedback")).toHaveCount(0);
  // Save & run deploys at a zero budget; the fleet stays visible.
  await expect
    .poll(
      async () =>
        (await readRuntimeTransit(page)).routes.find(
          (route) => route.id === "route-001",
        )?.vehicleIds.length ?? 0,
    )
    .toBeGreaterThan(0);

  // The Lines card keeps usable fleet controls with no monetary display in
  // visible text, titles or aria labels.
  const service = page.getByTestId("route-service-route-001");
  await expect(service).toBeVisible();
  await expect(service.locator(".route-fleet-count")).toContainText("bus");
  expect(await service.textContent()).not.toContain("$");
  const add = page.getByTestId("route-add-vehicle-route-001");
  await expect(add).toHaveAttribute("title", "Add bus");
  expect(await add.getAttribute("aria-label")).toBe("Add bus on Bus 1");
  const retire = page.getByTestId("route-retire-vehicle-route-001");
  await expect(retire).toHaveAttribute("title", "Retire bus");
  expect(await retire.getAttribute("aria-label")).toBe("Retire bus on Bus 1");
  // Nominal quotes survive internally for actions even though nothing
  // renders them.
  const savedRoute = (await runtimeSnapshot(page)).state.transit.routes.find(
    (candidate) => candidate.id === "route-001",
  );
  expect(savedRoute?.serviceMetrics?.nextVehicleCost ?? 0).toBeGreaterThan(0);

  // Exercise the real fleet controls at a zero budget. Rust floors the
  // retire offer at one vehicle ("never the last vehicle") and Creative
  // defers no initial deployment, so the assignedFleet === 0 Deploy row is
  // unreachable by retiring; Add from that floor is the closest real action
  // that puts a vehicle back on the line for free.
  const fleetCount = async (): Promise<number> => {
    const transit = await readRuntimeTransit(page);
    return (
      transit.routes.find((route) => route.id === "route-001")?.vehicleIds
        .length ?? 0
    );
  };
  const fleetBefore = await fleetCount();
  await add.click();
  await expect.poll(fleetCount).toBe(fleetBefore + 1);
  expect(await service.textContent()).not.toContain("$");
  let fleet = fleetBefore + 1;
  while (fleet > 1) {
    await retire.click();
    fleet -= 1;
    await expect.poll(fleetCount).toBe(fleet);
  }
  // The floor is real selector-to-panel behavior: one assigned vehicle
  // disables Retire, the card stays usable, and no price text ever shows.
  await expect(retire).toBeDisabled();
  await expect(service.locator(".route-fleet-count")).toContainText(/1 bus/);
  expect(await service.textContent()).not.toContain("$");
  await add.click();
  await expect.poll(fleetCount).toBe(2);
  expect(await service.textContent()).not.toContain("$");

  // The build catalog describes the avenue without its Standard
  // price, in both the card's aria description and the panel text.
  await openCommandDestination(page, "build");
  await page.getByTestId("build-group-roads").click();
  await expect(
    page.getByTestId("build-item-road-dual"),
  ).toHaveAccessibleDescription(
    /Main road with two lanes each way\. Traffic moves about 1\.6 times as fast as on a street\. Drag along a street to widen it\./,
  );
  await expect(page.getByTestId("panel-build")).not.toContainText("$");

  // The real rollover: explicitly resume, cross midnight once, pause again.
  // Creative waives the boundary charge — no posted summary, no notice, no
  // currency anywhere — while the day advances and service stays usable.
  const rollover = await rollAcrossNextDayBoundary(page);
  expect(rollover.closedBefore).toBeNull();
  expect(rollover.fleetCost).toBeGreaterThan(0);
  expect(rollover.dayAfter).toBe(rollover.dayBefore + 1);
  expect(rollover.closedAfter).toBeNull();
  expect(rollover.budgetBefore).toBe(0);
  expect(rollover.budgetAfter).toBe(0);
  expect(rollover.pausedAfter).toBe(true);
  await expect(page.getByTestId("day-end-notice")).toHaveCount(0);
  // No currency anywhere in the visible gameplay shell after rollover —
  // the per-card checks below are narrower than this whole-shell scan.
  const shellText = await page.evaluate(() => document.body.innerText);
  expect(shellText).not.toContain("$");
  expect(
    await page.getByTestId("topbar-metric-money").textContent(),
  ).not.toContain("$");
  await openCommandDestination(page, "lines");
  await expect(service).toBeVisible();
  expect(await service.textContent()).not.toContain("$");
  const fleetAfterRollover = await fleetCount();
  await add.click();
  await expect.poll(fleetCount).toBe(fleetAfterRollover + 1);
  expect(await service.textContent()).not.toContain("$");
});

test("loads a saved Creative no-fleet line and deploys from its control-only row", async ({
  page,
}) => {
  // Creative's live UI cannot reach a zero fleet (retire floors at one
  // vehicle, Save & run always deploys), so this test reaches the
  // assignedFleet === 0 / noFleet state through the real save-restore path:
  // a saved Creative v15 record whose line owns no vehicles, loaded through
  // the City library — no Rust policy change, no fixture.
  test.setTimeout(90_000);
  await createCityWithEconomy(page, "Creative No-Fleet Load", "Creative");
  await expect(page.getByTestId("game-shell")).toBeVisible();

  await debugSetBudget(page, 0);
  await draftTwoStopBusRoute(page);
  const save = page.getByRole("button", { name: "Save & run", exact: true });
  await expect(save).toBeVisible();
  await save.click();
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();
  await drainGameplayQueue(page);
  await expect
    .poll(
      async () =>
        (await readRuntimeTransit(page)).routes.find(
          (route) => route.id === "route-001",
        )?.vehicleIds.length ?? 0,
    )
    .toBeGreaterThan(0);

  // Ensure no tick can re-dirty the save before the record rewrite: route
  // drafting already auto-pauses, so only click Pause when still running.
  // The Lines card stays open, so scope to the topbar clock (the card's own
  // toggle names "Resume Bus 1").
  const topbarClock = page.getByTestId("topbar-clock");
  const resume = topbarClock.getByRole("button", { name: "Resume" });
  if (!(await resume.isVisible())) {
    await topbarClock.getByRole("button", { name: "Pause" }).click();
  }
  await expect(resume).toBeVisible();
  await openCommandDestination(page, "city");
  const cityPanel = page.getByTestId("panel-city");
  await cityPanel.getByRole("button", { name: "Save Now" }).click();
  await expect(cityPanel.getByTestId("city-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );

  // Empty only the two fleet fields in the stored record. Everything the
  // Rust restore validates stays the real saved snapshot.
  await page.evaluate(
    async ({ databaseName, databaseVersion }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(databaseName, databaseVersion);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = database.transaction("cities", "readwrite");
          const store = transaction.objectStore("cities");
          const keysRequest = store.getAllKeys();
          keysRequest.onsuccess = () => {
            const valuesRequest = store.getAll();
            valuesRequest.onsuccess = () => {
              const key = keysRequest.result[0];
              const record = valuesRequest.result[0] as {
                snapshot: {
                  transit: {
                    vehicles: unknown[];
                    routes: { id: string; vehicleIds: string[] }[];
                  };
                };
              };
              if (key === undefined || record === undefined) {
                reject(new Error("no saved city record to modify"));
                return;
              }
              record.snapshot.transit.vehicles = [];
              const bus = record.snapshot.transit.routes.find(
                (route) => route.id === "route-001",
              );
              if (bus === undefined) {
                reject(
                  new Error("route-001 missing from the saved Creative record"),
                );
                return;
              }
              bus.vehicleIds = [];
              const write = store.put(record, key);
              write.onerror = () => reject(write.error);
            };
          };
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        });
      } finally {
        database.close();
      }
    },
    { databaseName: DEFAULT_DATABASE_NAME, databaseVersion: DATABASE_VERSION },
  );

  // Load the city back through the real library flow: WASM restore, real
  // selector, real panel.
  await page.reload();
  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  await library.getByRole("button", { name: /Continue/ }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expect
    .poll(async () => {
      const transit = await readRuntimeTransit(page);
      return {
        vehicles: transit.vehicles.length,
        fleet:
          transit.routes.find((route) => route.id === "route-001")?.vehicleIds
            .length ?? -1,
      };
    })
    .toEqual({ vehicles: 0, fleet: 0 });

  // Selector → panel: the Creative no-fleet card renders the control-only
  // Deploy row — no price label/value, an enabled Deploy whose
  // aria-describedby target is the rendered note, and no currency anywhere.
  await openCommandDestination(page, "lines");
  const service = page.getByTestId("route-service-route-001");
  await expect(service).toBeVisible();
  await expect(page.getByTestId("route-status-route-001")).toHaveText(
    "No fleet",
  );
  await expect(service.locator(".route-fleet-count")).toHaveText("0 buses");
  const deploy = page.getByTestId("route-deploy-route-001");
  await expect(deploy).toBeVisible();
  await expect(deploy).toBeEnabled();
  await expect(deploy).toHaveAttribute(
    "aria-describedby",
    "route-deploy-shortfall-route-001",
  );
  await expect(page.getByTestId("route-deploy-shortfall-route-001")).toHaveText(
    "Ready to deploy.",
  );
  await expect(service).not.toContainText("Est. deploy cost");
  await expect(service).not.toContainText("Est. daily cost");
  expect(await service.textContent()).not.toContain("$");

  // Deploy from that row at the restored zero budget: Rust authorizes the
  // Creative quote, the fleet lands, and the budget never moves.
  expect((await runtimeSnapshot(page)).state.budget).toBe(0);
  await deploy.click();
  await expect
    .poll(
      async () =>
        (await readRuntimeTransit(page)).routes.find(
          (route) => route.id === "route-001",
        )?.vehicleIds.length ?? 0,
    )
    .toBeGreaterThan(0);
  expect((await runtimeSnapshot(page)).state.budget).toBe(0);
  await expect(page.getByTestId("route-deploy-route-001")).toHaveCount(0);
  await expect(page.getByTestId("route-status-route-001")).toHaveText(
    "Running",
  );
  await expect(service.locator(".route-fleet-count")).toContainText(/bus/);
  expect(await service.textContent()).not.toContain("$");
});

test("starts a bus service and recovers fleet after a route edit", async ({
  page,
}) => {
  await createDefaultCity(page);
  await expect(page.getByTestId("game-shell")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  // A long connected road with a branch to a farther existing stop.
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 20, y: 4 });
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 20, y: 4 }, { x: 20, y: 13 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of [...SIMPLE_ROUTE_STOPS, FARTHER_ROUTE_STOP]) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, [
    ...SIMPLE_ROUTE_STOPS,
    FARTHER_ROUTE_STOP,
  ]);

  // Save & run starts a bus service over all three stops.
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();

  // Save & run can publish the route before assigning its initial fleet.
  await expect
    .poll(async () => {
      const transit = await readRuntimeTransit(page);
      const route = transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return route?.vehicleIds.length ?? 0;
    })
    .toBeGreaterThan(0);
  const initialTransit = await readRuntimeTransit(page);
  const initialRoute = initialTransit.routes.find(
    (candidate) => candidate.id === "route-001",
  );
  expect(initialRoute?.vehicleIds.length).toBeGreaterThan(0);
  expect(initialTransit.vehicles).toHaveLength(initialRoute!.vehicleIds.length);
  await expect(page.getByTestId("route-status-route-001")).toHaveText(
    "Running",
  );

  // Edit the already-running service's target via the ladder stepper: two
  // steps down from the 100 s default land on the 1 game-hour (50 s) entry,
  // below the edited route's cycle so Rust projects a real post-edit
  // shortfall.
  const service = page.getByTestId("route-service-route-001");
  await page.getByTestId("route-headway-decrease-route-001").click();
  await page.getByTestId("route-headway-decrease-route-001").click();
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return (
        route?.targetHeadwaySeconds === 50 &&
        route?.serviceMetrics?.requiredFleet != null
      );
    })
    .toBe(true);
  // The single target readout reflects the applied ladder entry on the clock.
  await expect(page.getByTestId("route-headway-route-001")).toHaveText("1 h");
  await expect(service).toContainText("Fleet");

  // Save & run already deployed the initial fleet. Changing the target does
  // not issue another DeployInitialFleet for this now-running route.
  const deployedFleet = initialRoute!.vehicleIds.length;
  await expect
    .poll(async () => {
      const transit = await readRuntimeTransit(page);
      const route = transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return route?.vehicleIds.length ?? 0;
    })
    .toBe(deployedFleet);
  const deployed = await readRuntimeTransit(page);
  expect(
    deployed.routes.find((route) => route.id === "route-001")?.vehicleIds,
  ).toHaveLength(deployedFleet);
  expect(deployed.vehicles).toHaveLength(deployedFleet);
  expect(deployed.vehicles.every((vehicle) => vehicle.mode === "bus")).toBe(
    true,
  );
  const postDeploySnapshot = await runtimeSnapshot(page);
  const postDeployRoute = postDeploySnapshot.state.transit.routes.find(
    (route) => route.id === "route-001",
  );
  const postDeployRequired = postDeployRoute?.serviceMetrics?.requiredFleet;
  if (postDeployRequired === null || postDeployRequired === undefined) {
    throw new Error("Post-deploy Rust required fleet is missing");
  }
  const postDeployNominal =
    postDeployRoute?.serviceMetrics?.nominalHeadwaySeconds ?? null;
  if (postDeployNominal === null) {
    throw new Error("Post-deploy Rust nominal headway is missing");
  }

  // Running-service UI keeps the ladder target stepper and shows the live
  // Every interval with separate Fleet/Recommended values; setup deploy
  // controls stay absent. The interval is compared against the authoritative
  // Rust nominal, formatted by the shared clock conversion.
  await expect(page.getByTestId("route-headway-route-001")).toHaveText("1 h");
  await expect(
    service.getByText("Every").locator("xpath=following-sibling::span[1]"),
  ).toHaveText(formatClockDuration(postDeployNominal));
  await expect(service.locator(".route-fleet-count")).toHaveText(
    new RegExp(`^${deployedFleet} bus(es)?$`),
  );
  await expect(
    service
      .getByText("Recommended")
      .locator("xpath=following-sibling::span[1]"),
  ).toHaveText(new RegExp(`^${postDeployRequired} bus(?:es)?$`));
  await expect(service.getByText("No fleet")).toHaveCount(0);
  await expect(page.getByTestId("route-headway-route-001")).toBeVisible();
  await expect(
    page.getByTestId("route-headway-decrease-route-001"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Deploy/, exact: true }),
  ).toHaveCount(0);

  const deployedSnapshot = await runtimeSnapshot(page);
  const deployedRoute = deployedSnapshot.state.transit.routes.find(
    (route) => route.id === "route-001",
  );
  if (deployedRoute === undefined) {
    throw new Error("Deployed bus route is missing from the runtime snapshot");
  }
  const fartherStop = deployedSnapshot.state.transit.stops.find(
    (stop) =>
      stop.status === "present" &&
      stop.position.x === FARTHER_ROUTE_STOP.x &&
      stop.position.y === FARTHER_ROUTE_STOP.y,
  );
  if (fartherStop === undefined) {
    throw new Error("Farther bus stop is missing from the runtime snapshot");
  }
  const initialRouteRevision = deployedRoute.revision;
  const initialBudget = deployedSnapshot.state.budget;
  const initialAssigned = deployedRoute.vehicleIds.length;
  expect(initialAssigned).toBeGreaterThan(0);

  // Resume so the unpaused simulation keeps live metrics and service state
  // refreshed through the edits and the paid top-up below.
  await page.getByRole("button", { name: "Resume" }).click();

  await page.getByRole("button", { name: "Edit route Bus 1" }).click();
  await page.getByTestId("route-waypoint-2").click();
  await page.getByRole("button", { name: "Insert after" }).click();
  await clickMapTile(canvas, FARTHER_ROUTE_STOP);
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    /connected/i,
  );
  await page.getByRole("button", { name: "Save route" }).click();

  // Save dispatch is asynchronous. First prove the runtime committed the
  // edited route, including its farther stop, before reading service metrics.
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.find(
        (candidate) => candidate.id === deployedRoute.id,
      );
      return (
        route !== undefined &&
        route.revision > initialRouteRevision &&
        route.stopIds.includes(fartherStop.id)
      );
    })
    .toBe(true);

  // Let the Rust snapshot establish a real post-edit shortfall. The test does
  // not reproduce the required-fleet calculation or assume its size.
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      const required = route?.serviceMetrics?.requiredFleet;
      return (
        route !== undefined &&
        required !== null &&
        required !== undefined &&
        required > route.vehicleIds.length
      );
    })
    .toBe(true);

  const postEditSnapshot = await runtimeSnapshot(page);
  const postEditRoute = postEditSnapshot.state.transit.routes.find(
    (route) => route.id === "route-001",
  );
  if (postEditRoute === undefined || postEditRoute.serviceMetrics === null) {
    throw new Error("Post-edit service metrics are missing from the runtime");
  }
  const postEditAssigned = postEditRoute.vehicleIds.length;
  const postEditRequired = postEditRoute.serviceMetrics.requiredFleet;
  const postEditNominal = postEditRoute.serviceMetrics.nominalHeadwaySeconds;
  const nextVehicleCost = postEditRoute.serviceMetrics.nextVehicleCost ?? null;
  const postEditBudget = postEditSnapshot.state.budget;
  expect(postEditAssigned).toBe(initialAssigned);
  expect(postEditBudget).toBe(initialBudget);
  expect(postEditRequired).not.toBeNull();
  expect(postEditRequired).toBeGreaterThan(postEditAssigned);
  expect(postEditNominal).not.toBeNull();
  expect(nextVehicleCost).not.toBeNull();
  if (postEditNominal === null || nextVehicleCost === null) {
    throw new Error("Rust did not publish a complete top-up offer");
  }

  const addVehicleButton = page.getByTestId(
    `route-add-vehicle-${postEditRoute.id}`,
  );
  await expect(addVehicleButton).toBeVisible();
  await addVehicleButton.click();

  await expect
    .poll(async () => {
      const snapshot = await runtimeSnapshot(page);
      const route = snapshot.state.transit.routes.find(
        (candidate) => candidate.id === postEditRoute.id,
      );
      const nominal = route?.serviceMetrics?.nominalHeadwaySeconds ?? null;
      return (
        route !== undefined &&
        route.vehicleIds.length === postEditAssigned + 1 &&
        snapshot.state.budget === postEditBudget - nextVehicleCost &&
        nominal !== null &&
        nominal < postEditNominal
      );
    })
    .toBe(true);
  const postAddSnapshot = await runtimeSnapshot(page);
  const postAddRoute = postAddSnapshot.state.transit.routes.find(
    (route) => route.id === postEditRoute.id,
  );
  if (postAddRoute === undefined || postAddRoute.serviceMetrics === null) {
    throw new Error("Post-add service metrics are missing from the runtime");
  }
  expect(postAddRoute.vehicleIds.length).toBe(postEditAssigned + 1);
  expect(postAddSnapshot.state.budget).toBe(postEditBudget - nextVehicleCost);
  expect(postAddRoute.serviceMetrics.nominalHeadwaySeconds).toBeLessThan(
    postEditNominal,
  );
  const postAddNextVehicleCost =
    postAddRoute.serviceMetrics.nextVehicleCost ?? null;
  await openCommandDestination(page, "lines");
  if (postAddNextVehicleCost === null) {
    await expect(addVehicleButton).toHaveCount(0);
  } else {
    await expect(addVehicleButton).toBeVisible();
  }

  const timeReadout = page.getByTestId("topbar").locator(".readout", {
    hasText: "Time",
  });
  await expect
    .poll(
      async () =>
        (await timeReadout.locator(".readout-value").textContent())?.trim() ??
        "",
    )
    .toMatch(/^Day 1 (?!00:00$)\d{2}:\d{2}$/);
});

test("tunes a Save & run bus service from its line summary", async ({
  page,
}) => {
  await createDefaultCity(page);
  await expect(page.getByTestId("game-shell")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  // Road + three roadside bus stops beside it (same fixtures as above).
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, SIMPLE_ROUTE_STOPS);

  // Save & run starts the bus service with its default target headway.
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return route?.vehicleIds.length ?? 0;
    })
    .toBeGreaterThan(0);

  // Step the target down one ladder entry: 100 s default → 90 game minutes.
  await page.getByTestId("route-headway-decrease-route-001").click();
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return (
        route?.targetHeadwaySeconds === 75 &&
        route?.serviceMetrics?.requiredFleet != null
      );
    })
    .toBe(true);
  // Leave geometry edit mode so no later interaction can add waypoints.
  await selectTool(page, "select");

  // The accepted Save selects and highlights the new line's row without
  // opening the geometry editor.
  await expect
    .poll(async () => (await runtimeSnapshot(page)).ui.selectedRouteId)
    .toBe("route-001");
  await expect(page.getByTestId("route-draft")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Select Bus 1" }),
  ).toHaveAttribute("aria-pressed", "true");

  // Record the deployed baseline from Rust before retargeting.
  const baselineSnapshot = await runtimeSnapshot(page);
  const baselineRoute = baselineSnapshot.state.transit.routes.find(
    (candidate) => candidate.id === "route-001",
  );
  if (baselineRoute === undefined || baselineRoute.serviceMetrics === null) {
    throw new Error("Deployed bus route is missing from the runtime snapshot");
  }
  const baselineAssigned = baselineRoute.vehicleIds.length;
  const originalVehicleIds = [...baselineRoute.vehicleIds];
  const baselineBudget = baselineSnapshot.state.budget;
  const baselineNominal =
    baselineRoute.serviceMetrics.nominalHeadwaySeconds ?? null;
  const baselineDailyCost = baselineRoute.serviceMetrics.dailyOperatingCost;
  expect(baselineAssigned).toBeGreaterThan(0);
  expect(baselineNominal).not.toBeNull();

  // Retarget the deployed service to a longer headway by stepping back up
  // one ladder entry (75 s → 100 s). Rust's required fleet is monotone in
  // the target, so the longer target cannot exceed the fleet that was
  // deployed at 75 s — read the post-dispatch snapshot rather than
  // recomputing the recommendation in the browser.
  await page.getByTestId("route-headway-increase-route-001").click();
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return (
        route?.targetHeadwaySeconds === 100 &&
        route?.serviceMetrics?.requiredFleet != null
      );
    })
    .toBe(true);
  const retargetedSnapshot = await runtimeSnapshot(page);
  const retargetedRoute = retargetedSnapshot.state.transit.routes.find(
    (candidate) => candidate.id === "route-001",
  );
  if (
    retargetedRoute === undefined ||
    retargetedRoute.serviceMetrics === null ||
    retargetedRoute.serviceMetrics.requiredFleet === null
  ) {
    throw new Error("Retargeted service metrics are missing from the runtime");
  }
  const retargetedRequired = retargetedRoute.serviceMetrics.requiredFleet;
  expect(baselineAssigned).toBeGreaterThanOrEqual(retargetedRequired);

  // At or above the recommendation the Add offer persists at Rust's price.
  const nextVehicleCost =
    retargetedRoute.serviceMetrics.nextVehicleCost ?? null;
  expect(nextVehicleCost).not.toBeNull();
  if (nextVehicleCost === null) {
    throw new Error("Rust did not publish an Add price for the deployed fleet");
  }
  // The journey must stay paused (design step 2): no sim time passes, so the
  // added vehicle cannot board riders before it is retired.
  expect((await runtimeSnapshot(page)).state.paused).toBe(true);
  const addBus = page.getByTestId("route-add-vehicle-route-001");
  await expect(addBus).toBeVisible();

  // Add exactly one vehicle: fleet +1, originals remain, Standard budget
  // drops by the recorded price.
  await addBus.click();
  await expect
    .poll(async () => {
      const snapshot = await runtimeSnapshot(page);
      const route = snapshot.state.transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return (
        route !== undefined &&
        route.vehicleIds.length === baselineAssigned + 1 &&
        snapshot.state.budget === baselineBudget - nextVehicleCost
      );
    })
    .toBe(true);
  const postAddSnapshot = await runtimeSnapshot(page);
  const postAddRoute = postAddSnapshot.state.transit.routes.find(
    (candidate) => candidate.id === "route-001",
  );
  if (postAddRoute === undefined || postAddRoute.serviceMetrics === null) {
    throw new Error("Post-add service metrics are missing from the runtime");
  }
  expect(postAddRoute.vehicleIds.length).toBe(baselineAssigned + 1);
  for (const vehicleId of originalVehicleIds) {
    expect(postAddRoute.vehicleIds).toContain(vehicleId);
  }
  expect(postAddSnapshot.state.budget).toBe(baselineBudget - nextVehicleCost);

  // The deployed block refreshes from the same Rust projection: interval
  // shortens with the larger fleet, daily cost grows with it.
  const postAddMetrics = postAddRoute.serviceMetrics;
  const postAddNominal = postAddMetrics.nominalHeadwaySeconds ?? null;
  expect(postAddNominal).not.toBeNull();
  if (postAddNominal === null) {
    throw new Error("Post-add nominal headway is missing from the runtime");
  }
  expect(postAddNominal).toBeLessThan(baselineNominal!);
  expect(postAddMetrics.dailyOperatingCost).toBeGreaterThan(baselineDailyCost);
  const service = page.getByTestId("route-service-route-001");
  await expect(
    service.getByText("Every").locator("xpath=following-sibling::span[1]"),
  ).toHaveText(formatClockDuration(postAddNominal));
  await expect(service.locator(".route-fleet-count")).toHaveText(
    new RegExp(`^${postAddRoute.vehicleIds.length} bus(es)?$`),
  );
  await expect(
    service
      .getByText("Recommended")
      .locator("xpath=following-sibling::span[1]"),
  ).toHaveText(new RegExp(`^${retargetedRequired} bus(?:es)?$`));
  // The compact fleet row carries the daily cost as "$X/day".
  await expect(service.locator(".route-fleet-cost")).toHaveText(
    `${formatBudget(postAddMetrics.dailyOperatingCost)}/day`,
  );

  // No sim time has elapsed, so Rust reports no waiters: the wait rows stay
  // absent rather than fabricating a benchmark number.
  expect(postAddMetrics.longestWaitSeconds ?? null).toBeNull();
  expect(postAddMetrics.waitingAtRiskCount ?? 0).toBe(0);
  await expect(service.getByText("Longest wait")).toHaveCount(0);
  await expect(page.getByTestId("route-health-route-001")).toHaveCount(0);

  const addedVehicleId = postAddRoute.vehicleIds.find(
    (vehicleId) => !originalVehicleIds.includes(vehicleId),
  );
  if (addedVehicleId === undefined) {
    throw new Error("Post-add route is missing the newly added vehicle id");
  }
  expect(postAddRoute.serviceMetrics.canRetireVehicle).toBe(true);
  await page
    .getByRole("button", { name: "Retire bus on Bus 1 · no refund" })
    .click();
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.find(
        (candidate) => candidate.id === "route-001",
      );
      return route?.vehicleIds.length ?? -1;
    })
    .toBe(baselineAssigned);
  const postRetireSnapshot = await runtimeSnapshot(page);
  const postRetireRoute = postRetireSnapshot.state.transit.routes.find(
    (candidate) => candidate.id === "route-001",
  );
  if (
    postRetireRoute === undefined ||
    postRetireRoute.serviceMetrics === null
  ) {
    throw new Error("Post-retire service metrics are missing from the runtime");
  }
  expect(postRetireRoute.serviceMetrics.dailyOperatingCost).toBe(
    baselineDailyCost,
  );
  expect(postRetireSnapshot.state.budget).toBe(
    baselineBudget - nextVehicleCost,
  );
  for (const vehicleId of originalVehicleIds) {
    expect(postRetireRoute.vehicleIds).toContain(vehicleId);
  }
  expect(postRetireRoute.vehicleIds).not.toContain(addedVehicleId);

  // The whole journey ran without ever entering geometry edit mode.
  const finalSnapshot = await runtimeSnapshot(page);
  expect(finalSnapshot.ui.routeDraft).toBeNull();
  expect(finalSnapshot.ui.selectedRouteId).toBe("route-001");
  await expect(page.getByTestId("route-draft")).toHaveCount(0);
});

test("turns between paired roads and edits the committed route", async ({
  page,
}) => {
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 13, y: 4 });
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 8, y: 2 }, { x: 8, y: 10 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of [...TURN_ROUTE_STOPS, EXTRA_TURN_STOP]) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, [...TURN_ROUTE_STOPS, EXTRA_TURN_STOP]);
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of TURN_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect
    .poll(async () => {
      const draft = (await runtimeSnapshot(page)).ui.routeDraft;
      return {
        pending: draft?.previewPending ?? true,
        rejection: draft?.preview?.rejection?.code ?? null,
      };
    })
    .toEqual({ pending: false, rejection: null });
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Loop" }).check();
  await page.getByRole("button", { name: /^Save & run/ }).click();

  // Poll until the route is committed — the Save dispatch is async.
  await expect
    .poll(async () => {
      const routes = (await runtimeSnapshot(page)).state.transit.routes;
      return routes.length > 0;
    })
    .toBe(true);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "Edit route Bus 1" }).click();
  await page.getByTestId("route-waypoint-0").click();
  await page.getByRole("button", { name: "Insert after" }).click();
  await clickMapTile(canvas, EXTRA_TURN_STOP);
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    /connected/i,
  );
  await page.getByRole("button", { name: "Save route" }).click();

  // Poll until the committed route has the extra waypoint and turn movements
  // — the Save dispatch is async and the runtime commit may lag the click.
  await expect
    .poll(async () => {
      const route = (await runtimeSnapshot(page)).state.transit.routes.at(-1);
      if (!route) return false;
      return (
        route.stopIds.length === TURN_ROUTE_STOPS.length + 1 &&
        route.legs
          .flatMap(roadMovements)
          .some((movement) => ["leftTurn", "rightTurn"].includes(movement))
      );
    })
    .toBe(true);
  const route = (await runtimeSnapshot(page)).state.transit.routes.at(-1)!;
  expect(route.stopIds).toHaveLength(TURN_ROUTE_STOPS.length + 1);
  expect(
    route.legs
      .flatMap(roadMovements)
      .some((movement) => ["leftTurn", "rightTurn"].includes(movement)),
  ).toBe(true);
});

test("rebuilds an exact-anchor missing station and repairs its routes", async ({
  page,
}) => {
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const first = { x: 16, y: 2 };
  const second = { x: 20, y: 2 };
  await selectBuildLeaf(page, "transit", "track");
  await dragMapTiles(page, canvas, first, second);
  await selectBuildLeaf(page, "transit", "metroStation");
  await clickMapTile(canvas, first);
  await clickMapTile(canvas, second);
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New metro line" }).click();
  await clickMapTile(canvas, first);
  await clickMapTile(canvas, second);
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: /^Save & run/ }).click();
  // Poll until the metro line is committed — the Save dispatch is async.
  await expect
    .poll(async () => {
      const lines = (await runtimeSnapshot(page)).state.transit.metroLines;
      return lines.length > 0;
    })
    .toBe(true);
  const line = (await runtimeSnapshot(page)).state.transit.metroLines.at(-1)!;

  await selectTool(page, "demolish");
  await clickMapTile(canvas, first);
  await openCommandDestination(page, "lines");
  await expect(page.getByText(/Missing Metro Station/)).toHaveCount(2);
  await expect(page.getByTestId("route-status-" + line.id)).toHaveText(
    "Broken",
  );

  // Top up the budget for the station rebuild; creating the Metro line no
  // longer spends METRO_COST, so only the two stations and track consumed the
  // starting budget.
  await debugSetBudget(page, 120_000);

  await selectBuildLeaf(page, "transit", "metroStation");
  await clickMapTile(canvas, first);
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-status-" + line.id)).toHaveText(
    "Running",
  );
});

test("starts a Metro service with Save & run and tunes its target headway", async ({
  page,
}) => {
  await createDefaultCity(page);
  await expect(page.getByTestId("game-shell")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  // Lay the same short connected track used by the Metro route flow.
  await selectBuildLeaf(page, "transit", "track");
  await dragMapTiles(page, canvas, { x: 8, y: 2 }, { x: 12, y: 2 });

  // Place stations at both ends of the track.
  await selectBuildLeaf(page, "transit", "metroStation");
  await clickMapTile(canvas, { x: 8, y: 2 });
  await clickMapTile(canvas, { x: 12, y: 2 });

  // Fund and start the Metro service from its new route draft.
  await debugSetBudget(page, 500_000);
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New metro line" }).click();
  await clickMapTile(canvas, { x: 8, y: 2 });
  await clickMapTile(canvas, { x: 12, y: 2 });
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await openCommandDestination(page, "lines");

  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.transit.metroLines)
    .not.toHaveLength(0);
  const lineId = (await runtimeSnapshot(page)).state.transit.metroLines.at(
    -1,
  )!.id;
  await expect(page.getByTestId(`route-name-${lineId}`)).toBeVisible();
  await expect
    .poll(async () => {
      const line = (await readRuntimeTransit(page)).metroLines.find(
        (candidate) => candidate.id === lineId,
      );
      return line?.vehicleIds.length ?? 0;
    })
    .toBeGreaterThan(0);
  const startedLine = (
    await runtimeSnapshot(page)
  ).state.transit.metroLines.find((line) => line.id === lineId);
  expect(startedLine?.vehicleIds.length).toBeGreaterThan(0);
  await expect(page.getByTestId(`route-status-${lineId}`)).toHaveText(
    "Running",
  );

  // Set a ladder target; the panel displays Rust's service metrics.
  const service = page.getByTestId(`route-service-${lineId}`);
  await page.getByTestId(`route-headway-decrease-${lineId}`).click();
  // The saved running line shows the actual target in its single editor and
  // the live interval, with separate Fleet/Recommended; setup deploy controls
  // stay absent.
  await expect(page.getByTestId(`route-headway-${lineId}`)).toHaveText(
    "1 h 30 min",
  );
  const updatedSnapshot = await runtimeSnapshot(page);
  const updatedLine = updatedSnapshot.state.transit.metroLines.find(
    (line) => line.id === lineId,
  );
  const updatedNominal =
    updatedLine?.serviceMetrics?.nominalHeadwaySeconds ?? null;
  if (updatedNominal === null) {
    throw new Error("Running Metro nominal headway is missing");
  }
  // The live interval mirrors the authoritative Rust nominal on the clock.
  await expect(
    service.getByText("Every").locator("xpath=following-sibling::span[1]"),
  ).toHaveText(formatClockDuration(updatedNominal));
  await expect(
    service
      .getByText("Recommended")
      .locator("xpath=following-sibling::span[1]"),
  ).toHaveText("1 train");
  const requiredFleet = updatedLine?.serviceMetrics?.requiredFleet;
  if (requiredFleet === null || requiredFleet === undefined) {
    throw new Error(
      "Rust required fleet is missing for the running Metro line",
    );
  }
  const vehicleIds = updatedLine?.vehicleIds ?? [];
  expect(vehicleIds.length).toBeGreaterThan(0);
  await expect(service.locator(".route-fleet-count")).toHaveText(
    new RegExp(`^${vehicleIds.length} train(s)?$`),
  );
  await expect(
    service
      .getByText("Recommended")
      .locator("xpath=following-sibling::span[1]"),
  ).toHaveText(new RegExp(`^${requiredFleet} trains?$`));
  await expect(service.getByText("Est. deploy cost")).toHaveCount(0);
  await expect(page.getByTestId(`route-headway-${lineId}`)).toBeVisible();
  await expect(
    page.getByTestId(`route-headway-decrease-${lineId}`),
  ).toBeVisible();
  await expect(page.getByTestId(`route-deploy-${lineId}`)).toHaveCount(0);

  // Resume the paused sim and confirm the clock advances.
  await page.getByRole("button", { name: "Resume" }).click();
  const timeReadout = page.getByTestId("topbar").locator(".readout", {
    hasText: "Time",
  });
  await expect
    .poll(
      async () =>
        (await timeReadout.locator(".readout-value").textContent())?.trim() ??
        "",
    )
    .toMatch(/^Day 1 (?!00:00$)\d{2}:\d{2}$/);
});

test("navigates from a selected stop to its serving line and back", async ({
  page,
}) => {
  await createDefaultCity(page);
  await expect(page.getByTestId("game-shell")).toBeVisible();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  // Road + three roadside bus stops, then one route serving them.
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 4 }, { x: 11, y: 4 });
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expectRoadsideStopAnchors(page, SIMPLE_ROUTE_STOPS);

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of SIMPLE_ROUTE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: /^Save & run/ }).click();

  // The Save dispatch is asynchronous; wait for the committed route and the
  // cleared draft before leaving geometry mode.
  await expect
    .poll(async () => {
      const snapshot = await runtimeSnapshot(page);
      return {
        routes: snapshot.state.transit.routes.length,
        draftClosed: snapshot.ui.routeDraft === null,
      };
    })
    .toEqual({ routes: 1, draftClosed: true });

  // Saving leaves the Lines panel open; close it so the serving-line chip
  // below has to reopen the dock from the stop inspector.
  await page.getByRole("button", { name: "Close Lines" }).click();
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await settleLayout(page);
  await selectTool(page, "select");
  await clickMapTile(canvas, SIMPLE_ROUTE_STOPS[0]);
  await expect(page.getByTestId("panel-inspect")).toBeVisible();
  await expect(page.getByTestId("panel-lines")).toHaveCount(0);

  const selected = await runtimeSnapshot(page);
  expect(selected.ui.selectedId).toBe(
    `${SIMPLE_ROUTE_STOPS[0].x},${SIMPLE_ROUTE_STOPS[0].y}`,
  );
  const stop = selected.state.transit.stops.find(
    (candidate) =>
      candidate.status === "present" &&
      candidate.position.x === SIMPLE_ROUTE_STOPS[0].x &&
      candidate.position.y === SIMPLE_ROUTE_STOPS[0].y,
  );
  if (stop === undefined || stop.platforms.length !== 1) {
    throw new Error("Selected stop is missing from the runtime snapshot");
  }
  const platformId = stop.platforms[0]!.id;
  const servingRoute = selected.state.transit.routes.find((route) =>
    route.stopIds.includes(stop.id),
  );
  if (servingRoute === undefined) {
    throw new Error("No committed route serves the selected stop");
  }

  // A one-platform stop shows the node queue once in the summary bar; the
  // per-platform head row (and its duplicate queue) is omitted.
  await expect(page.getByTestId(`platform-queue-${platformId}`)).toHaveCount(0);
  await expect(page.getByTestId("inspect-queue-text")).toHaveText(
    /^Queue \d+\/\d+$/,
  );
  // No simulation time has elapsed, so the serving line's wait row reads zero.
  await expect(page.getByTestId(`route-wait-${servingRoute.id}`)).toHaveText(
    "0 waiting · No current wait",
  );

  // The serving-line chip opens Lines on the same route with no draft.
  await page.getByTestId(`open-service-${servingRoute.id}`).click();
  await expect(page.getByTestId("panel-lines")).toBeVisible();
  await expect
    .poll(async () => {
      const ui = (await runtimeSnapshot(page)).ui;
      return {
        destination: ui.activeCommandDestination,
        selectedRouteId: ui.selectedRouteId,
        draftClosed: ui.routeDraft === null,
      };
    })
    .toEqual({
      destination: "lines",
      selectedRouteId: servingRoute.id,
      draftClosed: true,
    });
  await expect(
    page.getByRole("button", { name: `Select ${servingRoute.name}` }),
  ).toHaveAttribute("aria-pressed", "true");

  // Closing Lines returns to the same stop inspector.
  await page.getByRole("button", { name: "Close Lines" }).click();
  await expect(page.getByTestId("panel-inspect")).toBeVisible();
  const returned = await runtimeSnapshot(page);
  expect(returned.ui.selectedId).toBe(
    `${SIMPLE_ROUTE_STOPS[0].x},${SIMPLE_ROUTE_STOPS[0].y}`,
  );
  expect(returned.ui.selectedNodeKind).toBe("stop");
  expect(returned.ui.activeCommandDestination).toBeNull();
});

test("reroutes when possible, then preserves a dotted last-valid leg until repair", async ({
  page,
}) => {
  await createDefaultCity(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await seedRouteWithPrimaryAndAlternateRoad(page);
  await createDamageRoute(page);
  // Poll until the route is committed — Save dispatch is async.
  const before = await pollNewestBusRoute(page, (r) =>
    r.legs.every((leg) => leg.currentPath !== null),
  );

  await removeMapTile(page, canvas, PRIMARY_ROAD_TILE);
  // Poll until the route reroutes to a different path (not just still the
  // original — the remove dispatch and path re-evaluation are async).
  const rerouted = await pollNewestBusRoute(
    page,
    (r) =>
      r.pathBroken === false &&
      r.legs[0].currentPath !== null &&
      JSON.stringify(r.legs[0].currentPath) !==
        JSON.stringify(before.legs[0].currentPath),
  );
  expect(rerouted.pathBroken).toBe(false);
  expect(rerouted.legs[0].currentPath).not.toEqual(before.legs[0].currentPath);

  await removeMapTile(page, canvas, ALTERNATE_ROAD_TILE);
  // Poll until both roads are damaged and the route is broken with no path.
  const broken = await pollNewestBusRoute(
    page,
    (r) => r.pathBroken === true && r.legs[0].currentPath === null,
  );
  expect(broken.pathBroken).toBe(true);
  expect(broken.legs[0].currentPath).toBeNull();
  expect(broken.legs[0].lastValidPath).toEqual(rerouted.legs[0].lastValidPath);
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-status-" + broken.id)).toHaveText(
    "Broken",
  );
  // No service interval is derivable while broken: the card keeps the value
  // unavailable instead of showing the route's target as if achieved.
  await expect(
    page
      .getByTestId(`route-service-${broken.id}`)
      .getByText("Every")
      .locator("xpath=following-sibling::span[1]"),
  ).toHaveText("—");
  await rebuildRoadTile(page, canvas, ALTERNATE_ROAD_TILE);
  await openCommandDestination(page, "lines");
  // Restoring the alternate road leaves the already-running service in place.
  await expect(page.getByTestId("route-status-" + broken.id)).toHaveText(
    "Running",
  );
  // The restored running card shows the Rust nominal on the clock (D2),
  // read from the authoritative snapshot rather than a stale sim-minute
  // decimal; the nominal is stable once service resumes.
  const restoredSnapshot = await runtimeSnapshot(page);
  const restoredRoute = restoredSnapshot.state.transit.routes.find(
    (route) => route.id === broken.id,
  );
  const restoredNominal =
    restoredRoute?.serviceMetrics?.nominalHeadwaySeconds ?? null;
  if (restoredNominal === null) {
    throw new Error("Restored nominal headway is missing from the runtime");
  }
  await expect(
    page
      .getByTestId(`route-service-${broken.id}`)
      .getByText("Every")
      .locator("xpath=following-sibling::span[1]"),
  ).toHaveText(formatClockDuration(restoredNominal));
});

// Land stops beside the default Crossroads' built-in west arm: y=7 serves
// the westbound lane (y=8), y=10 the eastbound lane (y=9). x=14/15 are the
// one-way vertical lanes, so no stop is placed there. This shared fixture
// feeds the CP5 composition tests: running cards, a no-fleet warning card
// and long multi-waypoint drafts, all without building any road.
const ARM_FIXTURE_STOPS = [
  { x: 4, y: 7 },
  { x: 5, y: 7 },
  { x: 6, y: 7 },
  { x: 7, y: 7 },
  { x: 8, y: 7 },
  { x: 9, y: 7 },
  { x: 10, y: 7 },
  { x: 11, y: 7 },
  { x: 12, y: 7 },
  { x: 4, y: 10 },
  { x: 6, y: 10 },
  { x: 8, y: 10 },
  { x: 10, y: 10 },
  { x: 12, y: 10 },
  { x: 16, y: 10 },
  { x: 18, y: 10 },
] as const;

async function placeArmFixtureStops(
  page: import("@playwright/test").Page,
): Promise<void> {
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of ARM_FIXTURE_STOPS) {
    await clickMapTile(canvas, stop);
  }
}

async function waitForRouteCount(
  page: import("@playwright/test").Page,
  count: number,
): Promise<void> {
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.transit.routes.length)
    .toBe(count);
}

/** Save a two-stop Loop with its quoted fleet from a fresh bus draft. */
async function saveRunningLoop(
  page: import("@playwright/test").Page,
  stops: readonly (readonly [number, number])[],
  expectedRouteCount: number,
): Promise<void> {
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const [x, y] of stops) await clickMapTile(canvas, { x, y });
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Loop" }).check();
  await waitForRoutePreview(page, stops.length);
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await waitForRouteCount(page, expectedRouteCount);
}

/** Save a two-stop Loop without fleet by undercutting the Rust quote first,
 *  leaving a noFleet card whose affordability warning stays visible while
 *  the budget remains below the deployment estimate. */
async function saveNoFleetLoop(
  page: import("@playwright/test").Page,
  stops: readonly (readonly [number, number])[],
  expectedRouteCount: number,
): Promise<number> {
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const [x, y] of stops) await clickMapTile(canvas, { x, y });
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Loop" }).check();
  await waitForRoutePreview(page, stops.length);
  const quote = (await runtimeSnapshot(page)).ui.routeDraft?.preview
    ?.initialFleet?.cost;
  if (quote === undefined || quote <= 0) {
    throw new Error("Rust did not quote an initial fleet for the draft");
  }
  await debugSetBudget(page, quote - 1);
  await page.getByRole("button", { name: "Save without fleet" }).click();
  await waitForRouteCount(page, expectedRouteCount);
  return quote;
}

const everyValue = (page: import("@playwright/test").Page, routeId: string) =>
  page
    .getByTestId(`route-service-${routeId}`)
    .getByText("Every")
    .locator("xpath=following-sibling::span[1]");

/** Scroll a selector into view and measure it atomically in the page, so
 *  per-tick DOM rebuilds cannot race a cross-process locator re-query. */
async function measuredBox(
  page: import("@playwright/test").Page,
  selector: string,
): Promise<{ top: number; bottom: number }> {
  let box: { top: number; bottom: number } | null = null;
  await expect
    .poll(async () => {
      box = await page.evaluate((query) => {
        const element = document.querySelector(query);
        if (!(element instanceof HTMLElement)) return null;
        element.scrollIntoView({ block: "nearest" });
        const rect = element.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      }, selector);
      return box;
    })
    .not.toBeNull();
  return box!;
}

test("guides a one-stop draft to a priced run and guards blocked commands", async ({
  page,
}) => {
  await createDefaultCity(page, "Draft Guards");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of CROSSROADS_ARM_STOPS) {
    await clickMapTile(canvas, stop);
  }

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  const notice = page.getByTestId("route-draft-blocked-notice");
  await expect(notice).toHaveText("");

  // First stop: neutral progress guidance; the disabled Save references
  // that single explanation instead of repeating it in the footer.
  await clickMapTile(canvas, CROSSROADS_ARM_STOPS[0]);
  const neutralGuidance =
    "1 of 2 stops. Add one more stop and the route appears on the map.";
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    neutralGuidance,
  );
  const save = page.locator("button.route-save");
  await expect(save).toBeDisabled();
  await expect(save).toHaveAttribute(
    "aria-describedby",
    "route-preview-status",
  );
  await expect(page.getByText(neutralGuidance)).toHaveCount(1);

  // Undo removes the lone waypoint; redo restores it.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    "Add at least two waypoints.",
  );
  await page.getByRole("button", { name: "Redo" }).click();
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    neutralGuidance,
  );

  // Second stop: connected preview enables the priced Save & run.
  await clickMapTile(canvas, CROSSROADS_ARM_STOPS[1]);
  await waitForRoutePreview(page, 2);
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    "Connected",
  );
  const quote = (await runtimeSnapshot(page)).ui.routeDraft?.preview
    ?.initialFleet?.cost;
  expect(quote).toBeGreaterThan(0);
  await expect(save).toBeEnabled();
  await expect(save).toHaveText(`Save & run · ${formatBudget(quote!)}`);

  // A blocked command attempt with the dock open shows the live notice
  // without changing the draft.
  const build = page.getByTestId("command-destination-build");
  await expect(build).toHaveAttribute("aria-disabled", "true");
  await build.focus();
  await page.keyboard.press("Enter");
  await expect(notice).toHaveText(
    "Save or cancel this line before changing commands",
  );
  expect((await runtimeSnapshot(page)).ui.routeDraft?.waypointIds.length).toBe(
    2,
  );

  // Close Lines collapses the dock but keeps the draft; the blocked attempt
  // still surfaces while closed.
  await page.getByRole("button", { name: "Close Lines" }).click();
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  expect((await runtimeSnapshot(page)).ui.routeDraft).not.toBeNull();
  await build.focus();
  await page.keyboard.press("Enter");
  await expect(notice).toHaveText(
    "Save or cancel this line before changing commands",
  );

  // Reopening Lines restores the same draft and clears the stale notice.
  await openCommandDestination(page, "lines");
  await expect(
    page.getByRole("heading", { name: "New bus line" }),
  ).toBeVisible();
  await expect(notice).toHaveText("");
  await expect(page.getByTestId("route-waypoint-0")).toBeVisible();
  await expect(page.getByTestId("route-waypoint-1")).toBeVisible();

  // The preserved draft still saves and runs.
  await waitForRoutePreview(page, 2);
  await expect(save).toBeEnabled();
  await save.click();
  await waitForRouteCount(page, 1);
  await expect
    .poll(async () => (await runtimeSnapshot(page)).ui.routeDraft)
    .toBeNull();

  // Cancel from a fresh draft clears it without saving or mutating the map.
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  await clickMapTile(canvas, CROSSROADS_ARM_STOPS[0]);
  await expect(page.getByTestId("route-waypoint-0")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("route-draft")).toHaveCount(0);
  expect((await runtimeSnapshot(page)).ui.routeDraft).toBeNull();
  await waitForRouteCount(page, 1);
  const retainedStops = (
    await runtimeSnapshot(page)
  ).state.transit.stops.filter(
    (stop) =>
      stop.status === "present" &&
      CROSSROADS_ARM_STOPS.some(
        (fixture) =>
          fixture.x === stop.position.x && fixture.y === stop.position.y,
      ),
  );
  expect(retainedStops).toHaveLength(2);
});

test("steps a bus target to 1 h, persists it through save/reload, and shows the Rust nominal", async ({
  page,
}) => {
  await createDefaultCity(page, "Target Persistence");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();
  await selectBuildLeaf(page, "transit", "busStop");
  for (const stop of CROSSROADS_ARM_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of CROSSROADS_ARM_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await openCommandDestination(page, "lines");
  await page.getByRole("radio", { name: "Loop" }).check();
  await waitForRoutePreview(page, 2);
  await page.getByRole("button", { name: /^Save & run/ }).click();
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-name-route-001")).toBeVisible();
  await expect
    .poll(
      async () =>
        (await readRuntimeTransit(page)).routes.find(
          (route) => route.id === "route-001",
        )?.vehicleIds.length ?? 0,
    )
    .toBeGreaterThan(0);
  await expect(page.getByTestId("route-status-route-001")).toHaveText(
    "Running",
  );

  const route001 = async () => {
    const route = (await runtimeSnapshot(page)).state.transit.routes.find(
      (candidate) => candidate.id === "route-001",
    );
    if (route === undefined) throw new Error("route-001 is missing");
    return route;
  };
  const targetSeconds = async () => (await route001()).targetHeadwaySeconds;

  // The default target is 2 h; stepping down once lands on 90 game minutes.
  expect(await targetSeconds()).toBe(100);
  await expect(page.getByTestId("route-headway-route-001")).toHaveText("2 h");
  await page.getByTestId("route-headway-decrease-route-001").click();
  await expect.poll(targetSeconds).toBe(75);

  // Retarget to 1 h (50 sim seconds) and verify no fleet was purchased for
  // it: the deployed count and the budget are untouched by retargeting.
  const settled = await route001();
  const deployedFleet = settled.vehicleIds.length;
  const settledBudget = (await runtimeSnapshot(page)).state.budget;
  expect(deployedFleet).toBeGreaterThan(0);
  await page.getByTestId("route-headway-decrease-route-001").click();
  await expect.poll(targetSeconds).toBe(50);
  await expect(page.getByTestId("route-headway-route-001")).toHaveText("1 h");
  expect((await route001()).vehicleIds.length).toBe(deployedFleet);
  expect((await runtimeSnapshot(page)).state.budget).toBe(settledBudget);

  // Mismatched target/nominal case: the fleet cannot meet the shortened
  // target, so Every must show the formatted Rust nominal — not the target.
  const nominalAtTarget = (await route001()).serviceMetrics
    ?.nominalHeadwaySeconds;
  if (nominalAtTarget === null || nominalAtTarget === undefined) {
    throw new Error("Rust nominal headway is missing after retargeting");
  }
  expect(nominalAtTarget).not.toBe(50);
  await expect(everyValue(page, "route-001")).toHaveText(
    formatClockDuration(nominalAtTarget),
  );

  // Ladder floor: 30 game minutes is the last entry; the stepper disables
  // instead of offering a raw input.
  await page.getByTestId("route-headway-decrease-route-001").click();
  await expect.poll(targetSeconds).toBe(25);
  await expect(
    page.getByTestId("route-headway-decrease-route-001"),
  ).toBeDisabled();
  await expect(page.getByTestId("route-headway-route-001")).toHaveText(
    "30 min",
  );
  await page.getByTestId("route-headway-increase-route-001").click();
  await expect.poll(targetSeconds).toBe(50);

  // Ladder ceiling: 12 game hours disables the increase stepper.
  for (const step of [75, 100, 150, 200, 300, 600]) {
    await page.getByTestId("route-headway-increase-route-001").click();
    await expect.poll(targetSeconds).toBe(step);
  }
  await expect(
    page.getByTestId("route-headway-increase-route-001"),
  ).toBeDisabled();
  await expect(page.getByTestId("route-headway-route-001")).toHaveText("12 h");
  for (const step of [300, 200, 150, 100, 75, 50]) {
    await page.getByTestId("route-headway-decrease-route-001").click();
    await expect.poll(targetSeconds).toBe(step);
  }
  await expect(page.getByTestId("route-headway-route-001")).toHaveText("1 h");

  // No free-form target input exists anywhere on the Lines panel.
  await expect(page.getByTestId("panel-lines").locator("input")).toHaveCount(0);

  // Paused cards map the interval explicitly instead of implying service.
  await page.getByTestId("route-toggle-route-001").click();
  await expect(page.getByTestId("route-status-route-001")).toHaveText("Paused");
  await expect(everyValue(page, "route-001")).toHaveText("Paused");
  await page.getByTestId("route-toggle-route-001").click();
  await expect(page.getByTestId("route-status-route-001")).toHaveText(
    "Running",
  );

  // Save through the real IndexedDB store, reload, and confirm the 1 h
  // target and the Rust nominal interval survive the roundtrip.
  await openCommandDestination(page, "city");
  await page
    .getByTestId("panel-city")
    .getByRole("button", { name: "Save Now" })
    .click();
  await expect(page.getByTestId("topbar-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await page.reload();
  await page
    .getByRole("button", { name: "Continue Target Persistence" })
    .click();
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Target Persistence",
  );
  await expect
    .poll(async () => (await route001()).targetHeadwaySeconds)
    .toBe(50);
  await expect
    .poll(async () => (await route001()).serviceMetrics?.nominalHeadwaySeconds)
    .toEqual(nominalAtTarget);
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-headway-route-001")).toHaveText("1 h");
  await expect(everyValue(page, "route-001")).toHaveText(
    formatClockDuration(nominalAtTarget),
  );
});

test("keeps an incomplete metro draft neutral and names a real disconnected leg", async ({
  page,
}) => {
  await createDefaultCity(page, "Metro Drafts");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toBeVisible();

  // Two separate, mutually unreachable track segments, each with stations
  // at both ends.
  await selectBuildLeaf(page, "transit", "track");
  await dragMapTiles(page, canvas, { x: 8, y: 2 }, { x: 10, y: 2 });
  await dragMapTiles(page, canvas, { x: 8, y: 6 }, { x: 10, y: 6 });
  await selectBuildLeaf(page, "transit", "metroStation");
  for (const station of [
    { x: 8, y: 2 },
    { x: 10, y: 2 },
    { x: 8, y: 6 },
    { x: 10, y: 6 },
  ]) {
    await clickMapTile(canvas, station);
  }

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New metro line" }).click();
  const save = page.locator("button.route-save");

  // One station: neutral progress guidance; the disabled Save references
  // that single explanation instead of repeating it in the footer.
  await clickMapTile(canvas, { x: 8, y: 2 });
  const neutralGuidance =
    "1 of 2 stations. Add one more station and the route appears on the map.";
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    neutralGuidance,
  );
  await expect(save).toBeDisabled();
  await expect(save).toHaveAttribute(
    "aria-describedby",
    "route-preview-status",
  );
  await expect(page.getByText(neutralGuidance)).toHaveCount(1);

  // A second station on the other, unconnected segment is a real
  // disconnected leg: the preview names it as a failure instead of neutral
  // progress, and Save stays disabled.
  await clickMapTile(canvas, { x: 8, y: 6 });
  await waitForRoutePreview(page, 2);
  await expect(page.getByTestId("route-preview-status")).toHaveText(
    /cannot connect/,
  );
  await expect(page.getByTestId("route-preview-failures")).toBeVisible();
  await expect(page.locator(".route-failure")).not.toHaveCount(0);
  await expect(save).toBeDisabled();

  // Cancel clears the failed draft without touching the map.
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("route-draft")).toHaveCount(0);
  expect((await runtimeSnapshot(page)).ui.routeDraft).toBeNull();
  await expect
    .poll(async () => (await runtimeSnapshot(page)).state.transit.metroLines)
    .toHaveLength(0);
  const retainedStations = (
    await runtimeSnapshot(page)
  ).state.transit.stations.filter((station) => station.status === "present");
  expect(retainedStations).toHaveLength(4);
});

test("keeps three mixed cards and the pinned draft footer inside the dock at 1440×900", async ({
  page,
}) => {
  // Three saves plus a 16-waypoint draft exceed the 30s default.
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "Dock Composition");
  await placeArmFixtureStops(page);

  // Two ordinary running cards and one no-fleet warning card.
  await saveRunningLoop(
    page,
    [
      [ARM_FIXTURE_STOPS[0].x, ARM_FIXTURE_STOPS[0].y],
      [ARM_FIXTURE_STOPS[9].x, ARM_FIXTURE_STOPS[9].y],
    ],
    1,
  );
  await saveRunningLoop(
    page,
    [
      [ARM_FIXTURE_STOPS[3].x, ARM_FIXTURE_STOPS[3].y],
      [ARM_FIXTURE_STOPS[11].x, ARM_FIXTURE_STOPS[11].y],
    ],
    2,
  );
  await saveNoFleetLoop(
    page,
    [
      [ARM_FIXTURE_STOPS[7].x, ARM_FIXTURE_STOPS[7].y],
      [ARM_FIXTURE_STOPS[13].x, ARM_FIXTURE_STOPS[13].y],
    ],
    3,
  );
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-status-route-001")).toHaveText(
    "Running",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("route-status-route-002")).toHaveText(
    "Running",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("route-status-route-003")).toHaveText(
    "No fleet",
  );
  await expect(page.getByTestId("route-deploy-route-003")).toBeDisabled();
  // The no-fleet card raises the shared shortfall card; its body is the
  // Deploy button's described-by target and quotes the live balance.
  await expect(page.locator("#route-deploy-shortfall-route-003")).toContainText(
    /you have \$[\d,]+/,
  );
  // The noFleet card never invents an interval.
  await expect(everyValue(page, "route-003")).toHaveText("No service yet");

  // Three ordinary mixed cards fit the dock body without list scrolling.
  const dock = page.getByTestId("workspace-dock");
  const dockBox = (await dock.boundingBox())!;
  const panel = page.getByTestId("command-panel");
  const listBody = panel.locator(".command-panel__body");
  const listFit = await listBody.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(listFit.scrollHeight).toBeLessThanOrEqual(listFit.clientHeight + 1);
  await assertCompositionFits(page, [
    { selector: "[data-testid='lines-list']", count: 1 },
    { selector: "[data-testid^='route-item-']", count: 3 },
    { selector: "button[data-testid^='route-name-']", count: 3 },
    { selector: "[data-testid^='route-status-']", count: 3 },
    { selector: "[data-testid^='route-service-']", count: 3 },
    { selector: "[data-testid^='route-headway-decrease-']", count: 3 },
    { selector: "[data-testid^='route-headway-increase-']", count: 3 },
    { selector: "[id^='route-deploy-shortfall-']", count: 1 },
  ]);
  // Card floors: name chips 13px text, steppers 26×26, cards inside the dock.
  const cardFloors = await page.evaluate(() => {
    const nameFonts = [
      ...document.querySelectorAll("button[data-testid^='route-name-']"),
    ].map((element) =>
      Number.parseFloat(window.getComputedStyle(element).fontSize),
    );
    const stepperBoxes = [
      ...document.querySelectorAll(
        "[data-testid^='route-headway-decrease-'],[data-testid^='route-headway-increase-']",
      ),
    ].map((element) => {
      const box = element.getBoundingClientRect();
      return { width: box.width, height: box.height };
    });
    const cardBoxes = [
      ...document.querySelectorAll("[data-testid^='route-item-']"),
    ].map((element) => element.getBoundingClientRect());
    return { nameFonts, stepperBoxes, cardBoxes };
  });
  expect(Math.min(...cardFloors.nameFonts)).toBeGreaterThanOrEqual(13);
  for (const box of cardFloors.stepperBoxes) {
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(26);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(26);
  }
  for (const box of cardFloors.cardBoxes) {
    expect(box.top).toBeGreaterThanOrEqual(dockBox.y);
    expect(box.bottom).toBeLessThanOrEqual(dockBox.y + dockBox.height);
  }

  // Worst case: stepping the no-fleet card's Target to a long interval
  // wraps its split row (~21px taller). The three mixed cards must still
  // fit the dock body without list scrolling — the card's tightened
  // vertical rhythm absorbs the wrap, and this state cannot regress
  // silently (L8).
  await page.getByTestId("route-headway-decrease-route-003").click();
  await expect(page.getByTestId("route-headway-route-003")).toHaveText(
    "1 h 30 min",
    { timeout: 15_000 },
  );
  const noFleetDrop = await page.evaluate(() => {
    const row = document.querySelector(
      "[data-testid='route-service-route-003'] .route-service-row--split",
    );
    const every = row?.querySelector(".route-every-value") ?? null;
    const target = row?.querySelector(".route-service-target") ?? null;
    if (row === null || every === null || target === null) {
      throw new Error("no-fleet split row pieces missing for wrap check");
    }
    return (
      target.getBoundingClientRect().top - every.getBoundingClientRect().top
    );
  });
  expect(
    noFleetDrop,
    "no-fleet Target group wraps below the Every value",
  ).toBeGreaterThan(10);
  const wrappedFit = await listBody.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(
    wrappedFit.scrollHeight,
    "three mixed cards still fit the dock with a wrapped split row",
  ).toBeLessThanOrEqual(wrappedFit.clientHeight + 1);

  // Draft composition at the same size: a connected two-stop draft keeps
  // every required control visible, unclipped and on the size floors.
  await page.getByRole("button", { name: "New bus line" }).click();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  const save = page.locator("button.route-save");
  const disabledSaveHeight = await save.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  await clickMapTile(canvas, ARM_FIXTURE_STOPS[1]);
  await clickMapTile(canvas, ARM_FIXTURE_STOPS[10]);
  await waitForRoutePreview(page, 2);
  await expect(save).toBeEnabled();
  const enabledSaveHeight = await save.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  expect(enabledSaveHeight).toBe(disabledSaveHeight);
  await assertCompositionFits(page, [
    { selector: "[data-testid='route-draft']", count: 1 },
    { selector: "[data-testid='route-waypoint-0']", count: 1 },
    { selector: "[data-testid='route-waypoint-1']", count: 1 },
    { selector: "[data-testid^='route-waypoint-move-up-']", count: 2 },
    { selector: "[data-testid^='route-waypoint-move-down-']", count: 2 },
    { selector: "[data-testid^='route-waypoint-remove-']", count: 2 },
    { selector: ".route-draft-toolbar button", count: 6 },
    { selector: "[data-testid='route-preview-status']", count: 1 },
    { selector: "[data-testid='route-after-save']", count: 1 },
    { selector: "[data-testid='route-editor-footer']", count: 1 },
  ]);
  const draftFloors = await page.evaluate(() => {
    const fonts = [...document.querySelectorAll(".route-waypoint-row")].map(
      (element) => Number.parseFloat(window.getComputedStyle(element).fontSize),
    );
    const boxes = [
      ...document.querySelectorAll(
        "[data-testid^='route-waypoint-move-up-'],[data-testid^='route-waypoint-move-down-'],[data-testid^='route-waypoint-remove-'],.route-draft-toolbar button",
      ),
    ].map((element) => {
      const box = element.getBoundingClientRect();
      return { width: box.width, height: box.height };
    });
    return { fonts, boxes };
  });
  expect(Math.min(...draftFloors.fonts)).toBeGreaterThanOrEqual(13);
  for (const box of draftFloors.boxes) {
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(26);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(26);
  }
  // All six drafting tools share one row (CP3's rule, re-checked in
  // composition).
  const toolTops = await page
    .getByRole("group", { name: "Route drafting tools" })
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
    );
  expect(toolTops).toHaveLength(6);
  expect(new Set(toolTops).size).toBe(1);

  // The Save/Cancel footer lives outside the scroll body and stays pinned
  // at the dock bottom while a long draft scrolls inside the body.
  const footer = page.getByTestId("route-editor-footer");
  const body = panel.locator(".command-panel__body");
  const footerWrapper = panel.locator(".command-panel__footer");
  expect(
    await footer.evaluate(
      (element) => element.closest(".command-panel__body") === null,
    ),
  ).toBe(true);
  const panelBox = (await panel.boundingBox())!;
  const footerBefore = (await footerWrapper.boundingBox())!;
  // The 1px panel border may sit between the wrapper and the border-box edge.
  expect(
    panelBox.y + panelBox.height - (footerBefore.y + footerBefore.height),
  ).toBeLessThanOrEqual(2);
  for (const [index, stop] of ARM_FIXTURE_STOPS.entries()) {
    if (index === 1 || index === 10) continue; // already in the draft
    await clickMapTile(canvas, stop);
  }
  await waitForRoutePreview(page, ARM_FIXTURE_STOPS.length);
  const bodyFit = await body.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(bodyFit.scrollHeight).toBeGreaterThan(bodyFit.clientHeight);
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await body.evaluate((element) => element.scrollTop)).toBeGreaterThan(
    0,
  );
  const footerAfter = (await footerWrapper.boundingBox())!;
  expect(Math.abs(footerAfter.y - footerBefore.y)).toBeLessThanOrEqual(1);
  const lastWaypointInDock = await measuredBox(
    page,
    `[data-testid='route-waypoint-${ARM_FIXTURE_STOPS.length - 1}']`,
  );
  expect(lastWaypointInDock.top).toBeGreaterThanOrEqual(dockBox.y);
  expect(lastWaypointInDock.bottom).toBeLessThanOrEqual(
    dockBox.y + dockBox.height,
  );
});

test("keeps overflowing Lines content scrolling internally at 1280×720", async ({
  page,
}) => {
  // Four saves plus a 16-waypoint draft exceed the 30s default.
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await createDefaultCity(page, "Dock Scroll");
  await placeArmFixtureStops(page);

  // Three running cards plus a no-fleet warning card overflow the dock body
  // at this height; the list must scroll internally, never the document.
  await saveRunningLoop(
    page,
    [
      [ARM_FIXTURE_STOPS[0].x, ARM_FIXTURE_STOPS[0].y],
      [ARM_FIXTURE_STOPS[9].x, ARM_FIXTURE_STOPS[9].y],
    ],
    1,
  );
  await saveRunningLoop(
    page,
    [
      [ARM_FIXTURE_STOPS[3].x, ARM_FIXTURE_STOPS[3].y],
      [ARM_FIXTURE_STOPS[11].x, ARM_FIXTURE_STOPS[11].y],
    ],
    2,
  );
  await saveRunningLoop(
    page,
    [
      [ARM_FIXTURE_STOPS[6].x, ARM_FIXTURE_STOPS[6].y],
      [ARM_FIXTURE_STOPS[12].x, ARM_FIXTURE_STOPS[12].y],
    ],
    3,
  );
  await saveNoFleetLoop(
    page,
    [
      [ARM_FIXTURE_STOPS[7].x, ARM_FIXTURE_STOPS[7].y],
      [ARM_FIXTURE_STOPS[13].x, ARM_FIXTURE_STOPS[13].y],
    ],
    4,
  );
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-status-route-004")).toHaveText(
    "No fleet",
  );

  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return {
      horizontal: root.scrollWidth > root.clientWidth,
      vertical: root.scrollHeight > root.clientHeight,
    };
  });
  expect(overflow.horizontal).toBe(false);
  expect(overflow.vertical).toBe(false);
  const dock = page.getByTestId("workspace-dock");
  const dockBox = (await dock.boundingBox())!;
  // The dock body is the internal scroller (the cityLibraryOverflow rule):
  // overflowing card content scrolls there, never the document.
  const listBody = page
    .getByTestId("command-panel")
    .locator(".command-panel__body");
  expect(
    await listBody.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);

  // The fleet readout and its ± stepper stay one group at this width: the
  // count never spills into a button, and both stepper controls hold the
  // 26×26 floor on every card.
  const fleetLayout = await page.evaluate(() =>
    [...document.querySelectorAll("[data-testid^='route-service-']")].map(
      (service) => {
        const box = (element: Element | null) => {
          if (!element) throw new Error("fleet stepper element missing");
          const rect = element.getBoundingClientRect();
          return {
            left: rect.left,
            right: rect.right,
            width: rect.width,
            height: rect.height,
          };
        };
        return {
          retire: box(
            service.querySelector("[data-testid^='route-retire-vehicle-']"),
          ),
          count: box(service.querySelector(".route-fleet-count")),
          add: box(
            service.querySelector("[data-testid^='route-add-vehicle-']"),
          ),
        };
      },
    ),
  );
  expect(fleetLayout).toHaveLength(4);
  for (const { retire, count, add } of fleetLayout) {
    expect(retire.right).toBeLessThanOrEqual(count.left + 0.5);
    expect(count.right).toBeLessThanOrEqual(add.left + 0.5);
    for (const button of [retire, add]) {
      expect(Math.round(button.width)).toBeGreaterThanOrEqual(26);
      expect(Math.round(button.height)).toBeGreaterThanOrEqual(26);
    }
  }

  // Scrolling the list brings the last card — and its working stepper —
  // into view inside the dock, and the control stays operable.
  const lastCardBox = await measuredBox(
    page,
    "[data-testid='route-item-route-004']",
  );
  expect(lastCardBox.top).toBeGreaterThanOrEqual(dockBox.y);
  expect(lastCardBox.bottom).toBeLessThanOrEqual(dockBox.y + dockBox.height);
  await page.getByTestId("route-headway-decrease-route-004").click();
  await expect(page.getByTestId("route-headway-route-004")).toHaveText(
    "1 h 30 min",
  );

  // The draft footer is reachable at this size too, and a long draft scrolls
  // inside the body while the footer stays pinned at the dock bottom.
  await page.getByRole("button", { name: "New bus line" }).click();
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  for (const stop of ARM_FIXTURE_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await waitForRoutePreview(page, ARM_FIXTURE_STOPS.length);
  const panel = page.getByTestId("command-panel");
  const body = panel.locator(".command-panel__body");
  const bodyFit = await body.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(bodyFit.scrollHeight).toBeGreaterThan(bodyFit.clientHeight);
  const footerSelector = "[data-testid='route-editor-footer']";
  const footerBox = await measuredBox(page, footerSelector);
  expect(footerBox.bottom).toBeLessThanOrEqual(720);
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const footerAfterScroll = await measuredBox(page, footerSelector);
  expect(Math.abs(footerAfterScroll.top - footerBox.top)).toBeLessThanOrEqual(
    1,
  );
  const lastWaypointBox = await measuredBox(
    page,
    `[data-testid='route-waypoint-${ARM_FIXTURE_STOPS.length - 1}']`,
  );
  expect(lastWaypointBox.top).toBeGreaterThanOrEqual(dockBox.y);
  expect(lastWaypointBox.bottom).toBeLessThanOrEqual(
    dockBox.y + dockBox.height,
  );
  // The reached control is exercisable: removing the last waypoint works.
  await page
    .getByTestId(`route-waypoint-remove-${ARM_FIXTURE_STOPS.length - 1}`)
    .click();
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).ui.routeDraft?.waypointIds.length ?? -1,
    )
    .toBe(ARM_FIXTURE_STOPS.length - 1);
});

test("keeps Lines dock spacing and single-line service values at 1024×768", async ({
  page,
}) => {
  // One stop placement pass plus a single save stays inside the default.
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  await createDefaultCity(page, "Lines Dock Fit");
  await placeArmFixtureStops(page);
  // The longest arm loop: the avenue round trip over one bus, with a wait at
  // the lights each way and a stand at both stops, reads "1 h 11 min" on the
  // game clock.
  await saveRunningLoop(
    page,
    [
      [ARM_FIXTURE_STOPS[0].x, ARM_FIXTURE_STOPS[0].y],
      [ARM_FIXTURE_STOPS[15].x, ARM_FIXTURE_STOPS[15].y],
    ],
    1,
  );
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-status-route-001")).toHaveText(
    "Running",
    { timeout: 15_000 },
  );
  // Pin the stress strings so the text-range measurement below is proven
  // on the values that actually squeeze the row (the commandShelf price-pin
  // pattern).
  await expect(everyValue(page, "route-001")).toHaveText("1 h 11 min");
  await expect(page.getByTestId("route-headway-route-001")).toHaveText("2 h");
  // Interval text depends on the bundled fonts; wait for the font set so
  // the measurements are not taken mid-swap.
  await page.evaluate(() => document.fonts.ready.then(() => null));

  // Every and Target values hold one line inside the split row: element
  // client rects cannot see flex-item wrapping, so measure the text
  // ranges and their containment like the Build meta check.
  const splitRow = ".route-service-row--split";
  const serviceRow = "[data-testid='route-service-route-001']";
  for (const [label, locator] of [
    ["Every", everyValue(page, "route-001")],
    ["Target", page.getByTestId("route-headway-route-001")],
  ] as const) {
    const measured = await locator.evaluate(measureTextLine, splitRow);
    expect(measured.singleLine, `${label} value stays on one line`).toBe(true);
    expect(
      measured.textBox.left,
      `${label} glyphs stay inside the row's left edge`,
    ).toBeGreaterThanOrEqual(measured.contentBox.left - 1);
    expect(
      measured.textBox.right,
      `${label} glyphs stay inside the row's right edge`,
    ).toBeLessThanOrEqual(measured.contentBox.right + 1);
    expect(
      measured.clippedBy,
      `${label} glyphs are not clipped by an ancestor`,
    ).toBeNull();
  }

  // The line count keeps its ~10px air under the create buttons (L8).
  const countGap = await page.evaluate(() => {
    const create = document.querySelector(".lines-create");
    const count = document.querySelector(".lines-count");
    if (create === null || count === null) {
      throw new Error("lines-create/lines-count missing from the dock");
    }
    return (
      count.getBoundingClientRect().top - create.getBoundingClientRect().bottom
    );
  });
  expect(
    countGap,
    "line count sits under the create buttons",
  ).toBeGreaterThanOrEqual(8);

  // The target stepper (− value +) shares one line box and its text stays
  // inside the split row — text ranges, not element boxes (a wrapped
  // control can remain inside an expanded row).
  const stepperRow = page.locator(`${serviceRow} .route-service-row--split`);
  const stepperGroup = await stepperRow.evaluate(measureTextLineGroup, [
    "[data-testid='route-headway-decrease-route-001']",
    "[data-testid='route-headway-route-001']",
    "[data-testid='route-headway-increase-route-001']",
  ]);
  expectStepperTextLinesInsideRow(stepperGroup, [
    "headway decrease",
    "headway value",
    "headway increase",
  ]);

  // The squeeze budget cannot hold the longest combination at this dock:
  // "1 h 11 min" Every beside a stepped-down "1 h 30 min" Target still needs
  // more than the 242px split row once labels, values, 26px steppers and
  // gaps are counted, so the whole Target group wraps to a second line:
  // both values stay whole and every control stays inside the row
  // (L8, D5).
  await page.getByTestId("route-headway-decrease-route-001").click();
  await expect(page.getByTestId("route-headway-route-001")).toHaveText(
    "1 h 30 min",
    { timeout: 15_000 },
  );
  await expect(everyValue(page, "route-001")).toHaveText("1 h 11 min");
  for (const [label, locator] of [
    ["Every", everyValue(page, "route-001")],
    ["Target", page.getByTestId("route-headway-route-001")],
  ] as const) {
    const measured = await locator.evaluate(measureTextLine, splitRow);
    expect(measured.singleLine, `${label} value stays on one line`).toBe(true);
    expect(
      measured.textBox.left,
      `${label} glyphs stay inside the row's left edge`,
    ).toBeGreaterThanOrEqual(measured.contentBox.left - 1);
    expect(
      measured.textBox.right,
      `${label} glyphs stay inside the row's right edge`,
    ).toBeLessThanOrEqual(measured.contentBox.right + 1);
    expect(
      measured.clippedBy,
      `${label} glyphs are not clipped by an ancestor`,
    ).toBeNull();
  }
  const longTargetGroup = await stepperRow.evaluate(measureTextLineGroup, [
    "[data-testid='route-headway-decrease-route-001']",
    "[data-testid='route-headway-route-001']",
    "[data-testid='route-headway-increase-route-001']",
  ]);
  expectStepperTextLinesInsideRow(longTargetGroup, [
    "long-target headway decrease",
    "long-target headway value",
    "long-target headway increase",
  ]);
  // Prove the adaptation engaged: the Target group sits on the row's
  // second line, below the Every value — not squeezed onto one.
  const targetDrop = await page.evaluate(() => {
    const row = document.querySelector(
      "[data-testid='route-service-route-001'] .route-service-row--split",
    );
    const every = row?.querySelector(".route-every-value") ?? null;
    const target = row?.querySelector(".route-service-target") ?? null;
    if (row === null || every === null || target === null) {
      throw new Error("split row pieces missing for wrap check");
    }
    return (
      target.getBoundingClientRect().top - every.getBoundingClientRect().top
    );
  });
  expect(
    targetDrop,
    "Target group wraps below the Every value at the long interval",
  ).toBeGreaterThan(10);

  // The no-fleet card's "No service yet" is not an interval: it is wider
  // than the space left of the Target stepper at this dock, so the same
  // whole-group wrap drops the stepper to a second line — the nowrap-only
  // version pushed "+" ~19px out (L8).
  await saveNoFleetLoop(
    page,
    [
      [ARM_FIXTURE_STOPS[0].x, ARM_FIXTURE_STOPS[0].y],
      [ARM_FIXTURE_STOPS[9].x, ARM_FIXTURE_STOPS[9].y],
    ],
    2,
  );
  await openCommandDestination(page, "lines");
  await expect(page.getByTestId("route-status-route-002")).toHaveText(
    "No fleet",
    { timeout: 15_000 },
  );

  // The Every readout itself stays whole on the wrapped row's first
  // line: single-line text inside the row with no clipping ancestor —
  // no ellipsis, running and status values are never truncated (L8).
  const noFleetEvery = everyValue(page, "route-002");
  await expect(noFleetEvery).toHaveText("No service yet");
  const noFleetEveryMeasure = await noFleetEvery.evaluate(
    measureTextLine,
    ".route-service-row--split",
  );
  expect(
    noFleetEveryMeasure.singleLine,
    "no-fleet Every value stays on one line",
  ).toBe(true);
  expect(
    noFleetEveryMeasure.textBox.left,
    "no-fleet Every glyphs stay inside the row's left edge",
  ).toBeGreaterThanOrEqual(noFleetEveryMeasure.contentBox.left - 1);
  expect(
    noFleetEveryMeasure.textBox.right,
    "no-fleet Every glyphs stay inside the row's right edge",
  ).toBeLessThanOrEqual(noFleetEveryMeasure.contentBox.right + 1);
  expect(
    noFleetEveryMeasure.elementBox.left,
    "no-fleet Every element stays inside the row's left edge",
  ).toBeGreaterThanOrEqual(noFleetEveryMeasure.contentBox.left - 1);
  expect(
    noFleetEveryMeasure.elementBox.right,
    "no-fleet Every element stays inside the row's right edge",
  ).toBeLessThanOrEqual(noFleetEveryMeasure.contentBox.right + 1);
  expect(
    noFleetEveryMeasure.clippedBy,
    "no-fleet Every glyphs are not clipped by an ancestor",
  ).toBeNull();

  const noFleetRow = page.locator(
    "[data-testid='route-service-route-002'] .route-service-row--split",
  );
  const noFleetGroup = await noFleetRow.evaluate(measureTextLineGroup, [
    "[data-testid='route-headway-decrease-route-002']",
    "[data-testid='route-headway-route-002']",
    "[data-testid='route-headway-increase-route-002']",
  ]);
  expectStepperTextLinesInsideRow(noFleetGroup, [
    "no-fleet headway decrease",
    "no-fleet headway value",
    "no-fleet headway increase",
  ]);
  // "No service yet" cannot share the row with the stepper at this dock,
  // so the Target group must have wrapped below the Every value.
  const noFleetDrop = await page.evaluate(() => {
    const row = document.querySelector(
      "[data-testid='route-service-route-002'] .route-service-row--split",
    );
    const every = row?.querySelector(".route-every-value") ?? null;
    const target = row?.querySelector(".route-service-target") ?? null;
    if (row === null || every === null || target === null) {
      throw new Error("no-fleet split row pieces missing for wrap check");
    }
    return (
      target.getBoundingClientRect().top - every.getBoundingClientRect().top
    );
  });
  expect(
    noFleetDrop,
    "no-fleet Target group wraps below the Every value",
  ).toBeGreaterThan(10);
});
