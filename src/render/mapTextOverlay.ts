import {
  ROUNDABOUT_DIMENSIONS,
  type GameState,
  type GameplayRejection,
  type Point,
  type RoadPreset,
  type RouteLegPath,
  samePoint,
  type TransitPath,
  type TripPosition,
} from "../domain/types";
import { AREA_LABELS } from "../domain/catalog/areas";
import { BUILDING_CATALOG } from "../domain/catalog/buildings";
import { ROAD_TYPE_NAMES } from "../domain/catalog/buildGroups";
import {
  METRO_TRAIN_COST,
  METRO_TRAIN_DAILY_COST,
} from "../domain/catalog/transit";
import {
  buildRoadMutationPreview,
  formatQuote,
  selectRouteEditorView,
  selectRouteFailures,
  staleHeldRoadPreview,
} from "../runtime/runtimeSelectors";
import {
  placementFailureReason,
  rejectionMessage,
  warningMessage,
} from "../runtime/rejectionMessages";
import { roadMutationForUi } from "../runtime/roadMutations";
import type { RoadMutationPreviewView } from "../runtime/types";
import type { UiState } from "../ui/uiState";
import { pointAndTangentAt } from "./pathGeometry";
import { isUndergroundView } from "./webgpu/undergroundView";
import {
  areaPaintFailure,
  buildingPlacementFailure,
  busStopPlacementFailure,
  getTile,
  isBuildingAffordableForPresentation,
} from "./placementValidation";

/**
 * Renderer-neutral derivation of the map-local text overlay: every label the
 * Canvas transition draws (and the later DOM text overlay renders) with its
 * map-space anchor. No drawing primitives live here.
 */
export type MapTextOverlayItem =
  | {
      kind: "cursorBadge";
      anchor: Point;
      /** Normalized safe-viewport position that takes precedence over the
       *  map-space `anchor`: x/y are fractions of the HUD-inset board area.
       *  Used only for guidance that has no cursor tile to follow. */
      viewportAnchor?: Point;
      text: string;
      /** Spoken form of `text`: decorative glyphs (⦿, ⊘, …) are dropped or
       *  spelled out so the mirrored readout announces words, not symbols. */
      a11yText: string;
      tone?: "warning" | "danger";
      /** Short reason appended after the price on an invalid placement
       *  badge; the spoken form folds it into `a11yText` instead. */
      reason?: string;
      /** Second badge line (e.g. the metro train quote) rendered under the
       *  main line and spoken after the price, before any failure reason. */
      note?: string;
    }
  | { kind: "routeWaypoint"; anchor: TripPosition; text: string }
  | { kind: "routeFailure"; anchor: TripPosition; text: string };

type CursorBadge = Omit<
  Extract<MapTextOverlayItem, { kind: "cursorBadge" }>,
  "kind" | "anchor"
>;

/** The tile under the pointer: the drag's current tile while a gesture is
 *  active, otherwise the idle hover tile. */
function cursorTile(ui: UiState) {
  return ui.drag?.current ?? ui.hoverTile;
}

function hasUsefulPreview(preview: RoadMutationPreviewView): boolean {
  return (
    preview.cost > 0 ||
    preview.changedTiles.length > 0 ||
    preview.authoredTiles.length > 0 ||
    preview.generatedStructures.length > 0 ||
    preview.routeImpacts.length > 0 ||
    preview.warnings.length > 0
  );
}

/** The badge's spoken label: the decorative ⦿ marker is visual-only. */
function a11yLabel(label: string): string {
  return label.replace(/^⦿\s*/, "");
}

/** Rust's `_costed` paths quote the budget before any geometry check, so a
 *  Standard shortfall reports `insufficientBudget` ahead of placement rules. */
function insufficientBudgetRejection(): GameplayRejection {
  return { code: "insufficientBudget", context: {} };
}

/** Priced placement badge: `⦿ Label · price` when placeable, `⊘ Label ·
 *  price` plus the danger reason when Rust would reject the click.
 *  `spokenLabel` replaces the decorative `·`-joined visual label for the
 *  screen reader (e.g. a spelled-out rotation); `note` adds a second line
 *  whose text is spoken after the price and before any failure reason. */
function pricedPlacementBadge(
  label: string,
  price: string,
  failure: GameplayRejection | null,
  options: { spokenLabel?: string; note?: string } = {},
): CursorBadge {
  const spokenLabel = options.spokenLabel ?? label;
  const noteText = options.note === undefined ? "" : `, ${options.note}`;
  const noteField = options.note === undefined ? {} : { note: options.note };
  if (failure === null) {
    return {
      text: `⦿ ${label} · ${price}`,
      a11yText: `${spokenLabel}, ${price}${noteText}`,
      ...noteField,
    };
  }
  const reason = placementFailureReason(failure);
  return {
    text: `⊘ ${label} · ${price}`,
    a11yText: `${spokenLabel}, ${price}${noteText}, ${reason}`,
    reason,
    tone: "danger",
    ...noteField,
  };
}

/** What dragging on from a one-tile street builds under each road tool; the
 *  Street tool needs no hint because a drag lays the same street a click does. */
const ROAD_DRAG_HINTS: Partial<Record<RoadPreset, string>> = {
  oneWay: "Drag for a one-way street",
  dualBidirectional: "Drag for an avenue",
  dualBus: "Drag for an avenue with bus lanes",
};

/** The badge shown while a preview request is outstanding, or the plain tool
 *  label when none is coming (no mutation implies no request). `hint` is the
 *  road drag cue, shown after the price lead-in when there is one. */
function pendingOrNeutralBadge(
  label: string,
  pending: boolean,
  hint?: string,
): CursorBadge {
  const hintText = hint === undefined ? "" : ` · ${hint}`;
  const hintSpoken = hint === undefined ? "" : `, ${hint}`;
  return pending
    ? {
        text: `${label}${hintText} …`,
        a11yText: `${a11yLabel(label)}${hintSpoken}, preview pending`,
      }
    : {
        text: `${label}${hintText}`,
        a11yText: `${a11yLabel(label)}${hintSpoken}`,
      };
}

function trackDragCue(): CursorBadge {
  return {
    text: "⦿ Track · Drag at least two tiles",
    a11yText: "Track, Drag at least two tiles",
  };
}

/** D2: "Joins junction" belongs on an accepted road-laying stroke when at
 *  least one of the preview's changed tiles belongs to an automatic
 *  junction that is on the map now (the pre-stroke map the player sees —
 *  the preview's result map may already have rebuilt or removed it). A
 *  stroke that only runs over a junction along an existing arm lists those
 *  tiles as skipped and joins nothing. */
function strokeJoinsJunction(
  state: GameState,
  ui: UiState,
  preview: RoadMutationPreviewView,
): boolean {
  if (preview.rejection !== null) {
    return false;
  }
  const mutation = roadMutationForUi(state, ui);
  if (mutation?.type !== "layRoadLine" && mutation?.type !== "layRoad") {
    return false;
  }
  return state.map.roadStructures.some(
    (structure) =>
      structure.kind === "automaticJunction" &&
      structure.footprint.some((tile) =>
        preview.changedTiles.some((changed) => samePoint(changed, tile)),
      ),
  );
}

function previewBadge(
  label: string,
  state: GameState,
  preview: RoadMutationPreviewView,
  joinsJunction = false,
  hint?: string,
): CursorBadge {
  const name = a11yLabel(label);
  const hintText = hint === undefined ? "" : ` · ${hint}`;
  const hintSpoken = hint === undefined ? "" : `, ${hint}`;
  if (preview.rejection !== null) {
    const message = rejectionMessage(preview.rejection);
    // A named cause has a short form for the chip; the spoken text and the
    // message card keep the full sentence.
    const shown =
      preview.rejection.context.blockedReason === undefined
        ? message
        : placementFailureReason(preview.rejection);
    return {
      text: `${label}${hintText} · ${shown} ⊘`,
      a11yText: `${name}${hintSpoken}, ${message} Cannot place.`,
      tone: "warning",
    };
  }
  if (!hasUsefulPreview(preview)) {
    return {
      text: `${label}${hintText}`,
      a11yText: `${name}${hintSpoken}`,
    };
  }
  const impacts = summarizeRouteImpacts(preview.routeImpacts);
  const spokenImpacts = describeRouteImpacts(preview.routeImpacts);
  const warnings = preview.warnings
    .filter(
      (warning) =>
        (warning.code === "tilesBlocked" ||
          warning.code === "tilesUnaffordable") &&
        (warning.context.footprint?.length ?? 0) > 0,
    )
    .map(warningMessage);
  const warningText = warnings.join(" · ");
  const cost =
    preview.cost === 0 || preview.costLabel === null
      ? "Free"
      : preview.costLabel;
  return {
    text: `${label} · ${cost}${hintText}${warningText.length === 0 ? "" : ` · ${warningText}`}${impacts.length === 0 ? "" : ` · ${impacts}`}${joinsJunction ? " · Joins junction" : ""}`,
    a11yText: `${name}, ${cost}${hintSpoken}${warningText.length === 0 ? "" : `, ${warningText}`}${spokenImpacts.length === 0 ? "" : `, ${spokenImpacts}`}${joinsJunction ? ", Joins junction" : ""}`,
    tone: warnings.length > 0 ? "warning" : undefined,
  };
}

/** Tool/preset label shown on the cursor, or null when no badge applies. */
function cursorBadgeText(
  state: GameState,
  ui: UiState,
  preview: RoadMutationPreviewView | null,
): CursorBadge | null {
  const cursor = cursorTile(ui);
  if (cursor === null) {
    // Track still needs its gesture instruction when there is no cursor tile:
    // touch has no persistent hover, and a desktop pointer can leave the board
    // while the tool remains armed.
    return ui.activeTool === "track" && ui.selectedBuilding === null
      ? trackDragCue()
      : null;
  }
  // A held preview belongs to the request that produced it. During a drag
  // that request still describes the in-progress stroke, so a held accepted
  // answer stays — but idle hover has moved to a different tile entirely,
  // and a held rejection may blame a tile the stroke no longer reaches.
  // Both present as a neutral pending badge until the replacement lands.
  const staleHeldPreview = staleHeldRoadPreview(state, ui);
  if (ui.selectedBuilding !== null) {
    const def = BUILDING_CATALOG[ui.selectedBuilding];
    // Rust's `_costed` paths quote the budget before any geometry check, so
    // a Standard shortfall reports insufficientBudget ahead of placement
    // rules — mirror that composition here.
    const failure = !isBuildingAffordableForPresentation(
      state,
      ui.selectedBuilding,
    )
      ? insufficientBudgetRejection()
      : buildingPlacementFailure(
          state,
          ui.selectedBuilding,
          cursor,
          ui.buildingRotation,
        );
    const rotation =
      ui.buildingRotation === 0 ? "" : ` · ${ui.buildingRotation}°`;
    const spokenRotation =
      ui.buildingRotation === 0
        ? ""
        : `, rotated ${ui.buildingRotation} degrees`;
    return pricedPlacementBadge(
      `${def.label}${rotation}`,
      formatQuote(state.rules.economyPreset, def.cost) ?? "Free",
      failure,
      { spokenLabel: `${def.label}${spokenRotation}` },
    );
  }
  switch (ui.activeTool) {
    case "busStop": {
      const def = BUILDING_CATALOG.busStop;
      const failure = !isBuildingAffordableForPresentation(state, "busStop")
        ? insufficientBudgetRejection()
        : busStopPlacementFailure(state, cursor);
      return pricedPlacementBadge(
        def.label,
        formatQuote(state.rules.economyPreset, def.cost) ?? "Free",
        failure,
      );
    }
    case "metroStation": {
      const def = BUILDING_CATALOG.metroStation;
      const failure = !isBuildingAffordableForPresentation(
        state,
        "metroStation",
      )
        ? insufficientBudgetRejection()
        : buildingPlacementFailure(
            state,
            "metroStation",
            cursor,
            ui.buildingRotation,
          );
      // Standard quotes the rolling stock before any metro spending;
      // Creative's null quotes suppress the note entirely.
      const vehiclePrice = formatQuote(
        state.rules.economyPreset,
        METRO_TRAIN_COST,
      );
      const vehicleDaily = formatQuote(
        state.rules.economyPreset,
        METRO_TRAIN_DAILY_COST,
      );
      const note =
        vehiclePrice === null || vehicleDaily === null
          ? undefined
          : `Trains ${vehiclePrice} each + ${vehicleDaily}/day`;
      return pricedPlacementBadge(
        def.label,
        formatQuote(state.rules.economyPreset, def.cost) ?? "Free",
        failure,
        { note },
      );
    }
    case "road": {
      const mutation = roadMutationForUi(state, ui);
      // The chip names what the stroke builds, not the armed preset: one
      // tile — a click or a drag retracted to its start — is always a
      // street, while a longer stroke or a direction cycle shows the
      // selected type.
      const label = `⦿ ${
        mutation?.type === "layRoadLine" ||
        mutation?.type === "cycleRoadDirection"
          ? ROAD_TYPE_NAMES[ui.roadPreset]
          : "Street"
      }`;
      const hint =
        mutation?.type === "layRoad"
          ? ROAD_DRAG_HINTS[ui.roadPreset]
          : undefined;
      if (staleHeldPreview) {
        return pendingOrNeutralBadge(
          label,
          ui.roadMutationPreviewPending,
          hint,
        );
      }
      if (preview !== null) {
        return previewBadge(
          label,
          state,
          preview,
          strokeJoinsJunction(state, ui, preview),
          hint,
        );
      }
      const tile = getTile(state.map, cursor);
      if (tile?.kind === "road" && mutation === null) {
        return { text: "Already road", a11yText: "Already road" };
      }
      return pendingOrNeutralBadge(label, ui.roadMutationPreviewPending, hint);
    }
    case "track": {
      const label = "⦿ Track";
      if (roadMutationForUi(state, ui) === null) {
        return trackDragCue();
      }
      if (staleHeldPreview) {
        return pendingOrNeutralBadge(label, ui.roadMutationPreviewPending);
      }
      if (preview !== null) {
        return previewBadge(label, state, preview);
      }
      return pendingOrNeutralBadge(label, ui.roadMutationPreviewPending);
    }
    case "roundabout": {
      const dimension = ROUNDABOUT_DIMENSIONS[ui.roundaboutSize];
      const label = `⦿ Roundabout ${dimension}×${dimension}`;
      if (preview === null || staleHeldPreview) {
        return pendingOrNeutralBadge(label, ui.roadMutationPreviewPending);
      }
      return previewBadge(label, state, preview);
    }
    case "area": {
      if (ui.selectedArea === null) {
        return null;
      }
      return pricedPlacementBadge(
        `${AREA_LABELS[ui.selectedArea]} zone`,
        "Free",
        areaPaintFailure(state, cursor),
      );
    }
    case "remove": {
      const label = "⦿ Demolish";
      // Idle hover suppresses demolish rejections; during a remove drag the
      // verdict is what the stroke will do, so it stays visible. A drag under
      // the remove tool is always a remove drag (tool switches clear the
      // gesture), so `drag === null` is the whole idle check.
      if (staleHeldPreview) {
        return pendingOrNeutralBadge(label, ui.roadMutationPreviewPending);
      }
      if (
        preview === null ||
        (preview.rejection !== null && ui.drag === null)
      ) {
        return { text: label, a11yText: a11yLabel(label) };
      }
      return previewBadge(label, state, preview);
    }
    case "removeTrack": {
      const label = "⦿ Remove track";
      // Idle hover suppresses removal rejections; during a drag the verdict
      // is what the stroke will do, so it stays visible.
      if (staleHeldPreview) {
        return pendingOrNeutralBadge(label, ui.roadMutationPreviewPending);
      }
      if (
        preview === null ||
        (preview.rejection !== null && ui.drag === null)
      ) {
        return { text: label, a11yText: a11yLabel(label) };
      }
      return previewBadge(label, state, preview);
    }
    default:
      return null;
  }
}

const graphemeSegmenter = new Intl.Segmenter("en", {
  granularity: "grapheme",
});

/** Player-authored route names are unbounded; cap on grapheme boundaries so
 *  the nowrap badge cannot overflow the clipped overlay *and* the cap never
 *  splits a surrogate pair or emoji sequence mid-glyph. */
function truncateGraphemes(text: string, max: number): string {
  const graphemes = Array.from(
    graphemeSegmenter.segment(text),
    (entry) => entry.segment,
  );
  return graphemes.length > max
    ? `${graphemes.slice(0, max - 1).join("")}…`
    : text;
}

/** Single impacts get the full cap; each name in a multi-impact row shares
 *  the badge, so it gets less room. */
const MAX_IMPACT_ROUTE_NAME = 24;
const MAX_MULTI_IMPACT_ROUTE_NAME = 16;
const MAX_NAMED_IMPACTS = 2;

function brokenFirst(
  impacts: RoadMutationPreviewView["routeImpacts"],
): RoadMutationPreviewView["routeImpacts"] {
  return [...impacts].sort(
    (a, b) => (a.kind === "broken" ? 0 : 1) - (b.kind === "broken" ? 0 : 1),
  );
}

/** Names the routes a stroke touches so the player can see which lines break
 *  before committing: a lone impact always fits its name; several name the
 *  first few (broken first) and count the rest to stay bounded. */
function summarizeRouteImpacts(
  impacts: RoadMutationPreviewView["routeImpacts"],
): string {
  if (impacts.length === 1) {
    const only = impacts[0]!;
    return `${truncateGraphemes(only.routeName, MAX_IMPACT_ROUTE_NAME)} ${only.kind}`;
  }
  const sorted = brokenFirst(impacts);
  const named = sorted
    .slice(0, MAX_NAMED_IMPACTS)
    .map(
      (impact) =>
        `${truncateGraphemes(impact.routeName, MAX_MULTI_IMPACT_ROUTE_NAME)} ${impact.kind}`,
    )
    .join(" · ");
  const rest = sorted.length - MAX_NAMED_IMPACTS;
  return rest > 0 ? `${named} · +${rest} more` : named;
}

/** Spoken impact list: names every affected route in plain words. The
 *  readout has no width bound, and counts alone would not say which lines
 *  break. */
function describeRouteImpacts(
  impacts: RoadMutationPreviewView["routeImpacts"],
): string {
  return brokenFirst(impacts)
    .map(
      (impact) =>
        `${impact.routeName} will ${impact.kind === "broken" ? "break" : "reroute"}`,
    )
    .join(", ");
}

function transitNode(state: GameState, nodeId: string) {
  return (
    state.transit.stops.find((node) => node.id === nodeId) ??
    state.transit.stations.find((node) => node.id === nodeId)
  );
}

function pathMidpoint(path: TransitPath): TripPosition | null {
  if (path.steps.length === 0) {
    return null;
  }
  const target = path.totalTravelSeconds / 2;
  let elapsed = 0;
  // The midpoint always lands on some step; an inconsistent total clamps to
  // the last step's endpoint via the progress clamp below.
  let step = path.steps[path.steps.length - 1];
  let stepStart = 0;
  for (const candidate of path.steps) {
    step = candidate;
    stepStart = elapsed;
    elapsed += candidate.travelSeconds;
    if (target <= elapsed) {
      break;
    }
  }
  const progress =
    step.travelSeconds <= 0 ? 0.5 : (target - stepStart) / step.travelSeconds;
  return pointAndTangentAt(step.geometry, Math.max(0, Math.min(1, progress)))
    .point;
}

/** Marker anchor for a failed leg: the missing node when one side is missing,
 *  else the last-valid path midpoint, else the endpoint average. Shared with
 *  the Canvas marker pass so styling and text land on the same anchor. */
export function failedLegMarkerPoint(
  state: GameState,
  leg: RouteLegPath,
): TripPosition | null {
  const from = transitNode(state, leg.fromWaypointId);
  const to = transitNode(state, leg.toWaypointId);
  if (leg.status === "missingNode") {
    return (
      (from?.status === "missing" ? from.position : undefined) ??
      (to?.status === "missing" ? to.position : undefined) ??
      from?.position ??
      to?.position ??
      null
    );
  }
  if (leg.lastValidPath !== null) {
    return pathMidpoint(leg.lastValidPath);
  }
  return from !== undefined && to !== undefined
    ? {
        x: (from.position.x + to.position.x) / 2,
        y: (from.position.y + to.position.y) / 2,
      }
    : (from?.position ?? to?.position ?? null);
}

function routeFailureItems(
  state: GameState,
  ui: UiState,
): MapTextOverlayItem[] {
  if (ui.selectedRouteId === null) {
    return [];
  }
  const busRoute = state.transit.routes.find(
    (route) => route.id === ui.selectedRouteId,
  );
  if (busRoute !== undefined && isUndergroundView(ui)) {
    return [];
  }
  const selected =
    busRoute ??
    state.transit.metroLines.find((line) => line.id === ui.selectedRouteId);
  if (selected === undefined) {
    return [];
  }
  const failureRows = selectRouteFailures(
    state,
    selected.pattern,
    "stopIds" in selected ? selected.stopIds : selected.stationIds,
    selected.legs,
  );
  const items: MapTextOverlayItem[] = [];
  selected.legs.forEach((leg, legIndex) => {
    if (leg.status === "connected") {
      return;
    }
    const failure = failureRows.find((row) => row.legIndex === legIndex);
    const marker = failedLegMarkerPoint(state, leg);
    if (failure === undefined || marker === null) {
      return;
    }
    items.push({
      kind: "routeFailure",
      anchor: marker,
      text: failure.guidance,
    });
  });
  return items;
}

function routeWaypointItems(
  state: GameState,
  ui: UiState,
): MapTextOverlayItem[] {
  const routeEditor = selectRouteEditorView(state, ui, null);
  if (routeEditor === null) {
    return [];
  }
  const nodePositions = new Map(
    [...state.transit.stops, ...state.transit.stations].map((node) => [
      node.id,
      node.position,
    ]),
  );
  const items: MapTextOverlayItem[] = [];
  for (const waypoint of routeEditor.waypoints) {
    const position = nodePositions.get(waypoint.id);
    if (!position) continue;
    items.push({
      kind: "routeWaypoint",
      anchor: position,
      text: String(waypoint.index + 1),
    });
  }
  return items;
}

export function selectMapTextOverlayItems(
  state: GameState,
  ui: UiState,
): MapTextOverlayItem[] {
  const items: MapTextOverlayItem[] = [];

  const cursor = cursorTile(ui);
  const preview = buildRoadMutationPreview(state, ui);
  const badge = cursorBadgeText(state, ui, preview);
  if (badge !== null) {
    items.push({
      kind: "cursorBadge",
      // A track cue without a hover tile is viewport guidance rather than
      // cursor feedback. Keep a neutral map anchor for the shared item
      // shape, but give the DOM overlay a viewport anchor so zoom/pan cannot
      // carry the instruction out of the clipped board.
      anchor: cursor ?? { x: (state.map.width - 1) / 2, y: 0 },
      ...(cursor === null ? { viewportAnchor: { x: 0.5, y: 0 } } : {}),
      ...badge,
    });
  }

  items.push(...routeWaypointItems(state, ui));

  items.push(...routeFailureItems(state, ui));

  return items;
}
