import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  DATABASE_VERSION,
  DEFAULT_DATABASE_NAME,
} from "../../src/persistence/indexedDbCitySaveStore";
import {
  armOneShotCitySaveFailure,
  clickMapTile,
  createDefaultCity,
  dragMapTiles,
  hoverMapTile,
  installOneShotCitySaveFailure,
  openCommandDestination,
  runtimeSnapshot,
  sampleTilePixels,
  selectBuildLeaf,
  settleLayout,
} from "./helpers";

const DOCK_WIDE_DATE_ROW_ID = "dock-overflow-wide";
const DOCK_LAST_ROW_ID = "dock-overflow-01";

// Minimal CitySaveRecords: the dock list reads only city metadata, never the
// snapshot, so stub snapshots are enough to exercise real overflow layout.
async function seedDockOverflowCities(page: Page): Promise<void> {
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
        const store = transaction.objectStore("cities");
        // Local noon keeps the wide Sep 30/12:59 label stable across timezones.
        const rows = [
          {
            id: "dock-overflow-wide",
            name: `WideDate${"w".repeat(48)}`,
            savedAt: new Date(2020, 8, 30, 12, 59).toISOString(),
          },
          ...Array.from({ length: 3 }, (_, offset) => {
            const index = offset + 1;
            const savedAt = new Date(Date.UTC(2020, 0, index)).toISOString();
            return {
              id: `dock-overflow-${String(index).padStart(2, "0")}`,
              name: `DockOverflow${"o".repeat(48)}${index}`,
              savedAt,
            };
          }),
        ];
        for (const row of rows) {
          store.put(
            {
              city: {
                id: row.id,
                name: row.name,
                createdAt: row.savedAt,
                templateId: "crossroads",
                chapter: null,
              },
              savedAt: row.savedAt,
              snapshot: {},
            },
            row.id,
          );
        }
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

// A malformed snapshot ({}) fails WASM restore as unsupportedSchema, which
// is enough to raise the named load-failure card; the healthy row is a real
// city created through the UI so its Load/Delete pair is genuine.
const LOAD_FAILURE_LONG_NAME = `Damaged${"d".repeat(392)}`;

async function seedLoadFailureCity(page: Page): Promise<void> {
  await page.evaluate(
    async ({ databaseName, databaseVersion, longName }) => {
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
        const store = transaction.objectStore("cities");
        store.put(
          {
            city: {
              id: "load-fail-long",
              name: longName,
              createdAt: "2026-08-12T00:00:00.000Z",
              templateId: "crossroads",
              chapter: null,
            },
            savedAt: "2026-08-12T00:00:00.000Z",
            snapshot: {},
          },
          "load-fail-long",
        );
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    },
    {
      databaseName: DEFAULT_DATABASE_NAME,
      databaseVersion: DATABASE_VERSION,
      longName: LOAD_FAILURE_LONG_NAME,
    },
  );
}

test("a very long unbroken city name ellipsizes inside the Continue button", async ({
  page,
}) => {
  await createDefaultCity(page, "A".repeat(80));
  await page.reload();

  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  const card = library.locator(".city-library-card");
  const continueButton = library.getByRole("button", { name: /Continue/ });
  await expect(continueButton).toBeVisible();

  // The button stays inside the card and clips the unbroken name instead of
  // overflowing it.
  const cardBox = await card.boundingBox();
  const buttonBox = await continueButton.boundingBox();
  expect(cardBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  expect(buttonBox!.x).toBeGreaterThanOrEqual(cardBox!.x);
  expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(
    cardBox!.x + cardBox!.width + 1,
  );
  expect(
    await continueButton.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
});

test("Continue button keeps visible space between the label and the city name", async ({
  page,
}) => {
  await createDefaultCity(page);
  await page.reload();

  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  const continueButton = library.getByRole("button", { name: /Continue/ });
  await expect(continueButton).toBeVisible();

  // The whitespace-only text between "Continue" and the nested name span
  // must still leave a visible separation inside the action label.
  const pixelGap = await continueButton.evaluate((button) => {
    const label = button.querySelector(".city-library-action-label")!;
    const text = Array.from(label.childNodes).find(
      (node) =>
        node.nodeType === Node.TEXT_NODE &&
        (node.textContent?.trim().length ?? 0) > 0,
    ) as Text;
    const name = button.querySelector(".city-library-continue-name")!;
    const labelRange = document.createRange();
    // Trim the trailing whitespace so the range ends at the last visible
    // glyph instead of at the space that provides the separation.
    const end = text.textContent!.search(/\s*$/);
    labelRange.setStart(text, text.textContent!.search(/\S/));
    labelRange.setEnd(text, end === -1 ? text.textContent!.length : end);
    const labelRect = labelRange.getBoundingClientRect();
    const nameRect = name.getBoundingClientRect();
    return nameRect.left - labelRect.right;
  });
  expect(pixelGap).toBeGreaterThanOrEqual(2);
});

test("a failed city with a very long unbroken name keeps the library list usable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  // The healthy city is real: created through the UI so its row keeps a
  // genuine Load/Delete pair (a stub snapshot could never open).
  await createDefaultCity(page, "Healthy City");
  await seedLoadFailureCity(page);
  await page.reload();

  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();

  // The malformed snapshot fails to restore: the named card owns the
  // error and the row keeps its "Can't open" badge with Delete only.
  await page
    .getByRole("button", { name: `Load ${LOAD_FAILURE_LONG_NAME}` })
    .click();
  const alert = page.getByTestId("city-load-failure");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(
    `${LOAD_FAILURE_LONG_NAME} couldn't be opened`,
  );
  await expect(alert).toContainText("still available");
  await expect(page.getByTestId("city-load-badge-load-fail-long")).toHaveText(
    "Can't open",
  );

  // The healthy row is untouched by the failure: Load stays and no badge
  // appears on it.
  const healthyRow = page.locator("[data-testid^='city-row-']").filter({
    has: page.getByRole("button", { name: "Rename Healthy City" }),
  });
  await expect(
    healthyRow.getByRole("button", { name: "Load Healthy City" }),
  ).toBeVisible();
  await expect(healthyRow.locator(".city-load-badge")).toHaveCount(0);

  // The alert is height-bounded, and the name's own ellipsized span keeps
  // the whole message — failure suffix and Delete guidance — inside the
  // visible body with no scrolling required. Both a normal and a short
  // viewport must hold: at 600px the fixed card content leaves under 100px
  // for the list, so the card scrolls while the list keeps its floor.
  const nameSpan = alert.locator(".city-load-failure-name").first();
  await expect(nameSpan).toHaveAttribute("title", LOAD_FAILURE_LONG_NAME);
  expect(
    await nameSpan.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    ),
  ).toBe(true);

  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1024, height: 600 },
  ]) {
    await page.setViewportSize(viewport);

    const alertBox = await alert.boundingBox();
    expect(alertBox).not.toBeNull();
    expect(alertBox!.height).toBeLessThanOrEqual(200);
    const body = alert.locator(".city-load-failure-body");
    expect(
      await body.evaluate(
        (element) => element.scrollHeight <= element.clientHeight + 1,
      ),
    ).toBe(true);

    // The list keeps usable height and stays a scroll region; every row's
    // Delete stays reachable: scroll the list if needed, then the button
    // must sit inside its visible box and inside the viewport.
    const list = page.getByTestId("city-list");
    const listBox = await list.boundingBox();
    expect(listBox).not.toBeNull();
    expect(listBox!.height).toBeGreaterThanOrEqual(100);
    expect(
      await list.evaluate((element) => getComputedStyle(element).overflowY),
    ).toBe("auto");

    const deletes = list.locator("[data-testid^='city-delete-']");
    await expect(deletes).toHaveCount(2);
    for (const del of await deletes.all()) {
      await del.scrollIntoViewIfNeeded();
      const box = await del.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThan(0);
      expect(box!.height).toBeGreaterThan(0);
      expect(box!.y).toBeGreaterThanOrEqual(listBox!.y - 1);
      expect(box!.y + box!.height).toBeLessThanOrEqual(
        listBox!.y + listBox!.height + 1,
      );
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
    }
  }
});

test("a malformed last-played save fails Continue and the next Continue opens the healthy city", async ({
  page,
}) => {
  // The healthy city is created through the UI so its fallback open is a
  // genuine restore; the malformed row's fixed seed date is months older
  // than this save, so recency alone would never pick it — only the
  // last-played preference can make it the first Continue target.
  await createDefaultCity(page, "Healthy Harbor");
  const healthyId = (await runtimeSnapshot(page)).persistence.activeCity?.id;
  expect(healthyId).toBeTruthy();
  await seedLoadFailureCity(page);

  // App reads the last-played preference once at mount, so the override
  // must be in place before the reload that follows the seed.
  await page.evaluate((cityId) => {
    window.localStorage.setItem("caelum.lastPlayedCityId", cityId);
  }, "load-fail-long");
  await page.reload();

  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  const malformedRow = page.getByTestId("city-row-load-fail-long");
  const healthyRow = page.getByTestId(`city-row-${healthyId}`);
  const continueButton = library.getByRole("button", { name: /^Continue / });

  // Recency check: the malformed row really is the older save, proving the
  // Continue card below names it through last-played, not newest-first.
  const malformedSavedAt = await malformedRow
    .locator("time")
    .getAttribute("datetime");
  const healthySavedAt = await healthyRow
    .locator("time")
    .getAttribute("datetime");
  expect(malformedSavedAt).toBeTruthy();
  expect(healthySavedAt).toBeTruthy();
  expect(new Date(malformedSavedAt!).getTime()).toBeLessThan(
    new Date(healthySavedAt!).getTime(),
  );
  await expect(
    continueButton.locator(".city-library-continue-name"),
  ).toHaveText(LOAD_FAILURE_LONG_NAME);

  // The failed open keeps the library up: the named alert owns the error,
  // the row wears its "Can't open" badge with Delete only, and the healthy
  // row is untouched.
  await continueButton.click();
  const alert = page.getByTestId("city-load-failure");
  await expect(alert).toBeVisible();
  await expect(alert).toHaveAttribute("role", "alert");
  await expect(alert).toContainText(
    `${LOAD_FAILURE_LONG_NAME} couldn't be opened`,
  );
  await expect(alert).toContainText("still available");
  await expect(alert).toContainText("or open another city");
  await expect(page.getByTestId("city-load-badge-load-fail-long")).toHaveText(
    "Can't open",
  );
  await expect(malformedRow).toBeVisible();
  await expect(
    malformedRow.getByRole("button", { name: /^Load / }),
  ).toHaveCount(0);
  await expect(page.getByTestId("city-delete-load-fail-long")).toBeVisible();
  await expect(
    healthyRow.getByRole("button", { name: "Load Healthy Harbor" }),
  ).toBeVisible();
  await expect(healthyRow.locator(".city-load-badge")).toHaveCount(0);

  // No reload between the failed Continue and the fallback: the session's
  // failed marks must still be live when the re-targeted Continue is hit.
  // With the malformed city marked, Continue names the healthy city.
  await expect(
    continueButton.locator(".city-library-continue-name"),
  ).toHaveText("Healthy Harbor");
  await continueButton.click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Healthy Harbor",
  );
  await expect
    .poll(async () => (await runtimeSnapshot(page)).persistence.activeCity?.id)
    .toBe(healthyId);
});

test("Save Now persists changed gameplay through reload and Continue", async ({
  page,
}) => {
  // Two real city creations plus library reloads; the autosave sibling
  // carries the same budget for its real-store workload.
  test.setTimeout(120_000);
  await createDefaultCity(page, "Browser Smoke A");

  const topbar = page.getByTestId("topbar");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");

  await selectBuildLeaf(page, "zones", "residential");
  await dragMapTiles(page, canvas, { x: 5, y: 1 }, { x: 6, y: 1 });

  await selectBuildLeaf(page, "buildings", "smallHouse");
  await clickMapTile(canvas, { x: 5, y: 1 });
  await expect(topbar.getByText("$116,000")).toBeVisible();

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 1, y: 1 }, { x: 3, y: 1 });
  await expect(topbar.getByText("$115,700")).toBeVisible();

  const timeReadout = topbar.locator(".readout", { hasText: "Time" });
  const clockValue = timeReadout.locator(".readout-value");

  await page.getByRole("button", { name: "Resume" }).click();
  await expect
    .poll(async () => (await clockValue.textContent())?.trim() ?? "")
    .toMatch(/^Day 1 (?!00:00$)\d{2}:\d{2}$/);

  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();

  const beforeSave = (await runtimeSnapshot(page)).state;
  const savedTime = beforeSave.time;
  expect(savedTime).toBeGreaterThan(0);
  expect(beforeSave.budget).toBe(115_700);

  await openCommandDestination(page, "city");
  const cityPanel = page.getByTestId("panel-city");

  await cityPanel.getByRole("button", { name: "Save Now" }).click();
  await expect(cityPanel.getByTestId("city-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );

  await cityPanel.getByRole("button", { name: "New City" }).click();
  await page.getByLabel("City name").fill("Browser Smoke B");
  // A different template than city A's Crossroads so a defaulted or
  // misassigned templateId cannot pass the row-label checks below.
  await page.getByRole("radio", { name: "Small Town" }).check();
  await page.getByRole("button", { name: /^Create city\b/i }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await openCommandDestination(page, "city");
  await expect(page.getByTestId("active-city-name")).toHaveText(
    "Browser Smoke B",
  );
  const cityBSavedAt = (await runtimeSnapshot(page)).persistence.activeCity
    ?.savedAt;
  expect(cityBSavedAt).toBeTruthy();

  await page.reload();

  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();

  // Illustrated key art and live brand on the library screen.
  await expect(library).toHaveCSS("background-image", /city-library\.webp/);
  await expect(library.getByText("Caelum", { exact: true })).toBeVisible();
  await expect(library.locator("img[src*='app-icon']")).toBeVisible();

  // Row names are visible text with a pencil-activated editor; the pencils
  // carry the unique per-city labels used to pick each row.
  await expect(
    page.getByRole("button", { name: "Rename Browser Smoke A" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Rename Browser Smoke B" }),
  ).toBeVisible();

  // Every row shows a colored initial avatar and its saved timestamp.
  const rowA = page.locator("[data-testid^='city-row-']").filter({
    has: page.getByRole("button", {
      name: "Rename Browser Smoke A",
      exact: true,
    }),
  });
  const rowB = page.locator("[data-testid^='city-row-']").filter({
    has: page.getByRole("button", {
      name: "Rename Browser Smoke B",
      exact: true,
    }),
  });
  const rowAId = await rowA.getAttribute("data-testid");
  expect(rowAId).toMatch(/^city-row-/);
  const avatarA = page.getByTestId(rowAId!).getByTestId("city-avatar");
  await expect(avatarA).toHaveText("B");
  await expect(rowB.getByTestId("city-avatar")).toHaveText("B");
  // Each row carries its own template label: A was created on Crossroads,
  // B on Small Town, so a metadata default or wrong-row assignment fails.
  await expect(rowA.locator(".city-template")).toHaveText("Crossroads");
  await expect(rowB.locator(".city-template")).toHaveText("Small Town");
  await expect(rowA.locator("time")).toBeVisible();
  await expect(rowB.locator("time")).toBeVisible();
  // The Continue card names and timestamps the newest save — the actual
  // savedAt recorded before the reload, not just any visible time.
  const continueCard = library.getByRole("button", {
    name: /^Continue Browser Smoke B/,
  });
  await expect(continueCard.locator("time[datetime]")).toHaveAttribute(
    "datetime",
    cityBSavedAt!,
  );

  // Renaming updates the initial, but the avatar color stays derived from
  // the stable city id, not the editable name.
  const colorBeforeRename = await avatarA.evaluate(
    (element) => element.style.backgroundColor,
  );
  expect(colorBeforeRename).not.toBe("");
  await page.getByRole("button", { name: "Rename Browser Smoke A" }).click();
  const renameA = page.getByRole("textbox", { name: "Rename Browser Smoke A" });
  await renameA.fill("Zephyr Smoke");
  await renameA.press("Enter");
  await expect(avatarA).toHaveText("Z");
  expect(
    await avatarA.evaluate((element) => element.style.backgroundColor),
  ).toBe(colorBeforeRename);

  // Continue names the actual newest saved city; the two saved cities keep
  // distinct names so a hard-coded label cannot pass.
  await page.getByRole("button", { name: "Continue Browser Smoke B" }).click();
  await openCommandDestination(page, "city");
  await expect(page.getByTestId("active-city-name")).toHaveText(
    "Browser Smoke B",
  );

  await page.getByRole("button", { name: "Load Zephyr Smoke" }).click();
  await expect
    .poll(async () => {
      const current = await runtimeSnapshot(page);
      return {
        activeCity: current.persistence.activeCity?.name ?? null,
        busy: current.persistence.busy,
        activeCommandDestination: current.ui.activeCommandDestination,
        camera: current.camera,
      };
    })
    .toEqual({
      activeCity: "Zephyr Smoke",
      busy: false,
      activeCommandDestination: null,
      camera: null,
    });
  // Loading from the open City dock closes the dock and remounts the canvas
  // so the loaded map opens at canonical Fit for the full stage.
  await expect(page.getByTestId("workspace-dock")).toHaveCount(0);
  await settleLayout(page);
  const loadedCanvasBox = await canvas.boundingBox();
  const stageBox = await page.getByTestId("game-stage").boundingBox();
  const loadedMap = (await runtimeSnapshot(page)).state.map;
  expect(loadedCanvasBox).not.toBeNull();
  expect(stageBox).not.toBeNull();
  expect(
    Math.abs(loadedCanvasBox!.width - stageBox!.width),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(loadedCanvasBox!.height - stageBox!.height),
  ).toBeLessThanOrEqual(1);

  // Verify the rendered frame (via debugCaptureFrame pixel sampling) and the
  // host's drawn pointer transform both reflect full-stage canonical Fit.
  await page.mouse.move(2, 2);
  const [roadPixel, grassPixel] = await sampleTilePixels(page, [
    { tile: { x: 2, y: 1 }, dx: 0, dy: 0 },
    { tile: { x: 0, y: 0 }, dx: 0, dy: 0 },
  ]);
  expect(roadPixel).not.toBeNull();
  expect(grassPixel).not.toBeNull();
  expect(roadPixel).not.toEqual(grassPixel);

  for (const corner of [
    { x: 0, y: 0 },
    { x: loadedMap.width - 1, y: loadedMap.height - 1 },
  ]) {
    await expect
      .poll(async () => {
        await hoverMapTile(canvas, corner);
        return (await runtimeSnapshot(page)).ui.hoverTile;
      })
      .toEqual(corner);
  }
  await openCommandDestination(page, "city");
  await expect(page.getByTestId("active-city-name")).toHaveText("Zephyr Smoke");

  const restoredA = (await runtimeSnapshot(page)).state;
  const tileAt = (x: number, y: number) =>
    restoredA.map.tiles.find((tile) => tile.x === x && tile.y === y);

  expect(tileAt(1, 1)?.kind).toBe("road");
  expect(tileAt(2, 1)?.kind).toBe("road");
  expect(tileAt(3, 1)?.kind).toBe("road");
  expect([...(tileAt(2, 1)?.roadConnections ?? [])].sort()).toEqual([
    "east",
    "west",
  ]);

  expect(tileAt(5, 1)?.area).toBe("residential");
  expect(
    restoredA.buildings.some(
      (building) =>
        building.type === "smallHouse" &&
        building.origin.x === 5 &&
        building.origin.y === 1,
    ),
  ).toBe(true);

  expect(restoredA.budget).toBe(115_700);
  expect(restoredA.time).toBe(savedTime);

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 1, y: 2 }, { x: 3, y: 2 });
  await expect(page.getByTestId("topbar").getByText("$115,400")).toBeVisible();

  const continued = (await runtimeSnapshot(page)).state;
  const continuedTileAt = (x: number, y: number) =>
    continued.map.tiles.find((tile) => tile.x === x && tile.y === y);
  expect(continuedTileAt(1, 1)?.roadConnections).toContain("south");
  expect(continuedTileAt(1, 2)?.roadConnections).toContain("north");

  // CP3: that unsaved second road now switches cities with no manual Save.
  // The gate pre-saves dirty Zephyr Smoke before opening B, so the chip
  // lands green on the paused city and the road must survive a reload.
  const switchStatus = page.getByTestId("topbar-save-status");
  await openCommandDestination(page, "city");
  // Precondition: no autosave may have cleaned A mid-test, or the later
  // durable-road assertion would pass without the switch's own pre-save.
  await expect(switchStatus).toHaveAttribute("data-state", "dirty");
  await expect(switchStatus).toHaveText("Unsaved changes");
  await page.getByRole("button", { name: "Load Browser Smoke B" }).click();
  await expect(switchStatus).toHaveAttribute("data-state", "saved");
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Browser Smoke B",
  );

  // Saving the clean B still writes, putting B's savedAt after A's
  // pre-save; loading A last makes the last-played preference — not the
  // newest save — decide Continue after the reload.
  await openCommandDestination(page, "city");
  const switchedPanel = page.getByTestId("panel-city");
  await switchedPanel.getByRole("button", { name: "Save Now" }).click();
  await expect(switchedPanel.getByTestId("city-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await page.getByRole("button", { name: "Load Zephyr Smoke" }).click();
  await expect(page.getByTestId("topbar-city-name")).toHaveText("Zephyr Smoke");

  await page.reload();
  const libraryAfterSwitch = page.getByTestId("city-library-screen");
  await expect(libraryAfterSwitch).toBeVisible();
  const rowAAfterSwitch = libraryAfterSwitch
    .locator("[data-testid^='city-row-']")
    .filter({
      has: page.getByRole("button", {
        name: "Rename Zephyr Smoke",
        exact: true,
      }),
    });
  const rowBAfterSwitch = libraryAfterSwitch
    .locator("[data-testid^='city-row-']")
    .filter({
      has: page.getByRole("button", {
        name: "Rename Browser Smoke B",
        exact: true,
      }),
    });
  const savedAtA = await rowAAfterSwitch
    .locator("time")
    .getAttribute("datetime");
  const savedAtB = await rowBAfterSwitch
    .locator("time")
    .getAttribute("datetime");
  expect(savedAtA).toBeTruthy();
  expect(savedAtB).toBeTruthy();
  // B really was saved last, so a savedAt-driven Continue would name B.
  expect(new Date(savedAtB!).getTime()).toBeGreaterThan(
    new Date(savedAtA!).getTime(),
  );
  // Continue names the last-played Zephyr Smoke and opens it.
  await expect(
    libraryAfterSwitch.getByRole("button", { name: /^Continue Zephyr Smoke/ }),
  ).toBeVisible();
  await expect(
    libraryAfterSwitch.getByRole("button", {
      name: "Continue Browser Smoke B",
    }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Continue Zephyr Smoke" }).click();
  await expect(page.getByTestId("topbar-city-name")).toHaveText("Zephyr Smoke");

  // The dirty-switch pre-save persisted the unsaved second road: the
  // reloaded Zephyr Smoke map carries it plus the resulting budget.
  const persisted = (await runtimeSnapshot(page)).state;
  const persistedTileAt = (x: number, y: number) =>
    persisted.map.tiles.find((tile) => tile.x === x && tile.y === y);
  expect(persistedTileAt(1, 2)?.kind).toBe("road");
  expect(persistedTileAt(2, 2)?.kind).toBe("road");
  expect(persistedTileAt(3, 2)?.kind).toBe("road");
  expect(persistedTileAt(1, 1)?.roadConnections).toContain("south");
  expect(persistedTileAt(1, 2)?.roadConnections).toContain("north");
  expect(persisted.budget).toBe(115_400);

  // Confirmed two-click Delete removes the other saved city from the list.
  await openCommandDestination(page, "city");
  const rowBPanel = page.locator("[data-testid^='city-row-']").filter({
    has: page.getByRole("button", {
      name: "Rename Browser Smoke B",
      exact: true,
    }),
  });
  const deleteB = rowBPanel.getByRole("button", { name: /delete/i });
  await deleteB.click();
  // Armed row: danger surface, confirm accessible name, Keep replacing
  // Load, and the destructive metadata warning — nothing deleted yet.
  await expect(deleteB).toHaveText("Delete");
  await expect(deleteB).toHaveAccessibleName("Confirm delete Browser Smoke B");
  await expect(rowBPanel).toHaveClass(/city-list-row--armed/);
  await expect(rowBPanel.getByRole("button", { name: "Keep" })).toBeVisible();
  await expect(
    rowBPanel.getByRole("button", { name: "Load Browser Smoke B" }),
  ).toHaveCount(0);
  await expect(rowBPanel.getByText("Delete for good?")).toBeVisible();
  await deleteB.click();
  await expect(rowBPanel).toHaveCount(0);
});

test("Save Now persists a track crossing through reload and Continue", async ({
  page,
}) => {
  await createDefaultCity(page, "Crossing Restore");

  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  // The vertical track stroke crosses the built-in west-arm one-way roads
  // on rows 8/9, so those two tiles become the level crossing this test
  // round-trips. Column 8 stays clear of the centre structure on columns
  // 14/15 of the same rows.
  await selectBuildLeaf(page, "transit", "track");
  await dragMapTiles(page, canvas, { x: 8, y: 6 }, { x: 8, y: 10 });

  const expectCrossingTiles = (
    snapshot: Awaited<ReturnType<typeof runtimeSnapshot>>,
    label: string,
  ) => {
    for (const y of [8, 9]) {
      const tile = snapshot.state.map.tiles.find(
        (candidate) => candidate.x === 8 && candidate.y === y,
      );
      expect(tile?.kind, `${label} crossing tile kind`).toBe("road");
      expect(tile?.hasTrack, `${label} crossing tile track`).toBe(true);
      // Serde skips the absent owner field, so a real restore must come
      // back with no roadStructureId rather than a synthesized one.
      expect(
        tile?.roadStructureId,
        `${label} crossing tile owner`,
      ).toBeUndefined();
    }
  };

  const beforeSave = await runtimeSnapshot(page);
  const cityId = beforeSave.persistence.activeCity?.id;
  const createdSavedAt = beforeSave.persistence.activeCity?.savedAt;
  expect(cityId).toBeTruthy();
  expectCrossingTiles(beforeSave, "built");

  await openCommandDestination(page, "city");
  const cityPanel = page.getByTestId("panel-city");
  await cityPanel.getByRole("button", { name: "Save Now" }).click();
  await expect(cityPanel.getByTestId("city-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );
  const saved = await runtimeSnapshot(page);
  expect(saved.persistence.activeCity?.id).toBe(cityId);
  const savedAt = saved.persistence.activeCity?.savedAt;
  expect(savedAt).toBeTruthy();
  expect(savedAt).not.toBe(createdSavedAt);

  await page.reload();
  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  await library
    .getByRole("button", { name: /^Continue Crossing Restore/ })
    .click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Crossing Restore",
  );

  // The restored city keeps its id and the crossing tiles keep their road
  // kind, track layer and missing owner — the durable record round-tripped.
  const restored = await runtimeSnapshot(page);
  expect(restored.persistence.activeCity?.id).toBe(cityId);
  expectCrossingTiles(restored, "restored");
});

test("renames the active city from the City dock and deletes it with two clicks", async ({
  page,
}) => {
  await createDefaultCity(page, "Dock Rename City");
  await openCommandDestination(page, "city");
  await expect(page.getByTestId("active-city-name")).toHaveText(
    "Dock Rename City",
  );

  // The header pencil is the only active-city rename control in the dock.
  await page
    .getByTestId("panel-city")
    .getByRole("button", { name: "Rename Dock Rename City" })
    .click();
  const renameInput = page.getByTestId("active-city-name");
  await expect(renameInput).toBeFocused();
  await renameInput.fill("Renamed From Dock");
  await renameInput.press("Enter");
  await expect(page.getByTestId("active-city-name")).toHaveText(
    "Renamed From Dock",
  );

  // The active row in Your cities is a read-only Playing row whose Delete
  // stays available: it is the only in-game path to remove the last city.
  // Target it by its stable test id: the live "Playing" text disappears
  // once the row is armed.
  const activeCityId = (await runtimeSnapshot(page)).persistence.activeCity?.id;
  expect(activeCityId).toBeTruthy();
  const playingRow = page.getByTestId(`city-row-${activeCityId}`);
  await expect(playingRow).toHaveText(/Playing/);
  await expect(playingRow.locator("input")).toHaveCount(0);
  const deleteActive = playingRow.getByRole("button", { name: /delete/i });
  await deleteActive.click();
  // Armed row: Keep replaces the Playing marker, the confirm accessible
  // name announces the destructive press, and nothing is deleted yet.
  await expect(deleteActive).toHaveAccessibleName(
    "Confirm delete Renamed From Dock",
  );
  await expect(playingRow).toHaveClass(/city-list-row--armed/);
  await expect(playingRow.getByRole("button", { name: "Keep" })).toBeVisible();
  await expect(playingRow).not.toHaveText(/Playing/);
  await expect(playingRow.getByText("Delete for good?")).toBeVisible();
  await deleteActive.click();

  // Deleting the final active city lands back on New City.
  await expect(page.getByTestId("new-city-screen")).toBeVisible();
  await expect(page.getByTestId("panel-city")).toHaveCount(0);
});

test("dock city rows keep long names and actions side-by-side at 1440×900 and 1280×720", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const longName = `Harbour${"x".repeat(72)}`;
  const activeRtlName = `مدينة${"م".repeat(64)}`;
  const renamedLongName = `RenamedHarbour${"y".repeat(72)}`;
  // Boot once with an empty store, seed controlled overflow rows, then let the
  // normal creation flow reopen through the library as in the overflow spec.
  await page.goto("/");
  await expect(page.getByTestId("new-city-screen")).toBeVisible();
  await seedDockOverflowCities(page);
  await createDefaultCity(page, longName);
  // Use the dock's own New City path for the second save: it avoids a full
  // page reload while exercising the same player flow the rows live in.
  await openCommandDestination(page, "city");
  await page
    .getByTestId("panel-city")
    .getByRole("button", { name: "New City" })
    .click();
  await expect(page.getByTestId("new-city-screen")).toBeVisible();
  await page.getByLabel("City name").fill(activeRtlName);
  await page.getByRole("radio", { name: "Blank Grid" }).check();
  await page.getByRole("button", { name: /^Create city\b/i }).click();
  await expect(page.getByTestId("game-canvas-host")).toBeVisible();
  await openCommandDestination(page, "city");

  // Fix-wave regression guard (default viewport): with a duplicate draft in
  // the header rename editor, the hint must wrap BELOW the input and leave
  // it a usable width — the non-wrapping header row used to squeeze the
  // input to ~0 px next to the hint's full-flex-basis line.
  const headerPencil = page
    .getByTestId("panel-city")
    .locator(".city-title")
    .getByRole("button", { name: /^Rename / });
  await headerPencil.click();
  const headerInput = page.getByTestId("active-city-name");
  await expect(headerInput).toBeFocused();
  await headerInput.fill(longName);
  const headerHint = page
    .getByTestId("panel-city")
    .locator(".city-title .inline-name-hint");
  await expect(headerHint).toBeVisible();
  const [headerInputBox, headerHintBox] = await Promise.all([
    headerInput.boundingBox(),
    headerHint.boundingBox(),
  ]);
  expect(headerInputBox).not.toBeNull();
  expect(headerHintBox).not.toBeNull();
  expect(
    headerInputBox!.width,
    "header duplicate draft stays readable while the hint shows",
  ).toBeGreaterThanOrEqual(120);
  expect(
    headerHintBox!.y,
    "header duplicate hint sits below the input with no overlap",
  ).toBeGreaterThanOrEqual(headerInputBox!.y + headerInputBox!.height);
  // The echoed unbreakable name must wrap, not overflow: the hint's box
  // stays horizontally contained within the dock panel.
  const dockPanelBox = await page.getByTestId("panel-city").boundingBox();
  expect(dockPanelBox).not.toBeNull();
  expect(
    headerHintBox!.x,
    "header duplicate hint starts inside the panel",
  ).toBeGreaterThanOrEqual(dockPanelBox!.x - 1);
  expect(
    headerHintBox!.x + headerHintBox!.width,
    "header duplicate hint ends inside the panel",
  ).toBeLessThanOrEqual(dockPanelBox!.x + dockPanelBox!.width + 1);
  await headerInput.press("Escape");
  await expect(
    page.getByTestId("panel-city").locator(".city-title .inline-name-input"),
  ).toHaveCount(0);

  const rows = page
    .getByTestId("panel-city")
    .locator("[data-testid^='city-row-']");
  const inactiveRowMatch = rows.filter({
    has: page.getByRole("button", {
      name: `Rename ${longName}`,
      exact: true,
    }),
  });
  const activeRow = rows.filter({ hasText: "Playing" });
  await expect(inactiveRowMatch).toHaveCount(1);
  await expect(activeRow).toHaveCount(1);
  const inactiveRowTestId = await inactiveRowMatch.getAttribute("data-testid");
  expect(inactiveRowTestId).toMatch(/^city-row-/);
  // The pencil disappears while its editor is open, so editor geometry uses
  // the row's stable test id rather than the rename-button-filtered locator.
  const inactiveRow = page.getByTestId(inactiveRowTestId!);
  const wideDateRow = page.getByTestId(`city-row-${DOCK_WIDE_DATE_ROW_ID}`);
  const lastRow = page.getByTestId(`city-row-${DOCK_LAST_ROW_ID}`);
  // The dock keeps active-city rename in the header: the compact Playing row
  // has no row input or rename pencil.
  await expect(activeRow.locator("input")).toHaveCount(0);
  await expect(activeRow.getByRole("button", { name: /^Rename / })).toHaveCount(
    0,
  );

  const measureRow = async (row: Locator) =>
    row.evaluate((element) => {
      const boxOf = (target: Element) => {
        const rect = target.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        };
      };
      const required = (selector: string): HTMLElement => {
        const found = element.querySelector<HTMLElement>(selector);
        if (found === null) {
          throw new Error(`Dock city row is missing ${selector}`);
        }
        return found;
      };
      const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
      const textMetricsOf = (target: HTMLElement) => {
        const range = document.createRange();
        range.selectNodeContents(target);
        const textRects = Array.from(range.getClientRects()).filter(
          (part) => part.width > 0 && part.height > 0,
        );
        const style = getComputedStyle(target);
        return {
          ...boxOf(target),
          clientHeight: target.clientHeight,
          clientWidth: target.clientWidth,
          contentBottom:
            textRects.length === 0
              ? 0
              : Math.max(...textRects.map((part) => part.bottom)),
          contentLeft:
            textRects.length === 0
              ? 0
              : Math.min(...textRects.map((part) => part.left)),
          contentRight:
            textRects.length === 0
              ? 0
              : Math.max(...textRects.map((part) => part.right)),
          contentTop:
            textRects.length === 0
              ? 0
              : Math.min(...textRects.map((part) => part.top)),
          direction: style.direction,
          fontSize: Number.parseFloat(style.fontSize),
          lineCount: new Set(
            textRects.map((part) => Math.round(part.top * 2) / 2),
          ).size,
          overflowX: style.overflowX,
          overflowY: style.overflowY,
          scrollHeight: target.scrollHeight,
          scrollWidth: target.scrollWidth,
          text: normalize(target.innerText),
          textOverflow: style.textOverflow,
          textRectCount: textRects.length,
          whiteSpace: style.whiteSpace,
        };
      };
      const name = element.querySelector<HTMLElement>(
        ".city-name-field .inline-name-value, .city-name-field .inline-name-input, .city-list-meta > .city-name",
      );
      if (name === null) throw new Error("Dock city row is missing its name");
      const container =
        element.closest(".command-panel__body") ??
        element.closest(".city-library-card");
      if (!(container instanceof HTMLElement)) {
        throw new Error("City row is outside the panel body or library card");
      }
      const actions = required(".city-list-actions");
      return {
        row: boxOf(element),
        container: boxOf(container),
        meta: boxOf(required(".city-list-meta")),
        name: textMetricsOf(name),
        template: textMetricsOf(required(".city-template")),
        saved: textMetricsOf(required(".city-list-meta > span:last-child")),
        savedTimeText: normalize(required("time").textContent ?? ""),
        actions: boxOf(actions),
        controls: Array.from(actions.children).map((control) => boxOf(control)),
      };
    });

  type RowGeometry = Awaited<ReturnType<typeof measureRow>>;
  type MetadataGeometry = RowGeometry["saved"];

  const normalizeText = (value: string) => value.replace(/\s+/g, " ").trim();
  const expectMetadataFullyRendered = (
    metadata: MetadataGeometry,
    part: string,
    expectedText: string,
    where: string,
  ) => {
    expect(metadata.text, `${where} ${part} renders its complete text`).toBe(
      normalizeText(expectedText),
    );
    expect(
      metadata.fontSize,
      `${where} ${part} stays readable`,
    ).toBeGreaterThanOrEqual(11);
    expect(metadata.whiteSpace, `${where} ${part} is allowed to wrap`).toBe(
      "normal",
    );
    expect(metadata.textOverflow, `${where} ${part} does not ellipsize`).toBe(
      "clip",
    );
    expect(
      metadata.scrollWidth,
      `${where} ${part} has no horizontal overflow`,
    ).toBeLessThanOrEqual(metadata.clientWidth + 1);
    expect(
      metadata.scrollHeight,
      `${where} ${part} has no vertical overflow`,
    ).toBeLessThanOrEqual(metadata.clientHeight + 1);
    expect(
      metadata.textRectCount,
      `${where} ${part} produces rendered text boxes`,
    ).toBeGreaterThan(0);
    expect(
      metadata.contentLeft,
      `${where} ${part} text starts inside its box`,
    ).toBeGreaterThanOrEqual(metadata.left - 1);
    expect(
      metadata.contentRight,
      `${where} ${part} text ends inside its box`,
    ).toBeLessThanOrEqual(metadata.right + 1);
    expect(
      metadata.contentTop,
      `${where} ${part} text starts below its top`,
    ).toBeGreaterThanOrEqual(metadata.top - 1);
    expect(
      metadata.contentBottom,
      `${where} ${part} text ends above its bottom`,
    ).toBeLessThanOrEqual(metadata.bottom + 1);
  };

  const expectRowGeometry = async (
    label: "active" | "inactive",
    row: Locator,
    viewport: { width: number; height: number },
    state = "",
  ) => {
    await row.scrollIntoViewIfNeeded();
    const geometry = await measureRow(row);
    const where = `${label} row${state} at ${viewport.width}x${viewport.height}`;

    expect(
      geometry.row.height,
      `${where} stays compact while allowing wrapped metadata`,
    ).toBeLessThanOrEqual(88);
    expect(
      geometry.row.left,
      `${where} stays inside the panel on the left`,
    ).toBeGreaterThanOrEqual(geometry.container.left - 1);
    expect(
      geometry.row.right,
      `${where} stays inside the panel on the right`,
    ).toBeLessThanOrEqual(geometry.container.right + 1);
    expect(
      geometry.actions.right,
      `${where} actions stay inside the row`,
    ).toBeLessThanOrEqual(geometry.row.right + 1);
    expect(
      geometry.actions.top,
      `${where} actions start inside the row`,
    ).toBeGreaterThanOrEqual(geometry.row.top - 1);
    expect(
      geometry.actions.bottom,
      `${where} actions end inside the row`,
    ).toBeLessThanOrEqual(geometry.row.bottom + 1);
    expect(
      geometry.meta.right,
      `${where} metadata ends before the actions`,
    ).toBeLessThanOrEqual(geometry.actions.left + 1);

    for (const [part, box] of [
      ["name", geometry.name],
      ["template", geometry.template],
      ["saved time", geometry.saved],
    ] as const) {
      expect(box.width, `${where} ${part} remains visible`).toBeGreaterThan(0);
      expect(box.height, `${where} ${part} remains visible`).toBeGreaterThan(0);
      expect(
        box.right,
        `${where} ${part} does not overlap the actions`,
      ).toBeLessThanOrEqual(geometry.actions.left + 1);
    }

    expect(geometry.name.textOverflow, `${where} long name uses ellipsis`).toBe(
      "ellipsis",
    );
    expect(
      geometry.name.whiteSpace,
      `${where} long name stays on one line`,
    ).toBe("nowrap");
    expect(
      geometry.name.overflowX,
      `${where} long name clips its overflow`,
    ).toBe("hidden");
    expect(
      geometry.name.scrollWidth,
      `${where} long name actually overflows before ellipsizing`,
    ).toBeGreaterThan(geometry.name.clientWidth + 1);
    expect(
      geometry.name.direction,
      `${where} name uses its text direction for truncation`,
    ).toBe(label === "active" ? "rtl" : "ltr");
    if (label === "active") {
      expect(
        Math.abs(geometry.name.contentRight - geometry.name.right),
        `${where} RTL name keeps its inline start at the right edge`,
      ).toBeLessThanOrEqual(2);
      expect(
        geometry.name.contentLeft,
        `${where} RTL name truncates toward the left end`,
      ).toBeLessThan(geometry.name.left - 8);
    } else {
      expect(
        Math.abs(geometry.name.contentLeft - geometry.name.left),
        `${where} LTR name keeps its inline start at the left edge`,
      ).toBeLessThanOrEqual(2);
      expect(
        geometry.name.contentRight,
        `${where} LTR name truncates toward the right end`,
      ).toBeGreaterThan(geometry.name.right + 8);
    }

    expectMetadataFullyRendered(
      geometry.template,
      "template",
      label === "active" ? "Blank Grid" : "Crossroads",
      where,
    );
    expectMetadataFullyRendered(
      geometry.saved,
      "saved time",
      `Saved ${geometry.savedTimeText}`,
      where,
    );

    expect(
      geometry.controls.length,
      `${where} keeps Playing/Delete or Load/Delete`,
    ).toBe(2);
    const [leadingControl, trailingControl] = geometry.controls;
    expect(
      leadingControl.right,
      `${where} action controls stay side-by-side horizontally`,
    ).toBeLessThanOrEqual(trailingControl.left + 1);
    const verticalOverlap =
      Math.min(leadingControl.bottom, trailingControl.bottom) -
      Math.max(leadingControl.top, trailingControl.top);
    expect(
      verticalOverlap,
      `${where} action controls share the same row`,
    ).toBeGreaterThan(0);
    for (const control of geometry.controls) {
      expect(
        control.left,
        `${where} action controls stay horizontally reachable`,
      ).toBeGreaterThanOrEqual(-1);
      expect(
        control.right,
        `${where} action controls stay horizontally reachable`,
      ).toBeLessThanOrEqual(viewport.width + 1);
      expect(
        control.top,
        `${where} action controls stay vertically reachable`,
      ).toBeGreaterThanOrEqual(-1);
      expect(
        control.bottom,
        `${where} action controls stay vertically reachable`,
      ).toBeLessThanOrEqual(viewport.height + 1);
    }
    return geometry;
  };

  const viewports = [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ] as const;

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settleLayout(page);

    for (const [label, row] of [
      ["active", activeRow],
      ["inactive", inactiveRow],
    ] as const) {
      await expectRowGeometry(label, row, viewport);
    }

    if (viewport.width === 1280) {
      const wideGeometry = await expectRowGeometry(
        "inactive",
        wideDateRow,
        viewport,
        " with a controlled wide date",
      );
      expect(
        wideGeometry.saved.lineCount,
        "controlled wide saved date wraps instead of clipping at 1280x720",
      ).toBeGreaterThan(1);
    }

    // Opening the long inactive row's editor must not push the input under
    // Load/Delete or clip its metadata; Escape restores focus to the pencil.
    const renamePencil = inactiveRow.getByRole("button", {
      name: `Rename ${longName}`,
      exact: true,
    });
    await expect(renamePencil).toBeVisible();
    await renamePencil.focus();
    await expect(renamePencil).toBeFocused();
    await renamePencil.press("Enter");
    const editor = inactiveRow.getByRole("textbox", {
      name: `Rename ${longName}`,
      exact: true,
    });
    await expect(editor).toBeFocused();
    const editorGeometry = await measureRow(inactiveRow);
    const editorWhere = `inactive row with its rename editor open at ${viewport.width}x${viewport.height}`;
    expectMetadataFullyRendered(
      editorGeometry.template,
      "template",
      "Crossroads",
      editorWhere,
    );
    expectMetadataFullyRendered(
      editorGeometry.saved,
      "saved time",
      `Saved ${editorGeometry.savedTimeText}`,
      editorWhere,
    );
    const [editorBox, actionsBox, rowBox] = await Promise.all([
      editor.boundingBox(),
      inactiveRow.locator(".city-list-actions").boundingBox(),
      inactiveRow.boundingBox(),
    ]);
    expect(editorBox).not.toBeNull();
    expect(actionsBox).not.toBeNull();
    expect(rowBox).not.toBeNull();
    expect(
      editorBox!.width,
      `long-name editor at ${viewport.width}x${viewport.height} remains usable`,
    ).toBeGreaterThan(40);
    expect(
      editorBox!.x + editorBox!.width,
      `long-name editor at ${viewport.width}x${viewport.height} does not overlap the actions`,
    ).toBeLessThanOrEqual(actionsBox!.x + 1);
    expect(
      actionsBox!.x + actionsBox!.width,
      `long-name editor actions at ${viewport.width}x${viewport.height} stay inside the row`,
    ).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 1);
    await editor.press("Escape");
    await expect(inactiveRow.locator(".inline-name-input")).toHaveCount(0);
    await expect(renamePencil).toBeFocused();
  }

  // The loop ends at 1280x720. Use real wheel input over the dock: hidden
  // overflow cannot fake a changed scroll position.
  const panelBody = page.locator(".command-panel__body");
  await expect(panelBody).toBeVisible();
  await expect(rows.last()).toHaveAttribute(
    "data-testid",
    `city-row-${DOCK_LAST_ROW_ID}`,
  );
  expect(
    await panelBody.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  const panelBox = await panelBody.boundingBox();
  expect(panelBox).not.toBeNull();
  await page.mouse.move(
    panelBox!.x + panelBox!.width / 2,
    panelBox!.y + panelBox!.height / 2,
  );
  const initialScrollTop = await panelBody.evaluate(
    (element) => element.scrollTop,
  );
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 700);
      return panelBody.evaluate((element) => element.scrollTop);
    })
    .toBeGreaterThan(initialScrollTop);
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 700);
      return panelBody.evaluate(
        (element) =>
          element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
      );
    })
    .toBe(true);

  await expect(lastRow).toBeVisible();
  const actionButtons = await lastRow
    .locator(".city-list-actions button")
    .all();
  expect(actionButtons).toHaveLength(2);
  for (const button of actionButtons) {
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(panelBox!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(
      panelBox!.x + panelBox!.width,
    );
    expect(box!.y).toBeGreaterThanOrEqual(panelBox!.y);
    expect(box!.y + box!.height).toBeLessThanOrEqual(
      panelBox!.y + panelBox!.height,
    );
  }
  for (const button of actionButtons) {
    await button.focus();
    await expect(button).toBeFocused();
  }

  // A committed rename replaces the long inline value in place. Re-check both
  // rows at both sizes so metadata cannot regress only after that state.
  await inactiveRow
    .getByRole("button", { name: `Rename ${longName}`, exact: true })
    .click();
  const renameEditor = inactiveRow.getByRole("textbox", {
    name: `Rename ${longName}`,
    exact: true,
  });
  await expect(renameEditor).toBeFocused();
  await renameEditor.fill(renamedLongName);
  await renameEditor.press("Enter");
  await expect(
    inactiveRow.getByRole("button", {
      name: `Rename ${renamedLongName}`,
      exact: true,
    }),
  ).toBeVisible();

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settleLayout(page);
    for (const [label, row] of [
      ["active", activeRow],
      ["inactive", inactiveRow],
    ] as const) {
      await expectRowGeometry(label, row, viewport, " after rename");
    }
  }

  // The armed delete row must hold the same one-row layout at the tightest
  // size the loop left (1280x720): Keep replaces Load, the metadata sublines
  // become "Delete for good?", and the long name keeps ellipsizing next to
  // the nonwrapping actions instead of wrapping Load/Delete onto two rows.
  const armedDelete = inactiveRow.getByRole("button", {
    name: `Delete ${renamedLongName}`,
    exact: true,
  });
  await armedDelete.click();
  await expect(inactiveRow).toHaveClass(/city-list-row--armed/);
  // The armed row surface must actually paint pale red in the cascade (the
  // scope rules for the resting row must not out-rank the armed rule).
  // Chromium serializes color-mix() as color(srgb …), so resolve the exact
  // expected mix in-page and compare computed values instead of matching
  // one serialization form.
  const armedSurface = await inactiveRow.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.backgroundColor =
      "color-mix(in srgb, var(--danger) 12%, transparent)";
    document.body.appendChild(probe);
    const mixed = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      row: getComputedStyle(element).backgroundColor,
      mixed,
    };
  });
  expect(
    armedSurface.row,
    "armed row paints the danger mix, not the resting surface",
  ).toBe(armedSurface.mixed);
  await expect(inactiveRow.getByRole("button", { name: "Keep" })).toBeVisible();
  await expect(inactiveRow.getByText("Delete for good?")).toBeVisible();
  await expect(
    inactiveRow.getByRole("button", {
      name: `Load ${renamedLongName}`,
      exact: true,
    }),
  ).toHaveCount(0);
  const armedGeometry = await inactiveRow.evaluate((element) => {
    const box = (target: Element) => {
      const rect = target.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    };
    const required = (selector: string): HTMLElement => {
      const found = element.querySelector<HTMLElement>(selector);
      if (found === null) {
        throw new Error(`Armed dock row is missing ${selector}`);
      }
      return found;
    };
    const name = required(".city-name-field .inline-name-value");
    const style = getComputedStyle(name);
    return {
      row: box(element),
      warning: box(required(".city-delete-warning")),
      actions: box(required(".city-list-actions")),
      controls: Array.from(required(".city-list-actions").children).map(box),
      name: {
        ...box(name),
        clientWidth: name.clientWidth,
        scrollWidth: name.scrollWidth,
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
      },
    };
  });
  expect(
    armedGeometry.row.height,
    "armed dock row stays compact with the long name",
  ).toBeLessThanOrEqual(88);
  expect(
    armedGeometry.name.textOverflow,
    "armed long name keeps its ellipsis",
  ).toBe("ellipsis");
  expect(
    armedGeometry.name.whiteSpace,
    "armed long name stays on one line",
  ).toBe("nowrap");
  expect(
    armedGeometry.name.scrollWidth,
    "armed long name still overflows before ellipsizing",
  ).toBeGreaterThan(armedGeometry.name.clientWidth + 1);
  expect(
    armedGeometry.warning.right,
    "armed warning ends inside the row",
  ).toBeLessThanOrEqual(armedGeometry.row.right + 1);
  expect(
    armedGeometry.actions.right,
    "armed actions stay inside the row",
  ).toBeLessThanOrEqual(armedGeometry.row.right + 1);
  expect(
    armedGeometry.controls,
    "armed row keeps two action controls",
  ).toHaveLength(2);
  const [armedLeading, armedTrailing] = armedGeometry.controls;
  expect(
    armedLeading.right,
    "armed actions stay side-by-side horizontally",
  ).toBeLessThanOrEqual(armedTrailing.left + 1);
  expect(
    Math.min(armedLeading.bottom, armedTrailing.bottom) -
      Math.max(armedLeading.top, armedTrailing.top),
    "armed actions share the same row",
  ).toBeGreaterThan(0);

  // The same CityList rows also host the City Library, at its normal
  // viewport (this suite's 1280x800 default): the unbroken names still
  // ellipsize on one line beside the nonwrapping Load/Delete pair, and
  // nothing is clipped by the narrow card.
  const libraryViewport = { width: 1280, height: 800 };
  await page.setViewportSize(libraryViewport);
  await page.reload();
  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  const libraryRows = library.locator("[data-testid^='city-row-']");
  const libraryChecks = [
    {
      row: libraryRows.filter({
        has: page.getByRole("button", {
          name: `Rename ${renamedLongName}`,
          exact: true,
        }),
      }),
      template: "Crossroads",
    },
    {
      row: libraryRows.filter({
        has: page.getByRole("button", {
          name: `Rename ${activeRtlName}`,
          exact: true,
        }),
      }),
      template: "Blank Grid",
    },
  ];
  const cardBox = await library.locator(".city-library-card").boundingBox();
  expect(cardBox).not.toBeNull();
  for (const check of libraryChecks) {
    await expect(check.row).toHaveCount(1);
    await check.row.scrollIntoViewIfNeeded();
    const geometry = await measureRow(check.row);
    const where = `library row at ${libraryViewport.width}x${libraryViewport.height}`;
    // No clipping: the whole row stays inside the library card.
    expect(
      geometry.row.left,
      `${where} stays inside the card on the left`,
    ).toBeGreaterThanOrEqual(cardBox!.x - 1);
    expect(
      geometry.row.right,
      `${where} stays inside the card on the right`,
    ).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
    // Same row: the name/metadata column ends before the nonwrapping
    // Load/Delete group, which stays inside the row.
    expect(
      geometry.meta.right,
      `${where} metadata ends before the actions`,
    ).toBeLessThanOrEqual(geometry.actions.left + 1);
    expect(
      geometry.actions.right,
      `${where} actions stay inside the row`,
    ).toBeLessThanOrEqual(geometry.row.right + 1);
    expect(
      geometry.actions.top,
      `${where} actions start inside the row`,
    ).toBeGreaterThanOrEqual(geometry.row.top - 1);
    expect(
      geometry.actions.bottom,
      `${where} actions end inside the row`,
    ).toBeLessThanOrEqual(geometry.row.bottom + 1);
    // The name shares the actions' vertical band: stacking the name above
    // or below the Load/Delete group would break the single-line row.
    expect(
      Math.min(geometry.name.bottom, geometry.actions.bottom) -
        Math.max(geometry.name.top, geometry.actions.top),
      `${where} name and actions share the same row vertically`,
    ).toBeGreaterThan(0);
    // The unbroken name keeps its one-line ellipsis in the roomier card.
    expect(geometry.name.textOverflow, `${where} name uses ellipsis`).toBe(
      "ellipsis",
    );
    expect(geometry.name.whiteSpace, `${where} name stays on one line`).toBe(
      "nowrap",
    );
    expect(geometry.name.overflowX, `${where} name clips its overflow`).toBe(
      "hidden",
    );
    expect(
      geometry.name.scrollWidth,
      `${where} name actually overflows before ellipsizing`,
    ).toBeGreaterThan(geometry.name.clientWidth + 1);
    for (const [part, box] of [
      ["name", geometry.name],
      ["template", geometry.template],
      ["saved time", geometry.saved],
    ] as const) {
      expect(box.width, `${where} ${part} remains visible`).toBeGreaterThan(0);
      expect(box.height, `${where} ${part} remains visible`).toBeGreaterThan(0);
      expect(
        box.right,
        `${where} ${part} does not overlap the actions`,
      ).toBeLessThanOrEqual(geometry.actions.left + 1);
    }
    expectMetadataFullyRendered(
      geometry.template,
      "template",
      check.template,
      where,
    );
    expectMetadataFullyRendered(
      geometry.saved,
      "saved time",
      `Saved ${geometry.savedTimeText}`,
      where,
    );
    // Load/Delete stay a side-by-side pair on one action row.
    expect(geometry.controls, `${where} keeps Load/Delete`).toHaveLength(2);
    const [leading, trailing] = geometry.controls;
    expect(
      leading.right,
      `${where} action controls stay side-by-side horizontally`,
    ).toBeLessThanOrEqual(trailing.left + 1);
    expect(
      Math.min(leading.bottom, trailing.bottom) -
        Math.max(leading.top, trailing.top),
      `${where} action controls share the same row`,
    ).toBeGreaterThan(0);
    // Neither the Load (or Playing) marker nor Delete may overflow its row.
    for (const control of geometry.controls) {
      expect(
        control.left,
        `${where} action control starts inside the row`,
      ).toBeGreaterThanOrEqual(geometry.row.left - 1);
      expect(
        control.right,
        `${where} action control ends inside the row`,
      ).toBeLessThanOrEqual(geometry.row.right + 1);
      expect(
        control.top,
        `${where} action control starts inside the row`,
      ).toBeGreaterThanOrEqual(geometry.row.top - 1);
      expect(
        control.bottom,
        `${where} action control ends inside the row`,
      ).toBeLessThanOrEqual(geometry.row.bottom + 1);
    }
  }
});

test("autosaves a paused city through reload and skips a clean city", async ({
  page,
  context,
}) => {
  // Two real autosave intervals are observed in parallel: the primary page
  // saves a dirty paused city while a second paused, clean city must write
  // nothing. A third interval then runs unpaused to prove clock progress
  // never raises the player-edit flag. Fake timers are not installed, so
  // the WebGPU rAF loop and the real IndexedDB store keep their production
  // behavior; the running phase adds a second 60s autosave wait on top.
  test.setTimeout(210_000);

  const witness = await context.newPage();
  await createDefaultCity(witness, "Autosave Witness");
  const witnessBefore = await runtimeSnapshot(witness);
  const witnessSavedAt = witnessBefore.persistence.activeCity?.savedAt;
  expect(witnessBefore.state.paused).toBe(true);
  expect(witnessBefore.persistence.dirty).toBe(false);
  expect(witnessSavedAt).toBeTruthy();

  await createDefaultCity(page, "Autosave Crossroads");
  // The dirty primary page owns the foreground interval; the clean witness
  // still receives its 60s callback while backgrounded.
  await page.bringToFront();
  const created = await runtimeSnapshot(page);
  const createdSavedAt = created.persistence.activeCity?.savedAt;
  expect(created.state.paused).toBe(true);
  expect(createdSavedAt).toBeTruthy();

  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 2, y: 2 }, { x: 4, y: 2 });
  const status = page.getByTestId("topbar-save-status");
  await expect(status).toHaveAttribute("data-state", "dirty");

  // One eligible 60s autosave tick persists the paused change.
  await expect(status).toHaveAttribute("data-state", "saved", {
    timeout: 70_000,
  });
  await expect(status).toHaveText(/^Saved \d+ (s|min) ago$/);
  await expect(status.getByRole("button", { name: "Retry" })).toHaveCount(0);
  const autosaved = await runtimeSnapshot(page);
  expect(autosaved.persistence.dirty).toBe(false);
  expect(autosaved.persistence.save).toBe("idle");
  expect(autosaved.persistence.activeCity?.savedAt).not.toBe(createdSavedAt);
  const pausedSavedAt = autosaved.persistence.activeCity?.savedAt;
  expect(pausedSavedAt).toBeTruthy();

  // Allow a hidden-tab timer clamp before reading the witness: by now its own
  // interval has fired and skipped the clean city at least once.
  await page.waitForTimeout(3_000);
  const witnessAfter = await runtimeSnapshot(witness);
  expect(witnessAfter.persistence.activeCity?.savedAt).toBe(witnessSavedAt);
  expect(witnessAfter.persistence.dirty).toBe(false);
  expect(witnessAfter.persistence.save).toBe("idle");
  await witness.close();

  // A beforeunload prompt on any reload below would mean player edits
  // leaked into a save boundary; accept-and-record turns a reload hang
  // into a readable failure. The listener survives every reload.
  const unexpectedDialogs: string[] = [];
  page.on("dialog", (dialog) => {
    unexpectedDialogs.push(dialog.type());
    void dialog.accept();
  });

  // The paused autosave proves itself on its own reload: a running
  // autosave later in the test would overwrite the record first and could
  // repair a paused save that lost the road edits, so the restore check
  // must happen before the clock ever resumes.
  await page.reload();
  expect(unexpectedDialogs).toEqual([]);
  await page
    .getByRole("button", { name: "Continue Autosave Crossroads" })
    .click();
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Autosave Crossroads",
  );
  const pausedRestore = await runtimeSnapshot(page);
  const restored = pausedRestore.state;
  expect(restored.paused).toBe(true);
  for (const x of [2, 3, 4]) {
    expect(
      restored.map.tiles.find((tile) => tile.x === x && tile.y === 2)?.kind,
    ).toBe("road");
  }
  // The restored record is the paused autosave's own write — clean, idle,
  // and still carrying the savedAt that autosave recorded.
  expect(pausedRestore.persistence.dirty).toBe(false);
  expect(pausedRestore.persistence.playerDirty).toBe(false);
  expect(pausedRestore.persistence.save).toBe("idle");
  expect(pausedRestore.persistence.activeCity?.savedAt).toBe(pausedSavedAt);

  // Manual Save still works after an autosave, and both roads survive reload.
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 2, y: 4 }, { x: 4, y: 4 });
  await openCommandDestination(page, "city");
  const cityPanel = page.getByTestId("panel-city");
  await cityPanel.getByRole("button", { name: "Save Now" }).click();
  await expect(cityPanel.getByTestId("city-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );

  await page.reload();
  expect(unexpectedDialogs).toEqual([]);
  await page
    .getByRole("button", { name: "Continue Autosave Crossroads" })
    .click();
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Autosave Crossroads",
  );
  const manual = (await runtimeSnapshot(page)).state;
  for (const x of [2, 3, 4]) {
    expect(
      manual.map.tiles.find((tile) => tile.x === x && tile.y === 2)?.kind,
    ).toBe("road");
    expect(
      manual.map.tiles.find((tile) => tile.x === x && tile.y === 4)?.kind,
    ).toBe("road");
  }

  // Running phase: resume the clock in the restored city and watch the
  // chip's data-state through one full running autosave interval. The page
  // was reloaded above, so the observer installs on the fresh chip before
  // Resume. Simulation progress re-marks the durable dirty bit on every
  // tick, so the next 60s autosave fires on its own; only player edits
  // amber the chip, so data-state must never pass through "dirty" while
  // just the clock runs.
  await page.evaluate(() => {
    const chip = document.querySelector('[data-testid="topbar-save-status"]');
    if (chip === null) {
      throw new Error("topbar save-status chip is missing");
    }
    const seen: { oldValue: string | null; newValue: string | null }[] = [];
    const observer = new MutationObserver((records) => {
      records.forEach((record, index) => {
        // The next record's oldValue is this mutation's result; for the
        // batch's last record the live attribute is the result.
        const next = records[index + 1];
        seen.push({
          oldValue: record.oldValue,
          newValue:
            next === undefined
              ? chip.getAttribute("data-state")
              : next.oldValue,
        });
      });
    });
    observer.observe(chip, {
      attributes: true,
      attributeFilter: ["data-state"],
      attributeOldValue: true,
    });
    (
      window as unknown as {
        __caelumE2ESaveStateWatch?: {
          observer: MutationObserver;
          seen: { oldValue: string | null; newValue: string | null }[];
        };
      }
    ).__caelumE2ESaveStateWatch = { observer, seen };
  });

  await page.getByRole("button", { name: "Resume" }).click();

  // Resume itself marks the durable snapshot dirty, so the next autosave
  // could fire on that mark alone. Save Now first re-establishes a clean
  // baseline; the later savedAt advance then proves a running tick
  // re-dirtied the snapshot for the autosave to persist. Durable dirty
  // re-marks on the next tick after the save, so the baseline is the
  // savedAt/write boundary — never a durable-clean read.
  const beforeBaseline = await runtimeSnapshot(page);
  await openCommandDestination(page, "city");
  await cityPanel.getByRole("button", { name: "Save Now" }).click();
  // Poll the persisted savedAt itself: the chip can already read "saved"
  // after Resume (simulation-only dirty never ambers it), so waiting on
  // data-state could resolve before the Save Now write lands.
  await expect
    .poll(
      async () => (await runtimeSnapshot(page)).persistence.activeCity?.savedAt,
    )
    .not.toBe(beforeBaseline.persistence.activeCity?.savedAt);

  const baseline = await runtimeSnapshot(page);
  const baselineSavedAt = baseline.persistence.activeCity?.savedAt;
  expect(baselineSavedAt).toBeTruthy();
  const baselineSavedAtMs = Date.parse(baselineSavedAt!);
  const baselineTime = baseline.state.time;
  expect(baseline.persistence.playerDirty).toBe(false);

  // One running autosave interval: the clock advances and the next
  // eligible tick persists a savedAt later than the baseline save's.
  await expect
    .poll(
      async () => {
        const current = await runtimeSnapshot(page);
        const savedAt = current.persistence.activeCity?.savedAt ?? null;
        return (
          current.state.time > baselineTime &&
          savedAt !== null &&
          Date.parse(savedAt) > baselineSavedAtMs
        );
      },
      { timeout: 90_000 },
    )
    .toBe(true);

  // Disconnect the watcher and read the transitions it saw: no observed
  // mutation may have entered data-state "dirty" — running clock progress
  // is durable simulation state, never a player edit.
  const stateMutations = await page.evaluate(() => {
    const watch = (
      window as unknown as {
        __caelumE2ESaveStateWatch?: {
          observer: MutationObserver;
          seen: { oldValue: string | null; newValue: string | null }[];
        };
      }
    ).__caelumE2ESaveStateWatch;
    if (watch === undefined) {
      throw new Error("save-state watcher is unavailable");
    }
    watch.observer.disconnect();
    return watch.seen;
  });
  expect(
    stateMutations.filter(
      (mutation) =>
        mutation.oldValue === "dirty" || mutation.newValue === "dirty",
    ),
  ).toEqual([]);

  await expect(status).toHaveAttribute("data-state", "saved");
  await expect(status).toHaveText(/^Autosaved \d+ (s|min) ago$/);
  expect((await runtimeSnapshot(page)).persistence.playerDirty).toBe(false);
});

test("a real failed save keeps dirty and one keyboard Retry recovers", async ({
  page,
}) => {
  await installOneShotCitySaveFailure(page);
  // A second saved city gives the dirty Load a switch target whose durable
  // record must stay untouched when the active city's pre-save fails.
  await createDefaultCity(page, "Second Crossing");
  await createDefaultCity(page, "Retry Crossroads");
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(page, canvas, { x: 7, y: 2 }, { x: 9, y: 2 });

  await openCommandDestination(page, "city");
  const cityPanel = page.getByTestId("panel-city");
  const status = page.getByTestId("topbar-save-status");
  await expect(status).toHaveAttribute("data-state", "dirty");

  const loadTarget = page.getByRole("button", {
    name: "Load Second Crossing",
    exact: true,
  });
  const rowTarget = page
    .locator("[data-testid^='city-row-']")
    .filter({ has: loadTarget });
  const targetSavedAt = await rowTarget
    .locator("time")
    .getAttribute("datetime");
  expect(targetSavedAt).toBeTruthy();

  // The first armed city-store put throws; every later write is real.
  await armOneShotCitySaveFailure(page);

  // Loading from dirty Retry Crossroads must pre-save it inside the gate:
  // the armed put fails that save, so the switch is refused and the chip
  // becomes the recovery surface.
  await loadTarget.click();

  await expect(status).toHaveText("Couldn't save · Retry");
  // The failed chip is the semantic danger surface: the old city stays
  // active and dirty underneath it; the target never opened and no generic
  // city-panel alert joins the chip as a failure surface.
  await expect(status).toHaveAttribute("data-state", "failed");
  await expect(status).toHaveAttribute("role", "alert");
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Retry Crossroads",
  );
  await expect(cityPanel.getByTestId("city-save-status")).toHaveAttribute(
    "data-state",
    "failed",
  );
  await expect(cityPanel.getByTestId("city-save-status")).not.toHaveAttribute(
    "role",
    "alert",
  );
  await expect(cityPanel.getByTestId("city-save-status")).toHaveText(
    "Couldn't save",
  );
  await expect(cityPanel.locator(".city-action-error")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Retry", exact: true }),
  ).toHaveCount(1);
  await expect(
    cityPanel.getByRole("button", { name: "Save Now" }),
  ).toBeVisible();
  await expect(
    cityPanel.getByRole("button", { name: "Retry", exact: true }),
  ).toHaveCount(0);

  const retry = status.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeEnabled();
  await retry.focus();
  expect(
    await retry.evaluate((element) => element === document.activeElement),
  ).toBe(true);
  expect(
    await retry.evaluate((element) => (element as HTMLButtonElement).tabIndex),
  ).toBe(0);

  // The separator and Retry must read as one line with real air between
  // them: a wrapped or flush pair fails this geometry check before Enter.
  const separator = await status.locator(".topbar-save-sep").boundingBox();
  const retryBox = await retry.boundingBox();
  expect(separator).not.toBeNull();
  expect(retryBox).not.toBeNull();
  expect(
    Math.min(retryBox!.y + retryBox!.height, separator!.y + separator!.height) -
      Math.max(retryBox!.y, separator!.y),
    "separator and Retry share the same line",
  ).toBeGreaterThan(0);
  expect(
    retryBox!.x - (separator!.x + separator!.width),
    "separator leaves at least 4px before Retry",
  ).toBeGreaterThanOrEqual(4);

  await retry.press("Enter");

  await expect(status).toHaveAttribute("data-state", "saved");
  await expect(status).toHaveText(/^Saved \d+ (s|min) ago$/);
  await expect(
    page.getByRole("button", { name: "Retry", exact: true }),
  ).toHaveCount(0);
  // The retry saved the active city only: the target row's durable record
  // kept its original saved time.
  await expect(rowTarget.locator("time")).toHaveAttribute(
    "datetime",
    targetSavedAt!,
  );

  // With Retry Crossroads saved, the same Load now succeeds.
  await loadTarget.click();
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Second Crossing",
  );

  await page.reload();
  // Continue names the last-played city — Second Crossing, opened after the
  // retry saved the dirty Retry Crossroads — not the most recently saved
  // one (Retry Crossroads now holds the later savedAt).
  await expect(
    page.getByRole("button", { name: "Continue Second Crossing" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue Retry Crossroads" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Continue Second Crossing" }).click();
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Second Crossing",
  );

  // The retried pre-save persisted: open Retry Crossroads through a plain
  // row Load and verify its durable road after the reload.
  await openCommandDestination(page, "city");
  await page
    .getByRole("button", { name: "Load Retry Crossroads", exact: true })
    .click();
  await expect(page.getByTestId("topbar-city-name")).toHaveText(
    "Retry Crossroads",
  );
  const restored = (await runtimeSnapshot(page)).state;
  for (const x of [7, 8, 9]) {
    expect(
      restored.map.tiles.find((tile) => tile.x === x && tile.y === 2)?.kind,
    ).toBe("road");
  }
});

test("a Load click commits the typed row rename before loading the city", async ({
  page,
}) => {
  await createDefaultCity(page, "Dockside");
  await page.reload();

  const library = page.getByTestId("city-library-screen");
  await expect(library).toBeVisible();
  await page.getByRole("button", { name: "Rename Dockside" }).click();
  const rename = page.getByRole("textbox", { name: "Rename Dockside" });
  await rename.fill("Harbour Reef");

  // The press keeps focus on the input (mousedown is suppressed), so the
  // Load click itself must commit the pending name before the city opens —
  // not drop it with the library.
  await page.getByRole("button", { name: "Load Dockside" }).click();
  await expect(page.getByTestId("topbar-city-name")).toHaveText("Harbour Reef");
});
