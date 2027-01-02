import type {
  AreaKind,
  BuildingRotation,
  BuildingType,
  ClosedDayEconomy,
  Overlay,
  Point,
  RoadDirection,
  RoadPreset,
  RoundaboutSize,
  Tool,
} from "../domain/types";
import type { BuildGroup } from "../domain/catalog/buildGroups";
import type {
  RoadMutation,
  RoadMutationPreviewResponse,
} from "../runtime/backend/types";
import type { RouteDraft, RouteDraftError } from "./routeDraft";

export type RouteDraftCheckpoint = Pick<
  RouteDraft,
  | "waypointIds"
  | "pattern"
  | "selectedIndex"
  | "interaction"
  | "mode"
  | "source"
>;

export interface RouteDraftHistory {
  past: RouteDraftCheckpoint[];
  future: RouteDraftCheckpoint[];
}

export type RouteDraftNotice = {
  kind: "alreadyOnRoute";
  waypointId: string;
};

export type CommandDestination = "build" | "lines" | "data" | "city";

/** Marker for a Track tap: a fresh object per tap so the feedback lifetime
 *  can tell a new notice from the one already on screen. Track is drag-only
 *  in the UI, so this is local guidance rather than a wire rejection. */
export type TrackTapNotice = Record<string, never>;

/** The last resolved road-mutation preview, kept on screen until its
 *  replacement lands. `mutation` records which request produced it so a
 *  generation-mismatched answer can prove it still describes the pointer's
 *  current mutation instead of posing as it — a record without one cannot. */
export type HeldRoadMutationPreview = RoadMutationPreviewResponse & {
  mutation?: RoadMutation;
};

/** Tools that drive placement via a press-drag gesture rather than a click. */
export type DragTool = "road" | "track" | "remove" | "removeTrack" | "area";

/** An in-progress road/track/remove/removeTrack/area drag. Atomic by construction —
 *  `tool`, `start`, and `current` are always present together (and the `area`
 *  variant additionally carries its `area: AreaKind`), so the illegal states
 *  a three-field model allows (a start with no current tile, an area drag
 *  without an area kind, or a drag lingering after switching to a non-drag
 *  tool) are unrepresentable. Consumers collapse to a single `drag === null`
 *  check. */
export type DragGesture =
  | {
      tool: "road" | "track" | "remove" | "removeTrack";
      start: Point;
      current: Point;
    }
  | {
      tool: "area";
      area: AreaKind;
      start: Point;
      current: Point;
    };

export interface UiState {
  activeTool: Tool;
  /** Road build style for the road tool's drag gesture. */
  roadPreset: RoadPreset;
  /** Fixed authoritative stamp requested by the click-only roundabout tool. */
  roundaboutSize: RoundaboutSize;
  /** In-progress drag gesture, or null when idle. */
  drag: DragGesture | null;
  activeOverlay: Overlay | null;
  selectedId: string | null;
  selectedNodeKind: "stop" | "station" | null;
  selectedVehicleId: string | null;
  selectedBuilding: BuildingType | null;
  selectedArea: AreaKind | null;
  /** Open Build drill-down group, or null when showing the command plates. */
  activeBuildGroup: BuildGroup | null;
  buildingRotation: BuildingRotation;
  /** Cursor tile while idle (badge / hover highlight / building preview). */
  hoverTile: Point | null;
  routeDraft: RouteDraft | null;
  routeDraftHistory: RouteDraftHistory;
  routeDraftNotice: RouteDraftNotice | null;
  /** Set by blocked command attempts while a route draft owns the shell;
   *  cleared by the next valid draft interaction, save/cancel/new draft,
   *  an allowed Lines close/reopen, or stale-Reload cleanup. Independent
   *  from the editor's duplicate-waypoint notice. */
  routeDraftCommandBlocked: boolean;
  routePreviewError: RouteDraftError | null;
  /** Recoverable host failure for the current route preview request. */
  routePreviewHostError: string | null;
  roadPreviewGeneration: number;
  roadMutationPreview: HeldRoadMutationPreview | null;
  /** Recoverable host failure for the current road preview request. */
  roadMutationPreviewError: string | null;
  roadMutationPreviewPending: boolean;
  /** Post-dispatch road feedback: a direction cycle always records (it
   *  confirms the new direction); a road stroke records only when it broke
   *  lines that were connected, so `brokenRouteNames` is never empty there. */
  roadDirectionNotice:
    | {
        kind: "direction";
        direction: RoadDirection | null;
        brokenRouteNames: string[];
      }
    | { kind: "stroke"; brokenRouteNames: string[] }
    | null;
  /** Local Track tap guidance; null when absent. */
  trackTapNotice: TrackTapNotice | null;
  /** The closed-day record behind the live day-end notice, armed only by an
   *  accepted tick that closed a new day; null when absent. The record is the
   *  notice identity, so the expiry timer can tell its own notice from a
   *  replacement; restore/reset install fresh UI and never replay a saved
   *  summary. Independent from gameplay feedback and its timer. */
  dayEndNotice: ClosedDayEconomy | null;
  /** Set once when the running chapter changes to finished; cleared by the
   *  results card and fresh with each city. Never saved. */
  chapterResultsOpen: boolean;
  /** Chapter goals card fold choice; null means the player has not chosen
   *  yet, so narrow map areas start folded. Fresh with each city, never saved. */
  goalsCardFolded: boolean | null;
  selectedRouteId: string | null;
  routeFailureFocus: { routeId: string; legIndex: number } | null;
  activeCommandDestination: CommandDestination | null;
}

export function isSelectMode(ui: UiState): boolean {
  return (
    ui.activeTool === "inspect" &&
    ui.selectedBuilding === null &&
    ui.selectedArea === null
  );
}

/** Whether the overlay's branch structure currently reaches the held
 *  road-mutation preview at all: mid-drag with any non-area tool (area
 *  drags return before it), or idle with a road-family tool armed. Staleness
 *  is separate: full visibility is this gate AND NOT staleHeldRoadPreview. */
export function heldRoadPreviewVisible(ui: UiState): boolean {
  if (ui.drag !== null) return ui.drag.tool !== "area";
  return (
    ui.activeTool === "road" ||
    ui.activeTool === "track" ||
    ui.activeTool === "roundabout" ||
    ui.activeTool === "remove" ||
    ui.activeTool === "removeTrack"
  );
}

/** Clears the held road-mutation preview together with its pending and error
 *  markers — the three fields describe one request's lifecycle, so they move
 *  as a unit. Returns the same object when nothing is armed, so callers can
 *  run it unconditionally without forcing a commit. */
export function clearRoadMutationPreview(ui: UiState): UiState {
  if (
    ui.roadMutationPreview === null &&
    ui.roadMutationPreviewError === null &&
    !ui.roadMutationPreviewPending
  ) {
    return ui;
  }
  return {
    ...ui,
    roadMutationPreview: null,
    roadMutationPreviewError: null,
    roadMutationPreviewPending: false,
  };
}

export function createUiState(): UiState {
  return {
    activeTool: "inspect",
    roadPreset: "twoWay",
    roundaboutSize: "compact2x2",
    drag: null,
    activeOverlay: null,
    selectedId: null,
    selectedNodeKind: null,
    selectedVehicleId: null,
    selectedBuilding: null,
    selectedArea: null,
    activeBuildGroup: null,
    buildingRotation: 0,
    hoverTile: null,
    routeDraft: null,
    routeDraftHistory: { past: [], future: [] },
    routeDraftNotice: null,
    routeDraftCommandBlocked: false,
    routePreviewError: null,
    routePreviewHostError: null,
    roadPreviewGeneration: 0,
    roadMutationPreview: null,
    roadMutationPreviewError: null,
    roadMutationPreviewPending: false,
    roadDirectionNotice: null,
    trackTapNotice: null,
    dayEndNotice: null,
    chapterResultsOpen: false,
    goalsCardFolded: null,
    selectedRouteId: null,
    routeFailureFocus: null,
    activeCommandDestination: null,
  };
}
