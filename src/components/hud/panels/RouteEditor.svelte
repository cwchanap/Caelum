<script lang="ts">
  import { formatClockDuration } from "../../../format";
  import type {
    RouteDraft,
    RouteEditorView,
    ServicePattern,
    TransitMode,
  } from "../../../runtime/types";
  import ShortfallCard from "../ShortfallCard.svelte";

  let {
    editor,
    color = null,
    onSelectWaypoint,
    onRemove,
    onUndo,
    onRedo,
    onMove,
    onReverse,
    onPattern,
  }: {
    editor: RouteEditorView;
    /** Saved route colour while editing; `null` for an unsaved new draft. */
    color?: string | null;
    onSelectWaypoint: (
      index: number | null,
      interaction: RouteDraft["interaction"],
    ) => void;
    onRemove: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onMove: (delta: -1 | 1) => void;
    onReverse: () => void;
    onPattern: (pattern: ServicePattern) => void;
  } = $props();

  const hasSelection = $derived(editor.selectedIndex !== null);

  // The r3 mockup's dashed next-stop row: rail furniture under an
  // incomplete draft (0/1 waypoints), gone once the draft is complete.
  const nextStopPrompt = $derived.by(() => {
    const noun = editor.mode === "metro" ? "station" : "stop";
    return editor.waypoints.length === 0
      ? `Click a ${noun} to draw the line`
      : `Click a second ${noun} to draw the line`;
  });

  // Matches the Lines card's fleet wording: mode-aware singular/plural.
  const fleetNoun = (mode: TransitMode, count: number): string => {
    if (mode === "metro") return count === 1 ? "train" : "trains";
    return count === 1 ? "bus" : "buses";
  };

  // Row actions select their row first, then reuse the runtime's synchronous
  // selected-waypoint move/remove; selection-only changes do not restart the
  // preview.
  const rowMove = (index: number, delta: -1 | 1): void => {
    onSelectWaypoint(index, editor.interaction);
    onMove(delta);
  };
  const rowRemove = (index: number): void => {
    onSelectWaypoint(index, editor.interaction);
    onRemove();
  };
</script>

<div class="route-editor" data-testid="route-draft">
  {#if editor.source === "edit"}
    <p class="route-editor-live-note">Saved service stays live until Save.</p>
  {/if}

  <fieldset class="route-pattern route-pattern--segmented">
    <legend>Service pattern</legend>
    <label class:checked={editor.pattern === "loop"}>
      <input
        type="radio"
        name="route-pattern"
        value="loop"
        checked={editor.pattern === "loop"}
        onchange={() => onPattern("loop")}
      />
      Loop
    </label>
    <label class:checked={editor.pattern === "shuttle"}>
      <input
        type="radio"
        name="route-pattern"
        value="shuttle"
        checked={editor.pattern === "shuttle"}
        onchange={() => onPattern("shuttle")}
      />
      Shuttle
    </label>
  </fieldset>

  <ol class="route-waypoints" style:--route-color={color}>
    {#each editor.waypoints as waypoint (waypoint.index)}
      <li class:active={waypoint.selected}>
        <button
          type="button"
          class="route-waypoint-row"
          class:active={waypoint.selected}
          class:missing={waypoint.status === "missing"}
          data-testid={`route-waypoint-${waypoint.index}`}
          aria-pressed={waypoint.selected}
          onclick={() => onSelectWaypoint(waypoint.index, editor.interaction)}
        >
          <span class="route-waypoint-number">{waypoint.index + 1}</span>
          <span>{waypoint.label}</span>
        </button>
        <span class="route-waypoint-actions">
          <button
            type="button"
            aria-label={`Move up ${waypoint.label}`}
            data-testid={`route-waypoint-move-up-${waypoint.index}`}
            disabled={waypoint.index === 0}
            onclick={() => rowMove(waypoint.index, -1)}>↑</button
          >
          <button
            type="button"
            aria-label={`Move down ${waypoint.label}`}
            data-testid={`route-waypoint-move-down-${waypoint.index}`}
            disabled={waypoint.index === editor.waypoints.length - 1}
            onclick={() => rowMove(waypoint.index, 1)}>↓</button
          >
          <button
            type="button"
            aria-label={`Remove ${waypoint.label}`}
            data-testid={`route-waypoint-remove-${waypoint.index}`}
            onclick={() => rowRemove(waypoint.index)}>✕</button
          >
        </span>
      </li>
    {/each}
    {#if editor.waypoints.length < 2}
      <li
        class="route-waypoint-placeholder"
        data-testid="route-waypoint-placeholder"
        aria-hidden="true"
      >
        <span class="route-waypoint-placeholder-dot">+</span>
        <span>{nextStopPrompt}</span>
      </li>
    {/if}
  </ol>

  <div
    class="route-draft-toolbar"
    role="group"
    aria-label="Route drafting tools"
  >
    <button
      type="button"
      class:active={editor.interaction === "append"}
      aria-pressed={editor.interaction === "append"}
      onclick={() => onSelectWaypoint(null, "append")}>Append</button
    >
    <button
      type="button"
      class:active={editor.interaction === "replace"}
      aria-pressed={editor.interaction === "replace"}
      disabled={!hasSelection}
      onclick={() => onSelectWaypoint(editor.selectedIndex, "replace")}
      >Replace</button
    >
    <button
      type="button"
      class:active={editor.interaction === "insertAfter"}
      aria-pressed={editor.interaction === "insertAfter"}
      disabled={!hasSelection}
      onclick={() => onSelectWaypoint(editor.selectedIndex, "insertAfter")}
      >Insert after</button
    >
    <button
      type="button"
      class="route-tool-icon"
      disabled={editor.waypoints.length < 2}
      aria-label="Reverse"
      title="Reverse"
      onclick={onReverse}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path
          d="M5 3v10M5 13l-2.4-2.4M5 13l2.4-2.4M11 13V3M11 3l-2.4 2.4M11 3l2.4 2.4"
        />
      </svg>
    </button>
    <button
      type="button"
      class="route-tool-icon"
      disabled={!editor.canUndo}
      aria-label="Undo"
      title="Undo"
      onclick={onUndo}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M6.5 4 3.5 7l3 3M3.5 7H10a3 3 0 0 1 0 6H7" />
      </svg>
    </button>
    <button
      type="button"
      class="route-tool-icon"
      disabled={!editor.canRedo}
      aria-label="Redo"
      title="Redo"
      onclick={onRedo}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M9.5 4l3 3-3 3M12.5 7H6a3 3 0 0 0 0 6h3" />
      </svg>
    </button>
  </div>

  <p
    class={`route-preview route-preview--${editor.previewStatus}`}
    data-testid="route-preview-status"
    id="route-preview-status"
    aria-live="polite"
  >
    {editor.previewMessage ?? editor.previewStatus}
  </p>

  {#if editor.failures.length > 0}
    <ul
      class="route-failures route-preview-failures"
      data-testid="route-preview-failures"
    >
      {#each editor.failures as failure (failure.legIndex)}
        <li class="route-failure">
          <span class="route-failure-detail">
            {failure.fromLabel} → {failure.toLabel}
          </span>
          <span class="route-repair-guidance">{failure.guidance}</span>
        </li>
      {/each}
    </ul>
  {/if}

  {#if editor.notice?.kind === "alreadyOnRoute"}
    <p
      class="route-preview route-draft-notice"
      data-testid="route-draft-notice"
      aria-live="polite"
    >
      Already on this route.
    </p>
  {/if}

  {#if editor.previewWarnings.length > 0}
    <ul class="route-preview-warnings" data-testid="route-preview-warnings">
      {#each editor.previewWarnings as warning (warning)}
        <li>{warning}</li>
      {/each}
    </ul>
  {/if}

  {#if editor.source === "create" && editor.initialFleet !== null}
    <h4 class="route-after-save-heading">After saving</h4>
    <dl class="route-after-save" data-testid="route-after-save">
      <div class="route-after-save-row">
        <dt>Fleet</dt>
        <dd data-testid="route-after-save-fleet">
          {editor.initialFleet.shortfall !== null
            ? "None yet"
            : `${editor.initialFleet.vehicles} ${fleetNoun(
                editor.mode,
                editor.initialFleet.vehicles,
              )}`}
        </dd>
      </div>
      <div class="route-after-save-row">
        <dt>Target</dt>
        <dd data-testid="route-after-save-target">
          Every {formatClockDuration(editor.initialFleet.targetHeadwaySeconds)}
        </dd>
      </div>
      {#if editor.initialFleet.runningCostLabel !== null}
        <div class="route-after-save-row">
          <dt>Running cost</dt>
          <dd data-testid="route-after-save-running">
            {editor.initialFleet.runningCostLabel}
          </dd>
        </div>
      {/if}
    </dl>
    <p
      class="route-after-save-qualifier"
      data-testid="route-after-save-qualifier"
    >
      {editor.initialFleet.qualifierLabel}
    </p>
    {#if editor.initialFleet.shortfall !== null}
      {@const shortfall = editor.initialFleet.shortfall}
      <ShortfallCard
        title={shortfall.vehicleCount === 1
          ? `Saves without a ${shortfall.vehicleNoun}`
          : `Saves without its ${shortfall.vehicleCount} ${shortfall.vehicleNoun}`}
        body={`Needs ${shortfall.totalLabel}; you have ${shortfall.balanceLabel}. Deploy from the line card later.`}
      />
    {/if}
  {/if}
</div>
