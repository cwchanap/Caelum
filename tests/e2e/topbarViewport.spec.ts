import { expect, test } from "@playwright/test";
import { HUD_INSET } from "../../src/render/boardTransform";
import {
  armOneShotCitySaveFailure,
  createDefaultCity,
  decodePng,
  debugSetBudget,
  dragMapTiles,
  installOneShotCitySaveFailure,
  openCommandDestination,
  selectBuildLeaf,
  settleLayout,
} from "./helpers";

const viewports = [
  { width: 1024, height: 700 },
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
] as const;

const LONG_CITY_NAME =
  "Harbour-on-the-Long-Estuary Metropolitan Transport Authority";

interface ClusterBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface RetryGeometry {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  focusable: boolean;
  tabIndex: number;
  disabled: boolean;
  clipped: boolean;
}

interface MetricCardGeometry {
  metric: string | null;
  label: string | null;
  values: string[];
  box: ClusterBox;
  iconVisible: boolean;
  clipped: boolean;
}

interface TopbarGeometry {
  city: ClusterBox;
  clock: ClusterBox;
  stats: ClusterBox;
  clockCenterX: number;
  topbarCenterX: number;
  cards: MetricCardGeometry[];
  cityNameWidth: number;
  cityNameRight: number;
  cityNameTitle: string | null;
  saveStatus: string | null;
  saveChip: ClusterBox & { state: string | null; busy: string | null };
  retry: RetryGeometry | null;
}

async function topbarGeometry(
  page: import("@playwright/test").Page,
): Promise<TopbarGeometry> {
  return page.evaluate(() => {
    const topbar = document.querySelector<HTMLElement>(
      '[data-testid="topbar"]',
    );
    if (topbar === null) throw new Error("Topbar is missing");

    const clusterBox = (selector: string): ClusterBox => {
      const cluster = topbar.querySelector<HTMLElement>(selector);
      if (cluster === null) {
        throw new Error(`Topbar cluster ${selector} is missing`);
      }
      const box = cluster.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
      };
    };

    const cards = Array.from(
      topbar.querySelectorAll<HTMLElement>(
        ".topbar-cluster--stats .metrics-card",
      ),
    ).map((card) => {
      const box = card.getBoundingClientRect();
      const readout = card.querySelector<HTMLElement>(".readout");
      if (readout === null) {
        throw new Error(`Metric card is missing a .readout: ${card.outerHTML}`);
      }
      const readoutBox = readout.getBoundingClientRect();
      // Creative's money card has no .readout-label: the sparkle icon and the
      // free-building notice replace the Standard label layout.
      const label = readout.querySelector<HTMLElement>(".readout-label");
      const values = Array.from(
        readout.querySelectorAll<HTMLElement>(".readout-value, .readout-sub"),
      );
      if (values.length === 0) {
        throw new Error(`Metric card has no values: ${card.outerHTML}`);
      }
      const clipped =
        readoutBox.left < box.left - 1 ||
        readoutBox.right > box.right + 1 ||
        readoutBox.bottom > box.bottom + 1 ||
        [...(label === null ? [] : [label]), ...values].some((field) => {
          const fieldBox = field.getBoundingClientRect();
          return (
            field.scrollWidth > field.clientWidth + 1 ||
            field.scrollHeight > field.clientHeight + 1 ||
            fieldBox.left < box.left - 1 ||
            fieldBox.right > box.right + 1 ||
            fieldBox.top < box.top - 1 ||
            fieldBox.bottom > box.bottom + 1
          );
        });
      return {
        metric: card.dataset.metric ?? null,
        label: label?.textContent?.trim() ?? null,
        values: values.map((value) => value.textContent?.trim() ?? ""),
        box: {
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
        },
        iconVisible: (() => {
          const icon = card.querySelector<SVGElement>(".metrics-card__icon");
          return (
            icon !== null &&
            getComputedStyle(icon).display !== "none" &&
            icon.getBoundingClientRect().width > 0
          );
        })(),
        clipped,
      };
    });

    const cityName = topbar.querySelector<HTMLElement>(
      '[data-testid="topbar-city-name"]',
    );
    if (cityName === null) throw new Error("City name readout is missing");
    const cityNameBox = cityName.getBoundingClientRect();

    const saveChip = topbar.querySelector<HTMLElement>(
      '[data-testid="topbar-save-status"]',
    );
    if (saveChip === null) throw new Error("Save status chip is missing");
    const saveChipBox = saveChip.getBoundingClientRect();
    const retryButton = saveChip.querySelector<HTMLButtonElement>("button");
    const retryBox = retryButton?.getBoundingClientRect() ?? null;

    const topbarBox = topbar.getBoundingClientRect();
    const clockBox = topbar
      .querySelector<HTMLElement>(".topbar-cluster--clock")
      ?.getBoundingClientRect();
    if (clockBox === undefined) throw new Error("Clock cluster is missing");

    return {
      city: clusterBox(".topbar-cluster--city"),
      clock: clusterBox(".topbar-cluster--clock"),
      stats: clusterBox(".topbar-cluster--stats"),
      clockCenterX: clockBox.left + clockBox.width / 2,
      topbarCenterX: topbarBox.left + topbarBox.width / 2,
      cards,
      cityNameWidth: cityNameBox.width,
      cityNameRight: cityNameBox.right,
      cityNameTitle: cityName.getAttribute("title"),
      saveStatus: saveChip.textContent?.trim().replace(/\s+/g, " ") ?? null,
      saveChip: {
        left: saveChipBox.left,
        right: saveChipBox.right,
        top: saveChipBox.top,
        bottom: saveChipBox.bottom,
        state: saveChip.dataset.state ?? null,
        busy: saveChip.dataset.busy ?? null,
      },
      retry:
        retryButton === null || retryBox === null
          ? null
          : {
              left: retryBox.left,
              right: retryBox.right,
              top: retryBox.top,
              bottom: retryBox.bottom,
              width: retryBox.width,
              height: retryBox.height,
              focusable: retryButton.tabIndex >= 0 && !retryButton.disabled,
              tabIndex: retryButton.tabIndex,
              disabled: retryButton.disabled,
              clipped:
                retryButton.scrollWidth > retryButton.clientWidth + 1 ||
                retryButton.scrollHeight > retryButton.clientHeight + 1,
            },
    };
  });
}

async function setMetricText(
  page: import("@playwright/test").Page,
  metric: "money" | "population" | "wait" | "trips",
  selector: string,
  value: string,
): Promise<void> {
  await page.evaluate(
    ({ metric, selector, value }) => {
      const card = document.querySelector<HTMLElement>(
        `[data-testid="topbar"] [data-metric="${metric}"]`,
      );
      const target = card?.querySelector<HTMLElement>(selector);
      if (target === undefined || target === null) {
        throw new Error(`${metric} ${selector} is missing`);
      }
      target.textContent = value;
    },
    { metric, selector, value },
  );
}

async function applyLongValueFixture(
  page: import("@playwright/test").Page,
): Promise<void> {
  // i32::MIN: the widest legal Standard budget, reached via saturating
  // daily costs; the layout must fit it unclipped.
  await debugSetBudget(page, -2_147_483_648);
  await expect(
    page.getByTestId("topbar").getByText("$-2,147,483,648"),
  ).toBeVisible();
  // DOM fixtures verify layout only; the formatter and the real-WASM drift
  // assertion verify actual values. u32::MAX fares against zero costs is
  // the widest signed net the selector can post.
  await setMetricText(page, "money", ".readout-sub", "−$4,294,967,295 / day");
  await setMetricText(page, "wait", ".readout-value", "1 h 12 min");
  await setMetricText(page, "trips", ".readout-value", "1000 unserved");
  await setMetricText(page, "trips", ".readout-sub", "3000 late");
  const topbar = page.getByTestId("topbar");
  await expect(topbar.getByText("−$4,294,967,295 / day")).toBeVisible();
  await expect(topbar.getByText("1 h 12 min")).toBeVisible();
  await expect(topbar.getByText("1000 unserved")).toBeVisible();
  await expect(topbar.getByText("3000 late")).toBeVisible();
}

async function applyDirtyFixture(
  page: import("@playwright/test").Page,
): Promise<void> {
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 2, y: 14 }, { x: 5, y: 14 });
  await expect(page.getByTestId("topbar-save-status")).toHaveAttribute(
    "data-state",
    "dirty",
  );
  await expect(page.getByTestId("topbar-save-status")).toHaveText(
    "Unsaved changes",
  );
}

function collectOverlapFailures(
  viewport: (typeof viewports)[number],
  geometry: TopbarGeometry,
): string[] {
  const failures: string[] = [];
  if (geometry.city.right > geometry.clock.left + 1) {
    failures.push(
      `${viewport.width}px city cluster overlaps clock cluster: ${JSON.stringify(geometry)}`,
    );
  }
  if (geometry.clock.right > geometry.stats.left + 1) {
    failures.push(
      `${viewport.width}px clock cluster overlaps stats cluster: ${JSON.stringify(geometry)}`,
    );
  }
  if (geometry.cityNameRight > geometry.city.right + 1) {
    failures.push(
      `${viewport.width}px city name overflows the city cluster: ${JSON.stringify(geometry)}`,
    );
  }

  const metrics = geometry.cards.map((card) => card.metric);
  if (
    metrics.length !== 4 ||
    !["money", "population", "wait", "trips"].every((metric) =>
      metrics.includes(metric),
    )
  ) {
    failures.push(
      `${viewport.width}px expected four distinct metric cards, got ${JSON.stringify(metrics)}`,
    );
  }
  for (const card of geometry.cards) {
    if (card.clipped) {
      failures.push(
        `${viewport.width}px ${card.label} card clips its label or values ${JSON.stringify(card.values)}: ${JSON.stringify(geometry)}`,
      );
    }
    if (
      card.box.left < geometry.stats.left - 1 ||
      card.box.right > geometry.stats.right + 1 ||
      card.box.top < -1 ||
      card.box.bottom > HUD_INSET.top + 1
    ) {
      failures.push(
        `${viewport.width}px ${card.label} card leaves the stats cluster or top HUD band: ${JSON.stringify(geometry)}`,
      );
    }
  }
  for (let index = 1; index < geometry.cards.length; index += 1) {
    if (
      geometry.cards[index - 1]!.box.right >
      geometry.cards[index]!.box.left + 1
    ) {
      failures.push(
        `${viewport.width}px metric cards overlap: ${JSON.stringify(geometry.cards)}`,
      );
    }
  }

  for (const [name, box] of [
    ["city", geometry.city],
    ["clock", geometry.clock],
    ["stats", geometry.stats],
  ] as const) {
    if (box.top < -1 || box.bottom > HUD_INSET.top + 1) {
      failures.push(
        `${viewport.width}px ${name} cluster leaves the top HUD band: ${JSON.stringify(geometry)}`,
      );
    }
  }
  return failures;
}

function collectCenteringFailures(
  viewport: (typeof viewports)[number],
  geometry: TopbarGeometry,
  label: string,
): string[] {
  const offset = geometry.clockCenterX - geometry.topbarCenterX;
  if (Math.abs(offset) > 1) {
    return [
      `${viewport.width}px ${label} clock cluster is off-centre by ${offset.toFixed(2)}px: ${JSON.stringify(geometry)}`,
    ];
  }
  return [];
}

function collectRetryFailures(
  viewport: (typeof viewports)[number],
  geometry: TopbarGeometry,
): string[] {
  const failures = collectOverlapFailures(viewport, geometry);
  const chip = geometry.saveChip;
  const retry = geometry.retry;
  if (
    geometry.saveStatus === null ||
    !/^Couldn't save · Retry$/.test(geometry.saveStatus)
  ) {
    failures.push(
      `${viewport.width}px failed chip text is not the real Retry composition: ${JSON.stringify(geometry)}`,
    );
  }
  if (chip.state !== "failed") {
    failures.push(
      `${viewport.width}px failed chip is not the semantic danger state: ${JSON.stringify(geometry)}`,
    );
  }
  if (retry === null) {
    failures.push(
      `${viewport.width}px failed chip has no real Retry button: ${JSON.stringify(geometry)}`,
    );
    return failures;
  }
  if (!retry.focusable) {
    failures.push(
      `${viewport.width}px Retry is not keyboard-focusable: ${JSON.stringify(geometry)}`,
    );
  }
  if (retry.clipped || retry.width <= 0 || retry.height <= 0) {
    failures.push(
      `${viewport.width}px Retry is clipped: ${JSON.stringify(geometry)}`,
    );
  }
  if (
    chip.left < geometry.city.left - 1 ||
    chip.right > geometry.city.right + 1 ||
    chip.top < -1 ||
    chip.bottom > HUD_INSET.top + 1
  ) {
    failures.push(
      `${viewport.width}px save chip leaves the city cluster or HUD band: ${JSON.stringify(geometry)}`,
    );
  }
  if (
    retry.left < chip.left - 1 ||
    retry.right > chip.right + 1 ||
    retry.top < chip.top - 1 ||
    retry.bottom > chip.bottom + 1
  ) {
    failures.push(
      `${viewport.width}px Retry leaves the save chip: ${JSON.stringify(geometry)}`,
    );
  }
  if (
    retry.left < -1 ||
    retry.right > viewport.width + 1 ||
    retry.top < -1 ||
    retry.bottom > viewport.height + 1
  ) {
    failures.push(
      `${viewport.width}px Retry leaves the viewport: ${JSON.stringify(geometry)}`,
    );
  }
  return failures;
}

interface ShelfBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

interface ShelfGeometry {
  topbar: ShelfBox;
  stage: ShelfBox;
  shelf: ShelfBox;
  dock: ShelfBox;
  buttons: Array<{ id: string; box: ShelfBox; clipped: boolean }>;
  shelfClipped: boolean;
  zoomButtons: ShelfBox[];
}

function boxesOverlap(a: ShelfBox, b: ShelfBox): boolean {
  return (
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  );
}

async function shelfGeometry(
  page: import("@playwright/test").Page,
): Promise<ShelfGeometry> {
  return page.evaluate(() => {
    const boxOf = (element: Element): ShelfBox => {
      const box = element.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
      };
    };
    const required = (selector: string): HTMLElement => {
      const element = document.querySelector<HTMLElement>(selector);
      if (element === null) throw new Error(`${selector} is missing`);
      return element;
    };

    const shelf = required('[data-testid="command-shelf"]');
    return {
      topbar: boxOf(required('[data-testid="topbar"]')),
      stage: boxOf(required('canvas[data-runtime-canvas="true"]')),
      shelf: boxOf(shelf),
      dock: boxOf(required('[data-testid="workspace-dock"]')),
      buttons: Array.from(shelf.querySelectorAll("button")).map((button) => ({
        id:
          button.dataset.testid ?? button.textContent?.trim() ?? "shelf button",
        box: boxOf(button),
        clipped:
          button.scrollWidth > button.clientWidth + 1 ||
          button.scrollHeight > button.clientHeight + 1,
      })),
      shelfClipped:
        shelf.scrollWidth > shelf.clientWidth + 1 ||
        shelf.scrollHeight > shelf.clientHeight + 1,
      zoomButtons: [
        '[data-testid="map-zoom-in"]',
        '[data-testid="map-zoom-out"]',
        '[data-testid="map-zoom-fit"]',
      ].map((selector) => boxOf(required(selector))),
    };
  });
}

test("shelf buttons stay unclipped inside the map column and clear of the open dock", async ({
  page,
}) => {
  const failures: string[] = [];

  // All ticket viewports (1024x700, 1280x720, 1440x900), dock open.
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    // Unique per iteration: the runtime refuses a second same-named city.
    await createDefaultCity(
      page,
      `E2E City ${viewport.width}x${viewport.height}`,
    );
    await openCommandDestination(page, "build");
    await settleLayout(page);
    await page.getByTestId("topbar").evaluate(async (topbar) => {
      await Promise.all(
        topbar
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished.catch(() => undefined)),
      );
    });

    const geometry = await shelfGeometry(page);
    const { stage, shelf, dock, topbar } = geometry;
    if (stage.right > dock.left + 1) {
      failures.push(
        `${viewport.width}px canvas overlaps the dock: ${JSON.stringify(geometry)}`,
      );
    }
    if (boxesOverlap(shelf, dock)) {
      failures.push(
        `${viewport.width}px shelf overlaps the dock: ${JSON.stringify(geometry)}`,
      );
    }
    if (boxesOverlap(shelf, topbar)) {
      failures.push(
        `${viewport.width}px shelf overlaps the topbar: ${JSON.stringify(geometry)}`,
      );
    }
    if (geometry.shelfClipped) {
      failures.push(
        `${viewport.width}px shelf clips its content: ${JSON.stringify(geometry)}`,
      );
    }
    if (geometry.buttons.length !== 6) {
      failures.push(
        `${viewport.width}px expected 6 shelf buttons, got ${geometry.buttons.length}`,
      );
    }
    // Bottom HUD band: the shelf sits inside it (above the stage floor,
    // below the band top) and clear of the vertical zoom stack, whose
    // buttons run +, −, Fit down one shared left edge inside the band.
    const bandTop = stage.bottom - HUD_INSET.bottom;
    if (shelf.top < bandTop - 1 || shelf.bottom > stage.bottom + 1) {
      failures.push(
        `${viewport.width}px shelf leaves the bottom HUD band (top ${bandTop}): ${JSON.stringify(geometry)}`,
      );
    }
    if (geometry.zoomButtons.length !== 3) {
      failures.push(
        `${viewport.width}px expected 3 zoom buttons, got ${geometry.zoomButtons.length}`,
      );
    }
    for (const [index, zoom] of geometry.zoomButtons.entries()) {
      if (boxesOverlap(shelf, zoom)) {
        failures.push(
          `${viewport.width}px shelf overlaps zoom button ${index}: ${JSON.stringify(geometry)}`,
        );
      }
      if (zoom.top < bandTop - 1 || zoom.bottom > stage.bottom + 1) {
        failures.push(
          `${viewport.width}px zoom button ${index} leaves the bottom HUD band: ${JSON.stringify(geometry)}`,
        );
      }
      const previous = geometry.zoomButtons[index - 1];
      if (previous !== undefined) {
        if (zoom.top < previous.bottom - 1) {
          failures.push(
            `${viewport.width}px zoom buttons are not a vertical stack: ${JSON.stringify(geometry)}`,
          );
        }
        if (Math.abs(zoom.left - geometry.zoomButtons[0]!.left) > 1) {
          failures.push(
            `${viewport.width}px zoom buttons do not share one left edge: ${JSON.stringify(geometry)}`,
          );
        }
      }
    }
    for (const button of geometry.buttons) {
      const { box } = button;
      if (button.clipped) {
        failures.push(
          `${viewport.width}px ${button.id} clips its content: ${JSON.stringify(geometry)}`,
        );
      }
      if (box.width < 43.5 || box.height < 43.5) {
        failures.push(
          `${viewport.width}px ${button.id} is smaller than 44px: ${JSON.stringify(geometry)}`,
        );
      }
      if (
        box.left < stage.left - 1 ||
        box.right > stage.right + 1 ||
        box.top < stage.top - 1 ||
        box.bottom > stage.bottom + 1
      ) {
        failures.push(
          `${viewport.width}px ${button.id} leaves the map column: ${JSON.stringify(geometry)}`,
        );
      }
      if (
        box.left < -1 ||
        box.right > viewport.width + 1 ||
        box.top < -1 ||
        box.bottom > viewport.height + 1
      ) {
        failures.push(
          `${viewport.width}px ${button.id} leaves the viewport: ${JSON.stringify(geometry)}`,
        );
      }
    }
    // Hit-testing: every shelf and zoom button centre must resolve to
    // the button itself (or a descendant), never the shelf/zoom chrome
    // or the map beneath.
    const missedHits = await page.evaluate(() => {
      const isHit = (element: Element): boolean => {
        const rect = element.getBoundingClientRect();
        const target = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return target === element || element.contains(target);
      };
      const missed: string[] = [];
      document
        .querySelectorAll<HTMLButtonElement>(
          '[data-testid="command-shelf"] button',
        )
        .forEach((button) => {
          if (!isHit(button)) missed.push(button.dataset.testid ?? "shelf");
        });
      for (const id of ["map-zoom-in", "map-zoom-out", "map-zoom-fit"]) {
        const element = document.querySelector(`[data-testid="${id}"]`);
        if (element === null || !isHit(element)) missed.push(id);
      }
      return missed;
    });
    for (const id of missedHits) {
      failures.push(
        `${viewport.width}px ${id} is not the hit target at its centre`,
      );
    }
  }

  expect(failures).toEqual([]);
});

test("topbar clusters and metric cards stay readable at supported desktop widths", async ({
  page,
}) => {
  // Four real city creations per run; the clock-cluster sibling carries the
  // same budget for its loop.
  test.setTimeout(180_000);
  const failures: string[] = [];

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    // A width×height suffix keeps iterations unique (the runtime refuses
    // duplicate names) while preserving the long-name stress.
    const cityName = `${LONG_CITY_NAME} ${viewport.width}x${viewport.height}`;
    await createDefaultCity(page, cityName);
    await expect(page.getByTestId("topbar")).toBeVisible();
    await expect(page.getByTestId("topbar-save-status")).toHaveText(
      /^Saved \d+ (s|min) ago$/,
    );

    const geometry = await topbarGeometry(page);
    if (viewport.width === 1440) {
      expect(
        geometry.cards.map((card) => card.iconVisible),
        "1440px keeps the decorative metric icons",
      ).toEqual([true, true, true, true]);
    }
    failures.push(...collectOverlapFailures(viewport, geometry));
    failures.push(
      ...collectCenteringFailures(viewport, geometry, "long city name"),
    );
    expect(geometry.cityNameTitle).toBe(cityName);

    await applyDirtyFixture(page);
    await applyLongValueFixture(page);
    const stressed = await topbarGeometry(page);
    expect(stressed.cards.map((card) => card.metric)).toEqual([
      "money",
      "population",
      "wait",
      "trips",
    ]);
    expect(
      stressed.cards.find((card) => card.metric === "money")?.values,
    ).toEqual(
      expect.arrayContaining(["$-2,147,483,648", "−$4,294,967,295 / day"]),
    );
    expect(
      stressed.cards.find((card) => card.metric === "wait")?.values,
    ).toEqual(["1 h 12 min"]);
    expect(
      stressed.cards.find((card) => card.metric === "trips")?.values,
    ).toEqual(["1000 unserved", "3000 late"]);
    expect(stressed.saveStatus).toBe("Unsaved changes");
    failures.push(...collectOverlapFailures(viewport, stressed));
    failures.push(
      ...collectCenteringFailures(
        viewport,
        stressed,
        "stressed long city name",
      ),
    );
    expect(
      stressed.cityNameWidth,
      `${viewport.width}px city name keeps a usable ellipsized width: ${JSON.stringify(stressed)}`,
    ).toBeGreaterThanOrEqual(40);

    // The topbar is viewport-wide while the dock overlays the map below it;
    // the four cards must still fit with the dock open.
    if (viewport.width === 1440) {
      await page.getByTestId("topbar-metric-trips").click();
      await expect(page.getByTestId("workspace-dock")).toBeVisible();
      const docked = await topbarGeometry(page);
      failures.push(...collectOverlapFailures(viewport, docked));
      failures.push(...collectCenteringFailures(viewport, docked, "dock open"));
      await page.getByRole("button", { name: "Close Data" }).click();
    }
  }

  expect(failures).toEqual([]);
});

test("creative money card keeps its sparkle visible and unclipped at supported widths", async ({
  page,
}) => {
  // Three real city creations; each width exercises a different compact tier
  // (1024/1280 hide the Standard icons, 1440 shows them all).
  test.setTimeout(180_000);
  const failures: string[] = [];

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await createDefaultCity(
      page,
      `Creative City ${viewport.width}x${viewport.height}`,
      "crossroads",
      "webgpu",
      "small",
      "creative",
    );
    const geometry = await topbarGeometry(page);
    const money = geometry.cards.find((card) => card.metric === "money");
    expect(money?.label).toBeNull();
    expect(money?.values).toEqual(["Creative", "building is free"]);
    expect(
      money?.iconVisible,
      `${viewport.width}px creative sparkle stays visible`,
    ).toBe(true);
    if (viewport.width < 1400) {
      expect(
        geometry.cards
          .filter((card) => card.metric !== "money")
          .map((card) => card.iconVisible),
        `${viewport.width}px compact siblings keep their icons hidden`,
      ).toEqual([false, false, false]);
    }
    failures.push(...collectOverlapFailures(viewport, geometry));
  }

  expect(failures).toEqual([]);
});

test("clock cluster stays centred through pause, speed and dock changes", async ({
  page,
}) => {
  // Two city creations (short and long names) per matrix viewport.
  test.setTimeout(180_000);
  const failures: string[] = [];

  const measure = async (
    viewport: (typeof viewports)[number],
    label: string,
  ): Promise<void> => {
    // Cluster entrance animations run with `backwards` fill; settle them
    // before measuring centres.
    await page.getByTestId("topbar").evaluate(async (topbar) => {
      await Promise.all(
        topbar
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished.catch(() => undefined)),
      );
    });
    const geometry = await topbarGeometry(page);
    failures.push(...collectCenteringFailures(viewport, geometry, label));
  };

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    for (const cityName of ["E2E City", LONG_CITY_NAME] as const) {
      const nameKind = cityName === LONG_CITY_NAME ? "long" : "short";
      // Unique per iteration: the runtime refuses duplicate names.
      await createDefaultCity(
        page,
        `${cityName} ${viewport.width}x${viewport.height}`,
      );
      await expect(page.getByTestId("topbar-save-status")).toHaveText(
        /^Saved \d+ (s|min) ago$/,
      );
      await measure(viewport, `${nameKind} city name`);

      // The sandbox starts paused, so the first click resumes.
      const pause = page.locator('[data-action="pause"]');
      await expect(pause).toHaveAccessibleName("Resume");
      await pause.click();
      await expect(pause).toHaveAccessibleName("Pause");
      await measure(viewport, `${nameKind} name resumed`);
      await pause.click();
      await expect(pause).toHaveAccessibleName("Resume");
      await measure(viewport, `${nameKind} name paused again`);

      for (const speed of ["2x", "4x", "1x"] as const) {
        const speedButton = page.getByRole("button", { name: speed });
        await speedButton.click();
        // Speed selection is asynchronous; wait until it takes effect so the
        // settled layout is what gets measured.
        await expect(speedButton).toHaveAttribute("aria-pressed", "true");
        await measure(viewport, `${nameKind} name speed ${speed}`);
      }

      await openCommandDestination(page, "build");
      await measure(viewport, `${nameKind} name dock open`);
      await page.getByRole("button", { name: "Close Build" }).click();
      await expect(page.getByTestId("workspace-dock")).toHaveCount(0);
      await measure(viewport, `${nameKind} name dock closed`);
    }
  }

  expect(failures).toEqual([]);
});

test("real failed save keeps one focusable Retry chip at supported widths", async ({
  page,
}, testInfo) => {
  // Four real city creations plus real failing/recovering store writes;
  // the clock-cluster sibling carries the same budget for its loop.
  test.setTimeout(180_000);
  await installOneShotCitySaveFailure(page);
  const failures: string[] = [];

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    // Unique per iteration: the runtime refuses duplicate names.
    await createDefaultCity(
      page,
      `${LONG_CITY_NAME} ${viewport.width}x${viewport.height}`,
    );
    await applyDirtyFixture(page);
    await openCommandDestination(page, "city");
    await armOneShotCitySaveFailure(page);
    await page.getByRole("button", { name: "Save Now" }).click();

    const status = page.getByTestId("topbar-save-status");
    await expect(status).toHaveAttribute("data-state", "failed");
    await expect(status).toHaveText(/^Couldn't save\u00a0· Retry$/);
    await expect(
      page.getByRole("button", { name: "Retry", exact: true }),
    ).toHaveCount(1);

    const geometry = await topbarGeometry(page);
    failures.push(...collectRetryFailures(viewport, geometry));
    failures.push(
      ...collectCenteringFailures(viewport, geometry, "failed-save Retry"),
    );

    const retry = status.getByRole("button", { name: "Retry", exact: true });
    await retry.focus();
    expect(
      await retry.evaluate((element) => element === document.activeElement),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(
        `retry-chip-${viewport.width}x${viewport.height}.png`,
      ),
    });

    // Recover through the real store so the next viewport starts clean.
    await retry.click();
    await expect(status).toHaveAttribute("data-state", "saved");
  }

  expect(failures).toEqual([]);
});

test("dirty browser leave asks for confirmation after user activation", async ({
  page,
}) => {
  await createDefaultCity(page);
  await applyDirtyFixture(page);
  const dialogPromise = page.waitForEvent("dialog");
  void page.reload().catch(() => null);
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();

  const pause = page.getByRole("button", { name: "Pause", exact: true });
  if (await pause.isVisible()) await pause.click();
  await openCommandDestination(page, "city");
  await page.getByRole("button", { name: "Save Now" }).click();
  await expect(page.getByTestId("city-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );
  let prompted = false;
  page.once("dialog", async (event) => {
    prompted = true;
    await event.dismiss();
  });
  await page.reload();
  expect(prompted).toBe(false);
});

/** Painted-column profile of the pause button's icon element, measured from
 *  a real screenshot: the share of each column's rows that differ from the
 *  button's own background. This reads painted geometry, not markup, so a
 *  missing font glyph (empty rectangle) fails instead of passing on aria. */
async function pauseIconProfile(
  page: import("@playwright/test").Page,
): Promise<{
  columns: number[];
  width: number;
  height: number;
  centerOffsetX: number;
  centerOffsetY: number;
}> {
  // Cluster entrance animations run with `backwards` fill and the button can
  // still be moving/fading in; settle them before measuring or painting
  // (same wait as the clock-centre measurements above).
  await page.getByTestId("topbar").evaluate(async (topbar) => {
    await Promise.all(
      topbar
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
  const button = page.locator('[data-action="pause"]');
  const icon = button.locator(".ctrl-pause-icon, span[aria-hidden='true']");
  const buttonBox = await button.boundingBox();
  const iconBox = await icon.boundingBox();
  expect(buttonBox, "pause button box").not.toBeNull();
  expect(iconBox, "pause icon box").not.toBeNull();
  const pad = 8;
  const png = await decodePng(
    await page.screenshot({
      clip: {
        x: iconBox!.x - pad,
        y: iconBox!.y - pad,
        width: iconBox!.width + pad * 2,
        height: iconBox!.height + pad * 2,
      },
    }),
  );
  // The clip's padding ring can fall just outside the circular button onto
  // the card behind it, so the button's fill is the modal color of the clip
  // (a solid circle always dominates its 29x32 sample), not a corner sample.
  const at = (x: number, y: number): [number, number, number] => {
    const offset = (y * png.width + x) * 4;
    return [png.data[offset]!, png.data[offset + 1]!, png.data[offset + 2]!];
  };
  const colorCounts = new Map<number, number>();
  for (let i = 0; i < png.width * png.height; i += 1) {
    const offset = i * 4;
    const key =
      (png.data[offset]! << 16) |
      (png.data[offset + 1]! << 8) |
      png.data[offset + 2]!;
    colorCounts.set(key, (colorCounts.get(key) ?? 0) + 1);
  }
  let bgKey = 0;
  let bgCount = 0;
  for (const [key, count] of colorCounts) {
    if (count > bgCount) {
      bgKey = key;
      bgCount = count;
    }
  }
  const bg = [(bgKey >> 16) & 0xff, (bgKey >> 8) & 0xff, bgKey & 0xff];
  const painted = (x: number, y: number): boolean => {
    const [r, g, b] = at(x, y);
    const distance = Math.hypot(r - bg[0]!, g - bg[1]!, b - bg[2]!);
    return distance > 60;
  };
  const w = Math.round(iconBox!.width);
  const h = Math.round(iconBox!.height);
  const columns: number[] = [];
  for (let x = 0; x < w; x += 1) {
    let count = 0;
    for (let y = 0; y < h; y += 1) {
      if (painted(pad + x, pad + y)) count += 1;
    }
    columns.push(count / h);
  }
  return {
    columns,
    width: w,
    height: h,
    centerOffsetX:
      iconBox!.x + iconBox!.width / 2 - (buttonBox!.x + buttonBox!.width / 2),
    centerOffsetY:
      iconBox!.y + iconBox!.height / 2 - (buttonBox!.y + buttonBox!.height / 2),
  };
}

test("pause and resume paint deterministic icon geometry, not a font glyph", async ({
  page,
}) => {
  await createDefaultCity(page, "Pause Icon Geometry");
  const pause = page.locator('[data-action="pause"]');

  // The sandbox starts paused: the button resumes, so it must paint a
  // right-pointing play triangle — dense on the left, empty on the right.
  await expect(pause).toHaveAccessibleName("Resume");
  const play = await pauseIconProfile(page);
  expect(Math.abs(play.centerOffsetX)).toBeLessThanOrEqual(1);
  expect(Math.abs(play.centerOffsetY)).toBeLessThanOrEqual(1);
  expect(play.columns.length).toBeGreaterThanOrEqual(8);
  const leftThird = play.columns.slice(0, 3);
  const rightThird = play.columns.slice(-3);
  for (const fraction of leftThird) {
    expect(fraction, "play triangle left columns painted").toBeGreaterThan(0.5);
  }
  for (const fraction of rightThird) {
    expect(fraction, "play triangle right columns empty").toBeLessThan(0.35);
  }

  // Resumed: the button pauses, so it must paint two vertical bars — two
  // painted runs separated by an unpainted gap, all the way down.
  await pause.click();
  await expect(pause).toHaveAccessibleName("Pause");
  const bars = await pauseIconProfile(page);
  expect(Math.abs(bars.centerOffsetX)).toBeLessThanOrEqual(1);
  expect(Math.abs(bars.centerOffsetY)).toBeLessThanOrEqual(1);
  const runs: Array<{ painted: boolean; length: number }> = [];
  for (const fraction of bars.columns) {
    const painted = fraction > 0.5;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.painted === painted) {
      last.length += 1;
    } else {
      runs.push({ painted, length: 1 });
    }
  }
  const paintedRuns = runs.filter((run) => run.painted);
  const gapRuns = runs.filter((run) => !run.painted);
  expect(paintedRuns.length, "pause icon painted bar count").toBe(2);
  for (const run of paintedRuns) {
    expect(run.length, "pause icon bar width").toBeGreaterThanOrEqual(3);
  }
  expect(
    gapRuns.some((run) => run.length >= 2),
    "pause icon gap between bars",
  ).toBe(true);
});

/** Windows High Contrast / forced-colors: gradients are stripped and
 *  author colors are forced, so a glyph painted only via CSS gradient or
 *  a forced matching fill disappears. The icon must still paint
 *  discernible geometry measured from real screenshots. */
test("pause and resume keep a painted icon under forced colors", async ({
  page,
}) => {
  await createDefaultCity(page, "Forced Colors Icon");
  await page.emulateMedia({ forcedColors: "active" });
  const pause = page.locator('[data-action="pause"]');

  await expect(pause).toHaveAccessibleName("Resume");
  const play = await pauseIconProfile(page);
  const playPainted = play.columns.filter((f) => f > 0.5).length;
  expect(
    playPainted,
    "resume icon paints something under forced colors",
  ).toBeGreaterThanOrEqual(3);
  expect(
    Math.max(...play.columns) - Math.min(...play.columns),
    "resume icon is a discernible shape, not a solid block",
  ).toBeGreaterThan(0.3);

  await pause.click();
  await expect(pause).toHaveAccessibleName("Pause");
  const bars = await pauseIconProfile(page);
  const runs: Array<{ painted: boolean; length: number }> = [];
  for (const fraction of bars.columns) {
    const painted = fraction > 0.5;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.painted === painted) {
      last.length += 1;
    } else {
      runs.push({ painted, length: 1 });
    }
  }
  expect(
    runs.filter((run) => run.painted).length,
    "pause icon still paints two bars under forced colors",
  ).toBe(2);
});
