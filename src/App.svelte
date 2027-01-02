<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import CommandShelf from "./components/hud/CommandShelf.svelte";
  import CommandPanel from "./components/hud/CommandPanel.svelte";
  import BuildPanel from "./components/hud/panels/BuildPanel.svelte";
  import LinesPanel from "./components/hud/panels/LinesPanel.svelte";
  import RouteEditorFooter from "./components/hud/panels/RouteEditorFooter.svelte";
  import DataPanel from "./components/hud/panels/DataPanel.svelte";
  import CityPanel from "./components/hud/panels/CityPanel.svelte";
  import InspectPanel from "./components/hud/panels/InspectPanel.svelte";
  import GameCanvas from "./components/GameCanvas.svelte";
  import GoalsCard from "./components/GoalsCard.svelte";
  import ChapterResultsCard from "./components/ChapterResultsCard.svelte";
  import Topbar from "./components/Topbar.svelte";
  import ActionFeedback from "./components/ActionFeedback.svelte";
  import DayEndNotice from "./components/DayEndNotice.svelte";
  import NewCityScreen from "./components/NewCityScreen.svelte";
  import { createNewCityDraft } from "./components/newCityDraft";
  import CityLibraryScreen from "./components/city/CityLibraryScreen.svelte";
  import CampaignScreen from "./components/city/CampaignScreen.svelte";
  import type {
    ChapterId,
    Overlay,
    ServicePattern,
    Tool,
  } from "./domain/types";
  import type {
    RouteDraft,
    RuntimeCommandResult,
    RuntimeController,
    RuntimeSnapshot,
  } from "./runtime/types";
  import type { CommandDestination } from "./ui/uiState";
  import {
    BUILD_KEY,
    DEMOLISH_KEY,
    PAUSE_KEY,
    ROTATE_KEY,
    SELECT_KEY,
    TRACK_KEY,
    findBuildGroupShortcutItem,
  } from "./ui/shortcuts";
  import {
    readLastPlayedCityId,
    writeLastPlayedCityId,
  } from "./ui/lastPlayedCity";
  import {
    chapterGoalsInset,
    GOALS_CARD_MARGIN,
    GOALS_CARD_TOP,
    GOALS_CARD_WIDTH,
    HUD_INSET,
  } from "./render/boardTransform";
  import {
    findBuildGroup,
    type BuildGroup,
    type BuildItemAction,
  } from "./domain/catalog/buildGroups";
  import {
    cityLoadFailureCopy,
    workingSaveErrorMessage,
  } from "./runtime/rejectionMessages";
  import type { NewCityRequest } from "./runtime/workingSaveRuntime";
  import type { CitySummary } from "./persistence/citySaveStore";
  import { isTauriRuntime } from "./runtime/backend";
  import { saveStatus, type SaveStatus } from "./runtime/saveStatus";
  import { createChapterMusic } from "./audio/chapterMusic";

  interface Props {
    runtime: RuntimeController | null;
    error?: string | null;
  }

  let { runtime, error = null }: Props = $props();
  let shellError = $state<string | null>(null);
  let snapshot = $state<RuntimeSnapshot | null>(null);
  let gameCanvas: { focus: () => void } | null = $state(null);
  let commandShelf: {
    focusDestination: (destination: CommandDestination) => void;
  } | null = $state(null);
  let topbar: { focusTrips: () => void } | null = $state(null);
  let cities = $state<CitySummary[] | null>(null);
  let cityListError = $state<string | null>(null);
  let cityActionError = $state<string | null>(null);
  // Session-only load-failure marks: failedIds badges the rows, and
  // lastLoadFailure owns the named card. Neither survives a reload; a fresh
  // mount starts clean.
  let failedIds = new SvelteSet<string>();
  let lastLoadFailure = $state<{
    cityId: string;
    cityName: string;
    title: string;
    detail: string;
  } | null>(null);
  let lastPlayedCityId = $state(readLastPlayedCityId());
  // One value for the open menu or explicit restored screen: New City over
  // the library/panel, Campaign, or the destination Campaign came from.
  let openMenu = $state<
    "newCity" | "newCityFirstLaunch" | "library" | "campaign" | null
  >(null);
  let campaignOrigin = $state<"library" | "newCity" | "city" | null>(null);
  let campaignError = $state<string | null>(null);
  let goalsCardHeight = $state(0);
  let chapterResultsPending = $state(false);
  const chapterMusic = createChapterMusic();
  let musicEnabled = $state(chapterMusic.isEnabled());
  const chapterMusicActive = $derived(
    shellError === null &&
      openMenu === null &&
      snapshot !== null &&
      snapshot.persistence.activeCity !== null &&
      snapshot.state.chapter !== null,
  );
  onDestroy(() => chapterMusic.dispose());
  let newCityError = $state<string | null>(null);
  // Only the first-launch form retains its draft while the player looks at
  // Campaign. A created city or started chapter clears it.
  let firstLaunchNewCityDraft = $state(createNewCityDraft());
  let stageEl: HTMLDivElement | null = $state(null);
  let stageWidth = $state(0);
  let stageHeight = $state(0);
  let cityListRequestId = 0;
  // Tracks a rename fired ahead of a load (a row's Load click flushes its
  // draft, and a plain blur-commit fires on the Continue path) so the load
  // waits for the exclusive gate instead of being refused as busy.
  let renameInFlight: Promise<boolean> | null = null;
  let stopPersistenceLifecycle: (() => void) | undefined;
  let nowMs = $state(Date.now());
  interface CloseCityVersion {
    id: string | undefined;
    savedAt: string | undefined;
  }

  let closeEscape: CloseCityVersion | null = null;

  // True only while Data was opened from the topbar trips card, so closing
  // it (× or Escape) returns focus to that card instead of the shelf.
  let dataOpenedFromTopbar = false;

  function sameCityVersion(
    expected: CloseCityVersion,
    city: CitySummary | null,
  ): boolean {
    return expected.id === city?.id && expected.savedAt === city?.savedAt;
  }
  const status: SaveStatus = $derived(
    snapshot === null
      ? { state: "none", label: "", canRetry: false }
      : saveStatus(
          snapshot.persistence,
          nowMs,
          !snapshot.state.paused && snapshot.state.speed > 0,
        ),
  );

  const cityError = $derived(
    cityListError ??
      cityActionError ??
      (snapshot?.persistence.error == null
        ? null
        : workingSaveErrorMessage(snapshot.persistence.error)),
  );

  const goalsInset = $derived(
    chapterGoalsInset({
      width: stageWidth,
      isChapter: snapshot?.state.chapter != null,
      folded: snapshot?.ui.goalsCardFolded ?? null,
    }),
  );

  // The Inspector and legend treat only the measured card box as occlusion;
  // the open card's reserved left inset still keeps popover placement clear.
  const goalsCardOccluder = $derived(
    snapshot?.state.chapter != null && goalsCardHeight > 0
      ? {
          left: GOALS_CARD_MARGIN,
          top: GOALS_CARD_TOP,
          width: GOALS_CARD_WIDTH,
          height: goalsCardHeight,
        }
      : undefined,
  );

  const campaignBackLabel = $derived(
    campaignOrigin === "newCity"
      ? "New City"
      : campaignOrigin !== "library" && snapshot?.persistence.activeCity != null
        ? snapshot.persistence.activeCity.name
        : "City library",
  );

  const firstLaunchNewCityVisible = $derived(
    openMenu === "newCityFirstLaunch" ||
      (openMenu === null &&
        snapshot?.persistence.activeCity == null &&
        cities !== null &&
        cities.length === 0 &&
        cityListError === null),
  );

  function setSnapshot(nextSnapshot: RuntimeSnapshot): void {
    const persistence = nextSnapshot.persistence;
    const activeCity = persistence.activeCity;
    if (
      activeCity !== null &&
      activeCity.id === snapshot?.persistence.activeCity?.id &&
      activeCity.savedAt !== snapshot.persistence.activeCity.savedAt &&
      cities !== null
    ) {
      cities = cities.map((city) =>
        city.id === activeCity.id ? activeCity : city,
      );
    }
    // Only a change of active city writes the last-played preference; saves
    // and renames keep the same id, so they never touch it.
    const activeCityId = activeCity?.id;
    if (
      activeCityId !== undefined &&
      activeCityId !== snapshot?.persistence.activeCity?.id
    ) {
      lastPlayedCityId = activeCityId;
      writeLastPlayedCityId(activeCityId);
    }
    snapshot = nextSnapshot;
    if (
      !persistence.dirty ||
      (closeEscape !== null && !sameCityVersion(closeEscape, activeCity))
    ) {
      closeEscape = null;
    }
    if (nextSnapshot.backendError !== null) {
      shellError = nextSnapshot.backendError;
    }
  }

  function handleDismissRejection(): void {
    if (runtime !== null) {
      setSnapshot(runtime.dismissRejection());
    }
  }

  function handleClearSelection(): void {
    if (runtime !== null) {
      setSnapshot(runtime.clearSelection());
    }
  }

  async function refreshCities(suppressError = false): Promise<void> {
    if (runtime === null) return;
    const requestId = ++cityListRequestId;
    const activeBeforeRead = snapshot?.persistence.activeCity;
    const result = await runtime.persistence.listCities();
    if (requestId !== cityListRequestId) return;

    if (result.ok) {
      const activeCity = snapshot?.persistence.activeCity;
      cities =
        activeCity != null &&
        activeCity.id === activeBeforeRead?.id &&
        activeCity.savedAt !== activeBeforeRead.savedAt
          ? result.value.map((city) =>
              city.id === activeCity.id ? activeCity : city,
            )
          : result.value;
      cityListError = null;
      if (!suppressError) {
        cityActionError = null;
      }
    } else if (!suppressError) {
      cityListError = workingSaveErrorMessage(result.error);
    }
  }

  // A persistence mutation supersedes any in-flight city-list read: bump the
  // request id so a late list response (success or failure) cannot overwrite
  // the list or mask the mutation's own error, and clear the list error so the
  // mutation's result owns the alert. Successful mutations that need fresh
  // metadata issue their own refreshCities() afterward.
  function beginPersistenceMutation(): void {
    cityListRequestId += 1;
    cityListError = null;
    cityActionError = null;
    // The card retires when any mutation starts so a new failure can own
    // the alert; the row badges in failedIds stay until a delete removes
    // their city.
    lastLoadFailure = null;
  }

  async function handleCreateCity(request: NewCityRequest): Promise<void> {
    if (runtime === null) return;
    // Creating while the active city is dirty is allowed: the runtime saves
    // it inside its gate before the create. A failed pre-save keeps this
    // form open with a create-specific message naming both cities.
    beginPersistenceMutation();
    newCityError = null;
    const activeName = snapshot?.persistence.activeCity?.name;
    const result = await runtime.persistence.createCity(request);
    if (!result.ok) {
      const message =
        result.error.kind === "switchSaveFailed" && activeName !== undefined
          ? `Couldn't save ${activeName}, so ${request.name} wasn't created.`
          : workingSaveErrorMessage(result.error);
      newCityError = message;
      if (result.error.kind === "backend") {
        // A failed activation can leave a durable city behind; refresh without
        // replacing the create error so the first-city form can recover it.
        await refreshCities(true);
        if (
          openMenu !== "newCity" &&
          snapshot?.persistence.activeCity == null &&
          cities !== null &&
          cities.length > 0
        ) {
          // Drop an explicit restored first-launch state so the library and
          // its cityActionError recovery path can render.
          openMenu = null;
          cityActionError = message;
          newCityError = null;
        }
      }
      return;
    }
    openMenu = null;
    newCityError = null;
    firstLaunchNewCityDraft = createNewCityDraft();
    await refreshCities();
  }

  function handleCancelNewCity(): void {
    openMenu = null;
    newCityError = null;
    // Always re-fetch: handleShowNewCity clears cityListError, so cancelling
    // must restore the list (and any list error/Retry) for both the library
    // and the active-city panel, regardless of whether a list was loaded.
    void refreshCities();
  }

  function handleShowNewCity(): void {
    // Invalidate any in-flight list read so a late list error cannot inject
    // "Could not load the city list" into the New City form. The form uses a
    // create-specific error state (newCityError), not the shared cityError,
    // so only Create failures appear there. beginPersistenceMutation also
    // retires the load-failure card.
    beginPersistenceMutation();
    newCityError = null;
    openMenu = "newCity";
  }

  function waitForPersistenceIdle(): Promise<void> {
    const currentRuntime = runtime;
    if (
      currentRuntime === null ||
      !currentRuntime.getSnapshot().persistence.busy
    ) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const unsubscribe = currentRuntime.subscribe((next) => {
        if (!next.persistence.busy) {
          unsubscribe();
          resolve();
        }
      });
      if (!currentRuntime.getSnapshot().persistence.busy) {
        unsubscribe();
        resolve();
      }
    });
  }

  async function flushChapterForCampaign(): Promise<string | null> {
    await waitForPersistenceIdle();
    if (runtime === null) return null;
    const current = runtime.getSnapshot();
    if (
      current.persistence.activeCity?.chapter != null &&
      current.persistence.dirty
    ) {
      const result = await runtime.persistence.save();
      if (!result.ok) return workingSaveErrorMessage(result.error);
    }
    return null;
  }

  async function handleShowCampaign(
    origin: "library" | "newCity" | "city",
  ): Promise<void> {
    if (runtime === null) return;
    await renameInFlight;
    if (runtime === null) return;
    beginPersistenceMutation();
    // A chapter city's finish mark can still be unsaved (a failed immediate
    // save, or a save already in flight). Flush it before showing the list
    // that reads the chapter state, and keep the menu closed if it fails.
    if (origin === "city") {
      const saveError = await flushChapterForCampaign();
      if (runtime === null) return;
      if (saveError !== null) {
        cityActionError = saveError;
        return;
      }
    }
    campaignError = null;
    campaignOrigin = origin;
    // Chapter actions need fresh saved metadata: drop the cached list so the
    // screen shows loading (or a retryable error) until the read settles.
    cities = null;
    openMenu = "campaign";
    void refreshCities();
  }

  async function handleChapterBackToCampaign(): Promise<void> {
    if (runtime === null || chapterResultsPending) return;
    if (runtime.getSnapshot().persistence.busy) return;
    chapterResultsPending = true;
    try {
      await renameInFlight;
      if (runtime === null) return;
      await applyRuntimeResult(() => runtime.closeChapterResults());
      if (runtime === null) return;
      if (runtime.getSnapshot().ui.chapterResultsOpen) return;
      beginPersistenceMutation();
      campaignError = null;
      const saveError = await flushChapterForCampaign();
      if (runtime === null) return;
      // The results card's exit still opens Campaign when that flush fails so
      // the player can leave; the screen then names the save failure.
      if (saveError !== null) {
        campaignError = saveError;
      }
      campaignOrigin = "city";
      cities = null;
      openMenu = "campaign";
      void refreshCities();
    } finally {
      chapterResultsPending = false;
    }
  }

  function handleKeepPlayingChapter(): void {
    if (runtime === null || chapterResultsPending) return;
    if (runtime.getSnapshot().persistence.busy) return;
    chapterResultsPending = true;
    void applyRuntimeResult(() => runtime.keepPlayingChapter())
      .then(() => {
        if (runtime !== null && !runtime.getSnapshot().ui.chapterResultsOpen) {
          focusCanvasAfterCommit();
        }
      })
      .finally(() => {
        chapterResultsPending = false;
      });
  }

  function handleCampaignBack(): void {
    const origin = campaignOrigin;
    if (origin === "city" && snapshot?.state.chapter != null) {
      chapterMusic.prime();
    }
    // Restore the destination explicitly instead of letting the list fallback
    // decide: a refreshed list failure, a written-but-unopened city, or an
    // empty list must not send Back to a different screen.
    openMenu =
      origin === "newCity"
        ? "newCityFirstLaunch"
        : origin === "library"
          ? "library"
          : null;
    campaignOrigin = null;
    campaignError = null;
    void refreshCities();
  }

  function markLoadFailure(
    cityId: string,
    cityName: string,
    cause: Parameters<typeof cityLoadFailureCopy>[1],
  ): void {
    failedIds.add(cityId);
    lastLoadFailure = {
      cityId,
      cityName,
      ...cityLoadFailureCopy(cityName, cause),
    };
  }

  async function handleCampaignContinue(cityId: string): Promise<void> {
    if (runtime === null) return;
    if (cities?.find((city) => city.id === cityId)?.chapter != null) {
      chapterMusic.prime();
    }
    await renameInFlight;
    if (runtime === null) return;
    beginPersistenceMutation();
    campaignError = null;
    const destination = cities?.find((city) => city.id === cityId);
    const result = await runtime.persistence.load(cityId);
    if (result.ok) {
      failedIds.delete(cityId);
      if (lastLoadFailure?.cityId === cityId) lastLoadFailure = null;
      openMenu = null;
      campaignOrigin = null;
      void refreshCities();
      return;
    }
    if (result.error.kind === "loadFailed") {
      markLoadFailure(cityId, destination?.name ?? cityId, result.error.error);
    } else {
      campaignError = workingSaveErrorMessage(result.error);
    }
    void refreshCities(true);
  }

  async function handleCampaignStartChapter(
    chapterId: ChapterId,
  ): Promise<void> {
    if (runtime === null) return;
    chapterMusic.prime();
    await renameInFlight;
    if (runtime === null) return;
    beginPersistenceMutation();
    campaignError = null;
    const result = await runtime.persistence.startChapter(chapterId);
    if (result.ok) {
      openMenu = null;
      campaignOrigin = null;
      firstLaunchNewCityDraft = createNewCityDraft();
      await refreshCities();
      return;
    }
    if (result.error.kind === "loadFailed" && result.error.city !== undefined) {
      markLoadFailure(
        result.error.city.id,
        result.error.city.name,
        result.error.error,
      );
      void refreshCities(true);
      return;
    }
    campaignError = workingSaveErrorMessage(result.error);
    // A refused create-only start (or another action error) can mean the
    // chapter now exists; reload before offering chapter actions again.
    cities = null;
    void refreshCities();
  }

  async function handleCampaignStartOver(cityId: string): Promise<void> {
    if (runtime === null) return;
    chapterMusic.prime();
    await renameInFlight;
    if (runtime === null) return;
    const destination = cities?.find((city) => city.id === cityId);
    beginPersistenceMutation();
    campaignError = null;
    const result = await runtime.persistence.startChapter("westEnd", cityId);
    if (result.ok) {
      failedIds.delete(cityId);
      failedIds.delete(result.value.id);
      if (
        lastLoadFailure !== null &&
        (lastLoadFailure.cityId === cityId ||
          lastLoadFailure.cityId === result.value.id)
      ) {
        lastLoadFailure = null;
      }
      openMenu = null;
      campaignOrigin = null;
      firstLaunchNewCityDraft = createNewCityDraft();
      await refreshCities();
      return;
    }
    if (result.error.kind === "loadFailed") {
      const failedCity = result.error.city;
      markLoadFailure(
        failedCity?.id ?? cityId,
        failedCity?.name ?? destination?.name ?? cityId,
        result.error.error,
      );
      void refreshCities(true);
    } else {
      campaignError = workingSaveErrorMessage(result.error);
      cities = null;
      void refreshCities();
    }
  }

  async function handleLoadCity(cityId: string): Promise<void> {
    if (runtime === null) return;
    if (cities?.find((city) => city.id === cityId)?.chapter != null) {
      chapterMusic.prime();
    }
    await renameInFlight;
    if (runtime === null) return;
    beginPersistenceMutation();
    // Capture the destination's displayed name before the load: a failed
    // open names this city in the session card even if a later refresh
    // reorders the list.
    const destination = cities?.find((city) => city.id === cityId);
    const result = await runtime.persistence.load(cityId);
    // A rename's trailing refresh can still be in flight when the load
    // lands; superseding it without a replacement leaves the library
    // showing the pre-rename name. Re-read so the list is fresh. A failed
    // destination also refreshes — the dirty pre-save already advanced the
    // old city's durable savedAt — with the list error channel suppressed
    // so the destination error stays what the player sees.
    if (result.ok) {
      openMenu = null;
      void refreshCities();
    } else {
      if (result.error.kind === "loadFailed") {
        // Only a returned loadFailed marks the id and owns the card; busy,
        // unavailable and switchSaveFailed keep their existing surfaces.
        const cityName = destination?.name ?? cityId;
        markLoadFailure(cityId, cityName, result.error.error);
      } else if (result.error.kind === "busy") {
        cityActionError = workingSaveErrorMessage(result.error);
      }
      void refreshCities(true);
    }
  }

  async function handleSaveCity(): Promise<void> {
    if (runtime === null) return;
    // A rename committed just ahead of the click (an Enter commit, or the
    // panel's flush) still holds the persistence gate; wait for it rather
    // than being refused as busy — the same contract as handleLoadCity.
    await renameInFlight;
    if (runtime === null) return;
    cityActionError = null;
    const result = await runtime.persistence.save();
    if (result.ok) await refreshCities();
  }

  async function handleRenameCity(
    cityId: string,
    name: string,
  ): Promise<boolean> {
    if (runtime === null) return false;
    // Rename editors are disabled while persistence is busy; a stray commit
    // (e.g. a programmatic blur) still must not overlap a save.
    if (runtime.getSnapshot().persistence.busy) return false;
    beginPersistenceMutation();
    // renameInFlight covers only the rename write — the operation holding
    // the persistence gate. The trailing refreshCities() stays on the
    // rename's own promise so commit callers keep a fresh list, but
    // Load/Save awaiting the gate must not stall on the library read. The
    // local summary is patched from the write's own result inside the same
    // microtask, so a Load resuming on the write already sees the new name
    // even while the refresh is still in flight.
    const op = runtime.persistence.renameCity(cityId, name).then((result) => {
      if (result.ok && cities !== null) {
        cities = cities.map((city) =>
          city.id === result.value.id ? result.value : city,
        );
      }
      return result.ok;
    });
    renameInFlight = op;
    try {
      const ok = await op;
      if (ok) await refreshCities();
      return ok;
    } finally {
      if (renameInFlight === op) renameInFlight = null;
    }
  }

  async function handleDeleteCity(cityId: string): Promise<void> {
    if (runtime === null) return;
    beginPersistenceMutation();

    const deletingActive = snapshot?.persistence.activeCity?.id === cityId;
    if (deletingActive) {
      cities = null;
    }

    const result = await runtime.persistence.deleteCity(cityId);
    if (!result.ok) {
      if (deletingActive) await refreshCities();
      return;
    }

    // Only a successful delete drops the session mark; a failed delete
    // keeps the badge so the row still warns it cannot be opened. Drop the
    // summary first: clearing the mark while the deleted city is still
    // listed would immediately re-target Continue at it until the refresh
    // lands.
    if (cities !== null) {
      cities = cities.filter((city) => city.id !== cityId);
    }
    failedIds.delete(cityId);
    if (openMenu === "library") openMenu = null;

    await refreshCities();
  }

  async function applyRuntimeResult(
    getResult: () => RuntimeCommandResult,
  ): Promise<void> {
    // Accept a thunk (not the already-invoked result) so a synchronous throw
    // from the controller method (e.g. a guard firing before it returns a
    // promise) is caught here and surfaced as `shellError`, instead of
    // escaping unhandled. The call happens inside the try block.
    try {
      setSnapshot(await getResult());
    } catch (err) {
      shellError =
        err instanceof Error ? err.message : "Runtime command failed";
    }
  }

  function handleSetCommandDestination(
    destination: CommandDestination | null,
  ): void {
    // Every shelf-driven change clears any topbar-DATA return focus; the
    // topbar opener below re-arms it only if Data actually opened (a
    // draft-blocked attempt leaves the destination on Lines).
    dataOpenedFromTopbar = false;
    if (runtime !== null) {
      setSnapshot(runtime.setCommandDestination(destination));
    }
  }

  function handleOpenDataFromTopbar(): void {
    handleSetCommandDestination("data");
    dataOpenedFromTopbar = snapshot?.ui.activeCommandDestination === "data";
  }

  function focusCanvasAfterCommit(): void {
    void tick().then(() => gameCanvas?.focus());
  }

  function focusShelfAfterClose(destination: CommandDestination): void {
    void tick().then(() => commandShelf?.focusDestination(destination));
  }

  function focusAfterCommandClose(destination: CommandDestination): void {
    const returnToTopbar = destination === "data" && dataOpenedFromTopbar;
    dataOpenedFromTopbar = false;
    if (returnToTopbar) {
      void tick().then(() => topbar?.focusTrips());
    } else {
      focusShelfAfterClose(destination);
    }
  }

  function handleCloseCommandPanel(destination: CommandDestination): void {
    if (runtime === null) return;
    setSnapshot(runtime.setCommandDestination(null));
    focusAfterCommandClose(destination);
  }

  function handleTogglePause(): void {
    if (runtime !== null) {
      void applyRuntimeResult(() => runtime.togglePause());
    }
  }

  function handleToggleChapterMusic(): void {
    musicEnabled = chapterMusic.toggle();
  }

  function handleSetSpeed(speed: 1 | 2 | 4): void {
    if (runtime !== null) {
      void applyRuntimeResult(() => runtime.setSpeed(speed));
    }
  }

  function handleSetTool(tool: Tool): void {
    if (runtime !== null) {
      setSnapshot(runtime.setTool(tool));
    }
  }

  function handleRotateBuilding(): void {
    if (runtime !== null) {
      setSnapshot(runtime.rotateBuilding());
    }
  }

  function handleSetBuildGroup(group: BuildGroup | null): void {
    if (runtime !== null) {
      setSnapshot(runtime.setBuildGroup(group));
    }
  }

  function handleSetGoalsCardFolded(folded: boolean): void {
    if (runtime !== null) {
      setSnapshot(runtime.setGoalsCardFolded(folded));
    }
  }

  function handleGoalsCardHeightChange(height: number): void {
    goalsCardHeight = height;
  }

  function handleSelectBuildItem(action: BuildItemAction): void {
    if (runtime === null) {
      return;
    }
    if (action.kind === "road") {
      setSnapshot(runtime.armRoad(action.roadPreset));
    } else if (action.kind === "roundabout") {
      setSnapshot(runtime.armRoundabout(action.size));
    } else if (action.kind === "track") {
      setSnapshot(runtime.setTool("track"));
    } else if (action.kind === "removeTrack") {
      setSnapshot(runtime.setTool("removeTrack"));
    } else if (action.kind === "tool") {
      setSnapshot(runtime.setTool(action.tool));
    } else if (action.kind === "area") {
      setSnapshot(runtime.setArea(action.area));
    } else {
      setSnapshot(runtime.setBuilding(action.building));
    }
    focusCanvasAfterCommit();
  }

  function handleSetOverlay(overlay: Overlay | null): void {
    if (runtime !== null) {
      setSnapshot(runtime.setOverlay(overlay));
    }
  }

  function handleAssignRouteToPlatform(
    nodeId: string,
    routeId: string,
    platformId: string,
  ): void {
    if (runtime !== null) {
      void applyRuntimeResult(() =>
        runtime.assignRouteToPlatform(nodeId, routeId, platformId),
      );
    }
  }

  function handleSelectRouteWaypoint(
    index: number | null,
    interaction: RouteDraft["interaction"],
  ): void {
    if (runtime !== null) {
      setSnapshot(runtime.selectRouteWaypoint(index, interaction));
    }
  }

  function handleRemoveRouteWaypoint(): void {
    if (runtime !== null) {
      setSnapshot(runtime.removeRouteWaypoint());
    }
  }

  function handleUndoRouteDraft(): void {
    if (runtime !== null) {
      setSnapshot(runtime.undoRouteDraft());
    }
  }

  function handleRedoRouteDraft(): void {
    if (runtime !== null) {
      setSnapshot(runtime.redoRouteDraft());
    }
  }

  function handleMoveRouteWaypoint(delta: -1 | 1): void {
    if (runtime !== null) {
      setSnapshot(runtime.moveRouteWaypoint(delta));
    }
  }

  function handleReverseRouteDraft(): void {
    if (runtime !== null) {
      setSnapshot(runtime.reverseRouteDraft());
    }
  }

  function handleSetRoutePattern(pattern: ServicePattern): void {
    if (runtime !== null) {
      setSnapshot(runtime.setRoutePattern(pattern));
    }
  }

  function handleSaveRouteDraft(): void {
    if (runtime !== null) {
      void applyRuntimeResult(() => runtime.saveRouteDraft());
    }
  }

  function handleCancelRouteDraft(): void {
    if (runtime !== null) {
      setSnapshot(runtime.cancelRouteDraft());
    }
  }

  function handleReloadRouteDraft(): void {
    if (runtime !== null) {
      setSnapshot(runtime.reloadRouteDraft());
    }
  }

  function handleStartRouteEdit(routeId: string): void {
    if (runtime !== null) {
      setSnapshot(runtime.startRouteEdit(routeId));
    }
  }

  function handleSelectRoute(routeId: string | null): void {
    if (runtime !== null) {
      setSnapshot(runtime.selectRoute(routeId));
    }
  }

  function handleRenameRoute(routeId: string, name: string): void {
    if (runtime !== null) {
      void applyRuntimeResult(() => runtime.renameRoute(routeId, name));
    }
  }

  function handleRecolorRoute(routeId: string, color: string): void {
    if (runtime !== null) {
      void applyRuntimeResult(() => runtime.recolorRoute(routeId, color));
    }
  }

  function handleToggleRouteActive(routeId: string): void {
    if (runtime !== null) {
      void applyRuntimeResult(() => runtime.toggleRouteActive(routeId));
    }
  }

  // Set-target and Deploy join the same per-line latch as Add/Retire so a
  // card's target stepper and Deploy disable while that line's command is
  // in flight — no deploying against a stale quote and no stepping a
  // target while a deploy authorizes.
  function handleSetServiceTargetHeadway(
    lineId: string,
    targetHeadwaySeconds: number,
  ): Promise<void> {
    return runServiceAction(lineId, (id) =>
      runtime !== null
        ? applyRuntimeResult(() =>
            runtime.setServiceTargetHeadway(id, targetHeadwaySeconds),
          )
        : Promise.resolve(),
    );
  }

  function handleDeployInitialFleet(lineId: string): Promise<void> {
    return runServiceAction(lineId, (id) =>
      runtime !== null
        ? applyRuntimeResult(() => runtime.deployInitialFleet(id))
        : Promise.resolve(),
    );
  }

  // One in-flight service action (add/retire/target/deploy) per route id.
  // The guard lives in the shell —
  // a latch inside LinesPanel would reset when switching command
  // destinations unmounts the panel mid-flight — and it holds until that
  // route's own command settles: ticks and hover publishes rebuild `routes`
  // on every publish, so the guard must not key off it.
  let pendingServiceActions = $state<Record<string, boolean>>({});

  function runServiceAction(
    routeId: string,
    dispatch: (routeId: string) => Promise<void>,
  ): Promise<void> {
    if (pendingServiceActions[routeId]) return Promise.resolve();
    pendingServiceActions[routeId] = true;
    return dispatch(routeId).finally(() => {
      delete pendingServiceActions[routeId];
    });
  }

  function handleAddServiceVehicle(lineId: string): Promise<void> {
    return runServiceAction(lineId, (id) =>
      runtime !== null
        ? applyRuntimeResult(() => runtime.addServiceVehicle(id))
        : Promise.resolve(),
    );
  }

  function handleRetireServiceVehicle(lineId: string): Promise<void> {
    return runServiceAction(lineId, (id) =>
      runtime !== null
        ? applyRuntimeResult(() => runtime.retireServiceVehicle(id))
        : Promise.resolve(),
    );
  }

  function handleDeleteRoute(routeId: string): void {
    if (runtime !== null) {
      void applyRuntimeResult(() => runtime.deleteRoute(routeId));
    }
  }

  function handleFocusRouteFailure(routeId: string, legIndex: number): void {
    if (runtime !== null) {
      setSnapshot(runtime.focusRouteFailure(routeId, legIndex));
    }
  }

  function handleFocusWaitLocation(routeId: string, nodeId: string): void {
    if (runtime !== null) {
      setSnapshot(runtime.focusWaitLocation(routeId, nodeId));
    }
  }

  function handleOpenServiceControls(routeId: string): void {
    if (runtime !== null) {
      setSnapshot(runtime.openServiceControls(routeId));
    }
  }

  function handleShellError(message: string): void {
    shellError = message;
  }

  function isTextInput(target: EventTarget | null): boolean {
    return (
      target instanceof HTMLElement &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    );
  }

  /** Arrow keys pan only when the map (or nothing in particular) has focus,
   *  so they keep moving through lists and selects elsewhere. */
  function isMapKeyTarget(target: EventTarget | null): boolean {
    return (
      target === document.body ||
      target === document.documentElement ||
      (target instanceof Element && target.closest(".board") !== null)
    );
  }

  const PAN_KEYS: Record<string, { x: number; y: number }> = {
    ArrowLeft: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 },
    ArrowUp: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 },
  };

  function handleCancelOrEscape(): void {
    if (shellError || runtime === null) {
      return;
    }
    const previousSnapshot = snapshot;
    const previousDestination = previousSnapshot?.ui.activeCommandDestination;
    const nextSnapshot = runtime.handleEscape();
    setSnapshot(nextSnapshot);

    if (
      previousDestination !== null &&
      previousDestination !== undefined &&
      previousSnapshot?.ui.routeDraft === null &&
      nextSnapshot.ui.activeCommandDestination === null
    ) {
      focusAfterCommandClose(previousDestination);
    }
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (shellError || runtime === null || event.isComposing) {
      return;
    }
    // Game shortcuts (including Escape, pause, camera and build keys) are off
    // in every menu, behind the results card, and whenever no city is open.
    if (
      openMenu !== null ||
      snapshot?.persistence.activeCity == null ||
      snapshot?.ui.chapterResultsOpen === true
    ) {
      return;
    }

    if (event.key === "Escape") {
      // An in-flight drag is abandoned first (spec §C/§G): drop the preview
      // line but keep the active tool and drawer so the player can resume
      // building. A subsequent Escape (no drag in flight) falls through to the
      // full reset below.
      // Escape mirrors the Cancel button (its label is "Cancel · Esc"). Respect
      // the same canCancel gate so Escape can't fire a reset when Cancel is
      // disabled (bare inspect with no in-flight draft, building, or overlay) —
      // otherwise it would silently jump the drawer to "Brief" while the button
      // looks dead.
      handleCancelOrEscape();
      return;
    }

    const targetIsInput = isTextInput(event.target);
    const key = event.key.toLowerCase();
    const routeDraftActive =
      snapshot !== null && snapshot.ui.routeDraft !== null;
    const routeDraftHasSelectedWaypoint =
      snapshot !== null &&
      snapshot.ui.routeDraft !== null &&
      snapshot.ui.routeDraft.selectedIndex !== null;

    if (
      !targetIsInput &&
      routeDraftActive &&
      (event.metaKey || event.ctrlKey) &&
      key === "z"
    ) {
      event.preventDefault();
      setSnapshot(
        event.shiftKey ? runtime.redoRouteDraft() : runtime.undoRouteDraft(),
      );
      return;
    }

    if (
      !targetIsInput &&
      routeDraftActive &&
      (event.metaKey || event.ctrlKey) &&
      key === "y"
    ) {
      event.preventDefault();
      setSnapshot(runtime.redoRouteDraft());
      return;
    }

    if (
      !targetIsInput &&
      routeDraftHasSelectedWaypoint &&
      (event.key === "Delete" || event.key === "Backspace")
    ) {
      event.preventDefault();
      setSnapshot(runtime.removeRouteWaypoint());
      return;
    }

    if (
      !targetIsInput &&
      snapshot?.persistence.activeCity != null &&
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      !event.repeat &&
      key === "z"
    ) {
      event.preventDefault();
      void applyRuntimeResult(() => runtime.undoLastBuild());
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey || targetIsInput) {
      return;
    }

    if (snapshot?.persistence.activeCity != null) {
      const pan = PAN_KEYS[event.key];
      if (
        pan !== undefined &&
        !event.defaultPrevented &&
        isMapKeyTarget(event.target)
      ) {
        event.preventDefault();
        setSnapshot(runtime.adjustCamera({ kind: "pan", ...pan }));
        return;
      }
      if (key === "+" || key === "=") {
        setSnapshot(runtime.adjustCamera({ kind: "zoomIn" }));
        return;
      }
      if (key === "-" || key === "_") {
        setSnapshot(runtime.adjustCamera({ kind: "zoomOut" }));
        return;
      }
      if (key === "0") {
        setSnapshot(runtime.adjustCamera({ kind: "fit" }));
        return;
      }
    }

    if (key === BUILD_KEY) {
      const next =
        snapshot?.ui.activeCommandDestination === "build" ? null : "build";
      handleSetCommandDestination(next);
      return;
    }
    if (key === ROTATE_KEY) {
      if (snapshot?.ui.selectedBuilding != null) {
        setSnapshot(runtime.rotateBuilding());
      } else {
        setSnapshot(runtime.setTool("road"));
      }
      return;
    }
    if (key === TRACK_KEY) {
      setSnapshot(runtime.setTool("track"));
      return;
    }
    if (key === DEMOLISH_KEY) {
      setSnapshot(runtime.setTool("remove"));
      return;
    }
    if (key === SELECT_KEY) {
      setSnapshot(runtime.setTool("inspect"));
      return;
    }
    if (
      key === PAUSE_KEY &&
      snapshot?.persistence.activeCity != null &&
      !event.repeat
    ) {
      event.preventDefault();
      handleTogglePause();
      return;
    }

    // An open Build leaf group owns 1–9; the category grid and every other
    // destination leave digit keys inert. Do not filter on event.shiftKey:
    // layouts like AZERTY, Czech and Slovak require Shift to type digits.
    if (
      !routeDraftActive &&
      !event.repeat &&
      snapshot?.ui.activeCommandDestination === "build" &&
      snapshot.ui.activeBuildGroup !== null
    ) {
      const openGroup = findBuildGroup(snapshot.ui.activeBuildGroup);
      const item =
        openGroup === null
          ? undefined
          : findBuildGroupShortcutItem(openGroup, key);
      if (item !== undefined) {
        event.preventDefault();
        handleSelectBuildItem(item.action);
        return;
      }
    }
  }

  $effect(() => {
    chapterMusic.setActive(chapterMusicActive);
  });

  $effect(() => {
    snapshot = runtime?.getSnapshot() ?? null;
  });

  $effect(() => {
    if (error !== null) {
      shellError = error;
    }
  });

  $effect(() => {
    if (shellError !== null && runtime !== null) {
      stopPersistenceLifecycle?.();
      runtime.dispose();
    }
  });

  // Measure the stage synchronously when the workspace layout changes (such as
  // opening or closing a dock) so the Inspector does not spend a frame at the
  // previous stage width waiting for ResizeObserver.
  $effect(() => {
    void openMenu;
    void snapshot?.persistence.activeCity;
    void snapshot?.ui.activeCommandDestination;
    if (stageEl === null) return;
    stageWidth = stageEl.clientWidth;
    stageHeight = stageEl.clientHeight;
  });

  onMount(() => {
    if (!shellError && runtime !== null) {
      const currentRuntime = runtime;
      const timer = window.setInterval(() => {
        nowMs = Date.now();
      }, 1000);
      let unmounted = false;
      let unlisten: (() => void) | undefined;
      const beforeUnload = (event: BeforeUnloadEvent): void => {
        // Only unsaved player edits prompt: clock/tick progress stays on
        // the durable `dirty` bit for autosave and the native close-save
        // path, and a failed clock-only save never prompts either.
        if (currentRuntime.getSnapshot().persistence.playerDirty) {
          event.preventDefault();
          event.returnValue = "";
        }
      };
      if (isTauriRuntime()) {
        void getCurrentWindow()
          .onCloseRequested(async (event) => {
            const persistence = currentRuntime.getSnapshot().persistence;
            if (!persistence.dirty) {
              closeEscape = null;
              return;
            }
            if (
              closeEscape !== null &&
              sameCityVersion(closeEscape, persistence.activeCity)
            ) {
              closeEscape = null;
              return;
            }
            const identity: CloseCityVersion = {
              id: persistence.activeCity?.id,
              savedAt: persistence.activeCity?.savedAt,
            };
            try {
              if (
                !persistence.busy &&
                (await currentRuntime.persistence.save()).ok
              )
                return;
            } catch {
              // A rejected save must not close the window.
            }
            event.preventDefault();
            const current = currentRuntime.getSnapshot().persistence;
            closeEscape =
              current.dirty && sameCityVersion(identity, current.activeCity)
                ? identity
                : null;
          })
          .then((stop) => {
            if (unmounted) stop();
            else unlisten = stop;
          })
          .catch((err: unknown) => {
            if (!unmounted) {
              console.warn("Could not protect unsaved changes on close.", err);
            }
          });
      } else {
        window.addEventListener("beforeunload", beforeUnload);
      }
      stopPersistenceLifecycle = () => {
        if (unmounted) return;
        unmounted = true;
        unlisten?.();
        window.removeEventListener("beforeunload", beforeUnload);
        window.clearInterval(timer);
      };
      const unsubscribe = runtime.subscribe((nextSnapshot: RuntimeSnapshot) => {
        setSnapshot(nextSnapshot);
      });

      runtime.start();
      void refreshCities();

      return () => {
        stopPersistenceLifecycle?.();
        unsubscribe();
        // Dispose (not just stop) so this runtime becomes terminal
        // synchronously. A mere `stop()` leaves the runtime alive — the canvas
        // loop can be restarted and pending work can still settle. After
        // disposal, late work cannot render or publish.
        runtime.dispose();
      };
    }
  });
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if shellError || runtime === null}
  <main class="shell" data-testid="game-shell">
    <div class="shell-error" role="alert">
      <strong>Shell Error:</strong>
      {shellError ?? "Runtime unavailable"}
      <button
        type="button"
        class="shell-error-reload"
        data-testid="shell-error-reload"
        onclick={() => window.location.reload()}
      >
        Reload
      </button>
    </div>
  </main>
{:else if openMenu === "newCity"}
  <NewCityScreen
    busy={snapshot?.persistence.busy ?? false}
    {cities}
    error={newCityError}
    onCreate={(request) => void handleCreateCity(request)}
    onCancel={handleCancelNewCity}
  />
{:else if openMenu === "campaign"}
  <CampaignScreen
    {cities}
    backLabel={campaignBackLabel}
    busy={snapshot?.persistence.busy ?? false}
    error={campaignError ?? cityError}
    loadFailure={lastLoadFailure}
    onBack={handleCampaignBack}
    onStartChapter={(chapterId) => handleCampaignStartChapter(chapterId)}
    onContinue={(cityId) => handleCampaignContinue(cityId)}
    onStartOver={(cityId) => handleCampaignStartOver(cityId)}
    onRetry={cityListError === null ? undefined : () => void refreshCities()}
  />
{:else if firstLaunchNewCityVisible}
  <NewCityScreen
    busy={snapshot?.persistence.busy ?? false}
    {cities}
    error={newCityError}
    onCreate={(request) => void handleCreateCity(request)}
    onOpenCampaign={() => void handleShowCampaign("newCity")}
    bind:draft={firstLaunchNewCityDraft}
  />
{:else if snapshot?.persistence.activeCity == null}
  <CityLibraryScreen
    {cities}
    activeCityId={null}
    {lastPlayedCityId}
    failedCityIds={failedIds}
    loadFailure={lastLoadFailure}
    busy={snapshot?.persistence.busy ?? false}
    error={cityError}
    onContinue={(cityId) => void handleLoadCity(cityId)}
    onLoad={(cityId) => void handleLoadCity(cityId)}
    onRename={handleRenameCity}
    onDelete={(cityId) => void handleDeleteCity(cityId)}
    onNewCity={handleShowNewCity}
    onCampaign={() => void handleShowCampaign("library")}
    onRetry={cityListError === null ? undefined : () => void refreshCities()}
  />
{:else}
  <main
    class="shell"
    data-testid="game-shell"
    data-command-destination={snapshot?.ui.activeCommandDestination ?? "none"}
    style={`--hud-top: ${HUD_INSET.top}px; --hud-bottom: ${HUD_INSET.bottom}px; --goals-card-clear: ${GOALS_CARD_MARGIN * 2 + GOALS_CARD_WIDTH}px;`}
  >
    {#if snapshot !== null}
      {@const currentSnapshot = snapshot}
      <div class="game-workspace">
        <Topbar
          bind:this={topbar}
          shell={snapshot.shell.topbar}
          command={snapshot.shell.command}
          cityName={snapshot.persistence.activeCity?.name ?? ""}
          campaignCity={snapshot.state.chapter !== null ||
            snapshot.persistence.activeCity?.chapter != null}
          busy={snapshot.persistence.busy}
          {status}
          paused={snapshot.state.paused}
          speed={snapshot.state.speed}
          onTogglePause={handleTogglePause}
          onSetSpeed={handleSetSpeed}
          onRetrySave={() => void handleSaveCity()}
          onOpenData={handleOpenDataFromTopbar}
        />

        <div
          bind:this={stageEl}
          class="game-stage"
          data-testid="game-stage"
          bind:clientWidth={stageWidth}
          bind:clientHeight={stageHeight}
        >
          {#key currentSnapshot.persistence.activeCity?.id}
            <GameCanvas
              bind:this={gameCanvas}
              {runtime}
              {snapshot}
              onShellError={handleShellError}
              {musicEnabled}
              onToggleMusic={handleToggleChapterMusic}
              occluder={goalsCardOccluder}
            />
          {/key}

          {#if snapshot.state.chapter !== null}
            <GoalsCard
              chapter={snapshot.state.chapter}
              folded={snapshot.ui.goalsCardFolded}
              mapWidth={stageWidth}
              onSetFolded={handleSetGoalsCardFolded}
              onHeightChange={handleGoalsCardHeightChange}
            />
          {/if}

          {#if snapshot.shell.inspector !== null}
            <InspectPanel
              inspector={snapshot.shell.inspector}
              selectedId={snapshot.ui.selectedId}
              map={snapshot.state.map}
              camera={snapshot.camera}
              {stageWidth}
              {stageHeight}
              leftInset={goalsInset}
              occluder={goalsCardOccluder}
              onAssignRouteToPlatform={handleAssignRouteToPlatform}
              onOpenServiceControls={handleOpenServiceControls}
              onClose={handleClearSelection}
            />
          {/if}

          <!-- Shared stage-local notification stack: ActionFeedback, the
               draft-blocked hint and the day-end notice (last) stack in one
               top-centre band. The wrapper owns the band coordinates; the
               slots are ordinary full-width rows, so an empty slot adds zero
               vertical space and a visible card keeps the band's original
               top position. -->
          <div
            class={`stage-notices${currentSnapshot.state.chapter !== null ? " stage-notices--chapter" : ""}`}
          >
            <ActionFeedback
              feedback={snapshot.shell.actionFeedback}
              onDismiss={handleDismissRejection}
            />

            <!-- Draft-blocked command hint: permanently mounted polite live
                 region in the same top-centre band as ActionFeedback (which is
                 suppressed while a draft is open). Text renders only while a
                 blocked attempt is outstanding, even with the dock closed. -->
            <div
              class="action-feedback-slot"
              role="status"
              aria-live="polite"
              data-testid="route-draft-blocked-notice"
            >
              {#if snapshot.shell.routeDraft?.commandBlocked === true}
                <span class="card route-draft-blocked"
                  >Save or cancel this line before changing commands</span
                >
              {/if}
            </div>

            <DayEndNotice message={snapshot.shell.dayEndNotice} />
          </div>

          <CommandShelf
            bind:this={commandShelf}
            command={currentSnapshot.shell.command}
            onSetDestination={handleSetCommandDestination}
            onSetTool={(tool) => handleSetTool(tool)}
          />
        </div>

        {#if currentSnapshot.ui.activeCommandDestination !== null}
          <div class="workspace-dock" data-testid="workspace-dock">
            {#if currentSnapshot.ui.activeCommandDestination === "build"}
              <CommandPanel
                destination="build"
                title="Build"
                canClose={currentSnapshot.ui.routeDraft === null}
                onClose={() => handleCloseCommandPanel("build")}
              >
                <BuildPanel
                  activeBuildGroup={currentSnapshot.ui.activeBuildGroup}
                  activeTool={currentSnapshot.ui.activeTool}
                  selectedArea={currentSnapshot.ui.selectedArea}
                  selectedBuilding={currentSnapshot.ui.selectedBuilding}
                  roadPreset={currentSnapshot.ui.roadPreset}
                  roundaboutSize={currentSnapshot.ui.roundaboutSize}
                  buildingRotation={currentSnapshot.ui.buildingRotation}
                  budget={currentSnapshot.state.budget}
                  economyPreset={currentSnapshot.state.rules.economyPreset}
                  onSetBuildGroup={handleSetBuildGroup}
                  onSelectItem={handleSelectBuildItem}
                  onRotateBuilding={handleRotateBuilding}
                />
              </CommandPanel>
            {:else if currentSnapshot.ui.activeCommandDestination === "lines"}
              {#snippet linesBadge()}
                <span
                  class="route-mode-badge"
                  style:--route-color={currentSnapshot.shell.routeDraft
                    ?.color ?? "var(--accent)"}
                  title={currentSnapshot.shell.routeDraft?.name ??
                    (currentSnapshot.shell.routeDraft?.mode === "metro"
                      ? "Metro"
                      : "Bus")}
                  data-testid="route-draft-badge"
                >
                  <span class="route-mode-badge-dot" aria-hidden="true"></span>
                  <span class="route-mode-badge-label"
                    >{currentSnapshot.shell.routeDraft?.name ??
                      (currentSnapshot.shell.routeDraft?.mode === "metro"
                        ? "Metro"
                        : "Bus")}</span
                  >
                </span>
              {/snippet}
              {#snippet linesFooter()}
                {#if currentSnapshot.shell.routeDraft !== null}
                  <RouteEditorFooter
                    editor={currentSnapshot.shell.routeDraft}
                    onSave={handleSaveRouteDraft}
                    onCancel={handleCancelRouteDraft}
                    onReload={handleReloadRouteDraft}
                  />
                {/if}
              {/snippet}
              <CommandPanel
                destination="lines"
                title={currentSnapshot.shell.routeDraft?.title ?? "Lines"}
                closeLabel="Close Lines"
                canClose={true}
                onClose={() => handleCloseCommandPanel("lines")}
                badge={currentSnapshot.shell.routeDraft !== null
                  ? linesBadge
                  : undefined}
                footer={currentSnapshot.shell.routeDraft !== null
                  ? linesFooter
                  : undefined}
              >
                <LinesPanel
                  activeTool={currentSnapshot.ui.activeTool}
                  selectedBuilding={currentSnapshot.ui.selectedBuilding}
                  routeDraft={currentSnapshot.shell.routeDraft}
                  routes={currentSnapshot.shell.routes}
                  busy={currentSnapshot.persistence.busy}
                  onSetTool={(tool) => handleSetTool(tool)}
                  onSelectWaypoint={handleSelectRouteWaypoint}
                  onRemove={handleRemoveRouteWaypoint}
                  onUndo={handleUndoRouteDraft}
                  onRedo={handleRedoRouteDraft}
                  onMove={handleMoveRouteWaypoint}
                  onReverse={handleReverseRouteDraft}
                  onPattern={handleSetRoutePattern}
                  onRenameRoute={handleRenameRoute}
                  onRecolorRoute={handleRecolorRoute}
                  onToggleRouteActive={handleToggleRouteActive}
                  onDeleteRoute={handleDeleteRoute}
                  onFocusRouteFailure={handleFocusRouteFailure}
                  onEditRoute={handleStartRouteEdit}
                  onSelectRoute={handleSelectRoute}
                  onFocusWaitLocation={handleFocusWaitLocation}
                  onSetServiceTargetHeadway={handleSetServiceTargetHeadway}
                  onDeployInitialFleet={handleDeployInitialFleet}
                  onAddServiceVehicle={handleAddServiceVehicle}
                  onRetireServiceVehicle={handleRetireServiceVehicle}
                  {pendingServiceActions}
                />
              </CommandPanel>
            {:else if currentSnapshot.ui.activeCommandDestination === "data"}
              <CommandPanel
                destination="data"
                title="Data"
                canClose={currentSnapshot.ui.routeDraft === null}
                onClose={() => handleCloseCommandPanel("data")}
              >
                <DataPanel
                  activeOverlay={currentSnapshot.ui.activeOverlay}
                  metrics={currentSnapshot.shell.topbar}
                  onSetOverlay={handleSetOverlay}
                />
              </CommandPanel>
            {:else if currentSnapshot.ui.activeCommandDestination === "city"}
              {#if currentSnapshot.persistence.activeCity !== null}
                <CommandPanel
                  destination="city"
                  title="City"
                  canClose={currentSnapshot.ui.routeDraft === null}
                  onClose={() => handleCloseCommandPanel("city")}
                >
                  <CityPanel
                    shell={currentSnapshot.shell.city}
                    activeCity={currentSnapshot.persistence.activeCity}
                    {cities}
                    busy={currentSnapshot.persistence.busy}
                    {status}
                    error={cityError}
                    failedCityIds={failedIds}
                    loadFailure={lastLoadFailure}
                    onSave={() => void handleSaveCity()}
                    onLoad={(cityId) => void handleLoadCity(cityId)}
                    onRename={handleRenameCity}
                    onDelete={(cityId) => void handleDeleteCity(cityId)}
                    onNewCity={handleShowNewCity}
                    onCampaign={() => void handleShowCampaign("city")}
                    onRetryList={cityListError === null
                      ? undefined
                      : () => void refreshCities()}
                  />
                </CommandPanel>
              {/if}
            {/if}
          </div>
        {/if}
      </div>

      {#if currentSnapshot.ui.chapterResultsOpen && currentSnapshot.state.chapter !== null}
        <ChapterResultsCard
          gameState={currentSnapshot.state}
          busy={currentSnapshot.persistence.busy || chapterResultsPending}
          onKeepPlaying={handleKeepPlayingChapter}
          onBackToCampaign={() => void handleChapterBackToCampaign()}
        />
      {/if}
    {/if}
  </main>
{/if}
