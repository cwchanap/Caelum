<script lang="ts">
  import { WEST_END_CHAPTER } from "../domain/catalog/chapters";
  import type { ChapterGoalView, ChapterState } from "../domain/types";
  import {
    chapterGoalsFolded,
    chapterGoalsInset,
    GOALS_CARD_MARGIN,
    GOALS_CARD_TOP,
    GOALS_CARD_WIDTH,
  } from "../render/boardTransform";

  interface Props {
    chapter: ChapterState | null;
    /** UiState.goalsCardFolded: null until the player chooses a fold state. */
    folded: boolean | null;
    /** Map area width in CSS px; narrow areas start folded. */
    mapWidth: number;
    onSetFolded: (folded: boolean) => void;
    /** Reports the measured card height so the Inspector can treat only the
     *  real card box as occlusion, not the whole reserved left column. */
    onHeightChange?: (height: number) => void;
  }

  let { chapter, folded, mapWidth, onSetFolded, onHeightChange }: Props =
    $props();
  let cardHeight = $state(0);

  $effect(() => {
    onHeightChange?.(chapter === null ? 0 : cardHeight);
  });

  const resolvedFolded = $derived(
    chapter !== null && chapterGoalsFolded(folded, mapWidth),
  );
  const reservedInset = $derived(
    chapter === null
      ? 0
      : chapterGoalsInset({ width: mapWidth, isChapter: true, folded }),
  );

  function goalCopy(kind: ChapterGoalView["kind"]) {
    return WEST_END_CHAPTER.goals.find((goal) => goal.kind === kind);
  }

  const goals = $derived(
    chapter === null
      ? []
      : chapter.goals.map((goal) => {
          const copy = goalCopy(goal.kind);
          return {
            ...goal,
            title: copy?.title ?? goal.kind,
            description: copy?.description ?? "",
          };
        }),
  );
  const metCount = $derived(goals.filter((goal) => goal.met).length);
  const totalCount = $derived(goals.length);

  function progressPercent(goal: ChapterGoalView): number {
    if (!(goal.target > 0)) return 0;
    return Math.min(100, Math.max(0, (goal.value / goal.target) * 100));
  }

  function progressText(goal: ChapterGoalView): string {
    return goal.kind === "transitShare"
      ? `${goal.value}% / ${goal.target}%`
      : `${goal.value} / ${goal.target}`;
  }

  function descriptionText(goal: ChapterGoalView, fallback: string): string {
    return goal.kind === "transitShare"
      ? `${goal.value}% of yesterday's trips by transit. Goal: ${goal.target}%`
      : fallback;
  }

  function progressAriaValue(goal: ChapterGoalView): number {
    return Math.min(Math.max(goal.value, 0), Math.max(0, goal.target));
  }
</script>

{#if chapter !== null}
  <aside
    class={["card goals-card", { "goals-card--folded": resolvedFolded }]}
    data-testid="goals-card"
    data-folded={resolvedFolded ? "true" : "false"}
    data-reserves-map={reservedInset > 0 ? "true" : "false"}
    style:left={`${GOALS_CARD_MARGIN}px`}
    style:top={`${GOALS_CARD_TOP}px`}
    style:width={`${GOALS_CARD_WIDTH}px`}
    bind:offsetHeight={cardHeight}
    aria-label="Chapter goals"
  >
    <div class="goals-card-head">
      <svg
        class="goals-card-flag"
        viewBox="0 0 16 16"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M3 14V2m0 0h8l-2 3 2 3H3"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <span class="goals-card-title">{WEST_END_CHAPTER.chapterTitle}</span>
      <span class="goals-card-count" data-testid="goals-card-count"
        >{metCount} of {totalCount} goals</span
      >
      {#if resolvedFolded}
        <button
          type="button"
          class="goals-card-toggle"
          aria-label="Open goals"
          data-testid="goals-card-open"
          onclick={() => onSetFolded(false)}>+</button
        >
      {:else}
        <button
          type="button"
          class="goals-card-toggle"
          aria-label="Fold goals"
          data-testid="goals-card-fold"
          onclick={() => onSetFolded(true)}>−</button
        >
      {/if}
    </div>

    {#if !resolvedFolded}
      <ol class="goals-card-list">
        {#each goals as goal (goal.kind)}
          <li
            class="goals-card-goal"
            data-met={goal.met ? "true" : "false"}
            data-testid={`goals-card-goal-${goal.kind}`}
          >
            <div class="goals-card-goal-head">
              <span
                class={[
                  "goals-card-check",
                  { "goals-card-check--met": goal.met },
                ]}
                aria-hidden="true"
              >
                {#if goal.met}
                  <svg viewBox="0 0 12 12" focusable="false">
                    <path
                      d="M2.5 6.5 5 9l4.5-5.5"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                {/if}
              </span>
              <span class="sr-only">{goal.met ? "Met" : "Not met"}:</span>
              <strong class="goals-card-goal-title">{goal.title}</strong>
              <span class="goals-card-value">{progressText(goal)}</span>
            </div>
            <p class="goals-card-description">
              {descriptionText(goal, goal.description)}
            </p>
            <div
              class="goals-card-bar"
              role="progressbar"
              aria-label={`${goal.title} progress`}
              aria-valuemin={0}
              aria-valuemax={goal.target}
              aria-valuenow={progressAriaValue(goal)}
              aria-valuetext={progressText(goal)}
            >
              <span
                class={[
                  "goals-card-bar-fill",
                  { "goals-card-bar-fill--met": goal.met },
                ]}
                style:width={`${progressPercent(goal)}%`}
              ></span>
            </div>
          </li>
        {/each}
      </ol>
      {#if chapter.growthWaitingForJobs}
        <div class="goals-card-hint" data-testid="goals-card-hint">
          <p class="goals-card-hint-title">{WEST_END_CHAPTER.growthHint}</p>
          <p class="goals-card-hint-line">{WEST_END_CHAPTER.growthHintLine}</p>
        </div>
      {/if}
    {/if}
  </aside>
{/if}
