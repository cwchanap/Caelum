<script lang="ts">
  import { onDestroy } from "svelte";
  import keyArt from "../../assets/sunny-diorama/menu/city-library.webp";
  import appIcon from "../../assets/sunny-diorama/brand/app-icon.png";
  import { SANDBOX_TEMPLATE_LABELS } from "../../domain/catalog/sandboxTemplates";
  import type { CitySummary } from "../../persistence/citySaveStore";
  import { MAP_SIZES, NEW_CITY_DEFAULTS } from "../../scenario/sandbox";
  import { continueCity } from "../../ui/lastPlayedCity";
  import CityList from "./CityList.svelte";
  import CityLoadFailureAlert from "./CityLoadFailureAlert.svelte";

  interface Props {
    cities: CitySummary[] | null;
    activeCityId: string | null;
    lastPlayedCityId: string | null;
    /** Session-scoped ids of cities that failed to open; their rows are
     *  tinted with a "Can't open" badge and no Load button. */
    failedCityIds: ReadonlySet<string>;
    /** Named card copy for the last failed open, or null. List/action
     *  errors take priority in the same alert slot. cityName lets the card
     *  ellipsize only the name so the suffix and guidance stay visible. */
    loadFailure: { title: string; detail: string; cityName: string } | null;
    busy: boolean;
    error: string | null;
    onContinue: (cityId: string) => void;
    onLoad: (cityId: string) => void;
    onRename: (cityId: string, name: string) => Promise<boolean>;
    onDelete: (cityId: string) => void;
    onNewCity: () => void;
    onCampaign: () => void;
    onRetry?: () => void;
  }

  let {
    cities,
    activeCityId,
    lastPlayedCityId,
    failedCityIds,
    loadFailure,
    busy,
    error,
    onContinue,
    onLoad,
    onRename,
    onDelete,
    onNewCity,
    onCampaign,
    onRetry,
  }: Props = $props();

  let cityList: { flushCityNames: () => Promise<boolean> } | null =
    $state(null);

  // Continue prefers a remaining last-played city, then the newest city
  // that is not marked failed; null when every listed city failed.
  const continueTarget = $derived(
    cities === null
      ? null
      : continueCity(cities, lastPlayedCityId, failedCityIds),
  );

  const savedAtFormat = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const newCityHint = `${SANDBOX_TEMPLATE_LABELS[NEW_CITY_DEFAULTS.templateId]} · ${MAP_SIZES[NEW_CITY_DEFAULTS.mapSize].label}`;

  // A deferred flush action must not fire after the library unmounts: the
  // screen is replaced as soon as a city opens, so a late flush resolution
  // (e.g. Continue reopening the city the player already left) is stale.
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
  });

  // Continue/New City use the same prevented-mousedown contract as a row's
  // Load: it keeps a blur-commit's busy flip from eating the click, so the
  // click itself must flush any row-name draft before the action replaces
  // the library.
  async function flushThen(action: () => void): Promise<void> {
    if ((await cityList?.flushCityNames()) !== false && !destroyed) action();
  }

  // The click captures the displayed target synchronously, but the name
  // flush is async: the list or the failed marks can move while a rename
  // is in flight. Revalidate that exact id — still listed and still
  // openable — before continuing; a shifted selection must never open a
  // different city, and a vanished target must not throw.
  //
  // One deferred Continue at a time: a second press while the first name
  // flush is still in flight repeats the same intent, and queueing another
  // load would only bounce off the persistence busy gate as a spurious
  // "another action in progress" error. The pending flag marks the button
  // aria-disabled rather than disabled: a real disabled attribute would
  // drop a focused button's keyboard focus to <body> for the duration of
  // the flush, while aria-disabled keeps it focusable and the click guard
  // in continueWith still swallows the repeat press — including a press
  // on a re-targeted city mid-flush, which must never be queued behind
  // the stale flush's single-flight guard. Busy uses the same idiom: an
  // autosave flipping persistence.busy must not pull focus off a
  // tabbed-to Continue or New City either, so neither card action ever
  // takes the native disabled attribute — the aria-disabled cue plus the
  // busy/continuePending click guards carry the gate instead.
  let continuePending = $state(false);

  function continueWith(cityId: string): void {
    if (busy || continuePending) return;
    continuePending = true;
    void flushThen(() => {
      const target = cities?.find((city) => city.id === cityId);
      if (target !== undefined && !failedCityIds.has(cityId)) {
        onContinue(cityId);
      }
    }).finally(() => {
      continuePending = false;
    });
  }

  function newCityWithFlush(): void {
    if (busy) return;
    void flushThen(onNewCity);
  }

  function campaignWithFlush(): void {
    if (busy) return;
    void flushThen(onCampaign);
  }
</script>

<main
  class="city-library-screen"
  data-testid="city-library-screen"
  style={`background-image: url(${keyArt})`}
>
  <section class="card city-library-card">
    <header class="city-library-brand">
      <img class="city-library-brand-icon" src={appIcon} alt="" />
      <div>
        <p class="city-library-wordmark">Caelum</p>
        <p class="city-library-tagline">Build a city. Run its transport.</p>
      </div>
    </header>
    <h1>City Library</h1>

    {#if error !== null && onRetry !== undefined}
      <p role="alert">{error}</p>
      <div class="city-library-actions">
        <button type="button" disabled={busy} onclick={onRetry}>
          Retry city list
        </button>
        <button type="button" disabled={busy} onclick={onNewCity}>
          New City
        </button>
        <button type="button" disabled={busy} onclick={onCampaign}>
          Campaign
        </button>
      </div>
    {:else}
      {#if error !== null}
        <p role="alert">{error}</p>
      {:else if loadFailure !== null}
        <CityLoadFailureAlert
          title={loadFailure.title}
          detail={loadFailure.detail}
          cityName={loadFailure.cityName}
        />
      {/if}
      {#if cities === null}
        <p>Loading cities…</p>
      {:else if cities.length > 0}
        <div class="city-library-actions city-library-actions--column">
          {#if continueTarget !== null}
            <button
              type="button"
              class="btn city-library-continue"
              aria-disabled={busy || continuePending ? "true" : undefined}
              onmousedown={(event) => event.preventDefault()}
              onkeydown={(event) => {
                // A held Enter repeats after the pending window clears; on
                // a re-targeted button that repeat must not open the new
                // city without a fresh press.
                if (event.key === "Enter" && event.repeat) {
                  event.preventDefault();
                }
              }}
              onclick={() => continueWith(continueTarget.id)}
            >
              <svg
                class="city-library-action-icon"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path d="M3.5 2.5v11l9-5.5z" />
              </svg>
              <span class="city-library-action-body">
                <span class="city-library-action-label">
                  Continue
                  <span class="city-library-continue-name"
                    >{continueTarget.name}</span
                  >
                </span>
                <span class="city-library-action-hint">
                  Saved
                  <time datetime={continueTarget.savedAt}>
                    {savedAtFormat.format(new Date(continueTarget.savedAt))}
                  </time>
                </span>
              </span>
            </button>
          {/if}
          <div class="city-library-secondary-actions">
            <button
              type="button"
              class="btn city-library-new"
              aria-disabled={busy ? "true" : undefined}
              onmousedown={(event) => event.preventDefault()}
              onclick={newCityWithFlush}
            >
              <svg
                class="city-library-action-icon"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path
                  d="M8 2v12M2 8h12"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                />
              </svg>
              <span class="city-library-action-body">
                <span class="city-library-action-label">New City</span>
                <span class="city-library-action-hint">{newCityHint}</span>
              </span>
            </button>
            <button
              type="button"
              class="btn city-library-campaign"
              aria-disabled={busy ? "true" : undefined}
              onmousedown={(event) => event.preventDefault()}
              onclick={campaignWithFlush}
            >
              <svg
                class="city-library-action-icon"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path
                  d="M3 2v12M3 3.5h9l-1.5 2.5L12 8.5H3"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linejoin="round"
                />
              </svg>
              <span class="city-library-action-body">
                <span class="city-library-action-label">Campaign</span>
                <span class="city-library-action-hint">Play West End</span>
              </span>
            </button>
          </div>
        </div>
        <h2 class="city-library-list-head">
          Your cities
          <span class="city-library-count">{cities.length}</span>
        </h2>
        <CityList
          bind:this={cityList}
          {cities}
          {activeCityId}
          {busy}
          {failedCityIds}
          {onLoad}
          {onRename}
          {onDelete}
        />
      {/if}
    {/if}
  </section>
</main>
