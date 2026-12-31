import { describe, expect, it } from "vitest";
import {
  CAMPAIGN_CHAPTERS,
  CHAPTER_CITY_BASE_NAMES,
  LATER_CHAPTERS,
  WEST_END_CHAPTER,
} from "../../src/domain/catalog/chapters";
import { createMemoryCitySaveStore } from "../../src/persistence/memoryCitySaveStore";
import { MAP_SIZES } from "../../src/scenario/sandbox";
import { createWasmBackend } from "../../src/runtime/backend/wasmBackend";
import { createWorkingSaveRuntime } from "../../src/runtime/workingSaveRuntime";

describe("campaign chapter catalog", () => {
  it("lists West End and the three Later chapters in order", () => {
    expect(CAMPAIGN_CHAPTERS.map((chapter) => chapter.title)).toEqual([
      "The West End",
      "Tsukishima",
      "Mong Kok",
      "King's Cross",
    ]);
    expect(LATER_CHAPTERS).toHaveLength(3);
    expect(LATER_CHAPTERS.every((chapter) => !chapter.playable)).toBe(true);
    expect(LATER_CHAPTERS.map((chapter) => chapter.place)).toEqual([
      "Tokyo",
      "Hong Kong",
      "London",
    ]);
    expect(WEST_END_CHAPTER.goals.map((goal) => goal.target)).toEqual([
      3, 80, 50,
    ]);
  });

  it("matches the chapter built and restored by the real WASM core", async () => {
    const backend = await createWasmBackend();
    const store = createMemoryCitySaveStore();
    const runtime = createWorkingSaveRuntime({
      backend,
      saveStore: store,
      initialCity: null,
      now: () => "2026-12-31T00:00:00.000Z",
      createCityId: () => "city-west-end",
      awaitGameplayIdle: async () => undefined,
      installRestoredGameplay: () => undefined,
      publish: () => undefined,
      isRuntimeDead: () => false,
      chapterMark: () => null,
    });

    const started = await runtime.controller.startChapter("westEnd");
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.name).toBe("West End");
    expect(started.value.name).toBe(WEST_END_CHAPTER.cityName);
    expect(started.value.name).toBe(CHAPTER_CITY_BASE_NAMES.westEnd);
    expect(started.value.chapter).toEqual({ id: "westEnd", finished: false });

    const frame = (await backend.presentation()).frame;
    expect(frame.budget).toBe(WEST_END_CHAPTER.startingCapital);
    expect(frame.chapter?.id).toBe(WEST_END_CHAPTER.id);
    expect(frame.chapter?.finished).toBe(false);
    expect(frame.chapter?.goals.map((goal) => goal.kind)).toEqual(
      WEST_END_CHAPTER.goals.map((goal) => goal.kind),
    );
    expect(frame.chapter?.goals.map((goal) => goal.target)).toEqual(
      WEST_END_CHAPTER.goals.map((goal) => goal.target),
    );
    expect(frame.chapter?.goals.map((goal) => goal.met)).toEqual([
      false,
      false,
      false,
    ]);

    const saved = await backend.snapshotForSave();
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.snapshot.budget).toBe(WEST_END_CHAPTER.startingCapital);
    expect(saved.snapshot.rules.sandbox.templateId).toBe("westEnd");
    expect(saved.snapshot.rules.sandbox.mapSize).toBe(WEST_END_CHAPTER.mapSize);
    expect(saved.snapshot.rules.economyPreset).toBe("standard");
    expect(saved.snapshot.rules.sandbox.startingCapital).toBe(
      WEST_END_CHAPTER.startingCapital,
    );
    expect(saved.snapshot.map.width).toBe(
      MAP_SIZES[WEST_END_CHAPTER.mapSize].width,
    );
    expect(saved.snapshot.map.height).toBe(
      MAP_SIZES[WEST_END_CHAPTER.mapSize].height,
    );
    expect(saved.snapshot.chapter).toEqual({
      id: WEST_END_CHAPTER.id,
      metGoals: [false, false, false],
    });
  });
});
