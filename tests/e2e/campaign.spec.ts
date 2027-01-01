import { expect, test, type Page } from "@playwright/test";
import { GAME_DAY_SECONDS } from "../../src/format";
import {
  DATABASE_VERSION,
  DEFAULT_DATABASE_NAME,
} from "../../src/persistence/indexedDbCitySaveStore";
import {
  clickMapTile,
  openCommandDestination,
  selectTool,
  settleLayout,
} from "./helpers";

async function startChapter(
  page: Page,
  width = 1440,
  height = 900,
): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto("/");
  await expect(page.getByTestId("new-city-screen")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Campaign", exact: true }).click();
  await expect(page.getByTestId("campaign-screen")).toBeVisible();
  await expect(page.getByTestId("campaign-badge")).toHaveText("Ready");
  await page.getByRole("button", { name: "Start chapter" }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
}

async function crossNextDayBoundary(page: Page): Promise<void> {
  await page.evaluate(async (daySeconds) => {
    const runtime = (
      window as unknown as {
        __caelumRuntime: {
          getSnapshot: () => {
            state: { time: number; paused: boolean };
          };
          togglePause: () => Promise<unknown>;
          setSpeed: (speed: 1) => Promise<unknown>;
          tick: (delta: number) => Promise<unknown>;
        };
      }
    ).__caelumRuntime;
    await runtime.setSpeed(1);
    let snapshot = runtime.getSnapshot();
    if (snapshot.state.paused) {
      await runtime.togglePause();
      snapshot = runtime.getSnapshot();
    }
    const boundary =
      (Math.floor(snapshot.state.time / daySeconds) + 1) * daySeconds;
    await runtime.tick(boundary - snapshot.state.time + 5);
    snapshot = runtime.getSnapshot();
    if (!snapshot.state.paused) await runtime.togglePause();
  }, GAME_DAY_SECONDS);
}

function boxesIntersect(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

async function seedInvalidChapterCity(page: Page): Promise<void> {
  await page.evaluate(
    async ({ databaseName, databaseVersion }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(databaseName, databaseVersion);
        request.onupgradeneeded = () => {
          request.result.createObjectStore("cities");
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("cities", "readwrite");
        transaction.objectStore("cities").put(
          {
            city: {
              id: "chapter-failure",
              name: "West End",
              createdAt: "2026-08-12T00:00:00.000Z",
              templateId: "westEnd",
              chapter: { id: "westEnd", finished: false },
            },
            savedAt: "2026-08-12T00:00:00.000Z",
            // An invalid snapshot makes Continue fail with a named load card.
            snapshot: {},
          },
          "chapter-failure",
        );
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    },
    {
      databaseName: DEFAULT_DATABASE_NAME,
      databaseVersion: DATABASE_VERSION,
    },
  );
}

test("keeps failed Continue recovery buttons reachable at supported viewports", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page
      .getByTestId("new-city-screen")
      .or(page.getByTestId("city-library-screen")),
  ).toBeVisible({ timeout: 15_000 });
  await seedInvalidChapterCity(page);

  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
    { width: 1600, height: 768 },
  ]) {
    await page.setViewportSize(viewport);
    await page.reload();
    const library = page.getByTestId("city-library-screen");
    await expect(library).toBeVisible();
    await library.getByRole("button", { name: /^Campaign/ }).click();
    await expect(page.getByTestId("campaign-screen")).toBeVisible();

    await page.getByRole("button", { name: "Continue" }).click();
    const failure = page.getByTestId("city-load-failure");
    await expect(failure).toBeVisible();
    await expect(failure).toBeInViewport();

    const continueButton = page.getByRole("button", { name: "Continue" });
    const startOverButton = page.getByRole("button", { name: "Start over" });
    await expect(startOverButton).toBeVisible();
    await expect(startOverButton).toBeInViewport();
    await expect(continueButton).toBeVisible();
    await expect(continueButton).toBeInViewport();

    // Both recovery actions receive clicks without being hidden by the card.
    await startOverButton.click();
    await expect(
      page.getByText(
        "Start over? West End goes back to its starting map. Your lines and roads there are lost.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Keep my city" }).click();
    await expect(continueButton).toBeVisible();
    await expect(continueButton).toBeInViewport();
    await continueButton.click();
    await expect(failure).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Start over" }),
    ).toBeInViewport();
  }
});

test("keeps the day-end notice clear of the goals card in a narrow docked chapter", async ({
  page,
}) => {
  await startChapter(page, 1024, 768);
  await openCommandDestination(page, "city");
  const goalsCard = page.getByTestId("goals-card");
  await expect(goalsCard).toHaveAttribute("data-folded", "true");

  await crossNextDayBoundary(page);
  const notice = page.getByTestId("day-end-notice");
  await expect(notice).toBeVisible();
  const noticeBox = await notice.boundingBox();
  const foldedBox = await goalsCard.boundingBox();
  const toggleBox = await page.getByTestId("goals-card-open").boundingBox();
  expect(noticeBox).not.toBeNull();
  expect(foldedBox).not.toBeNull();
  expect(toggleBox).not.toBeNull();
  expect(boxesIntersect(noticeBox!, foldedBox!)).toBe(false);
  expect(boxesIntersect(noticeBox!, toggleBox!)).toBe(false);

  await page.getByTestId("goals-card-open").click();
  await expect(goalsCard).toHaveAttribute("data-folded", "false");
  await settleLayout(page);
  await crossNextDayBoundary(page);
  await expect(notice).toBeVisible();
  const openNoticeBox = await notice.boundingBox();
  const openGoalsBox = await goalsCard.boundingBox();
  expect(openNoticeBox).not.toBeNull();
  expect(openGoalsBox).not.toBeNull();
  expect(boxesIntersect(openNoticeBox!, openGoalsBox!)).toBe(false);
});

test("inspects a building visibly below the open goals card at x < inset", async ({
  page,
}) => {
  await startChapter(page);
  const goalsCard = page.getByTestId("goals-card");
  await expect(goalsCard).toHaveAttribute("data-folded", "false");
  await expect(goalsCard).toHaveAttribute("data-reserves-map", "true");

  await selectTool(page, "select");
  await page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime: {
          adjustCamera: (action: {
            kind: "centerOn";
            point: { x: number; y: number };
          }) => unknown;
        };
      }
    ).__caelumRuntime;
    // The starting supermarket at (10,24) draws left of the 332px inset and
    // below the open goals card.
    runtime.adjustCamera({ kind: "centerOn", point: { x: 32, y: 20 } });
  });
  await settleLayout(page);
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await clickMapTile(canvas, { x: 10, y: 24 });

  const inspector = page.getByTestId("panel-inspect");
  await expect(inspector).toBeVisible();
  await expect(inspector).not.toHaveClass(/inspection-card--hidden/);
  const inspectorBox = await inspector.boundingBox();
  expect(inspectorBox).not.toBeNull();
  expect(inspectorBox!.x).toBeGreaterThanOrEqual(332);
});

test("keeps the inspector clear of an open goals card in a narrow docked stage", async ({
  page,
}) => {
  await startChapter(page, 1024, 768);
  await openCommandDestination(page, "city");
  const goalsCard = page.getByTestId("goals-card");
  await expect(goalsCard).toHaveAttribute("data-folded", "true");
  await page.getByTestId("goals-card-open").click();
  await expect(goalsCard).toHaveAttribute("data-folded", "false");
  await expect(goalsCard).toHaveAttribute("data-reserves-map", "false");
  await settleLayout(page);

  await selectTool(page, "select");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  // The starting supermarket at (31,2) sits near the map's top-right corner;
  // its wide card used to clamp over the goals card at this supported size.
  await clickMapTile(canvas, { x: 31, y: 2 });
  const inspector = page.getByTestId("panel-inspect");
  await expect(inspector).toBeVisible();
  await expect(inspector).not.toHaveClass(/inspection-card--hidden/);

  const inspectorBox = await inspector.boundingBox();
  const goalsBox = await goalsCard.boundingBox();
  expect(inspectorBox).not.toBeNull();
  expect(goalsBox).not.toBeNull();
  expect(boxesIntersect(inspectorBox!, goalsBox!)).toBe(false);
  expect(inspectorBox!.y).toBeGreaterThanOrEqual(
    goalsBox!.y + goalsBox!.height,
  );

  // The taller Office Tower inspector used to disappear here: it missed the
  // space below goals by only a few pixels and could not fit to their right.
  await clickMapTile(canvas, { x: 47, y: 10 });
  await expect(inspector).toBeVisible();
  await expect(inspector).not.toHaveClass(/inspection-card--hidden/);
  const towerBox = await inspector.boundingBox();
  expect(towerBox).not.toBeNull();
  expect(boxesIntersect(towerBox!, goalsBox!)).toBe(false);
  expect(towerBox!.y).toBeGreaterThanOrEqual(goalsBox!.y + goalsBox!.height);
  const scrollMetrics = await inspector
    .locator(".inspection-scroll")
    .evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
  expect(scrollMetrics.scrollHeight).toBeGreaterThan(
    scrollMetrics.clientHeight,
  );
});

test("keeps the overlay legend clear of the open and folded goals card", async ({
  page,
}) => {
  await startChapter(page);
  // The activation path is irrelevant to the fixed-position legend; use the
  // runtime seam so this geometry test does not depend on dock click timing.
  await page.evaluate(() => {
    const runtime = (
      window as unknown as {
        __caelumRuntime: {
          setOverlay: (overlay: "coverage" | null) => unknown;
        };
      }
    ).__caelumRuntime;
    runtime.setOverlay("coverage");
  });
  const legend = page.getByTestId("overlay-legend");
  const goalsCard = page.getByTestId("goals-card");
  await expect(legend).toBeVisible();
  await expect(goalsCard).toHaveAttribute("data-folded", "false");

  let legendBox = await legend.boundingBox();
  let goalsBox = await goalsCard.boundingBox();
  expect(legendBox).not.toBeNull();
  expect(goalsBox).not.toBeNull();
  expect(boxesIntersect(legendBox!, goalsBox!)).toBe(false);

  await page.getByTestId("goals-card-fold").click();
  await expect(goalsCard).toHaveAttribute("data-folded", "true");
  await settleLayout(page);
  legendBox = await legend.boundingBox();
  goalsBox = await goalsCard.boundingBox();
  expect(legendBox).not.toBeNull();
  expect(goalsBox).not.toBeNull();
  expect(boxesIntersect(legendBox!, goalsBox!)).toBe(false);
});

test("keeps West End street names visible in a fitted 1320x768 Build stage", async ({
  page,
}) => {
  await startChapter(page);
  await page.setViewportSize({ width: 1320, height: 768 });
  await openCommandDestination(page, "build");
  await expect(page.getByTestId("goals-card")).toHaveAttribute(
    "data-folded",
    "true",
  );

  const names = page.getByTestId("map-text-overlay");
  await expect(names.getByText("Robson St")).toBeVisible();
  await expect(names.getByText("Denman St")).toBeVisible();
  await expect(names.getByText("Davie St")).toBeVisible();
});
