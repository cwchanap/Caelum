<script lang="ts">
  import keyArt from "../assets/sunny-diorama/menu/city-library.webp";
  import blankGridArt from "../assets/sunny-diorama/templates/blankGrid.webp";
  import crossroadsArt from "../assets/sunny-diorama/templates/crossroads.webp";
  import smallTownArt from "../assets/sunny-diorama/templates/smallTown.webp";
  import westEndArt from "../assets/sunny-diorama/templates/westEnd.webp";
  import { duplicateCityNameHint } from "../domain/cityName";
  import type {
    DrivingSide,
    EconomyPreset,
    SandboxMapSize,
    SandboxTemplateId,
  } from "../domain/types";
  import type { CitySummary } from "../persistence/citySaveStore";
  import { MAP_SIZES } from "../scenario/sandbox";
  import { SANDBOX_TEMPLATE_LABELS } from "../domain/catalog/sandboxTemplates";
  import type { NewCityRequest } from "../runtime/workingSaveRuntime";
  import { createNewCityDraft, type NewCityDraft } from "./newCityDraft";

  interface Props {
    busy: boolean;
    error: string | null;
    /** Available city summaries for the immediate local duplicate hint;
     *  null means the list is unknown, so no local duplicate conclusion is
     *  drawn and the runtime's duplicateName check decides on submit. */
    cities: CitySummary[] | null;
    onCreate: (request: NewCityRequest) => void;
    onCancel?: () => void;
    /** First launch only: opens the Campaign screen in the slot where the
     *  over-game Cancel action sits. */
    onOpenCampaign?: () => void;
    /** Form state. First launch binds it so Campaign can interrupt and
     *  restore the screen; unbound uses get a private default draft. */
    draft?: NewCityDraft;
  }

  let {
    busy,
    error,
    cities,
    onCreate,
    onCancel,
    onOpenCampaign,
    draft = $bindable(createNewCityDraft()),
  }: Props = $props();

  // West End is traced from real streets, so it comes in one size. The
  // player's own pick returns when they choose another template.
  const sizeLocked = $derived(draft.templateId === "westEnd");
  const mapSize = $derived<SandboxMapSize>(
    sizeLocked ? "medium" : draft.pickedMapSize,
  );
  // West End's traced streets are real-world right-side roads, so the
  // choice is hidden there and the side is fixed; the player's own pick
  // returns when they choose another template.
  const drivingSide = $derived<DrivingSide>(
    draft.templateId === "westEnd" ? "right" : draft.pickedDrivingSide,
  );
  const mapSizeIds = Object.keys(MAP_SIZES) as SandboxMapSize[];
  // Radio tiles are ordered Blank Grid, Crossroads, Small Town, West End so native
  // arrow keys walk the illustrated choices in the mockup's order.
  const templateChoices: {
    id: SandboxTemplateId;
    label: string;
    note: string;
    art: string;
  }[] = [
    {
      id: "blankGrid",
      label: SANDBOX_TEMPLATE_LABELS.blankGrid,
      note: "An empty map",
      art: blankGridArt,
    },
    {
      id: "crossroads",
      label: SANDBOX_TEMPLATE_LABELS.crossroads,
      note: "Streets already placed",
      art: crossroadsArt,
    },
    {
      id: "smallTown",
      label: SANDBOX_TEMPLATE_LABELS.smallTown,
      note: "Homes and jobs placed",
      art: smallTownArt,
    },
    {
      id: "westEnd",
      label: SANDBOX_TEMPLATE_LABELS.westEnd,
      note: "Real streets",
      art: westEndArt,
    },
  ];
  const economyChoices: { id: EconomyPreset; label: string; note: string }[] = [
    { id: "standard", label: "Standard", note: "Money matters" },
    { id: "creative", label: "Creative", note: "Build for free" },
  ];
  const drivingChoices: { id: DrivingSide; label: string; note: string }[] = [
    { id: "right", label: "Right", note: "Like Vancouver" },
    { id: "left", label: "Left", note: "Like Tokyo or London" },
  ];
  const previewArt = $derived(
    templateChoices.find((choice) => choice.id === draft.templateId)?.art ??
      crossroadsArt,
  );
  const previewCaption = $derived(
    `${SANDBOX_TEMPLATE_LABELS[draft.templateId]} · ` +
      `${MAP_SIZES[mapSize].width}×${MAP_SIZES[mapSize].height} · ` +
      `${economyChoices.find((choice) => choice.id === draft.economyPreset)?.label}`,
  );
  const trimmedName = $derived(draft.name.trim());
  // New City has no own ID to exclude, so every existing name collides.
  const duplicateHint = $derived(
    cities === null || trimmedName.length === 0
      ? null
      : duplicateCityNameHint(trimmedName, cities),
  );
  // Stable per-instance id: while the duplicate hint is visible it is
  // associated with the input via aria-describedby (no alert role),
  // mirroring the inline name editor. The merely-empty name has no
  // under-field hint — the disabled CTA carries that helper itself.
  const hintId = $props.id();
  const canCreate = $derived(
    !busy && trimmedName.length > 0 && duplicateHint === null,
  );

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (!canCreate) return;
    onCreate({
      name: trimmedName,
      economyPreset: draft.economyPreset,
      templateId: draft.templateId,
      mapSize,
      drivingSide,
    });
  }
</script>

<main
  class="new-city-screen"
  data-testid="new-city-screen"
  style={`background-image: url(${keyArt})`}
>
  <form class="card new-city-card" onsubmit={submit}>
    <h1>New City</h1>

    <div class="new-city-columns">
      <div class="new-city-form">
        <!-- The hint stays outside the label so the input's label text
             remains exactly "City name" for getByLabelText queries. -->
        <div class="new-city-name">
          <label>
            <span>City name</span>
            <input
              bind:value={draft.name}
              autocomplete="off"
              placeholder="Name your city"
              aria-invalid={duplicateHint === null ? undefined : "true"}
              aria-describedby={duplicateHint === null ? undefined : hintId}
            />
          </label>
          {#if duplicateHint !== null}
            <p
              id={hintId}
              class="new-city-hint new-city-hint--duplicate"
              data-testid="new-city-name-hint"
            >
              {duplicateHint}
            </p>
          {/if}
        </div>

        <fieldset class="choice-group">
          <legend>Template</legend>
          <div class="choice-tiles">
            {#each templateChoices as choice (choice.id)}
              <label class="choice-tile choice-tile--template">
                <input
                  type="radio"
                  name="template"
                  value={choice.id}
                  bind:group={draft.templateId}
                />
                <img
                  src={choice.art}
                  alt=""
                  data-flipped={choice.id === "crossroads" &&
                  drivingSide === "left"
                    ? "true"
                    : undefined}
                />
                <span>{choice.label}</span>
                <span class="choice-detail">{choice.note}</span>
              </label>
            {/each}
          </div>
        </fieldset>

        <fieldset class="choice-group">
          <legend>Map size</legend>
          <div class="choice-tiles">
            {#each mapSizeIds as id (id)}
              <label class="choice-tile">
                <input
                  type="radio"
                  name="mapSize"
                  value={id}
                  checked={mapSize === id}
                  disabled={sizeLocked && id !== mapSize}
                  onchange={() => (draft.pickedMapSize = id)}
                />
                <span>{MAP_SIZES[id].label}</span>
                <span class="choice-detail">
                  {MAP_SIZES[id].width}×{MAP_SIZES[id].height}
                </span>
              </label>
            {/each}
          </div>
        </fieldset>

        <fieldset class="choice-group">
          <legend>Economy</legend>
          <div class="choice-tiles">
            {#each economyChoices as choice (choice.id)}
              <label class="choice-tile">
                <input
                  type="radio"
                  name="economy"
                  value={choice.id}
                  bind:group={draft.economyPreset}
                />
                <span>{choice.label}</span>
                <span class="choice-detail">{choice.note}</span>
              </label>
            {/each}
          </div>
        </fieldset>

        {#if draft.templateId !== "westEnd"}
          <fieldset class="choice-group">
            <legend>Drive on the</legend>
            <div class="choice-tiles">
              {#each drivingChoices as choice (choice.id)}
                <label class="choice-tile">
                  <input
                    type="radio"
                    name="drivingSide"
                    value={choice.id}
                    bind:group={draft.pickedDrivingSide}
                  />
                  <span>{choice.label}</span>
                  <span class="choice-detail">{choice.note}</span>
                </label>
              {/each}
            </div>
          </fieldset>
        {/if}

        {#if error !== null}
          <p class="new-city-error" role="alert">{error}</p>
        {/if}

        <div class="new-city-actions">
          <button class="btn" type="submit" disabled={!canCreate}>
            <span>{busy ? "Working…" : "Create city"}</span>
            {#if !busy && trimmedName.length === 0}
              <small>Name your city to create it</small>
            {/if}
          </button>
          {#if onCancel !== undefined}
            <button class="btn" type="button" disabled={busy} onclick={onCancel}
              >Cancel</button
            >
          {:else if onOpenCampaign !== undefined}
            <button
              class="btn new-city-campaign"
              type="button"
              disabled={busy}
              onclick={onOpenCampaign}>Campaign</button
            >
          {/if}
        </div>
      </div>

      <div class="new-city-preview">
        <img
          data-testid="new-city-preview"
          src={previewArt}
          alt=""
          data-flipped={draft.templateId === "crossroads" &&
          drivingSide === "left"
            ? "true"
            : undefined}
        />
        <p class="new-city-caption" data-testid="new-city-caption">
          {previewCaption}
        </p>
        {#if draft.templateId === "westEnd"}
          <p class="new-city-credit">
            Map data © OpenStreetMap contributors (openstreetmap.org/copyright)
          </p>
        {/if}
      </div>
    </div>
  </form>
</main>
