import type {
  AreaKind,
  BuildingType,
  RoadPreset,
  RoundaboutSize,
  Tool,
} from "../domain/types";
import {
  BUILD_GROUPS,
  buildGroupItems,
  type BuildItemAction,
  type BuildMenuItem,
} from "../domain/catalog/buildGroups";

/** The slice of UI state that decides which Build menu item is armed.
 *  `UiState` satisfies this structurally; `BuildPanel` passes its props. */
export interface ActiveBuildSelection {
  activeTool: Tool;
  selectedArea: AreaKind | null;
  selectedBuilding: BuildingType | null;
  roadPreset: RoadPreset;
  roundaboutSize: RoundaboutSize;
}

/** Whether a build-menu action matches the armed tool/building/zone/preset.
 *  Mirrors the highlight rule the Build panel always used: a selected
 *  building wins outright, every other action also requires no building. */
export function isBuildItemActive(
  selection: ActiveBuildSelection,
  action: BuildItemAction,
): boolean {
  if (action.kind === "building") {
    return selection.selectedBuilding === action.building;
  }
  if (selection.selectedBuilding !== null) {
    return false;
  }
  switch (action.kind) {
    case "area":
      return (
        selection.activeTool === "area" &&
        selection.selectedArea === action.area
      );
    case "road":
      return (
        selection.activeTool === "road" &&
        selection.roadPreset === action.roadPreset
      );
    case "roundabout":
      return (
        selection.activeTool === "roundabout" &&
        selection.roundaboutSize === action.size
      );
    case "tool":
      return selection.activeTool === action.tool;
    case "track":
      return selection.activeTool === "track";
    case "removeTrack":
      return selection.activeTool === "removeTrack";
  }
}

/** The single armed Build menu item across every group, or null when no
 *  build-family tool is active (Select, Demolish, route tools, inspect). */
export function activeBuildItem(
  selection: ActiveBuildSelection,
): BuildMenuItem | null {
  for (const group of BUILD_GROUPS) {
    const item = buildGroupItems(group).find((candidate) =>
      isBuildItemActive(selection, candidate.action),
    );
    if (item !== undefined) {
      return item;
    }
  }
  return null;
}
