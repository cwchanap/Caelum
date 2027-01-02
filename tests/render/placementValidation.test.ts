import { describe, expect, it } from "vitest";
import {
  areaPaintFailure,
  buildingPlacementFailure,
  busStopPlacementFailure,
  canPlaceBusStop,
  canPlaceBuilding,
  isBuildingAffordableForPresentation,
  isAreaPaintable,
} from "../../src/render/placementValidation";
import { addTestMetroStation, createTestGameState } from "../helpers/gameState";
import {
  pointsOnColumn,
  withAreas,
  withOneWayRoads,
  withRoads,
  withTracks,
} from "../helpers/mapFixtures";
import type { GameState, Point } from "../../src/domain/types";

/** Mark a tile as structure-owned (e.g. a roundabout center island:
 * kind "empty" with a roadStructureId) without changing its kind. */
function withStructureTile(
  state: GameState,
  point: Point,
  structureId = "roundabout-3x3-0-0",
): GameState {
  return {
    ...state,
    map: {
      ...state.map,
      tiles: state.map.tiles.map((tile) =>
        tile.x === point.x && tile.y === point.y
          ? { ...tile, roadStructureId: structureId }
          : tile,
      ),
    },
  };
}

describe("placement validation blocks structure-owned tiles", () => {
  // A 3x3 roundabout center island is kind "empty" with a roadStructureId.
  // Rust blocks every infrastructure/zoning op on structure-owned tiles; the
  // TS preview helpers must agree so the cursor does not show a green
  // buildable preview that Rust then rejects on click.
  const center = { x: 5, y: 5 };

  it("canPlaceBuilding returns false on a structure-owned empty tile", () => {
    // Set residential area on the 2x1 footprint so the only blocker is the
    // structure id on the origin tile.
    const state = withStructureTile(
      withAreas(createTestGameState(), "residential", [
        center,
        { x: center.x + 1, y: center.y },
      ]),
      center,
    );
    expect(canPlaceBuilding(state, "smallHouse", center, 0)).toBe(false);
  });

  it("isAreaPaintable returns false on a structure-owned empty tile", () => {
    const state = withStructureTile(createTestGameState(), center);
    expect(isAreaPaintable(state, center)).toBe(false);
  });

  it("still allows placement on a normal empty tile (no structure id)", () => {
    // smallHouse requires residential area and a 2x1 footprint.
    const state = withAreas(createTestGameState(), "residential", [
      center,
      { x: center.x + 1, y: center.y },
    ]);
    expect(canPlaceBuilding(state, "smallHouse", center, 0)).toBe(true);
    expect(isAreaPaintable(state, center)).toBe(true);
  });
});

describe("building affordability presentation", () => {
  it("treats a zero-budget building as affordable only in Creative", () => {
    const standard = { ...createTestGameState(), budget: 0 };
    const creative = {
      ...standard,
      rules: { ...standard.rules, economyPreset: "creative" as const },
    };

    expect(isBuildingAffordableForPresentation(standard, "smallHouse")).toBe(
      false,
    );
    expect(isBuildingAffordableForPresentation(creative, "smallHouse")).toBe(
      true,
    );
  });

  it("keeps building geometry validation independent of economy preset", () => {
    const standard = withAreas(createTestGameState(), "residential", [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
    ]);
    const creative = {
      ...standard,
      rules: { ...standard.rules, economyPreset: "creative" as const },
    };

    expect(canPlaceBuilding(standard, "smallHouse", { x: 5, y: 5 }, 0)).toBe(
      canPlaceBuilding(creative, "smallHouse", { x: 5, y: 5 }, 0),
    );
  });
});

describe("bus stop placement", () => {
  // A lone road tile has no reciprocal roadConnections edge, so caelum-core's
  // usable_road rejects it for stop access; fixtures that need a valid
  // neighbour use two connected tiles.
  it("accepts a bus stop anchor beside a connected road, not on it", () => {
    const state = withRoads(createTestGameState(), [
      { x: 4, y: 5 },
      { x: 4, y: 6 },
    ]);

    expect(canPlaceBusStop(state, { x: 4, y: 4 })).toBe(true);
    expect(canPlaceBusStop(state, { x: 4, y: 5 })).toBe(false);
  });

  it("rejects a bus stop anchor beside an isolated road tile", () => {
    const state = withRoads(createTestGameState(), [{ x: 4, y: 5 }]);

    expect(canPlaceBusStop(state, { x: 4, y: 4 })).toBe(false);
    expect(busStopPlacementFailure(state, { x: 4, y: 4 })?.code).toBe(
      "noRoadAccess",
    );
  });

  it("accepts a bus stop anchor on a track tile beside a road", () => {
    const state = withRoads(createTestGameState(), [
      { x: 4, y: 5 },
      { x: 4, y: 6 },
    ]);
    const withTrack = {
      ...state,
      map: {
        ...state.map,
        tiles: state.map.tiles.map((tile) =>
          tile.x === 4 && tile.y === 4 ? { ...tile, hasTrack: true } : tile,
        ),
      },
    };

    expect(canPlaceBusStop(withTrack, { x: 4, y: 4 })).toBe(true);
    expect(busStopPlacementFailure(withTrack, { x: 4, y: 4 })).toBeNull();
  });
});

describe("bus terminal placement", () => {
  it("rejects a terminal footprint with no adjacent road", () => {
    const state = createTestGameState();

    expect(canPlaceBuilding(state, "busTerminal", { x: 4, y: 4 }, 0)).toBe(
      false,
    );
    expect(
      buildingPlacementFailure(state, "busTerminal", { x: 4, y: 4 }, 0)?.code,
    ).toBe("noRoadAccess");
  });

  it("accepts a connected road beside a non-origin footprint tile", () => {
    const state = withRoads(createTestGameState(), [
      { x: 5, y: 3 },
      { x: 5, y: 2 },
    ]);

    expect(canPlaceBuilding(state, "busTerminal", { x: 4, y: 4 }, 0)).toBe(
      true,
    );
    expect(
      buildingPlacementFailure(state, "busTerminal", { x: 4, y: 4 }, 0),
    ).toBeNull();
  });

  it("rejects a terminal beside only an isolated road tile", () => {
    const state = withRoads(createTestGameState(), [{ x: 5, y: 3 }]);

    expect(canPlaceBuilding(state, "busTerminal", { x: 4, y: 4 }, 0)).toBe(
      false,
    );
    expect(
      buildingPlacementFailure(state, "busTerminal", { x: 4, y: 4 }, 0)?.code,
    ).toBe("noRoadAccess");
  });
});

describe("buildingPlacementFailure", () => {
  it("returns null for a placeable building", () => {
    const state = withAreas(createTestGameState(), "residential", [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
    ]);

    expect(
      buildingPlacementFailure(state, "smallHouse", { x: 5, y: 5 }, 0),
    ).toBeNull();
  });

  it("returns outOfBounds when the footprint leaves the map", () => {
    const state = createTestGameState();

    expect(
      buildingPlacementFailure(state, "smallHouse", { x: 27, y: 0 }, 0)?.code,
    ).toBe("outOfBounds");
  });

  it("returns null on a tracked footprint tile", () => {
    const state = withTracks(
      withAreas(createTestGameState(), "residential", [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
      ]),
      [{ x: 6, y: 5 }],
    );

    expect(
      buildingPlacementFailure(state, "smallHouse", { x: 5, y: 5 }, 0),
    ).toBeNull();
  });

  it("returns buildingRequiresMatchingZone with the required area", () => {
    const state = createTestGameState();

    expect(
      buildingPlacementFailure(state, "smallHouse", { x: 5, y: 5 }, 0),
    ).toEqual({
      code: "buildingRequiresMatchingZone",
      context: { requiredArea: "residential" },
    });
  });

  it("reports the zone failure before road access for a terminal", () => {
    // A bus terminal has no allowedArea, so zone never applies; a zoned
    // building still reports the zone mismatch ahead of any road check.
    const state = withAreas(createTestGameState(), "commercial", [
      { x: 5, y: 5 },
      { x: 6, y: 5 },
    ]);

    expect(
      buildingPlacementFailure(state, "smallHouse", { x: 5, y: 5 }, 0)?.code,
    ).toBe("buildingRequiresMatchingZone");
  });
});

describe("metroStation placement failure", () => {
  const trackTile = { x: 8, y: 8 };

  it("returns blockedTile before trackRequired on a structure tile", () => {
    const structured = withStructureTile(createTestGameState(), trackTile);

    expect(
      buildingPlacementFailure(structured, "metroStation", trackTile, 0)?.code,
    ).toBe("blockedTile");
  });

  it("returns outOfBounds off the map", () => {
    expect(
      buildingPlacementFailure(
        createTestGameState(),
        "metroStation",
        { x: 28, y: 0 },
        0,
      )?.code,
    ).toBe("outOfBounds");
  });

  it("returns nodeAlreadyExists on a present station", () => {
    const state = addTestMetroStation(
      withTracks(createTestGameState(), [trackTile]),
      trackTile,
    );

    expect(
      buildingPlacementFailure(state, "metroStation", trackTile, 0)?.code,
    ).toBe("nodeAlreadyExists");
  });

  it("returns nodeAlreadyExists even when the present station also has a building record", () => {
    const base = addTestMetroStation(
      withTracks(createTestGameState(), [trackTile]),
      trackTile,
    );
    const state = {
      ...base,
      buildings: [
        {
          id: "bld-001",
          type: "metroStation" as const,
          origin: trackTile,
          rotation: 0 as const,
          occupiedTiles: [trackTile],
          placedAt: 0,
          transitNodeId: base.transit.stations[0]!.id,
        },
      ],
    };

    expect(
      buildingPlacementFailure(state, "metroStation", trackTile, 0)?.code,
    ).toBe("nodeAlreadyExists");
  });

  it("returns blockedTile on a tracked structure tile", () => {
    const state = withStructureTile(
      withTracks(createTestGameState(), [trackTile]),
      trackTile,
    );

    expect(
      buildingPlacementFailure(state, "metroStation", trackTile, 0)?.code,
    ).toBe("blockedTile");
  });

  it("returns null on a clear track tile", () => {
    const state = withTracks(createTestGameState(), [trackTile]);

    expect(
      buildingPlacementFailure(state, "metroStation", trackTile, 0),
    ).toBeNull();
    expect(canPlaceBuilding(state, "metroStation", trackTile, 0)).toBe(true);
  });
});

describe("busStopPlacementFailure", () => {
  const anchor = { x: 4, y: 4 };

  it("returns stopMustBeBesideRoad on a road tile", () => {
    const state = withRoads(createTestGameState(), [
      { x: 4, y: 5 },
      { x: 4, y: 6 },
    ]);

    expect(busStopPlacementFailure(state, { x: 4, y: 5 })?.code).toBe(
      "stopMustBeBesideRoad",
    );
  });

  it("returns outOfBounds off the map", () => {
    expect(
      busStopPlacementFailure(createTestGameState(), { x: -1, y: 0 })?.code,
    ).toBe("outOfBounds");
  });

  it("returns null beside a connected road", () => {
    const state = withRoads(createTestGameState(), [
      { x: 4, y: 5 },
      { x: 4, y: 6 },
    ]);

    expect(busStopPlacementFailure(state, anchor)).toBeNull();
  });
});

describe("usable road parity with caelum-core", () => {
  const anchor = { x: 7, y: 4 };

  it("accepts a two-way road pair as stop access", () => {
    const state = withRoads(createTestGameState(), [
      { x: 7, y: 5 },
      { x: 7, y: 6 },
    ]);

    expect(busStopPlacementFailure(state, anchor)).toBeNull();
  });

  it("rejects a one-way road whose only edge points the wrong way", () => {
    // (7,5) is one-way north but its sole neighbour sits south; no canonical
    // heading both accepts the one-way constraint and reciprocates, so the
    // tile is not usable_road for stop access.
    let state = withRoads(createTestGameState(), [
      { x: 7, y: 5 },
      { x: 7, y: 6 },
    ]);
    state = withOneWayRoads(state, [{ x: 7, y: 5, oneWay: "north" }]);

    expect(busStopPlacementFailure(state, anchor)?.code).toBe("noRoadAccess");
  });

  it("accepts a one-way road whose edge reciprocates the allowed heading", () => {
    // (7,5) is one-way south; heading south accepts the lane and (7,6)
    // reciprocates with its north edge.
    let state = withRoads(createTestGameState(), [
      { x: 7, y: 5 },
      { x: 7, y: 6 },
    ]);
    state = withOneWayRoads(state, [{ x: 7, y: 5, oneWay: "south" }]);

    expect(busStopPlacementFailure(state, anchor)).toBeNull();
  });
});

describe("areaPaintFailure", () => {
  it("returns null on an empty tile", () => {
    expect(areaPaintFailure(createTestGameState(), { x: 4, y: 4 })).toBeNull();
    expect(isAreaPaintable(createTestGameState(), { x: 4, y: 4 })).toBe(true);
  });

  it("returns outOfBounds off the map", () => {
    expect(areaPaintFailure(createTestGameState(), { x: 28, y: 0 })?.code).toBe(
      "outOfBounds",
    );
  });

  it("returns blockedTile on a road tile", () => {
    const state = withRoads(createTestGameState(), pointsOnColumn(4, 4, 6));

    expect(areaPaintFailure(state, { x: 4, y: 5 })?.code).toBe("blockedTile");
    expect(isAreaPaintable(state, { x: 4, y: 5 })).toBe(false);
  });
});
