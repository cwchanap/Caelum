import { expect, test, type Page } from "@playwright/test";
import {
  centerAtMaxZoom,
  clickMapTile,
  createDefaultCity,
  drainGameplayQueue,
  dragMapTiles,
  mapBoardScale,
  mapTileViewportPoint,
  openCommandDestination,
  runtimeSnapshot,
  selectBuildLeaf,
  selectTool,
} from "./helpers";
import { tileSize } from "../../src/render/boardTransform";

const CANVAS = "canvas[data-runtime-canvas='true']";

async function openBuildGroup(
  page: Page,
  group: "roads" | "transit" | "zones" | "buildings",
): Promise<void> {
  await openCommandDestination(page, "build");
  const back = page.getByTestId("build-back");
  if (await back.isVisible()) await back.click();
  await page.getByTestId(`build-group-${group}`).click();
}

test("a road dragged from under a message is built, and Dismiss still works", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "Click-through City", "blankGrid");
  const canvas = page.locator(CANVAS);
  const house = { x: 14, y: 11 };
  await selectBuildLeaf(page, "zones", "residential");
  await dragMapTiles(page, canvas, house, { x: house.x + 1, y: house.y + 1 });
  await selectBuildLeaf(page, "buildings", "smallHouse");
  await clickMapTile(canvas, house);
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await centerAtMaxZoom(page, house);

  await clickMapTile(canvas, house);
  const feedback = page.getByTestId("action-feedback");
  await expect(feedback).toHaveText(/A building is in the way\./);

  // Slide the map until a tile sits exactly under the middle of the message.
  const text = (await feedback
    .locator(".action-feedback-message")
    .boundingBox())!;
  const middle = { x: text.x + text.width / 2, y: text.y + text.height / 2 };
  const from = { x: house.x - 2, y: house.y - 5 };
  const tile = await mapTileViewportPoint(canvas, from);
  const tilePixels = tileSize * (await mapBoardScale(canvas));
  await centerAtMaxZoom(page, {
    x: house.x + (tile.x - middle.x) / tilePixels,
    y: house.y + (tile.y - middle.y) / tilePixels,
  });
  const start = await mapTileViewportPoint(canvas, from);
  expect(start.x).toBeCloseTo(middle.x, 0);
  expect(start.y).toBeCloseTo(middle.y, 0);

  // Drag left, away from Dismiss: it is the one part of the message that takes
  // the mouse, so crossing it could end the stroke early.
  const to = { x: from.x - 3, y: from.y };
  await dragMapTiles(page, canvas, from, to);
  await drainGameplayQueue(page);
  const { state } = await runtimeSnapshot(page);
  const roads = state.map.tiles
    .filter((tile) => tile.kind === "road" && tile.y === from.y)
    .map((tile) => tile.x);
  expect(roads).toEqual([to.x, to.x + 1, to.x + 2, from.x]);

  await clickMapTile(canvas, house);
  await expect(feedback).toBeVisible();
  await feedback.getByRole("button", { name: "Dismiss" }).click();
  await expect(feedback).toHaveCount(0);
});

test("the stop card never shows a scroll bar beside the Lines panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createDefaultCity(page, "Stop Card City", "blankGrid");
  const canvas = page.locator(CANVAS);
  const stop = { x: 5, y: 7 };
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 3, y: 8 }, { x: 20, y: 8 });
  await selectBuildLeaf(page, "transit", "busStop");
  await clickMapTile(canvas, stop);
  await selectTool(page, "select");
  await openCommandDestination(page, "lines");
  await clickMapTile(canvas, stop);
  await expect(page.getByTestId("panel-inspect")).toBeVisible();

  // Watched from the first frame through the end of the sections' entrance:
  // their slide is what used to overflow the card.
  const overflow = await page.locator(".inspection-scroll").evaluate(
    (scroll) =>
      new Promise<number>((resolve) => {
        let worst = 0;
        const sample = () => {
          worst = Math.max(worst, scroll.scrollHeight - scroll.clientHeight);
          const entering = scroll
            .getAnimations({ subtree: true })
            .some((animation) => animation.playState !== "finished");
          if (entering) requestAnimationFrame(sample);
          else resolve(worst);
        };
        sample();
      }),
  );
  expect(overflow).toBe(0);
});

test("building details and the Data hint match the text around them", async ({
  page,
}) => {
  await createDefaultCity(page, "Panel Text City", "blankGrid");
  const fontSize = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => getComputedStyle(element).fontSize);

  await openBuildGroup(page, "buildings");
  await page.getByTestId("build-item-factory").click();
  const description = await fontSize(".footer-description");
  expect(await fontSize(".facts-line")).toBe(description);
  expect(await fontSize(".facts-pattern")).toBe(description);

  await openCommandDestination(page, "data");
  expect(await fontSize(".overlay-empty")).toBe(
    await fontSize(".overlay-desc"),
  );
});

test("no Build tile breaks a word at 1024 wide", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await createDefaultCity(page, "Narrow Build City", "blankGrid");
  for (const group of ["roads", "transit", "zones", "buildings"] as const) {
    await openBuildGroup(page, group);
    const broken = await page
      .locator(".build-item__label")
      .evaluateAll((labels) =>
        labels.flatMap((label) => {
          const text = label.firstChild as Text;
          return [...text.data.matchAll(/[^\s-]+/g)]
            .filter((word) => {
              const range = document.createRange();
              range.setStart(text, word.index);
              range.setEnd(text, word.index + word[0].length);
              const box = label.getBoundingClientRect();
              return (
                range.getClientRects().length !== 1 ||
                range.getBoundingClientRect().right > box.right + 0.5
              );
            })
            .map((word) => word[0]);
        }),
      );
    expect(broken, group).toEqual([]);
  }
});
