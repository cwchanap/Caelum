<script lang="ts">
  import { onDestroy } from "svelte";
  import type { CitySummary } from "../../persistence/citySaveStore";
  import { SANDBOX_TEMPLATE_LABELS } from "../../domain/catalog/sandboxTemplates";
  import { CHAPTER_PLACES } from "../../domain/catalog/chapters";
  import { duplicateCityNameHint } from "../../domain/cityName";
  import InlineNameEditor from "./InlineNameEditor.svelte";

  interface Props {
    cities: CitySummary[];
    activeCityId: string | null;
    busy: boolean;
    /** Cities that failed to open this session: tinted with a "Can't open"
     *  badge and no Load button; Delete stays available. */
    failedCityIds?: ReadonlySet<string>;
    /** Dock-only: the active row's name is read-only there; the City
     *  header owns active-city rename. Delete stays available. */
    activeNameReadOnly?: boolean;
    onLoad: (cityId: string) => void | Promise<void>;
    onRename: (cityId: string, name: string) => Promise<boolean>;
    onDelete: (cityId: string) => void;
  }

  // Declared before $props(): the destructured default below evaluates at
  // component init, so the constant must already exist.
  const EMPTY_FAILED_IDS: ReadonlySet<string> = new Set();

  let {
    cities,
    activeCityId,
    busy,
    failedCityIds = EMPTY_FAILED_IDS,
    activeNameReadOnly = false,
    onLoad,
    onRename,
    onDelete,
  }: Props = $props();
  let pendingDeleteId = $state<string | null>(null);

  // A deferred flush action must not fire after this list unmounts: the
  // library swaps out when a city opens and the dock panel closes, so a
  // late flush resolution is stale — and a late Delete would remove a city
  // the user is no longer looking at.
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
  });

  // One five-second disarm timer per list; rearming restarts it.
  $effect(() => {
    if (pendingDeleteId === null) return;
    const timer = window.setTimeout(() => {
      pendingDeleteId = null;
    }, 5000);
    return () => window.clearTimeout(timer);
  });

  // A busy persistence gate disarms the row; its confirm press is gated
  // anyway and the resting row keeps Load/Delete consistently disabled.
  $effect(() => {
    if (busy && pendingDeleteId !== null) pendingDeleteId = null;
  });

  // An armed city that vanishes from the list must not stay armed.
  $effect(() => {
    if (
      pendingDeleteId !== null &&
      !cities.some((city) => city.id === pendingDeleteId)
    ) {
      pendingDeleteId = null;
    }
  });

  // One document-level listener disarms on any click outside the armed
  // row, installed only while a row is armed: the arming and
  // confirming/Keep presses land inside that row, so they never read as
  // outside clicks; the confirm consumes the arm before awaiting the
  // rename flush, which also takes the row out of scope here. Every
  // disarm (Keep, timeout, outside click, busy, removal) and unmount
  // removes the listener with the effect.
  $effect(() => {
    if (pendingDeleteId === null) return;
    function handleDocumentClick(event: MouseEvent): void {
      if (pendingDeleteId === null) return;
      const rowTestId = `city-row-${pendingDeleteId}`;
      if (
        event
          .composedPath()
          .some(
            (node) =>
              node instanceof Element &&
              node.getAttribute("data-testid") === rowTestId,
          )
      ) {
        return;
      }
      pendingDeleteId = null;
    }
    document.addEventListener("click", handleDocumentClick);
    return () => document.removeEventListener("click", handleDocumentClick);
  });
  // One InlineNameEditor ref per mounted editable row, keyed by city id; the
  // keyed each sets the slot to null when a row unmounts.
  let nameEditors = $state<
    Record<string, { commit: () => Promise<boolean> } | null>
  >({});
  let deleteButtons = $state<Record<string, HTMLButtonElement | null>>({});

  const savedAtFormat = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  // Sunny Diorama material hues; the initial must stay legible on all of them.
  const AVATAR_COLORS = ["#ab5a45", "#3c6b35", "#a86f0e", "#5d6d72"];

  function isFailed(cityId: string): boolean {
    return failedCityIds.has(cityId);
  }

  function avatarColor(cityId: string): string {
    let hash = 5381;
    for (let index = 0; index < cityId.length; index += 1) {
      hash = ((hash << 5) + hash + cityId.charCodeAt(index)) | 0;
    }
    return AVATAR_COLORS[(hash >>> 0) % AVATAR_COLORS.length];
  }

  // mousedown.preventDefault on a row's Load keeps the press from
  // blur-committing an open name editor, so the click must commit any
  // pending drafts itself before the load replaces the library. Renames go
  // one at a time through the persistence gate; a refusal re-opens the
  // editor with its draft and blocks the load rather than discarding the
  // typed name. Exported for sibling actions outside the list (library
  // Continue/New City, dock Save/New City) whose prevented mousedown
  // suppresses the same blur commit.
  export async function flushCityNames(): Promise<boolean> {
    for (const city of cities) {
      const editor = nameEditors[city.id];
      if (editor == null) continue;
      if (!(await editor.commit())) return false;
    }
    return true;
  }

  // The armed second click is also a prevented-mousedown press: deleting the
  // active city swaps the library out from under every open editor, so the
  // drafts flush first, same as Load.
  async function handleDeleteClick(cityId: string): Promise<void> {
    if (busy) return;
    if (pendingDeleteId === cityId) {
      pendingDeleteId = null;
      if (!(await flushCityNames()) || destroyed) return;
      // Same revalidation contract as Load: the confirmed id must still be
      // listed when the flush lands — a target that left mid-flush must
      // not be deleted sight-unseen. Failed cities stay listed, so the
      // recovery path is unaffected; the dock's panel stage re-checks
      // again after its own header flush.
      if (cities.some((city) => city.id === cityId)) onDelete(cityId);
    } else {
      pendingDeleteId = cityId;
    }
  }

  // One deferred row Load at a time: a second press while the first name
  // flush is still in flight would queue another load that can only bounce
  // off the persistence busy gate as a spurious "another action in
  // progress" error — the same single-flight contract as the library's
  // Continue. Reactive so every row Load can mark itself aria-disabled for
  // the whole pending window instead of silently swallowing the press.
  let loadPending = $state(false);

  // The click captures the city id, but the name flush is async: the list
  // or the failed marks can move while a rename is in flight. Revalidate
  // that exact id — still listed and still openable — before loading, the
  // same contract as the library's Continue: a shifted selection must
  // never open a different city, and a target that failed or left the
  // list mid-flush must not be retried without a fresh user action.
  async function handleLoadClick(cityId: string): Promise<void> {
    pendingDeleteId = null;
    if (busy || loadPending) return;
    loadPending = true;
    try {
      if (!(await flushCityNames()) || destroyed) return;
      const target = cities.find((city) => city.id === cityId);
      if (target !== undefined && !failedCityIds.has(cityId)) {
        // Await the consumer's dispatch: in the dock this is the panel's
        // header flush plus its own revalidation and final onLoad, so the
        // pending window — and every row Load's aria-disabled — covers the
        // whole chain through the final dispatch instead of releasing
        // between this list's flush and the panel's.
        await onLoad(cityId);
      }
    } finally {
      loadPending = false;
    }
  }
</script>

<div class="city-list" data-testid="city-list">
  {#each cities as city (city.id)}
    <article
      class="city-list-row"
      class:city-list-row--armed={pendingDeleteId === city.id}
      class:city-list-row--failed={isFailed(city.id)}
      data-testid={`city-row-${city.id}`}
    >
      <div class="city-list-meta">
        <span
          class="city-avatar"
          data-testid="city-avatar"
          style={`background-color: ${avatarColor(city.id)}`}
          aria-hidden="true">{Array.from(city.name.trim())[0] ?? ""}</span
        >
        {#if activeNameReadOnly && city.id === activeCityId}
          <span
            class="city-name city-name--readonly"
            dir="auto"
            title={city.name}
            data-testid={`city-name-${city.id}`}>{city.name}</span
          >
        {:else}
          <span class="city-name-field">
            <InlineNameEditor
              bind:this={nameEditors[city.id]}
              value={city.name}
              label={`Rename ${city.name}`}
              disabled={busy}
              testId={`city-name-${city.id}`}
              entityId={city.id}
              title={city.name}
              validate={(draft) =>
                duplicateCityNameHint(draft, cities, city.id)}
              onCommit={(name) => onRename(city.id, name)}
            />
          </span>
        {/if}
        {#if pendingDeleteId === city.id}
          <span class="city-delete-warning">Delete for good?</span>
        {:else}
          <span class="city-template">
            {city.chapter === null
              ? SANDBOX_TEMPLATE_LABELS[city.templateId]
              : `Campaign · ${CHAPTER_PLACES[city.chapter.id]}`}
          </span>
          {#if isFailed(city.id)}
            <span
              class="city-load-badge"
              data-testid={`city-load-badge-${city.id}`}>Can't open</span
            >
          {:else}
            <span>
              Saved
              <time datetime={city.savedAt}>
                {savedAtFormat.format(new Date(city.savedAt))}
              </time>
            </span>
          {/if}
        {/if}
      </div>

      <div class="city-list-actions">
        {#if pendingDeleteId === city.id}
          <!-- The Keep press suppresses its blur commit like every row
               action so the click cannot be eaten by a mid-press redraw. -->
          <button
            type="button"
            class="btn"
            onmousedown={(event) => event.preventDefault()}
            onclick={(event) => {
              const restoreFocus =
                document.activeElement === event.currentTarget;
              pendingDeleteId = null;
              if (restoreFocus) deleteButtons[city.id]?.focus();
            }}>Keep</button
          >
        {:else if city.id === activeCityId}
          <span class="city-list-active">
            {activeNameReadOnly ? "Playing" : "Active"}
          </span>
        {:else if !isFailed(city.id)}
          <button
            type="button"
            class="btn"
            aria-label={`Load ${city.name}`}
            aria-disabled={busy || loadPending ? "true" : undefined}
            onmousedown={(event) => event.preventDefault()}
            onclick={() => void handleLoadClick(city.id)}>Load</button
          >
        {/if}
        <button
          bind:this={deleteButtons[city.id]}
          type="button"
          class="btn"
          class:city-delete--armed={pendingDeleteId === city.id}
          aria-label={pendingDeleteId === city.id
            ? `Confirm delete ${city.name}`
            : `Delete ${city.name}`}
          data-testid={`city-delete-${city.id}`}
          disabled={busy}
          onmousedown={(event) => event.preventDefault()}
          onclick={() => void handleDeleteClick(city.id)}
        >
          Delete
        </button>
      </div>
    </article>
  {/each}
</div>
