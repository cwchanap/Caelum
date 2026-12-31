<script lang="ts">
  import { onMount } from "svelte";
  import chapterComplete from "../assets/sunny-diorama/campaign/chapter-complete.webp";
  import { WEST_END_CHAPTER } from "../domain/catalog/chapters";
  import type { GameState } from "../domain/types";
  import { formatBudget, formatSnapshotDay } from "../runtime/runtimeSelectors";

  interface Props {
    gameState: GameState;
    busy: boolean;
    onKeepPlaying: () => void;
    onBackToCampaign: () => void;
  }

  let { gameState, busy, onKeepPlaying, onBackToCampaign }: Props = $props();
  let dialog = $state<HTMLDivElement | null>(null);

  const chapterCopy = WEST_END_CHAPTER;
  const transitShare = $derived(
    gameState.chapter?.goals.find((goal) => goal.kind === "transitShare")
      ?.value ?? 0,
  );

  onMount(() => {
    dialog?.focus();
  });

  $effect(() => {
    if (!busy || dialog === null) return;
    // A running save disables the actions. Chromium blurs a focused disabled
    // button to document.body (jsdom leaves focus on it), so pull focus back
    // into the dialog before the next Tab can reach controls behind the card.
    const active = document.activeElement;
    const activeInDialog =
      active instanceof HTMLElement &&
      dialog.contains(active) &&
      !active.matches(":disabled");
    if (!activeInDialog) {
      dialog.focus();
    }
  });

  function keepFocusOnBackdrop(event: MouseEvent): void {
    const target = event.target;
    if (target instanceof Element && target.closest("button") !== null) return;
    // Clicking the dimmed game or card copy must not drop focus to the page
    // body, where the canvas Space tap could reach the clock.
    event.preventDefault();
    dialog?.focus();
  }

  function trapFocus(event: KeyboardEvent): void {
    if (event.key !== "Tab") return;
    const buttons =
      dialog === null
        ? []
        : [
            ...dialog.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)",
            ),
          ];
    if (buttons.length === 0) {
      event.preventDefault();
      dialog?.focus();
      return;
    }
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (first === undefined || last === undefined) return;
    const active = document.activeElement;
    const inside = active instanceof Node && dialog?.contains(active) === true;
    if (!inside || active === dialog) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }
</script>

<div
  class="chapter-results-backdrop"
  data-testid="chapter-results-card"
  role="dialog"
  aria-modal="true"
  aria-labelledby="chapter-results-title"
  aria-describedby="chapter-results-closing"
  tabindex="-1"
  bind:this={dialog}
  onmousedown={keepFocusOnBackdrop}
  onkeydown={trapFocus}
>
  <div class="card chapter-results-card">
    <img
      class="chapter-results-badge"
      data-testid="chapter-results-badge"
      src={chapterComplete}
      alt=""
      aria-hidden="true"
    />
    <p class="chapter-results-eyebrow">
      {chapterCopy.place} · Chapter {chapterCopy.order}
    </p>
    <h2 id="chapter-results-title">{chapterCopy.completeTitle}</h2>
    <p id="chapter-results-closing" class="chapter-results-closing">
      {chapterCopy.closingMessage}
    </p>
    <dl class="chapter-results-stats">
      <div>
        <dt>finished</dt>
        <dd data-testid="chapter-results-day">
          {formatSnapshotDay(gameState.day)}
        </dd>
      </div>
      <div>
        <dt>residents</dt>
        <dd data-testid="chapter-results-residents">
          {gameState.populationCount}
        </dd>
      </div>
      <div>
        <dt>trips by transit</dt>
        <dd data-testid="chapter-results-transit-share">{transitShare}%</dd>
      </div>
      <div>
        <dt>in the bank</dt>
        <dd data-testid="chapter-results-money">
          {formatBudget(gameState.budget)}
        </dd>
      </div>
    </dl>
    <div class="chapter-results-actions">
      <button
        type="button"
        class="btn chapter-results-button chapter-results-button--secondary"
        data-testid="chapter-results-keep-playing"
        disabled={busy}
        onclick={() => {
          if (!busy) onKeepPlaying();
        }}>Keep playing this city</button
      >
      <button
        type="button"
        class="btn chapter-results-button chapter-results-button--primary"
        data-testid="chapter-results-back-to-campaign"
        disabled={busy}
        onclick={() => {
          if (!busy) onBackToCampaign();
        }}>Back to campaign</button
      >
    </div>
  </div>
</div>
