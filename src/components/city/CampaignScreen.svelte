<script lang="ts">
  import { onDestroy } from "svelte";
  import keyArt from "../../assets/sunny-diorama/menu/city-library.webp";
  import {
    CAMPAIGN_CHAPTERS,
    CAMPAIGN_TAGLINE,
    WEST_END_CHAPTER,
  } from "../../domain/catalog/chapters";
  import type { ChapterId } from "../../domain/types";
  import type { CitySummary } from "../../persistence/citySaveStore";
  import { formatBudget } from "../../runtime/runtimeSelectors";
  import { MAP_SIZES } from "../../scenario/sandbox";
  import CityLoadFailureAlert from "./CityLoadFailureAlert.svelte";

  interface Props {
    cities: CitySummary[] | null;
    /** Visible destination name for the back link ("City library", "New
     *  City", or the open city's name). */
    backLabel: string;
    busy: boolean;
    error: string | null;
    loadFailure: { title: string; detail: string; cityName: string } | null;
    onBack: () => void;
    onStartChapter: (chapterId: ChapterId) => void | Promise<void>;
    onContinue: (cityId: string) => void | Promise<void>;
    onStartOver: (cityId: string) => void | Promise<void>;
    onRetry?: () => void;
  }

  let {
    cities,
    backLabel,
    busy,
    error,
    loadFailure,
    onBack,
    onStartChapter,
    onContinue,
    onStartOver,
    onRetry,
  }: Props = $props();

  const chapter = WEST_END_CHAPTER;

  const chapterCity = $derived(
    cities?.find((city) => city.chapter?.id === chapter.id) ?? null,
  );
  const badge = $derived<"ready" | "inProgress" | "done">(
    chapterCity === null
      ? "ready"
      : chapterCity.chapter?.finished === true
        ? "done"
        : "inProgress",
  );
  const badgeLabel = $derived(
    badge === "ready" ? "Ready" : badge === "done" ? "Done" : "In progress",
  );
  const listError = $derived(error !== null && onRetry !== undefined);
  const tileCount = $derived(
    `${MAP_SIZES[chapter.mapSize].width} × ${MAP_SIZES[chapter.mapSize].height} tiles`,
  );
  const startMoney = $derived(formatBudget(chapter.startingCapital));

  let pendingAction = $state<"start" | "continue" | "startOver" | null>(null);
  let confirmingStartOver = $state(false);
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
  });

  function isBlocked(): boolean {
    return busy || pendingAction !== null;
  }

  async function runAction(
    kind: "start" | "continue" | "startOver",
    action: () => void | Promise<void>,
  ): Promise<void> {
    if (isBlocked()) return;
    pendingAction = kind;
    try {
      await action();
    } finally {
      if (!destroyed) pendingAction = null;
    }
  }

  function requestStartOver(): void {
    if (isBlocked()) return;
    confirmingStartOver = true;
  }

  function cancelStartOver(): void {
    if (pendingAction !== null) return;
    confirmingStartOver = false;
  }

  async function confirmStartOver(cityId: string): Promise<void> {
    if (isBlocked()) return;
    pendingAction = "startOver";
    try {
      await onStartOver(cityId);
    } finally {
      if (!destroyed) {
        pendingAction = null;
        confirmingStartOver = false;
      }
    }
  }
</script>

<main
  class="campaign-screen"
  data-testid="campaign-screen"
  style={`background-image: url(${keyArt})`}
>
  <div class="campaign-layout">
    <section class="card campaign-list-card" aria-labelledby="campaign-heading">
      <button
        type="button"
        class="campaign-back"
        aria-label={`Back to ${backLabel}`}
        aria-disabled={isBlocked() ? "true" : undefined}
        onclick={() => {
          if (!isBlocked()) onBack();
        }}
      >
        <span aria-hidden="true">‹</span>
        {backLabel}
      </button>
      <h1 id="campaign-heading">Campaign</h1>
      <p class="campaign-tagline">{CAMPAIGN_TAGLINE}</p>

      <div class="campaign-chapters">
        {#each CAMPAIGN_CHAPTERS as entry (entry.order)}
          {#if entry.playable}
            <button
              type="button"
              class="campaign-chapter campaign-chapter--selected"
              aria-pressed="true"
              data-testid={`campaign-chapter-${entry.order}`}
            >
              <img
                class="campaign-chapter-picture"
                src={entry.thumbnail}
                alt=""
              />
              <span class="campaign-chapter-copy">
                <span class="campaign-chapter-place"
                  >{entry.order} · {entry.place}</span
                >
                <span class="campaign-chapter-title">{entry.title}</span>
                <span class="campaign-chapter-summary">{entry.summary}</span>
              </span>
              {#if cities !== null}
                <span
                  class="campaign-badge campaign-badge--{badge}"
                  data-testid="campaign-badge">{badgeLabel}</span
                >
              {/if}
            </button>
          {:else}
            <button
              type="button"
              class="campaign-chapter campaign-chapter--later"
              disabled
              data-testid={`campaign-chapter-${entry.order}`}
            >
              <img
                class="campaign-chapter-picture"
                src={entry.picture}
                alt=""
              />
              <span class="campaign-chapter-copy">
                <span class="campaign-chapter-place"
                  >{entry.order} · {entry.place}</span
                >
                <span class="campaign-chapter-title">{entry.title}</span>
                <span class="campaign-chapter-summary">{entry.summary}</span>
              </span>
              <span class="campaign-badge campaign-badge--later">
                <svg
                  class="campaign-lock"
                  viewBox="0 0 12 12"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path
                    d="M3.5 5V3.7a2.5 2.5 0 0 1 5 0V5M2.5 5h7v5.5h-7z"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.2"
                    stroke-linejoin="round"
                  />
                </svg>
                Later
              </span>
            </button>
          {/if}
        {/each}
      </div>

      {#if cities === null && !listError}
        <p class="campaign-loading" role="status">Loading cities…</p>
      {/if}

      <p class="campaign-credit">{chapter.mapCredit}</p>
    </section>

    <section
      class="card campaign-detail-card"
      aria-labelledby="campaign-chapter-title"
    >
      <img class="campaign-detail-picture" src={chapter.picture} alt="" />
      <div class="campaign-detail-body">
        <p class="campaign-eyebrow">
          {chapter.place} · Chapter {chapter.order}
        </p>
        <h2 id="campaign-chapter-title">{chapter.chapterTitle}</h2>
        <p class="campaign-briefing">{chapter.briefing}</p>

        <ol class="campaign-goals">
          {#each chapter.goals as goal, index (goal.kind)}
            <li class="campaign-goal">
              <span class="campaign-goal-number" aria-hidden="true"
                >{index + 1}</span
              >
              <span class="campaign-goal-copy">
                <strong class="campaign-goal-title">{goal.title}</strong>
                <span class="campaign-goal-description">{goal.description}</span
                >
              </span>
            </li>
          {/each}
        </ol>

        {#if listError}
          <div class="campaign-error-row">
            <p class="campaign-action-error" role="alert">{error}</p>
            <button
              type="button"
              class="btn campaign-button campaign-button--secondary"
              disabled={busy}
              onclick={onRetry}>Retry city list</button
            >
          </div>
        {:else}
          {#if error !== null}
            <p class="campaign-action-error" role="alert">{error}</p>
          {:else if loadFailure !== null}
            <CityLoadFailureAlert
              title={loadFailure.title}
              detail={loadFailure.detail}
              cityName={loadFailure.cityName}
            />
          {/if}

          {#if cities === null}
            <div class="campaign-detail-loading" role="status">
              Loading cities…
            </div>
          {:else}
            <div class="campaign-detail-footer">
              {#if confirmingStartOver && chapterCity !== null}
                <p class="campaign-confirm">
                  {`Start over? ${chapterCity.name} goes back to its starting map. Your lines and roads there are lost.`}
                </p>
                <div class="campaign-actions">
                  <button
                    type="button"
                    class="btn campaign-button campaign-button--secondary"
                    aria-disabled={busy || pendingAction !== null
                      ? "true"
                      : undefined}
                    onclick={cancelStartOver}>Keep my city</button
                  >
                  <button
                    type="button"
                    class="btn campaign-button campaign-button--danger"
                    aria-disabled={busy || pendingAction !== null
                      ? "true"
                      : undefined}
                    onclick={() => void confirmStartOver(chapterCity.id)}
                    >Start over</button
                  >
                </div>
              {:else}
                <div class="campaign-facts">
                  <span class="campaign-fact">
                    <svg
                      class="campaign-fact-icon"
                      viewBox="0 0 16 16"
                      aria-hidden="true"
                      focusable="false"
                    >
                      <circle
                        cx="8"
                        cy="8"
                        r="6"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.3"
                      />
                      <path
                        d="M10 5.8c-.5-.7-1.2-1-2.1-1-1.1 0-1.9.6-1.9 1.5 0 2 4.1 1 4.1 3 0 .9-.9 1.5-2.1 1.5-1 0-1.8-.4-2.2-1.1M8 3.5v9"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.15"
                        stroke-linecap="round"
                      />
                    </svg>
                    {startMoney} to start
                  </span>
                  <span class="campaign-fact">
                    <svg
                      class="campaign-fact-icon"
                      viewBox="0 0 16 16"
                      aria-hidden="true"
                      focusable="false"
                    >
                      <path
                        d="M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.3"
                      />
                    </svg>
                    {tileCount}
                  </span>
                </div>
                <div class="campaign-actions">
                  {#if badge === "ready"}
                    <button
                      type="button"
                      class="btn campaign-button campaign-button--primary"
                      aria-disabled={busy || pendingAction !== null
                        ? "true"
                        : undefined}
                      onclick={() =>
                        void runAction("start", () =>
                          onStartChapter(chapter.id),
                        )}>Start chapter</button
                    >
                  {:else if chapterCity !== null}
                    <button
                      type="button"
                      class="btn campaign-button campaign-button--secondary"
                      aria-disabled={busy || pendingAction !== null
                        ? "true"
                        : undefined}
                      onclick={requestStartOver}>Start over</button
                    >
                    <button
                      type="button"
                      class="btn campaign-button campaign-button--primary"
                      aria-disabled={busy || pendingAction !== null
                        ? "true"
                        : undefined}
                      onclick={() =>
                        void runAction("continue", () =>
                          onContinue(chapterCity.id),
                        )}
                    >
                      <svg
                        class="campaign-play-icon"
                        viewBox="0 0 12 12"
                        aria-hidden="true"
                        focusable="false"
                      >
                        <path d="M3 2.2v7.6L10 6z" fill="currentColor" />
                      </svg>
                      Continue
                    </button>
                  {/if}
                </div>
              {/if}
            </div>
          {/if}
        {/if}
      </div>
    </section>
  </div>
</main>
