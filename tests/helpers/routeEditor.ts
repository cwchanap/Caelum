import type { RouteEditorView } from "../../src/runtime/types";

/** Affordable two-vehicle bus quote matching the Rust preview DTO. */
export const FLEET_QUOTE: NonNullable<RouteEditorView["initialFleet"]> = {
  vehicles: 2,
  targetHeadwaySeconds: 600,
  cost: 16_000,
  estimatedDailyOperatingCost: 800,
  shortfall: false,
  shortfallReason: null,
  costLabel: "$16,000",
  runningCostLabel: "$800/day",
  qualifierLabel:
    "Estimate from the current quote — actual fleet and cost depend on your budget when you save and show on the line's card.",
};

/**
 * Shared `RouteEditorView` fixture for route-editor/lines-panel UI tests.
 * Defaults to a connected two-waypoint bus draft in "create" mode; pass
 * `overrides` to mutate individual fields. Extracted here so
 * `routeEditor.test.ts` and `linesPanel.test.ts` share one source of truth.
 */
export function createDraftView(
  overrides: Partial<RouteEditorView> = {},
): RouteEditorView {
  return {
    source: "create",
    title: "New bus line",
    name: null,
    color: null,
    mode: "bus",
    pattern: "loop",
    waypoints: [
      {
        id: "stop-001",
        index: 0,
        label: "Stop A",
        status: "present",
        selected: true,
      },
      {
        id: "stop-002",
        index: 1,
        label: "Stop B",
        status: "present",
        selected: false,
      },
    ],
    selectedIndex: 0,
    interaction: "replace",
    previewPending: false,
    previewStatus: "connected",
    previewMessage: "Connected",
    previewWarnings: [],
    canSave: true,
    canReload: false,
    canUndo: false,
    canRedo: false,
    notice: null,
    commandBlocked: false,
    failures: [],
    initialFleet: FLEET_QUOTE,
    ...overrides,
  };
}
