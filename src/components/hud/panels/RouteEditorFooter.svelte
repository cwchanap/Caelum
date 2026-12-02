<script lang="ts">
  import { formatBudget } from "../../../runtime/runtimeSelectors";
  import type { RouteEditorView } from "../../../runtime/types";

  let {
    editor,
    onSave,
    onCancel,
    onReload,
  }: {
    editor: RouteEditorView;
    onSave: () => void;
    onCancel: () => void;
    onReload: () => void;
  } = $props();

  // D1: "Checking route…" is reserved for complete drafts. An incomplete
  // draft keeps its stable label and next-stop explanation while pending.
  const checking = $derived(
    editor.previewPending && editor.waypoints.length >= 2,
  );
</script>

<div class="route-editor-actions" data-testid="route-editor-footer">
  <button
    type="button"
    class="route-save"
    class:route-save--deferred={editor.source === "create" &&
      editor.initialFleet?.shortfall}
    disabled={editor.previewPending || !editor.canSave}
    aria-describedby={checking || editor.canSave
      ? undefined
      : "route-editor-footer-reason"}
    onclick={onSave}
    >{checking
      ? "Checking route…"
      : editor.source === "edit"
        ? "Save route"
        : editor.initialFleet !== null && editor.initialFleet.shortfall
          ? "Save without fleet"
          : editor.initialFleet !== null
            ? `Save & run · ${formatBudget(editor.initialFleet.cost)}`
            : "Save & run"}</button
  >
  <button type="button" class="route-cancel" onclick={onCancel}>Cancel</button>
  {#if editor.canReload}
    <button type="button" class="route-reload" onclick={onReload}
      >Reload saved route</button
    >
  {/if}
  {#if !checking && !editor.canSave && editor.previewMessage !== null}
    <p
      class="route-editor-footer-reason"
      data-testid="route-editor-footer-reason"
      id="route-editor-footer-reason"
    >
      {editor.previewMessage}
    </p>
  {/if}
</div>
