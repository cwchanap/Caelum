<script module lang="ts">
  import {
    BUILD_GROUPS,
    type BuildGroup,
  } from "../../../domain/catalog/buildGroups";
  import roadsPlate from "../../../assets/sunny-diorama/build-categories/roads.webp";
  import transitPlate from "../../../assets/sunny-diorama/build-categories/transit.webp";
  import zonesPlate from "../../../assets/sunny-diorama/build-categories/zones.webp";
  import buildingsPlate from "../../../assets/sunny-diorama/build-categories/buildings.webp";

  const plates = (
    [
      { id: "roads", label: "Roads", image: roadsPlate },
      { id: "transit", label: "Transit", image: transitPlate },
      { id: "zones", label: "Zones", image: zonesPlate },
      { id: "buildings", label: "Buildings", image: buildingsPlate },
    ] satisfies Array<{ id: BuildGroup; label: string; image: string }>
  ).filter((plate) => BUILD_GROUPS.some((group) => group.id === plate.id));

  const itemThumbnails: Record<string, string> = Object.fromEntries(
    Object.entries(
      import.meta.glob<string>(
        "../../../assets/sunny-diorama/build-items/*.webp",
        { eager: true, import: "default" },
      ),
    ).map(([path, image]) => [
      path.slice(path.lastIndexOf("/") + 1, -".webp".length),
      image,
    ]),
  );

  interface GroupTipPart {
    text: string;
    strong?: boolean;
  }

  // Leading space keeps the vehicle line's text separate from the meta
  // line's inside the shared describedby content; the flex row break
  // already separates it visually, and a line-initial space collapses.
  const VEHICLE_LINE_PREFIX = " ";

  // Placement hints shown in the footer when the Rotate control is absent.
  const GROUP_TIPS: Partial<Record<BuildGroup, GroupTipPart[]>> = {
    roads: [
      { text: "Build on the map. Pick another road here or press " },
      { text: "1–6", strong: true },
      { text: ". " },
      { text: "Esc", strong: true },
      { text: " stops placing." },
    ],
    transit: [
      { text: "Build on the map. Pick another item here or press " },
      { text: "1–5", strong: true },
      { text: ". " },
      { text: "Esc", strong: true },
      { text: " stops placing." },
    ],
    zones: [
      { text: "Paint on the map. Pick another zone here or press " },
      { text: "1–6", strong: true },
      { text: ". " },
      { text: "Esc", strong: true },
      { text: " stops painting." },
    ],
  };
</script>

<script lang="ts">
  import { tick } from "svelte";
  import {
    ROUNDABOUT_DIMENSIONS,
    type AreaKind,
    type BuildingRotation,
    type BuildingType,
    type EconomyPreset,
    type RoadPreset,
    type RoundaboutSize,
    type Tool,
  } from "../../../domain/types";
  import {
    ROAD_WIDTH_TILES,
    buildGroupItems,
    findBuildGroup,
    itemDescription,
    type BuildItemAction,
    type BuildItemCost,
    type BuildMenuItem,
  } from "../../../domain/catalog/buildGroups";
  import {
    BUILDING_CATALOG,
    getRotatedFootprintSize,
  } from "../../../domain/catalog/buildings";
  import { AREA_LABELS } from "../../../domain/catalog/areas";
  import {
    budgetShortfall,
    formatBudget,
    formatQuote,
  } from "../../../runtime/runtimeSelectors";
  import { isBuildItemActive } from "../../../ui/activeBuildItem";
  import CommandPlateGrid from "../CommandPlateGrid.svelte";
  import {
    ROTATE_KEY,
    TRACK_KEY,
    buildGroupShortcuts,
  } from "../../../ui/shortcuts";

  interface Props {
    activeBuildGroup: BuildGroup | null;
    activeTool: Tool;
    selectedArea: AreaKind | null;
    selectedBuilding: BuildingType | null;
    roadPreset: RoadPreset;
    roundaboutSize: RoundaboutSize;
    buildingRotation: BuildingRotation;
    budget: number;
    economyPreset: EconomyPreset;
    onSetBuildGroup: (group: BuildGroup | null) => void;
    onSelectItem: (action: BuildItemAction) => void;
    onRotateBuilding: () => void;
  }

  let {
    activeBuildGroup,
    activeTool,
    selectedArea,
    selectedBuilding,
    roadPreset,
    roundaboutSize,
    buildingRotation,
    budget,
    economyPreset,
    onSetBuildGroup,
    onSelectItem,
    onRotateBuilding,
  }: Props = $props();

  let plateGrid: {
    focusPlate: (group: BuildGroup) => void;
  } | null = $state(null);
  let backButton: HTMLButtonElement | null = $state(null);
  let previousGroup: BuildGroup | null = null;

  // Preserve keyboard focus through the category drilldown: Back on entry and
  // the activated category plate on return.
  $effect(() => {
    const group = activeBuildGroup;
    if (group === previousGroup) return;
    const restored = previousGroup;
    previousGroup = group;
    if (group !== null) {
      void tick().then(() => backButton?.focus());
    } else if (restored !== null) {
      void tick().then(() => plateGrid?.focusPlate(restored));
    }
  });

  const activeGroup = $derived(findBuildGroup(activeBuildGroup));
  const shortcuts = $derived(
    activeGroup === null ? {} : buildGroupShortcuts(activeGroup),
  );
  const rotateShortcut = $derived(
    selectedBuilding === null ? undefined : ROTATE_KEY,
  );

  const armedDefinition = $derived(
    selectedBuilding === null ? null : BUILDING_CATALOG[selectedBuilding],
  );
  const armedFactsSummary = $derived.by(() => {
    if (selectedBuilding === null || armedDefinition === null) return null;
    const size = getRotatedFootprintSize(selectedBuilding, buildingRotation);
    const capacity =
      armedDefinition.residentCapacity > 0
        ? `${armedDefinition.residentCapacity} residents`
        : armedDefinition.jobCapacity > 0
          ? `${armedDefinition.jobCapacity} jobs`
          : null;
    return [
      `${size.width} × ${size.height}`,
      formatQuote(economyPreset, armedDefinition.cost) ?? "Free",
      ...(capacity === null ? [] : [capacity]),
      // The flat Buildings grid has no per-zone headings, so the armed
      // building's required zone rides in the facts line instead.
      ...(armedDefinition.allowedArea === undefined
        ? []
        : [`${AREA_LABELS[armedDefinition.allowedArea]} zone`]),
    ].join(" · ");
  });

  const groupTip = $derived(
    activeGroup === null ? undefined : GROUP_TIPS[activeGroup.id],
  );

  const buildSelection = $derived({
    activeTool,
    selectedArea,
    selectedBuilding,
    roadPreset,
    roundaboutSize,
  });

  function isItemActive(action: BuildItemAction): boolean {
    return isBuildItemActive(buildSelection, action);
  }

  const activeItem = $derived.by((): BuildMenuItem | null => {
    if (activeGroup === null) return null;
    return (
      buildGroupItems(activeGroup).find((item) => isItemActive(item.action)) ??
      null
    );
  });

  function itemFootprint(
    action: BuildItemAction,
  ): { width: number; height: number } | null {
    if (action.kind === "building" || action.kind === "tool") {
      return getRotatedFootprintSize(
        action.kind === "building" ? action.building : action.tool,
        isItemActive(action) ? buildingRotation : 0,
      );
    }
    if (action.kind === "roundabout") {
      const dimension = ROUNDABOUT_DIMENSIONS[action.size];
      return { width: dimension, height: dimension };
    }
    if (action.kind === "track" || action.kind === "removeTrack") {
      return { width: 1, height: 1 };
    }
    return null;
  }

  // The caller derives the quote so the domain catalog never imports the
  // runtime layer; the item's own cost keeps the wording and price in step.
  function itemQuote(item: BuildMenuItem): string | null {
    return item.cost === "free"
      ? null
      : formatQuote(economyPreset, item.cost.amount);
  }

  // The item's vehicleCost amounts formatted like the item price; Creative's
  // null quotes suppress both the description slots and the meta line.
  function itemVehicleQuotes(
    item: BuildMenuItem,
  ): { price: string; dailyCost: string } | null {
    if (item.vehicleCost === undefined) return null;
    const price = formatQuote(economyPreset, item.vehicleCost.purchase);
    const dailyCost = formatQuote(economyPreset, item.vehicleCost.daily);
    return price === null || dailyCost === null ? null : { price, dailyCost };
  }

  function costLabel(cost: BuildItemCost): string {
    if (cost === "free") return "Free";
    // Creative hides quotes; a paid tile reads as free to place.
    const quote = formatQuote(economyPreset, cost.amount);
    if (quote === null) return "Free";
    return cost.unit === "each" ? quote : `${quote}/tile`;
  }

  function footprintLabel(action: BuildItemAction): string {
    if (action.kind === "road") {
      return `${ROAD_WIDTH_TILES[action.roadPreset]} wide`;
    }
    const size = itemFootprint(action);
    return size === null ? "Paint" : `${size.width}×${size.height}`;
  }

  // Nominal affordability only: per-tile costs count one tile, never a
  // whole stroke or repair quote. Rust stays authoritative at purchase.
  function itemShortfall(cost: BuildItemCost): number {
    return cost === "free"
      ? 0
      : budgetShortfall(economyPreset, budget, cost.amount);
  }

  function affordabilityReason(
    cost: BuildItemCost,
    shortfall: number,
  ): string | null {
    if (cost === "free" || shortfall <= 0) return null;
    const available = formatBudget(Math.max(0, budget));
    const reason =
      cost.unit === "perTile"
        ? `Needs ${formatBudget(cost.amount)} for one tile; only ${available} is available`
        : `Needs ${formatBudget(cost.amount)}; only ${available} is available`;
    // Clamping available to $0 would hide the true gap at a negative
    // balance; state the shortfall the aria-hidden pill shows sighted users.
    return budget < 0
      ? `${reason} (${formatBudget(shortfall)} short).`
      : `${reason}.`;
  }

  function itemKeyShortcuts(
    action: BuildItemAction,
    shortcut: string | undefined,
  ): string | undefined {
    const keys = [
      ...(shortcut === undefined ? [] : [shortcut]),
      ...(action.kind === "track" ? [TRACK_KEY] : []),
    ];
    return keys.length === 0 ? undefined : keys.join(" ");
  }
</script>

<div class="hud-panel" data-testid="panel-build">
  {#if activeGroup === null}
    <CommandPlateGrid
      bind:this={plateGrid}
      {plates}
      onSelect={onSetBuildGroup}
    />
  {:else}
    <div class="build-detail">
      <div class="build-nav">
        <button
          type="button"
          class="btn build-back"
          data-action="build-back"
          data-testid="build-back"
          aria-label="Back to build categories"
          bind:this={backButton}
          onclick={() => onSetBuildGroup(null)}
        >
          ‹ Back
        </button>
        <h3>{activeGroup.label}</h3>
      </div>

      {#each activeGroup.sections as section (section.id)}
        <section class="build-section" data-build-section={section.id}>
          {#if section.label !== null}
            <h4 class="section-head">{section.label}</h4>
          {/if}
          <div
            class="build-items"
            role="group"
            aria-label={`${section.label ?? activeGroup.label} items`}
          >
            {#each section.items as item (item.id)}
              {@const keyShortcuts = itemKeyShortcuts(
                item.action,
                shortcuts[item.id],
              )}
              {@const shortcutLabel = keyShortcuts
                ?.toUpperCase()
                .split(" ")
                .join(" / ")}
              {@const shortfall = itemShortfall(item.cost)}
              {@const shortfallReason = affordabilityReason(
                item.cost,
                shortfall,
              )}
              {@const itemActive = isItemActive(item.action)}
              {@const vehicleQuotes = itemVehicleQuotes(item)}
              <button
                type="button"
                class="build-item"
                class:active={itemActive}
                class:unaffordable={shortfall > 0}
                data-build-item={item.id}
                data-testid={`build-item-${item.id}`}
                data-building={item.action.kind === "building"
                  ? item.action.building
                  : undefined}
                aria-pressed={itemActive}
                aria-label={item.label}
                aria-describedby={`build-item-meta-${item.id} build-item-description-${item.id}${shortfallReason === null ? "" : ` build-item-affordability-${item.id}`}`}
                aria-keyshortcuts={keyShortcuts}
                title={shortcutLabel === undefined
                  ? undefined
                  : `${item.label} (${shortcutLabel})`}
                onclick={() => onSelectItem(item.action)}
              >
                <span class="build-item__media">
                  <img
                    class="build-item__art"
                    src={item.action.kind === "removeTrack"
                      ? itemThumbnails.track
                      : itemThumbnails[item.id]}
                    alt=""
                    aria-hidden="true"
                  />
                  {#if item.action.kind === "removeTrack"}
                    <span
                      class="build-item__remove-badge"
                      data-testid="build-item-remove-badge"
                      aria-hidden="true"
                      ><svg
                        class="build-item__remove-badge-cross"
                        viewBox="0 0 12 12"
                        fill="none"
                        ><path
                          d="M3 3 9 9M9 3 3 9"
                          stroke="currentColor"
                          stroke-width="1.8"
                          stroke-linecap="round"
                        /></svg
                      ></span
                    >
                  {/if}
                  {#if itemActive}
                    <span
                      class="build-item__badge"
                      data-testid="build-item-active-badge"
                      ><svg
                        class="build-item__badge-check"
                        viewBox="0 0 12 12"
                        fill="none"
                        aria-hidden="true"
                        ><path
                          d="M2.2 6.4 4.8 9 9.8 3.4"
                          stroke="currentColor"
                          stroke-width="1.8"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        /></svg
                      >{item.action.kind === "area"
                        ? "Painting"
                        : item.action.kind === "removeTrack"
                          ? "Removing"
                          : "Placing"}</span
                    >
                  {/if}
                  {#if shortcutLabel !== undefined}
                    <kbd class="build-item__key" aria-hidden="true"
                      >{shortcutLabel}</kbd
                    >
                  {/if}
                </span>
                <span class="build-item__label">{item.label}</span>
                <span id={`build-item-meta-${item.id}`} class="build-item__meta"
                  ><span class="build-item__meta-line"
                    ><span class="build-item__footprint"
                      >{footprintLabel(item.action)}</span
                    >
                    ·
                    <span class="build-item__price">{costLabel(item.cost)}</span
                    ></span
                  >
                  {#if vehicleQuotes !== null}
                    <span class="build-item__vehicles"
                      >{VEHICLE_LINE_PREFIX}Trains {vehicleQuotes.price}</span
                    >
                  {/if}
                  {#if shortfall > 0}
                    <!-- Visual only: the affordability description below
                         already states the shortfall for AT users. -->
                    <span class="build-item__shortfall" aria-hidden="true"
                      >{formatBudget(shortfall)} short</span
                    >
                  {/if}</span
                >
                {#if shortfallReason !== null}
                  <span
                    id={`build-item-affordability-${item.id}`}
                    class="sr-only">{shortfallReason}</span
                  >
                {/if}
                <span
                  id={`build-item-description-${item.id}`}
                  class="build-item__description sr-only"
                  >{itemDescription(item, itemQuote(item), vehicleQuotes)}</span
                >
              </button>
            {/each}
          </div>
        </section>
      {/each}

      <footer class="build-footer" data-testid="build-footer">
        {#if activeItem !== null}
          <p class="footer-description" data-testid="active-item-description">
            {itemDescription(
              activeItem,
              itemQuote(activeItem),
              itemVehicleQuotes(activeItem),
            )}
          </p>
        {/if}

        {#if armedDefinition !== null && armedFactsSummary !== null}
          <div class="armed-facts" data-testid="armed-building-facts">
            <p class="facts-line">{armedFactsSummary}</p>
            {#if armedDefinition.workPattern !== undefined}
              <p class="facts-pattern">{armedDefinition.workPattern}</p>
            {/if}
          </div>
        {/if}

        {#if activeGroup.hint !== undefined}
          <p class="build-hint" data-testid="build-hint">{activeGroup.hint}</p>
        {/if}

        {#if activeGroup.id === "buildings" || activeItem?.action.kind === "building"}
          <button
            type="button"
            class="rotate-control"
            aria-label={`Rotate building, current rotation ${buildingRotation} degrees`}
            aria-keyshortcuts={rotateShortcut}
            title={rotateShortcut === undefined
              ? undefined
              : `Rotate (${rotateShortcut.toUpperCase()})`}
            disabled={selectedBuilding === null}
            onclick={onRotateBuilding}
          >
            <span class="rotate-label">
              <span>Rotate</span>
              {#if rotateShortcut !== undefined}
                <kbd class="shortcut-chip" aria-hidden="true"
                  >{rotateShortcut.toUpperCase()}</kbd
                >
              {/if}
            </span>
            <span class="rotate-value">{buildingRotation}°</span>
          </button>
        {:else if groupTip !== undefined}
          <p class="build-group-tip" data-testid="build-group-tip">
            {#each groupTip as part (part.text)}{#if part.strong}<strong
                  >{part.text}</strong
                >{:else}{part.text}{/if}{/each}
          </p>
        {/if}
      </footer>
    </div>
  {/if}
</div>

<style>
  .build-detail {
    container-type: inline-size;
    min-width: 0;
  }

  .build-items {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }

  @container (max-width: 260px) {
    .build-items {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  .build-item {
    display: grid;
    grid-template-rows: auto auto auto;
    align-content: start;
    align-items: start;
    gap: 5px;
    min-width: 0;
    padding: 7px;
    border: 1px solid var(--line);
    border-left: 2px solid var(--ink-faint);
    border-radius: 0;
    background: var(--surface-sunk);
    color: var(--ink-mid);
    font-family: var(--font-display);
    text-align: left;
    cursor: pointer;
    transition:
      border-color 0.15s ease,
      background 0.15s ease,
      color 0.15s ease,
      box-shadow 0.15s ease;
  }

  /* Windows up to about 1280 wide: "Supermarket" and "1 wide · $100/tile" need
     the room that wider docks give to gaps and side padding. */
  @container (max-width: 330px) {
    .build-items {
      column-gap: 4px;
    }

    .build-item {
      padding-inline: 3px;
    }
  }

  .build-item.unaffordable .build-item__art {
    filter: grayscale(1);
    opacity: 0.55;
  }

  .build-item.unaffordable .build-item__price,
  .build-item.unaffordable .build-item__shortfall {
    color: var(--danger-ink);
  }

  .build-item:hover {
    border-color: var(--line-strong);
    border-left-color: var(--accent);
    background: var(--surface);
    color: var(--ink);
  }

  .build-item.active {
    border-color: var(--accent);
    border-left-color: var(--accent);
    background: linear-gradient(
      135deg,
      color-mix(in srgb, var(--accent) 12%, transparent),
      color-mix(in srgb, var(--accent) 4%, transparent)
    );
    color: var(--ink);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent);
  }

  .build-item__media {
    position: relative;
    width: 100%;
    min-width: 0;
    height: 52px;
  }

  .build-item__art {
    display: block;
    width: 100%;
    height: 52px;
    border-radius: 4px;
    object-fit: cover;
  }

  .build-item__key {
    position: absolute;
    top: -4px;
    right: -4px;
    display: inline-grid;
    place-items: center;
    min-width: 14px;
    padding: 0 3px;
    border: 1px solid var(--line-strong);
    background: var(--surface-raised);
    color: var(--ink);
    font-family: var(--font-body);
    font-size: 9px;
    font-weight: 600;
    line-height: 1.4;
  }

  .build-item__remove-badge {
    position: absolute;
    top: -4px;
    left: -4px;
    display: inline-grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border: 1.5px solid var(--surface-raised);
    border-radius: 999px;
    background: var(--danger);
    color: var(--surface-raised);
  }

  .build-item__remove-badge-cross {
    width: 11px;
    height: 11px;
  }

  /* Armed-tile status pill on the thumbnail's lower-left corner, opposite
     the shortcut chip; tokens mirror .build-item__shortfall's tint pattern. */
  .build-item__badge {
    position: absolute;
    bottom: 4px;
    left: 4px;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 5px;
    border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 14%, var(--surface-raised));
    color: var(--accent-deep);
    font-family: var(--font-body);
    font-size: 9px;
    font-weight: 600;
    line-height: 1.4;
    white-space: nowrap;
  }

  .build-item__badge-check {
    flex: none;
    width: 9px;
    height: 9px;
  }

  .build-item__label {
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1.12;
    color: var(--ink);
    overflow-wrap: anywhere;
  }

  .build-item__meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: 4px;
    row-gap: 1px;
    min-width: 0;
    font-family: var(--font-body);
    font-size: 9.5px;
    font-variant-numeric: tabular-nums;
    line-height: 1.2;
  }

  /* Footprint · price never splits across lines; the shortfall pill wraps
     to its own row below via flex-basis 100%. */
  .build-item__meta-line {
    white-space: nowrap;
  }

  .build-item__footprint,
  .build-item__price {
    white-space: nowrap;
  }

  /* Vehicle purchase quote on its own row under footprint · price, in the
     AA-safe amber ink; own row like the shortfall pill so it never splits. */
  .build-item__vehicles {
    flex: 0 0 100%;
    white-space: nowrap;
    color: var(--warning-ink);
  }

  /* Own row below the price (flex-basis 100%), compact pill capped at its
     text width; tint/border reuse the armed-row danger tokens. Long
     shortfalls (negative budgets) wrap inside the tile, never past it. */
  .build-item__shortfall {
    flex: 0 0 100%;
    max-width: fit-content;
    overflow-wrap: anywhere;
    padding: 1px 6px;
    border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent);
    border-radius: 999px;
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    font-weight: 600;
    line-height: 1.35;
  }

  /* Pins to the dock panel's scroll bottom; offsets match its 16px body padding. */
  .build-footer {
    position: sticky;
    z-index: 2;
    bottom: -16px;
    display: grid;
    gap: 6px;
    margin: 12px -16px -16px;
    padding: 10px 16px 12px;
    border-top: 1px solid var(--line);
    background: var(--surface);
  }

  .footer-description,
  .facts-line,
  .facts-pattern {
    margin: 0;
    font-family: var(--font-body);
    font-size: 11px;
    line-height: 1.3;
    color: var(--ink-mid);
  }

  /* Soft-accent placement hint shown where Rotate would sit on the
     Roads/Transit/Zones groups. */
  .build-group-tip {
    margin: 0;
    padding: 8px 10px;
    border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
    background: color-mix(in srgb, var(--accent) 12%, var(--surface-raised));
    color: var(--accent-deep);
    font-family: var(--font-body);
    font-size: 11px;
    line-height: 1.4;
  }

  .shortcut-chip {
    display: inline-grid;
    place-items: center;
    min-width: 16px;
    padding: 1px 4px;
    border: 1px solid var(--line-strong);
    background: var(--surface-sunk);
    color: var(--ink-mid);
    font-family: var(--font-body);
    font-size: 9px;
    font-weight: 600;
    line-height: 1.3;
    text-align: center;
  }

  .rotate-label {
    display: flex;
    align-items: center;
    gap: 8px;
  }
</style>
