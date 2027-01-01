import { describe, expect, it } from "vitest";
import type {
  CityChapterMark,
  CitySaveStore,
  CitySummary,
} from "../../src/persistence/citySaveStore";
import {
  createMemoryCitySaveStore,
  createMemoryCitySaveStoreFailureControls,
} from "../../src/persistence/memoryCitySaveStore";
import type {
  GameBackend,
  PresentationUpdate,
  RustGameSnapshot,
  SandboxCreationRequest,
  SandboxCreationResult,
} from "../../src/runtime/backend/types";
import type {
  SnapshotError,
  SnapshotResult,
} from "../../src/runtime/backend/persistenceContract";
import {
  createWorkingSaveRuntime,
  type RuntimePersistenceView,
  type WorkingSaveRuntime,
} from "../../src/runtime/workingSaveRuntime";
import { createDelayedCitySaveStore } from "./delayedCitySaveStore";
import {
  createPresentationUpdate,
  createRustSnapshot,
  previewBackendStubs,
} from "../fixtures/rustSnapshot";
import { record, seed } from "../fixtures/citySave";

const ACTIVE_CITY: CitySummary = {
  id: "city-active",
  name: "Active City",
  createdAt: "2026-08-08T09:00:00.000Z",
  templateId: "crossroads",
  savedAt: "2026-08-08T10:00:00.000Z",
  chapter: null,
};

const NEXT_SAVED_AT = "2026-08-08T12:00:00.000Z";

const NEW_CITY_REQUEST = {
  name: "New City",
  economyPreset: "standard",
  templateId: "blankGrid",
  mapSize: "small",
  drivingSide: "right",
} as const;

function backendStub(): GameBackend {
  const snapshot = createRustSnapshot({ paused: true });
  const update = createPresentationUpdate(snapshot, false);
  return {
    ...previewBackendStubs(),
    async dispatch() {
      return { update, applied: false, rejection: null };
    },
    async tick() {
      return { update, applied: false, rejection: null };
    },
    async reset() {
      return { ok: true, update: createPresentationUpdate(snapshot) };
    },
  };
}

function createRuntime(
  initialCity: CitySummary | null = ACTIVE_CITY,
  saveStore: CitySaveStore | null = createMemoryCitySaveStore(),
) {
  return createWorkingSaveRuntime({
    backend: backendStub(),
    ...(saveStore === null ? {} : { saveStore }),
    initialCity,
    now: () => "2026-08-08T12:00:00.000Z",
    createCityId: () => "city-new",
    awaitGameplayIdle: async () => undefined,
    installRestoredGameplay: () => undefined,
    publish: () => undefined,
    isRuntimeDead: () => false,
    chapterMark: () => null,
  });
}

interface TestBackend extends GameBackend {
  calls: string[];
  sandboxRequests: SandboxCreationRequest[];
  setSnapshotForSaveOutcome(outcome: SnapshotResult | Error | null): void;
  setRestoreOutcome(
    outcome:
      | { ok: true; update: PresentationUpdate }
      | { ok: false; error: SnapshotError }
      | Error
      | null,
  ): void;
  setSandboxOutcome(outcome: SandboxCreationResult | Error | null): void;
}

function createTestBackend(
  initial: RustGameSnapshot = createRustSnapshot({ paused: true }),
  events?: string[],
): TestBackend {
  const base = previewBackendStubs();
  let current = initial;
  let snapshotForSaveOutcome: SnapshotResult | Error | null = null;
  let restoreOutcome:
    | Awaited<ReturnType<GameBackend["restoreSnapshot"]>>
    | Error
    | null = null;
  let sandboxOutcome: SandboxCreationResult | Error | null = null;
  const calls: string[] = [];
  const sandboxRequests: SandboxCreationRequest[] = [];

  return {
    ...base,
    calls,
    sandboxRequests,
    setSnapshotForSaveOutcome(outcome) {
      snapshotForSaveOutcome = outcome;
    },
    setRestoreOutcome(outcome) {
      restoreOutcome = outcome;
    },
    setSandboxOutcome(outcome) {
      sandboxOutcome = outcome;
    },
    async snapshotForSave() {
      calls.push("snapshotForSave");
      events?.push("snapshotForSave");
      if (snapshotForSaveOutcome instanceof Error) throw snapshotForSaveOutcome;
      return snapshotForSaveOutcome ?? { ok: true, snapshot: current };
    },
    async buildSandboxSnapshot(request: SandboxCreationRequest) {
      calls.push("buildSandboxSnapshot");
      events?.push("buildSandboxSnapshot");
      sandboxRequests.push(request);
      if (sandboxOutcome instanceof Error) throw sandboxOutcome;
      if (request.kind === "chapter") {
        return (
          sandboxOutcome ?? {
            ok: true,
            snapshot: createRustSnapshot({
              budget: 90_000,
              rules: {
                economyPreset: "standard",
                sandbox: {
                  templateId: "westEnd",
                  mapSize: "medium",
                  startingCapital: 90_000,
                  demandMultiplier: 1,
                },
              },
              chapter: {
                id: request.chapterId,
                metGoals: [false, false, false],
              },
            }),
          }
        );
      }
      return (
        sandboxOutcome ?? {
          ok: true,
          snapshot: createRustSnapshot({ budget: request.startingCapital }),
        }
      );
    },
    async restoreSnapshot(snapshot: unknown) {
      calls.push("restoreSnapshot");
      events?.push("restoreSnapshot");
      if (restoreOutcome instanceof Error) throw restoreOutcome;
      if (restoreOutcome !== null) {
        if (restoreOutcome.ok) {
          // Presentation-only success: the durable snapshot is unchanged.
          current = createRustSnapshot();
        }
        return restoreOutcome;
      }
      current = snapshot as RustGameSnapshot;
      return { ok: true, update: createPresentationUpdate(current) };
    },
    async dispatch() {
      return {
        update: createPresentationUpdate(current, false),
        applied: false,
        rejection: null,
      };
    },
    async tick() {
      return {
        update: createPresentationUpdate(current, false),
        applied: false,
        rejection: null,
      };
    },
    async reset() {
      return { ok: true, update: createPresentationUpdate(current) };
    },
  };
}

interface RuntimeFixture {
  runtime: WorkingSaveRuntime;
  backend: TestBackend;
  saveStore: CitySaveStore | undefined;
  events: string[];
  readonly publications: number;
  readonly publishedViews: RuntimePersistenceView[];
  readonly installedUpdate: PresentationUpdate | null;
  killRuntime(): void;
  failNextInstall(error: Error): void;
}

function createRuntimeFixture(
  options: {
    backend?: TestBackend;
    initialCity?: CitySummary | null;
    saveStore?: CitySaveStore | null;
    now?: () => string;
    createCityId?: () => string;
    awaitGameplayIdle?: () => Promise<void>;
    chapterMark?: () => CityChapterMark | null;
    events?: string[];
  } = {},
): RuntimeFixture {
  const events = options.events ?? [];
  const backend = options.backend ?? createTestBackend(undefined, events);
  const initialCity =
    options.initialCity === undefined ? ACTIVE_CITY : options.initialCity;
  const saveStore =
    options.saveStore === undefined
      ? createMemoryCitySaveStore()
      : options.saveStore;
  let publications = 0;
  const publishedViews: RuntimePersistenceView[] = [];
  let installedUpdate: PresentationUpdate | null = null;
  let runtimeDead = false;
  let installError: Error | null = null;
  const runtime = createWorkingSaveRuntime({
    backend,
    ...(saveStore === null ? {} : { saveStore }),
    initialCity,
    now: options.now ?? (() => NEXT_SAVED_AT),
    createCityId: options.createCityId ?? (() => "city-new"),
    awaitGameplayIdle:
      options.awaitGameplayIdle ??
      (async () => {
        events.push("awaitGameplayIdle");
      }),
    installRestoredGameplay(update) {
      if (installError) {
        const error = installError;
        installError = null;
        throw error;
      }
      installedUpdate = update;
      events.push("installRestoredGameplay");
    },
    publish() {
      publications += 1;
      publishedViews.push(runtime.getView());
    },
    isRuntimeDead: () => runtimeDead,
    chapterMark: options.chapterMark ?? (() => null),
  });

  return {
    runtime,
    backend,
    saveStore: saveStore ?? undefined,
    events,
    get publications() {
      return publications;
    },
    get publishedViews() {
      return publishedViews;
    },
    get installedUpdate() {
      return installedUpdate;
    },
    killRuntime() {
      runtimeDead = true;
    },
    failNextInstall(error: Error) {
      installError = error;
    },
  };
}

describe("working save runtime state", () => {
  it("starts clean for the supplied active city", () => {
    const runtime = createRuntime();

    expect(runtime.getView()).toEqual({
      activeCity: ACTIVE_CITY,
      busy: false,
      dirty: false,
      playerDirty: false,
      save: "idle",
      error: null,
    });

    // The default source is a player edit: both flags rise together.
    runtime.markDirty();

    expect(runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });

  it("marks simulation dirt without the player-edit flag", () => {
    const runtime = createRuntime();

    runtime.markDirty("simulation");

    expect(runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: false,
    });

    // A later player mark upgrades the pending change without touching dirty.
    runtime.markDirty();

    expect(runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });

  it("does not mark an anonymous runtime dirty", () => {
    const runtime = createRuntime(null);

    runtime.markDirty();
    runtime.markDirty("simulation");

    expect(runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
  });
});

describe("working save runtime city lists", () => {
  it("lists an empty city library", async () => {
    const runtime = createRuntime();

    await expect(runtime.controller.listCities()).resolves.toEqual({
      ok: true,
      value: [],
    });
  });

  it("lists populated city summaries", async () => {
    const store = createMemoryCitySaveStore();
    const otherCity: CitySummary = {
      id: "city-other",
      name: "Other City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T11:00:00.000Z",
      chapter: null,
    };
    await seed(store, record(ACTIVE_CITY));
    await seed(store, record(otherCity));
    const runtime = createRuntime(ACTIVE_CITY, store);

    await expect(runtime.controller.listCities()).resolves.toEqual({
      ok: true,
      value: [otherCity, ACTIVE_CITY],
    });
  });

  it("returns a store failure from city listing", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const runtime = createRuntime(
      ACTIVE_CITY,
      createMemoryCitySaveStore({ failures }),
    );
    failures.failNext("listCities", "failed");

    await expect(runtime.controller.listCities()).resolves.toMatchObject({
      ok: false,
      error: { kind: "store", error: { operation: "listCities" } },
    });
  });

  it("maps a throwing city listing adapter to a store failure", async () => {
    const delegate = createMemoryCitySaveStore();
    const store: CitySaveStore = {
      ...delegate,
      async listCities() {
        throw new Error("list failed unexpectedly");
      },
    };
    const runtime = createRuntime(ACTIVE_CITY, store);

    await expect(runtime.controller.listCities()).resolves.toEqual({
      ok: false,
      error: {
        kind: "store",
        error: {
          operation: "listCities",
          code: "failed",
          diagnostic: "list failed unexpectedly",
        },
      },
    });
  });

  it("reports unavailable when no city store is configured", async () => {
    const runtime = createRuntime(ACTIVE_CITY, null);

    await expect(runtime.controller.listCities()).resolves.toEqual({
      ok: false,
      error: { kind: "unavailable" },
    });
  });

  it("keeps an already-started successful city read after disposal", async () => {
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    const delayed = createDelayedCitySaveStore(delegate);
    delayed.defer("listCities");
    let listCalls = 0;
    const store: CitySaveStore = {
      ...delayed,
      listCities() {
        listCalls += 1;
        return delayed.listCities();
      },
    };
    const runtime = createRuntime(ACTIVE_CITY, store);

    const listing = runtime.controller.listCities();
    await Promise.resolve();
    expect(listCalls).toBe(1);

    await delayed.waitForActive("listCities");
    runtime.dispose();
    delayed.releaseNext("listCities");

    await expect(listing).resolves.toEqual({
      ok: true,
      value: [ACTIVE_CITY],
    });
  });
});

describe("working save runtime saves", () => {
  it("saves the active city snapshot and marks it clean", async () => {
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(ACTIVE_CITY));
    fixture.runtime.markDirty();

    const result = await fixture.runtime.controller.save();

    expect(result).toMatchObject({ ok: true, value: { id: ACTIVE_CITY.id } });
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    expect(fixture.runtime.getView().activeCity?.savedAt).toBe(NEXT_SAVED_AT);
    expect(fixture.backend.calls).toEqual(["snapshotForSave"]);
  });

  it("keeps the active city dirty when its update fails", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const delegate = createMemoryCitySaveStore({ failures });
    await seed(delegate, record(ACTIVE_CITY));
    let readCalls = 0;
    let createCalls = 0;
    const store: CitySaveStore = {
      ...delegate,
      readCity(id) {
        readCalls += 1;
        return delegate.readCity(id);
      },
      createCity(value) {
        createCalls += 1;
        return delegate.createCity(value);
      },
    };
    const fixture = createRuntimeFixture({ saveStore: store });
    fixture.runtime.markDirty();
    failures.failNext("updateCity", "failed");

    await expect(fixture.runtime.controller.save()).resolves.toMatchObject({
      ok: false,
      error: { kind: "store", error: { operation: "updateCity" } },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
    expect(readCalls).toBe(0);
    expect(createCalls).toBe(0);
  });

  it("does not create a missing active-city record when update returns not found", async () => {
    const delegate = createMemoryCitySaveStore();
    let createCalls = 0;
    const store: CitySaveStore = {
      ...delegate,
      createCity(value) {
        createCalls += 1;
        return delegate.createCity(value);
      },
    };
    const fixture = createRuntimeFixture({ saveStore: store });
    fixture.runtime.markDirty();

    await expect(fixture.runtime.controller.save()).resolves.toMatchObject({
      ok: false,
      error: {
        kind: "store",
        error: { operation: "updateCity", code: "notFound" },
      },
    });
    expect(createCalls).toBe(0);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });

  it("maps a thrown gameplay-idle wait to a failed save and releases busy", async () => {
    const fixture = createRuntimeFixture({
      awaitGameplayIdle: async () => {
        throw new Error("gameplay did not settle");
      },
    });
    await seed(fixture.saveStore!, record(ACTIVE_CITY));
    fixture.runtime.markDirty();

    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: {
        kind: "backend",
        error: {
          code: "hostFailure",
          diagnostic: "gameplay did not settle",
        },
      },
    });
    expect(fixture.runtime.isBusy()).toBe(false);
    expect(fixture.runtime.getView().save).toBe("failed");
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
    // Save failures live on the save discriminant; the generic persistence
    // error channel belongs to the other operations.
    expect(fixture.runtime.getView().error).toBeNull();
  });

  it("keeps the city dirty when saving returns a backend snapshot failure", async () => {
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(ACTIVE_CITY));
    fixture.runtime.markDirty();
    fixture.backend.setSnapshotForSaveOutcome({
      ok: false,
      error: { code: "invalidSnapshot" },
    });

    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "backend", error: { code: "invalidSnapshot" } },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });

  it("returns no-active-city without writing when no city is active", async () => {
    const fixture = createRuntimeFixture({ initialCity: null });
    let updates = 0;
    const store: CitySaveStore = {
      ...fixture.saveStore!,
      updateCity(id, update) {
        updates += 1;
        return fixture.saveStore!.updateCity(id, update);
      },
    };
    const runtime = createRuntimeFixture({
      initialCity: null,
      saveStore: store,
    }).runtime;

    await expect(runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "noActiveCity" },
    });
    expect(runtime.getView().save).toBe("idle");
    expect(updates).toBe(0);
  });

  it("returns unavailable when saving without a configured store", async () => {
    const fixture = createRuntimeFixture({ saveStore: null });

    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "unavailable" },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      busy: false,
      save: "failed",
    });
    expect(
      fixture.publishedViews.map((view) => [view.busy, view.save]),
    ).toEqual([
      [true, "saving"],
      [false, "failed"],
    ]);
  });

  it("reports a failed save when a dirty switch has no configured store", async () => {
    const fixture = createRuntimeFixture({ saveStore: null });
    fixture.runtime.markDirty();

    await expect(
      fixture.runtime.controller.load("city-loaded"),
    ).resolves.toEqual({
      ok: false,
      error: { kind: "switchSaveFailed" },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      busy: false,
      dirty: true,
      playerDirty: true,
      save: "failed",
      error: null,
      activeCity: ACTIVE_CITY,
    });
    expect(
      fixture.publishedViews.map((view) => [view.busy, view.save]),
    ).toEqual([
      [true, "idle"],
      [true, "saving"],
      [false, "failed"],
    ]);
  });

  it("returns noActiveCity when both active city and store are absent", async () => {
    const fixture = createRuntimeFixture({
      initialCity: null,
      saveStore: null,
    });

    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "noActiveCity" },
    });
  });

  it("allows city listing while a save is waiting for its store update", async () => {
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    const delayed = createDelayedCitySaveStore(delegate);
    delayed.defer("updateCity");
    const fixture = createRuntimeFixture({ saveStore: delayed });

    const saving = fixture.runtime.controller.save();
    expect(fixture.runtime.getView().busy).toBe(true);
    await delayed.waitForActive("updateCity");

    await expect(fixture.runtime.controller.listCities()).resolves.toEqual({
      ok: true,
      value: [ACTIVE_CITY],
    });

    delayed.releaseNext("updateCity");
    await saving;
  });

  it("rejects overlapping mutations while a save is busy", async () => {
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    const delayed = createDelayedCitySaveStore(delegate);
    delayed.defer("updateCity");
    const fixture = createRuntimeFixture({ saveStore: delayed });

    const saving = fixture.runtime.controller.save();
    expect(fixture.runtime.getView().busy).toBe(true);
    await delayed.waitForActive("updateCity");

    await expect(
      fixture.runtime.controller.renameCity(ACTIVE_CITY.id, "Other"),
    ).resolves.toEqual({
      ok: false,
      error: { kind: "busy" },
    });

    delayed.releaseNext("updateCity");
    await saving;
  });

  it("suppresses final publication after synchronous disposal", async () => {
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    const delayed = createDelayedCitySaveStore(delegate);
    delayed.defer("updateCity");
    const fixture = createRuntimeFixture({ saveStore: delayed });

    const saving = fixture.runtime.controller.save();
    expect(fixture.runtime.getView().busy).toBe(true);
    await delayed.waitForActive("updateCity");
    const publicationsBeforeDispose = fixture.publications;

    fixture.runtime.dispose();
    expect(fixture.publications).toBe(publicationsBeforeDispose);

    delayed.releaseNext("updateCity");
    await saving;
    expect(fixture.publications).toBe(publicationsBeforeDispose);
  });
});

describe("working save runtime save status", () => {
  function transitions(
    fixture: RuntimeFixture,
  ): Array<[boolean, RuntimePersistenceView["save"]]> {
    return fixture.publishedViews.map((view) => [view.busy, view.save]);
  }

  it("marks an admitted save as saving and returns it to idle on success", async () => {
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    const delayed = createDelayedCitySaveStore(delegate);
    delayed.defer("updateCity");
    const fixture = createRuntimeFixture({ saveStore: delayed });
    fixture.runtime.markDirty();

    const saving = fixture.runtime.controller.save();
    await delayed.waitForActive("updateCity");
    expect(fixture.runtime.getView()).toMatchObject({
      busy: true,
      save: "saving",
      dirty: true,
      playerDirty: true,
    });

    delayed.releaseNext("updateCity");
    await expect(saving).resolves.toMatchObject({
      ok: true,
      value: { id: ACTIVE_CITY.id },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      busy: false,
      save: "idle",
      dirty: false,
      playerDirty: false,
    });
    expect(transitions(fixture)).toEqual([
      [true, "saving"],
      [false, "idle"],
    ]);
  });

  it("marks a failed update as failed while keeping the city dirty, then retries", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(ACTIVE_CITY));
    const fixture = createRuntimeFixture({ saveStore: store });
    fixture.runtime.markDirty();
    failures.failNext("updateCity", "failed");

    await expect(fixture.runtime.controller.save()).resolves.toMatchObject({
      ok: false,
      error: { kind: "store", error: { operation: "updateCity" } },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      busy: false,
      save: "failed",
      dirty: true,
      playerDirty: true,
      error: null,
    });

    const retry = fixture.runtime.controller.save();
    expect(fixture.runtime.getView().save).toBe("saving");
    await expect(retry).resolves.toMatchObject({ ok: true });
    expect(fixture.runtime.getView()).toMatchObject({
      save: "idle",
      dirty: false,
      playerDirty: false,
    });
    expect(transitions(fixture)).toEqual([
      [true, "saving"],
      [false, "failed"],
      [true, "saving"],
      [false, "idle"],
    ]);
  });

  it("publishes the final failed status for idle-wait, backend, and storage throws", async () => {
    const idleThrow = createRuntimeFixture({
      awaitGameplayIdle: async () => {
        throw new Error("gameplay did not settle");
      },
    });
    idleThrow.runtime.markDirty();
    await idleThrow.runtime.controller.save();

    const backendThrow = createRuntimeFixture();
    await seed(backendThrow.saveStore!, record(ACTIVE_CITY));
    backendThrow.runtime.markDirty();
    backendThrow.backend.setSnapshotForSaveOutcome(
      new Error("snapshot response was lost"),
    );
    await backendThrow.runtime.controller.save();

    const storageThrow = createRuntimeFixture({
      saveStore: {
        ...createMemoryCitySaveStore(),
        async updateCity() {
          throw new Error("storage closed");
        },
      },
    });
    await seed(storageThrow.saveStore!, record(ACTIVE_CITY));
    storageThrow.runtime.markDirty();
    await storageThrow.runtime.controller.save();

    for (const fixture of [idleThrow, backendThrow, storageThrow]) {
      expect(transitions(fixture)).toEqual([
        [true, "saving"],
        [false, "failed"],
      ]);
      expect(fixture.runtime.getView()).toMatchObject({
        busy: false,
        save: "failed",
        dirty: true,
        playerDirty: true,
      });
    }
  });

  it("releases the busy gate when a subscriber throws at admission", async () => {
    const store = createMemoryCitySaveStore();
    await seed(store, record(ACTIVE_CITY));
    let publications = 0;
    const runtime = createWorkingSaveRuntime({
      backend: backendStub(),
      saveStore: store,
      initialCity: ACTIVE_CITY,
      now: () => NEXT_SAVED_AT,
      createCityId: () => "city-new",
      awaitGameplayIdle: async () => undefined,
      installRestoredGameplay: () => undefined,
      publish() {
        publications += 1;
        if (publications === 1) throw new Error("subscriber exploded");
      },
      isRuntimeDead: () => false,
      chapterMark: () => null,
    });

    await expect(runtime.controller.save()).resolves.toMatchObject({
      ok: false,
      error: { kind: "backend", error: { code: "hostFailure" } },
    });
    expect(runtime.isBusy()).toBe(false);
    expect(runtime.getView().save).toBe("failed");

    await expect(runtime.controller.save()).resolves.toMatchObject({
      ok: true,
    });
    expect(runtime.getView()).toMatchObject({ busy: false, save: "idle" });
  });

  it("leaves the save status unchanged when a busy gate rejects Save", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const base = createMemoryCitySaveStore({ failures });
    await seed(base, record(ACTIVE_CITY));
    const delayed = createDelayedCitySaveStore(base);
    delayed.defer("renameCity");
    const fixture = createRuntimeFixture({ saveStore: delayed });
    fixture.runtime.markDirty();
    failures.failNext("updateCity", "failed");
    await fixture.runtime.controller.save();
    expect(fixture.runtime.getView().save).toBe("failed");

    const renaming = fixture.runtime.controller.renameCity(
      ACTIVE_CITY.id,
      "Renamed City",
    );
    await delayed.waitForActive("renameCity");
    expect(fixture.runtime.isBusy()).toBe(true);

    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "busy" },
    });
    expect(fixture.runtime.getView().save).toBe("failed");

    delayed.releaseNext("renameCity");
    await renaming;
    expect(fixture.runtime.getView().save).toBe("failed");
  });

  it("keeps generic errors independent from the save channel", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(ACTIVE_CITY));
    const fixture = createRuntimeFixture({ saveStore: store });

    failures.failNext("renameCity", "failed");
    await fixture.runtime.controller.renameCity(ACTIVE_CITY.id, "Nope");
    const genericError = fixture.runtime.getView().error;
    expect(genericError).toMatchObject({
      kind: "store",
      error: { operation: "renameCity" },
    });

    fixture.runtime.markDirty();
    failures.failNext("updateCity", "failed");
    await fixture.runtime.controller.save();
    expect(fixture.runtime.getView().save).toBe("failed");
    expect(fixture.runtime.getView().error).toEqual(genericError);

    await expect(fixture.runtime.controller.save()).resolves.toMatchObject({
      ok: true,
    });
    expect(fixture.runtime.getView().save).toBe("idle");
    expect(fixture.runtime.getView().error).toEqual(genericError);
  });

  it("resets a prior failure when a load replaces the active city", async () => {
    const loadedCity: CitySummary = {
      id: "city-loaded",
      name: "Loaded City",
      createdAt: "2026-08-08T07:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T09:15:00.000Z",
      chapter: null,
    };
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(ACTIVE_CITY));
    await seed(store, record(loadedCity));
    const fixture = createRuntimeFixture({ saveStore: store });

    failures.failNext("updateCity", "failed");
    await fixture.runtime.controller.save();
    expect(fixture.runtime.getView().save).toBe("failed");

    await expect(
      fixture.runtime.controller.load(loadedCity.id),
    ).resolves.toMatchObject({ ok: true });
    expect(fixture.runtime.getView().save).toBe("idle");
    expect(fixture.runtime.getView().activeCity).toEqual(loadedCity);
  });
});

describe("working save runtime loads", () => {
  it("installs a stored snapshot and makes its city active and clean", async () => {
    const loadedCity: CitySummary = {
      id: "city-loaded",
      name: "Loaded City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T11:30:00.000Z",
      chapter: null,
    };
    const loadedSnapshot = createRustSnapshot({ budget: 321_000 });
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(loadedCity, loadedSnapshot));

    await expect(
      fixture.runtime.controller.load(loadedCity.id),
    ).resolves.toEqual({
      ok: true,
      value: loadedCity,
    });
    expect(fixture.installedUpdate).toEqual(
      createPresentationUpdate(loadedSnapshot),
    );
    expect(fixture.runtime.getView().activeCity).toEqual(loadedCity);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
  });

  it("returns a read failure without changing the active city", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    const fixture = createRuntimeFixture({ saveStore: store });
    failures.failNext("readCity", "failed");

    await expect(
      fixture.runtime.controller.load("city-missing"),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        kind: "loadFailed",
        error: {
          operation: "readCity",
          code: "failed",
          cityId: "city-missing",
        },
      },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    // loadFailed stays out of the shared error surface; the caller owns it.
    expect(fixture.runtime.getView().error).toBeNull();
  });

  it("wraps a missing-city read as a load failure", async () => {
    const fixture = createRuntimeFixture();

    await expect(
      fixture.runtime.controller.load("city-never-saved"),
    ).resolves.toEqual({
      ok: false,
      error: {
        kind: "loadFailed",
        error: {
          operation: "readCity",
          code: "notFound",
          cityId: "city-never-saved",
        },
      },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView().error).toBeNull();
  });

  it("preserves the active identity for a returned restore rejection", async () => {
    const loadedCity: CitySummary = {
      id: "city-loaded",
      name: "Loaded City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T11:30:00.000Z",
      chapter: null,
    };
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(loadedCity));
    fixture.backend.setRestoreOutcome({
      ok: false,
      error: { code: "invalidSnapshot" },
    });

    await expect(
      fixture.runtime.controller.load(loadedCity.id),
    ).resolves.toEqual({
      ok: false,
      error: { kind: "loadFailed", error: { code: "invalidSnapshot" } },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    expect(fixture.runtime.getView().error).toBeNull();
    expect(fixture.installedUpdate).toBeNull();
  });

  it("detaches after a thrown ambiguous restore and prevents a later save", async () => {
    const loadedCity: CitySummary = {
      id: "city-loaded",
      name: "Loaded City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T11:30:00.000Z",
      chapter: null,
    };
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(loadedCity));
    let updates = 0;
    const store: CitySaveStore = {
      ...delegate,
      readCity(id) {
        // A change admitted while the destination read is in flight lands
        // after the dirty pre-save check: the ambiguous loss below must
        // still clear both flags with the identity.
        fixture.runtime.markDirty();
        return delegate.readCity(id);
      },
      updateCity(id, update) {
        updates += 1;
        return delegate.updateCity(id, update);
      },
    };
    const fixture = createRuntimeFixture({ saveStore: store });
    fixture.backend.setSnapshotForSaveOutcome(new Error("save failed"));
    await fixture.runtime.controller.save();
    expect(fixture.runtime.getView().save).toBe("failed");
    fixture.backend.setRestoreOutcome(new Error("restore response was lost"));

    await expect(
      fixture.runtime.controller.load(loadedCity.id),
    ).resolves.toEqual({
      ok: false,
      error: {
        kind: "loadFailed",
        error: {
          code: "hostFailure",
          diagnostic: "restore response was lost",
        },
      },
    });
    expect(fixture.runtime.getView().activeCity).toBeNull();
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    expect(fixture.runtime.getView().save).toBe("idle");

    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "noActiveCity" },
    });
    expect(updates).toBe(0);
  });

  it("returns unavailable when loading without a configured store", async () => {
    const fixture = createRuntimeFixture({ saveStore: null });

    await expect(fixture.runtime.controller.load("city-any")).resolves.toEqual({
      ok: false,
      error: { kind: "unavailable" },
    });
  });

  it("detaches after a thrown install and prevents a later save", async () => {
    const loadedCity: CitySummary = {
      id: "city-loaded",
      name: "Loaded City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T11:30:00.000Z",
      chapter: null,
    };
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(loadedCity));
    let updates = 0;
    const store: CitySaveStore = {
      ...delegate,
      readCity(id) {
        // Same mid-load race as the thrown-restore case: the change lands
        // after the pre-save check and the ambiguous loss clears it.
        fixture.runtime.markDirty();
        return delegate.readCity(id);
      },
      updateCity(id, update) {
        updates += 1;
        return delegate.updateCity(id, update);
      },
    };
    const fixture = createRuntimeFixture({ saveStore: store });
    fixture.backend.setSnapshotForSaveOutcome(new Error("save failed"));
    await fixture.runtime.controller.save();
    expect(fixture.runtime.getView().save).toBe("failed");
    fixture.failNextInstall(new Error("install was lost"));

    await expect(
      fixture.runtime.controller.load(loadedCity.id),
    ).resolves.toEqual({
      ok: false,
      error: {
        kind: "loadFailed",
        error: {
          code: "hostFailure",
          diagnostic: "install was lost",
        },
      },
    });
    expect(fixture.runtime.getView().activeCity).toBeNull();
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    expect(fixture.runtime.getView().save).toBe("idle");

    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "noActiveCity" },
    });
    expect(updates).toBe(0);
  });

  it("does not restore after disposal when a read resolves late", async () => {
    const loadedCity: CitySummary = {
      id: "city-loaded",
      name: "Loaded City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T11:30:00.000Z",
      chapter: null,
    };
    const loadedSnapshot = createRustSnapshot({ budget: 321_000 });
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(loadedCity, loadedSnapshot));
    const delayed = createDelayedCitySaveStore(delegate);
    delayed.defer("readCity");
    const fixture = createRuntimeFixture({ saveStore: delayed });

    const loading = fixture.runtime.controller.load(loadedCity.id);
    await delayed.waitForActive("readCity");
    const publicationsBeforeDispose = fixture.publications;

    fixture.runtime.dispose();
    delayed.releaseNext("readCity");

    await expect(loading).resolves.toEqual({
      ok: false,
      error: { kind: "unavailable" },
    });
    expect(fixture.backend.calls).not.toContain("restoreSnapshot");
    expect(fixture.installedUpdate).toBeNull();
    expect(fixture.publications).toBe(publicationsBeforeDispose);
  });
});

describe("working save runtime new cities", () => {
  it("builds, stores, restores, and installs a new city in order", async () => {
    const events: string[] = [];
    const delegate = createMemoryCitySaveStore();
    const store: CitySaveStore = {
      ...delegate,
      createCity(value) {
        events.push("createCity");
        return delegate.createCity(value);
      },
    };
    const fixture = createRuntimeFixture({ saveStore: store, events });

    await expect(
      fixture.runtime.controller.createCity(NEW_CITY_REQUEST),
    ).resolves.toEqual({
      ok: true,
      value: {
        id: "city-new",
        name: "New City",
        createdAt: NEXT_SAVED_AT,
        savedAt: NEXT_SAVED_AT,
        templateId: "blankGrid",
        chapter: null,
      },
    });
    expect(events.filter((event) => event !== "awaitGameplayIdle")).toEqual([
      "buildSandboxSnapshot",
      "createCity",
      "restoreSnapshot",
      "installRestoredGameplay",
    ]);
    await expect(delegate.readCity("city-new")).resolves.toMatchObject({
      ok: true,
      value: {
        city: {
          id: "city-new",
          name: "New City",
          createdAt: NEXT_SAVED_AT,
          templateId: "blankGrid",
          chapter: null,
        },
        savedAt: NEXT_SAVED_AT,
      },
    });
  });

  it("translates player New City choices to the current hidden settings", async () => {
    const fixture = createRuntimeFixture({ initialCity: null });

    await fixture.runtime.controller.createCity({
      name: "Creative Grid",
      economyPreset: "creative",
      templateId: "blankGrid",
      mapSize: "small",
      drivingSide: "right",
    });

    expect(fixture.backend.sandboxRequests).toEqual([
      {
        kind: "sandbox",
        templateId: "blankGrid",
        mapSize: "small",
        drivingSide: "right",
        economyPreset: "creative",
        startingCapital: 120_000,
        demandMultiplier: 1,
      },
    ]);
  });

  it("returns a sandbox candidate failure without creating a city", async () => {
    const backend = createTestBackend();
    backend.setSandboxOutcome({
      ok: false,
      error: {
        code: "unknownTemplateId",
        context: { templateId: NEW_CITY_REQUEST.templateId },
      },
    });
    const fixture = createRuntimeFixture({ backend });

    await expect(
      fixture.runtime.controller.createCity(NEW_CITY_REQUEST),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: "sandbox", error: { code: "unknownTemplateId" } },
    });
    await expect(
      fixture.saveStore!.readCity("city-new"),
    ).resolves.toMatchObject({
      ok: false,
      error: { operation: "readCity", code: "notFound", cityId: "city-new" },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
  });

  it("creates a city when the uniqueness list cannot be read", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    const fixture = createRuntimeFixture({ saveStore: store });
    failures.failNext("listCities", "failed");

    await expect(
      fixture.runtime.controller.createCity(NEW_CITY_REQUEST),
    ).resolves.toMatchObject({
      ok: true,
      value: { id: "city-new", name: "New City" },
    });
    await expect(store.readCity("city-new")).resolves.toMatchObject({
      ok: true,
      value: { city: { name: "New City" } },
    });
  });

  it("returns a create conflict without replacing the active city", async () => {
    const store = createMemoryCitySaveStore();
    await seed(
      store,
      record({
        id: "city-new",
        name: "Existing City",
        createdAt: "2026-08-08T07:00:00.000Z",
        templateId: "crossroads",
        savedAt: "2026-08-08T08:00:00.000Z",
        chapter: null,
      }),
    );
    const fixture = createRuntimeFixture({ saveStore: store });

    await expect(
      fixture.runtime.controller.createCity(NEW_CITY_REQUEST),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        kind: "store",
        error: {
          operation: "createCity",
          code: "conflict",
          cityId: "city-new",
        },
      },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.backend.calls).toEqual(["buildSandboxSnapshot"]);
  });

  it("returns a definite create failure without creating a city", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    const fixture = createRuntimeFixture({ saveStore: store });
    failures.failNext("createCity", "failed");

    await expect(
      fixture.runtime.controller.createCity(NEW_CITY_REQUEST),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: "store", error: { operation: "createCity" } },
    });
    await expect(store.readCity("city-new")).resolves.toMatchObject({
      ok: false,
      error: { operation: "readCity", code: "notFound", cityId: "city-new" },
    });
  });

  it("keeps the prior active city after a returned new-city activation failure", async () => {
    const fixture = createRuntimeFixture();
    fixture.backend.setRestoreOutcome({
      ok: false,
      error: { code: "invalidSnapshot" },
    });

    await expect(
      fixture.runtime.controller.createCity(NEW_CITY_REQUEST),
    ).resolves.toEqual({
      ok: false,
      error: { kind: "backend", error: { code: "invalidSnapshot" } },
    });
    await expect(
      fixture.saveStore!.readCity("city-new"),
    ).resolves.toMatchObject({
      ok: true,
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    expect(fixture.installedUpdate).toBeNull();
  });

  it("keeps the created record but detaches after a thrown new-city activation", async () => {
    const fixture = createRuntimeFixture();
    fixture.backend.setRestoreOutcome(new Error("new city restore was lost"));

    await expect(
      fixture.runtime.controller.createCity(NEW_CITY_REQUEST),
    ).resolves.toEqual({
      ok: false,
      error: {
        kind: "backend",
        error: {
          code: "hostFailure",
          diagnostic: "new city restore was lost",
        },
      },
    });
    await expect(
      fixture.saveStore!.readCity("city-new"),
    ).resolves.toMatchObject({
      ok: true,
    });
    expect(fixture.runtime.getView().activeCity).toBeNull();
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "noActiveCity" },
    });
  });

  it("keeps the created record but detaches after a thrown new-city install", async () => {
    const fixture = createRuntimeFixture();
    fixture.failNextInstall(new Error("new city install was lost"));

    await expect(
      fixture.runtime.controller.createCity(NEW_CITY_REQUEST),
    ).resolves.toEqual({
      ok: false,
      error: {
        kind: "backend",
        error: {
          code: "hostFailure",
          diagnostic: "new city install was lost",
        },
      },
    });
    await expect(
      fixture.saveStore!.readCity("city-new"),
    ).resolves.toMatchObject({
      ok: true,
    });
    expect(fixture.runtime.getView().activeCity).toBeNull();
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "noActiveCity" },
    });
  });
});

describe("working save runtime drain-race guard", () => {
  // Create/Load no longer check the dirty flag first, but an
  // already-admitted gameplay operation can apply during the awaitGameplayIdle
  // drain inside runExclusive and mark the active city dirty even when it was
  // clean at click time. The runtime saves the active city first, inside the
  // same gate, before touching the target city.
  it("saves the dirty active city once before reading the load target", async () => {
    const loadedCity: CitySummary = {
      id: "city-loaded",
      name: "Loaded City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T11:30:00.000Z",
      chapter: null,
    };
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    await seed(delegate, record(loadedCity));
    const storeEvents: string[] = [];
    const store: CitySaveStore = {
      ...delegate,
      updateCity(id, update) {
        return delegate.updateCity(id, update).then((result) => {
          storeEvents.push(`updated:${id}`);
          return result;
        });
      },
      readCity(id) {
        storeEvents.push(`read:${id}`);
        return delegate.readCity(id);
      },
    };
    const fixture = createRuntimeFixture({
      saveStore: store,
      awaitGameplayIdle: async () => {
        fixture.runtime.markDirty();
      },
    });

    await expect(
      fixture.runtime.controller.load(loadedCity.id),
    ).resolves.toMatchObject({
      ok: true,
      value: { id: loadedCity.id },
    });

    // Recorded at the store boundary: A's write completed before B's read was
    // invoked, and A was written exactly once.
    expect(storeEvents).toEqual([
      `updated:${ACTIVE_CITY.id}`,
      `read:${loadedCity.id}`,
    ]);
    expect(fixture.publishedViews).toContainEqual(
      expect.objectContaining({
        busy: true,
        dirty: true,
        playerDirty: true,
        save: "saving",
      }),
    );
    await expect(delegate.readCity(ACTIVE_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { savedAt: NEXT_SAVED_AT },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      busy: false,
      dirty: false,
      playerDirty: false,
      save: "idle",
      error: null,
      activeCity: { ...loadedCity },
    });
  });

  it("keeps the dirty city active when the pre-save fails, then Retry saves only it", async () => {
    const loadedCity: CitySummary = {
      id: "city-loaded",
      name: "Loaded City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T11:30:00.000Z",
      chapter: null,
    };
    const failures = createMemoryCitySaveStoreFailureControls();
    const base = createMemoryCitySaveStore({ failures });
    const activeRecord = record(ACTIVE_CITY);
    await seed(base, activeRecord);
    await seed(base, record(loadedCity));
    const readIds: string[] = [];
    const store: CitySaveStore = {
      ...base,
      readCity(id) {
        readIds.push(id);
        return base.readCity(id);
      },
    };
    const fixture = createRuntimeFixture({
      saveStore: store,
      awaitGameplayIdle: async () => {
        fixture.runtime.markDirty();
      },
    });
    failures.failNext("updateCity", "failed");

    await expect(
      fixture.runtime.controller.load(loadedCity.id),
    ).resolves.toEqual({
      ok: false,
      error: { kind: "switchSaveFailed" },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      busy: false,
      dirty: true,
      playerDirty: true,
      save: "failed",
      error: null,
      activeCity: ACTIVE_CITY,
    });
    await expect(base.readCity(ACTIVE_CITY.id)).resolves.toEqual({
      ok: true,
      value: activeRecord,
    });
    expect(readIds).toEqual([]);
    expect(fixture.backend.calls).toEqual(["snapshotForSave"]);

    await expect(fixture.runtime.controller.save()).resolves.toMatchObject({
      ok: true,
      value: { id: ACTIVE_CITY.id, savedAt: NEXT_SAVED_AT },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      busy: false,
      dirty: false,
      playerDirty: false,
      save: "idle",
      error: null,
      activeCity: { ...ACTIVE_CITY, savedAt: NEXT_SAVED_AT },
    });
    expect(readIds).toEqual([]);
    expect(fixture.backend.calls).toEqual([
      "snapshotForSave",
      "snapshotForSave",
    ]);
  });

  it("saves the dirty active city before creating the new one", async () => {
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    const delayed = createDelayedCitySaveStore(delegate);
    const fixture = createRuntimeFixture({
      saveStore: delayed,
      awaitGameplayIdle: async () => {
        fixture.runtime.markDirty();
      },
    });

    await expect(
      fixture.runtime.controller.createCity(NEW_CITY_REQUEST),
    ).resolves.toMatchObject({
      ok: true,
      value: { id: "city-new", name: "New City" },
    });
    expect(delayed.mutationOrder()).toEqual(["updateCity", "createCity"]);
    expect(fixture.runtime.getView()).toMatchObject({
      busy: false,
      dirty: false,
      playerDirty: false,
      save: "idle",
      error: null,
      activeCity: { id: "city-new", savedAt: NEXT_SAVED_AT },
    });
    await expect(delegate.readCity(ACTIVE_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { savedAt: NEXT_SAVED_AT },
    });
  });

  it("refuses blank and duplicate create names before listing or writing", async () => {
    const events: string[] = [];
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    const store: CitySaveStore = {
      ...delegate,
      listCities() {
        events.push("listCities");
        return delegate.listCities();
      },
      createCity(value) {
        events.push("createCity");
        return delegate.createCity(value);
      },
      updateCity(id, update) {
        events.push("updateCity");
        return delegate.updateCity(id, update);
      },
    };
    const fixture = createRuntimeFixture({ saveStore: store, events });
    fixture.runtime.markDirty();

    await expect(
      fixture.runtime.controller.createCity({
        ...NEW_CITY_REQUEST,
        name: "   ",
      }),
    ).resolves.toEqual({ ok: false, error: { kind: "emptyName" } });
    // Only the gameplay drain ran: no listing, no dirty pre-save write, no
    // sandbox build, no store create.
    expect(events).toEqual(["awaitGameplayIdle"]);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
      error: null,
    });

    await expect(
      fixture.runtime.controller.createCity({
        ...NEW_CITY_REQUEST,
        name: "  active   city ",
      }),
    ).resolves.toEqual({
      ok: false,
      // The duplicate reports the existing city's stored name, the same
      // city the inline hints name.
      error: { kind: "duplicateName", name: "Active City" },
    });
    // The uniqueness listing ran, but no dirty pre-save, sandbox build, or
    // store create happened (each refusal drains once).
    expect(events).toEqual([
      "awaitGameplayIdle",
      "awaitGameplayIdle",
      "listCities",
    ]);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
      error: null,
    });
  });

  it("stops a create at the name listing when disposal lands during the read", async () => {
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    const delayed = createDelayedCitySaveStore(delegate);
    delayed.defer("listCities");
    const fixture = createRuntimeFixture({ saveStore: delayed });
    fixture.runtime.markDirty();

    const pending = fixture.runtime.controller.createCity(NEW_CITY_REQUEST);
    await delayed.waitForActive("listCities");
    fixture.runtime.dispose();
    delayed.releaseNext("listCities");

    await expect(pending).resolves.toEqual({
      ok: false,
      error: { kind: "unavailable" },
    });
    // No dirty pre-save write, no create write, and no candidate build:
    // the gated work stops at the single post-read liveness check once
    // the runtime is disposed.
    expect(fixture.backend.calls).toEqual([]);
    expect(delayed.mutationOrder()).toEqual([]);
  });

  it("stores a trimmed create name while preserving internal spacing and case", async () => {
    const fixture = createRuntimeFixture({ initialCity: null });

    await expect(
      fixture.runtime.controller.createCity({
        ...NEW_CITY_REQUEST,
        name: "  Riverside   Junction  ",
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { name: "Riverside   Junction" },
    });
    await expect(
      fixture.saveStore!.readCity("city-new"),
    ).resolves.toMatchObject({
      ok: true,
      value: { city: { name: "Riverside   Junction" } },
    });
  });
});

describe("working save runtime city library mutations", () => {
  it("marks both dirty flags after a changed active rename", async () => {
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(ACTIVE_CITY));

    await expect(
      fixture.runtime.controller.renameCity(ACTIVE_CITY.id, "Renamed City"),
    ).resolves.toEqual({
      ok: true,
      value: { ...ACTIVE_CITY, name: "Renamed City" },
    });
    expect(fixture.runtime.getView().activeCity).toEqual({
      ...ACTIVE_CITY,
      name: "Renamed City",
    });
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });

  it("writes a same-name active rename without dirtying either flag", async () => {
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(ACTIVE_CITY));

    await expect(
      fixture.runtime.controller.renameCity(ACTIVE_CITY.id, "  Active City  "),
    ).resolves.toMatchObject({ ok: true });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
  });

  it("renames an inactive city without changing the active city or dirty state", async () => {
    const inactiveCity: CitySummary = {
      id: "city-inactive",
      name: "Inactive City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T09:00:00.000Z",
      chapter: null,
    };
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(ACTIVE_CITY));
    await seed(fixture.saveStore!, record(inactiveCity));

    // A clean city stays clean: an inactive rename never dirties it.
    await expect(
      fixture.runtime.controller.renameCity(inactiveCity.id, "Changed City"),
    ).resolves.toEqual({
      ok: true,
      value: { ...inactiveCity, name: "Changed City" },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    await expect(
      fixture.saveStore!.readCity(inactiveCity.id),
    ).resolves.toMatchObject({
      ok: true,
      value: { city: { name: "Changed City" } },
    });

    // Pending changes of either kind survive an unrelated rename untouched.
    fixture.runtime.markDirty();
    await expect(
      fixture.runtime.controller.renameCity(inactiveCity.id, "Changed Again"),
    ).resolves.toMatchObject({ ok: true });
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });

  it("renames a city when the uniqueness list cannot be read", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(ACTIVE_CITY));
    const fixture = createRuntimeFixture({ saveStore: store });
    failures.failNext("listCities", "failed");

    await expect(
      fixture.runtime.controller.renameCity(ACTIVE_CITY.id, "Renamed City"),
    ).resolves.toMatchObject({
      ok: true,
      value: { id: ACTIVE_CITY.id, name: "Renamed City" },
    });
    await expect(store.readCity(ACTIVE_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { city: { name: "Renamed City" } },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });

  it("refuses a rename that duplicates another city and writes nothing", async () => {
    const inactiveCity: CitySummary = {
      id: "city-inactive",
      name: "Inactive City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T09:00:00.000Z",
      chapter: null,
    };
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(ACTIVE_CITY));
    await seed(fixture.saveStore!, record(inactiveCity));

    await expect(
      fixture.runtime.controller.renameCity(ACTIVE_CITY.id, " inactive city "),
    ).resolves.toEqual({
      ok: false,
      // The existing city's stored name, like every duplicateName report.
      error: { kind: "duplicateName", name: "Inactive City" },
    });
    await expect(
      fixture.saveStore!.readCity(ACTIVE_CITY.id),
    ).resolves.toMatchObject({
      ok: true,
      value: { city: { name: "Active City" } },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView().error).toEqual({
      kind: "duplicateName",
      name: "Inactive City",
    });
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
  });

  it("keeps active identity and dirty state when renaming it fails", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(ACTIVE_CITY));
    const fixture = createRuntimeFixture({ saveStore: store });
    fixture.runtime.markDirty();
    failures.failNext("renameCity", "failed");

    await expect(
      fixture.runtime.controller.renameCity(ACTIVE_CITY.id, "Renamed City"),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: "store", error: { operation: "renameCity" } },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });

  it("deletes an inactive city without changing the active city or dirty state", async () => {
    const inactiveCity: CitySummary = {
      id: "city-inactive",
      name: "Inactive City",
      createdAt: "2026-08-08T08:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-08-08T09:00:00.000Z",
      chapter: null,
    };
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(ACTIVE_CITY));
    await seed(fixture.saveStore!, record(inactiveCity));
    fixture.runtime.markDirty();

    await expect(
      fixture.runtime.controller.deleteCity(inactiveCity.id),
    ).resolves.toEqual({ ok: true, value: undefined });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });

  it("clears an active city only after its deletion succeeds", async () => {
    const fixture = createRuntimeFixture();
    await seed(fixture.saveStore!, record(ACTIVE_CITY));
    fixture.runtime.markDirty();

    await expect(
      fixture.runtime.controller.deleteCity(ACTIVE_CITY.id),
    ).resolves.toEqual({ ok: true, value: undefined });
    expect(fixture.runtime.getView().activeCity).toBeNull();
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: false,
      playerDirty: false,
    });
    expect(fixture.backend.calls).toEqual([]);
  });

  it("keeps an active city and dirty state when deletion fails", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(ACTIVE_CITY));
    const fixture = createRuntimeFixture({ saveStore: store });
    fixture.runtime.markDirty();
    failures.failNext("deleteCity", "failed");

    await expect(
      fixture.runtime.controller.deleteCity(ACTIVE_CITY.id),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: "store", error: { operation: "deleteCity" } },
    });
    expect(fixture.runtime.getView().activeCity).toEqual(ACTIVE_CITY);
    expect(fixture.runtime.getView()).toMatchObject({
      dirty: true,
      playerDirty: true,
    });
  });
});

describe("working save runtime chapters", () => {
  const CHAPTER_CITY: CitySummary = {
    id: "city-chapter",
    name: "West End",
    createdAt: "2026-08-01T09:00:00.000Z",
    templateId: "westEnd",
    savedAt: "2026-08-08T10:00:00.000Z",
    chapter: { id: "westEnd", finished: false },
  };

  const OLD_CHAPTER_SNAPSHOT = createRustSnapshot({
    paused: true,
    budget: 5_000,
    chapter: { id: "westEnd", metGoals: [true, false, false] },
  });

  it("saves the running game's chapter mark", async () => {
    const fixture = createRuntimeFixture({
      chapterMark: () => ({ id: "westEnd", finished: true }),
    });
    await seed(
      fixture.saveStore!,
      record({
        ...ACTIVE_CITY,
        chapter: { id: "westEnd", finished: false },
      }),
    );
    fixture.runtime.markDirty();

    const result = await fixture.runtime.controller.save();

    expect(result).toMatchObject({
      ok: true,
      value: { chapter: { id: "westEnd", finished: true } },
    });
    await expect(
      fixture.saveStore!.readCity(ACTIVE_CITY.id),
    ).resolves.toMatchObject({
      ok: true,
      value: { city: { chapter: { id: "westEnd", finished: true } } },
    });
  });

  it("sends null when the running game is an ordinary city", async () => {
    const fixture = createRuntimeFixture({ chapterMark: () => null });
    await seed(
      fixture.saveStore!,
      record({
        ...ACTIVE_CITY,
        chapter: { id: "westEnd", finished: true },
      }),
    );
    fixture.runtime.markDirty();

    const result = await fixture.runtime.controller.save();

    expect(result).toMatchObject({ ok: true, value: { chapter: null } });
    await expect(
      fixture.saveStore!.readCity(ACTIVE_CITY.id),
    ).resolves.toMatchObject({
      ok: true,
      value: { city: { chapter: null } },
    });
  });

  it("creates a new chapter city with the next free West End name and an unfinished mark", async () => {
    const store = createMemoryCitySaveStore();
    await seed(
      store,
      record({ ...ACTIVE_CITY, id: "city-west-1", name: "West End" }),
    );
    await seed(
      store,
      record({ ...ACTIVE_CITY, id: "city-west-2", name: "West End 2" }),
    );
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: null,
    });

    const result = await fixture.runtime.controller.startChapter("westEnd");

    expect(result).toMatchObject({
      ok: true,
      value: {
        id: "city-new",
        name: "West End 3",
        templateId: "westEnd",
        chapter: { id: "westEnd", finished: false },
        savedAt: NEXT_SAVED_AT,
      },
    });
    expect(fixture.backend.sandboxRequests).toEqual([
      { kind: "chapter", chapterId: "westEnd" },
    ]);
    await expect(store.readCity("city-new")).resolves.toMatchObject({
      ok: true,
      value: {
        city: {
          id: "city-new",
          name: "West End 3",
          templateId: "westEnd",
          chapter: { id: "westEnd", finished: false },
        },
        savedAt: NEXT_SAVED_AT,
        snapshot: {
          chapter: { id: "westEnd", metGoals: [false, false, false] },
        },
      },
    });
    expect(fixture.installedUpdate).not.toBeNull();
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: { id: "city-new", name: "West End 3" },
      dirty: false,
      playerDirty: false,
      save: "idle",
    });
  });

  it("returns the written summary when a new chapter city cannot be opened", async () => {
    const store = createMemoryCitySaveStore();
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: null,
    });
    fixture.backend.setRestoreOutcome({
      ok: false,
      error: { code: "invalidSnapshot" },
    });

    await expect(
      fixture.runtime.controller.startChapter("westEnd"),
    ).resolves.toEqual({
      ok: false,
      error: {
        kind: "loadFailed",
        error: { code: "invalidSnapshot" },
        city: {
          id: "city-new",
          name: "West End",
          createdAt: NEXT_SAVED_AT,
          templateId: "westEnd",
          savedAt: NEXT_SAVED_AT,
          chapter: { id: "westEnd", finished: false },
        },
      },
    });
    await expect(store.readCity("city-new")).resolves.toMatchObject({
      ok: true,
      value: {
        city: { id: "city-new", name: "West End" },
        snapshot: { budget: 90_000 },
      },
    });
    expect(fixture.runtime.getView().activeCity).toBeNull();
  });

  it("starts over the chapter city with the same id, name, and createdAt and clears finished", async () => {
    const store = createMemoryCitySaveStore();
    const finishedCity: CitySummary = {
      id: "city-chapter-old",
      name: "My West End",
      createdAt: "2026-07-01T08:00:00.000Z",
      templateId: "westEnd",
      savedAt: "2026-08-08T10:00:00.000Z",
      chapter: { id: "westEnd", finished: true },
    };
    await seed(store, record(finishedCity, OLD_CHAPTER_SNAPSHOT));
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: finishedCity,
    });

    const result = await fixture.runtime.controller.startChapter(
      "westEnd",
      finishedCity.id,
    );

    expect(result).toEqual({
      ok: true,
      value: {
        ...finishedCity,
        savedAt: NEXT_SAVED_AT,
        chapter: { id: "westEnd", finished: false },
      },
    });
    await expect(store.readCity(finishedCity.id)).resolves.toMatchObject({
      ok: true,
      value: {
        city: {
          id: finishedCity.id,
          name: "My West End",
          createdAt: finishedCity.createdAt,
          templateId: "westEnd",
          chapter: { id: "westEnd", finished: false },
        },
        savedAt: NEXT_SAVED_AT,
        snapshot: {
          budget: 90_000,
          chapter: { id: "westEnd", metGoals: [false, false, false] },
        },
      },
    });
    await expect(store.listCities()).resolves.toMatchObject({
      ok: true,
      value: [expect.objectContaining({ id: finishedCity.id })],
    });
    expect(fixture.runtime.getView().activeCity).toEqual(
      result.ok ? result.value : null,
    );
  });

  it("refuses a create-only Start chapter when a chapter city already exists without changing anything", async () => {
    const store = createMemoryCitySaveStore();
    await seed(store, record(ACTIVE_CITY));
    await seed(store, record(CHAPTER_CITY, OLD_CHAPTER_SNAPSHOT));
    const beforeChapter = await store.readCity(CHAPTER_CITY.id);
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: ACTIVE_CITY,
    });
    fixture.runtime.markDirty();

    await expect(
      fixture.runtime.controller.startChapter("westEnd"),
    ).resolves.toEqual({ ok: false, error: { kind: "chapterExists" } });
    expect(fixture.backend.calls).toEqual([]);
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: ACTIVE_CITY,
      dirty: true,
      playerDirty: true,
    });
    await expect(store.readCity(CHAPTER_CITY.id)).resolves.toEqual(
      beforeChapter,
    );
    await expect(store.readCity(ACTIVE_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { savedAt: ACTIVE_CITY.savedAt },
    });
  });

  it("refuses Start over when the confirmed city id no longer matches", async () => {
    const store = createMemoryCitySaveStore();
    await seed(store, record(ACTIVE_CITY));
    await seed(store, record(CHAPTER_CITY, OLD_CHAPTER_SNAPSHOT));
    const beforeChapter = await store.readCity(CHAPTER_CITY.id);
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: ACTIVE_CITY,
    });
    fixture.runtime.markDirty();

    await expect(
      fixture.runtime.controller.startChapter("westEnd", "city-stale"),
    ).resolves.toEqual({ ok: false, error: { kind: "chapterMismatch" } });
    expect(fixture.backend.calls).toEqual([]);
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: ACTIVE_CITY,
      dirty: true,
      playerDirty: true,
    });
    await expect(store.readCity(CHAPTER_CITY.id)).resolves.toEqual(
      beforeChapter,
    );
    await expect(store.readCity(ACTIVE_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { savedAt: ACTIVE_CITY.savedAt },
    });
  });

  it("refuses Start over when the confirmed chapter city is not found", async () => {
    const store = createMemoryCitySaveStore();
    await seed(store, record(ACTIVE_CITY));
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: ACTIVE_CITY,
    });
    fixture.runtime.markDirty();

    await expect(
      fixture.runtime.controller.startChapter("westEnd", "city-missing"),
    ).resolves.toEqual({ ok: false, error: { kind: "chapterMismatch" } });
    expect(fixture.backend.calls).toEqual([]);
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: ACTIVE_CITY,
      dirty: true,
      playerDirty: true,
    });
    await expect(store.readCity(ACTIVE_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { savedAt: ACTIVE_CITY.savedAt },
    });
  });

  it("saves another open city with unsaved changes before starting the chapter", async () => {
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    const store = createDelayedCitySaveStore(delegate);
    const fixture = createRuntimeFixture({ saveStore: store });
    fixture.runtime.markDirty();

    const result = await fixture.runtime.controller.startChapter("westEnd");

    expect(result).toMatchObject({
      ok: true,
      value: {
        id: "city-new",
        name: "West End",
        chapter: { id: "westEnd", finished: false },
      },
    });
    expect(store.mutationOrder()).toEqual(["updateCity", "createCity"]);
    await expect(delegate.readCity(ACTIVE_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { savedAt: NEXT_SAVED_AT },
    });
  });

  it("saves another open city with unsaved changes before Start over", async () => {
    const delegate = createMemoryCitySaveStore();
    await seed(delegate, record(ACTIVE_CITY));
    await seed(delegate, record(CHAPTER_CITY, OLD_CHAPTER_SNAPSHOT));
    const updates: string[] = [];
    const store: CitySaveStore = {
      ...delegate,
      updateCity(id, update) {
        updates.push(id);
        return delegate.updateCity(id, update);
      },
    };
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: ACTIVE_CITY,
    });
    fixture.runtime.markDirty();

    const result = await fixture.runtime.controller.startChapter(
      "westEnd",
      CHAPTER_CITY.id,
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        id: CHAPTER_CITY.id,
        name: CHAPTER_CITY.name,
        chapter: { id: "westEnd", finished: false },
      },
    });
    expect(updates).toEqual([ACTIVE_CITY.id, CHAPTER_CITY.id]);
    await expect(delegate.readCity(ACTIVE_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { savedAt: NEXT_SAVED_AT },
    });
  });

  it("stops without changing anything when the city list cannot be read", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(ACTIVE_CITY));
    const fixture = createRuntimeFixture({ saveStore: store });
    fixture.runtime.markDirty();
    failures.failNext("listCities", "failed");

    await expect(
      fixture.runtime.controller.startChapter("westEnd"),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: "store", error: { operation: "listCities" } },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: ACTIVE_CITY,
      dirty: true,
      playerDirty: true,
    });
    expect(fixture.backend.calls).toEqual([]);
    await expect(store.readCity("city-new")).resolves.toMatchObject({
      ok: false,
    });
  });

  it("changes nothing when creating the chapter city fails to write", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(ACTIVE_CITY));
    const fixture = createRuntimeFixture({ saveStore: store });
    failures.failNext("createCity", "failed");

    await expect(
      fixture.runtime.controller.startChapter("westEnd"),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: "store", error: { operation: "createCity" } },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: ACTIVE_CITY,
      dirty: false,
      playerDirty: false,
    });
    expect(fixture.backend.calls).toEqual(["buildSandboxSnapshot"]);
    await expect(store.listCities()).resolves.toMatchObject({
      ok: true,
      value: [expect.objectContaining({ id: ACTIVE_CITY.id })],
    });
  });

  it("leaves the open chapter city and its save intact when Start over cannot be written", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(CHAPTER_CITY, OLD_CHAPTER_SNAPSHOT));
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: CHAPTER_CITY,
    });
    fixture.runtime.markDirty();
    failures.failNext("updateCity", "failed");

    await expect(
      fixture.runtime.controller.startChapter("westEnd", CHAPTER_CITY.id),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        kind: "store",
        error: { operation: "updateCity", code: "failed" },
      },
    });
    await expect(store.readCity(CHAPTER_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: {
        city: { chapter: { id: "westEnd", finished: false } },
        savedAt: CHAPTER_CITY.savedAt,
        snapshot: { budget: OLD_CHAPTER_SNAPSHOT.budget },
      },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: CHAPTER_CITY,
      dirty: true,
      playerDirty: true,
      save: "idle",
    });
    // Campaign owns the returned Start over error; it must not linger in the
    // shared city-panel error after the player leaves the screen.
    expect(fixture.runtime.getView().error).toBeNull();
    expect(fixture.backend.calls).toEqual(["buildSandboxSnapshot"]);
  });

  it("detaches the open chapter city when Start over is written but cannot be opened", async () => {
    const store = createMemoryCitySaveStore();
    await seed(store, record(CHAPTER_CITY, OLD_CHAPTER_SNAPSHOT));
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: CHAPTER_CITY,
    });
    fixture.runtime.markDirty();
    fixture.backend.setRestoreOutcome({
      ok: false,
      error: { code: "invalidSnapshot" },
    });

    await expect(
      fixture.runtime.controller.startChapter("westEnd", CHAPTER_CITY.id),
    ).resolves.toEqual({
      ok: false,
      error: {
        kind: "loadFailed",
        error: { code: "invalidSnapshot" },
        city: {
          ...CHAPTER_CITY,
          savedAt: NEXT_SAVED_AT,
        },
      },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: null,
      dirty: false,
      playerDirty: false,
      save: "idle",
    });
    const written = await store.readCity(CHAPTER_CITY.id);
    expect(written).toMatchObject({
      ok: true,
      value: {
        savedAt: NEXT_SAVED_AT,
        snapshot: { budget: 90_000 },
      },
    });

    await expect(fixture.runtime.controller.save()).resolves.toEqual({
      ok: false,
      error: { kind: "noActiveCity" },
    });
    await expect(store.readCity(CHAPTER_CITY.id)).resolves.toEqual(written);
  });

  it("keeps an unrelated open city when Start over is written but cannot be opened", async () => {
    const store = createMemoryCitySaveStore();
    await seed(store, record(ACTIVE_CITY));
    await seed(store, record(CHAPTER_CITY, OLD_CHAPTER_SNAPSHOT));
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: ACTIVE_CITY,
    });
    fixture.backend.setRestoreOutcome({
      ok: false,
      error: { code: "invalidSnapshot" },
    });

    await expect(
      fixture.runtime.controller.startChapter("westEnd", CHAPTER_CITY.id),
    ).resolves.toEqual({
      ok: false,
      error: {
        kind: "loadFailed",
        error: { code: "invalidSnapshot" },
        city: {
          ...CHAPTER_CITY,
          savedAt: NEXT_SAVED_AT,
        },
      },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: ACTIVE_CITY,
      dirty: false,
      playerDirty: false,
    });
    await expect(store.readCity(CHAPTER_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: {
        city: { chapter: { id: "westEnd", finished: false } },
        savedAt: NEXT_SAVED_AT,
        snapshot: { budget: 90_000 },
      },
    });
    await expect(fixture.runtime.controller.save()).resolves.toMatchObject({
      ok: true,
      value: { id: ACTIVE_CITY.id },
    });
  });

  it("clears active identity after a thrown Start over restore", async () => {
    const store = createMemoryCitySaveStore();
    await seed(store, record(CHAPTER_CITY, OLD_CHAPTER_SNAPSHOT));
    const fixture = createRuntimeFixture({
      saveStore: store,
      initialCity: CHAPTER_CITY,
    });
    fixture.backend.setRestoreOutcome(new Error("restore response was lost"));

    await expect(
      fixture.runtime.controller.startChapter("westEnd", CHAPTER_CITY.id),
    ).resolves.toEqual({
      ok: false,
      error: {
        kind: "loadFailed",
        error: {
          code: "hostFailure",
          diagnostic: "restore response was lost",
        },
        city: {
          ...CHAPTER_CITY,
          savedAt: NEXT_SAVED_AT,
        },
      },
    });
    expect(fixture.runtime.getView()).toMatchObject({
      activeCity: null,
      dirty: false,
      playerDirty: false,
    });
    await expect(store.readCity(CHAPTER_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { savedAt: NEXT_SAVED_AT },
    });
  });
});
