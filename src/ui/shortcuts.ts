import {
  buildGroupItems,
  type BuildMenuGroup,
  type BuildMenuItem,
} from "../domain/catalog/buildGroups";

export const BUILD_KEY = "b";
export const ROTATE_KEY = "r";
export const TRACK_KEY = "t";
export const DEMOLISH_KEY = "d";
export const SELECT_KEY = "v";
export const PAUSE_KEY = "p";

/** First nine visible leaf items in the order they render, keyed by item ID.
 *  Card badges and the window key handler share this table; the keys apply
 *  only while that Build leaf group is open. */
export function buildGroupShortcuts(
  group: BuildMenuGroup,
): Record<string, string> {
  return Object.fromEntries(
    buildGroupItems(group)
      .slice(0, 9)
      .map((item, index) => [item.id, String(index + 1)]),
  );
}

export function findBuildGroupShortcutItem(
  group: BuildMenuGroup,
  key: string,
): BuildMenuItem | undefined {
  if (!/^[1-9]$/.test(key)) return undefined;
  return buildGroupItems(group)[Number(key) - 1];
}
