import { expect, test, type Page } from "@playwright/test";
import {
  DATABASE_VERSION,
  DEFAULT_DATABASE_NAME,
} from "../../src/persistence/indexedDbCitySaveStore";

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
