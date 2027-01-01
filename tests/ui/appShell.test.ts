import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/svelte";
import { flushSync, tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../src/App.svelte";
import {
  addTestBusRoute,
  addTestBusStop,
  addTestMetroLine,
  addTestMetroStation,
  assignTestVehicle,
  createTestGameState,
  createTestServiceMetrics,
} from "../helpers/gameState";
import { pointsOnRow, withRoads, withTracks } from "../helpers/mapFixtures";
import { createDraft, editDraft } from "../../src/ui/routeDraft";
import { writeLastPlayedCityId } from "../../src/ui/lastPlayedCity";
import { createUiState } from "../../src/ui/uiState";
import { selectShellState } from "../../src/runtime/runtimeSelectors";
import { HUD_INSET } from "../../src/render/boardTransform";
import { AREA_KINDS } from "../../src/domain/catalog/areas";
import { WEST_END_CHAPTER } from "../../src/domain/catalog/chapters";
import { CHAPTER_MUSIC_STORAGE_KEY } from "../../src/audio/chapterMusic";
import type { GameplayRejection } from "../../src/domain/types";
import type {
  RuntimeController,
  RuntimeSnapshot,
} from "../../src/runtime/types";
import type {
  CitySummary,
  CitySaveStore,
} from "../../src/persistence/citySaveStore";
import {
  createMemoryCitySaveStore,
  createMemoryCitySaveStoreFailureControls,
} from "../../src/persistence/memoryCitySaveStore";
import { createGameRuntime } from "../../src/runtime/createGameRuntime";
import { createFakeGameHost } from "../helpers/gameHost";
import { createDelayedCitySaveStore } from "../runtime/delayedCitySaveStore";
import {
  createPresentationUpdate,
  createRustSnapshot,
  previewBackendStubs,
} from "../fixtures/rustSnapshot";
import { record, seed } from "../fixtures/citySave";

const nativeWindow = vi.hoisted(() => ({ onCloseRequested: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => nativeWindow,
}));

// jsdom ships no ResizeObserver; Svelte's dimension bindings only need a
// mountable one. Unmocked element sizes stay 0, so the Inspector stays hidden
// until stage and card dimensions are measured.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

// vitest's jsdom global here inherits Node's gated `localStorage` (undefined
// without --localstorage-file), so the shell tests install a memory Storage
// for the last-played preference; the hooks below clear it so reused fixture
// ids cannot leak between cases.
const localStorageMap = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    get length() {
      return localStorageMap.size;
    },
    clear: () => localStorageMap.clear(),
    getItem: (key: string) => localStorageMap.get(key) ?? null,
    key: (index: number) => [...localStorageMap.keys()][index] ?? null,
    removeItem: (key: string) => void localStorageMap.delete(key),
    setItem: (key: string, value: string) =>
      void localStorageMap.set(key, String(value)),
  } satisfies Storage,
  configurable: true,
});

function createRuntimeHarness(
  options: {
    state?: ReturnType<typeof createTestGameState>;
    ui?: ReturnType<typeof createUiState>;
    rejection?: GameplayRejection | null;
    persistence?: Partial<RuntimeSnapshot["persistence"]>;
    cities?: CitySummary[];
  } = {},
): {
  runtime: RuntimeController;
  getSnapshot: () => RuntimeSnapshot;
  setPersistence: (
    next: Partial<RuntimeSnapshot["persistence"]>,
  ) => RuntimeSnapshot;
} {
  let state = options.state ?? createTestGameState();
  let ui = options.ui ?? createUiState();
  let rejection = options.rejection ?? null;
  const listeners = new Set<(snapshot: RuntimeSnapshot) => void>();
  let persistence: RuntimeSnapshot["persistence"] = {
    activeCity: {
      id: "city-1",
      name: "Harbour City",
      createdAt: "2026-01-01T00:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-01-01T00:00:00.000Z",
      chapter: null,
    },
    busy: false,
    dirty: false,
    playerDirty: false,
    save: "idle",
    error: null,
    ...options.persistence,
  };
  const fallbackCity: CitySummary = {
    id: "city-fallback",
    name: "Fallback City",
    createdAt: "2026-01-01T00:00:00.000Z",
    templateId: "crossroads",
    savedAt: "2026-01-01T00:00:00.000Z",
    chapter: null,
  };
  const defaultCities =
    options.cities ??
    (persistence.activeCity === null ? [] : [persistence.activeCity]);
  const defaultSummary =
    persistence.activeCity ?? defaultCities[0] ?? fallbackCity;
  const snapshot = (): RuntimeSnapshot => ({
    state,
    ui,
    shell: selectShellState(state, ui, rejection),
    persistence,
    backendError: null,
    rejection,
    sandboxResetError: null,
    camera: null,
  });
  const publish = (): RuntimeSnapshot =>
    flushSync(() => {
      const next = snapshot();
      for (const listener of listeners) listener(next);
      return next;
    });
  const runtime = {
    persistence: {
      listCities: vi.fn(async () => ({
        ok: true as const,
        value: defaultCities,
      })),
      save: vi.fn(async () => ({
        ok: true as const,
        value: defaultSummary,
      })),
      load: vi.fn(async () => ({
        ok: true as const,
        value: defaultSummary,
      })),
      createCity: vi.fn(async (request) => ({
        ok: true as const,
        value: { ...defaultSummary, name: request.name },
      })),
      startChapter: vi.fn(async () => ({
        ok: true as const,
        value: defaultSummary,
      })),
      renameCity: vi.fn(async (cityId, name) => ({
        ok: true as const,
        value: {
          ...(defaultCities.find((city) => city.id === cityId) ??
            defaultSummary),
          name,
        },
      })),
      deleteCity: vi.fn(async () => ({
        ok: true as const,
        value: undefined,
      })),
    },
    getSnapshot: snapshot,
    subscribe: vi.fn((listener: (next: RuntimeSnapshot) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    start: vi.fn(),
    stop: vi.fn(),
    dispose: vi.fn(),
    isRunning: vi.fn(() => false),
    setGoalsCardFolded: vi.fn((folded: boolean) => {
      ui = { ...ui, goalsCardFolded: folded };
      return publish();
    }),
    keepPlayingChapter: vi.fn(() => {
      state = { ...state, paused: false };
      ui = { ...ui, chapterResultsOpen: false };
      return publish();
    }),
    closeChapterResults: vi.fn(() => {
      state = { ...state, paused: true };
      ui = { ...ui, chapterResultsOpen: false };
      return publish();
    }),
    setCommandDestination: vi.fn((destination) => {
      if (
        ui.routeDraft !== null &&
        destination !== null &&
        destination !== "lines"
      ) {
        ui = { ...ui, routeDraftCommandBlocked: true };
        return publish();
      }
      ui = {
        ...ui,
        activeCommandDestination:
          destination === ui.activeCommandDestination ? null : destination,
        activeBuildGroup:
          destination === "build" && destination !== ui.activeCommandDestination
            ? ui.activeBuildGroup
            : null,
        routeDraftNotice: null,
        routeDraftCommandBlocked: false,
      };
      return publish();
    }),
    setBuildGroup: vi.fn((group) => {
      ui = { ...ui, activeBuildGroup: group };
      return publish();
    }),
    setTool: vi.fn((tool) => {
      if (ui.routeDraft !== null) {
        ui = { ...ui, routeDraftCommandBlocked: true };
        return publish();
      }
      ui = {
        ...ui,
        activeTool: tool,
        activeCommandDestination:
          tool === "inspect"
            ? ui.activeCommandDestination
            : tool === "busRoute" || tool === "metroLine"
              ? "lines"
              : null,
        selectedRouteId: tool === "inspect" ? ui.selectedRouteId : null,
        selectedId: tool === "inspect" ? ui.selectedId : null,
        selectedNodeKind: tool === "inspect" ? ui.selectedNodeKind : null,
        selectedVehicleId: tool === "inspect" ? ui.selectedVehicleId : null,
        selectedBuilding: null,
        selectedArea: null,
        activeBuildGroup: null,
        routeFailureFocus: null,
        routeDraft:
          tool === "busRoute" || tool === "metroLine"
            ? createDraft(tool === "busRoute" ? "bus" : "metro", 1)
            : null,
      };
      return publish();
    }),
    // Mirrors nextAreaUiState: arms the area tool on the picked zone and
    // keepBuildDock preserves an open Build dock and its group.
    setArea: vi.fn((area) => {
      ui = {
        ...ui,
        activeTool: "area",
        selectedId: null,
        selectedNodeKind: null,
        selectedVehicleId: null,
        selectedBuilding: null,
        selectedArea: area,
        activeCommandDestination:
          ui.activeCommandDestination === "build" ? "build" : null,
        activeBuildGroup:
          ui.activeCommandDestination === "build" ? ui.activeBuildGroup : null,
        buildingRotation: 0,
        routeDraft: null,
        routeDraftHistory: { past: [], future: [] },
        routeDraftNotice: null,
        routeDraftCommandBlocked: false,
        routePreviewError: null,
        routePreviewHostError: null,
        roadMutationPreview: null,
        roadMutationPreviewError: null,
        roadMutationPreviewPending: false,
        selectedRouteId: null,
        routeFailureFocus: null,
        drag: null,
      };
      return publish();
    }),
    setBuilding: vi.fn(() => publish()),
    setRoadPreset: vi.fn(() => publish()),
    armRoad: vi.fn(() => publish()),
    armRoundabout: vi.fn(() => publish()),
    rotateBuilding: vi.fn(() => publish()),
    setOverlay: vi.fn((overlay) => {
      if (ui.routeDraft !== null) {
        ui = { ...ui, routeDraftCommandBlocked: true };
        return publish();
      }
      ui = { ...ui, activeOverlay: overlay };
      return publish();
    }),
    handleEscape: vi.fn(() => {
      ui = {
        ...ui,
        activeCommandDestination:
          ui.routeDraft === null ? null : ui.activeCommandDestination,
      };
      return publish();
    }),
    togglePause: vi.fn(() => publish()),
    setSpeed: vi.fn(() => publish()),
    assignRouteToPlatform: vi.fn(() => publish()),
    selectRouteWaypoint: vi.fn(() => publish()),
    removeRouteWaypoint: vi.fn(() => publish()),
    undoRouteDraft: vi.fn(() => publish()),
    redoRouteDraft: vi.fn(() => publish()),
    moveRouteWaypoint: vi.fn(() => publish()),
    reverseRouteDraft: vi.fn(() => publish()),
    setRoutePattern: vi.fn(() => publish()),
    saveRouteDraft: vi.fn(async () => publish()),
    cancelRouteDraft: vi.fn(() => {
      ui = {
        ...ui,
        activeTool: "inspect",
        activeCommandDestination: "lines",
        routeDraft: null,
        routeDraftNotice: null,
        routeDraftCommandBlocked: false,
      };
      return publish();
    }),
    reloadRouteDraft: vi.fn(() => publish()),
    startRouteEdit: vi.fn(() => publish()),
    renameRoute: vi.fn(async () => publish()),
    recolorRoute: vi.fn(async () => publish()),
    setServiceTargetHeadway: vi.fn(async () => publish()),
    deployInitialFleet: vi.fn(async () => publish()),
    addServiceVehicle: vi.fn(async () => publish()),
    retireServiceVehicle: vi.fn(async () => publish()),
    toggleRouteActive: vi.fn(async () => publish()),
    deleteRoute: vi.fn(async () => publish()),
    selectRoute: vi.fn(() => publish()),
    focusRouteFailure: vi.fn(() => publish()),
    focusWaitLocation: vi.fn((routeId: string, nodeId: string) => {
      if (ui.routeDraft !== null) return publish();
      const node = [...state.transit.stops, ...state.transit.stations].find(
        (candidate) =>
          candidate.id === nodeId && candidate.status === "present",
      );
      if (node === undefined) return publish();
      ui = {
        ...ui,
        activeTool: "inspect",
        selectedId: `${node.position.x},${node.position.y}`,
        selectedNodeKind: state.transit.stations.some(
          (candidate) => candidate.id === nodeId,
        )
          ? "station"
          : "stop",
        selectedRouteId: routeId,
        routeFailureFocus: null,
        selectedBuilding: null,
        selectedArea: null,
        selectedVehicleId: null,
      };
      return publish();
    }),
    openServiceControls: vi.fn((routeId: string) => {
      ui = {
        ...ui,
        selectedRouteId: routeId,
        activeCommandDestination: "lines",
        activeBuildGroup: null,
        routeFailureFocus: null,
      };
      return publish();
    }),
    setHoverTile: vi.fn(() => publish()),
    previewRoadMutation: vi.fn(() => publish()),
    dismissRejection: vi.fn(() => {
      rejection = null;
      return publish();
    }),
    tick: vi.fn(async () => publish()),
    reset: vi.fn(async () => publish()),
    resetUi: vi.fn(() => publish()),
    startDrag: vi.fn(() => publish()),
    setDragCurrent: vi.fn(() => publish()),
    commitDrag: vi.fn(async () => publish()),
    cancelDrag: vi.fn(() => publish()),
    handleTileClick: vi.fn(async () => publish()),
    undoLastBuild: vi.fn(() => publish()),
    mountCanvas: vi.fn(() => () => {}),
    adjustCamera: vi.fn(() => publish()),
    clearSelection: vi.fn(() => publish()),
  } satisfies RuntimeController;
  return {
    runtime,
    getSnapshot: snapshot,
    setPersistence(next: Partial<RuntimeSnapshot["persistence"]>) {
      persistence = { ...persistence, ...next };
      return publish();
    },
  };
}

const CITY_NEW: CitySummary = {
  id: "city-new",
  name: "Maple Junction",
  createdAt: "2026-08-10T12:00:00.000Z",
  templateId: "crossroads",
  savedAt: "2026-08-10T13:00:00.000Z",
  chapter: null,
};

const CITY_OLD: CitySummary = {
  id: "city-old",
  name: "Harbour City",
  createdAt: "2026-08-09T12:00:00.000Z",
  templateId: "crossroads",
  savedAt: "2026-08-09T13:00:00.000Z",
  chapter: null,
};

const CHAPTER_CITY: CitySummary = {
  id: "city-chapter",
  name: "West End",
  createdAt: "2026-08-08T12:00:00.000Z",
  templateId: "westEnd",
  savedAt: "2026-08-08T13:00:00.000Z",
  chapter: { id: "westEnd", finished: false },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class FakeChapterBufferSource {
  buffer: AudioBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

class FakeChapterAudioContext {
  state: AudioContextState = "suspended";
  destination = { kind: "destination" };
  buffer = { duration: 1 } as AudioBuffer;
  sources: FakeChapterBufferSource[] = [];
  decodeAudioData = vi.fn(async (_data: ArrayBuffer) => this.buffer);
  resume = vi.fn(async () => {
    this.state = "running";
  });
  suspend = vi.fn(async () => {
    this.state = "suspended";
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });

  createBufferSource(): FakeChapterBufferSource {
    const source = new FakeChapterBufferSource();
    this.sources.push(source);
    return source;
  }
}

function installFakeChapterAudio() {
  const contexts: FakeChapterAudioContext[] = [];
  class InstalledAudioContext extends FakeChapterAudioContext {
    constructor() {
      super();
      contexts.push(this);
    }
  }
  const previousAudio = Object.getOwnPropertyDescriptor(
    globalThis,
    "AudioContext",
  );
  const previousFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "AudioContext", {
    value: InstalledAudioContext,
    configurable: true,
    writable: true,
  });
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => new ArrayBuffer(8),
  }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return {
    contexts,
    fetchMock,
    restore() {
      if (previousAudio === undefined) {
        delete (globalThis as unknown as { AudioContext?: unknown })
          .AudioContext;
      } else {
        Object.defineProperty(globalThis, "AudioContext", previousAudio);
      }
      globalThis.fetch = previousFetch;
    },
  };
}

function openChapterResultsState() {
  return createTestGameState({
    paused: true,
    day: 3,
    budget: 91_234,
    populationCount: 82,
    chapter: {
      id: "westEnd",
      goals: [
        { kind: "streets", met: true, value: 3, target: 3 },
        { kind: "residents", met: true, value: 82, target: 80 },
        { kind: "transitShare", met: true, value: 55, target: 50 },
      ],
      finished: true,
      growthWaitingForJobs: false,
    },
  });
}

function chapterCitySummary(): CitySummary {
  return {
    ...CHAPTER_CITY,
    chapter: { id: "westEnd", finished: true },
  };
}

describe("App command shell", () => {
  // App persists the last-played city id in localStorage; clearing keeps the
  // reused fixture ids from leaking between cases.
  beforeEach(() => localStorageMap.clear());
  afterEach(() => localStorageMap.clear());

  it("updates the city row after a real autosave without clearing a list error", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(CITY_NEW));
    await seed(store, record(CITY_OLD));
    let current = createRustSnapshot({ paused: true });
    const backend = {
      ...previewBackendStubs(),
      async presentation() {
        return createPresentationUpdate(current);
      },
      async snapshotForSave() {
        return { ok: true as const, snapshot: current };
      },
      async dispatch() {
        current = { ...current, budget: 90_000 };
        return {
          update: createPresentationUpdate(current, true),
          applied: true,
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
        return { ok: true as const, update: createPresentationUpdate(current) };
      },
    };
    let now = CITY_NEW.savedAt;
    const runtime = await createGameRuntime({
      backend,
      createHost: createFakeGameHost,
      saveStore: store,
      initialCity: CITY_NEW,
      now: () => now,
    });
    vi.useFakeTimers();
    const rendered = render(App, { props: { runtime } });
    try {
      for (let i = 0; i < 20; i++) await Promise.resolve();
      await fireEvent.click(screen.getByTestId("command-destination-city"));
      expect(
        screen.getByTestId("city-row-city-new").querySelector("time"),
      ).toHaveAttribute("datetime", CITY_NEW.savedAt);

      failures.failNext("listCities", "failed");
      await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
      for (let i = 0; i < 20; i++) await Promise.resolve();
      await tick();
      expect(
        screen.getByRole("button", { name: "Retry city list" }),
      ).toBeVisible();

      now = "2026-08-10T14:00:00.000Z";
      await runtime.debugSetBudget(90_000);
      await vi.advanceTimersByTimeAsync(60_000);
      await tick();

      expect(runtime.getSnapshot().persistence.activeCity?.savedAt).toBe(now);
      expect(
        screen.getByTestId("city-row-city-new").querySelector("time"),
      ).toHaveAttribute("datetime", now);
      expect(
        screen.getByTestId("city-row-city-old").querySelector("time"),
      ).toHaveAttribute("datetime", CITY_OLD.savedAt);
      expect(
        screen.getByRole("button", { name: "Retry city list" }),
      ).toBeVisible();
    } finally {
      rendered.unmount();
      vi.useRealTimers();
    }
  });

  it("never applies a rename submitted while busy, even after the save completes", async () => {
    const store = createMemoryCitySaveStore();
    await seed(store, record(CITY_NEW));
    await seed(store, record(CITY_OLD));
    let current = createRustSnapshot({ paused: true });
    const renames: Array<[string, string]> = [];
    const backend = {
      ...previewBackendStubs(),
      async presentation() {
        return createPresentationUpdate(current);
      },
      async snapshotForSave() {
        return { ok: true as const, snapshot: current };
      },
      async dispatch() {
        current = { ...current, budget: 90_000 };
        return {
          update: createPresentationUpdate(current, true),
          applied: true,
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
        return { ok: true as const, update: createPresentationUpdate(current) };
      },
    };
    // Rename attempts must be refused while busy, never queued in the store.
    const renameSpyStore: CitySaveStore = {
      ...store,
      async renameCity(id, name) {
        renames.push([id, name]);
        return store.renameCity(id, name);
      },
    };
    // The save holds the busy gate until the test releases it.
    const saveStore = createDelayedCitySaveStore(renameSpyStore);
    const runtime = await createGameRuntime({
      backend,
      createHost: createFakeGameHost,
      saveStore,
      initialCity: CITY_NEW,
    });
    const rendered = render(App, { props: { runtime } });
    try {
      for (let i = 0; i < 20; i++) await Promise.resolve();
      await fireEvent.click(screen.getByTestId("command-destination-city"));
      await fireEvent.click(
        screen.getByRole("button", { name: "Rename Maple Junction" }),
      );
      const input = screen.getByTestId("active-city-name") as HTMLInputElement;
      await fireEvent.input(input, { target: { value: "Maple Reef" } });

      // A save starts and holds persistence busy; the name editor disables.
      saveStore.defer("updateCity");
      const saving = runtime.persistence.save();
      await saveStore.waitForActive("updateCity");
      const saveNow = await screen.findByRole("button", { name: "Working…" });
      expect(input).toBeDisabled();

      // The store now holds the write, and both surfaces publish the real
      // transient Saving state: Save Now stays disabled behind its busy
      // label and busy offers no Retry.
      const chip = screen.getByTestId("topbar-save-status");
      expect(chip).toHaveAttribute("data-state", "saving");
      expect(chip).toHaveTextContent("Saving…");
      const cityStatus = screen.getByTestId("city-save-status");
      expect(cityStatus).toHaveAttribute("data-state", "saving");
      expect(cityStatus).toHaveTextContent("Saving…");
      expect(saveNow).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

      // A submission attempted while busy is refused, not queued — and the
      // panel unmounting must not smuggle it through a deferred path.
      await fireEvent.keyDown(input, { key: "Enter" });
      await fireEvent.click(screen.getByTestId("command-destination-build"));

      saveStore.releaseNext("updateCity");
      await saving;
      await tick();

      expect(renames).toEqual([]);

      // Released write completed: the transient Saving state resolves.
      expect(screen.getByTestId("topbar-save-status")).toHaveAttribute(
        "data-state",
        "saved",
      );

      // Back on City, the header still carries the old name and the save
      // status has settled.
      await fireEvent.click(screen.getByTestId("command-destination-city"));
      expect(screen.getByTestId("active-city-name")).toHaveTextContent(
        "Maple Junction",
      );
      expect(screen.getByTestId("city-save-status")).toHaveAttribute(
        "data-state",
        "saved",
      );
    } finally {
      rendered.unmount();
    }
  });

  it("shows New City instead of game chrome when no city is active", async () => {
    const { runtime } = createRuntimeHarness({
      persistence: { activeCity: null },
    });

    render(App, { props: { runtime } });

    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    expect(screen.queryByTestId("game-canvas-host")).toBeNull();
    expect(screen.queryByTestId("command-shelf")).toBeNull();
    expect(screen.queryByTestId("topbar")).toBeNull();
  });

  it("submits only trimmed name, economy, template, and map size", async () => {
    const { runtime } = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime } });

    const create = await screen.findByRole("button", {
      name: /^Create city\b/i,
    });
    // The name starts empty: Create is disabled and carries the helper
    // itself — the under-field hint is reserved for the duplicate case.
    const nameField = screen.getByLabelText("City name");
    expect(nameField).toHaveValue("");
    const nameBlock = nameField.closest(".new-city-name");
    expect(nameBlock).not.toBeNull();
    expect(
      within(nameBlock as HTMLElement).queryByText(
        "Name your city to create it",
      ),
    ).toBeNull();
    expect(nameField).not.toHaveAttribute("aria-describedby");
    expect(create).toBeDisabled();
    // The CTA's accessible name still starts with "Create city" and its
    // helper text stays visible inside the full-width button.
    expect(
      within(create).getByText("Name your city to create it"),
    ).toBeVisible();

    const templateGroup = within(
      screen.getByRole("group", { name: "Template" }),
    );
    const sizeGroup = within(screen.getByRole("group", { name: "Map size" }));
    const economyGroup = within(screen.getByRole("group", { name: "Economy" }));
    const drivingGroup = within(
      screen.getByRole("group", { name: "Drive on the" }),
    );

    // Defaults: Crossroads, Small, Standard, Right. The visible template/
    // size/economy/driving detail notes are part of the radio's accessible
    // name (no aria-hidden), so screen readers hear the descriptions too.
    expect(
      templateGroup.getByRole("radio", { name: /^Crossroads/ }),
    ).toBeChecked();
    expect(sizeGroup.getByRole("radio", { name: "Small 28×18" })).toBeChecked();
    expect(
      economyGroup.getByRole("radio", { name: "Standard Money matters" }),
    ).toBeChecked();
    expect(
      drivingGroup.getByRole("radio", { name: "Right Like Vancouver" }),
    ).toBeChecked();
    expect(
      drivingGroup.getByRole("radio", { name: "Left Like Tokyo or London" }),
    ).not.toBeChecked();

    await fireEvent.input(screen.getByLabelText("City name"), {
      target: { value: "  Maple Junction  " },
    });
    // A valid name clears the CTA helper and the field stays hint-free.
    expect(screen.queryByText("Name your city to create it")).toBeNull();
    expect(nameField).not.toHaveAttribute("aria-describedby");
    await fireEvent.click(
      economyGroup.getByRole("radio", { name: "Creative Build for free" }),
    );
    await fireEvent.click(
      templateGroup.getByRole("radio", { name: /^Small Town/ }),
    );
    await fireEvent.click(
      sizeGroup.getByRole("radio", { name: "Large 84×54" }),
    );
    await fireEvent.click(create);

    expect(runtime.persistence.createCity).toHaveBeenCalledWith({
      name: "Maple Junction",
      economyPreset: "creative",
      templateId: "smallTown",
      mapSize: "large",
      drivingSide: "right",
    });
  });

  it("sends a picked left side and flips only the Crossroads pictures", async () => {
    const { runtime } = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime } });

    const templateGroup = within(
      await screen.findByRole("group", { name: "Template" }),
    );
    // Right is the default, so nothing is mirrored yet.
    const crossroadsImg = templateGroup
      .getByRole("radio", { name: /^Crossroads/ })
      .closest("label")
      ?.querySelector("img");
    const preview = screen.getByTestId("new-city-preview");
    expect(crossroadsImg).not.toHaveAttribute("data-flipped");
    expect(preview).not.toHaveAttribute("data-flipped");

    await fireEvent.input(screen.getByLabelText("City name"), {
      target: { value: "Shibuya" },
    });
    await fireEvent.click(
      within(screen.getByRole("group", { name: "Drive on the" })).getByRole(
        "radio",
        { name: "Left Like Tokyo or London" },
      ),
    );

    // Only the Crossroads art mirrors top to bottom: the other templates'
    // 1-tile streets look the same on both sides, and the preview only
    // mirrors while Crossroads is the chosen template.
    expect(crossroadsImg).toHaveAttribute("data-flipped");
    expect(preview).toHaveAttribute("data-flipped");
    const blankGridImg = templateGroup
      .getByRole("radio", { name: /^Blank Grid/ })
      .closest("label")
      ?.querySelector("img");
    expect(blankGridImg).not.toHaveAttribute("data-flipped");
    await fireEvent.click(
      templateGroup.getByRole("radio", { name: /^Blank Grid/ }),
    );
    expect(preview).not.toHaveAttribute("data-flipped");
    expect(crossroadsImg).toHaveAttribute("data-flipped");
    await fireEvent.click(
      templateGroup.getByRole("radio", { name: /^Crossroads/ }),
    );
    expect(preview).toHaveAttribute("data-flipped");

    await fireEvent.click(
      screen.getByRole("button", { name: /^Create city\b/i }),
    );
    expect(runtime.persistence.createCity).toHaveBeenCalledWith({
      name: "Shibuya",
      economyPreset: "standard",
      templateId: "crossroads",
      mapSize: "small",
      drivingSide: "left",
    });
  });

  it("hides the driving-side group for West End and sends right", async () => {
    const { runtime } = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime } });

    await fireEvent.input(await screen.findByLabelText("City name"), {
      target: { value: "Davie Village" },
    });
    const templateGroup = within(
      screen.getByRole("group", { name: "Template" }),
    );
    const drivingGroup = within(
      screen.getByRole("group", { name: "Drive on the" }),
    );
    await fireEvent.click(
      drivingGroup.getByRole("radio", { name: "Left Like Tokyo or London" }),
    );
    // The Left pick is the active choice before West End hides the group,
    // so the right-side payload below passes because West End replaced it,
    // not because Right was the radio group's default.
    expect(
      drivingGroup.getByRole("radio", { name: "Left Like Tokyo or London" }),
    ).toBeChecked();
    await fireEvent.click(
      templateGroup.getByRole("radio", { name: /^West End, Vancouver/ }),
    );
    // The group leaves the DOM for West End entirely, not just disabled:
    // its traced streets drive on the right like the real ones.
    expect(screen.queryByRole("group", { name: "Drive on the" })).toBeNull();
    await fireEvent.click(
      screen.getByRole("button", { name: /^Create city\b/i }),
    );
    expect(runtime.persistence.createCity).toHaveBeenCalledWith({
      name: "Davie Village",
      economyPreset: "standard",
      templateId: "westEnd",
      mapSize: "medium",
      drivingSide: "right",
    });
  });

  it("restores the earlier driving-side pick with another template", async () => {
    const { runtime } = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime } });

    await fireEvent.input(await screen.findByLabelText("City name"), {
      target: { value: "Davie Village" },
    });
    const templateGroup = within(
      screen.getByRole("group", { name: "Template" }),
    );
    await fireEvent.click(
      within(screen.getByRole("group", { name: "Drive on the" })).getByRole(
        "radio",
        { name: "Left Like Tokyo or London" },
      ),
    );
    await fireEvent.click(
      templateGroup.getByRole("radio", { name: /^West End, Vancouver/ }),
    );
    expect(screen.queryByRole("group", { name: "Drive on the" })).toBeNull();

    // The player's own pick returns with another template, as map size does.
    await fireEvent.click(
      templateGroup.getByRole("radio", { name: /^Small Town/ }),
    );
    const restored = within(
      screen.getByRole("group", { name: "Drive on the" }),
    );
    expect(
      restored.getByRole("radio", { name: "Left Like Tokyo or London" }),
    ).toBeChecked();
    await fireEvent.click(
      screen.getByRole("button", { name: /^Create city\b/i }),
    );
    expect(runtime.persistence.createCity).toHaveBeenLastCalledWith({
      name: "Davie Village",
      economyPreset: "standard",
      templateId: "smallTown",
      mapSize: "small",
      drivingSide: "left",
    });
  });

  it("offers West End in Medium only, with its map credit", async () => {
    const { runtime } = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime } });
    await fireEvent.input(await screen.findByLabelText("City name"), {
      target: { value: "Davie Village" },
    });
    const size = (name: string) => screen.getByRole("radio", { name });
    const credit = /Map data © OpenStreetMap contributors/;
    await fireEvent.click(size("Large 84×54"));
    expect(screen.queryByText(credit)).toBeNull();

    await fireEvent.click(
      screen.getByRole("radio", { name: /^West End, Vancouver/ }),
    );
    expect(size("Medium 56×36")).toBeChecked();
    expect(size("Small 28×18")).toBeDisabled();
    expect(size("Large 84×54")).toBeDisabled();
    expect(screen.getByText(credit)).toBeVisible();

    // The earlier pick is back for a template that has every size.
    await fireEvent.click(screen.getByRole("radio", { name: /^Small Town/ }));
    expect(size("Large 84×54")).toBeChecked();
    expect(size("Small 28×18")).toBeEnabled();

    await fireEvent.click(
      screen.getByRole("radio", { name: /^West End, Vancouver/ }),
    );
    await fireEvent.click(screen.getByRole("button", { name: /^Create city/ }));
    expect(runtime.persistence.createCity).toHaveBeenCalledWith({
      name: "Davie Village",
      economyPreset: "standard",
      templateId: "westEnd",
      mapSize: "medium",
      drivingSide: "right",
    });
  });

  it("disables repeat New City submission while persistence is busy", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.input(await screen.findByLabelText("City name"), {
      target: { value: "Busy City" },
    });
    harness.setPersistence({ busy: true });

    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
  });

  it("shows runtime-mapped persistence copy without diagnostics", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    harness.runtime.persistence.createCity = vi.fn(async () => {
      const error = {
        kind: "store" as const,
        error: {
          operation: "createCity" as const,
          code: "failed" as const,
          diagnostic: "QuotaExceededError: private browser detail",
        },
      };
      harness.setPersistence({ error, busy: false });
      return { ok: false as const, error };
    });

    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.input(await screen.findByLabelText("City name"), {
      target: { value: "Fail City" },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Create city\b/i }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save the new city.",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(
      "QuotaExceededError",
    );
  });

  it("returns a first-city activation failure to the library with the durable city", async () => {
    const store = createMemoryCitySaveStore();
    const stubs = previewBackendStubs();
    let restoreCalls = 0;
    const backend = {
      ...stubs,
      async restoreSnapshot(snapshot: unknown) {
        restoreCalls += 1;
        if (restoreCalls === 1) {
          throw new Error("new city restore was lost");
        }
        return stubs.restoreSnapshot(snapshot);
      },
      async dispatch() {
        return {
          update: createPresentationUpdate(createRustSnapshot(), false),
          applied: false,
          rejection: null,
        };
      },
      async tick() {
        return {
          update: createPresentationUpdate(createRustSnapshot(), false),
          applied: false,
          rejection: null,
        };
      },
      async reset() {
        return {
          ok: true as const,
          update: createPresentationUpdate(createRustSnapshot()),
        };
      },
    };
    const runtime = await createGameRuntime({
      backend,
      createHost: createFakeGameHost,
      saveStore: store,
      initialCity: null,
      createCityId: () => "city-new",
    });
    const rendered = render(App, { props: { runtime } });
    try {
      expect(await screen.findByTestId("new-city-screen")).toBeVisible();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

      // Round trip through Campaign leaves the explicit first-launch state;
      // a later written-but-unopened create must still hand off to the library.
      await fireEvent.click(screen.getByRole("button", { name: "Campaign" }));
      expect(await screen.findByTestId("campaign-screen")).toBeVisible();
      await fireEvent.click(
        screen.getByRole("button", { name: "Back to New City" }),
      );
      expect(await screen.findByTestId("new-city-screen")).toBeVisible();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

      await fireEvent.input(screen.getByLabelText("City name"), {
        target: { value: "Recovered City" },
      });
      await fireEvent.click(
        screen.getByRole("button", { name: /^Create city\b/i }),
      );

      expect(await screen.findByTestId("city-library-screen")).toBeVisible();
      expect(screen.getByTestId("city-row-city-new")).toBeVisible();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not apply the city state.",
      );
      expect(
        screen.getByRole("button", { name: /^Continue Recovered City/ }),
      ).toBeVisible();
      await fireEvent.click(
        screen.getByRole("button", { name: /^Continue Recovered City/ }),
      );
      expect(await screen.findByTestId("game-canvas-host")).toBeVisible();
      expect(runtime.getSnapshot().persistence.activeCity).toMatchObject({
        name: "Recovered City",
      });
      await expect(store.readCity("city-new")).resolves.toMatchObject({
        ok: true,
        value: { city: { name: "Recovered City" } },
      });
    } finally {
      rendered.unmount();
    }
  });

  it("returns to the normal game shell after a city becomes active", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime: harness.runtime } });

    await screen.findByTestId("new-city-screen");
    harness.setPersistence({
      activeCity: {
        id: "city-new",
        name: "Maple Junction",
        createdAt: "2026-08-10T17:00:00.000Z",
        templateId: "crossroads",
        savedAt: "2026-08-10T17:00:00.000Z",
        chapter: null,
      },
      busy: false,
      dirty: false,
      error: null,
    });

    expect(screen.queryByTestId("new-city-screen")).toBeNull();
    expect(screen.getByTestId("game-canvas-host")).toBeVisible();
    expect(screen.getByTestId("command-shelf")).toBeVisible();
  });

  it("shows City Library when saved cities exist but no city is active", async () => {
    const { runtime } = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });

    render(App, { props: { runtime } });

    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
    expect(screen.getByTestId("city-row-city-new")).toBeVisible();
    expect(screen.getByTestId("city-row-city-old")).toBeVisible();
    // Continue names the actual newest saved city.
    expect(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    ).toBeVisible();
    // The library embeds the shared CityList inside its card scope.
    expect(
      screen.getByTestId("city-list").closest(".city-library-screen"),
    ).not.toBeNull();
  });

  it("Continues the first already-sorted city", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(
      await screen.findByRole("button", { name: /^Continue Maple Junction/ }),
    );

    await waitFor(() =>
      expect(harness.runtime.persistence.load).toHaveBeenCalledWith("city-new"),
    );
  });

  it("Continues the last-played city, then the city opened after it", async () => {
    writeLastPlayedCityId("city-old");
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });
    const rendered = render(App, { props: { runtime: harness.runtime } });
    try {
      // Harbour City was opened last even though Maple Junction saved later.
      await fireEvent.click(
        await screen.findByRole("button", { name: /^Continue Harbour City/ }),
      );
      await waitFor(() =>
        expect(harness.runtime.persistence.load).toHaveBeenCalledWith(
          "city-old",
        ),
      );

      // Opening Maple Junction moves the preference, so closing back to the
      // library continues there instead.
      harness.setPersistence({
        activeCity: CITY_NEW,
        busy: false,
        dirty: false,
        error: null,
      });
      harness.setPersistence({ activeCity: null, busy: false, dirty: false });
      expect(
        screen.getByRole("button", { name: /^Continue Maple Junction/ }),
      ).toBeVisible();
    } finally {
      rendered.unmount();
    }
  });

  it("Continues the first city when the last-played preference is stale", async () => {
    writeLastPlayedCityId("city-gone");
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });
    const rendered = render(App, { props: { runtime: harness.runtime } });
    try {
      await fireEvent.click(
        await screen.findByRole("button", { name: /^Continue Maple Junction/ }),
      );
      await waitFor(() =>
        expect(harness.runtime.persistence.load).toHaveBeenCalledWith(
          "city-new",
        ),
      );
    } finally {
      rendered.unmount();
    }
  });

  it("reuses the shared CityList compactly inside the City panel", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const panelList = screen.getByTestId("city-list");
    // The panel embeds the same CityList without the library card scope.
    expect(panelList.closest('[data-testid="panel-city"]')).not.toBeNull();
    expect(panelList.closest(".city-library-screen")).toBeNull();
  });

  it("shows dirty state and invokes Save Now", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW, dirty: true, playerDirty: true },
      cities: [CITY_NEW, CITY_OLD],
    });

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));

    expect(screen.getByTestId("city-save-status")).toHaveAttribute(
      "data-state",
      "dirty",
    );
    await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
    await waitFor(() =>
      expect(harness.runtime.persistence.save).toHaveBeenCalledTimes(1),
    );
  });

  it("opens and cancels New City from the active City panel", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(screen.getByRole("button", { name: "New City" }));
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByTestId("game-canvas-host")).toBeVisible();
  });

  it("creates a new city while the active city is dirty", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW, dirty: true },
      cities: [CITY_NEW, CITY_OLD],
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(screen.getByRole("button", { name: "New City" }));
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();

    await fireEvent.input(await screen.findByLabelText("City name"), {
      target: { value: "Riverside" },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Create city\b/i }),
    );

    // No dirty guard: the runtime saves the dirty city inside its gate.
    expect(harness.runtime.persistence.createCity).toHaveBeenCalledWith({
      name: "Riverside",
      economyPreset: "standard",
      templateId: "crossroads",
      mapSize: "small",
      drivingSide: "right",
    });
    expect(await screen.findByTestId("game-canvas-host")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a failed pre-save local to the New City form until Cancel", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW, dirty: true },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.createCity = vi.fn(async () => {
      // Failed dirty pre-save contract: the old city stays active and
      // dirty, the save status is failed, and no generic error publishes.
      harness.setPersistence({
        dirty: true,
        save: "failed",
        error: null,
        busy: false,
      });
      return {
        ok: false as const,
        error: { kind: "switchSaveFailed" as const },
      };
    });

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(screen.getByRole("button", { name: "New City" }));
    await fireEvent.input(await screen.findByLabelText("City name"), {
      target: { value: "Riverside" },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Create city\b/i }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't save Maple Junction, so Riverside wasn't created.",
    );
    // The draft stays and Create re-enables to reattempt the operation.
    expect(screen.getByLabelText("City name")).toHaveValue("Riverside");
    expect(
      screen.getByRole("button", { name: /^Create city\b/i }),
    ).toBeEnabled();

    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("game-canvas-host")).toBeVisible();
    // The failed chip is the semantic danger surface with Retry; the runtime
    // left persistence.error null, so no generic city alert is rendered.
    const chip = screen.getByTestId("topbar-save-status");
    expect(chip).toHaveAttribute("data-state", "failed");
    expect(chip).toHaveAttribute("role", "alert");
    expect(chip).toHaveTextContent("Couldn't save");
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    // Cancel returned to the active City panel with no generic city action
    // alert: a stale switch-save error must not survive the Cancel.
    expect(screen.getByTestId("panel-city")).toBeVisible();
    expect(document.querySelector(".city-action-error")).toBeNull();
  });

  it("surfaces a busy Load result instead of dropping it silently", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null, busy: false, dirty: false },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: { kind: "busy" as const },
    }));
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(
      await screen.findByRole("button", { name: "Load Harbour City" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Another city action is already in progress.",
    );

    // Opening New City and cancelling (which refreshes the city list) clears
    // the transient busy action alert rather than leaving it pinned.
    await fireEvent.click(screen.getByRole("button", { name: /^New City\b/ }));
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("clears a prior busy Load alert when Save Now is clicked", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW, busy: false, dirty: true },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: { kind: "busy" as const },
    }));
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Load Harbour City" }),
    );
    await waitFor(() => {
      expect(document.querySelector(".city-action-error")).toHaveTextContent(
        "Another city action is already in progress.",
      );
    });

    await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
    await waitFor(() => {
      expect(document.querySelector(".city-action-error")).toBeNull();
    });
  });

  it("renames and deletes an inactive city from the active City panel", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Rename Harbour City" }),
    );
    const input = within(row).getByTestId("city-name-city-old");
    await fireEvent.input(input, { target: { value: "  Old Harbour  " } });
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(harness.runtime.persistence.renameCity).toHaveBeenCalledWith(
      "city-old",
      "Old Harbour",
    );

    const del = within(row).getByRole("button", { name: /^Delete / });
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(harness.runtime.persistence.deleteCity).toHaveBeenCalledWith(
        "city-old",
      ),
    );
  });

  it("refuses a busy Load click and loads only on a fresh click", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null, busy: false, dirty: false },
      cities: [CITY_NEW, CITY_OLD],
    });
    const renameDone = deferred<{ ok: true; value: CitySummary }>();
    harness.runtime.persistence.renameCity = vi.fn(async () => {
      // The real write holds the persistence gate for its whole duration.
      harness.setPersistence({ busy: true });
      const result = await renameDone.promise;
      harness.setPersistence({ busy: false });
      return result;
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(
      await screen.findByRole("button", { name: "Rename Harbour City" }),
    );
    const input = await screen.findByTestId("city-name-city-old");
    await fireEvent.input(input, { target: { value: "Old Harbour" } });
    await fireEvent.blur(input);
    expect(harness.runtime.persistence.renameCity).toHaveBeenCalledWith(
      "city-old",
      "Old Harbour",
    );

    // The Load press lands while the rename still holds the gate: the
    // button is aria-disabled (never natively disabled, so keyboard
    // focus survives the flush) and the press is dropped, not queued.
    const loadButton = () =>
      within(screen.getByTestId("city-row-city-old")).getByRole("button", {
        name: /^Load /,
      });
    expect(loadButton()).not.toBeDisabled();
    expect(loadButton()).toHaveAttribute("aria-disabled", "true");
    await fireEvent.click(loadButton());
    expect(harness.runtime.persistence.load).not.toHaveBeenCalled();

    renameDone.resolve({
      ok: true,
      value: { ...CITY_OLD, name: "Old Harbour" },
    });
    // The gate release replays nothing; only a fresh click loads the city.
    await waitFor(() =>
      expect(loadButton()).not.toHaveAttribute("aria-disabled"),
    );
    expect(harness.runtime.persistence.load).not.toHaveBeenCalled();
    await fireEvent.click(loadButton());
    await waitFor(() =>
      expect(harness.runtime.persistence.load).toHaveBeenCalledWith("city-old"),
    );
  });

  it("re-reads the city list after a load that invalidated a rename refresh", async () => {
    const renamedOld = { ...CITY_OLD, name: "Harbour East" };
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const renameRefresh = deferred<{ ok: true; value: CitySummary[] }>();
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: [CITY_NEW, CITY_OLD],
      })
      .mockImplementationOnce(() => renameRefresh.promise)
      .mockResolvedValue({
        ok: true as const,
        value: [CITY_NEW, renamedOld],
      });
    // A real load publishes the city switch and resets ui
    // (installRestoredGameplay), which closes the dock — the refreshed row
    // is what the player sees after reopening it.
    harness.runtime.persistence.load = vi.fn(async () => {
      harness.setPersistence({ activeCity: renamedOld });
      harness.runtime.setCommandDestination(null);
      return { ok: true as const, value: renamedOld };
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(
      await screen.findByRole("button", { name: "Rename Harbour City" }),
    );
    const input = await screen.findByTestId("city-name-city-old");
    await fireEvent.input(input, { target: { value: "Harbour East" } });
    await fireEvent.blur(input);
    await waitFor(() =>
      expect(harness.runtime.persistence.listCities).toHaveBeenCalledTimes(2),
    );

    // The rename write released the gate but its trailing refresh is still
    // in flight when Load lands; the write already patched the row, so the
    // button carries the new name. The load supersedes that read and must
    // issue its own so the renamed row is not left showing the old name.
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour East" }),
    );
    await waitFor(() =>
      expect(harness.runtime.persistence.listCities).toHaveBeenCalledTimes(3),
    );
    renameRefresh.resolve({ ok: true, value: [CITY_NEW, renamedOld] });

    // The load closed the dock; reopening shows the loaded row read-only,
    // so the assertion reads its text, not an input value.
    expect(screen.queryByTestId("city-name-city-old")).toBeNull();
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await waitFor(() =>
      expect(screen.getByTestId("city-name-city-old")).toHaveTextContent(
        "Harbour East",
      ),
    );
  });

  it("waits for an in-flight row rename before continuing into the first city", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null, busy: false, dirty: false },
      cities: [CITY_NEW, CITY_OLD],
    });
    const renameDone = deferred<{ ok: true; value: CitySummary }>();
    harness.runtime.persistence.renameCity = vi.fn(() => renameDone.promise);
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(
      await screen.findByRole("button", { name: "Rename Harbour City" }),
    );
    const input = await screen.findByTestId("city-name-city-old");
    await fireEvent.input(input, { target: { value: "Harbour Reef" } });
    // A real press would blur-commit on mousedown and the busy flip would
    // eat the click; the prevented press flushes the draft itself instead.
    // fireEvent.click skips mousedown entirely, so assert it is canceled —
    // otherwise the test still passes with the preventDefault removed.
    const continueButton = screen.getByRole("button", {
      name: /^Continue Maple Junction/,
    });
    expect(await fireEvent.mouseDown(continueButton)).toBe(false);
    await fireEvent.click(continueButton);
    expect(harness.runtime.persistence.renameCity).toHaveBeenCalledWith(
      "city-old",
      "Harbour Reef",
    );
    expect(harness.runtime.persistence.load).not.toHaveBeenCalled();

    renameDone.resolve({
      ok: true,
      value: { ...CITY_OLD, name: "Harbour Reef" },
    });
    await waitFor(() =>
      expect(harness.runtime.persistence.load).toHaveBeenCalledWith("city-new"),
    );
  });

  it("commits and waits for an open header rename before loading from the dock", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const renameDone = deferred<{ ok: true; value: CitySummary }>();
    harness.runtime.persistence.renameCity = vi.fn(() => renameDone.promise);
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Maple Junction" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Maple Central" } });

    // The Load press suppresses the header editor's blur commit, so the
    // click flushes the header draft and the load waits for the rename.
    const loadButton = await screen.findByRole("button", {
      name: "Load Harbour City",
    });
    expect(await fireEvent.mouseDown(loadButton)).toBe(false);
    await fireEvent.click(loadButton);
    expect(harness.runtime.persistence.renameCity).toHaveBeenCalledWith(
      "city-new",
      "Maple Central",
    );
    expect(harness.runtime.persistence.load).not.toHaveBeenCalled();

    renameDone.resolve({
      ok: true,
      value: { ...CITY_NEW, name: "Maple Central" },
    });
    await waitFor(() =>
      expect(harness.runtime.persistence.load).toHaveBeenCalledWith("city-old"),
    );
  });

  it("commits and waits for an open header rename before saving", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const renameDone = deferred<{ ok: true; value: CitySummary }>();
    harness.runtime.persistence.renameCity = vi.fn(() => renameDone.promise);
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Maple Junction" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Maple Central" } });

    // Same prevented press as Load: the click flushes the header draft and
    // the save waits for the rename to land.
    const saveButton = screen.getByRole("button", { name: "Save Now" });
    expect(await fireEvent.mouseDown(saveButton)).toBe(false);
    await fireEvent.click(saveButton);
    await waitFor(() =>
      expect(harness.runtime.persistence.renameCity).toHaveBeenCalledWith(
        "city-new",
        "Maple Central",
      ),
    );
    expect(harness.runtime.persistence.save).not.toHaveBeenCalled();

    renameDone.resolve({
      ok: true,
      value: { ...CITY_NEW, name: "Maple Central" },
    });
    await waitFor(() =>
      expect(harness.runtime.persistence.save).toHaveBeenCalledTimes(1),
    );
  });

  it("waits for a just-committed header rename before saving", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const renameDone = deferred<{ ok: true; value: CitySummary }>();
    harness.runtime.persistence.renameCity = vi.fn(() => renameDone.promise);
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Maple Junction" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Maple Central" } });
    // Enter commits on its own and the editor closes, so the Save press has
    // no draft left to flush — the save must wait on the in-flight rename
    // rather than being refused as busy.
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(harness.runtime.persistence.renameCity).toHaveBeenCalledWith(
      "city-new",
      "Maple Central",
    );

    await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(harness.runtime.persistence.save).not.toHaveBeenCalled();

    renameDone.resolve({
      ok: true,
      value: { ...CITY_NEW, name: "Maple Central" },
    });
    await waitFor(() =>
      expect(harness.runtime.persistence.save).toHaveBeenCalledTimes(1),
    );
  });

  it("does not show a deleted active city while refreshing the remaining library", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const refreshed = deferred<{ ok: true; value: CitySummary[] }>();
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: [CITY_NEW, CITY_OLD],
      })
      .mockImplementationOnce(() => refreshed.promise);

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-new");
    const del = within(row).getByRole("button", { name: /^Delete / });
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(harness.runtime.persistence.deleteCity).toHaveBeenCalledWith(
        "city-new",
      ),
    );

    harness.setPersistence({ activeCity: null, busy: false, dirty: false });
    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
    expect(screen.queryByTestId("city-row-city-new")).toBeNull();
    expect(screen.getByText("Loading cities…")).toBeVisible();

    refreshed.resolve({ ok: true, value: [CITY_OLD] });
    expect(await screen.findByTestId("city-row-city-old")).toBeVisible();
  });

  it("invalidates an older list read before active-delete refresh publishes", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const older = deferred<{ ok: true; value: CitySummary[] }>();
    const postDelete = deferred<{ ok: true; value: CitySummary[] }>();
    const deleteComplete = deferred<{ ok: true; value: undefined }>();
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: [CITY_NEW, CITY_OLD],
      })
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => postDelete.promise);
    harness.runtime.persistence.deleteCity = vi.fn(
      () => deleteComplete.promise,
    );

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-new");

    await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
    await waitFor(() =>
      expect(harness.runtime.persistence.listCities).toHaveBeenCalledTimes(2),
    );

    const del = within(row).getByRole("button", { name: /^Delete / });
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(harness.runtime.persistence.deleteCity).toHaveBeenCalledWith(
        "city-new",
      ),
    );

    older.resolve({ ok: true, value: [CITY_NEW, CITY_OLD] });
    await tick();
    harness.setPersistence({ activeCity: null, busy: false, dirty: false });
    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
    expect(screen.queryByTestId("city-row-city-new")).toBeNull();
    expect(screen.getByText("Loading cities…")).toBeVisible();

    deleteComplete.resolve({ ok: true, value: undefined });
    await waitFor(() =>
      expect(harness.runtime.persistence.listCities).toHaveBeenCalledTimes(3),
    );
    postDelete.resolve({ ok: true, value: [CITY_OLD] });
    expect(await screen.findByTestId("city-row-city-old")).toBeVisible();
  });

  it("returns directly to New City after deleting the final active city", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW],
    });
    const refreshed = deferred<{ ok: true; value: CitySummary[] }>();
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW] })
      .mockImplementationOnce(() => refreshed.promise);

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-new");
    const del = within(row).getByRole("button", { name: /^Delete / });
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(harness.runtime.persistence.deleteCity).toHaveBeenCalledWith(
        "city-new",
      ),
    );

    harness.setPersistence({ activeCity: null, busy: false, dirty: false });
    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
    expect(screen.queryByTestId("city-row-city-new")).toBeNull();

    refreshed.resolve({ ok: true, value: [] });
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    expect(screen.queryByTestId("city-library-screen")).toBeNull();
  });

  it("disables active City actions and rows while persistence is busy", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await screen.findByTestId("city-row-city-old");
    harness.setPersistence({ busy: true });

    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "New City" })).toBeDisabled();
    // Row Load follows the library's Continue/New City focus contract:
    // aria-disabled while busy, never natively disabled.
    const load = screen.getByRole("button", { name: "Load Harbour City" });
    expect(load).not.toBeDisabled();
    expect(load).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("button", { name: "Rename Harbour City" }),
    ).toBeDisabled();
  });

  it("keeps the active shell and shows the named card after a failed Load", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    // The runtime wraps a destination read/restore failure in loadFailed
    // and leaves persistence.error null; the dock owns the named card.
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
      },
    }));

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Load Harbour City" }),
    );

    expect(screen.getByTestId("game-canvas-host")).toBeVisible();
    const alert = await screen.findByTestId("city-load-failure");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent("Harbour City couldn't be opened");
    expect(alert).toHaveTextContent("older version of Caelum");
    expect(alert).toHaveTextContent(
      "Delete Harbour City or open another city.",
    );

    // The failed row is tinted and badged; Load is gone, Delete stays.
    const failedRow = screen.getByTestId("city-row-city-old");
    expect(failedRow).toHaveClass("city-list-row--failed");
    expect(
      within(failedRow).getByTestId("city-load-badge-city-old"),
    ).toHaveTextContent("Can't open");
    expect(
      within(failedRow).queryByRole("button", { name: "Load Harbour City" }),
    ).toBeNull();
    expect(
      within(failedRow).getByRole("button", { name: "Delete Harbour City" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Retry city list" }),
    ).toBeNull();
  });

  it("keeps New City reachable when the city list fails", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    harness.runtime.persistence.listCities = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "store" as const,
        error: {
          operation: "listCities" as const,
          code: "failed" as const,
          diagnostic: "private IndexedDB detail",
        },
      },
    }));

    render(App, { props: { runtime: harness.runtime } });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load the city list.",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("IndexedDB");
    expect(
      screen.getByRole("button", { name: "Retry city list" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "New City" })).toBeVisible();

    await fireEvent.click(screen.getByRole("button", { name: "New City" }));
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
  });

  it("refreshes the library when Cancel follows a failed Create after list failure", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          kind: "store" as const,
          error: { operation: "listCities" as const, code: "failed" as const },
        },
      })
      .mockResolvedValueOnce({
        ok: true as const,
        value: [CITY_NEW],
      });
    harness.runtime.persistence.createCity = vi.fn(async () => {
      const error = {
        kind: "store" as const,
        error: {
          operation: "createCity" as const,
          code: "failed" as const,
        },
      };
      harness.setPersistence({ error, busy: false });
      return { ok: false as const, error };
    });

    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(
      await screen.findByRole("button", { name: "New City" }),
    );
    await fireEvent.input(await screen.findByLabelText("City name"), {
      target: { value: "Failed City" },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: /^Create city\b/i }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save the new city.",
    );

    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("city-row-city-new")).toBeVisible();
  });

  it("does not show a stale mutation error when opening New City from the active panel", async () => {
    const harness = createRuntimeHarness({
      persistence: {
        activeCity: CITY_NEW,
        error: {
          kind: "store",
          error: { operation: "renameCity", code: "failed" },
        },
      },
      cities: [CITY_NEW, CITY_OLD],
    });

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    // The active panel shows the stale rename error via the shared cityError.
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not rename the city.",
    );

    await fireEvent.click(screen.getByRole("button", { name: "New City" }));
    // The New City form uses a create-specific error state, so the stale
    // rename error must not leak into it.
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not inject a late list error into the New City form", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const lateList = deferred<{
      ok: false;
      error: {
        kind: "store";
        error: { operation: "listCities"; code: "failed" };
      };
    }>();
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW, CITY_OLD] })
      .mockImplementationOnce(() => lateList.promise);

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    // Trigger a list refresh (Save Now refreshes on success), then immediately
    // open New City before the refresh resolves.
    await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
    await fireEvent.click(screen.getByRole("button", { name: "New City" }));

    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    // The late list error resolves after New City opened; it must not inject
    // "Could not load the city list" into the form.
    lateList.resolve({
      ok: false,
      error: {
        kind: "store",
        error: { operation: "listCities", code: "failed" },
      },
    });
    await tick();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores an older city-list response that resolves after a newer retry", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    const older = deferred<{
      ok: true;
      value: CitySummary[];
    }>();
    const newer = deferred<{
      ok: true;
      value: CitySummary[];
    }>();

    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          kind: "store" as const,
          error: { operation: "listCities" as const, code: "failed" as const },
        },
      })
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);

    render(App, { props: { runtime: harness.runtime } });
    const retry = await screen.findByRole("button", {
      name: "Retry city list",
    });
    await fireEvent.click(retry);
    await fireEvent.click(retry);

    newer.resolve({ ok: true, value: [CITY_NEW] });
    expect(await screen.findByTestId("city-row-city-new")).toBeVisible();

    older.resolve({ ok: true, value: [CITY_OLD] });
    await tick();
    expect(screen.getByTestId("city-row-city-new")).toBeVisible();
    expect(screen.queryByTestId("city-row-city-old")).toBeNull();
  });

  it("keeps an autosaved timestamp when an older list read completes later", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const pending = deferred<{ ok: true; value: CitySummary[] }>();
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW, CITY_OLD] })
      .mockImplementationOnce(() => pending.promise);
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await screen.findByTestId("city-row-city-new");
    await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
    // The second listCities call is the save-triggered refresh; observing it
    // guarantees the read (and its captured pre-save snapshot) is in flight.
    await waitFor(() =>
      expect(harness.runtime.persistence.listCities).toHaveBeenCalledTimes(2),
    );

    const savedAt = "2026-08-10T14:00:00.000Z";
    harness.setPersistence({ activeCity: { ...CITY_NEW, savedAt } });
    pending.resolve({ ok: true, value: [CITY_NEW, CITY_OLD] });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    await tick();
    expect(
      screen.getByTestId("city-row-city-new").querySelector("time"),
    ).toHaveAttribute("datetime", savedAt);
  });

  it("keeps Load and New City enabled while the active city has unsaved changes", async () => {
    const harness = createRuntimeHarness({
      persistence: {
        activeCity: CITY_NEW,
        dirty: true,
        playerDirty: true,
      },
      cities: [CITY_NEW, CITY_OLD],
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    expect(screen.getByRole("button", { name: "New City" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Load Harbour City" }),
    ).toBeEnabled();
    // Save Now stays available so the player can clear the dirty state.
    expect(screen.getByRole("button", { name: "Save Now" })).toBeEnabled();
  });

  it("loads another city while the active city is dirty without a separate App save", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW, dirty: true },
      cities: [CITY_NEW, CITY_OLD],
    });
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour City" }),
    );
    await waitFor(() =>
      expect(harness.runtime.persistence.load).toHaveBeenCalledWith("city-old"),
    );
    // The runtime saves the dirty city inside its own gate; the App makes no
    // save call of its own around Load.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(harness.runtime.persistence.save).not.toHaveBeenCalled();
  });

  it("refreshes the library after a failed load and keeps the destination card", async () => {
    const savedAt = "2026-08-11T09:00:00.000Z";
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW, dirty: true },
      cities: [CITY_NEW, CITY_OLD],
    });
    // Model the runtime: the dirty pre-save inside the gate advances the
    // old city's durable savedAt, then the destination restore fails. A
    // hostFailure wraps as loadFailed and never lands in persistence.error.
    harness.runtime.persistence.load = vi.fn(async () => {
      harness.setPersistence({
        activeCity: { ...CITY_NEW, savedAt },
        error: null,
      });
      return {
        ok: false as const,
        error: {
          kind: "loadFailed" as const,
          error: {
            code: "hostFailure" as const,
            diagnostic: "restore lost",
          },
        },
      };
    });
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW, CITY_OLD] })
      .mockResolvedValueOnce({
        ok: true as const,
        value: [{ ...CITY_NEW, savedAt }, CITY_OLD],
      });

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await screen.findByTestId("city-row-city-old");
    await fireEvent.click(
      screen.getByRole("button", { name: "Load Harbour City" }),
    );

    // The failed destination still issues the list read: the old city's
    // progress is durable, so its row shows the new savedAt.
    await waitFor(() =>
      expect(harness.runtime.persistence.listCities).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("city-row-city-new").querySelector("time"),
      ).toHaveAttribute("datetime", savedAt),
    );
    // The named card is what the player sees; the neutral host copy never
    // claims the save is damaged, and diagnostics stay hidden.
    const alert = await screen.findByTestId("city-load-failure");
    expect(alert).toHaveTextContent("Harbour City couldn't be opened");
    expect(alert).toHaveTextContent("The save couldn't be opened.");
    expect(alert).not.toHaveTextContent("restore lost");
    expect(screen.getByTestId("city-load-badge-city-old")).toHaveTextContent(
      "Can't open",
    );
    expect(screen.queryByText("Could not load the city list.")).toBeNull();
  });

  it("opens the healthy Continue fallback after the preferred city fails", async () => {
    writeLastPlayedCityId("city-old");
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });
    // Mixed results: the last-played city fails to open while the
    // remaining city loads normally.
    harness.runtime.persistence.load = vi.fn(async (cityId: string) => {
      if (cityId === "city-old") {
        return {
          ok: false as const,
          error: {
            kind: "loadFailed" as const,
            error: { code: "invalidSnapshot" as const },
          },
        };
      }
      harness.setPersistence({ activeCity: CITY_NEW, busy: false });
      return { ok: true as const, value: CITY_NEW };
    });
    render(App, { props: { runtime: harness.runtime } });

    // Last played was Harbour City; its failed open badges the row and the
    // card names it while Continue falls back to the remaining city.
    await fireEvent.click(
      await screen.findByRole("button", { name: /^Continue Harbour City/ }),
    );
    const alert = await screen.findByTestId("city-load-failure");
    expect(alert).toHaveTextContent("Harbour City couldn't be opened");
    expect(alert).toHaveTextContent("older version of Caelum");
    const failedRow = screen.getByTestId("city-row-city-old");
    expect(failedRow).toHaveClass("city-list-row--failed");
    expect(
      within(failedRow).getByTestId("city-load-badge-city-old"),
    ).toHaveTextContent("Can't open");
    expect(
      within(failedRow).queryByRole("button", { name: "Load Harbour City" }),
    ).toBeNull();

    // The fallback is a real open, not just an attempt: the healthy city
    // becomes active and the game shell mounts.
    await fireEvent.click(
      await screen.findByRole("button", { name: /^Continue Maple Junction/ }),
    );
    await waitFor(() =>
      expect(harness.runtime.persistence.load).toHaveBeenCalledWith("city-new"),
    );
    expect(await screen.findByTestId("game-canvas-host")).toBeVisible();
  });

  it("keeps Continue on the healthy fallback while a deleted failed city's refresh is deferred", async () => {
    writeLastPlayedCityId("city-old");
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
      },
    }));
    // The refresh after a successful delete is slow: until it lands, the
    // local list still holds the deleted city.
    const deferredList = deferred<{
      ok: true;
      value: CitySummary[];
    }>();
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW, CITY_OLD] })
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW, CITY_OLD] })
      .mockReturnValueOnce(deferredList.promise);
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(
      await screen.findByRole("button", { name: /^Continue Harbour City/ }),
    );
    await screen.findByTestId("city-load-failure");
    expect(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    ).toBeVisible();

    const del = within(screen.getByTestId("city-row-city-old")).getByRole(
      "button",
      { name: "Delete Harbour City" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(harness.runtime.persistence.deleteCity).toHaveBeenCalledWith(
        "city-old",
      ),
    );

    // The delete succeeded but its refresh is still deferred: clearing the
    // failure mark must not resurrect Harbour as the Continue target.
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^Continue Harbour City/ }),
      ).toBeNull(),
    );
    expect(screen.queryByTestId("city-row-city-old")).toBeNull();
    expect(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    ).toBeVisible();

    deferredList.resolve({ ok: true, value: [CITY_NEW] });
    await waitFor(() =>
      expect(harness.runtime.persistence.listCities).toHaveBeenCalledTimes(3),
    );
    expect(
      screen.getByRole("button", { name: /^Continue Maple Junction/ }),
    ).toBeVisible();
  });

  it("hides Continue and keeps New City, the list and Delete when every city fails", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
      },
    }));
    render(App, { props: { runtime: harness.runtime } });

    // Every open fails: the second failure owns the card; with every city
    // marked, Continue disappears while New City and the list stay
    // reachable.
    await fireEvent.click(
      await screen.findByRole("button", { name: /^Continue Maple Junction/ }),
    );
    // The card splits the name into its own ellipsized span, so the full
    // title is asserted on the alert's textContent, not a text node.
    expect(await screen.findByTestId("city-load-failure")).toHaveTextContent(
      "Maple Junction couldn't be opened",
    );
    await fireEvent.click(
      await screen.findByRole("button", { name: /^Continue Harbour City/ }),
    );
    expect(await screen.findByTestId("city-load-failure")).toHaveTextContent(
      "Harbour City couldn't be opened",
    );
    expect(screen.queryByRole("button", { name: /^Continue / })).toBeNull();
    expect(screen.getByRole("button", { name: /^New City/ })).toBeVisible();
    expect(screen.getByTestId("city-list")).toBeVisible();
    expect(screen.getByTestId("city-load-badge-city-new")).toHaveTextContent(
      "Can't open",
    );
    expect(screen.getByTestId("city-load-badge-city-old")).toHaveTextContent(
      "Can't open",
    );

    // Delete stays usable on a marked row: its success also drops the
    // session mark even though the mocked list still returns the city.
    const del = within(screen.getByTestId("city-row-city-old")).getByRole(
      "button",
      { name: "Delete Harbour City" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(harness.runtime.persistence.deleteCity).toHaveBeenCalledWith(
        "city-old",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("city-load-badge-city-old")).toBeNull(),
    );
  });

  it("replaces the named card with the action error on a failed delete and keeps the badge", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
      },
    }));
    // The runtime reports a failed mutation through persistence.error;
    // model that publish so the shared cityError derivation sees it.
    const deleteError = {
      kind: "store" as const,
      error: { operation: "deleteCity" as const, code: "failed" as const },
    };
    harness.runtime.persistence.deleteCity = vi.fn(async () => {
      harness.setPersistence({ error: deleteError, busy: false });
      return { ok: false as const, error: deleteError };
    });
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Load Harbour City" }),
    );
    await screen.findByTestId("city-load-failure");

    // A failed delete is a persistence mutation: it retires the named
    // card for the action error while the session badge stays on the row.
    const del = within(screen.getByTestId("city-row-city-old")).getByRole(
      "button",
      { name: "Delete Harbour City" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(harness.runtime.persistence.deleteCity).toHaveBeenCalledWith(
        "city-old",
      ),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not delete the city.",
    );
    expect(screen.queryByTestId("city-load-failure")).toBeNull();
    const failedRow = screen.getByTestId("city-row-city-old");
    expect(failedRow).toHaveClass("city-list-row--failed");
    expect(
      within(failedRow).getByTestId("city-load-badge-city-old"),
    ).toHaveTextContent("Can't open");
  });

  it("keeps the failed mark after another city opens, and the card stays retired", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi.fn(async (cityId: string) => {
      if (cityId === "city-old") {
        return {
          ok: false as const,
          error: {
            kind: "loadFailed" as const,
            error: { code: "invalidSnapshot" as const },
          },
        };
      }
      harness.setPersistence({ activeCity: CITY_NEW, busy: false });
      return { ok: true as const, value: CITY_NEW };
    });
    const rendered = render(App, { props: { runtime: harness.runtime } });
    try {
      await fireEvent.click(
        await screen.findByRole("button", { name: "Load Harbour City" }),
      );
      await screen.findByTestId("city-load-failure");

      await fireEvent.click(
        await screen.findByRole("button", { name: "Load Maple Junction" }),
      );
      await waitFor(() =>
        expect(harness.runtime.persistence.load).toHaveBeenCalledWith(
          "city-new",
        ),
      );
      expect(await screen.findByTestId("game-canvas-host")).toBeVisible();

      // Back in the library the failed row keeps its badge but the retired
      // card does not resurrect.
      harness.setPersistence({ activeCity: null, busy: false });
      expect(await screen.findByTestId("city-library-screen")).toBeVisible();
      expect(screen.getByTestId("city-load-badge-city-old")).toBeVisible();
      expect(screen.queryByTestId("city-load-failure")).toBeNull();
      expect(
        within(screen.getByTestId("city-row-city-old")).queryByRole("button", {
          name: "Load Harbour City",
        }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Load Maple Junction" }),
      ).toBeVisible();
    } finally {
      rendered.unmount();
    }
  });

  it("retires the card when New City opens and keeps the badge on Cancel", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
      },
    }));
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(
      await screen.findByRole("button", { name: "Load Harbour City" }),
    );
    await screen.findByTestId("city-load-failure");

    await fireEvent.click(screen.getByRole("button", { name: /^New City/ }));
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
    expect(screen.getByTestId("city-load-badge-city-old")).toBeVisible();
    expect(screen.queryByTestId("city-load-failure")).toBeNull();
  });

  it("does not badge a city for busy or pre-save load failures", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: { kind: "busy" as const },
      })
      .mockResolvedValueOnce({
        ok: false as const,
        error: { kind: "switchSaveFailed" as const },
      });
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-old");
    const loadButton = () =>
      within(screen.getByTestId("city-row-city-old")).getByRole("button", {
        name: "Load Harbour City",
      });

    await fireEvent.click(loadButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Another city action is already in progress.",
    );
    expect(screen.queryByTestId("city-load-failure")).toBeNull();
    expect(screen.queryByTestId("city-load-badge-city-old")).toBeNull();
    expect(row).not.toHaveClass("city-list-row--failed");

    // A failed pre-save keeps its own surface (the save chip); the row is
    // neither badged nor covered by the named card.
    await fireEvent.click(loadButton());
    await waitFor(() =>
      expect(harness.runtime.persistence.load).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByTestId("city-load-failure")).toBeNull();
    expect(screen.queryByTestId("city-load-badge-city-old")).toBeNull();
  });

  it("keeps the card and badge through Save Now, then clears both on delete", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
      },
    }));
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Load Harbour City" }),
    );
    await screen.findByTestId("city-load-failure");

    // Save Now is not a beginPersistenceMutation: card and badge both stay.
    await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
    await waitFor(() =>
      expect(harness.runtime.persistence.save).toHaveBeenCalled(),
    );
    expect(screen.getByTestId("city-load-failure")).toBeVisible();
    expect(screen.getByTestId("city-load-badge-city-old")).toBeVisible();

    // Delete begins a mutation (card retires) and its success drops the
    // mark; the mocked list still returns the row, so the badge must be
    // gone and Load restored.
    const del = within(screen.getByTestId("city-row-city-old")).getByRole(
      "button",
      { name: "Delete Harbour City" },
    );
    await fireEvent.click(del);
    await fireEvent.click(del);
    await waitFor(() =>
      expect(harness.runtime.persistence.deleteCity).toHaveBeenCalledWith(
        "city-old",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("city-load-failure")).toBeNull(),
    );
    const restored = screen.getByTestId("city-row-city-old");
    expect(restored).not.toHaveClass("city-list-row--failed");
    expect(
      within(restored).queryByTestId("city-load-badge-city-old"),
    ).toBeNull();
    expect(
      within(restored).getByRole("button", { name: "Load Harbour City" }),
    ).toBeVisible();
  });

  it("retires the card on rename while the failed badge survives", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
      },
    }));
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-old");
    await fireEvent.click(
      within(row).getByRole("button", { name: "Load Harbour City" }),
    );
    await screen.findByTestId("city-load-failure");

    await fireEvent.click(
      within(screen.getByTestId("city-row-city-old")).getByRole("button", {
        name: "Rename Harbour City",
      }),
    );
    const input = screen.getByTestId("city-name-city-old");
    await fireEvent.input(input, { target: { value: "Harbour East" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(harness.runtime.persistence.renameCity).toHaveBeenCalledWith(
        "city-old",
        "Harbour East",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("city-load-failure")).toBeNull(),
    );
    expect(screen.getByTestId("city-load-badge-city-old")).toBeVisible();
  });

  it("names the new city when a just-written rename's load fails", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    // The rename's trailing list refresh stays in flight: only the write
    // has resolved when the Load click lands, so the local summary must
    // already carry the new name for the failure card to use.
    const refresh = deferred<{ ok: true; value: CitySummary[] }>();
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW, CITY_OLD] })
      .mockImplementation(() => refresh.promise);
    harness.runtime.persistence.renameCity = vi.fn(
      async (_cityId: string, name: string) => ({
        ok: true as const,
        value: { ...CITY_OLD, name },
      }),
    );
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
      },
    }));
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const row = await screen.findByTestId("city-row-city-old");

    await fireEvent.click(
      within(row).getByRole("button", { name: "Rename Harbour City" }),
    );
    const input = screen.getByTestId("city-name-city-old");
    await fireEvent.input(input, { target: { value: "Harbour East" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(harness.runtime.persistence.renameCity).toHaveBeenCalledWith(
        "city-old",
        "Harbour East",
      ),
    );

    // The write patched the row even though the refresh never resolved.
    const renamedRow = screen.getByTestId("city-row-city-old");
    await waitFor(() =>
      expect(
        within(renamedRow).getByTestId("city-name-city-old"),
      ).toHaveTextContent("Harbour East"),
    );

    await fireEvent.click(
      within(renamedRow).getByRole("button", { name: "Load Harbour East" }),
    );
    const alert = await screen.findByTestId("city-load-failure");
    expect(alert).toHaveTextContent("Harbour East couldn't be opened");
    expect(alert).not.toHaveTextContent("Harbour City couldn't be opened");
  });

  it("restores the city list when Cancel returns to an active city panel", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
    });
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          kind: "store" as const,
          error: { operation: "listCities" as const, code: "failed" as const },
        },
      })
      .mockResolvedValueOnce({
        ok: true as const,
        value: [CITY_NEW, CITY_OLD],
      });

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    // The mount-time list read failed, so the active panel offers a Retry.
    expect(
      await screen.findByRole("button", { name: "Retry city list" }),
    ).toBeVisible();

    await fireEvent.click(screen.getByRole("button", { name: "New City" }));
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // Cancel re-fetches the list even with an active city, restoring the rows.
    expect(await screen.findByTestId("city-row-city-old")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Retry city list" }),
    ).toBeNull();
  });

  it("preserves a city-list error across failed Save and Retry, then refreshes after success", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
    });
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          kind: "store" as const,
          error: { operation: "listCities" as const, code: "failed" as const },
        },
      })
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW] });
    const saveError = {
      kind: "store" as const,
      error: { operation: "updateCity" as const, code: "failed" as const },
    };
    harness.runtime.persistence.save = vi.fn(async () => {
      harness.setPersistence({ error: saveError, busy: false, save: "failed" });
      return { ok: false as const, error: saveError };
    });

    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await screen.findByRole("button", {
      name: "Retry city list",
    });
    await fireEvent.click(screen.getByRole("button", { name: "Save Now" }));
    // The failed chip and the generic list error are both alert surfaces;
    // query the generic paragraph directly so the assertion stays on the
    // mapped message rather than whichever alert matches first.
    expect(document.querySelector(".city-action-error")).toHaveTextContent(
      "Could not load the city list.",
    );
    expect(
      screen.getByRole("button", { name: "Retry city list" }),
    ).toBeVisible();
    const retry = await screen.findByRole("button", { name: /^Retry$/ });
    retry.focus();
    expect(retry).toHaveFocus();
    await fireEvent.click(retry);
    expect(
      screen.getByRole("button", { name: "Retry city list" }),
    ).toBeVisible();
    harness.runtime.persistence.save = vi.fn(async () => ({
      ok: true as const,
      value: CITY_NEW,
    }));
    await fireEvent.click(retry);
    expect(await screen.findByTestId("city-row-city-new")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Retry city list" }),
    ).toBeNull();
  });

  it("starts in Select with no command panel open", () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });
    expect(screen.getByTestId("command-shelf")).toBeVisible();
    expect(screen.queryByTestId("command-panel")).toBeNull();
    expect(screen.queryByTestId("panel-inspect")).toBeNull();
    expect(screen.getByTestId("command-tool-select")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("shows contextual Inspect while Lines is open", async () => {
    const clientWidthSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(1000);
    const clientHeightSpy = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(800);
    const offsetWidthSpy = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(240);
    const offsetHeightSpy = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(160);
    try {
      let state = createTestGameState();
      state = withRoads(state, [{ x: 7, y: 7 }]);
      state = addTestBusStop(state, { x: 7, y: 7 });
      const { runtime } = createRuntimeHarness({
        state,
        ui: { ...createUiState(), selectedId: "7,7" },
      });
      render(App, { props: { runtime } });
      const inspector = screen.getByTestId("panel-inspect");
      expect(inspector).toBeVisible();
      expect(inspector).not.toHaveClass("inspection-card--hidden");
      expect(inspector.style.left).not.toBe("");
      expect(inspector.style.top).not.toBe("");
      await fireEvent.click(screen.getByTestId("command-destination-lines"));
      expect(screen.getByTestId("command-panel")).toHaveAttribute(
        "data-command-panel",
        "lines",
      );
      expect(screen.getByTestId("panel-inspect")).toBeVisible();
      await fireEvent.click(screen.getByTestId("command-destination-data"));
      expect(screen.getByTestId("command-panel")).toHaveAttribute(
        "data-command-panel",
        "data",
      );
      expect(screen.queryByTestId("panel-lines")).toBeNull();
    } finally {
      clientWidthSpy.mockRestore();
      clientHeightSpy.mockRestore();
      offsetWidthSpy.mockRestore();
      offsetHeightSpy.mockRestore();
    }
  });

  it("returns focus to the canvas after selecting a Build leaf", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-build"));
    await fireEvent.click(screen.getByTestId("command-plate-roads"));
    await fireEvent.click(screen.getByRole("button", { name: "Avenue" }));
    await tick();

    expect(screen.getByTestId("game-canvas-host")).toHaveFocus();
  });

  it("selects the open Build group's items with number shortcuts", async () => {
    const { runtime } = createRuntimeHarness({
      ui: { ...createUiState(), activeTool: "road" },
    });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-build"));
    await fireEvent.click(screen.getByTestId("command-plate-roads"));
    await fireEvent.keyDown(window, { key: "5" });

    expect(runtime.armRoundabout).toHaveBeenCalledWith("compact2x2");
  });

  it("lets an open Build group's shortcuts win over the road presets", async () => {
    const { runtime } = createRuntimeHarness({
      ui: { ...createUiState(), activeTool: "road" },
    });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-build"));
    await fireEvent.click(screen.getByTestId("command-plate-transit"));
    await fireEvent.keyDown(window, { key: "1" });

    expect(runtime.setTool).toHaveBeenCalledWith("track");
    expect(runtime.armRoad).not.toHaveBeenCalled();
    expect(runtime.setRoadPreset).not.toHaveBeenCalled();
  });

  it("ignores Build item shortcuts while a route draft is active", async () => {
    const { runtime } = createRuntimeHarness({
      ui: {
        ...createUiState(),
        activeTool: "busRoute",
        activeCommandDestination: "build",
        activeBuildGroup: "roads",
        routeDraft: createDraft("bus", 1),
      },
    });
    render(App, { props: { runtime } });

    await fireEvent.keyDown(window, { key: "4" });

    expect(runtime.armRoundabout).not.toHaveBeenCalled();
    expect(runtime.armRoad).not.toHaveBeenCalled();
  });

  it("ignores modified number keys for Build items", async () => {
    const { runtime } = createRuntimeHarness({
      ui: { ...createUiState(), activeTool: "road" },
    });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-build"));
    await fireEvent.click(screen.getByTestId("command-plate-roads"));
    await fireEvent.keyDown(window, { key: "4", metaKey: true });

    expect(runtime.armRoundabout).not.toHaveBeenCalled();
    expect(runtime.armRoad).not.toHaveBeenCalled();
  });

  it("accepts shifted number keys in an open Build group for layouts where digits require Shift", async () => {
    const { runtime } = createRuntimeHarness({
      ui: { ...createUiState(), activeTool: "road" },
    });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-build"));
    await fireEvent.click(screen.getByTestId("command-plate-roads"));
    await fireEvent.keyDown(window, { key: "5", shiftKey: true });

    expect(runtime.armRoundabout).toHaveBeenCalledWith("compact2x2");
    expect(runtime.setRoadPreset).not.toHaveBeenCalled();
  });

  it("ignores a repeated Build digit key during a live zone stroke while shifted digits still select", async () => {
    const stroke = {
      tool: "area" as const,
      area: "residential" as const,
      start: { x: 1, y: 1 },
      current: { x: 2, y: 2 },
    };
    const { runtime } = createRuntimeHarness({
      ui: {
        ...createUiState(),
        activeTool: "area",
        selectedArea: "residential",
        activeCommandDestination: "build",
        activeBuildGroup: "zones",
        drag: stroke,
      },
    });
    render(App, { props: { runtime } });

    await fireEvent.keyDown(window, { key: "1", repeat: true });

    expect(runtime.setArea).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().ui.drag).toEqual(stroke);

    await fireEvent.keyDown(window, { key: "2", shiftKey: true });
    expect(runtime.setArea).toHaveBeenCalledWith("commercial");
  });

  it("switches the painted zone with number keys while Build > Zones stays open", async () => {
    const { runtime } = createRuntimeHarness({
      ui: {
        ...createUiState(),
        activeTool: "area",
        selectedArea: "residential",
        activeCommandDestination: "build",
        activeBuildGroup: "zones",
      },
    });
    render(App, { props: { runtime } });

    // Keys 1–6 follow the Zones group's catalog order; each pick must keep
    // the dock open on Zones and re-arm painting on the new zone.
    for (const [index, area] of AREA_KINDS.entries()) {
      await fireEvent.keyDown(window, { key: String(index + 1) });
      expect(runtime.setArea).toHaveBeenLastCalledWith(area);
      const ui = runtime.getSnapshot().ui;
      expect(ui.activeTool).toBe("area");
      expect(ui.selectedArea).toBe(area);
      expect(ui.activeCommandDestination).toBe("build");
      expect(ui.activeBuildGroup).toBe("zones");
    }

    await fireEvent.click(screen.getByRole("button", { name: "Close Build" }));
    await tick();
    vi.mocked(runtime.setArea).mockClear();
    vi.mocked(runtime.setBuilding).mockClear();
    vi.mocked(runtime.setTool).mockClear();
    vi.mocked(runtime.armRoad).mockClear();
    vi.mocked(runtime.armRoundabout).mockClear();
    vi.mocked(runtime.setRoadPreset).mockClear();
    for (const key of ["1", "2", "3", "4", "5", "6"]) {
      await fireEvent.keyDown(window, { key });
    }
    expect(runtime.setArea).not.toHaveBeenCalled();
    expect(runtime.setBuilding).not.toHaveBeenCalled();
    expect(runtime.setTool).not.toHaveBeenCalled();
    expect(runtime.armRoad).not.toHaveBeenCalled();
    expect(runtime.armRoundabout).not.toHaveBeenCalled();
    expect(runtime.setRoadPreset).not.toHaveBeenCalled();
    const closedUi = runtime.getSnapshot().ui;
    expect(closedUi.selectedArea).toBe("park");
    expect(closedUi.activeCommandDestination).toBeNull();
    expect(closedUi.activeBuildGroup).toBeNull();
  });

  it("keeps number keys inert for an armed zone once Build is closed", async () => {
    const { runtime } = createRuntimeHarness({
      ui: {
        ...createUiState(),
        activeTool: "area",
        selectedArea: "residential",
      },
    });
    render(App, { props: { runtime } });

    await fireEvent.keyDown(window, { key: "2" });
    expect(runtime.setArea).not.toHaveBeenCalled();
  });

  it("returns focus to the Build trigger after Escape closes a leaf group", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    const buildButton = screen.getByTestId("command-destination-build");
    await fireEvent.click(buildButton);
    await fireEvent.click(screen.getByTestId("command-plate-roads"));
    expect(screen.getByTestId("build-back")).toBeInTheDocument();

    await fireEvent.keyDown(window, { key: "Escape" });
    await tick();

    expect(screen.queryByTestId("command-panel")).toBeNull();
    expect(buildButton).toHaveFocus();
  });

  it("returns focus to the Data shelf button after Escape closes Data", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    const dataButton = screen.getByTestId("command-destination-data");
    await fireEvent.click(dataButton);
    await fireEvent.keyDown(window, { key: "Escape" });
    await tick();

    expect(dataButton).toHaveFocus();
  });

  it("returns focus to the trips card after closing Data opened from it", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    const card = screen.getByTestId("topbar-metric-trips");
    await fireEvent.click(card);
    expect(screen.getByTestId("command-panel")).toHaveAttribute(
      "data-command-panel",
      "data",
    );
    await fireEvent.click(screen.getByRole("button", { name: "Close Data" }));
    await tick();

    expect(screen.queryByTestId("command-panel")).toBeNull();
    expect(card).toHaveFocus();
  });

  it("returns focus to the trips card after Escape closes Data opened from it", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    const card = screen.getByTestId("topbar-metric-trips");
    await fireEvent.click(card);
    await fireEvent.keyDown(window, { key: "Escape" });
    await tick();

    expect(screen.queryByTestId("command-panel")).toBeNull();
    expect(card).toHaveFocus();
  });

  it("returns focus to the Data shelf button for a later shelf-opened Data close", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("topbar-metric-trips"));
    await fireEvent.click(screen.getByRole("button", { name: "Close Data" }));
    await tick();

    const dataButton = screen.getByTestId("command-destination-data");
    await fireEvent.click(dataButton);
    await fireEvent.click(screen.getByRole("button", { name: "Close Data" }));
    await tick();

    expect(screen.queryByTestId("command-panel")).toBeNull();
    expect(dataButton).toHaveFocus();
  });

  it("returns focus to the City shelf button after closing City", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    const cityButton = screen.getByTestId("command-destination-city");
    await fireEvent.click(cityButton);
    await fireEvent.click(screen.getByRole("button", { name: "Close City" }));
    await tick();

    expect(cityButton).toHaveFocus();
  });

  it("returns focus to the Lines list when a route draft is cancelled", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    await fireEvent.click(screen.getByRole("button", { name: "New bus line" }));
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await tick();

    expect(screen.getByTestId("lines-list")).toHaveFocus();
    expect(screen.getByTestId("command-destination-lines")).not.toHaveFocus();
  });

  it("renders the floating topbar clusters with city, clock, stats and a warning chip", () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 });
    state = addTestBusRoute(state, ["stop-001"]);
    state = withTracks(state, pointsOnRow(2, 7, 15));
    state = addTestMetroStation(state, { x: 7, y: 2 });
    state = addTestMetroStation(state, { x: 15, y: 2 });
    state = addTestMetroLine(state, ["station-001", "station-002"]);
    state = assignTestVehicle(state, "bus", "route-001");
    state = assignTestVehicle(state, "metro", "metro-001");
    state = {
      ...state,
      paused: false,
      metrics: { ...state.metrics, lateTrips: 4, unservedTrips: 2 },
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          serviceMetrics: createTestServiceMetrics({
            assignedFleet: 1,
            requiredFleet: 1,
            dailyOperatingCost: 400,
            nominalHeadwaySeconds: 600,
          }),
        })),
        metroLines: state.transit.metroLines.map((line) => ({
          ...line,
          serviceMetrics: createTestServiceMetrics({
            assignedFleet: 1,
            requiredFleet: 1,
            dailyOperatingCost: 2_500,
            nominalHeadwaySeconds: 600,
          }),
        })),
      },
    };
    const { runtime } = createRuntimeHarness({ state });
    render(App, { props: { runtime } });

    const topbar = screen.getByTestId("topbar");
    const clusters = topbar.querySelectorAll(".topbar-cluster");
    expect(clusters).toHaveLength(3);
    expect(
      topbar.querySelectorAll(".topbar-cluster--stats .metrics-card"),
    ).toHaveLength(4);

    const cityName = screen.getByTestId("topbar-city-name");
    expect(cityName).toHaveTextContent("Harbour City");
    expect(cityName).toHaveAttribute("title", "Harbour City");
    // The fixture clock runs, so the calm saved state reads Autosaved.
    expect(screen.getByTestId("topbar-save-status")).toHaveTextContent(
      "Autosaved",
    );

    const pauseButton = screen.getByRole("button", { name: "Pause" });
    expect(pauseButton).toBeVisible();
    expect(pauseButton).toHaveAttribute("aria-label", "Pause");
    expect(pauseButton).toHaveAttribute("title", "Pause (Space / P)");
    expect(pauseButton).toHaveAttribute("aria-keyshortcuts", "Space P");
    expect(pauseButton).not.toHaveAttribute("aria-pressed");
    expect(screen.getByText("Time")).toBeVisible();
    expect(screen.getByRole("button", { name: "1x" })).toBeVisible();
    expect(screen.getByRole("button", { name: "2x" })).toBeVisible();
    expect(screen.getByRole("button", { name: "4x" })).toBeVisible();

    expect(screen.getByText("Money")).toBeVisible();
    expect(
      within(screen.getByTestId("topbar-metric-money")).getByText("$120,000"),
    ).toBeVisible();
    expect(screen.getByText("Daily cost $2,900")).toBeVisible();
    expect(screen.getByText("Daily cost $2,900")).toHaveAttribute(
      "title",
      "Daily cost $2,900",
    );
    expect(screen.getByText("Population")).toBeVisible();
    expect(screen.getByText("Avg Wait")).toBeVisible();
    expect(screen.getByTestId("topbar-metric-trips")).toHaveTextContent(
      "2 unserved",
    );
    expect(screen.getByTestId("topbar-metric-trips")).toHaveTextContent(
      "4 late",
    );
    expect(
      topbar.querySelector(".readout-label") !== null &&
        [...topbar.querySelectorAll(".readout-label")].some(
          (label) => label.textContent === "Network",
        ),
    ).toBe(false);
    expect(screen.queryByText("Live")).toBeNull();
    expect(screen.queryByText("Hold")).toBeNull();
  });

  it("replaces the money card with the Creative sparkle and no money text", () => {
    const base = createTestGameState();
    const state = {
      ...base,
      rules: { ...base.rules, economyPreset: "creative" as const },
      lastClosedDay: {
        day: 0,
        fares: 5_400,
        runningCosts: 800,
        trips: 0,
        transitTrips: 0,
      },
    };
    const { runtime } = createRuntimeHarness({ state });
    render(App, { props: { runtime } });

    const card = screen.getByTestId("topbar-metric-money");
    expect(card).toHaveTextContent("Creative");
    expect(card).toHaveTextContent("building is free");
    // No currency, money label, or amounts in visible or accessible text.
    expect(card.textContent).not.toMatch(/\$|Money|120,000|4,600/);
    expect(card.querySelector(".metrics-card__icon--creative")).not.toBeNull();
    expect(screen.queryByText("Money")).toBeNull();
  });

  it("keeps the paused action label free of a conflicting pressed state", () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    const resumeButton = screen.getByRole("button", { name: "Resume" });
    expect(resumeButton).toHaveAttribute("data-paused", "true");
    expect(resumeButton).toHaveAttribute("title", "Resume (Space / P)");
    expect(resumeButton).toHaveAttribute("aria-keyshortcuts", "Space P");
    expect(resumeButton).not.toHaveAttribute("aria-pressed");
  });

  it("shares status with CityPanel through dirty and failure states", async () => {
    const { runtime, setPersistence } = createRuntimeHarness();
    render(App, { props: { runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    const status = () => screen.getByTestId("topbar-save-status");
    const cityStatus = () => screen.getByTestId("city-save-status");
    expect(status().textContent?.trim()).toBe(cityStatus().textContent?.trim());
    setPersistence({ dirty: true, playerDirty: true });
    expect(status()).toHaveAttribute("data-state", "dirty");
    expect(status()).toHaveTextContent("Unsaved changes");
    expect(cityStatus()).toHaveAttribute("data-state", "dirty");
    expect(cityStatus()).toHaveTextContent("Unsaved changes");
    // Transient Saving is covered by the held real-store save test above;
    // a mock-injected save state would never catch a save that fails to
    // publish it.
    setPersistence({ busy: true, save: "idle" });
    expect(status()).toHaveTextContent("Unsaved changes");
    expect(cityStatus()).toHaveTextContent("Unsaved changes");
    setPersistence({ busy: false, save: "failed" });
    expect(status()).toHaveAttribute("data-state", "failed");
    expect(cityStatus()).toHaveAttribute("data-state", "failed");
    expect(status()).toHaveAttribute("role", "alert");
    expect(cityStatus()).not.toHaveAttribute("role");
    expect(status()).toHaveTextContent("Couldn't save");
    expect(cityStatus()).toHaveTextContent("Couldn't save");
    expect(
      within(status()).getByRole("button", { name: "Retry" }),
    ).toBeEnabled();
    expect(screen.getAllByRole("button", { name: /^Retry$/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Save Now" })).toBeEnabled();
    setPersistence({ busy: true });
    expect(
      within(status()).getByRole("button", { name: "Retry" }),
    ).toBeDisabled();
  });

  it("shows the decorative save check only in the saved state", () => {
    const { runtime, setPersistence } = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
    });
    render(App, { props: { runtime } });
    const status = () => screen.getByTestId("topbar-save-status");
    const check = () => status().querySelector(".topbar-save-check");

    expect(status()).toHaveAttribute("data-state", "saved");
    const icon = check();
    expect(icon).not.toBeNull();
    expect(icon?.tagName).toBe("svg");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).toHaveAttribute("focusable", "false");

    setPersistence({ save: "saving" });
    expect(status()).toHaveAttribute("data-state", "saving");
    expect(check()).toBeNull();

    setPersistence({ save: "failed" });
    expect(status()).toHaveAttribute("data-state", "failed");
    expect(check()).toBeNull();
    // The failed chip still composes label, separator and Retry exactly;
    // ordinary spaces keep textContent readable while the flex gap gives
    // symmetric spacing around the dot (a non-breaking space would not
    // collapse and would widen only the left side).
    expect(status().textContent).toBe("Couldn't save · Retry");

    setPersistence({ save: "idle", dirty: true, playerDirty: true });
    expect(status()).toHaveAttribute("data-state", "dirty");
    expect(check()).toBeNull();

    // An unparseable savedAt projects the no-saved-state fallback — still
    // no check.
    setPersistence({
      save: "idle",
      dirty: false,
      playerDirty: false,
      activeCity: { ...CITY_NEW, savedAt: "not-a-date" },
    });
    expect(status()).toHaveAttribute("data-state", "none");
    expect(status()).toHaveTextContent("Not saved");
    expect(check()).toBeNull();
  });

  it("prevents browser unload only for unsaved player edits and removes the listener on unmount", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(store, record(CITY_NEW));
    let current = createRustSnapshot({ paused: false });
    const backend = {
      ...previewBackendStubs(),
      async presentation() {
        return createPresentationUpdate(current);
      },
      async snapshotForSave() {
        return { ok: true as const, snapshot: current };
      },
      async dispatch() {
        current = { ...current, budget: 90_000 };
        return {
          update: createPresentationUpdate(current, true),
          applied: true,
          rejection: null,
        };
      },
      async tick(deltaSeconds: number) {
        const before = current;
        current =
          current.paused || current.speed === 0
            ? current
            : {
                ...current,
                time: current.time + deltaSeconds * current.speed,
              };
        return {
          update: createPresentationUpdate(current, false),
          applied: current !== before,
          rejection: null,
        };
      },
      async reset() {
        return {
          ok: true as const,
          update: createPresentationUpdate(current),
        };
      },
    };
    const runtime = await createGameRuntime({
      backend,
      createHost: createFakeGameHost,
      saveStore: store,
      initialCity: CITY_NEW,
      now: () => "2026-08-10T14:00:00.000Z",
    });
    const component = render(App, { props: { runtime } });
    const unload = (): Event => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event;
    };
    try {
      for (let i = 0; i < 20; i++) await Promise.resolve();

      // Clock/tick progress is durable dirt only: autosave covers it, so
      // the browser prompt stays quiet.
      await runtime.tick(1);
      expect(runtime.getSnapshot().persistence).toMatchObject({
        dirty: true,
        playerDirty: false,
      });
      expect(unload().defaultPrevented).toBe(false);

      // A failed autosave of clock-only progress still never prompts: only
      // player edits guard the tab close (design §2). The failed state
      // stays visible on the chip instead.
      failures.failNext("updateCity", "failed");
      await expect(runtime.persistence.save()).resolves.toMatchObject({
        ok: false,
      });
      expect(runtime.getSnapshot().persistence).toMatchObject({
        dirty: true,
        playerDirty: false,
        save: "failed",
      });
      expect(unload().defaultPrevented).toBe(false);

      // An unsaved player edit prompts even while that failure is live.
      await runtime.debugSetBudget(90_000);
      expect(runtime.getSnapshot().persistence).toMatchObject({
        dirty: true,
        playerDirty: true,
      });
      expect(unload().defaultPrevented).toBe(true);

      // A successful retry clears both flags and the failure state, so the
      // prompt lifts.
      await expect(runtime.persistence.save()).resolves.toMatchObject({
        ok: true,
      });
      expect(runtime.getSnapshot().persistence).toMatchObject({
        dirty: false,
        playerDirty: false,
      });
      expect(unload().defaultPrevented).toBe(false);

      // Re-dirty so a leaked listener would still prompt: unmount must
      // remove it even while player edits are pending.
      await runtime.debugSetBudget(80_000);
      expect(unload().defaultPrevented).toBe(true);
    } finally {
      component.unmount();
    }
    expect(unload().defaultPrevented).toBe(false);
  });

  it("unlistens when native registration resolves after unmount", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {},
      configurable: true,
    });
    const registration = deferred<() => void>();
    const unlisten = vi.fn();
    nativeWindow.onCloseRequested.mockReturnValueOnce(registration.promise);
    try {
      const { runtime } = createRuntimeHarness();
      const component = render(App, { props: { runtime } });
      component.unmount();
      registration.resolve(unlisten);
      await tick();
      expect(unlisten).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });

  it("unlistens on shell error after native registration", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {},
      configurable: true,
    });
    const unlisten = vi.fn();
    nativeWindow.onCloseRequested.mockResolvedValueOnce(unlisten);
    try {
      const { runtime } = createRuntimeHarness();
      const component = render(App, { props: { runtime } });
      await tick();
      await component.rerender({ runtime, error: "GPU lost" });
      expect(unlisten).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });

  it("blocks first failed or busy native close and invalidates stale escape after a save or city switch", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {},
      configurable: true,
    });
    nativeWindow.onCloseRequested.mockResolvedValue(() => {});
    try {
      const harness = createRuntimeHarness({ persistence: { dirty: true } });
      harness.runtime.persistence.save = vi.fn(async () => ({
        ok: false as const,
        error: { kind: "busy" as const },
      }));
      render(App, { props: { runtime: harness.runtime } });
      const handler = nativeWindow.onCloseRequested.mock.lastCall?.[0];
      expect(handler).toBeDefined();
      const close = async () => {
        const event = { preventDefault: vi.fn() };
        await handler(event);
        return event.preventDefault.mock.calls.length;
      };
      expect(await close()).toBe(1);
      expect(await close()).toBe(0);
      expect(await close()).toBe(1);
      harness.setPersistence({ activeCity: { ...CITY_NEW }, dirty: true });
      expect(await close()).toBe(1);
      harness.setPersistence({
        activeCity: { ...CITY_NEW, savedAt: "2026-08-10T14:00:00.000Z" },
        dirty: true,
      });
      expect(await close()).toBe(1);
      harness.setPersistence({ busy: true });
      expect(await close()).toBe(0);
      expect(await close()).toBe(1);
      harness.setPersistence({ dirty: false, busy: false });
      expect(await close()).toBe(0);
    } finally {
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });

  it("saves before allowing a dirty native close", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {},
      configurable: true,
    });
    nativeWindow.onCloseRequested.mockResolvedValueOnce(() => {});
    try {
      const harness = createRuntimeHarness({ persistence: { dirty: true } });
      render(App, { props: { runtime: harness.runtime } });
      const handler = nativeWindow.onCloseRequested.mock.lastCall?.[0];
      const event = { preventDefault: vi.fn() };
      await handler(event);
      expect(harness.runtime.persistence.save).toHaveBeenCalledOnce();
      expect(event.preventDefault).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });

  it("warns without killing the shell when native close registration fails", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {},
      configurable: true,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    nativeWindow.onCloseRequested.mockRejectedValueOnce(
      new Error("listener denied"),
    );
    try {
      const { runtime } = createRuntimeHarness();
      render(App, { props: { runtime } });
      await tick();
      await Promise.resolve();
      expect(warn).toHaveBeenCalledWith(
        "Could not protect unsaved changes on close.",
        expect.any(Error),
      );
      expect(runtime.dispose).not.toHaveBeenCalled();
      expect(screen.queryByText(/Shell Error:/)).toBeNull();
      expect(screen.getByTestId("topbar")).toBeVisible();
    } finally {
      warn.mockRestore();
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });

  it("always shows both trip counts and warns only on nonzero ones", () => {
    const lateOnly = createTestGameState();
    lateOnly.metrics = { ...lateOnly.metrics, lateTrips: 3 };
    const { runtime } = createRuntimeHarness({ state: lateOnly });
    render(App, { props: { runtime } });

    const trips = screen.getByTestId("topbar-metric-trips");
    const unserved = within(trips).getByText("0 unserved");
    const late = within(trips).getByText("3 late");
    expect(unserved).not.toHaveClass("is-warning");
    expect(late).toHaveClass("is-warning");
    // Tooltips carry the full visible text, not just the bare number, so a
    // truncated readout still reveals its label on hover.
    expect(unserved).toHaveAttribute("title", "0 unserved");
    expect(late).toHaveAttribute("title", "3 late");
  });

  it("opens Data from the trips card and a second click leaves it open", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    const card = screen.getByTestId("topbar-metric-trips");
    expect(card.tagName).toBe("BUTTON");
    expect(card).toHaveAttribute("aria-expanded", "false");
    expect(card).toHaveAttribute("aria-controls", "command-panel-data");
    expect(card).toHaveTextContent("Open Data");

    await fireEvent.click(card);
    expect(runtime.setCommandDestination).toHaveBeenCalledTimes(1);
    expect(runtime.setCommandDestination).toHaveBeenCalledWith("data");
    expect(screen.getByTestId("command-panel")).toHaveAttribute(
      "data-command-panel",
      "data",
    );
    expect(card).toHaveAttribute("aria-expanded", "true");
    // While open the card no longer advertises an "Open Data" action the
    // click cannot perform (it only ever opens, never toggles closed).
    expect(card).toHaveTextContent("Data panel open");
    expect(card.textContent).not.toContain("Open Data");

    await fireEvent.click(card);
    expect(runtime.setCommandDestination).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("command-panel")).toHaveAttribute(
      "data-command-panel",
      "data",
    );
    expect(card).toHaveAttribute("aria-expanded", "true");
    expect(runtime.getSnapshot().ui.activeOverlay).toBeNull();
  });

  it("forwards the trips card while drafting and points at the shared gate", async () => {
    const { runtime } = createRuntimeHarness({
      ui: {
        ...createUiState(),
        activeTool: "busRoute",
        activeCommandDestination: "lines",
        routeDraft: createDraft("bus", 1),
      },
    });
    render(App, { props: { runtime } });

    const card = screen.getByTestId("topbar-metric-trips");
    expect(card).toHaveAttribute("aria-disabled", "true");
    expect(card).toHaveAttribute("aria-describedby", "route-draft-shelf-gate");
    expect(card).not.toHaveAttribute("disabled");
    expect(document.querySelectorAll("#route-draft-shelf-gate")).toHaveLength(
      1,
    );

    await fireEvent.click(card);
    expect(runtime.setCommandDestination).toHaveBeenCalledWith("data");
    expect(screen.getByTestId("route-draft-blocked-notice")).toHaveTextContent(
      "Save or cancel this line before changing commands",
    );
    expect(screen.getByTestId("command-panel")).toHaveAttribute(
      "data-command-panel",
      "lines",
    );
  });

  it("pins the HUD band constants on the shell for CSS and camera to share", () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    const shell = screen.getByTestId("game-shell");
    expect(shell.style.getPropertyValue("--hud-top")).toBe(
      `${HUD_INSET.top}px`,
    );
    expect(shell.style.getPropertyValue("--hud-bottom")).toBe(
      `${HUD_INSET.bottom}px`,
    );
  });

  it("invokes contextual Inspect reassignment controls", async () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 }, "busTerminal");
    const stopId = state.transit.stops[0].id;
    state = addTestBusRoute(state, [stopId]);
    const { runtime } = createRuntimeHarness({
      state,
      ui: {
        ...createUiState(),
        selectedId: "7,7",
        selectedNodeKind: "stop",
      },
    });
    render(App, { props: { runtime } });

    const move = screen.getByRole("button", {
      name: "Move Bus 1 to Platform B",
    });
    await fireEvent.click(move);

    expect(runtime.assignRouteToPlatform).toHaveBeenCalledWith(
      stopId,
      "route-001",
      `${stopId}-p1`,
    );
  });

  it("sets a bus target headway and deploys a fleet from the Lines panel", async () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 }, "busTerminal");
    const stopId = state.transit.stops[0].id;
    state = addTestBusRoute(state, [stopId]);
    // The budget covers the Rust quote so the Deploy gate stays open; the
    // unaffordable case has its own Lines-card test.
    state = {
      ...state,
      budget: 200_000,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          targetHeadwaySeconds: 360,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            requiredFleet: 3,
            estimatedDeploymentCost: 150_000,
          }),
        })),
      },
    };
    const { runtime } = createRuntimeHarness({ state });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    const decrease = screen.getByTestId("route-headway-decrease-route-001");
    const increase = screen.getByTestId("route-headway-increase-route-001");
    // Off-ladder 360 sim s target steps down to the nearest 300 s preset.
    await fireEvent.click(decrease);
    expect(runtime.setServiceTargetHeadway).toHaveBeenCalledWith(
      "route-001",
      300,
    );
    // And up to the next strictly higher preset.
    await fireEvent.click(increase);
    expect(runtime.setServiceTargetHeadway).toHaveBeenLastCalledWith(
      "route-001",
      600,
    );
    await fireEvent.click(screen.getByRole("button", { name: "Deploy fleet" }));
    expect(runtime.deployInitialFleet).toHaveBeenCalledWith("route-001");
  });

  it("adds a service vehicle from the Rust-priced Lines offer", async () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 }, "busTerminal");
    const stopId = state.transit.stops[0].id;
    state = addTestBusRoute(state, [stopId]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          vehicleIds: ["vehicle-001", "vehicle-002"],
          targetHeadwaySeconds: 360,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            assignedFleet: 2,
            requiredFleet: 4,
            nextVehicleCost: 12_500,
            nominalHeadwaySeconds: 450,
          }),
        })),
      },
    };
    const { runtime } = createRuntimeHarness({ state });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    await fireEvent.click(
      screen.getByRole("button", {
        name: "Add bus on Bus 1 · $12,500",
      }),
    );

    expect(runtime.addServiceVehicle).toHaveBeenCalledTimes(1);
    expect(runtime.addServiceVehicle).toHaveBeenCalledWith("route-001");
  });

  it("retires a service vehicle from the Rust-offered Lines control", async () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 }, "busTerminal");
    const stopId = state.transit.stops[0].id;
    state = addTestBusRoute(state, [stopId]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          vehicleIds: ["vehicle-001", "vehicle-002"],
          targetHeadwaySeconds: 360,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            assignedFleet: 2,
            requiredFleet: 4,
            nextVehicleCost: 12_500,
            nominalHeadwaySeconds: 450,
            canRetireVehicle: true,
          }),
        })),
      },
    };
    const { runtime } = createRuntimeHarness({ state });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    await fireEvent.click(
      screen.getByRole("button", {
        name: "Retire bus on Bus 1 · no refund",
      }),
    );

    expect(runtime.retireServiceVehicle).toHaveBeenCalledTimes(1);
    expect(runtime.retireServiceVehicle).toHaveBeenCalledWith("route-001");
  });

  it("keeps the per-route fleet guard across a Lines close and reopen", async () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 }, "busTerminal");
    const stopId = state.transit.stops[0].id;
    state = addTestBusRoute(state, [stopId]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          vehicleIds: ["vehicle-001", "vehicle-002"],
          targetHeadwaySeconds: 360,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            assignedFleet: 2,
            requiredFleet: 4,
            nextVehicleCost: 12_500,
            nominalHeadwaySeconds: 450,
            canRetireVehicle: true,
          }),
        })),
      },
    };
    const { runtime } = createRuntimeHarness({ state });
    let releaseAdd!: () => void;
    const inFlight = new Promise<RuntimeSnapshot>((resolve) => {
      releaseAdd = () => resolve(runtime.getSnapshot());
    });
    vi.mocked(runtime.addServiceVehicle).mockImplementationOnce(() => inFlight);
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    const add = screen.getByTestId("route-add-vehicle-route-001");
    const retire = screen.getByTestId("route-retire-vehicle-route-001");
    await fireEvent.click(add);
    expect(runtime.addServiceVehicle).toHaveBeenCalledTimes(1);
    expect(add).toBeDisabled();
    expect(retire).toBeDisabled();

    // Closing Lines unmounts the panel; the shell-held latch must survive so
    // a reopened panel cannot queue a duplicate command for the same route.
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    expect(screen.queryByTestId("panel-lines")).toBeNull();
    await fireEvent.click(screen.getByTestId("command-destination-lines"));

    const reopenedAdd = screen.getByTestId("route-add-vehicle-route-001");
    const reopenedRetire = screen.getByTestId("route-retire-vehicle-route-001");
    expect(reopenedAdd).toBeDisabled();
    expect(reopenedRetire).toBeDisabled();
    await fireEvent.click(reopenedAdd);
    await fireEvent.click(reopenedRetire);
    expect(runtime.addServiceVehicle).toHaveBeenCalledTimes(1);
    expect(runtime.retireServiceVehicle).not.toHaveBeenCalled();

    // Settling the route's own command re-enables its controls.
    releaseAdd();
    await waitFor(() => expect(reopenedAdd).toBeEnabled());
    await waitFor(() => expect(reopenedRetire).toBeEnabled());
    await fireEvent.click(reopenedAdd);
    expect(runtime.addServiceVehicle).toHaveBeenCalledTimes(2);
  });

  it("shares one per-line latch between Set Target and Deploy", async () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 }, "busTerminal");
    const stopId = state.transit.stops[0].id;
    state = addTestBusRoute(state, [stopId]);
    // Affordable quote: the latch, not the budget gate, must hold Deploy.
    state = {
      ...state,
      budget: 200_000,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          targetHeadwaySeconds: 360,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            requiredFleet: 3,
            estimatedDeploymentCost: 150_000,
          }),
        })),
      },
    };
    const { runtime } = createRuntimeHarness({ state });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    const increase = screen.getByTestId("route-headway-increase-route-001");
    const decrease = screen.getByTestId("route-headway-decrease-route-001");
    const deploy = screen.getByRole("button", {
      name: "Deploy fleet",
    });

    // A pending target change must hold Deploy: no dispatch against a
    // stale quote while the line's command is in flight.
    let releaseTarget: () => void = () => {};
    vi.mocked(runtime.setServiceTargetHeadway).mockImplementationOnce(
      () =>
        new Promise<RuntimeSnapshot>((resolve) => {
          releaseTarget = () => resolve(runtime.getSnapshot());
        }),
    );
    await fireEvent.click(increase);
    expect(runtime.setServiceTargetHeadway).toHaveBeenCalledTimes(1);
    expect(deploy).toBeDisabled();
    await fireEvent.click(deploy);
    expect(runtime.deployInitialFleet).not.toHaveBeenCalled();
    releaseTarget();
    await waitFor(() => expect(deploy).toBeEnabled());

    // And a pending Deploy must hold the target stepper: no stepping a
    // moving target while the deployment quote is being authorized.
    let releaseDeploy: () => void = () => {};
    vi.mocked(runtime.deployInitialFleet).mockImplementationOnce(
      () =>
        new Promise<RuntimeSnapshot>((resolve) => {
          releaseDeploy = () => resolve(runtime.getSnapshot());
        }),
    );
    await fireEvent.click(deploy);
    expect(runtime.deployInitialFleet).toHaveBeenCalledTimes(1);
    expect(increase).toBeDisabled();
    expect(decrease).toBeDisabled();
    await fireEvent.click(increase);
    await fireEvent.click(decrease);
    expect(runtime.setServiceTargetHeadway).toHaveBeenCalledTimes(1);
    releaseDeploy();
    await waitFor(() => expect(deploy).toBeEnabled());
    expect(increase).toBeEnabled();
  });

  it("round-trips a wait location to the inspector and back to service controls", async () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 }, "busTerminal");
    const stopId = state.transit.stops[0].id;
    state = addTestBusRoute(state, [stopId]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          vehicleIds: ["vehicle-001"],
          targetHeadwaySeconds: 360,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            assignedFleet: 1,
            requiredFleet: 3,
            nominalHeadwaySeconds: 450,
            waitingAtRiskCount: 2,
            longestWaitSeconds: 192,
          }),
        })),
      },
      waitingLocations: [
        {
          lineId: "route-001",
          platformId: `${stopId}-p0`,
          waitingCount: 3,
          atRiskCount: 2,
          longestWaitSeconds: 192,
        },
      ],
    };
    const { runtime } = createRuntimeHarness({
      state,
      ui: { ...createUiState(), selectedRouteId: "route-001" },
    });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    expect(screen.getByTestId("panel-lines")).toBeVisible();

    // Following the wait-location row opens the inspector on that stop with
    // the line still selected.
    await fireEvent.click(
      screen.getByTestId(`route-wait-location-route-001-${stopId}`),
    );
    const focused = runtime.getSnapshot().ui;
    expect(focused.activeTool).toBe("inspect");
    expect(focused.activeCommandDestination).toBe("lines");
    expect(focused.selectedId).toBe("7,7");
    expect(focused.selectedNodeKind).toBe("stop");
    expect(focused.selectedRouteId).toBe("route-001");
    expect(focused.routeDraft).toBeNull();
    expect(screen.getByTestId("panel-inspect")).toBeInTheDocument();
    expect(screen.getByTestId("panel-lines")).toBeVisible();
    expect(runtime.focusWaitLocation).toHaveBeenCalledWith("route-001", stopId);

    // Activating the serving-line chip returns to Lines on the SAME route,
    // with no draft and the same stop still selected.
    await fireEvent.click(
      screen.getByRole("button", {
        name: "Open service controls for Bus 1",
      }),
    );
    const returned = runtime.getSnapshot().ui;
    expect(returned.activeCommandDestination).toBe("lines");
    expect(returned.selectedRouteId).toBe("route-001");
    expect(returned.routeDraft).toBeNull();
    expect(returned.selectedId).toBe("7,7");
    expect(screen.getByTestId("panel-lines")).toBeVisible();
    expect(screen.getByTestId("panel-inspect")).toBeInTheDocument();
    expect(runtime.openServiceControls).toHaveBeenCalledWith("route-001");

    // Closing Lines returns to the same stop inspector.
    await fireEvent.click(screen.getByRole("button", { name: "Close Lines" }));
    expect(screen.getByTestId("panel-inspect")).toBeInTheDocument();
    expect(runtime.getSnapshot().ui.selectedId).toBe("7,7");
  });

  it("sets a Metro target headway and deploys a fleet from the Lines panel", async () => {
    let state = createTestGameState();
    state = withTracks(state, pointsOnRow(2, 7, 15));
    state = addTestMetroStation(state, { x: 7, y: 2 });
    state = addTestMetroStation(state, { x: 15, y: 2 });
    state = addTestMetroLine(state, ["station-001", "station-002"]);
    // Fund the Rust quote so the budget gate stays open on this path.
    state = {
      ...state,
      budget: 300_000,
      transit: {
        ...state.transit,
        metroLines: state.transit.metroLines.map((line) => ({
          ...line,
          targetHeadwaySeconds: 300,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            requiredFleet: 2,
            estimatedDeploymentCost: 240_000,
          }),
        })),
      },
    };
    const { runtime } = createRuntimeHarness({ state });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    expect(screen.getByTestId("route-status-metro-001")).toHaveTextContent(
      "No fleet",
    );
    expect(screen.getByTestId("route-service-metro-001")).toHaveTextContent(
      "2 trains",
    );
    expect(
      screen.getByRole("button", {
        name: "Deploy fleet",
      }),
    ).toBeVisible();

    // The on-ladder 300 sim s target (5 game hours) steps down to 200.
    await fireEvent.click(
      screen.getByTestId("route-headway-decrease-metro-001"),
    );
    expect(runtime.setServiceTargetHeadway).toHaveBeenCalledWith(
      "metro-001",
      200,
    );
    await fireEvent.click(
      screen.getByRole("button", {
        name: "Deploy fleet",
      }),
    );
    expect(runtime.deployInitialFleet).toHaveBeenCalledWith("metro-001");
  });

  it("shows paused zero-fleet bus setup controls without enabling Deploy", async () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 }, "busTerminal");
    const stopId = state.transit.stops[0].id;
    state = addTestBusRoute(state, [stopId]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          active: false,
          targetHeadwaySeconds: 360,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            requiredFleet: 3,
          }),
        })),
      },
    };
    const { runtime } = createRuntimeHarness({ state });
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    expect(screen.getByTestId("route-status-route-001")).toHaveTextContent(
      "Paused",
    );
    const service = screen.getByTestId("route-service-route-001");
    expect(service).toHaveTextContent("Target");
    expect(service).toHaveTextContent("Recommended");
    expect(screen.queryByTestId("route-deploy-route-001")).toBeNull();
  });

  it("keeps the sr-only shelf gate as the only draft gate and nonempty before any attempt", () => {
    const { runtime } = createRuntimeHarness({
      ui: {
        ...createUiState(),
        activeTool: "busRoute",
        activeCommandDestination: "lines",
        routeDraft: createDraft("bus", 1),
      },
    });
    render(App, { props: { runtime } });

    const gates = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid^="route-draft-"][data-testid$="gate"]',
      ),
    );
    expect(gates.map((gate) => gate.id)).toEqual(["route-draft-shelf-gate"]);
    expect(gates[0]!.textContent?.trim().length).toBeGreaterThan(0);
    // The stage notice is mounted but silent before any blocked attempt.
    const stageNotice = screen.getByTestId("route-draft-blocked-notice");
    expect(stageNotice).toHaveAttribute("role", "status");
    expect(stageNotice).toHaveAttribute("aria-live", "polite");
    expect(stageNotice).toHaveTextContent("");
    const lines = screen.getByTestId("command-destination-lines");
    expect(lines).not.toHaveAttribute("aria-describedby");
    for (const control of screen
      .getByTestId("command-shelf")
      .querySelectorAll("button")) {
      if (control === lines) continue;
      expect(control).toHaveAttribute(
        "aria-describedby",
        "route-draft-shelf-gate",
      );
    }
  });

  it("titles the dock header from the draft and shows the mode badge", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    expect(
      within(screen.getByTestId("command-panel")).getByRole("heading", {
        name: "Lines",
      }),
    ).toBeVisible();
    // The ordinary Lines dock supplies neither draft snippet: no empty
    // padded footer, no badge.
    expect(document.querySelector(".command-panel__footer")).toBeNull();
    expect(screen.queryByTestId("route-draft-badge")).toBeNull();

    await fireEvent.click(screen.getByRole("button", { name: "New bus line" }));
    const panel = screen.getByTestId("command-panel");
    expect(
      within(panel).getByRole("heading", { name: "New bus line" }),
    ).toBeVisible();
    expect(screen.getByTestId("route-draft-badge")).toHaveTextContent("Bus");
    expect(within(panel).getByTestId("route-editor-footer")).toBeVisible();
    // The body keeps only the editor; the old visible gate sentence is gone.
    expect(screen.queryByTestId("route-draft-panel-gate")).toBeNull();
    expect(runtime.setTool).toHaveBeenCalledWith("busRoute");

    // Cancelling returns the dock to the plain Lines list: the snippets go
    // away with the draft, so the footer disappears entirely.
    await fireEvent.click(
      within(within(panel).getByTestId("route-editor-footer")).getByRole(
        "button",
        { name: "Cancel" },
      ),
    );
    expect(document.querySelector(".command-panel__footer")).toBeNull();
    expect(screen.queryByTestId("route-draft-badge")).toBeNull();
  });

  it("badges an edited draft with the route's own name chip", () => {
    let state = createTestGameState();
    state = withRoads(state, [{ x: 7, y: 7 }]);
    state = addTestBusStop(state, { x: 7, y: 7 }, "busTerminal");
    const stopId = state.transit.stops[0].id;
    state = addTestBusRoute(state, [stopId]);
    const routeId = state.transit.routes[0].id;
    const { runtime } = createRuntimeHarness({
      state,
      ui: {
        ...createUiState(),
        activeTool: "busRoute",
        activeCommandDestination: "lines",
        routeDraft: editDraft(
          {
            routeId,
            expectedRevision: 0,
            mode: "bus",
            pattern: "loop",
            waypointIds: [stopId],
          },
          1,
        ),
      },
    });
    render(App, { props: { runtime } });

    expect(
      within(screen.getByTestId("command-panel")).getByRole("heading", {
        name: "Edit Bus 1",
      }),
    ).toBeVisible();
    const badge = screen.getByTestId("route-draft-badge");
    expect(badge).toHaveTextContent("Bus 1");
    expect(badge).toHaveAttribute("title", "Bus 1");
    expect(badge.getAttribute("style")).toContain(
      state.transit.routes[0].color,
    );
  });

  it("shows the stage blocked notice only after an attempt and clears it on allowed close", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    await fireEvent.click(screen.getByRole("button", { name: "New bus line" }));

    const stageNotice = screen.getByTestId("route-draft-blocked-notice");
    expect(stageNotice).toHaveTextContent("");
    expect(screen.queryByText(/before changing commands/i)).toBeNull();

    // A blocked tool attempt (aria-disabled shelf click forwards) commits
    // the notice; it stays visible because the draft survives.
    await fireEvent.click(screen.getByTestId("command-tool-select"));
    expect(runtime.setTool).toHaveBeenCalledWith("inspect");
    expect(stageNotice).toHaveTextContent(
      "Save or cancel this line before changing commands",
    );

    // Closing the Lines dock is allowed: it keeps the draft and clears the
    // notice while the dock is closed.
    await fireEvent.click(screen.getByRole("button", { name: "Close Lines" }));
    expect(screen.queryByTestId("command-panel")).toBeNull();
    expect(runtime.getSnapshot().ui.routeDraft).not.toBeNull();
    expect(stageNotice).toHaveTextContent("");

    // Reopening Lines is allowed too and keeps the notice cleared.
    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    expect(screen.getByTestId("command-panel")).toHaveAttribute(
      "data-command-panel",
      "lines",
    );
    expect(stageNotice).toHaveTextContent("");
  });

  it("blocks the window keyboard shortcut with the same notice", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    await fireEvent.click(screen.getByRole("button", { name: "New bus line" }));

    const stageNotice = screen.getByTestId("route-draft-blocked-notice");
    expect(stageNotice).toHaveTextContent("");

    // The shelf is collapsed, so this attempt goes through the window
    // keydown shortcut path, not a shelf click.
    await fireEvent.keyDown(window, { key: "d" });
    expect(runtime.setTool).toHaveBeenCalledWith("remove");
    expect(stageNotice).toHaveTextContent(
      "Save or cancel this line before changing commands",
    );
  });

  it("renders the day-end notice as the stage stack's last slot", () => {
    const { runtime } = createRuntimeHarness({
      ui: {
        ...createUiState(),
        dayEndNotice: {
          day: 1,
          fares: 5_400,
          runningCosts: 800,
          trips: 0,
          transitTrips: 0,
        },
      },
    });
    render(App, { props: { runtime } });

    const stack = screen
      .getByTestId("game-stage")
      .querySelector(".stage-notices");
    expect(stack).not.toBeNull();
    expect(stack).not.toHaveClass("stage-notices--chapter");
    // Day-end follows ActionFeedback and the draft-blocked hint in the one
    // shared top-centre band.
    expect(stack!.lastElementChild).toBe(
      screen.getByTestId("day-end-notice-slot"),
    );
    expect(screen.getByTestId("day-end-notice")).toHaveTextContent(
      /^Day 2 closed\. Fares \+\$5,400 · running costs −\$800$/,
    );
    const announce = screen.getByTestId("day-end-notice-announce");
    expect(announce).toHaveAttribute("role", "status");
    expect(announce).toHaveAttribute("aria-live", "polite");
    expect(announce).toHaveTextContent(
      "Day 2 closed. Fares +$5,400 · running costs −$800",
    );
  });

  it("keeps the day-end notice slot mounted but silent without a notice", () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    expect(screen.getByTestId("day-end-notice-slot")).toBeInTheDocument();
    expect(screen.queryByTestId("day-end-notice")).toBeNull();
    expect(screen.getByTestId("day-end-notice-announce")).toHaveTextContent("");
  });

  it("renders a fatal shell error without game chrome", async () => {
    const { runtime } = createRuntimeHarness();
    runtime.togglePause = vi.fn(async () => ({
      ...runtime.getSnapshot(),
      backendError: "Rust backend failed",
      rejection: null,
    }));
    render(App, { props: { runtime } });
    await fireEvent.click(screen.getByRole("button", { name: "Resume" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Rust backend failed",
    );
    expect(screen.queryByTestId("topbar")).toBeNull();
    expect(screen.queryByTestId("game-canvas-host")).toBeNull();
    expect(screen.queryByTestId("command-shelf")).toBeNull();
    expect(runtime.dispose).toHaveBeenCalled();
  });

  it("disposes the runtime when mounting the canvas fails into the shell error screen", async () => {
    const { runtime } = createRuntimeHarness();
    runtime.mountCanvas = vi.fn(() => {
      throw new Error("WebGPU context lost during mount");
    });
    render(App, { props: { runtime } });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "WebGPU context lost during mount",
    );
    expect(runtime.dispose).toHaveBeenCalledTimes(1);
  });

  it("links Data metrics to persistent, clearable board overlays", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-data"));
    const overlays = within(screen.getByRole("group", { name: "Overlays" }));
    expect(
      overlays.getAllByRole("button", {
        name: /coverage|crowding|demand|traffic/i,
      }),
    ).toHaveLength(4);
    // Overlay tiles announce a short name plus the helper text as an
    // accessible description, not the whole sentence as the name.
    const coverageTile = overlays.getByRole("button", { name: "Coverage" });
    expect(coverageTile).toBeVisible();
    expect(coverageTile).toHaveAccessibleDescription(
      "Shaded tiles are near stops or stations; active service can support nearby growth.",
    );
    expect(screen.queryByRole("button", { name: /lateness/i })).toBeNull();
    expect(
      screen.getByText("Choose an overlay to inspect the network."),
    ).toBeVisible();

    const metrics = within(screen.getByRole("region", { name: "Metrics" }));
    const late = metrics.getByRole("button", {
      name: /Late 0.*show Traffic overlay/,
    });
    const unserved = metrics.getByRole("button", {
      name: /Unserved 0.*show Coverage overlay/,
    });
    const avgWait = metrics.getByRole("button", {
      name: /Avg Wait 0 min.*show Crowding overlay/,
    });
    expect(avgWait).toBeVisible();
    expect(late).toBeVisible();
    expect(unserved).toBeVisible();

    await fireEvent.click(unserved);
    expect(overlays.getByRole("button", { name: /^Coverage/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(unserved).toHaveAttribute("aria-current", "true");
    expect(
      screen.getByRole("region", { name: "Coverage legend" }),
    ).toBeVisible();

    // Metric clicks only select: clicking again never clears the overlay.
    await fireEvent.click(unserved);
    expect(overlays.getByRole("button", { name: /^Coverage/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("region", { name: "Coverage legend" }),
    ).toBeVisible();

    await fireEvent.click(avgWait);
    expect(overlays.getByRole("button", { name: /^Crowding/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(avgWait).toHaveAttribute("aria-current", "true");
    expect(unserved).toHaveAttribute("aria-current", "false");
    expect(
      screen.getByRole("region", { name: "Crowding legend" }),
    ).toBeVisible();

    await fireEvent.click(avgWait);
    expect(overlays.getByRole("button", { name: /^Crowding/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("region", { name: "Crowding legend" }),
    ).toBeVisible();

    await fireEvent.click(screen.getByRole("button", { name: "Close Data" }));
    expect(screen.queryByTestId("command-panel")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Crowding legend" }),
    ).toBeVisible();

    await fireEvent.click(screen.getByTestId("command-destination-data"));
    await fireEvent.click(
      within(screen.getByRole("group", { name: "Overlays" })).getByRole(
        "button",
        { name: /^Crowding/ },
      ),
    );
    expect(screen.queryByTestId("overlay-legend")).toBeNull();
  });

  it("keeps the game stage whole and docks the panel outside it", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    const stage = screen.getByTestId("game-stage");
    expect(stage).toContainElement(screen.getByTestId("game-canvas-host"));
    expect(stage).toContainElement(screen.getByTestId("command-shelf"));
    expect(stage).not.toContainElement(screen.getByTestId("topbar"));
    expect(screen.queryByTestId("workspace-dock")).toBeNull();

    await fireEvent.click(screen.getByTestId("command-destination-build"));
    const dock = screen.getByTestId("workspace-dock");
    expect(dock).toContainElement(screen.getByTestId("command-panel"));
    expect(stage).not.toContainElement(dock);

    await fireEvent.click(screen.getByRole("button", { name: "Close Build" }));
    await tick();
    expect(screen.queryByTestId("workspace-dock")).toBeNull();
    expect(screen.getByTestId("command-destination-build")).toHaveFocus();
  });

  it("passes the active city name to City and lets Lines collapse during a draft", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    // The header spans the editable name; the dock row repeats it read-only.
    expect(
      within(screen.getByTestId("command-panel")).getByTestId(
        "active-city-name",
      ),
    ).toHaveTextContent("Harbour City");
    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    await fireEvent.click(screen.getByRole("button", { name: "New bus line" }));
    expect(runtime.setTool).toHaveBeenCalledWith("busRoute");
    expect(screen.getByTestId("command-panel")).toHaveAttribute(
      "data-command-panel",
      "lines",
    );
    expect(screen.getByTestId("workspace-dock")).toContainElement(
      screen.getByTestId("command-panel"),
    );
    expect(screen.getByRole("button", { name: "Close Lines" })).toBeEnabled();

    const lines = screen.getByTestId("command-destination-lines");
    expect(lines).not.toHaveAttribute("aria-disabled", "true");
    await fireEvent.click(screen.getByRole("button", { name: "Close Lines" }));
    expect(screen.queryByTestId("command-panel")).toBeNull();
    expect(lines).toHaveAttribute("aria-expanded", "false");
    expect(lines).not.toHaveAttribute("aria-disabled", "true");

    await fireEvent.click(lines);
    expect(screen.getByTestId("command-panel")).toHaveAttribute(
      "data-command-panel",
      "lines",
    );
  });

  it("routes B/R/T/D/V through guarded runtime methods", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });
    await fireEvent.keyDown(window, { key: "b" });
    expect(runtime.setCommandDestination).toHaveBeenCalledWith("build");
    await fireEvent.keyDown(window, { key: "r" });
    expect(runtime.setTool).toHaveBeenCalledWith("road");
    // With no Build group open, digit keys own nothing: the deleted global
    // road-preset fallback must not resurrect them.
    await fireEvent.keyDown(window, { key: "1" });
    expect(runtime.setRoadPreset).not.toHaveBeenCalled();
    await fireEvent.keyDown(window, { key: "t" });
    expect(runtime.setTool).toHaveBeenCalledWith("track");
    await fireEvent.keyDown(window, { key: "x" });
    expect(runtime.setTool).not.toHaveBeenCalledWith("remove");
    await fireEvent.keyDown(window, { key: "d" });
    expect(runtime.setTool).toHaveBeenCalledWith("remove");
    await fireEvent.keyDown(window, { key: "v" });
    expect(runtime.setTool).toHaveBeenCalledWith("inspect");

    vi.mocked(runtime.setTool).mockClear();
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    // The dock's active row name is read-only; open the header rename editor.
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour City" }),
    );
    await fireEvent.keyDown(screen.getByTestId("active-city-name"), {
      key: "d",
    });
    expect(runtime.setTool).not.toHaveBeenCalled();
  });

  it("toggles pause with P during active gameplay", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.keyDown(window, { key: "p" });
    expect(runtime.togglePause).toHaveBeenCalledTimes(1);
    await fireEvent.keyDown(window, { key: "P" });
    expect(runtime.togglePause).toHaveBeenCalledTimes(2);
  });

  it("ignores P while typing, on modifiers, on repeat, and without a city", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    // The dock's active row name is read-only; open the header rename editor.
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour City" }),
    );
    await fireEvent.keyDown(screen.getByTestId("active-city-name"), {
      key: "p",
    });
    expect(runtime.togglePause).not.toHaveBeenCalled();

    await fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    await fireEvent.keyDown(window, { key: "p", repeat: true });
    expect(runtime.togglePause).not.toHaveBeenCalled();
  });

  it("ignores P when no city is active", async () => {
    const { runtime } = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime } });

    await fireEvent.keyDown(window, { key: "p" });
    expect(runtime.togglePause).not.toHaveBeenCalled();
  });

  it("pans with arrows on the map and zooms with +, - and 0", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.keyDown(document.body, { key: "ArrowRight" });
    await fireEvent.keyDown(screen.getByTestId("game-canvas-host"), {
      key: "ArrowUp",
    });
    // Arrows stay with focused controls elsewhere in the shell.
    await fireEvent.keyDown(screen.getByTestId("command-destination-build"), {
      key: "ArrowDown",
    });
    await fireEvent.keyDown(window, { key: "+" });
    await fireEvent.keyDown(window, { key: "-" });
    await fireEvent.keyDown(window, { key: "0" });

    expect(vi.mocked(runtime.adjustCamera).mock.calls).toEqual([
      [{ kind: "pan", x: 1, y: 0 }],
      [{ kind: "pan", x: 0, y: -1 }],
      [{ kind: "zoomIn" }],
      [{ kind: "zoomOut" }],
      [{ kind: "fit" }],
    ]);

    vi.mocked(runtime.adjustCamera).mockClear();
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    // The dock's active row name is read-only; open the header rename editor.
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour City" }),
    );
    await fireEvent.keyDown(screen.getByTestId("active-city-name"), {
      key: "0",
    });
    expect(runtime.adjustCamera).not.toHaveBeenCalled();
  });

  it("keeps the dock and rename editor open when IME composing Escape is pressed", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour City" }),
    );
    const input = screen.getByTestId("active-city-name") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Tokyo Bay" } });
    await fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    await tick();

    expect(runtime.handleEscape).not.toHaveBeenCalled();
    expect(screen.getByTestId("command-panel")).toHaveAttribute(
      "data-command-panel",
      "city",
    );
    expect(screen.getByTestId("active-city-name")).toHaveValue("Tokyo Bay");
  });

  it("calls runtime Escape once and disposes on unmount", async () => {
    const { runtime } = createRuntimeHarness();
    const view = render(App, { props: { runtime } });
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(runtime.handleEscape).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(runtime.dispose).toHaveBeenCalledTimes(1);
  });

  it("renders selector-owned gameplay feedback and dismisses it", async () => {
    const { runtime } = createRuntimeHarness({
      rejection: {
        code: "insufficientBudget",
        context: { requiredBudget: 1_200, availableBudget: 0 },
      },
    });
    render(App, { props: { runtime } });

    const feedback = screen.getByTestId("action-feedback");
    expect(feedback).toHaveAttribute("data-source", "rejection");
    expect(feedback).toHaveAttribute("data-tone", "error");
    expect(screen.getByTestId("action-feedback-announce")).toHaveAttribute(
      "role",
      "status",
    );
    expect(feedback).toHaveTextContent("Needs $1,200; only $0 is available.");

    await fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(runtime.dismissRejection).toHaveBeenCalledTimes(1);
  });

  it("routes plain Ctrl/Cmd+Z to world undo while a city is active", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(runtime.undoLastBuild).toHaveBeenCalledTimes(1);
    expect(runtime.undoRouteDraft).not.toHaveBeenCalled();
    expect(runtime.redoRouteDraft).not.toHaveBeenCalled();

    await fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(runtime.undoLastBuild).toHaveBeenCalledTimes(2);
  });

  it("ignores held-key repeats of Ctrl/Cmd+Z", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await fireEvent.keyDown(window, { key: "z", ctrlKey: true, repeat: true });
    await fireEvent.keyDown(window, { key: "z", metaKey: true, repeat: true });

    expect(runtime.undoLastBuild).toHaveBeenCalledTimes(1);
  });

  it("keeps route-draft undo/redo ahead of world undo", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-lines"));
    await fireEvent.click(screen.getByRole("button", { name: "New bus line" }));

    await fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(runtime.undoRouteDraft).toHaveBeenCalledTimes(1);
    await fireEvent.keyDown(window, {
      key: "z",
      ctrlKey: true,
      shiftKey: true,
    });
    await fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    expect(runtime.redoRouteDraft).toHaveBeenCalledTimes(2);
    expect(runtime.undoLastBuild).not.toHaveBeenCalled();
  });

  it("leaves Ctrl+Shift+Z, Ctrl+Y, and Alt+Z alone without a route draft", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.keyDown(window, {
      key: "z",
      ctrlKey: true,
      shiftKey: true,
    });
    await fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    await fireEvent.keyDown(window, { key: "z", ctrlKey: true, altKey: true });

    expect(runtime.undoLastBuild).not.toHaveBeenCalled();
    expect(runtime.undoRouteDraft).not.toHaveBeenCalled();
    expect(runtime.redoRouteDraft).not.toHaveBeenCalled();
  });

  it("lets editable fields keep native text undo", async () => {
    const { runtime } = createRuntimeHarness();
    render(App, { props: { runtime } });

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    // The dock's active row name is read-only; open the header rename editor.
    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour City" }),
    );
    await fireEvent.keyDown(screen.getByTestId("active-city-name"), {
      key: "z",
      ctrlKey: true,
    });

    const editable = document.createElement("div");
    editable.contentEditable = "true";
    Object.defineProperty(editable, "isContentEditable", { value: true });
    document.body.appendChild(editable);
    await fireEvent.keyDown(editable, { key: "z", ctrlKey: true });
    editable.remove();

    expect(runtime.undoLastBuild).not.toHaveBeenCalled();
    expect(runtime.undoRouteDraft).not.toHaveBeenCalled();
  });

  it("does not run world undo on the New City screen or without an active city", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const view = render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(screen.getByRole("button", { name: "New City" }));
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();

    await fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(harness.runtime.undoLastBuild).not.toHaveBeenCalled();
    view.unmount();

    const noCity = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime: noCity.runtime } });
    await fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(noCity.runtime.undoLastBuild).not.toHaveBeenCalled();
  });

  it("remounts GameCanvas when loading another city so the resize baseline resets", async () => {
    const detach = vi.fn();
    const { runtime, setPersistence } = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    runtime.mountCanvas = vi.fn(() => detach);
    render(App, { props: { runtime } });

    expect(runtime.mountCanvas).toHaveBeenCalledTimes(1);
    expect(detach).not.toHaveBeenCalled();

    setPersistence({ activeCity: CITY_OLD });
    await tick();

    expect(detach).toHaveBeenCalledTimes(1);
    expect(runtime.mountCanvas).toHaveBeenCalledTimes(2);
  });

  it("opens Campaign from the City library and returns to it", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("city-library-screen");

    await fireEvent.click(screen.getByRole("button", { name: /^Campaign/ }));
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();
    expect(screen.getByTestId("campaign-badge")).toHaveTextContent("Ready");
    expect(screen.queryByTestId("city-library-screen")).toBeNull();

    await fireEvent.click(
      screen.getByRole("button", { name: "Back to City library" }),
    );
    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
    expect(screen.queryByTestId("campaign-screen")).toBeNull();
  });

  it("opens Campaign from first-launch New City and returns with the draft intact", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
    });
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("new-city-screen");

    // First launch has no Cancel; Campaign occupies that slot.
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await fireEvent.input(screen.getByLabelText("City name"), {
      target: { value: "Sunset" },
    });
    await fireEvent.click(screen.getByRole("radio", { name: /^Small Town/ }));
    await fireEvent.click(
      screen.getByRole("radio", { name: "Creative Build for free" }),
    );
    await fireEvent.click(screen.getByRole("radio", { name: "Large 84×54" }));
    await fireEvent.click(
      screen.getByRole("radio", { name: "Left Like Tokyo or London" }),
    );
    await fireEvent.click(screen.getByRole("button", { name: "Campaign" }));
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();

    await fireEvent.click(
      screen.getByRole("button", { name: "Back to New City" }),
    );
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    expect(screen.queryByTestId("campaign-screen")).toBeNull();
    expect(screen.getByLabelText("City name")).toHaveValue("Sunset");
    expect(screen.getByRole("radio", { name: /^Small Town/ })).toBeChecked();
    expect(
      screen.getByRole("radio", { name: "Creative Build for free" }),
    ).toBeChecked();
    expect(screen.getByRole("radio", { name: "Large 84×54" })).toBeChecked();
    expect(
      screen.getByRole("radio", { name: "Left Like Tokyo or London" }),
    ).toBeChecked();
  });

  it("returns to first-launch New City after Campaign even when the city list fails", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [],
    });
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [] })
      .mockResolvedValue({
        ok: false as const,
        error: {
          kind: "store" as const,
          error: {
            operation: "listCities" as const,
            code: "failed" as const,
          },
        },
      });
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("new-city-screen");
    await fireEvent.click(screen.getByRole("button", { name: "Campaign" }));
    await screen.findByTestId("campaign-screen");

    await fireEvent.click(
      screen.getByRole("button", { name: "Back to New City" }),
    );
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    expect(screen.queryByTestId("city-library-screen")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByRole("button", { name: "Campaign" })).toBeVisible();
  });

  it("returns to first-launch New City after a chapter start that wrote a city but could not open it", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [],
    });
    const writtenCity = {
      ...CHAPTER_CITY,
      createdAt: "2026-08-10T12:00:00.000Z",
      savedAt: "2026-08-10T12:00:00.000Z",
    };
    const listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [] })
      .mockResolvedValueOnce({ ok: true as const, value: [] })
      .mockResolvedValue({ ok: true as const, value: [writtenCity] });
    harness.runtime.persistence.listCities = listCities;
    harness.runtime.persistence.startChapter = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "hostFailure" as const },
        city: writtenCity,
      },
    }));
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("new-city-screen");
    await fireEvent.click(screen.getByRole("button", { name: "Campaign" }));
    await screen.findByTestId("campaign-screen");

    await fireEvent.click(
      screen.getByRole("button", { name: "Start chapter" }),
    );
    expect(await screen.findByTestId("city-load-failure")).toHaveTextContent(
      "West End couldn't be opened",
    );
    await waitFor(() => expect(listCities).toHaveBeenCalledTimes(3));

    await fireEvent.click(
      screen.getByRole("button", { name: "Back to New City" }),
    );
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();
    expect(screen.queryByTestId("city-library-screen")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByRole("button", { name: "Campaign" })).toBeVisible();
  });

  it("marks a written create-only chapter city in the library when it cannot open", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW],
    });
    const writtenCity: CitySummary = {
      ...CHAPTER_CITY,
      id: "city-written-chapter",
      createdAt: "2026-08-10T12:00:00.000Z",
      savedAt: "2026-08-10T12:00:00.000Z",
    };
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW] })
      .mockResolvedValueOnce({ ok: true as const, value: [CITY_NEW] })
      .mockResolvedValue({
        ok: true as const,
        value: [CITY_NEW, writtenCity],
      });
    harness.runtime.persistence.startChapter = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
        city: writtenCity,
      },
    }));
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("city-library-screen");
    await fireEvent.click(screen.getByRole("button", { name: /^Campaign/ }));
    await screen.findByTestId("campaign-screen");

    await fireEvent.click(
      screen.getByRole("button", { name: "Start chapter" }),
    );
    expect(await screen.findByTestId("city-load-failure")).toHaveTextContent(
      "West End couldn't be opened",
    );

    await fireEvent.click(
      screen.getByRole("button", { name: "Back to City library" }),
    );
    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
    expect(
      screen.getByTestId(`city-load-badge-${writtenCity.id}`),
    ).toHaveTextContent("Can't open");
    expect(
      within(screen.getByTestId(`city-row-${writtenCity.id}`)).queryByRole(
        "button",
        { name: "Load West End" },
      ),
    ).toBeNull();
  });

  it("returns to City library from Campaign even when the list is now empty", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW, CITY_OLD],
    });
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: [CITY_NEW, CITY_OLD],
      })
      .mockResolvedValueOnce({ ok: true as const, value: [] })
      .mockResolvedValue({ ok: true as const, value: [] });
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("city-library-screen");
    await fireEvent.click(screen.getByRole("button", { name: /^Campaign/ }));
    await screen.findByTestId("campaign-screen");

    await fireEvent.click(
      screen.getByRole("button", { name: "Back to City library" }),
    );
    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
    expect(screen.queryByTestId("new-city-screen")).toBeNull();
  });

  it("opens Campaign from the active City panel and returns to the open city panel", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    expect(screen.getByTestId("panel-city")).toBeVisible();

    await fireEvent.click(
      within(screen.getByTestId("panel-city")).getByRole("button", {
        name: "Campaign",
      }),
    );
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();

    await fireEvent.click(
      screen.getByRole("button", { name: "Back to Maple Junction" }),
    );
    expect(await screen.findByTestId("game-canvas-host")).toBeVisible();
    expect(screen.getByTestId("panel-city")).toBeVisible();
    expect(screen.queryByTestId("campaign-screen")).toBeNull();
  });

  it("saves an open chapter city's unsaved changes before showing Campaign", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CHAPTER_CITY, dirty: true, playerDirty: true },
      cities: [CHAPTER_CITY],
    });
    const savedAt = "2026-08-09T10:00:00.000Z";
    const savedCity = { ...CHAPTER_CITY, savedAt };
    let campaignVisibleDuringSave = true;
    harness.runtime.persistence.save = vi.fn(async () => {
      campaignVisibleDuringSave =
        screen.queryByTestId("campaign-screen") !== null;
      harness.setPersistence({
        activeCity: savedCity,
        dirty: false,
        playerDirty: false,
      });
      return { ok: true as const, value: savedCity };
    });
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));

    await fireEvent.click(
      within(screen.getByTestId("panel-city")).getByRole("button", {
        name: "Campaign",
      }),
    );
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();
    expect(harness.runtime.persistence.save).toHaveBeenCalledTimes(1);
    expect(campaignVisibleDuringSave).toBe(false);
  });

  it("relabels Campaign's back button to the library after a failed Start over clears the active city", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CHAPTER_CITY },
      cities: [CHAPTER_CITY],
    });
    harness.runtime.persistence.startChapter = vi.fn(async () => {
      harness.setPersistence({ activeCity: null });
      return {
        ok: false as const,
        error: {
          kind: "loadFailed" as const,
          error: { code: "hostFailure" as const },
        },
      };
    });
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(
      within(screen.getByTestId("panel-city")).getByRole("button", {
        name: "Campaign",
      }),
    );
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();

    await fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(await screen.findByTestId("city-load-failure")).toBeVisible();
    await fireEvent.click(
      screen.getByRole("button", { name: "Back to City library" }),
    );
    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
  });

  it("keeps the game open and surfaces a failed save before Campaign opens", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CHAPTER_CITY, dirty: true, playerDirty: true },
      cities: [CHAPTER_CITY],
    });
    harness.runtime.persistence.save = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "store" as const,
        error: { operation: "updateCity" as const, code: "failed" as const },
      },
    }));
    render(App, { props: { runtime: harness.runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));

    await fireEvent.click(
      within(screen.getByTestId("panel-city")).getByRole("button", {
        name: "Campaign",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save the city.",
    );
    expect(screen.queryByTestId("campaign-screen")).toBeNull();
    expect(screen.getByTestId("game-canvas-host")).toBeVisible();
    expect(screen.getByTestId("panel-city")).toBeVisible();
  });

  it("shows a Start chapter failure on Campaign and keeps it open", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW],
    });
    harness.runtime.persistence.startChapter = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "store" as const,
        error: { operation: "createCity" as const, code: "failed" as const },
      },
    }));
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("city-library-screen");
    await fireEvent.click(screen.getByRole("button", { name: /^Campaign/ }));
    await screen.findByTestId("campaign-screen");

    await fireEvent.click(
      screen.getByRole("button", { name: "Start chapter" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save the new city.",
    );
    expect(screen.getByTestId("campaign-screen")).toBeVisible();
    expect(harness.runtime.persistence.startChapter).toHaveBeenCalledWith(
      "westEnd",
    );
  });

  it("refreshes Campaign after a create-only Start chapter refusal and shows In progress", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [],
    });
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [] })
      .mockResolvedValueOnce({ ok: true as const, value: [] })
      .mockResolvedValue({ ok: true as const, value: [CHAPTER_CITY] });
    harness.runtime.persistence.startChapter = vi.fn(async () => ({
      ok: false as const,
      error: { kind: "chapterExists" as const },
    }));
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("new-city-screen");

    await fireEvent.click(screen.getByRole("button", { name: "Campaign" }));
    await screen.findByTestId("campaign-screen");
    await fireEvent.click(
      await screen.findByRole("button", { name: "Start chapter" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This chapter already has a saved city.",
    );
    expect(await screen.findByTestId("campaign-badge")).toHaveTextContent(
      "In progress",
    );
    expect(screen.queryByRole("button", { name: "Start chapter" })).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(
      screen.getByText(
        "Start over? West End goes back to its starting map. Your lines and roads there are lost.",
      ),
    ).toBeVisible();
  });

  it("does not offer Start chapter against stale metadata while Campaign refresh is pending", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [],
    });
    const pendingRefresh = deferred<{
      ok: true;
      value: CitySummary[];
    }>();
    const listCities = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, value: [] })
      .mockResolvedValueOnce({ ok: true as const, value: [] })
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          kind: "store" as const,
          error: { operation: "listCities" as const, code: "failed" as const },
        },
      })
      .mockReturnValueOnce(pendingRefresh.promise);
    harness.runtime.persistence.listCities = listCities;
    harness.runtime.persistence.startChapter = vi.fn(async () => {
      harness.setPersistence({
        activeCity: CHAPTER_CITY,
        dirty: true,
        playerDirty: true,
      });
      return { ok: true as const, value: CHAPTER_CITY };
    });
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("new-city-screen");

    await fireEvent.click(screen.getByRole("button", { name: "Campaign" }));
    await screen.findByTestId("campaign-screen");
    await fireEvent.click(
      await screen.findByRole("button", { name: "Start chapter" }),
    );
    expect(await screen.findByTestId("game-canvas-host")).toBeVisible();

    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(
      within(screen.getByTestId("panel-city")).getByRole("button", {
        name: "Campaign",
      }),
    );
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Start chapter" })).toBeNull();
    expect(screen.getAllByText("Loading cities…").length).toBeGreaterThan(0);

    pendingRefresh.resolve({ ok: true, value: [CHAPTER_CITY] });
    expect(await screen.findByTestId("campaign-badge")).toHaveTextContent(
      "In progress",
    );
    expect(screen.queryByRole("button", { name: "Start chapter" })).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(
      screen.getByText(
        "Start over? West End goes back to its starting map. Your lines and roads there are lost.",
      ),
    ).toBeVisible();
  });

  it("shows a retryable list error instead of stale Ready when Campaign refresh fails", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CITY_NEW],
    });
    harness.runtime.persistence.listCities = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true as const,
        value: [CITY_NEW],
      })
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          kind: "store" as const,
          error: { operation: "listCities" as const, code: "failed" as const },
        },
      });
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("city-library-screen");

    await fireEvent.click(screen.getByRole("button", { name: /^Campaign/ }));
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();
    expect(
      await screen.findByRole("button", { name: "Retry city list" }),
    ).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the city list.",
    );
    expect(screen.queryByRole("button", { name: "Start chapter" })).toBeNull();
    expect(screen.queryByTestId("campaign-badge")).toBeNull();
  });

  it("clears the failed-load badge and message after a failed Continue and successful Start over", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: null },
      cities: [CHAPTER_CITY],
    });
    harness.runtime.persistence.load = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "loadFailed" as const,
        error: { code: "invalidSnapshot" as const },
      },
    }));
    render(App, { props: { runtime: harness.runtime } });
    await screen.findByTestId("city-library-screen");

    await fireEvent.click(screen.getByRole("button", { name: /^Campaign/ }));
    await screen.findByTestId("campaign-screen");
    await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByTestId("city-load-failure")).toHaveTextContent(
      "West End couldn't be opened",
    );

    await fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(
      screen.getByText(
        "Start over? West End goes back to its starting map. Your lines and roads there are lost.",
      ),
    ).toBeVisible();
    await fireEvent.click(screen.getByRole("button", { name: "Start over" }));

    expect(await screen.findByTestId("city-library-screen")).toBeVisible();
    expect(harness.runtime.persistence.startChapter).toHaveBeenCalledWith(
      "westEnd",
      "city-chapter",
    );
    expect(screen.queryByTestId("city-load-badge-city-chapter")).toBeNull();
    expect(screen.queryByTestId("city-load-failure")).toBeNull();
    expect(
      within(screen.getByTestId("city-row-city-chapter")).getByRole("button", {
        name: "Load West End",
      }),
    ).toBeVisible();
  });

  it("turns game shortcuts off while New City or Campaign is open", async () => {
    const harness = createRuntimeHarness({
      persistence: { activeCity: CITY_NEW },
      cities: [CITY_NEW, CITY_OLD],
    });
    const { runtime } = harness;
    render(App, { props: { runtime } });
    await fireEvent.click(screen.getByTestId("command-destination-city"));
    await fireEvent.click(screen.getByRole("button", { name: "New City" }));
    expect(await screen.findByTestId("new-city-screen")).toBeVisible();

    const clearShortcutMocks = (): void => {
      vi.mocked(runtime.setCommandDestination).mockClear();
      vi.mocked(runtime.togglePause).mockClear();
      vi.mocked(runtime.setTool).mockClear();
      vi.mocked(runtime.adjustCamera).mockClear();
      vi.mocked(runtime.undoLastBuild).mockClear();
      vi.mocked(runtime.handleEscape).mockClear();
    };
    const fireShortcuts = async (): Promise<void> => {
      for (const key of ["b", "r", "t", "d", "v", "p", " ", "+", "0"]) {
        await fireEvent.keyDown(window, { key });
      }
      await fireEvent.keyDown(window, { key: "ArrowRight" });
      await fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await fireEvent.keyDown(window, { key: "Escape" });
    };
    const expectNoShortcut = (): void => {
      expect(runtime.setCommandDestination).not.toHaveBeenCalled();
      expect(runtime.togglePause).not.toHaveBeenCalled();
      expect(runtime.setTool).not.toHaveBeenCalled();
      expect(runtime.adjustCamera).not.toHaveBeenCalled();
      expect(runtime.undoLastBuild).not.toHaveBeenCalled();
      expect(runtime.handleEscape).not.toHaveBeenCalled();
    };

    clearShortcutMocks();
    await fireShortcuts();
    expectNoShortcut();

    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("panel-city")).toBeVisible();
    await fireEvent.click(
      within(screen.getByTestId("panel-city")).getByRole("button", {
        name: "Campaign",
      }),
    );
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();
    clearShortcutMocks();
    await fireShortcuts();
    expectNoShortcut();
  });

  it("labels a chapter city as Campaign city in the top bar and leaves ordinary West End sandboxes unchanged", () => {
    const chapterHarness = createRuntimeHarness({
      persistence: { activeCity: CHAPTER_CITY },
      cities: [CHAPTER_CITY],
    });
    const view = render(App, { props: { runtime: chapterHarness.runtime } });
    expect(screen.getByText("Campaign city")).toBeVisible();
    expect(screen.queryByText("Active city")).toBeNull();
    view.unmount();

    const ordinaryCity: CitySummary = {
      ...CITY_NEW,
      name: "West End",
      templateId: "westEnd",
    };
    const ordinaryHarness = createRuntimeHarness({
      persistence: { activeCity: ordinaryCity },
      cities: [ordinaryCity],
    });
    render(App, { props: { runtime: ordinaryHarness.runtime } });
    expect(screen.getByText("Active city")).toBeVisible();
    expect(screen.queryByText("Campaign city")).toBeNull();
  });

  it("renders the goals card only in a chapter city and wires its fold action", async () => {
    const chapterState = createTestGameState({
      chapter: {
        id: "westEnd",
        goals: [
          { kind: "streets", met: false, value: 1, target: 3 },
          { kind: "residents", met: false, value: 12, target: 80 },
          { kind: "transitShare", met: false, value: 10, target: 50 },
        ],
        finished: false,
        growthWaitingForJobs: false,
      },
    });
    const chapterHarness = createRuntimeHarness({
      state: chapterState,
      persistence: { activeCity: CHAPTER_CITY },
      cities: [CHAPTER_CITY],
    });
    const view = render(App, {
      props: { runtime: chapterHarness.runtime },
    });
    expect(screen.getByTestId("goals-card")).toBeVisible();
    expect(screen.getByTestId("goals-card-count").textContent).toBe(
      "0 of 3 goals",
    );
    expect(
      screen.getByTestId("game-stage").querySelector(".stage-notices"),
    ).toHaveClass("stage-notices--chapter");
    expect(screen.getByTestId("game-shell").getAttribute("style")).toContain(
      "--goals-card-clear: 332px",
    );

    await fireEvent.click(screen.getByRole("button", { name: "Open goals" }));
    expect(chapterHarness.runtime.setGoalsCardFolded).toHaveBeenCalledWith(
      false,
    );
    expect(screen.getByTestId("goals-card-goal-streets")).toBeVisible();
    await fireEvent.click(screen.getByRole("button", { name: "Fold goals" }));
    expect(chapterHarness.runtime.setGoalsCardFolded).toHaveBeenLastCalledWith(
      true,
    );
    view.unmount();

    const ordinaryHarness = createRuntimeHarness();
    render(App, { props: { runtime: ordinaryHarness.runtime } });
    expect(screen.queryByTestId("goals-card")).toBeNull();
    expect(
      screen.getByTestId("game-stage").querySelector(".stage-notices"),
    ).not.toHaveClass("stage-notices--chapter");
  });

  it("disables the results card buttons during a slow save and works after a failed save", async () => {
    const harness = createRuntimeHarness({
      state: openChapterResultsState(),
      ui: { ...createUiState(), chapterResultsOpen: true },
      persistence: {
        activeCity: chapterCitySummary(),
        busy: true,
        dirty: true,
        playerDirty: true,
        save: "failed",
      },
      cities: [chapterCitySummary()],
    });
    render(App, { props: { runtime: harness.runtime } });

    expect(
      screen.getByRole("dialog", { name: WEST_END_CHAPTER.completeTitle }),
    ).toBeVisible();
    expect(screen.getByTestId("chapter-results-day")).toHaveTextContent(
      "Day 4",
    );
    expect(screen.getByTestId("chapter-results-residents")).toHaveTextContent(
      "82",
    );
    expect(
      screen.getByTestId("chapter-results-transit-share"),
    ).toHaveTextContent("55%");
    expect(screen.getByTestId("chapter-results-money")).toHaveTextContent(
      "$91,234",
    );
    const keepPlaying = screen.getByRole("button", {
      name: "Keep playing this city",
    });
    const back = screen.getByRole("button", { name: "Back to campaign" });
    expect(keepPlaying).toBeDisabled();
    expect(back).toBeDisabled();
    await fireEvent.click(keepPlaying);
    await fireEvent.click(back);
    expect(harness.runtime.keepPlayingChapter).not.toHaveBeenCalled();
    expect(harness.runtime.closeChapterResults).not.toHaveBeenCalled();

    harness.setPersistence({
      busy: false,
      dirty: true,
      playerDirty: true,
      save: "failed",
    });
    expect(keepPlaying).toBeEnabled();
    expect(back).toBeEnabled();
    await fireEvent.click(keepPlaying);
    expect(harness.runtime.keepPlayingChapter).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("chapter-results-card")).toBeNull();
  });

  it("disables both results card buttons while an exit action is pending and recovers if it does not close", async () => {
    const harness = createRuntimeHarness({
      state: openChapterResultsState(),
      ui: { ...createUiState(), chapterResultsOpen: true },
      persistence: { activeCity: chapterCitySummary() },
      cities: [chapterCitySummary()],
    });
    const pending = deferred<RuntimeSnapshot>();
    harness.runtime.keepPlayingChapter = vi.fn(() => pending.promise);
    render(App, { props: { runtime: harness.runtime } });

    const keepPlaying = screen.getByRole("button", {
      name: "Keep playing this city",
    });
    const back = screen.getByRole("button", { name: "Back to campaign" });
    await fireEvent.click(keepPlaying);
    expect(harness.runtime.keepPlayingChapter).toHaveBeenCalledTimes(1);
    expect(keepPlaying).toBeDisabled();
    expect(back).toBeDisabled();
    await fireEvent.click(back);
    expect(harness.runtime.closeChapterResults).not.toHaveBeenCalled();

    pending.resolve(harness.getSnapshot());
    await waitFor(() => expect(keepPlaying).toBeEnabled());
    expect(back).toBeEnabled();
    expect(screen.getByTestId("chapter-results-card")).toBeVisible();
  });

  it("recovers both results actions when Back to campaign does not close the card", async () => {
    const harness = createRuntimeHarness({
      state: openChapterResultsState(),
      ui: { ...createUiState(), chapterResultsOpen: true },
      persistence: { activeCity: chapterCitySummary(), dirty: true },
      cities: [chapterCitySummary()],
    });
    const pending = deferred<RuntimeSnapshot>();
    harness.runtime.closeChapterResults = vi.fn(() => pending.promise);
    render(App, { props: { runtime: harness.runtime } });

    const keepPlaying = screen.getByRole("button", {
      name: "Keep playing this city",
    });
    const back = screen.getByRole("button", { name: "Back to campaign" });
    await fireEvent.click(back);
    expect(harness.runtime.closeChapterResults).toHaveBeenCalledTimes(1);
    expect(keepPlaying).toBeDisabled();
    expect(back).toBeDisabled();

    pending.resolve(harness.getSnapshot());
    await waitFor(() => expect(back).toBeEnabled());
    expect(keepPlaying).toBeEnabled();
    expect(screen.getByTestId("chapter-results-card")).toBeVisible();
    expect(screen.queryByTestId("campaign-screen")).toBeNull();
    expect(harness.runtime.persistence.save).not.toHaveBeenCalled();
  });

  it("keeps focus in the results dialog when an autosave disables the focused action", async () => {
    const harness = createRuntimeHarness({
      state: openChapterResultsState(),
      ui: { ...createUiState(), chapterResultsOpen: true },
      persistence: { activeCity: chapterCitySummary(), busy: false },
      cities: [chapterCitySummary()],
    });
    render(App, { props: { runtime: harness.runtime } });
    const dialog = screen.getByRole("dialog", {
      name: WEST_END_CHAPTER.completeTitle,
    });
    const keepPlaying = screen.getByRole("button", {
      name: "Keep playing this city",
    });
    keepPlaying.focus();
    expect(keepPlaying).toHaveFocus();

    harness.setPersistence({ busy: true });
    await tick();
    expect(dialog).toHaveFocus();
    await fireEvent.keyDown(dialog, { key: "Tab" });
    expect(dialog).toHaveFocus();

    harness.setPersistence({ busy: false });
    await tick();
    await fireEvent.keyDown(dialog, { key: "Tab" });
    expect(keepPlaying).toHaveFocus();
  });

  it("opens Campaign with the city still loaded and paused from the results card", async () => {
    const harness = createRuntimeHarness({
      state: { ...openChapterResultsState(), paused: false },
      ui: { ...createUiState(), chapterResultsOpen: true },
      persistence: {
        activeCity: chapterCitySummary(),
        busy: false,
        dirty: true,
        playerDirty: true,
        save: "failed",
      },
      cities: [chapterCitySummary()],
    });
    harness.runtime.persistence.save = vi.fn(async () => ({
      ok: true as const,
      value: chapterCitySummary(),
    }));
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(
      screen.getByRole("button", { name: "Back to campaign" }),
    );
    expect(harness.runtime.closeChapterResults).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();
    expect(harness.runtime.persistence.save).toHaveBeenCalledTimes(1);
    expect(harness.getSnapshot().persistence.activeCity).toMatchObject({
      id: CHAPTER_CITY.id,
    });
    expect(harness.getSnapshot().state.paused).toBe(true);
    expect(screen.queryByTestId("chapter-results-card")).toBeNull();
    expect(screen.getByTestId("campaign-badge")).toHaveTextContent("Done");
  });

  it("still opens Campaign from the results card when the retried save fails", async () => {
    const harness = createRuntimeHarness({
      state: openChapterResultsState(),
      ui: { ...createUiState(), chapterResultsOpen: true },
      persistence: {
        activeCity: chapterCitySummary(),
        busy: false,
        dirty: true,
        playerDirty: true,
        save: "failed",
      },
      cities: [chapterCitySummary()],
    });
    harness.runtime.persistence.save = vi.fn(async () => ({
      ok: false as const,
      error: {
        kind: "store" as const,
        error: { operation: "updateCity" as const, code: "failed" as const },
      },
    }));
    render(App, { props: { runtime: harness.runtime } });

    await fireEvent.click(
      screen.getByRole("button", { name: "Back to campaign" }),
    );
    expect(await screen.findByTestId("campaign-screen")).toBeVisible();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save the city.",
    );
    expect(harness.getSnapshot().persistence.activeCity).toMatchObject({
      id: CHAPTER_CITY.id,
    });
    expect(harness.getSnapshot().state.paused).toBe(true);
  });

  it("keeps pause shortcuts inert behind the results card, including after a click beside it", async () => {
    const harness = createRuntimeHarness({
      state: openChapterResultsState(),
      ui: { ...createUiState(), chapterResultsOpen: true },
      persistence: { activeCity: chapterCitySummary() },
      cities: [chapterCitySummary()],
    });
    render(App, { props: { runtime: harness.runtime } });
    const dialog = screen.getByRole("dialog", {
      name: WEST_END_CHAPTER.completeTitle,
    });
    expect(dialog).toHaveFocus();

    await fireEvent.keyDown(window, { key: "p" });
    await fireEvent.keyDown(window, { key: " " });
    expect(harness.runtime.togglePause).not.toHaveBeenCalled();

    await fireEvent.mouseDown(dialog);
    expect(dialog).toHaveFocus();
    await fireEvent.keyDown(window, { key: "p" });
    await fireEvent.keyDown(document.body, { key: " " });
    expect(harness.runtime.togglePause).not.toHaveBeenCalled();
    await fireEvent.keyDown(window, { key: "b" });
    expect(harness.runtime.setCommandDestination).not.toHaveBeenCalled();
  });

  it("does not return the results card for a loaded finished chapter", () => {
    const harness = createRuntimeHarness({
      state: openChapterResultsState(),
      persistence: { activeCity: chapterCitySummary() },
      cities: [chapterCitySummary()],
    });
    render(App, { props: { runtime: harness.runtime } });
    expect(screen.queryByTestId("chapter-results-card")).toBeNull();
    expect(screen.getByTestId("goals-card-count")).toHaveTextContent(
      "3 of 3 goals",
    );
  });

  it("starts chapter music after opening a chapter city and stops it in menus and ordinary cities", async () => {
    const audio = installFakeChapterAudio();
    try {
      const harness = createRuntimeHarness({
        state: openChapterResultsState(),
        persistence: { activeCity: CHAPTER_CITY },
        cities: [CHAPTER_CITY],
      });
      const view = render(App, { props: { runtime: harness.runtime } });
      await waitFor(() => expect(audio.contexts[0]?.sources).toHaveLength(1));
      const firstSource = audio.contexts[0]!.sources[0]!;
      expect(firstSource.loop).toBe(true);
      expect(firstSource.start).toHaveBeenCalled();

      await fireEvent.click(screen.getByTestId("command-destination-city"));
      await fireEvent.click(
        within(screen.getByTestId("panel-city")).getByRole("button", {
          name: "Campaign",
        }),
      );
      expect(await screen.findByTestId("campaign-screen")).toBeVisible();
      expect(firstSource.stop).toHaveBeenCalledTimes(1);

      await fireEvent.click(
        screen.getByRole("button", { name: "Back to West End" }),
      );
      await screen.findByTestId("game-canvas-host");
      await waitFor(() => expect(audio.contexts[0]?.sources).toHaveLength(2));
      view.unmount();

      const ordinary: CitySummary = {
        ...CITY_NEW,
        name: "West End",
        templateId: "westEnd",
      };
      const ordinaryHarness = createRuntimeHarness({
        state: createTestGameState(),
        persistence: { activeCity: ordinary },
        cities: [ordinary],
      });
      const ordinaryView = render(App, {
        props: { runtime: ordinaryHarness.runtime },
      });
      expect(screen.queryByTestId("chapter-music-toggle")).toBeNull();
      await Promise.resolve();
      expect(audio.contexts).toHaveLength(1);
      ordinaryView.unmount();
    } finally {
      audio.restore();
    }
  });

  it("starts chapter music only after the click that opens a chapter city", async () => {
    const audio = installFakeChapterAudio();
    try {
      const harness = createRuntimeHarness({
        state: openChapterResultsState(),
        persistence: { activeCity: null },
        cities: [],
      });
      harness.runtime.persistence.startChapter = vi.fn(async () => {
        harness.setPersistence({ activeCity: CHAPTER_CITY });
        return { ok: true as const, value: CHAPTER_CITY };
      });
      const view = render(App, { props: { runtime: harness.runtime } });
      expect(await screen.findByTestId("new-city-screen")).toBeVisible();
      expect(audio.contexts).toHaveLength(0);

      await fireEvent.click(screen.getByRole("button", { name: "Campaign" }));
      await screen.findByTestId("campaign-screen");
      expect(audio.contexts).toHaveLength(0);

      await fireEvent.click(
        screen.getByRole("button", { name: "Start chapter" }),
      );
      await screen.findByTestId("game-canvas-host");
      await waitFor(() => expect(audio.contexts[0]?.sources).toHaveLength(1));
      expect(audio.contexts[0]!.sources[0]!.start).toHaveBeenCalled();
      view.unmount();
    } finally {
      audio.restore();
    }
  });

  it("toggles chapter music and remembers the off choice across a reload", async () => {
    const audio = installFakeChapterAudio();
    try {
      const harness = createRuntimeHarness({
        state: openChapterResultsState(),
        persistence: { activeCity: CHAPTER_CITY },
        cities: [CHAPTER_CITY],
      });
      const first = render(App, { props: { runtime: harness.runtime } });
      await waitFor(() => expect(audio.contexts[0]?.sources).toHaveLength(1));
      const toggle = screen.getByRole("button", { name: "Chapter music" });
      expect(toggle).toHaveAttribute("aria-pressed", "true");
      await fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-pressed", "false");
      expect(localStorageMap.get(CHAPTER_MUSIC_STORAGE_KEY)).toBe("false");
      expect(audio.contexts[0]!.sources[0]!.stop).toHaveBeenCalled();
      first.unmount();

      const secondHarness = createRuntimeHarness({
        state: openChapterResultsState(),
        persistence: { activeCity: CHAPTER_CITY },
        cities: [CHAPTER_CITY],
      });
      const second = render(App, { props: { runtime: secondHarness.runtime } });
      const reloadedToggle = screen.getByRole("button", {
        name: "Chapter music",
      });
      expect(reloadedToggle).toHaveAttribute("aria-pressed", "false");
      await Promise.resolve();
      expect(audio.contexts).toHaveLength(1);
      expect(audio.contexts[0]!.sources).toHaveLength(1);

      await fireEvent.click(reloadedToggle);
      expect(reloadedToggle).toHaveAttribute("aria-pressed", "true");
      expect(localStorageMap.get(CHAPTER_MUSIC_STORAGE_KEY)).toBe("true");
      await waitFor(() => expect(audio.contexts).toHaveLength(2));
      expect(audio.contexts[1]?.sources).toHaveLength(1);
      second.unmount();
    } finally {
      audio.restore();
    }
  });
});
