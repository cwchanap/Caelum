import { describe, expect, it } from "vitest";
import type { GameState, RouteLegPath } from "../../src/domain/types";
import { selectMapTextOverlayItems } from "../../src/render/mapTextOverlay";
import type { RoadMutationPreviewResponse } from "../../src/runtime/backend/types";
import { roadMutationForUi } from "../../src/runtime/roadMutations";
import { createUiState, type UiState } from "../../src/ui/uiState";
import { createDraft } from "../../src/ui/routeDraft";
import {
  addTestBusRoute,
  addTestBusStop,
  addTestMetroStation,
  createTestGameState,
} from "../helpers/gameState";
import { withAreas, withRoads, withTracks } from "../helpers/mapFixtures";
import type { TransitPath } from "../../src/domain/types";

type MapTextOverlayItem = ReturnType<typeof selectMapTextOverlayItems>[number];

function itemsOfKind<K extends MapTextOverlayItem["kind"]>(
  state: GameState,
  ui: UiState,
  kind: K,
): Extract<MapTextOverlayItem, { kind: K }>[] {
  return selectMapTextOverlayItems(state, ui).filter(
    (item): item is Extract<MapTextOverlayItem, { kind: K }> =>
      item.kind === kind,
  );
}

function markerPath(
  from: { x: number; y: number },
  to: { x: number; y: number },
): TransitPath {
  return {
    kind: "road",
    steps: [
      {
        position: from,
        enteringHeading: "east",
        leavingHeading: "east",
        movement: "straight",
        geometry: { kind: "line", from, to },
        travelSeconds: 1,
      },
    ],
    totalTravelSeconds: 1,
  };
}

describe("selectMapTextOverlayItems", () => {
  it("derives the cursor badge wording", () => {
    const state = withRoads(createTestGameState(), [{ x: 7, y: 8 }]);
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreset: "oneWay" as const,
      hoverTile: { x: 7, y: 8 },
      roadMutationPreviewPending: true,
    };

    const items = itemsOfKind(state, ui, "cursorBadge");

    expect(items).toEqual([
      {
        kind: "cursorBadge",
        anchor: { x: 7, y: 8 },
        text: "⦿ One-way street …",
        a11yText: "One-way street, preview pending",
      },
    ]);
  });

  it.each(["twoWay", "dualBidirectional"] as const)(
    "shows a neutral Already road badge over a road under the %s preset",
    (preset) => {
      const state = withRoads(createTestGameState(), [{ x: 7, y: 8 }]);
      const ui = {
        ...createUiState(),
        activeTool: "road" as const,
        roadPreset: preset,
        hoverTile: { x: 7, y: 8 },
      };

      const items = itemsOfKind(state, ui, "cursorBadge");

      expect(items).toEqual([
        {
          kind: "cursorBadge",
          anchor: { x: 7, y: 8 },
          text: "Already road",
          a11yText: "Already road",
        },
      ]);
    },
  );

  it("does not show Already road while a chargeable stroke ends on a road", () => {
    const state = withRoads(createTestGameState(), [
      { x: 6, y: 3 },
      { x: 6, y: 4 },
      { x: 6, y: 5 },
    ]);
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      roadPreset: "twoWay" as const,
      hoverTile: { x: 6, y: 4 },
      drag: {
        tool: "road" as const,
        start: { x: 4, y: 4 },
        current: { x: 6, y: 4 },
      },
      roadMutationPreviewPending: true,
    };

    const items = itemsOfKind(state, ui, "cursorBadge");

    expect(items).toEqual([
      {
        kind: "cursorBadge",
        anchor: { x: 6, y: 4 },
        text: "⦿ Street …",
        a11yText: "Street, preview pending",
      },
    ]);
  });

  it("anchors the cursor badge on the drag current tile", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "remove" as const,
      hoverTile: { x: 1, y: 1 },
      drag: {
        tool: "remove" as const,
        start: { x: 2, y: 2 },
        current: { x: 4, y: 2 },
      },
    };

    const items = itemsOfKind(state, ui, "cursorBadge");

    expect(items).toEqual([
      {
        kind: "cursorBadge",
        anchor: { x: 4, y: 2 },
        text: "⦿ Demolish",
        a11yText: "Demolish",
      },
    ]);
  });

  it("emits no cursor badge without a hover tile", () => {
    const items = itemsOfKind(
      createTestGameState(),
      createUiState(),
      "cursorBadge",
    );
    expect(items).toHaveLength(0);
  });

  it("keeps the two-tile track instruction available without a hover tile", () => {
    const state = createTestGameState();
    const items = itemsOfKind(
      state,
      { ...createUiState(), activeTool: "track" as const },
      "cursorBadge",
    );
    expect(items).toEqual([
      {
        kind: "cursorBadge",
        anchor: { x: (state.map.width - 1) / 2, y: 0 },
        viewportAnchor: { x: 0.5, y: 0 },
        text: "⦿ Track · Drag at least two tiles",
        a11yText: "Track, Drag at least two tiles",
      },
    ]);
  });

  it("numbers route draft waypoint handles at their node positions", () => {
    let state = createTestGameState();
    state = addTestBusStop(state, { x: 3, y: 3 });
    state = addTestBusStop(state, { x: 8, y: 3 });
    const ui: UiState = {
      ...createUiState(),
      activeTool: "busRoute",
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: state.transit.stops.map((stop) => stop.id),
        selectedIndex: null,
        interaction: "append",
        generation: 1,
        previewPending: false,
        preview: null,
      },
    };

    const items = itemsOfKind(state, ui, "routeWaypoint");

    expect(items).toEqual([
      { kind: "routeWaypoint", anchor: { x: 3, y: 3 }, text: "1" },
      { kind: "routeWaypoint", anchor: { x: 8, y: 3 }, text: "2" },
    ]);
  });

  it("omits draft waypoints whose node left the network", () => {
    let state = createTestGameState();
    state = addTestBusStop(state, { x: 3, y: 3 });
    const ui: UiState = {
      ...createUiState(),
      activeTool: "busRoute",
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: [state.transit.stops[0]!.id, "ghost-stop"],
        selectedIndex: null,
        interaction: "append",
        generation: 1,
        previewPending: false,
        preview: null,
      },
    };

    const items = itemsOfKind(state, ui, "routeWaypoint");

    expect(items).toEqual([
      { kind: "routeWaypoint", anchor: { x: 3, y: 3 }, text: "1" },
    ]);
  });

  it("merges useful Rust preview feedback into the cursor badge", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      hoverTile: { x: 7, y: 8 },
      roadPreviewGeneration: 3,
      roadMutationPreview: {
        generation: 3,
        changedTiles: [{ x: 5, y: 6 }],
        authoredTiles: [],
        generatedStructures: [],
        cost: 500,
        skippedTiles: [],
        routeImpacts: [
          { routeId: "route-z", kind: "broken" as const },
          { routeId: "route-a", kind: "rerouted" as const },
        ],
        warnings: [],
        rejection: null,
      },
    };

    const items = itemsOfKind(state, ui, "cursorBadge");

    expect(items).toEqual([
      {
        kind: "cursorBadge",
        anchor: { x: 7, y: 8 },
        text: "⦿ Street · $500 · route-z broken · route-a rerouted",
        a11yText: "Street, $500, route-z will break, route-a will reroute",
      },
    ]);
  });

  it("keeps the last resolved preview during a drag while a newer request is pending", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      hoverTile: { x: 5, y: 6 },
      drag: {
        tool: "road" as const,
        start: { x: 4, y: 6 },
        current: { x: 5, y: 6 },
      },
      roadPreviewGeneration: 2,
      roadMutationPreview: {
        generation: 1,
        // The held answer resolved for this same (4,6)→(5,6) stroke, so its
        // verdict still describes a prefix of the pending request's stroke.
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 4, y: 6 },
            { x: 5, y: 6 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [{ x: 5, y: 6 }],
        authoredTiles: [],
        generatedStructures: [],
        cost: 100,
        skippedTiles: [],
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };

    expect(itemsOfKind(state, ui, "cursorBadge")).toEqual([
      {
        kind: "cursorBadge",
        anchor: { x: 5, y: 6 },
        text: "⦿ Street · $100",
        a11yText: "Street, $100",
      },
    ]);
  });

  it("shows neutral pending instead of a held accepted verdict the stroke retracted past", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      hoverTile: { x: 5, y: 6 },
      drag: {
        tool: "road" as const,
        start: { x: 4, y: 6 },
        current: { x: 5, y: 6 },
      },
      roadPreviewGeneration: 2,
      roadMutationPreviewPending: true,
      roadMutationPreview: {
        generation: 1,
        // The held answer resolved for the longer (4,6)→(7,6) stroke; the
        // retracted stroke commits only its first two tiles, so the old
        // cost cannot stand in as this stroke's verdict.
        mutation: {
          type: "layRoadLine" as const,
          points: [
            { x: 4, y: 6 },
            { x: 5, y: 6 },
            { x: 6, y: 6 },
            { x: 7, y: 6 },
          ],
          preset: "twoWay" as const,
        },
        changedTiles: [
          { x: 4, y: 6 },
          { x: 5, y: 6 },
          { x: 6, y: 6 },
          { x: 7, y: 6 },
        ],
        authoredTiles: [],
        generatedStructures: [],
        cost: 400,
        skippedTiles: [],
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };

    expect(itemsOfKind(state, ui, "cursorBadge")).toEqual([
      {
        kind: "cursorBadge",
        anchor: { x: 5, y: 6 },
        text: "⦿ Street …",
        a11yText: "Street, preview pending",
      },
    ]);
  });

  it("shows neutral pending instead of a held rejection mid-drag", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      hoverTile: { x: 6, y: 6 },
      drag: {
        tool: "road" as const,
        start: { x: 4, y: 6 },
        current: { x: 4, y: 6 },
      },
      roadPreviewGeneration: 2,
      roadMutationPreviewPending: true,
      roadMutationPreview: {
        generation: 1,
        changedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        skippedTiles: [{ x: 6, y: 6 }],
        routeImpacts: [],
        warnings: [],
        rejection: { code: "blockedTile" as const, context: {} },
      },
    };

    // The player retracted the stroke below the blocked tile; the old
    // rejection cannot keep claiming this stroke is blocked.
    expect(itemsOfKind(state, ui, "cursorBadge")).toEqual([
      {
        kind: "cursorBadge",
        anchor: { x: 4, y: 6 },
        text: "⦿ Street …",
        a11yText: "Street, preview pending",
      },
    ]);
  });

  it("shows neutral pending instead of a held preview's verdict at idle hover", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      hoverTile: { x: 5, y: 6 },
      roadPreviewGeneration: 2,
      roadMutationPreviewPending: true,
      roadMutationPreview: {
        generation: 1,
        changedTiles: [{ x: 4, y: 6 }],
        authoredTiles: [],
        generatedStructures: [],
        cost: 100,
        skippedTiles: [],
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };

    expect(itemsOfKind(state, ui, "cursorBadge")).toEqual([
      {
        kind: "cursorBadge",
        anchor: { x: 5, y: 6 },
        text: "⦿ Street …",
        a11yText: "Street, preview pending",
      },
    ]);
  });

  it("does not present a held rejection as the new idle tile's verdict", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "road" as const,
      hoverTile: { x: 5, y: 6 },
      roadPreviewGeneration: 2,
      roadMutationPreviewPending: true,
      roadMutationPreview: {
        generation: 1,
        changedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        skippedTiles: [],
        routeImpacts: [],
        warnings: [],
        rejection: { code: "blockedTile" as const, context: {} },
      },
    };

    const items = itemsOfKind(state, ui, "cursorBadge");
    expect(items[0]?.text).toBe("⦿ Street …");
    expect(items[0]?.tone).toBeUndefined();
  });

  it("shows a neutral pending badge while the first preview response is in flight", () => {
    const occupied = addTestBusStop(createTestGameState(), { x: 6, y: 4 });
    const roadDragUi: UiState = {
      ...createUiState(),
      activeTool: "road",
      hoverTile: { x: 6, y: 4 },
      drag: {
        tool: "road",
        start: { x: 4, y: 4 },
        current: { x: 6, y: 4 },
      },
      roadPreviewGeneration: 1,
      roadMutationPreviewPending: true,
    };
    expect(itemsOfKind(occupied, roadDragUi, "cursorBadge")[0]).toMatchObject({
      text: "⦿ Street …",
      a11yText: "Street, preview pending",
    });

    const tracked = withTracks(createTestGameState(), [{ x: 2, y: 2 }]);
    const trackUi: UiState = {
      ...createUiState(),
      activeTool: "track",
      hoverTile: { x: 2, y: 2 },
      roadPreviewGeneration: 1,
      roadMutationPreviewPending: true,
    };
    expect(itemsOfKind(tracked, trackUi, "cursorBadge")[0]).toMatchObject({
      text: "⦿ Track · Drag at least two tiles",
      a11yText: "Track, Drag at least two tiles",
    });

    const validTrackDrag: UiState = {
      ...trackUi,
      drag: {
        tool: "track",
        start: { x: 2, y: 2 },
        current: { x: 4, y: 2 },
      },
    };
    expect(
      itemsOfKind(tracked, validTrackDrag, "cursorBadge")[0],
    ).toMatchObject({
      text: "⦿ Track …",
      a11yText: "Track, preview pending",
    });
  });

  it("keeps a neutral non-pending badge when no preview response is expected", () => {
    const occupied = addTestBusStop(createTestGameState(), { x: 6, y: 4 });
    const cancelledUi: UiState = {
      ...createUiState(),
      activeTool: "road",
      hoverTile: { x: 6, y: 4 },
      roadPreviewGeneration: 1,
    };
    expect(itemsOfKind(occupied, cancelledUi, "cursorBadge")[0]).toMatchObject({
      text: "⦿ Street",
      a11yText: "Street",
    });

    const failedUi: UiState = {
      ...cancelledUi,
      roadMutationPreviewError: "preview host unavailable",
    };
    expect(itemsOfKind(occupied, failedUi, "cursorBadge")[0]).toMatchObject({
      text: "⦿ Street",
      a11yText: "Street",
    });

    const tracked = withTracks(createTestGameState(), [{ x: 2, y: 2 }]);
    const trackUi: UiState = {
      ...createUiState(),
      activeTool: "track",
      hoverTile: { x: 2, y: 2 },
      roadPreviewGeneration: 1,
    };
    expect(itemsOfKind(tracked, trackUi, "cursorBadge")[0]).toMatchObject({
      text: "⦿ Track · Drag at least two tiles",
      a11yText: "Track, Drag at least two tiles",
    });

    const heldStaleUi: UiState = {
      ...cancelledUi,
      roadMutationPreview: {
        generation: 0,
        changedTiles: [{ x: 5, y: 4 }],
        authoredTiles: [],
        generatedStructures: [],
        cost: 100,
        skippedTiles: [],
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };
    expect(itemsOfKind(occupied, heldStaleUi, "cursorBadge")[0]).toMatchObject({
      text: "⦿ Street",
      a11yText: "Street",
    });

    const roundaboutUi: UiState = {
      ...createUiState(),
      activeTool: "roundabout",
      hoverTile: { x: 4, y: 4 },
      roadPreviewGeneration: 1,
    };
    expect(
      itemsOfKind(createTestGameState(), roundaboutUi, "cursorBadge")[0],
    ).toMatchObject({
      text: "⦿ Roundabout 2×2",
      a11yText: "Roundabout 2×2",
    });
    expect(
      itemsOfKind(
        createTestGameState(),
        {
          ...roundaboutUi,
          roadMutationPreview: {
            generation: 0,
            changedTiles: [{ x: 4, y: 4 }],
            authoredTiles: [],
            generatedStructures: [],
            cost: 1000,
            skippedTiles: [],
            routeImpacts: [],
            warnings: [],
            rejection: null,
          },
        },
        "cursorBadge",
      )[0],
    ).toMatchObject({
      text: "⦿ Roundabout 2×2",
      a11yText: "Roundabout 2×2",
    });

    const removeUi: UiState = {
      ...createUiState(),
      activeTool: "remove",
      hoverTile: { x: 2, y: 2 },
      roadPreviewGeneration: 1,
      drag: {
        tool: "remove",
        start: { x: 1, y: 2 },
        current: { x: 2, y: 2 },
      },
    };
    expect(
      itemsOfKind(
        createTestGameState(),
        {
          ...removeUi,
          roadMutationPreview: {
            generation: 0,
            changedTiles: [{ x: 2, y: 2 }],
            authoredTiles: [],
            generatedStructures: [],
            cost: 50,
            skippedTiles: [],
            routeImpacts: [],
            warnings: [],
            rejection: null,
          },
        },
        "cursorBadge",
      )[0],
    ).toMatchObject({
      text: "⦿ Demolish",
      a11yText: "Demolish",
    });
  });

  describe("cursor badge wording", () => {
    function previewResponse(
      overrides: Partial<RoadMutationPreviewResponse> = {},
    ): RoadMutationPreviewResponse {
      return {
        generation: 1,
        changedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        skippedTiles: [],
        routeImpacts: [],
        warnings: [],
        rejection: null,
        ...overrides,
      };
    }

    it("labels a selected building with its catalog name, rotation, and validity", () => {
      let state = createTestGameState();
      // 2x2 residential block so both the 0° (2x1) and 90° (1x2) footprints
      // from origin (3,3) stay inside the zone.
      state = withAreas(state, "residential", [
        { x: 3, y: 3 },
        { x: 4, y: 3 },
        { x: 3, y: 4 },
        { x: 4, y: 4 },
      ]);
      const ui: UiState = {
        ...createUiState(),
        selectedBuilding: "smallHouse",
        hoverTile: { x: 3, y: 3 },
      };

      expect(itemsOfKind(state, ui, "cursorBadge")[0]).toMatchObject({
        text: "⦿ Small House · $4,000",
        a11yText: "Small House, $4,000",
      });

      // A rotated footprint keeps the degree readout before the price; the
      // spoken form spells the rotation out instead of announcing `·`.
      expect(
        itemsOfKind(state, { ...ui, buildingRotation: 90 }, "cursorBadge")[0],
      ).toMatchObject({
        text: "⦿ Small House · 90° · $4,000",
        a11yText: "Small House, rotated 90 degrees, $4,000",
      });

      // Off the residential zone the footprint is unplaceable -> ⊘ flag with
      // the zone reason spoken and shown in the danger tone.
      const offZone = itemsOfKind(
        state,
        { ...ui, hoverTile: { x: 8, y: 8 } },
        "cursorBadge",
      );
      expect(offZone[0]).toMatchObject({
        text: "⊘ Small House · $4,000",
        a11yText: "Small House, $4,000, Needs Residential zone",
        reason: "Needs Residential zone",
        tone: "danger",
      });
    });

    it("labels the road tool per preset and pends on implied strokes", () => {
      const state = createTestGameState();
      const ui: UiState = {
        ...createUiState(),
        activeTool: "road",
        hoverTile: { x: 2, y: 2 },
        roadMutationPreviewPending: true,
      };

      expect(itemsOfKind(state, ui, "cursorBadge")[0]?.text).toBe("⦿ Street …");
      expect(
        itemsOfKind(
          state,
          { ...ui, roadPreset: "dualBidirectional" },
          "cursorBadge",
        )[0]?.text,
      ).toBe("⦿ Street · Drag for an avenue …");
      // Hovering an existing bare road stays valid (direction cycling).
      expect(
        itemsOfKind(withRoads(state, [{ x: 2, y: 2 }]), ui, "cursorBadge")[0]
          ?.text,
      ).toBe("Already road");
      expect(
        itemsOfKind(
          withRoads(state, [{ x: 2, y: 2 }]),
          { ...ui, roadPreset: "oneWay" },
          "cursorBadge",
        )[0]?.text,
      ).toBe("⦿ One-way street …");
      // Off-map tiles cannot accept a road.
      expect(
        itemsOfKind(
          state,
          { ...ui, hoverTile: { x: -1, y: 0 } },
          "cursorBadge",
        )[0]?.text,
      ).toBe("⦿ Street …");
    });

    it("names what a road stroke builds: Street for one tile, the preset beyond", () => {
      const state = createTestGameState();
      const avenueUi: UiState = {
        ...createUiState(),
        activeTool: "road",
        roadPreset: "dualBidirectional",
        hoverTile: { x: 2, y: 2 },
        roadMutationPreviewPending: true,
      };

      // One tile — a click or a drag pulled back to its start — is always a
      // street; the hint names what dragging on from here would lay.
      expect(itemsOfKind(state, avenueUi, "cursorBadge")[0]?.text).toBe(
        "⦿ Street · Drag for an avenue …",
      );
      const oneWayUi: UiState = { ...avenueUi, roadPreset: "oneWay" };
      expect(itemsOfKind(state, oneWayUi, "cursorBadge")[0]?.text).toBe(
        "⦿ Street · Drag for a one-way street …",
      );

      const retractedUi: UiState = {
        ...avenueUi,
        drag: {
          tool: "road",
          start: { x: 2, y: 2 },
          current: { x: 2, y: 2 },
        },
      };
      expect(itemsOfKind(state, retractedUi, "cursorBadge")[0]?.text).toBe(
        "⦿ Street · Drag for an avenue …",
      );
      // What the release builds: the same single-tile layRoad a click sends.
      expect(roadMutationForUi(state, retractedUi)).toEqual({
        type: "layRoad",
        point: { x: 2, y: 2 },
      });

      // From two tiles on the chip names the selected type.
      const strokeUi: UiState = {
        ...avenueUi,
        drag: {
          tool: "road",
          start: { x: 2, y: 2 },
          current: { x: 4, y: 2 },
        },
      };
      expect(itemsOfKind(state, strokeUi, "cursorBadge")[0]?.text).toBe(
        "⦿ Avenue …",
      );
      expect(roadMutationForUi(state, strokeUi)).toEqual({
        type: "layRoadLine",
        points: [
          { x: 2, y: 2 },
          { x: 3, y: 2 },
          { x: 4, y: 2 },
        ],
        preset: "dualBidirectional",
      });
    });

    it("labels idle track hover with the two-tile drag cue", () => {
      const state = createTestGameState();
      const ui: UiState = {
        ...createUiState(),
        activeTool: "track",
        hoverTile: { x: 2, y: 2 },
        roadMutationPreviewPending: true,
      };

      for (const candidate of [state, withTracks(state, [{ x: 2, y: 2 }])]) {
        expect(itemsOfKind(candidate, ui, "cursorBadge")[0]).toMatchObject({
          text: "⦿ Track · Drag at least two tiles",
          a11yText: "Track, Drag at least two tiles",
        });
      }
    });

    it("suppresses idle removeTrack rejections and shows station wording during drag", () => {
      const state = withTracks(createTestGameState(), [{ x: 2, y: 2 }]);
      const stationRejection = {
        code: "blockedTile" as const,
        context: {
          affectedRouteIds: [],
          blockedReason: "station" as const,
          point: { x: 2, y: 2 },
        },
      };
      const basePreview = {
        generation: 1,
        mutation: { type: "removeTrack" as const, points: [{ x: 2, y: 2 }] },
        changedTiles: [{ x: 2, y: 2 }],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        skippedTiles: [],
        routeImpacts: [],
        warnings: [],
        rejection: stationRejection,
      };
      const idleUi: UiState = {
        ...createUiState(),
        activeTool: "removeTrack",
        hoverTile: { x: 2, y: 2 },
        roadPreviewGeneration: 1,
        roadMutationPreview: basePreview,
      };
      expect(itemsOfKind(state, idleUi, "cursorBadge")[0]).toMatchObject({
        text: "⦿ Remove track",
        a11yText: "Remove track",
      });

      const dragUi: UiState = {
        ...idleUi,
        drag: {
          tool: "removeTrack",
          start: { x: 2, y: 2 },
          current: { x: 2, y: 2 },
        },
      };
      expect(itemsOfKind(state, dragUi, "cursorBadge")[0]).toMatchObject({
        text: "⦿ Remove track · Demolish station first ⊘",
        a11yText:
          "Remove track, Demolish the station before removing its track. Cannot place.",
        tone: "warning",
      });
    });

    it("labels the stop and station tools with their catalog prices", () => {
      // Two connected road tiles: a lone road has no reciprocal edge and is
      // not usable_road for stop access under the Rust parity rules.
      let state = withRoads(createTestGameState(), [
        { x: 2, y: 3 },
        { x: 2, y: 4 },
      ]);
      state = withTracks(state, [{ x: 4, y: 4 }]);
      const stopUi: UiState = {
        ...createUiState(),
        activeTool: "busStop",
        hoverTile: { x: 2, y: 2 },
      };
      const stationUi: UiState = {
        ...createUiState(),
        activeTool: "metroStation",
        hoverTile: { x: 4, y: 4 },
      };

      expect(itemsOfKind(state, stopUi, "cursorBadge")[0]).toMatchObject({
        text: "⦿ Bus Stop · $2,000",
        a11yText: "Bus Stop, $2,000",
      });
      // No adjacent road at all -> the danger chip names the missing access.
      const noRoad = itemsOfKind(
        state,
        { ...stopUi, hoverTile: { x: 6, y: 6 } },
        "cursorBadge",
      );
      expect(noRoad[0]).toMatchObject({
        text: "⊘ Bus Stop · $2,000",
        a11yText: "Bus Stop, $2,000, Needs a connected road nearby",
        reason: "Needs a connected road nearby",
        tone: "danger",
      });
      expect(itemsOfKind(state, stationUi, "cursorBadge")[0]).toMatchObject({
        text: "⦿ Metro Station · $25,000",
        a11yText: "Metro Station, $25,000, Trains $50,000 each + $2,500/day",
      });
      // Off track the station chip leads with ⊘ and says why.
      const offTrack = itemsOfKind(
        state,
        { ...stationUi, hoverTile: { x: 5, y: 5 } },
        "cursorBadge",
      );
      expect(offTrack[0]).toMatchObject({
        text: "⊘ Metro Station · $25,000",
        a11yText:
          "Metro Station, $25,000, Trains $50,000 each + $2,500/day, Needs metro track",
        reason: "Needs metro track",
        tone: "danger",
      });

      // Unaffordable anchors flag the same ⊘ as unplaceable ones — the
      // backend rejects them with InsufficientBudget either way.
      const broke = { ...state, budget: 100 };
      expect(itemsOfKind(broke, stopUi, "cursorBadge")[0]).toMatchObject({
        text: "⊘ Bus Stop · $2,000",
        a11yText: "Bus Stop, $2,000, Not enough money",
        reason: "Not enough money",
        tone: "danger",
      });
      expect(itemsOfKind(broke, stationUi, "cursorBadge")[0]).toMatchObject({
        text: "⊘ Metro Station · $25,000",
        a11yText:
          "Metro Station, $25,000, Trains $50,000 each + $2,500/day, Not enough money",
        reason: "Not enough money",
        tone: "danger",
      });

      // The remaining placement reasons get the same danger chip: an
      // off-map anchor, a stop anchored on the road itself, an existing
      // station, and a blocked building footprint.
      expect(
        itemsOfKind(
          state,
          { ...stopUi, hoverTile: { x: -1, y: 0 } },
          "cursorBadge",
        )[0],
      ).toMatchObject({
        text: "⊘ Bus Stop · $2,000",
        a11yText: "Bus Stop, $2,000, Outside the map",
        reason: "Outside the map",
        tone: "danger",
      });
      expect(
        itemsOfKind(
          state,
          { ...stopUi, hoverTile: { x: 2, y: 3 } },
          "cursorBadge",
        )[0],
      ).toMatchObject({
        text: "⊘ Bus Stop · $2,000",
        a11yText: "Bus Stop, $2,000, Place beside a road, not on it",
        reason: "Place beside a road, not on it",
        tone: "danger",
      });
      // nodeAlreadyExists needs a present station on a track tile.
      const withStation = addTestMetroStation(
        withTracks(state, [{ x: 5, y: 4 }]),
        { x: 5, y: 4 },
      );
      expect(
        itemsOfKind(
          withStation,
          { ...stationUi, hoverTile: { x: 5, y: 4 } },
          "cursorBadge",
        )[0],
      ).toMatchObject({
        text: "⊘ Metro Station · $25,000",
        a11yText:
          "Metro Station, $25,000, Trains $50,000 each + $2,500/day, Station already here",
        reason: "Station already here",
        tone: "danger",
      });
      // The 2x1 house footprint from (2,3) covers the road tile first.
      expect(
        itemsOfKind(
          state,
          {
            ...createUiState(),
            selectedBuilding: "smallHouse",
            hoverTile: { x: 2, y: 3 },
          },
          "cursorBadge",
        )[0],
      ).toMatchObject({
        text: "⊘ Small House · $4,000",
        a11yText: "Small House, $4,000, Tile is blocked",
        reason: "Tile is blocked",
        tone: "danger",
      });
    });

    it("folds the metro train quote into the station badge in Standard only", () => {
      let state = withRoads(createTestGameState(), [
        { x: 2, y: 3 },
        { x: 2, y: 4 },
      ]);
      state = withTracks(state, [{ x: 4, y: 4 }]);
      const stationUi: UiState = {
        ...createUiState(),
        activeTool: "metroStation",
        hoverTile: { x: 4, y: 4 },
      };

      // Placeable: the train quote rides the badge as a second line and is
      // spoken after the station price.
      const badge = itemsOfKind(state, stationUi, "cursorBadge")[0];
      expect(badge).toMatchObject({
        text: "⦿ Metro Station · $25,000",
        a11yText: "Metro Station, $25,000, Trains $50,000 each + $2,500/day",
        note: "Trains $50,000 each + $2,500/day",
      });
      expect(badge?.tone).toBeUndefined();

      // Unplaceable: the note survives the danger variant and is spoken
      // before the failure reason, which keeps its truthful tail position.
      const offTrack = itemsOfKind(
        state,
        { ...stationUi, hoverTile: { x: 5, y: 5 } },
        "cursorBadge",
      )[0];
      expect(offTrack).toMatchObject({
        text: "⊘ Metro Station · $25,000",
        a11yText:
          "Metro Station, $25,000, Trains $50,000 each + $2,500/day, Needs metro track",
        reason: "Needs metro track",
        note: "Trains $50,000 each + $2,500/day",
        tone: "danger",
      });

      // Other priced badges carry no vehicle note.
      const stopUi: UiState = {
        ...createUiState(),
        activeTool: "busStop",
        hoverTile: { x: 2, y: 2 },
      };
      expect(itemsOfKind(state, stopUi, "cursorBadge")[0]).not.toHaveProperty(
        "note",
      );

      // Creative quotes nothing, so no note survives anywhere.
      const creative: GameState = {
        ...state,
        rules: { ...state.rules, economyPreset: "creative" },
      };
      const creativeBadge = itemsOfKind(creative, stationUi, "cursorBadge")[0];
      expect(creativeBadge).toMatchObject({
        text: "⦿ Metro Station · Free",
        a11yText: "Metro Station, Free",
      });
      expect(creativeBadge).not.toHaveProperty("note");
    });

    it("shows Free for stop, station, and building placements in Creative economy", () => {
      const base = createTestGameState();
      const creative: GameState = {
        ...base,
        rules: { ...base.rules, economyPreset: "creative" },
      };
      let state = withRoads(creative, [
        { x: 2, y: 3 },
        { x: 2, y: 4 },
      ]);
      state = withTracks(state, [{ x: 4, y: 4 }]);
      state = withAreas(state, "residential", [
        { x: 6, y: 6 },
        { x: 7, y: 6 },
      ]);

      expect(
        itemsOfKind(
          state,
          {
            ...createUiState(),
            activeTool: "busStop" as const,
            hoverTile: { x: 2, y: 2 },
          },
          "cursorBadge",
        )[0],
      ).toMatchObject({
        text: "⦿ Bus Stop · Free",
        a11yText: "Bus Stop, Free",
      });
      expect(
        itemsOfKind(
          state,
          {
            ...createUiState(),
            activeTool: "metroStation" as const,
            hoverTile: { x: 4, y: 4 },
          },
          "cursorBadge",
        )[0],
      ).toMatchObject({
        text: "⦿ Metro Station · Free",
        a11yText: "Metro Station, Free",
      });
      expect(
        itemsOfKind(
          state,
          {
            ...createUiState(),
            selectedBuilding: "smallHouse" as const,
            hoverTile: { x: 6, y: 6 },
          },
          "cursorBadge",
        )[0],
      ).toMatchObject({
        text: "⦿ Small House · Free",
        a11yText: "Small House, Free",
      });
    });

    it("labels the roundabout tool by size and preview outcome", () => {
      const state = createTestGameState();
      const ui: UiState = {
        ...createUiState(),
        activeTool: "roundabout",
        roundaboutSize: "standard3x3",
        hoverTile: { x: 4, y: 4 },
        roadMutationPreviewPending: true,
      };

      // No preview yet: pending ellipsis; compact preset reports 2×2.
      expect(
        itemsOfKind(
          state,
          { ...ui, roundaboutSize: "compact2x2" },
          "cursorBadge",
        )[0],
      ).toMatchObject({
        text: "⦿ Roundabout 2×2 …",
        a11yText: "Roundabout 2×2, preview pending",
      });
      expect(itemsOfKind(state, ui, "cursorBadge")[0]?.text).toBe(
        "⦿ Roundabout 3×3 …",
      );

      const accepted = itemsOfKind(
        state,
        {
          ...ui,
          roadPreviewGeneration: 2,
          roadMutationPreview: previewResponse({ generation: 2 }),
        },
        "cursorBadge",
      );
      expect(accepted[0]?.text).toBe("⦿ Roundabout 3×3");

      const rejected = itemsOfKind(
        state,
        {
          ...ui,
          roadPreviewGeneration: 2,
          roadMutationPreview: previewResponse({
            generation: 2,
            cost: 500,
            rejection: { code: "unsafeRoundaboutPortMapping", context: {} },
          }),
        },
        "cursorBadge",
      );
      expect(rejected[0]?.text).toBe(
        "⦿ Roundabout 3×3 · The roads crossing this footprint cannot map safely to roundabout ports. ⊘",
      );
      expect(rejected[0]?.text).not.toContain("$500");
      expect(rejected[0]?.tone).toBe("warning");
    });

    it("labels the area tool only while an area kind is selected", () => {
      const state = createTestGameState();
      const ui: UiState = {
        ...createUiState(),
        activeTool: "area",
        hoverTile: { x: 2, y: 2 },
      };

      expect(itemsOfKind(state, ui, "cursorBadge")).toHaveLength(0);
      const residential = itemsOfKind(
        state,
        { ...ui, selectedArea: "residential" },
        "cursorBadge",
      )[0];
      expect(residential).toMatchObject({
        text: "⦿ Residential zone · Free",
        a11yText: "Residential zone, Free",
      });
      // Underground track no longer blocks zoning.
      const tracked = itemsOfKind(
        withTracks(state, [{ x: 2, y: 2 }]),
        { ...ui, selectedArea: "residential" },
        "cursorBadge",
      )[0];
      expect(tracked).toMatchObject({
        text: "⦿ Residential zone · Free",
        a11yText: "Residential zone, Free",
      });
    });

    it.each(["inspect", "busRoute", "metroLine"] as const)(
      "emits no badge for tools without a cursor label (%s)",
      (tool) => {
        const items = itemsOfKind(
          createTestGameState(),
          {
            ...createUiState(),
            activeTool: tool,
            hoverTile: { x: 2, y: 2 },
          },
          "cursorBadge",
        );
        expect(items).toHaveLength(0);
      },
    );
  });

  describe("mutation previews in the cursor badge", () => {
    function previewResponse(
      overrides: Partial<RoadMutationPreviewResponse> = {},
    ): RoadMutationPreviewResponse {
      return {
        generation: 1,
        changedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        skippedTiles: [],
        routeImpacts: [],
        warnings: [],
        rejection: null,
        ...overrides,
      };
    }

    function previewUi(preview: RoadMutationPreviewResponse): UiState {
      return {
        ...createUiState(),
        activeTool: "road",
        hoverTile: { x: 2, y: 2 },
        roadPreviewGeneration: preview.generation,
        roadMutationPreview: preview,
      };
    }

    it("anchors preview feedback on the cursor, not preview tiles", () => {
      const items = itemsOfKind(
        createTestGameState(),
        previewUi(
          previewResponse({
            changedTiles: [{ x: 5, y: 6 }],
            authoredTiles: [
              { point: { x: 9, y: 9 }, roadConnections: ["east"] },
            ],
          }),
        ),
        "cursorBadge",
      );

      expect(items[0]?.anchor).toEqual({ x: 2, y: 2 });
    });

    it("names the route when a single impact applies", () => {
      const items = itemsOfKind(
        createTestGameState(),
        previewUi(
          previewResponse({
            changedTiles: [{ x: 1, y: 1 }],
            routeImpacts: [{ routeId: "route-b", kind: "broken" }],
          }),
        ),
        "cursorBadge",
      );

      // Unknown route ids fall back to their ids as display names.
      expect(items[0]?.text).toBe("⦿ Street · Free · route-b broken");
      expect(items[0]?.a11yText).toBe("Street, Free, route-b will break");
    });

    it("caps an over-long single route name", () => {
      let state = addTestBusStop(createTestGameState(), { x: 1, y: 1 });
      state = addTestBusStop(state, { x: 4, y: 1 });
      state = addTestBusRoute(state, ["stop-001", "stop-002"]);
      state = {
        ...state,
        transit: {
          ...state.transit,
          routes: state.transit.routes.map((route) => ({
            ...route,
            name: "Crosstown Express via the Old Harbor Loop and Back",
          })),
        },
      };

      const items = itemsOfKind(
        state,
        previewUi(
          previewResponse({
            changedTiles: [{ x: 1, y: 1 }],
            routeImpacts: [
              { routeId: state.transit.routes[0]!.id, kind: "broken" },
            ],
          }),
        ),
        "cursorBadge",
      );

      // Route names are unbounded player input; the badge trims past the cap
      // so the nowrap label cannot overflow the clipped overlay.
      expect(items[0]?.text).toBe(
        "⦿ Street · Free · Crosstown Express via t… broken",
      );
    });

    it("caps route names on grapheme boundaries so emoji stay whole", () => {
      let state = addTestBusStop(createTestGameState(), { x: 1, y: 1 });
      state = addTestBusStop(state, { x: 4, y: 1 });
      state = addTestBusRoute(state, ["stop-001", "stop-002"]);
      state = {
        ...state,
        transit: {
          ...state.transit,
          routes: state.transit.routes.map((route) => ({
            ...route,
            name: "🚍".repeat(30),
          })),
        },
      };

      const items = itemsOfKind(
        state,
        previewUi(
          previewResponse({
            changedTiles: [{ x: 1, y: 1 }],
            routeImpacts: [
              { routeId: state.transit.routes[0]!.id, kind: "broken" },
            ],
          }),
        ),
        "cursorBadge",
      );

      // A UTF-16 slice could split the surrogate pair; the grapheme cap keeps
      // 23 whole buses then the ellipsis.
      expect(items[0]?.text).toBe(
        `⦿ Street · Free · ${"🚍".repeat(23)}… broken`,
      );
    });

    it("names the first impacts broken-first and counts the rest", () => {
      const items = itemsOfKind(
        createTestGameState(),
        previewUi(
          previewResponse({
            changedTiles: [{ x: 1, y: 1 }],
            routeImpacts: [
              { routeId: "route-a", kind: "rerouted" },
              { routeId: "route-b", kind: "broken" },
              { routeId: "route-a", kind: "broken" },
              { routeId: "route-b", kind: "rerouted" },
            ],
          }),
        ),
        "cursorBadge",
      );

      // The badge cannot wrap or grow past the board, so it names the two
      // broken routes first and counts the remainder — while the spoken
      // readout names every route.
      expect(items[0]?.text).toBe(
        "⦿ Street · Free · route-b broken · route-a broken · +2 more",
      );
      expect(items[0]?.a11yText).toBe(
        "Street, Free, route-b will break, route-a will break, route-a will reroute, route-b will reroute",
      );
    });

    it("names both impacts when two share one kind", () => {
      const items = itemsOfKind(
        createTestGameState(),
        previewUi(
          previewResponse({
            changedTiles: [{ x: 1, y: 1 }],
            routeImpacts: [
              { routeId: "route-a", kind: "rerouted" },
              { routeId: "route-b", kind: "rerouted" },
            ],
          }),
        ),
        "cursorBadge",
      );

      expect(items[0]?.text).toBe(
        "⦿ Street · Free · route-a rerouted · route-b rerouted",
      );
    });

    it("lets an accepted Rust response override the pending first response", () => {
      const state = addTestBusStop(createTestGameState(), { x: 2, y: 2 });
      const ui: UiState = {
        ...createUiState(),
        activeTool: "road",
        hoverTile: { x: 2, y: 2 },
        roadMutationPreviewPending: true,
      };
      expect(itemsOfKind(state, ui, "cursorBadge")[0]?.text).toBe("⦿ Street …");

      const accepted = itemsOfKind(
        state,
        {
          ...ui,
          roadPreviewGeneration: 1,
          roadMutationPreview: previewResponse({
            generation: 1,
            changedTiles: [{ x: 3, y: 2 }],
            skippedTiles: [{ x: 2, y: 2 }],
            cost: 100,
          }),
        },
        "cursorBadge",
      )[0];
      expect(accepted?.text).toBe("⦿ Street · $100");
      expect(accepted?.a11yText).toBe("Street, $100");
      expect(accepted?.tone).toBeUndefined();
    });

    it("shows the Rust rejection instead of the nominal cost and local glyph", () => {
      const state = createTestGameState();
      const items = itemsOfKind(
        state,
        {
          ...previewUi(
            previewResponse({
              cost: 500,
              rejection: { code: "blockedTile", context: {} },
            }),
          ),
        },
        "cursorBadge",
      );

      expect(items[0]?.text).toBe("⦿ Street · That tile is blocked. ⊘");
      expect(items[0]?.text).not.toContain("$500");
      expect(items[0]?.a11yText).toBe(
        "Street, That tile is blocked. Cannot place.",
      );
      expect(items[0]?.tone).toBe("warning");
    });

    it("names a blocked cause briefly on screen and in full when spoken", () => {
      const badge = itemsOfKind(
        createTestGameState(),
        previewUi(
          previewResponse({
            rejection: {
              code: "blockedTile",
              context: { blockedReason: "differentRoad" },
            },
          }),
        ),
        "cursorBadge",
      )[0];

      expect(badge?.text).toBe("⦿ Street · Different road here ⊘");
      expect(badge?.a11yText).toBe(
        "Street, A different road is already here. Demolish it first. Cannot place.",
      );
      expect(badge?.tone).toBe("warning");
    });

    it("suppresses idle remove rejections but shows them during a remove drag", () => {
      const state = createTestGameState();
      const rejected = previewResponse({
        rejection: { code: "blockedTile", context: {} },
      });
      const idleUi: UiState = {
        ...createUiState(),
        activeTool: "remove",
        hoverTile: { x: 2, y: 2 },
        roadPreviewGeneration: rejected.generation,
        roadMutationPreview: rejected,
      };
      expect(itemsOfKind(state, idleUi, "cursorBadge")[0]).toEqual({
        kind: "cursorBadge",
        anchor: { x: 2, y: 2 },
        text: "⦿ Demolish",
        a11yText: "Demolish",
      });

      const duringDrag = itemsOfKind(
        state,
        {
          ...idleUi,
          drag: {
            tool: "remove",
            start: { x: 1, y: 2 },
            current: { x: 2, y: 2 },
          },
        },
        "cursorBadge",
      )[0];
      expect(duringDrag?.text).toBe("⦿ Demolish · That tile is blocked. ⊘");
      expect(duringDrag?.a11yText).toBe(
        "Demolish, That tile is blocked. Cannot place.",
      );
      expect(duringDrag?.tone).toBe("warning");

      const acceptedRemoval = itemsOfKind(
        state,
        {
          ...idleUi,
          roadMutationPreview: previewResponse({
            generation: rejected.generation,
            changedTiles: [{ x: 2, y: 2 }],
            cost: 50,
          }),
        },
        "cursorBadge",
      )[0];
      expect(acceptedRemoval?.text).toBe("⦿ Demolish · $50");
    });

    it("shows Free for accepted previews in Creative economy", () => {
      const base = createTestGameState();
      const state = {
        ...base,
        rules: { ...base.rules, economyPreset: "creative" as const },
      };
      const items = itemsOfKind(
        state,
        previewUi(
          previewResponse({ changedTiles: [{ x: 2, y: 2 }], cost: 500 }),
        ),
        "cursorBadge",
      );

      expect(items[0]?.text).toBe("⦿ Street · Free");
      expect(items[0]?.text).not.toContain("$500");
      expect(items[0]?.a11yText).toBe("Street, Free");
    });

    it("tones the badge for genuinely blocked tiles only", () => {
      const items = itemsOfKind(
        createTestGameState(),
        previewUi(
          previewResponse({
            changedTiles: [{ x: 2, y: 2 }],
            skippedTiles: [{ x: 3, y: 2 }],
            cost: 100,
            warnings: [
              {
                code: "tilesBlocked",
                context: { footprint: [{ x: 3, y: 2 }] },
              },
            ],
          }),
        ),
        "cursorBadge",
      );

      expect(items[0]?.text).toBe("⦿ Street · $100 · 1 tile blocked");
      expect(items[0]?.a11yText).toBe("Street, $100, 1 tile blocked");
      expect(items[0]?.tone).toBe("warning");
    });

    it("shows both concise causes when a stroke is blocked and unaffordable", () => {
      const items = itemsOfKind(
        createTestGameState(),
        previewUi(
          previewResponse({
            changedTiles: [{ x: 2, y: 2 }],
            skippedTiles: [
              { x: 3, y: 2 },
              { x: 4, y: 2 },
              { x: 5, y: 2 },
            ],
            cost: 100,
            warnings: [
              {
                code: "tilesBlocked",
                context: { footprint: [{ x: 3, y: 2 }] },
              },
              {
                code: "tilesUnaffordable",
                context: {
                  footprint: [
                    { x: 4, y: 2 },
                    { x: 5, y: 2 },
                  ],
                },
              },
            ],
          }),
        ),
        "cursorBadge",
      );

      expect(items[0]?.text).toBe(
        "⦿ Street · $100 · 1 tile blocked · Not enough money, 2 tiles skipped",
      );
      expect(items[0]?.tone).toBe("warning");
    });

    it("shows the two-tile cue instead of a stale purchase quote for a short track gesture", () => {
      const items = itemsOfKind(
        createTestGameState(),
        {
          ...createUiState(),
          activeTool: "track" as const,
          hoverTile: { x: 2, y: 2 },
          roadPreviewGeneration: 2,
          roadMutationPreviewPending: true,
          roadMutationPreview: previewResponse({
            generation: 1,
            changedTiles: [{ x: 2, y: 2 }],
            cost: 500,
          }),
        },
        "cursorBadge",
      );

      expect(items[0]?.text).toBe("⦿ Track · Drag at least two tiles");
      expect(items[0]?.text).not.toContain("$500");
      expect(items[0]?.a11yText).toBe("Track, Drag at least two tiles");
      expect(items[0]?.tone).toBeUndefined();
    });

    it("lets a valid multi-tile track preview drive the track badge with cost and warnings", () => {
      const points = [
        { x: 2, y: 2 },
        { x: 3, y: 2 },
      ];
      const items = itemsOfKind(
        createTestGameState(),
        {
          ...createUiState(),
          activeTool: "track" as const,
          hoverTile: { x: 3, y: 2 },
          drag: {
            tool: "track" as const,
            start: points[0],
            current: points[1],
          },
          roadPreviewGeneration: 1,
          roadMutationPreview: {
            ...previewResponse({
              generation: 1,
              changedTiles: points,
              cost: 1000,
            }),
            mutation: { type: "layTrackLine" as const, points },
          },
        },
        "cursorBadge",
      );

      expect(items[0]?.text).toBe("⦿ Track · $1,000");
      expect(items[0]?.tone).toBeUndefined();
    });

    it("surfaces a track rejection instead of the local validity glyph", () => {
      const items = itemsOfKind(
        createTestGameState(),
        {
          ...createUiState(),
          activeTool: "track" as const,
          hoverTile: { x: 3, y: 2 },
          drag: {
            tool: "track" as const,
            start: { x: 2, y: 2 },
            current: { x: 3, y: 2 },
          },
          roadPreviewGeneration: 1,
          roadMutationPreview: previewResponse({
            generation: 1,
            cost: 500,
            rejection: { code: "blockedTile", context: {} },
          }),
        },
        "cursorBadge",
      );

      expect(items[0]?.text).toBe("⦿ Track · That tile is blocked. ⊘");
      expect(items[0]?.text).not.toContain("$500");
      expect(items[0]?.tone).toBe("warning");
    });

    it("keeps an all-skipped no-op preview neutral", () => {
      const items = itemsOfKind(
        createTestGameState(),
        previewUi(previewResponse({ skippedTiles: [{ x: 3, y: 2 }] })),
        "cursorBadge",
      );

      expect(items[0]).toMatchObject({
        text: "⦿ Street",
        a11yText: "Street",
      });
      expect(items[0]?.tone).toBeUndefined();
    });

    it("tones a blocked cause only when it names a footprint", () => {
      const silent = itemsOfKind(
        createTestGameState(),
        previewUi(
          previewResponse({
            skippedTiles: [{ x: 3, y: 2 }],
            warnings: [
              { code: "tilesBlocked" as const, context: { footprint: [] } },
            ],
          }),
        ),
        "cursorBadge",
      );
      expect(silent[0]?.text).toBe("⦿ Street · Free");
      expect(silent[0]?.tone).toBeUndefined();

      const blocked = itemsOfKind(
        createTestGameState(),
        previewUi(
          previewResponse({
            skippedTiles: [{ x: 3, y: 2 }],
            warnings: [
              {
                code: "tilesBlocked" as const,
                context: { footprint: [{ x: 3, y: 2 }] },
              },
            ],
          }),
        ),
        "cursorBadge",
      );
      expect(blocked[0]?.text).toBe("⦿ Street · Free · 1 tile blocked");
      expect(blocked[0]?.a11yText).toBe("Street, Free, 1 tile blocked");
      expect(blocked[0]?.tone).toBe("warning");
    });

    describe("joins junction badge", () => {
      const junctionFootprint = [
        { x: 7, y: 8 },
        { x: 8, y: 8 },
        { x: 7, y: 9 },
        { x: 8, y: 9 },
      ];

      /** A T-junction west of a north–south through arm: the junction sits
       *  on the map now, and a drag along x=7 can run over the existing
       *  arm — south arm, junction rows, arm north of the junction — onto
       *  new tiles beyond it. */
      function stateWithJunction(): GameState {
        const state = withRoads(createTestGameState(), [
          ...junctionFootprint,
          { x: 6, y: 8 },
          { x: 6, y: 9 },
          { x: 7, y: 6 },
          { x: 7, y: 7 },
          { x: 7, y: 10 },
          { x: 7, y: 11 },
        ]);
        return {
          ...state,
          map: {
            ...state.map,
            roadStructures: [
              {
                kind: "automaticJunction",
                control: "none",
                waitingPortIds: [],
                id: "junction-1",
                footprint: junctionFootprint,
                ports: [],
              },
            ],
          },
        };
      }

      function strokeUi(preview: RoadMutationPreviewResponse): UiState {
        return {
          ...previewUi(preview),
          roadPreset: "twoWay",
          drag: {
            tool: "road",
            start: { x: 7, y: 14 },
            current: { x: 7, y: 10 },
          },
        };
      }

      it("announces Joins junction when an accepted stroke changes a junction tile", () => {
        const items = itemsOfKind(
          stateWithJunction(),
          strokeUi(
            previewResponse({
              changedTiles: [
                { x: 7, y: 10 },
                { x: 7, y: 9 },
              ],
              cost: 500,
            }),
          ),
          "cursorBadge",
        );

        expect(items[0]?.text).toBe("⦿ Street · $500 · Joins junction");
        expect(items[0]?.a11yText).toBe("Street, $500, Joins junction");
      });

      it("does not announce Joins junction while demolishing an arm", () => {
        const ui: UiState = {
          ...previewUi(previewResponse({ changedTiles: [{ x: 7, y: 9 }] })),
          activeTool: "remove",
          drag: {
            tool: "remove",
            start: { x: 7, y: 9 },
            current: { x: 7, y: 9 },
          },
        };

        const items = itemsOfKind(stateWithJunction(), ui, "cursorBadge");

        expect(items[0]?.text).not.toContain("Joins junction");
      });

      it("does not announce Joins junction for a new crossing on plain road", () => {
        const items = itemsOfKind(
          stateWithJunction(),
          strokeUi(
            previewResponse({
              changedTiles: [
                { x: 12, y: 4 },
                { x: 12, y: 5 },
              ],
              cost: 500,
            }),
          ),
          "cursorBadge",
        );

        expect(items[0]?.text).toBe("⦿ Street · $500");
        expect(items[0]?.a11yText).toBe("Street, $500");
      });

      it("does not announce Joins junction when the stroke only runs over the junction", () => {
        // The stroke runs north along the existing through arm (x=7 from
        // y=11 up to y=6): the south arm, the junction's tiles in rows 8–9,
        // and the arm north of the junction are all existing tiles it
        // merely runs over (skipped), and only the plain new tiles beyond
        // the arm change — the badge keeps its price but omits the joining
        // segment.
        const items = itemsOfKind(
          stateWithJunction(),
          {
            ...previewUi(
              previewResponse({
                changedTiles: [
                  { x: 7, y: 4 },
                  { x: 7, y: 5 },
                ],
                skippedTiles: [
                  { x: 7, y: 6 },
                  { x: 7, y: 7 },
                  { x: 7, y: 8 },
                  { x: 7, y: 9 },
                  { x: 7, y: 10 },
                  { x: 7, y: 11 },
                ],
                cost: 1000,
              }),
            ),
            roadPreset: "twoWay",
            drag: {
              tool: "road",
              start: { x: 7, y: 11 },
              current: { x: 7, y: 4 },
            },
          },
          "cursorBadge",
        );

        expect(items[0]?.text).toBe("⦿ Street · $1,000");
        expect(items[0]?.a11yText).toBe("Street, $1,000");
      });
    });
  });

  describe("route failure items", () => {
    function leg(
      from: string,
      to: string,
      status: RouteLegPath["status"],
      lastValidPath: TransitPath | null = null,
    ): RouteLegPath {
      return {
        fromWaypointId: from,
        toWaypointId: to,
        direction: "loop",
        kind: "service",
        status,
        currentPath: null,
        lastValidPath,
        estimatedSeconds: null,
        failureReason:
          status === "networkDisconnected" ? "networkDisconnected" : null,
      };
    }

    function routeState(
      legs: RouteLegPath[],
      stopIds: string[] = ["a", "b"],
    ): GameState {
      const state = createTestGameState();
      return {
        ...state,
        transit: {
          ...state.transit,
          stops: ["a", "b"].map((id, index) => ({
            id,
            kind: "busStop" as const,
            status: "present" as const,
            position: { x: 1 + index * 4, y: 1 },
            platforms: [],
          })),
          routes: [
            {
              id: "route-001",
              name: "Route 1",
              color: "#e04f39",
              stopIds,
              vehicleIds: [],
              active: true,
              pattern: "loop" as const,
              revision: 1,
              legs,
              pathBroken: legs.some((entry) => entry.status !== "connected"),
              targetHeadwaySeconds: null,
              serviceMetrics: null,
            },
          ],
        },
      };
    }

    it("emits nothing when the selected route does not exist", () => {
      const state = routeState([leg("a", "b", "networkDisconnected")]);
      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-999" },
        "routeFailure",
      );
      expect(items).toHaveLength(0);
    });

    it("skips connected legs and legs whose endpoints are all gone", () => {
      const state = routeState([
        {
          ...leg("a", "b", "connected"),
          currentPath: markerPath({ x: 1, y: 1 }, { x: 5, y: 1 }),
        },
        leg("ghost-from", "ghost-to", "networkDisconnected"),
      ]);

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      // The connected leg is fine; the failed leg has no anchor at all.
      expect(items).toHaveLength(0);
    });

    it("anchors a no-path failure at the endpoint midpoint", () => {
      const state = routeState([leg("a", "b", "networkDisconnected")]);

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      // Stops a (1,1) and b (5,1) average to (3,1).
      expect(items[0]?.anchor).toEqual({ x: 3, y: 1 });
    });

    it("anchors on the remaining endpoint when the other is gone", () => {
      const state = routeState([leg("ghost", "b", "networkDisconnected")]);

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      expect(items[0]?.anchor).toEqual({ x: 5, y: 1 });
    });

    it("anchors on the from-node when the to-node left the network", () => {
      const state = routeState([leg("a", "ghost", "networkDisconnected")]);

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      expect(items[0]?.anchor).toEqual({ x: 1, y: 1 });
    });

    it("anchors a missing-node leg on the present endpoint when neither side is flagged missing", () => {
      // The leg reports a missing node but both stops are still present in the
      // network (stale leg data): fall back to the authored endpoints.
      const state = routeState([leg("a", "b", "missingNode")]);

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      expect(items[0]?.anchor).toEqual({ x: 1, y: 1 });
    });

    it("anchors on the to-node when the from-node left the network", () => {
      const state = routeState([leg("ghost", "b", "missingNode")]);

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      expect(items[0]?.anchor).toEqual({ x: 5, y: 1 });
    });

    it("anchors a missing-node leg on the missing from-node", () => {
      const base = routeState([leg("a", "b", "missingNode")]);
      const state: GameState = {
        ...base,
        transit: {
          ...base.transit,
          stops: base.transit.stops.map((stop) =>
            stop.id === "a" ? { ...stop, status: "missing" as const } : stop,
          ),
        },
      };

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      // The flagged-missing endpoint is where the player must act.
      expect(items[0]?.anchor).toEqual({ x: 1, y: 1 });
    });

    it("skips a missing-node leg whose endpoints both left the network", () => {
      const state = routeState([leg("ghost-a", "ghost-b", "missingNode")]);

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      expect(items).toHaveLength(0);
    });

    it("anchors a missing-station leg on the station for metro lines", () => {
      let state = createTestGameState();
      state = addTestMetroStation(state, { x: 2, y: 8 });
      state = addTestMetroStation(state, { x: 6, y: 8 });
      const [stationA, stationB] = state.transit.stations.map(
        (station) => station.id,
      );
      state = {
        ...state,
        transit: {
          ...state.transit,
          stations: state.transit.stations.map((station) =>
            station.id === stationB
              ? { ...station, status: "missing" as const }
              : station,
          ),
          metroLines: [
            {
              id: "metro-001",
              name: "Metro 1",
              color: "#3355aa",
              stationIds: [stationA!, stationB!],
              vehicleIds: [],
              active: true,
              pattern: "loop" as const,
              revision: 1,
              legs: [leg(stationA!, stationB!, "missingNode")],
              pathBroken: true,
              targetHeadwaySeconds: null,
              serviceMetrics: null,
            },
          ],
        },
      };

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "metro-001" },
        "routeFailure",
      );

      expect(items[0]?.anchor).toEqual({ x: 6, y: 8 });

      const undergroundItems = itemsOfKind(
        state,
        {
          ...createUiState(),
          activeTool: "track",
          selectedRouteId: "metro-001",
        },
        "routeFailure",
      );
      expect(undergroundItems[0]?.anchor).toEqual({ x: 6, y: 8 });
    });

    it("omits bus failure guidance in underground view while keeping it in normal view", () => {
      const base = routeState([leg("a", "b", "missingNode")]);
      const state: GameState = {
        ...base,
        transit: {
          ...base.transit,
          stops: base.transit.stops.map((stop) =>
            stop.id === "b" ? { ...stop, status: "missing" as const } : stop,
          ),
        },
      };

      expect(
        itemsOfKind(
          state,
          { ...createUiState(), selectedRouteId: "route-001" },
          "routeFailure",
        ),
      ).toHaveLength(1);
      expect(
        itemsOfKind(
          state,
          {
            ...createUiState(),
            activeTool: "track",
            selectedRouteId: "route-001",
          },
          "routeFailure",
        ),
      ).toHaveLength(0);
    });

    it("anchors a zero-duration last-valid step at its geometry midpoint", () => {
      const path: TransitPath = {
        kind: "road",
        steps: [
          {
            position: { x: 1, y: 1 },
            enteringHeading: "east",
            leavingHeading: "east",
            movement: "straight",
            geometry: {
              kind: "line",
              from: { x: 1, y: 1 },
              to: { x: 5, y: 1 },
            },
            travelSeconds: 0,
          },
        ],
        totalTravelSeconds: 0,
      };
      const state = routeState([leg("a", "b", "networkDisconnected", path)]);

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      expect(items[0]?.anchor).toEqual({ x: 3, y: 1 });
    });

    it("skips a failed leg whose last-valid path has no steps", () => {
      const emptyPath: TransitPath = {
        kind: "road",
        steps: [],
        totalTravelSeconds: 0,
      };
      const state = routeState([
        leg("a", "b", "networkDisconnected", emptyPath),
      ]);

      const items = itemsOfKind(
        state,
        { ...createUiState(), selectedRouteId: "route-001" },
        "routeFailure",
      );

      expect(items).toHaveLength(0);
    });
  });

  it("anchors failure guidance at the last-valid path midpoint", () => {
    const state = createTestGameState();
    const routeState = {
      ...state,
      transit: {
        ...state.transit,
        stops: [
          {
            id: "a",
            kind: "busStop" as const,
            status: "present" as const,
            position: { x: 1, y: 1 },
            platforms: [],
          },
          {
            id: "b",
            kind: "busStop" as const,
            status: "present" as const,
            position: { x: 6, y: 1 },
            platforms: [],
          },
        ],
        routes: [
          {
            id: "route-001",
            name: "Route 1",
            color: "#e04f39",
            stopIds: ["a", "b"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [
              {
                fromWaypointId: "b",
                toWaypointId: "a",
                direction: "loop" as const,
                kind: "service" as const,
                status: "networkDisconnected" as const,
                currentPath: null,
                lastValidPath: markerPath({ x: 6, y: 1 }, { x: 1, y: 1 }),
                estimatedSeconds: null,
                failureReason: "networkDisconnected" as const,
              },
            ],
            pathBroken: true,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
    };

    const items = itemsOfKind(routeState, ui, "routeFailure");

    expect(items).toEqual([
      {
        kind: "routeFailure",
        anchor: { x: 3.5, y: 1 },
        text: "Loop can't close here; remove a stop or switch to Shuttle.",
      },
    ]);
  });
});
