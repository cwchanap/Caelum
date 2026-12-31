import { expect, test, type Locator, type Page } from "@playwright/test";
import { GAME_DAY_SECONDS } from "../../src/format";
import {
  clickMapTile,
  createDefaultCity,
  openCommandDestination,
  runtimeSnapshot,
  selectBuildLeaf,
  settleLayout,
} from "./helpers";

// The 11-stop West End chapter loop from the plan: Davie, Burrard, Robson and
// Denman each get one roadside stop, so one bus line serves all three goal
// streets. Each coordinate is a block tile next to the named street.
const LOOP_STOPS = [
  { x: 6, y: 26 },
  { x: 17, y: 26 },
  { x: 28, y: 26 },
  { x: 41, y: 26 },
  { x: 53, y: 20 },
  { x: 53, y: 11 },
  { x: 50, y: 2 },
  { x: 34, y: 2 },
  { x: 17, y: 2 },
  { x: 3, y: 11 },
  { x: 3, y: 20 },
] as const;

const GROWTH_INTERVAL_SECONDS = GAME_DAY_SECONDS / 4;
// Mirrors CHAPTER_MUSIC_STORAGE_KEY in src/audio/chapterMusic.ts; importing
// that module would pull the WAV asset into Playwright's Node loader.
const CHAPTER_MUSIC_STORAGE_KEY = "caelum.chapterMusicEnabled";

interface ChapterGoalFacts {
  kind: string;
  met: boolean;
  value: number;
  target: number;
}

interface ChapterFacts {
  time: number;
  day: number;
  paused: boolean;
  budget: number;
  populationCount: number;
  chapter: {
    id: string;
    finished: boolean;
    growthWaitingForJobs: boolean;
    goals: ChapterGoalFacts[];
  } | null;
  routeId: string | null;
  vehicleCount: number;
  activeCityId: string | null;
  activeCityName: string | null;
  activeCityChapter: { id: string; finished: boolean } | null;
}

async function chapterFacts(page: Page): Promise<ChapterFacts> {
  return page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime?: {
          getSnapshot: () => {
            state: {
              time: number;
              day: number;
              paused: boolean;
              budget: number;
              populationCount: number;
              chapter: {
                id: string;
                finished: boolean;
                growthWaitingForJobs: boolean;
                goals: {
                  kind: string;
                  met: boolean;
                  value: number;
                  target: number;
                }[];
              } | null;
              transit: {
                routes: { id: string; vehicleIds: string[] }[];
              };
            };
            persistence: {
              activeCity: {
                id: string;
                name: string;
                chapter: { id: string; finished: boolean } | null;
              } | null;
            };
          };
        };
      }
    ).__caelumRuntime;
    if (!runtime) {
      throw new Error("window.__caelumRuntime is unavailable");
    }
    const snapshot = runtime.getSnapshot();
    const state = snapshot.state;
    const route = state.transit.routes.at(-1);
    const activeCity = snapshot.persistence.activeCity;
    return {
      time: state.time,
      day: state.day,
      paused: state.paused,
      budget: state.budget,
      populationCount: state.populationCount,
      chapter: state.chapter,
      routeId: route?.id ?? null,
      vehicleCount: state.transit.routes.reduce(
        (total, candidate) => total + candidate.vehicleIds.length,
        0,
      ),
      activeCityId: activeCity?.id ?? null,
      activeCityName: activeCity?.name ?? null,
      activeCityChapter: activeCity?.chapter ?? null,
    };
  });
}

async function presentStopPositions(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime: {
          getSnapshot: () => {
            state: {
              transit: {
                stops: {
                  status: string;
                  position: { x: number; y: number };
                }[];
              };
            };
          };
        };
      }
    ).__caelumRuntime;
    return runtime
      .getSnapshot()
      .state.transit.stops.filter((stop) => stop.status === "present")
      .map((stop) => `${stop.position.x},${stop.position.y}`);
  });
}

async function startFreshChapter(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const newCity = page.getByTestId("new-city-screen");
  const library = page.getByTestId("city-library-screen");
  await expect(newCity.or(library)).toBeVisible({ timeout: 15_000 });
  // A fresh browser context has no saved cities, so first launch is New City.
  await expect(newCity).toBeVisible();
  await page.getByRole("button", { name: "Campaign", exact: true }).click();
  const campaign = page.getByTestId("campaign-screen");
  await expect(campaign).toBeVisible();
  await expect(page.getByTestId("campaign-badge")).toHaveText("Ready");
  await page.getByRole("button", { name: "Start chapter" }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expect(page.getByTestId("topbar-city-name")).toHaveText("West End");
}

async function expectFreshChapterStarted(page: Page): Promise<void> {
  await expect(page.getByTestId("topbar")).toContainText("Campaign city");
  await expect(page.getByTestId("topbar-metric-money")).toContainText(
    "$90,000",
  );
  const goalsCard = page.getByTestId("goals-card");
  await expect(goalsCard).toBeVisible();
  await expect(page.getByTestId("chapter-music-toggle")).toBeVisible();
  for (const kind of ["streets", "residents", "transitShare"]) {
    await expect(page.getByTestId(`goals-card-goal-${kind}`)).toHaveAttribute(
      "data-met",
      "false",
    );
  }
  const facts = await chapterFacts(page);
  expect(facts.chapter?.finished).toBe(false);
  expect(facts.chapter?.goals.every((goal) => !goal.met)).toBe(true);
}

async function placeStop(
  page: Page,
  canvas: Locator,
  tile: { x: number; y: number },
  expectedCount: number,
): Promise<void> {
  await clickMapTile(canvas, tile);
  await expect
    .poll(() => presentStopPositions(page))
    .toContain(`${tile.x},${tile.y}`);
  expect(await presentStopPositions(page)).toHaveLength(expectedCount);
}

async function foldGoalsCard(page: Page): Promise<void> {
  const card = page.getByTestId("goals-card");
  if ((await card.getAttribute("data-folded")) === "false") {
    await page.getByTestId("goals-card-fold").click();
    await expect(card).toHaveAttribute("data-folded", "true");
    await settleLayout(page);
  }
}

async function waitForRoutePreview(page: Page, waypointCount: number) {
  await expect
    .poll(async () => {
      const snapshot = await runtimeSnapshot(page);
      const draft = snapshot.ui.routeDraft;
      return {
        waypointCount: draft?.waypointIds.length ?? -1,
        pending: draft?.previewPending ?? true,
        previewMatchesDraft:
          draft?.preview?.generation === draft?.generation &&
          draft?.preview != null,
      };
    })
    .toEqual({ waypointCount, pending: false, previewMatchesDraft: true });
}

async function buildLoopRoute(page: Page, alreadyPlaced = 0): Promise<void> {
  await foldGoalsCard(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  if (alreadyPlaced < LOOP_STOPS.length) {
    await selectBuildLeaf(page, "transit", "busStop");
  }
  for (let index = alreadyPlaced; index < LOOP_STOPS.length; index += 1) {
    await placeStop(page, canvas, LOOP_STOPS[index]!, index + 1);
  }
  const positions = (await presentStopPositions(page)).sort();
  expect(positions).toEqual(
    LOOP_STOPS.map((stop) => `${stop.x},${stop.y}`).sort(),
  );

  await openCommandDestination(page, "lines");
  await page.getByRole("button", { name: "New bus line" }).click();
  for (const stop of LOOP_STOPS) {
    await clickMapTile(canvas, stop);
  }
  await expect(page.getByTestId("route-draft")).toBeVisible();
  await waitForRoutePreview(page, LOOP_STOPS.length);
  await page.getByRole("radio", { name: "Loop" }).check();
  await waitForRoutePreview(page, LOOP_STOPS.length);
  await page.getByRole("button", { name: /^Save & run/ }).click();

  await expect
    .poll(() => chapterFacts(page).then((facts) => facts.routeId))
    .not.toBeNull();
  await expect(page.getByTestId("route-draft")).toHaveCount(0);
  await openCommandDestination(page, "lines");
  const routeId = (await chapterFacts(page)).routeId;
  expect(routeId).not.toBeNull();
  const add = page.getByTestId(`route-add-vehicle-${routeId}`);
  await expect(add).toBeEnabled();

  // Save & run deploys its quoted recommended initial fleet for the 11-stop
  // loop; add vehicles until four are running. Four buses plus the eleven
  // $2,000 stops spend $54,000 and leave the $36,000 balance.
  let buses = (await chapterFacts(page)).vehicleCount;
  expect(buses).toBeGreaterThanOrEqual(1);
  expect(buses).toBeLessThanOrEqual(4);
  while (buses < 4) {
    await add.click();
    const target = buses + 1;
    await expect
      .poll(async () => (await chapterFacts(page)).vehicleCount)
      .toBe(target);
    buses = target;
  }
  expect((await chapterFacts(page)).vehicleCount).toBe(4);
  await expect(page.getByTestId("topbar-metric-money")).toContainText(
    "$36,000",
  );
  expect((await chapterFacts(page)).budget).toBe(36_000);
}

async function resumeIfPaused(page: Page): Promise<void> {
  const snapshot = await runtimeSnapshot(page);
  if (snapshot.state.paused) {
    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await expect
      .poll(async () => (await chapterFacts(page)).paused)
      .toBe(false);
  }
}

async function pauseIfRunning(page: Page): Promise<void> {
  const snapshot = await runtimeSnapshot(page);
  if (!snapshot.state.paused) {
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect.poll(async () => (await chapterFacts(page)).paused).toBe(true);
  }
}

async function tickToNextGrowthMark(page: Page): Promise<ChapterFacts> {
  await page.evaluate(async (interval) => {
    const runtime = (
      window as unknown as {
        __caelumRuntime: {
          getSnapshot: () => { state: { time: number; paused: boolean } };
          togglePause: () => Promise<unknown>;
          tick: (deltaSeconds: number) => Promise<unknown>;
        };
      }
    ).__caelumRuntime;
    let snapshot = runtime.getSnapshot();
    if (snapshot.state.paused) {
      await runtime.togglePause();
      snapshot = runtime.getSnapshot();
    }
    const nextBoundary =
      (Math.floor(snapshot.state.time / interval) + 1) * interval;
    await runtime.tick(nextBoundary - snapshot.state.time + 5);
  }, GROWTH_INTERVAL_SECONDS);
  return chapterFacts(page);
}

async function tickToTime(
  page: Page,
  targetTime: number,
): Promise<ChapterFacts> {
  await page.evaluate(
    async ({ targetTime: target }) => {
      const runtime = (
        window as unknown as {
          __caelumRuntime: {
            getSnapshot: () => {
              state: { time: number; paused: boolean; chapter: unknown };
            };
            togglePause: () => Promise<unknown>;
            tick: (deltaSeconds: number) => Promise<unknown>;
          };
        }
      ).__caelumRuntime;
      let snapshot = runtime.getSnapshot();
      if (snapshot.state.paused) {
        await runtime.togglePause();
        snapshot = runtime.getSnapshot();
      }
      while (snapshot.state.time < target) {
        const remaining = target - snapshot.state.time;
        await runtime.tick(Math.min(remaining, 300) + 0.001);
        snapshot = runtime.getSnapshot();
        if (snapshot.state.paused) break;
      }
    },
    { targetTime },
  );
  return chapterFacts(page);
}

async function tickUntilChapterFinished(page: Page): Promise<ChapterFacts> {
  await page.evaluate(async () => {
    const runtime = (
      window as unknown as {
        __caelumRuntime: {
          getSnapshot: () => {
            state: {
              time: number;
              paused: boolean;
              chapter: { finished: boolean } | null;
            };
          };
          togglePause: () => Promise<unknown>;
          tick: (deltaSeconds: number) => Promise<unknown>;
        };
      }
    ).__caelumRuntime;
    let snapshot = runtime.getSnapshot();
    if (snapshot.state.paused && snapshot.state.chapter?.finished !== true) {
      await runtime.togglePause();
      snapshot = runtime.getSnapshot();
    }
    for (let step = 0; step < 48; step += 1) {
      if (snapshot.state.chapter?.finished === true) break;
      await runtime.tick(300);
      snapshot = runtime.getSnapshot();
    }
  });
  return chapterFacts(page);
}

async function saveAndReloadContinue(page: Page): Promise<void> {
  await pauseIfRunning(page);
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
  await library.getByRole("button", { name: /^Continue West End/ }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
}

async function expectResultsCardMatchesTopbar(page: Page): Promise<void> {
  const card = page.getByTestId("chapter-results-card");
  await expect(card).toBeVisible();
  const clock = (
    await page
      .getByTestId("topbar-clock")
      .locator(".readout--clock .readout-value")
      .textContent()
  )
    ?.trim()
    .split(" ")
    .slice(0, 2)
    .join(" ");
  const population = (
    await page
      .getByTestId("topbar-metric-population")
      .locator(".readout-value")
      .textContent()
  )?.trim();
  const money = (
    await page
      .getByTestId("topbar-metric-money")
      .locator(".readout-value")
      .textContent()
  )?.trim();
  await expect(page.getByTestId("chapter-results-day")).toHaveText(clock ?? "");
  await expect(page.getByTestId("chapter-results-residents")).toHaveText(
    population ?? "",
  );
  await expect(page.getByTestId("chapter-results-money")).toHaveText(
    money ?? "",
  );
}

test("plays the West End chapter from first launch through Start over, Done and delete", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await startFreshChapter(page);
  await expectFreshChapterStarted(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  // First stop with the open goals card (inset-aware map click), then fold and
  // place the second stop; the rest of the loop comes from the plan table.
  await selectBuildLeaf(page, "transit", "busStop");
  await expect(page.getByTestId("goals-card")).toHaveAttribute(
    "data-folded",
    "false",
  );
  await expect(page.getByTestId("goals-card")).toHaveAttribute(
    "data-reserves-map",
    "true",
  );
  await placeStop(page, canvas, LOOP_STOPS[0], 1);
  await foldGoalsCard(page);
  await placeStop(page, canvas, LOOP_STOPS[1], 2);

  // Build the remaining stops and line, deploy four buses for $54,000.
  await buildLoopRoute(page, 2);
  await expect(page.getByTestId("topbar-metric-money")).toContainText(
    "$36,000",
  );

  const beforeClock = await chapterFacts(page);
  expect(beforeClock.chapter?.goals[0]?.met).toBe(false);
  await resumeIfPaused(page);
  await expect(page.getByTestId("topbar")).toBeVisible();
  const afterGrowthMark = await tickToNextGrowthMark(page);
  expect(afterGrowthMark.time).toBeGreaterThanOrEqual(GROWTH_INTERVAL_SECONDS);
  expect(afterGrowthMark.chapter?.goals[0]?.met).toBe(true);
  expect(afterGrowthMark.chapter?.finished).toBe(false);
  await pauseIfRunning(page);

  // Open the goals card to see the ticked street goal; the others stay open.
  if (
    (await page.getByTestId("goals-card").getAttribute("data-folded")) ===
    "true"
  ) {
    await page.getByTestId("goals-card-open").click();
    await expect(page.getByTestId("goals-card")).toHaveAttribute(
      "data-folded",
      "false",
    );
  }
  await expect(page.getByTestId("goals-card-goal-streets")).toHaveAttribute(
    "data-met",
    "true",
  );
  await expect(page.getByTestId("goals-card-count")).toHaveText("1 of 3 goals");

  // Advance days through the tick seam to before the last goal is met.
  await tickToTime(page, 2 * GAME_DAY_SECONDS + 5);
  await pauseIfRunning(page);
  const beforeSave = await chapterFacts(page);
  expect(beforeSave.chapter?.finished).toBe(false);
  expect(beforeSave.chapter?.goals.some((goal) => !goal.met)).toBe(true);
  expect(beforeSave.chapter?.goals[0]?.met).toBe(true);
  await expect(page.getByTestId("goals-card")).toContainText(
    `${beforeSave.chapter?.goals.filter((goal) => goal.met).length} of 3 goals`,
  );

  // Save, reload, Continue; goals and progress match before.
  await saveAndReloadContinue(page);
  const afterContinue = await chapterFacts(page);
  expect(afterContinue.chapter).toEqual(beforeSave.chapter);
  expect(afterContinue.time).toBeCloseTo(beforeSave.time, 6);
  expect(afterContinue.day).toBe(beforeSave.day);
  expect(afterContinue.budget).toBe(beforeSave.budget);
  expect(afterContinue.populationCount).toBe(beforeSave.populationCount);
  await expect(page.getByTestId("goals-card")).toContainText(
    `${afterContinue.chapter?.goals.filter((goal) => goal.met).length} of 3 goals`,
  );

  // Play on through the tick seam until the chapter finishes; the core pauses.
  await resumeIfPaused(page);
  const finished = await tickUntilChapterFinished(page);
  expect(finished.chapter?.finished).toBe(true);
  expect(finished.paused).toBe(true);
  const resultsCard = page.getByTestId("chapter-results-card");
  await expect(resultsCard).toBeVisible();
  await expect(page.getByTestId("chapter-results-keep-playing")).toBeEnabled();
  await expect
    .poll(async () => (await chapterFacts(page)).activeCityChapter)
    .toEqual({ id: "westEnd", finished: true });
  await expectResultsCardMatchesTopbar(page);

  // The clock is stopped; Space does nothing; Keep playing resumes it.
  const stoppedTime = finished.time;
  await page.waitForTimeout(150);
  expect((await chapterFacts(page)).time).toBeCloseTo(stoppedTime, 6);
  await page.keyboard.press("Space");
  await page.waitForTimeout(150);
  const afterSpace = await chapterFacts(page);
  expect(afterSpace.paused).toBe(true);
  expect(afterSpace.time).toBeCloseTo(stoppedTime, 6);
  await expect(resultsCard).toBeVisible();
  const firstCityId = finished.activeCityId;
  const firstCityName = finished.activeCityName;
  expect(firstCityId).not.toBeNull();
  expect(firstCityName).toBe("West End");

  await page.getByTestId("chapter-results-keep-playing").click();
  await expect(resultsCard).toHaveCount(0);
  await expect.poll(async () => (await chapterFacts(page)).paused).toBe(false);
  await expect
    .poll(async () => (await chapterFacts(page)).time)
    .toBeGreaterThan(stoppedTime);
  await pauseIfRunning(page);

  // Campaign shows Done; Start over keeps the same city name and resets to
  // the $90,000 starting map.
  await openCommandDestination(page, "city");
  await page
    .getByTestId("panel-city")
    .getByRole("button", { name: "Campaign", exact: true })
    .click();
  await expect(page.getByTestId("campaign-screen")).toBeVisible();
  await expect(page.getByTestId("campaign-badge")).toHaveText("Done");
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(
    page.getByText(
      "Start over? West End goes back to its starting map. Your lines and roads there are lost.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expectFreshChapterStarted(page);
  const restarted = await chapterFacts(page);
  expect(restarted.activeCityId).toBe(firstCityId);
  expect(restarted.activeCityName).toBe(firstCityName);
  expect(restarted.budget).toBe(90_000);
  expect(restarted.chapter?.goals.every((goal) => !goal.met)).toBe(true);
  expect(restarted.chapter?.finished).toBe(false);

  // Campaign reads In progress after Start over, then back to the city.
  await openCommandDestination(page, "city");
  await page
    .getByTestId("panel-city")
    .getByRole("button", { name: "Campaign", exact: true })
    .click();
  await expect(page.getByTestId("campaign-screen")).toBeVisible();
  await expect(page.getByTestId("campaign-badge")).toHaveText("In progress");
  await page.getByRole("button", { name: "Back to West End" }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();

  // Build the loop again, finish once more, and press Back to campaign at
  // once: Campaign shows Done, and still does after a reload.
  await buildLoopRoute(page);
  await resumeIfPaused(page);
  const finishedAgain = await tickUntilChapterFinished(page);
  expect(finishedAgain.chapter?.finished).toBe(true);
  expect(finishedAgain.paused).toBe(true);
  await expect(page.getByTestId("chapter-results-card")).toBeVisible();
  await page.getByTestId("chapter-results-back-to-campaign").click();
  await expect(page.getByTestId("campaign-screen")).toBeVisible();
  await expect(page.getByTestId("campaign-badge")).toHaveText("Done");

  await page.reload();
  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  await library.getByRole("button", { name: /^Campaign/ }).click();
  await expect(page.getByTestId("campaign-screen")).toBeVisible();
  await expect(page.getByTestId("campaign-badge")).toHaveText("Done");

  // Delete the city: the chapter returns to Ready.
  await page.getByRole("button", { name: "Back to City library" }).click();
  await expect(library).toBeVisible();
  const cityRow = page.locator("[data-testid^='city-row-']");
  await expect(cityRow).toHaveCount(1);
  await cityRow.getByRole("button", { name: "Delete West End" }).click();
  await cityRow
    .getByRole("button", { name: "Confirm delete West End" })
    .click();
  await expect(page.getByTestId("new-city-screen")).toBeVisible();
  await page.getByRole("button", { name: "Campaign", exact: true }).click();
  await expect(page.getByTestId("campaign-screen")).toBeVisible();
  await expect(page.getByTestId("campaign-badge")).toHaveText("Ready");
  await expect(
    page.getByRole("button", { name: "Start chapter" }),
  ).toBeVisible();
});

test("names a new chapter city West End 2 when an ordinary West End city exists", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "West End");
  expect((await chapterFacts(page)).activeCityChapter).toBeNull();

  await openCommandDestination(page, "city");
  await page
    .getByTestId("panel-city")
    .getByRole("button", { name: "Campaign", exact: true })
    .click();
  await expect(page.getByTestId("campaign-screen")).toBeVisible();
  await expect(page.getByTestId("campaign-badge")).toHaveText("Ready");
  await page.getByRole("button", { name: "Start chapter" }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expect(page.getByTestId("topbar-city-name")).toHaveText("West End 2");
  await expect(page.getByTestId("topbar-metric-money")).toContainText(
    "$90,000",
  );
  const facts = await chapterFacts(page);
  expect(facts.activeCityName).toBe("West End 2");
  expect(facts.activeCityChapter).toEqual({ id: "westEnd", finished: false });

  const listed = await page.evaluate(async () => {
    const runtime = (
      window as unknown as {
        __caelumRuntime: {
          persistence: {
            listCities: () => Promise<
              | { ok: true; value: { name: string; chapter: unknown }[] }
              | { ok: false; error: unknown }
            >;
          };
        };
      }
    ).__caelumRuntime;
    return runtime.persistence.listCities();
  });
  expect(listed.ok).toBe(true);
  if (!listed.ok) throw new Error("listCities failed");
  const ordinary = listed.value.find((city) => city.name === "West End");
  const chapter = listed.value.find((city) => city.name === "West End 2");
  expect(ordinary?.chapter).toBeNull();
  expect(chapter?.chapter).toEqual({ id: "westEnd", finished: false });
});

test("ordinary New City on the West End map has no chapter UI or chapter mark", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "Ordinary West End", "westEnd");
  await expect(page.getByTestId("goals-card")).toHaveCount(0);
  await expect(page.getByTestId("chapter-music-toggle")).toHaveCount(0);
  await expect(page.getByTestId("topbar")).toContainText("Active city");
  const facts = await chapterFacts(page);
  expect(facts.chapter).toBeNull();
  expect(facts.activeCityChapter).toBeNull();

  const listed = await page.evaluate(async () => {
    const runtime = (
      window as unknown as {
        __caelumRuntime: {
          persistence: {
            listCities: () => Promise<
              | { ok: true; value: { name: string; chapter: unknown }[] }
              | { ok: false; error: unknown }
            >;
          };
        };
      }
    ).__caelumRuntime;
    return runtime.persistence.listCities();
  });
  expect(listed.ok).toBe(true);
  if (!listed.ok) throw new Error("listCities failed");
  expect(listed.value).toHaveLength(1);
  expect(listed.value[0]?.chapter).toBeNull();
});

interface MusicProbe {
  events: string[];
  activeSources: number;
  contextState: string;
}

async function installFakeAudioContext(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const probe = {
      events: [] as string[],
      activeSources: 0,
      contextState: "suspended",
    };
    Object.defineProperty(window, "__chapterMusicProbe", {
      configurable: true,
      value: probe,
    });
    class FakeBufferSource {
      buffer: unknown = null;
      loop = false;
      loopStart = 0;
      loopEnd = 0;
      connect() {}
      disconnect() {}
      start() {
        probe.activeSources += 1;
        probe.events.push("start");
      }
      stop() {
        probe.activeSources = Math.max(0, probe.activeSources - 1);
        probe.events.push("stop");
      }
    }
    class FakeAudioContext {
      state = "suspended";
      destination = { kind: "destination" };
      createBufferSource() {
        return new FakeBufferSource();
      }
      async decodeAudioData() {
        probe.events.push("decode");
        return { duration: 1 };
      }
      async resume() {
        this.state = "running";
        probe.contextState = "running";
        probe.events.push("resume");
      }
      async suspend() {
        this.state = "suspended";
        probe.contextState = "suspended";
        probe.events.push("suspend");
      }
      async close() {
        this.state = "closed";
        probe.contextState = "closed";
      }
    }
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      value: FakeAudioContext,
    });
    Object.defineProperty(window, "webkitAudioContext", {
      configurable: true,
      value: FakeAudioContext,
    });
  });
}

async function musicProbe(page: Page): Promise<MusicProbe | null> {
  return page.evaluate(() => {
    const probe = (window as unknown as { __chapterMusicProbe?: MusicProbe })
      .__chapterMusicProbe;
    return probe ?? null;
  });
}

test("chapter music remembers off across reload/Continue and stops when Campaign opens", async ({
  page,
}) => {
  await installFakeAudioContext(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("new-city-screen")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Campaign", exact: true }).click();
  await expect(page.getByTestId("campaign-screen")).toBeVisible();
  await page.getByRole("button", { name: "Start chapter" }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();

  const toggle = page.getByTestId("chapter-music-toggle");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await musicProbe(page))?.activeSources)
    .toBe(1);

  // Turn it off: playback stops and the device preference is false.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(async () => (await musicProbe(page))?.activeSources)
    .toBe(0);
  expect(
    await page.evaluate(
      (key) => localStorage.getItem(key),
      CHAPTER_MUSIC_STORAGE_KEY,
    ),
  ).toBe("false");

  // Off survives reload + Continue: no source starts.
  await page.reload();
  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  await library.getByRole("button", { name: /^Continue West End/ }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await page.waitForTimeout(150);
  const offProbe = await musicProbe(page);
  expect(offProbe?.activeSources).toBe(0);
  expect(offProbe?.events.filter((event) => event === "start")).toEqual([]);

  // Turn it on again: playback starts; opening Campaign stops it.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await musicProbe(page))?.activeSources)
    .toBe(1);
  expect(
    await page.evaluate(
      (key) => localStorage.getItem(key),
      CHAPTER_MUSIC_STORAGE_KEY,
    ),
  ).toBe("true");

  await openCommandDestination(page, "city");
  await page
    .getByTestId("panel-city")
    .getByRole("button", { name: "Campaign", exact: true })
    .click();
  await expect(page.getByTestId("campaign-screen")).toBeVisible();
  await expect
    .poll(async () => (await musicProbe(page))?.activeSources)
    .toBe(0);
  const stoppedProbe = await musicProbe(page);
  expect(stoppedProbe?.contextState).toBe("suspended");
  expect(stoppedProbe?.events).toContain("stop");
});
