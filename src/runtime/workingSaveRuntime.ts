import type {
  CityChapterMark,
  CitySaveStore,
  CitySaveStoreError,
  CitySaveStoreOperation,
  CitySaveStoreResult,
  CitySummary,
} from "../persistence/citySaveStore";
import { citySaveStoreError } from "../persistence/citySaveStore";
import type {
  ChapterId,
  DrivingSide,
  EconomyPreset,
  SandboxMapSize,
  SandboxTemplateId,
} from "../domain/types";
import { findDuplicateCityName } from "../domain/cityName";
import { CHAPTER_CITY_BASE_NAMES } from "../domain/catalog/chapters";
import type {
  GameBackend,
  PresentationUpdate,
  SandboxCreationError,
  SandboxHostError,
  SnapshotError,
} from "./backend";

export type WorkingSaveStatus = "idle" | "saving" | "failed";

export interface RuntimePersistenceView {
  activeCity: CitySummary | null;
  busy: boolean;
  /** Durable-snapshot pending bit: autosave, switch pre-saves and native
   *  close saves all key on this. */
  dirty: boolean;
  /** Player-edit pending bit behind the amber chip and the browser leave
   *  prompt; implies `dirty`. Simulation marks never set or clear it. */
  playerDirty: boolean;
  save: WorkingSaveStatus;
  error: WorkingSaveError | null;
}

export interface NewCityRequest {
  name: string;
  economyPreset: EconomyPreset;
  templateId: SandboxTemplateId;
  mapSize: SandboxMapSize;
  drivingSide: DrivingSide;
}

// Mirror the current hidden values from `canonical_default_request()` in
// crates/caelum-core/src/sandbox.rs. Real-WASM parity is checked by HPA-345's
// Chromium New City smoke; Rust's strict missing/null validation remains intact.
const NEW_CITY_STARTING_CAPITAL = 120_000;
const NEW_CITY_DEMAND_MULTIPLIER = 1;

function freeChapterCityName(
  chapterId: ChapterId,
  cities: ReadonlyArray<CitySummary>,
): string {
  const base = CHAPTER_CITY_BASE_NAMES[chapterId];
  let name = base;
  let suffix = 2;
  while (findDuplicateCityName(name, cities) !== undefined) {
    name = `${base} ${suffix}`;
    suffix += 1;
  }
  return name;
}

export type WorkingSaveError =
  | { kind: "busy" }
  | { kind: "unavailable" }
  | { kind: "noActiveCity" }
  | { kind: "switchSaveFailed" }
  // A load's destination read/restore failed for this city alone; kept out
  // of the shared `error` so callers can name the city in their own card.
  // `startChapter` includes the freshly written summary because its create-only
  // caller cannot know the new id or name before the write.
  | {
      kind: "loadFailed";
      error: CitySaveStoreError | SnapshotError;
      city?: CitySummary;
    }
  | { kind: "emptyName" }
  | { kind: "duplicateName"; name: string }
  | { kind: "chapterExists" }
  | { kind: "chapterMismatch" }
  | { kind: "store"; error: CitySaveStoreError }
  | { kind: "backend"; error: SnapshotError | SandboxHostError }
  | { kind: "sandbox"; error: SandboxCreationError };

export type WorkingSaveResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: WorkingSaveError };

// callStore and restoreAndInstall only ever produce their named variants;
// the narrow results let load() wrap exactly those causes in loadFailed
// without casts.
type StoreCallResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { kind: "store"; error: CitySaveStoreError } };

type RestoreInstallResult =
  | { ok: true; value: undefined }
  | {
      ok: false;
      error:
        | { kind: "unavailable" }
        | { kind: "backend"; error: SnapshotError };
    };

export interface RuntimePersistenceController {
  listCities(): Promise<WorkingSaveResult<CitySummary[]>>;
  save(): Promise<WorkingSaveResult<CitySummary>>;
  load(cityId: string): Promise<WorkingSaveResult<CitySummary>>;
  createCity(request: NewCityRequest): Promise<WorkingSaveResult<CitySummary>>;
  startChapter(
    chapterId: ChapterId,
    replaceCityId?: string,
  ): Promise<WorkingSaveResult<CitySummary>>;
  renameCity(
    cityId: string,
    name: string,
  ): Promise<WorkingSaveResult<CitySummary>>;
  deleteCity(cityId: string): Promise<WorkingSaveResult<void>>;
}

export interface WorkingSaveRuntimeHost {
  backend: GameBackend;
  saveStore?: CitySaveStore;
  initialCity: CitySummary | null;
  now: () => string;
  createCityId: () => string;
  awaitGameplayIdle: () => Promise<void>;
  installRestoredGameplay: (update: PresentationUpdate) => void;
  publish: () => void;
  isRuntimeDead: () => boolean;
  /** The running game's chapter mark from presentation state; null for an
   *  ordinary city. Never read from a stored snapshot. */
  chapterMark: () => CityChapterMark | null;
}

export interface WorkingSaveRuntime {
  controller: RuntimePersistenceController;
  getView(): RuntimePersistenceView;
  isBusy(): boolean;
  /** `"simulation"` marks durable progress only (ticks, pause/speed);
   *  `"player"` (the default) also raises the player-edit flag. */
  markDirty(source?: "simulation" | "player"): void;
  dispose(): void;
}

export function createWorkingSaveRuntime(
  host: WorkingSaveRuntimeHost,
): WorkingSaveRuntime {
  let activeCity = host.initialCity;
  let busy = false;
  let dirty = false;
  let playerDirty = false;
  let saveStatus: WorkingSaveStatus = "idle";
  let error: WorkingSaveError | null = null;
  let disposed = false;

  const isLive = (): boolean => !disposed && !host.isRuntimeDead();

  const publishIfLive = (): void => {
    if (isLive()) host.publish();
  };

  const dispose = (): void => {
    disposed = true;
  };

  const callStore = async <T>(
    operation: CitySaveStoreOperation,
    cityId: string | undefined,
    call: () => Promise<CitySaveStoreResult<T>>,
  ): Promise<StoreCallResult<T>> => {
    try {
      const result = await call();
      return result.ok
        ? { ok: true, value: result.value }
        : { ok: false, error: { kind: "store", error: result.error } };
    } catch (thrown: unknown) {
      return {
        ok: false,
        error: {
          kind: "store",
          error: citySaveStoreError(operation, "failed", {
            cityId,
            diagnostic:
              thrown instanceof Error ? thrown.message : String(thrown),
          }),
        },
      };
    }
  };

  const backendHostFailure = (
    thrown: unknown,
  ): { kind: "backend"; error: SnapshotError } => ({
    kind: "backend",
    error: {
      code: "hostFailure",
      diagnostic: thrown instanceof Error ? thrown.message : String(thrown),
    },
  });

  // One busy gate serves every persistence operation. `channel` keeps the two
  // error surfaces apart: "error" operations own the generic `error`, while a
  // "save" owns `save` and never clears or overwrites `error`. Create and
  // chapter start opt out of the shared error because their screens own the
  // result they are handed.
  const runExclusive = async <T>(
    channel: "error" | "save",
    work: () => Promise<WorkingSaveResult<T>>,
    options: { shareError?: boolean } = {},
  ): Promise<WorkingSaveResult<T>> => {
    const shareError = options.shareError ?? true;
    if (!isLive()) return { ok: false, error: { kind: "unavailable" } };
    if (busy) return { ok: false, error: { kind: "busy" } };

    busy = true;
    try {
      // Admission sits inside the try so the finally always releases the
      // gate, even when a subscriber throws during the Saving publication.
      if (channel === "error") error = null;
      else saveStatus = "saving";
      publishIfLive();

      await host.awaitGameplayIdle();
      if (!isLive()) {
        if (channel === "save") saveStatus = "failed";
        return { ok: false, error: { kind: "unavailable" } };
      }

      const result = await work();
      if (channel === "error" && isLive()) {
        // The shared save body owns the save status of an admitted
        // capture/write, so the gate never completes it here. A failed dirty
        // pre-save keeps its failure out of the generic alert — the topbar
        // chip is the recovery surface.
        error =
          result.ok ||
          result.error.kind === "switchSaveFailed" ||
          result.error.kind === "loadFailed" ||
          !shareError
            ? null
            : result.error;
      }
      return result;
    } catch (thrown: unknown) {
      const result: WorkingSaveResult<T> = isLive()
        ? { ok: false, error: backendHostFailure(thrown) }
        : { ok: false, error: { kind: "unavailable" } };
      if (channel === "error") {
        if (isLive() && !result.ok && shareError) error = result.error;
      } else {
        // Pre-body only: the shared save body cannot throw, so this covers
        // the admitted save whose admission publication or gameplay drain
        // failed before reaching it.
        saveStatus = "failed";
      }
      return result;
    } finally {
      busy = false;
      publishIfLive();
    }
  };

  const runCreateExclusive = <T>(
    work: () => Promise<WorkingSaveResult<T>>,
  ): Promise<WorkingSaveResult<T>> =>
    runExclusive("error", work, { shareError: false });

  const restoreAndInstall = async (
    snapshot: unknown,
  ): Promise<RestoreInstallResult> => {
    if (!isLive()) {
      return { ok: false, error: { kind: "unavailable" } };
    }
    let restored: Awaited<ReturnType<GameBackend["restoreSnapshot"]>>;
    try {
      restored = await host.backend.restoreSnapshot(snapshot);
    } catch (thrown: unknown) {
      if (isLive()) {
        activeCity = null;
        dirty = false;
        playerDirty = false;
        saveStatus = "idle";
      }
      return { ok: false, error: backendHostFailure(thrown) };
    }

    if (!restored.ok) {
      return { ok: false, error: { kind: "backend", error: restored.error } };
    }
    if (!isLive()) {
      return { ok: false, error: { kind: "unavailable" } };
    }

    try {
      host.installRestoredGameplay(restored.update);
    } catch (thrown: unknown) {
      if (isLive()) {
        activeCity = null;
        dirty = false;
        playerDirty = false;
        saveStatus = "idle";
      }
      return { ok: false, error: backendHostFailure(thrown) };
    }

    return { ok: true, value: undefined };
  };

  // Written-but-cannot-open for startChapter: a definite restore/install
  // failure leaves an unrelated open city alone, but the written city can no
  // longer be the open city or its next Save would overwrite the new map with
  // old progress. A thrown restore/install already cleared active identity in
  // restoreAndInstall (the ambiguous-restore rule).
  const openChapterCity = async (
    snapshot: unknown,
    summary: CitySummary,
  ): Promise<WorkingSaveResult<CitySummary>> => {
    const installed = await restoreAndInstall(snapshot);
    if (!installed.ok) {
      if (installed.error.kind === "backend") {
        if (activeCity?.id === summary.id) {
          activeCity = null;
          dirty = false;
          playerDirty = false;
          saveStatus = "idle";
        }
        return {
          ok: false,
          error: {
            kind: "loadFailed",
            error: installed.error.error,
            city: summary,
          },
        };
      }
      return installed;
    }
    activeCity = summary;
    dirty = false;
    playerDirty = false;
    saveStatus = "idle";
    return { ok: true, value: summary };
  };

  const listCities = async (): Promise<WorkingSaveResult<CitySummary[]>> => {
    if (!isLive() || host.saveStore === undefined) {
      return { ok: false, error: { kind: "unavailable" } };
    }

    const store = host.saveStore;
    return callStore("listCities", undefined, () => store.listCities());
  };

  // Shared capture/write body for explicit saves and dirty load/create
  // switches. Runs only inside the gate and owns the attempt's save status:
  // saving on entry, idle on success, failed on any returned or thrown
  // failure. Never calls the public save(); the gate never completes the
  // status for it.
  const saveActiveCity = async (): Promise<WorkingSaveResult<CitySummary>> => {
    // Single path: the saving publication enters first, then every guard
    // and the capture/write run inside this status-managed block — the
    // finally completes the status of every admitted attempt, including
    // availability-guard returns and a throwing subscriber.
    let succeeded = false;
    try {
      if (saveStatus !== "saving") {
        saveStatus = "saving";
        publishIfLive();
      }

      const city = activeCity;
      if (city === null) {
        return { ok: false, error: { kind: "noActiveCity" } };
      }
      const saveStore = host.saveStore;
      if (saveStore === undefined) {
        return { ok: false, error: { kind: "unavailable" } };
      }

      const captured = await host.backend.snapshotForSave();
      if (!captured.ok) {
        return { ok: false, error: { kind: "backend", error: captured.error } };
      }

      const savedAt = host.now();
      const saved = await callStore("updateCity", city.id, () =>
        saveStore.updateCity(city.id, {
          savedAt,
          snapshot: captured.snapshot,
          chapter: host.chapterMark(),
        }),
      );
      if (!saved.ok) return saved;
      if (!isLive()) {
        return { ok: false, error: { kind: "unavailable" } };
      }

      activeCity = saved.value;
      dirty = false;
      playerDirty = false;
      succeeded = true;
      return saved;
    } catch (thrown: unknown) {
      return {
        ok: false,
        error: isLive() ? backendHostFailure(thrown) : { kind: "unavailable" },
      };
    } finally {
      saveStatus = succeeded ? "idle" : "failed";
    }
  };

  const save = (): Promise<WorkingSaveResult<CitySummary>> => {
    if (!isLive()) {
      return Promise.resolve({ ok: false, error: { kind: "unavailable" } });
    }
    if (busy) {
      return Promise.resolve({ ok: false, error: { kind: "busy" } });
    }
    if (activeCity === null) {
      return Promise.resolve({ ok: false, error: { kind: "noActiveCity" } });
    }
    return runExclusive("save", () => saveActiveCity());
  };

  const load = (cityId: string): Promise<WorkingSaveResult<CitySummary>> =>
    runExclusive("error", async () => {
      // The dirty check runs here, after runExclusive's drain and inside
      // the gate, so a tick drained during the wait is included: save it
      // before replacing gameplay.
      if (dirty) {
        const saved = await saveActiveCity();
        if (!saved.ok) {
          return { ok: false, error: { kind: "switchSaveFailed" } };
        }
      }
      const saveStore = host.saveStore;
      if (saveStore === undefined) {
        return { ok: false, error: { kind: "unavailable" } };
      }

      const stored = await callStore("readCity", cityId, () =>
        saveStore.readCity(cityId),
      );
      if (!stored.ok) {
        // A failed destination read names this city in the caller's
        // load-failure card instead of the generic store message.
        return {
          ok: false,
          error: { kind: "loadFailed", error: stored.error.error },
        };
      }

      const installed = await restoreAndInstall(stored.value.snapshot);
      if (!installed.ok) {
        // Unavailable still means the runtime is gone; a backend rejection
        // is this city's own load failure. create() keeps the raw variants.
        return installed.error.kind === "backend"
          ? {
              ok: false,
              error: { kind: "loadFailed", error: installed.error.error },
            }
          : { ok: false, error: installed.error };
      }

      activeCity = { ...stored.value.city, savedAt: stored.value.savedAt };
      dirty = false;
      playerDirty = false;
      saveStatus = "idle";
      return { ok: true, value: activeCity };
    });

  const createCity = (
    request: NewCityRequest,
  ): Promise<WorkingSaveResult<CitySummary>> =>
    runCreateExclusive(async () => {
      // Trim before validation; the trimmed spelling is what gets stored.
      const name = request.name.trim();
      if (name === "") {
        return { ok: false, error: { kind: "emptyName" } };
      }
      const listed = await listCities();
      // Catches disposal landing during the list read; the duplicate
      // lookup is synchronous, and later awaits (the dirty pre-save,
      // snapshot capture, store writes) are not guarded here.
      if (!isLive()) return { ok: false, error: { kind: "unavailable" } };
      // A failed metadata read must not lock out creation; uniqueness is
      // best-effort because the store has no name constraint.
      if (listed.ok) {
        const duplicate = findDuplicateCityName(name, listed.value);
        if (duplicate !== undefined) {
          return {
            ok: false,
            error: { kind: "duplicateName", name: duplicate.name },
          };
        }
      }
      // Same gated dirty save as load: the check runs after the drain,
      // inside the gate, so a newly applied tick is saved before the
      // candidate is built and installed.
      if (dirty) {
        const saved = await saveActiveCity();
        if (!saved.ok) {
          return { ok: false, error: { kind: "switchSaveFailed" } };
        }
      }
      const saveStore = host.saveStore;
      if (saveStore === undefined) {
        return { ok: false, error: { kind: "unavailable" } };
      }

      const candidate = await host.backend.buildSandboxSnapshot({
        kind: "sandbox",
        templateId: request.templateId,
        mapSize: request.mapSize,
        drivingSide: request.drivingSide,
        economyPreset: request.economyPreset,
        startingCapital: NEW_CITY_STARTING_CAPITAL,
        demandMultiplier: NEW_CITY_DEMAND_MULTIPLIER,
      });
      if (!candidate.ok) {
        return {
          ok: false,
          error: { kind: "sandbox", error: candidate.error },
        };
      }

      const createdAt = host.now();
      const cityId = host.createCityId();
      const created = await callStore("createCity", cityId, () =>
        saveStore.createCity({
          city: {
            id: cityId,
            name,
            createdAt,
            templateId: request.templateId,
            chapter: null,
          },
          savedAt: createdAt,
          snapshot: candidate.snapshot,
        }),
      );
      if (!created.ok) return created;

      const installed = await restoreAndInstall(candidate.snapshot);
      if (!installed.ok) return installed;

      activeCity = created.value;
      dirty = false;
      playerDirty = false;
      saveStatus = "idle";
      return created;
    });

  const startChapter = (
    chapterId: ChapterId,
    replaceCityId?: string,
  ): Promise<WorkingSaveResult<CitySummary>> =>
    runCreateExclusive(async () => {
      const listed = await listCities();
      if (!listed.ok) return listed;
      if (!isLive()) return { ok: false, error: { kind: "unavailable" } };
      const saveStore = host.saveStore;
      if (saveStore === undefined) {
        return { ok: false, error: { kind: "unavailable" } };
      }

      const existing = listed.value.find(
        (city) => city.chapter?.id === chapterId,
      );
      // Create-only never replaces a chapter city; Start over must name the
      // city the player confirmed. Both refusals happen before the dirty
      // pre-save or any write, so neither changes active or saved state.
      if (replaceCityId === undefined) {
        if (existing !== undefined) {
          return { ok: false, error: { kind: "chapterExists" } };
        }
      } else if (existing === undefined || existing.id !== replaceCityId) {
        return { ok: false, error: { kind: "chapterMismatch" } };
      }
      // Start over on the already-open chapter city discards that city's
      // pending edits; only another open city is saved before switching.
      if (dirty && (existing === undefined || activeCity?.id !== existing.id)) {
        const saved = await saveActiveCity();
        if (!saved.ok) {
          return { ok: false, error: { kind: "switchSaveFailed" } };
        }
      }

      // Build before replacing any existing save (the Start over risk rule).
      const candidate = await host.backend.buildSandboxSnapshot({
        kind: "chapter",
        chapterId,
      });
      if (!candidate.ok) {
        return {
          ok: false,
          error: { kind: "sandbox", error: candidate.error },
        };
      }

      const chapter: CityChapterMark = { id: chapterId, finished: false };
      if (existing !== undefined) {
        const savedAt = host.now();
        const updated = await callStore("updateCity", existing.id, () =>
          saveStore.updateCity(existing.id, {
            savedAt,
            snapshot: candidate.snapshot,
            chapter,
          }),
        );
        if (!updated.ok) return updated;
        return openChapterCity(candidate.snapshot, updated.value);
      }

      const createdAt = host.now();
      const cityId = host.createCityId();
      const created = await callStore("createCity", cityId, () =>
        saveStore.createCity({
          city: {
            id: cityId,
            name: freeChapterCityName(chapterId, listed.value),
            createdAt,
            templateId: candidate.snapshot.rules.sandbox.templateId,
            chapter,
          },
          savedAt: createdAt,
          snapshot: candidate.snapshot,
        }),
      );
      if (!created.ok) return created;
      return openChapterCity(candidate.snapshot, created.value);
    });

  const renameCity = (
    cityId: string,
    requestedName: string,
  ): Promise<WorkingSaveResult<CitySummary>> =>
    runExclusive("error", async () => {
      // Validate before writing; the renamed city's own id is excluded so
      // a case/space correction of its own name stays legal.
      const name = requestedName.trim();
      if (name === "") {
        return { ok: false, error: { kind: "emptyName" } };
      }
      const listed = await listCities();
      // Same single post-read liveness check as create: the lookup below
      // is synchronous, so nothing starts after disposal.
      if (!isLive()) return { ok: false, error: { kind: "unavailable" } };
      // Same best-effort uniqueness contract as create: a list failure does
      // not block an otherwise writable rename.
      if (listed.ok) {
        const duplicate = findDuplicateCityName(name, listed.value, cityId);
        if (duplicate !== undefined) {
          return {
            ok: false,
            error: { kind: "duplicateName", name: duplicate.name },
          };
        }
      }

      const saveStore = host.saveStore;
      if (saveStore === undefined) {
        return { ok: false, error: { kind: "unavailable" } };
      }

      const renamed = await callStore("renameCity", cityId, () =>
        saveStore.renameCity(cityId, name),
      );
      if (!renamed.ok) return renamed;
      if (!isLive()) {
        return { ok: false, error: { kind: "unavailable" } };
      }

      if (activeCity?.id === cityId) {
        // The store write above already made the new name durable; a changed
        // active rename still marks the snapshot pending so the chip shows
        // amber until the next autosave. A same-name write and an inactive
        // rename leave both flags alone.
        const changed = activeCity.name !== renamed.value.name;
        activeCity = renamed.value;
        if (changed) {
          dirty = true;
          playerDirty = true;
        }
      }
      return renamed;
    });

  const deleteCity = (cityId: string): Promise<WorkingSaveResult<void>> =>
    runExclusive("error", async () => {
      const saveStore = host.saveStore;
      if (saveStore === undefined) {
        return { ok: false, error: { kind: "unavailable" } };
      }

      const deleted = await callStore("deleteCity", cityId, () =>
        saveStore.deleteCity(cityId),
      );
      if (!deleted.ok) return deleted;
      if (!isLive()) {
        return { ok: false, error: { kind: "unavailable" } };
      }

      if (activeCity?.id === cityId) {
        activeCity = null;
        dirty = false;
        playerDirty = false;
        saveStatus = "idle";
      }
      return deleted;
    });

  const controller: RuntimePersistenceController = {
    listCities,
    save,
    load,
    createCity,
    startChapter,
    renameCity,
    deleteCity,
  };

  return {
    controller,
    getView: () => ({
      activeCity,
      busy,
      dirty,
      playerDirty,
      save: saveStatus,
      error,
    }),
    isBusy: () => busy,
    markDirty: (source = "player") => {
      if (activeCity !== null) {
        dirty = true;
        if (source === "player") playerDirty = true;
      }
    },
    dispose,
  };
}
