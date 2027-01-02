import { AREA_LABELS } from "../domain/catalog/areas";
import { BUILDING_CATALOG } from "../domain/catalog/buildings";
import { duplicateCityNameMessage } from "../domain/cityName";
import type {
  AreaKind,
  BlockedTileReason,
  BuildingType,
  GameplayRejection,
} from "../domain/types";
import type { RouteLegKind } from "../domain/types";
import type {
  CitySaveStoreError,
  CitySaveStoreOperation,
} from "../persistence/citySaveStore";
import type { SnapshotError } from "./backend/persistenceContract";
import type { GameplayWarning } from "./backend/types";
import type { RouteFailureRow } from "./types";
import type { WorkingSaveError } from "./workingSaveRuntime";

const numberFormat = new Intl.NumberFormat("en-US");
const money = (value: number): string => numberFormat.format(value);

function assertNever(value: never, label: string): string {
  // In dev/test, surface unknown codes immediately so a Rust/TS enum drift is
  // caught loudly. In production, fall back to a generic message instead of
  // throwing — a rejection toast must never crash the UI over an unrecognized
  // code that Rust may have added before TS caught up.
  if (import.meta.env.DEV) {
    throw new Error(`Unhandled ${label}: ${String(value)}`);
  }
  return "This action could not be completed.";
}

/** What a zone's land is good for, phrased as something the player can pick. */
const ZONE_SUGGESTIONS: Record<AreaKind, string> = {
  residential: "a home",
  commercial: "a shop or cinema",
  industrial: "a factory or warehouse",
  office: "an office",
  civic: "a clinic or school",
  park: "a park plaza",
};

function indefiniteArticle(label: string): "a" | "an" {
  return /^[aeiou]/i.test(label) ? "an" : "a";
}

/** Sentence-initial "A factory" / "An office tower" for a building type. */
function buildingArticle(buildingType: BuildingType | undefined): string {
  const name =
    buildingType === undefined
      ? "building"
      : BUILDING_CATALOG[buildingType].label.toLowerCase();
  const article = indefiniteArticle(name);
  return `${article === "an" ? "An" : "A"} ${name}`;
}

/** Mid-sentence "an Industrial" / "a Residential" for a zone label. */
function zoneArticle(area: AreaKind): string {
  const label = AREA_LABELS[area];
  return `${indefiniteArticle(label)} ${label}`;
}

/** What blocked a build, as the message and as the hover chip's short form. */
const BLOCKED_REASON_COPY: Record<
  BlockedTileReason,
  { message: string; hover: string }
> = {
  busStop: { message: "A stop is in the way.", hover: "Stop in the way" },
  building: {
    message: "A building is in the way.",
    hover: "Building in the way",
  },
  roundabout: {
    message: "A roundabout is in the way.",
    hover: "Roundabout in the way",
  },
  differentRoad: {
    message: "A different road is already here. Demolish it first.",
    hover: "Different road here",
  },
  water: {
    message: "You can't build on water.",
    hover: "Can't build on water",
  },
  station: {
    message: "Demolish the station before removing its track.",
    hover: "Demolish station first",
  },
};

export function rejectionMessage(rejection: GameplayRejection): string {
  const { code, context } = rejection;
  if (context.blockedReason !== undefined) {
    return BLOCKED_REASON_COPY[context.blockedReason].message;
  }
  switch (code) {
    case "insufficientBudget": {
      const detail =
        "Needs $" +
        money(context.requiredBudget ?? 0) +
        "; only $" +
        money(context.availableBudget ?? 0) +
        " is available.";
      return context.savedWithoutFleet
        ? `Saved without fleet: ${detail}`
        : detail;
    }
    case "routeChangedWhileEditing":
      return "This route changed while you were editing it. Reload the saved route.";
    case "routeRevisionExhausted":
      return `${context.routeId ?? "That route"} cannot be edited because its revision ${numberFormat.format(context.actualRevision ?? 0)} is exhausted.`;
    case "disconnectedLeg":
      return `No legal path connects ${
        context.fromWaypointId ?? "the selected node"
      } to ${context.toWaypointId ?? "the next node"}.`;
    case "unsafeRoundaboutPortMapping":
      return "The roads crossing this footprint cannot map safely to roundabout ports.";
    case "invalidSpeed":
      return "That simulation speed is not supported.";
    case "blockedTile":
    case "blockedFootprint":
      return "That tile is blocked.";
    case "noRoomToNarrow":
      return "The avenue doesn't fit the road here. Widen at least 3 tiles in a row.";
    case "outOfBounds":
      return "That location is outside the map.";
    case "roadRequired":
      return "Build a road here first.";
    case "noRoadAccess":
      return "That stop has no road access.";
    case "stopMustBeBesideRoad":
      return "Place stops beside a road, not on it.";
    case "trackRequired":
      return "Build track here first.";
    case "stationNeedsEmptyLand":
      return "Place the station on empty land, not on a road.";
    case "invalidRoadStroke":
      return "That road stroke has no valid tiles.";
    case "invalidTrackStroke":
      return "That track stroke has no valid tiles.";
    case "oneWayParallelTooClose":
      return "Keep parallel one-way streets at least 3 tiles apart.";
    case "roadDirectionNeedsStraightRoad":
      return "Only straight roads can be one-way.";
    case "nodeAlreadyExists":
      return "A compatible transit node already occupies that anchor.";
    case "ambiguousTransitNode":
      return "More than one missing node matches this anchor; edit the route first.";
    case "missingRouteNode":
      return `${context.nodeId ?? "A route node"} is missing.`;
    case "incompatibleRouteNode":
      return `${context.nodeId ?? "That node"} is not compatible with this route mode.`;
    case "tooFewRouteNodes":
      return "A route needs at least two distinct live nodes.";
    case "duplicateRouteNodes":
      return "Each route waypoint must be distinct.";
    case "routeNotFound":
      return `${context.routeId ?? "That route"} no longer exists.`;
    case "inactiveRoute":
      return `${context.routeId ?? "That route"} is inactive.`;
    case "structureNotFound":
      return `${context.structureId ?? "That road structure"} no longer exists.`;
    case "invalidPlatform":
      return "That platform cannot serve this route.";
    case "invalidBuildingPlacement":
      return "That building cannot be placed on this footprint.";
    case "buildingRequiresMatchingZone": {
      const { buildingType, requiredArea, foundArea } = context;
      if (requiredArea !== undefined && foundArea !== undefined) {
        return `${buildingArticle(buildingType)} needs ${AREA_LABELS[requiredArea]} land. Paint ${zoneArticle(requiredArea)} zone here first, or pick ${ZONE_SUGGESTIONS[foundArea]} for ${AREA_LABELS[foundArea]} land.`;
      }
      return "Buildings need zoned land. Paint a matching zone here first.";
    }
    case "invalidHeadway":
      return "Target interval must be at least 30 min (game clock).";
    case "headwayNotSet":
      return "Set a target interval before deploying a fleet.";
    case "fleetAlreadyAssigned":
      return "This route already has a fleet.";
    case "vehiclesOccupied":
      return "Every removable vehicle on this line has riders.";
    case "nothingToUndo":
      return "There is nothing to undo.";
    case "undoExpired":
      return "Too much time has passed to undo that build.";
    case "undoConflict":
      if (context.routeId !== undefined) {
        return `${context.routeId} would lose its connection, so that build can't be undone.`;
      }
      if (context.point !== undefined) {
        return `Newer construction blocks that build's site at (${context.point.x}, ${context.point.y}), so it can't be undone.`;
      }
      return "That build can't be undone.";
    default:
      return assertNever(code, "rejection code");
  }
}

/**
 * Short hover reason for a local placement failure. Placement helpers only
 * ever emit the geometry/budget codes below; anything else falls back to the
 * full {@link rejectionMessage} sentence so an unexpected code still reads
 * sensibly instead of crashing the badge.
 */
export function placementFailureReason(rejection: GameplayRejection): string {
  const { code, context } = rejection;
  if (context.blockedReason !== undefined) {
    return BLOCKED_REASON_COPY[context.blockedReason].hover;
  }
  switch (code) {
    case "insufficientBudget":
      return "Not enough money";
    case "outOfBounds":
      return "Outside the map";
    case "blockedFootprint":
    case "blockedTile":
      return "Tile is blocked";
    case "stopMustBeBesideRoad":
      return "Place beside a road, not on it";
    case "trackRequired":
      return "Needs metro track";
    case "stationNeedsEmptyLand":
      return "Not on a road";
    case "nodeAlreadyExists":
      return "Station already here";
    case "buildingRequiresMatchingZone":
      return context.requiredArea === undefined
        ? "Needs matching zone"
        : `Needs ${AREA_LABELS[context.requiredArea]} zone`;
    case "noRoadAccess":
      return "Needs a connected road nearby";
    default:
      return rejectionMessage(rejection);
  }
}

export function routeFailureGuidance(
  reason: RouteFailureRow["reason"],
  context: { isLoopClosing: boolean; legKind: RouteLegKind },
): string {
  if (reason === "roadCut") {
    return "The road is cut. A road tile is missing on this leg. Drag a road across the gap to reconnect it.";
  }
  if (reason === "oneWayNoReturn") {
    return "One-way streets block this leg. Add a turnaround, a roundabout or a two-way road.";
  }
  if (reason === "noLegalTurnaround") {
    return "No legal U-turn here; add a junction or roundabout.";
  }
  if (reason === "networkDisconnected" && context.isLoopClosing) {
    return "Loop can't close here; remove a stop or switch to Shuttle.";
  }
  if (
    reason === "networkDisconnected" &&
    context.legKind === "terminalReversal"
  ) {
    return "No turnaround path here; add a junction or roundabout nearby.";
  }
  if (reason === "noRoadAccess") {
    return "Stop has no adjacent road.";
  }
  if (reason === "noLegalEntryHeading" || reason === "noLegalExitHeading") {
    return "Road direction doesn't allow serving this stop here.";
  }
  if (reason === "missingNode") {
    return "Restore the missing node at its former location.";
  }
  return "Roads not connected between these stops.";
}

export function warningMessage(warning: GameplayWarning): string {
  const { code, context } = warning;
  const skipped = context.footprint?.length ?? 0;
  switch (code) {
    case "existingBrokenLeg":
      return "This leg was already disconnected in the saved route.";
    case "tilesBlocked":
      if (context.blockedReason === "water") {
        return `Can't build on water, ${numberFormat.format(skipped)} ${skipped === 1 ? "tile" : "tiles"} skipped`;
      }
      return `${numberFormat.format(skipped)} ${skipped === 1 ? "tile" : "tiles"} blocked`;
    case "tilesUnaffordable":
      return `Not enough money, ${numberFormat.format(skipped)} ${skipped === 1 ? "tile" : "tiles"} skipped`;
    case "routeWillReroute":
      return "This will reroute the saved path.";
    case "routeWillBreak":
      return "This will break the saved route.";
    default:
      return assertNever(code, "warning code");
  }
}

function cityStoreOperationMessage(operation: CitySaveStoreOperation): string {
  switch (operation) {
    case "listCities":
      return "Could not load the city list.";
    case "readCity":
      return "Could not load that city.";
    case "createCity":
      return "Could not save the new city.";
    case "updateCity":
      return "Could not save the city.";
    case "renameCity":
      return "Could not rename the city.";
    case "deleteCity":
      return "Could not delete the city.";
    default:
      return assertNever(operation, "city save operation");
  }
}

export function workingSaveErrorMessage(error: WorkingSaveError): string {
  switch (error.kind) {
    case "busy":
      return "Another city action is already in progress.";
    case "unavailable":
      return "City storage is unavailable.";
    case "noActiveCity":
      return "No city is active.";
    case "switchSaveFailed":
      return "Couldn't save the current city, so nothing was switched.";
    case "loadFailed":
      // The named city card owns this feedback; this fallback reproduces
      // the safe strings the unwrapped variants produced.
      return "operation" in error.error
        ? cityStoreOperationMessage(error.error.operation)
        : "Could not apply the city state.";
    case "emptyName":
      return "Name your city.";
    case "duplicateName":
      // error.name is the existing city's stored spelling, so this names
      // the same city the inline hints do.
      return duplicateCityNameMessage(error.name);
    case "chapterExists":
      return "This chapter already has a saved city.";
    case "chapterMismatch":
      return "That saved chapter city changed. Refresh and try again.";
    case "sandbox":
      return "Could not create that city setup.";
    case "backend":
      return "Could not apply the city state.";
    case "store":
      return cityStoreOperationMessage(error.error.operation);
    default:
      return assertNever(error, "working-save error");
  }
}

// Copy for the named load-failure card. Damaged/older snapshots get the
// mockup's explanation; store and host failures stay neutral because the
// save may be fine — never expose diagnostics or claim untested cities
// were validated.
export function cityLoadFailureCopy(
  cityName: string,
  cause: CitySaveStoreError | SnapshotError,
): { title: string; detail: string } {
  const title = `${cityName} couldn't be opened`;
  const nextSteps = `Delete ${cityName} or open another city.`;
  if (cause.code === "unsupportedSchema" || cause.code === "invalidSnapshot") {
    return {
      title,
      detail: `This save was made by an older version of Caelum, or it is damaged. Your other cities are still available. ${nextSteps}`,
    };
  }
  const problem = "operation" in cause ? "read" : "opened";
  return { title, detail: `The save couldn't be ${problem}. ${nextSteps}` };
}
