<script lang="ts">
  import { onDestroy } from "svelte";
  import type { CitySummary } from "../../../persistence/citySaveStore";
  import type { SaveStatus } from "../../../runtime/saveStatus";
  import type { ShellCityState } from "../../../runtime/types";
  import { duplicateCityNameHint } from "../../../domain/cityName";
  import CityList from "../../city/CityList.svelte";
  import CityLoadFailureAlert from "../../city/CityLoadFailureAlert.svelte";
  import InlineNameEditor from "../../city/InlineNameEditor.svelte";

  interface Props {
    shell: ShellCityState;
    activeCity: CitySummary;
    cities: CitySummary[] | null;
    busy: boolean;
    status: SaveStatus;
    error: string | null;
    /** Session-scoped ids of cities that failed to open; their rows are
     *  tinted with a "Can't open" badge and no Load button. */
    failedCityIds: ReadonlySet<string>;
    /** Named card copy for the last failed open, or null. List/action
     *  errors take priority in the same alert slot. cityName lets the card
     *  ellipsize only the name so the suffix and guidance stay visible. */
    loadFailure: { title: string; detail: string; cityName: string } | null;
    onSave: () => void;
    onLoad: (cityId: string) => void;
    onRename: (cityId: string, name: string) => Promise<boolean>;
    onDelete: (cityId: string) => void;
    onNewCity: () => void;
    onCampaign: () => void;
    onRetryList?: () => void;
  }

  let {
    shell,
    activeCity,
    cities,
    busy,
    status,
    error,
    failedCityIds,
    loadFailure,
    onSave,
    onLoad,
    onRename,
    onDelete,
    onNewCity,
    onCampaign,
    onRetryList,
  }: Props = $props();

  let headerNameEditor: { commit: () => Promise<boolean> } | null =
    $state(null);
  let cityList: { flushCityNames: () => Promise<boolean> } | null =
    $state(null);

  // Same contract as CityList and CityLibraryScreen: a deferred flush
  // continuation must not fire its action after the dock panel unmounts —
  // closing the panel mid-flush would otherwise let a late Delete remove a
  // city the user is no longer looking at.
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
  });

  // The Load/New City/Save presses suppress the header editor's blur commit
  // (mousedown.preventDefault), so the click must flush it itself before
  // the action swaps the active city or unmounts the panel — the same
  // contract CityList's Load applies to its row drafts, including gating
  // the action when the rename is refused or fails.
  async function flushHeaderName(): Promise<boolean> {
    return (await headerNameEditor?.commit()) !== false;
  }

  async function handleListLoad(cityId: string): Promise<void> {
    if (!(await flushHeaderName()) || destroyed) return;
    // The list revalidated the id before handing off, but that check ran
    // before this header flush: re-check at the final dispatch so a target
    // that failed or left the list during the panel flush never loads.
    const stillListed = cities?.some((city) => city.id === cityId) ?? false;
    if (stillListed && !failedCityIds.has(cityId)) onLoad(cityId);
  }

  async function handleNewCity(): Promise<void> {
    if ((await cityList?.flushCityNames()) === false || destroyed) return;
    if (!(await flushHeaderName()) || destroyed) return;
    onNewCity();
  }

  async function handleCampaign(): Promise<void> {
    if ((await cityList?.flushCityNames()) === false || destroyed) return;
    if (!(await flushHeaderName()) || destroyed) return;
    onCampaign();
  }

  async function handleSave(): Promise<void> {
    if ((await cityList?.flushCityNames()) === false || destroyed) return;
    if (!(await flushHeaderName()) || destroyed) return;
    onSave();
  }

  // The armed second Delete press also suppresses the header editor's blur
  // commit: CityList already flushed its row drafts, so the confirmed click
  // must run the same header flush before the delete can unmount it.
  async function handleListDelete(cityId: string): Promise<void> {
    if (!(await flushHeaderName()) || destroyed) return;
    // Same final-point revalidation as Load, minus the failed exclusion:
    // Delete is the recovery path for a failed city. Only a populated list
    // can prove the target departed — cities === null means a refresh (or
    // the active city's own delete) is mid-flight, not that it left.
    if (cities !== null && !cities.some((city) => city.id === cityId)) return;
    onDelete(cityId);
  }
</script>

<div class="hud-panel" data-testid="panel-city">
  <section class="panel-section city-section">
    <h3 class="section-head">City</h3>
    <div class="city-title">
      <InlineNameEditor
        bind:this={headerNameEditor}
        value={activeCity.name}
        label={`Rename ${activeCity.name}`}
        disabled={busy}
        testId="active-city-name"
        entityId={activeCity.id}
        validate={cities === null
          ? undefined
          : (draft) => duplicateCityNameHint(draft, cities, activeCity.id)}
        onCommit={(name) => onRename(activeCity.id, name)}
      />
    </div>
    <p class="brief-id">{shell.title}</p>

    <div
      class="city-save-status"
      data-testid="city-save-status"
      data-state={status.state}
    >
      {status.label}
    </div>

    <div class="city-actions">
      <!-- mousedown.preventDefault keeps the press from blurring the name
           editor: a blur-commit would flip busy and eat the click itself. -->
      <button
        type="button"
        class="btn"
        disabled={busy}
        onmousedown={(event) => event.preventDefault()}
        onclick={() => void handleSave()}
      >
        {busy ? "Working…" : "Save Now"}
      </button>
      <button
        type="button"
        class="btn"
        disabled={busy}
        onmousedown={(event) => event.preventDefault()}
        onclick={() => void handleNewCity()}>New City</button
      >
      <button
        type="button"
        class="btn"
        disabled={busy}
        onmousedown={(event) => event.preventDefault()}
        onclick={() => void handleCampaign()}>Campaign</button
      >
    </div>

    {#if error !== null}
      <p class="city-action-error" role="alert">{error}</p>
    {:else if loadFailure !== null}
      <CityLoadFailureAlert
        title={loadFailure.title}
        detail={loadFailure.detail}
        cityName={loadFailure.cityName}
      />
    {/if}
    {#if onRetryList !== undefined}
      <button
        type="button"
        class="btn"
        disabled={busy}
        onmousedown={(event) => event.preventDefault()}
        onclick={onRetryList}
      >
        Retry city list
      </button>
    {/if}

    <dl class="city-overview">
      <div class="dispatch-row">
        <dt class="dispatch-key">Template</dt>
        <dd class="dispatch-val">{shell.template}</dd>
      </div>
      <div class="dispatch-row">
        <dt class="dispatch-key">Simulation</dt>
        <dd class="dispatch-val dispatch-val--mono">{shell.simulation}</dd>
      </div>
      <div class="dispatch-row">
        <dt class="dispatch-key">Population</dt>
        <dd class="dispatch-val dispatch-val--mono">{shell.population}</dd>
      </div>
      <div class="dispatch-row">
        <dt class="dispatch-key">Lines</dt>
        <dd class="dispatch-val dispatch-val--mono">{shell.lineCount}</dd>
      </div>
      <div class="dispatch-row">
        <dt class="dispatch-key">Network</dt>
        <dd class="dispatch-val dispatch-val--mono">{shell.networkSummary}</dd>
      </div>
    </dl>

    {#if cities !== null}
      <section class="city-local-list" aria-label="Local cities">
        <CityList
          bind:this={cityList}
          {cities}
          activeCityId={activeCity.id}
          {busy}
          {failedCityIds}
          activeNameReadOnly
          onLoad={handleListLoad}
          {onRename}
          onDelete={handleListDelete}
        />
      </section>
    {/if}
  </section>
</div>
