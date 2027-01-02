import { describe, expect, it } from "vitest";

import {
  areaPaintFailure,
  buildingPlacementFailure,
  busStopPlacementFailure,
  isBuildingAffordableForPresentation,
} from "../../src/render/placementValidation";
import {
  placementFailureReason,
  rejectionMessage,
} from "../../src/runtime/rejectionMessages";
import { applyPresentationUpdate } from "../../src/runtime/presentationView";
import type {
  GameIntent,
  GameplayUpdateResult,
} from "../../src/runtime/backend/types";
import { createWasmBackend } from "../../src/runtime/backend/wasmBackend";
import type {
  BlockedTileReason,
  BuildingType,
  GameState,
  GameplayRejection,
  Point,
} from "../../src/domain/types";

/**
 * Real-WASM parity: the read-only TS placement validators must predict the
 * exact `RejectionCode` caelum-core returns for the same intent, including
 * the budget-first ordering of the `_costed` paths and the `usable_road`
 * connected-road rule. Geometry helpers stay economy-independent, so the
 * affordability gate is composed here exactly like the hover badge does.
 */
describe("placement validation parity with caelum-core", () => {
  it("predicts rejection codes for building, stop, station, and budget probes", async () => {
    const backend = await createWasmBackend();
    const city = await backend.buildSandboxSnapshot({
      kind: "sandbox",
      templateId: "blankGrid",
      mapSize: "small",
      drivingSide: "right",
      economyPreset: "standard",
      // Sized so the fixture's real construction spend leaves every geometry
      // probe affordable (the station probes need the $25k catalog price) yet
      // drains below the $4k small-house price by the final budget probe —
      // release WASM ignores the debug-only setBudget intent.
      startingCapital: 60_000,
      demandMultiplier: 1,
    });
    if (!city.ok) {
      throw new Error(`sandbox build failed: ${city.error.code}`);
    }
    const restored = await backend.restoreSnapshot(city.snapshot);
    if (!restored.ok) {
      throw new Error(`snapshot restore failed: ${restored.error.code}`);
    }
    let state: GameState = applyPresentationUpdate(null, restored.update);

    const dispatch = async (intent: GameIntent) => {
      const result: GameplayUpdateResult = await backend.dispatch(intent);
      state = applyPresentationUpdate(state, result.update);
      return result;
    };

    // Fixture city: a residential block, a lone road tile, a connected road
    // pair, a track pair with a station on it, and a roundabout whose tiles
    // are structure-owned.
    for (const intent of [
      {
        type: "paintAreaRectangle",
        area: "residential",
        start: { x: 4, y: 4 },
        end: { x: 8, y: 7 },
      },
      { type: "layRoad", point: { x: 20, y: 4 } },
      {
        type: "layRoadLine",
        points: [
          { x: 10, y: 12 },
          { x: 11, y: 12 },
        ],
        preset: "twoWay",
      },
      {
        type: "layTrackLine",
        points: [
          { x: 14, y: 4 },
          { x: 15, y: 4 },
        ],
      },
      { type: "placeRoundabout", origin: { x: 20, y: 10 }, size: "compact2x2" },
    ] satisfies GameIntent[]) {
      const result = await dispatch(intent);
      expect(result.applied).toBe(true);
    }
    const station = await dispatch({
      type: "addMetroStation",
      point: { x: 14, y: 4 },
    });
    expect(station.applied).toBe(true);

    const insufficientBudget = (): GameplayRejection => ({
      code: "insufficientBudget",
      context: {},
    });
    const buildingFailure = (
      buildingType: BuildingType,
      origin: Point,
      rotation: 0 | 90 | 180 | 270 = 0,
    ): GameplayRejection | null =>
      isBuildingAffordableForPresentation(state, buildingType)
        ? buildingPlacementFailure(state, buildingType, origin, rotation)
        : insufficientBudget();
    const stopFailure = (point: Point): GameplayRejection | null =>
      isBuildingAffordableForPresentation(state, "busStop")
        ? busStopPlacementFailure(state, point)
        : insufficientBudget();

    const probe = async (
      intent: GameIntent,
      tsFailure: GameplayRejection | null,
    ) => {
      const result = await dispatch(intent);
      expect(result.rejection?.code ?? null).toBe(tsFailure?.code ?? null);
      expect(result.rejection?.context.blockedReason).toBe(
        tsFailure?.context.blockedReason,
      );
      return result;
    };

    // Factory needs Industrial land: residential zoning and unzoned land
    // both fail the same zone check Rust runs after the footprint pass.
    await probe(
      {
        type: "placeBuilding",
        buildingType: "factory",
        origin: { x: 5, y: 5 },
        rotation: 0,
      },
      buildingFailure("factory", { x: 5, y: 5 }),
    );
    await probe(
      {
        type: "placeBuilding",
        buildingType: "factory",
        origin: { x: 16, y: 5 },
        rotation: 0,
      },
      buildingFailure("factory", { x: 16, y: 5 }),
    );
    // Block the footprint's origin tile so blocker-versus-out-of-bounds
    // precedence is exercised: the first footprint tile reports
    // blockedFootprint before the off-map tiles behind it.
    const blockedOrigin = await dispatch({
      type: "layRoad",
      point: { x: 27, y: 5 },
    });
    expect(blockedOrigin.applied).toBe(true);
    // A 3x2 footprint from the blocked last column: x=27 stays on the map,
    // every later tile leaves it. Pin the concrete code on both sides —
    // the equality probe alone would pass if TS and WASM agreed wrongly.
    const tsBlockedFailure = buildingFailure("factory", { x: 27, y: 5 });
    expect(tsBlockedFailure?.code).toBe("blockedFootprint");
    const blockedProbe = await probe(
      {
        type: "placeBuilding",
        buildingType: "factory",
        origin: { x: 27, y: 5 },
        rotation: 0,
      },
      tsBlockedFailure,
    );
    expect(blockedProbe.rejection?.code).toBe("blockedFootprint");

    // The lone road tile has no reciprocal edge, so it is not usable_road:
    // both hover and click must agree on noRoadAccess.
    await probe(
      { type: "addBusStop", point: { x: 20, y: 3 } },
      stopFailure({ x: 20, y: 3 }),
    );
    // Anchoring directly on a road tile is its own rejection.
    await probe(
      { type: "addBusStop", point: { x: 20, y: 4 } },
      stopFailure({ x: 20, y: 4 }),
    );

    // Metro stations are single-tile track placements, not footprints; the
    // station tool still pays the catalog price first like every _costed path.
    await probe(
      { type: "addMetroStation", point: { x: 18, y: 8 } },
      buildingFailure("metroStation", { x: 18, y: 8 }),
    );
    await probe(
      { type: "addMetroStation", point: { x: 14, y: 4 } },
      buildingFailure("metroStation", { x: 14, y: 4 }),
    );
    // A roundabout circulation tile is a road tile, so stationNeedsEmptyLand
    // wins before trackRequired.
    const tsRoundaboutStation = buildingFailure("metroStation", {
      x: 20,
      y: 10,
    });
    expect(tsRoundaboutStation?.code).toBe("stationNeedsEmptyLand");
    await probe(
      { type: "addMetroStation", point: { x: 20, y: 10 } },
      tsRoundaboutStation,
    );

    // Success probes: a stop beside the connected road and a house inside
    // the residential block must both come back clean on each side.
    const connectedStop = await probe(
      { type: "addBusStop", point: { x: 10, y: 11 } },
      stopFailure({ x: 10, y: 11 }),
    );
    expect(connectedStop.applied).toBe(true);
    const house = await probe(
      {
        type: "placeBuilding",
        buildingType: "smallHouse",
        origin: { x: 5, y: 5 },
        rotation: 0,
      },
      buildingFailure("smallHouse", { x: 5, y: 5 }),
    );
    expect(house.applied).toBe(true);

    // What stands there is named the same on both sides: the house, the
    // roundabout, and the stop. (5,5) is the house's first tile.
    const named = async (
      intent: GameIntent,
      tsFailure: GameplayRejection | null,
      reason: BlockedTileReason,
    ) => {
      const result = await probe(intent, tsFailure);
      expect(result.rejection?.context.blockedReason).toBe(reason);
    };
    const placeHouse = (origin: Point): GameIntent => ({
      type: "placeBuilding",
      buildingType: "smallHouse",
      origin,
      rotation: 0,
    });
    const paint = (point: Point): GameIntent => ({
      type: "paintAreaRectangle",
      area: "residential",
      start: point,
      end: point,
    });
    for (const [point, reason] of [
      [{ x: 5, y: 5 }, "building"],
      [{ x: 20, y: 10 }, "roundabout"],
      [{ x: 10, y: 11 }, "busStop"],
    ] as const) {
      await named(
        placeHouse(point),
        buildingFailure("smallHouse", point),
        reason,
      );
      await named(paint(point), areaPaintFailure(state, point), reason);
    }
    await named(
      { type: "addBusStop", point: { x: 5, y: 5 } },
      stopFailure({ x: 5, y: 5 }),
      "building",
    );

    // Budget is checked before geometry on every _costed path. Spend it
    // down through a real dispatch instead of setBudget, which release
    // WASM ignores: the second track tile takes the last station slot.
    const drained = await dispatch({
      type: "addMetroStation",
      point: { x: 15, y: 4 },
    });
    expect(drained.applied).toBe(true);
    // Pin the concrete code on both sides like the blockedFootprint probe
    // above: the equality check alone would still pass if the fixture
    // economy stopped draining and TS/WASM agreed on some other verdict.
    const tsBudgetFailure = buildingFailure("smallHouse", { x: 5, y: 5 });
    expect(tsBudgetFailure?.code).toBe("insufficientBudget");
    const budgetProbe = await probe(
      {
        type: "placeBuilding",
        buildingType: "smallHouse",
        origin: { x: 5, y: 5 },
        rotation: 0,
      },
      tsBudgetFailure,
    );
    expect(budgetProbe.rejection?.code).toBe("insufficientBudget");
  });

  it("names a cause past the first tile the same on both sides", async () => {
    const backend = await createWasmBackend();
    const city = await backend.buildSandboxSnapshot({
      kind: "sandbox",
      templateId: "blankGrid",
      mapSize: "small",
      drivingSide: "right",
      economyPreset: "creative",
      startingCapital: 0,
      demandMultiplier: 1,
    });
    if (!city.ok) throw new Error(`sandbox build failed: ${city.error.code}`);
    const restored = await backend.restoreSnapshot(city.snapshot);
    if (!restored.ok) throw new Error(restored.error.code);
    let state = applyPresentationUpdate(null, restored.update);
    const house = (origin: Point): GameIntent => ({
      type: "placeBuilding",
      buildingType: "smallHouse",
      origin,
      rotation: 0,
    });
    for (const intent of [
      {
        type: "layRoadLine",
        points: [
          { x: 9, y: 10 },
          { x: 10, y: 10 },
          { x: 11, y: 10 },
          { x: 12, y: 10 },
        ],
        preset: "twoWay",
      },
      {
        type: "placeBuilding",
        buildingType: "busTerminal",
        origin: { x: 10, y: 8 },
        rotation: 0,
      },
      {
        type: "paintAreaRectangle",
        area: "residential",
        start: { x: 4, y: 4 },
        end: { x: 8, y: 5 },
      },
      house({ x: 5, y: 4 }),
    ] satisfies GameIntent[]) {
      const result = await backend.dispatch(intent);
      expect(result.applied, intent.type).toBe(true);
      state = applyPresentationUpdate(state, result.update);
    }

    for (const [origin, reason] of [
      // Inside the terminal, away from the tile its stop is stored at.
      [{ x: 11, y: 9 }, "busStop"],
      // The house's own first tile is free; its second one is not.
      [{ x: 9, y: 8 }, "busStop"],
      [{ x: 4, y: 4 }, "building"],
    ] as const) {
      const hover = buildingPlacementFailure(state, "smallHouse", origin, 0);
      const { rejection } = await backend.dispatch(house(origin));
      expect(rejection?.code).toBe("blockedFootprint");
      expect(hover?.code).toBe("blockedFootprint");
      expect(rejection?.context.blockedReason).toBe(reason);
      expect(hover?.context.blockedReason).toBe(reason);
    }
  });

  it("names water on both sides for every tool that hovers over it", async () => {
    const backend = await createWasmBackend();
    const city = await backend.buildSandboxSnapshot({
      kind: "sandbox",
      templateId: "westEnd",
      mapSize: "medium",
      drivingSide: "right",
      economyPreset: "creative",
      startingCapital: 0,
      demandMultiplier: 1,
    });
    if (!city.ok) throw new Error(`sandbox build failed: ${city.error.code}`);
    const restored = await backend.restoreSnapshot(city.snapshot);
    if (!restored.ok) throw new Error(restored.error.code);
    const state = applyPresentationUpdate(null, restored.update);
    expect(state.mapNames.map((name) => name.name)).toContain("Davie Street");

    const water = { x: 0, y: 32 };
    // Open land with water below it: a house turned upright starts on land
    // and ends in the water.
    const kindAt = (x: number, y: number) =>
      state.map.tiles.find((tile) => tile.x === x && tile.y === y)?.kind;
    const shore = state.map.tiles.find(
      (tile) => tile.kind === "empty" && kindAt(tile.x, tile.y + 1) === "water",
    )!;
    const probes: Array<[GameIntent, GameplayRejection | null]> = [
      [
        { type: "addBusStop", point: water },
        busStopPlacementFailure(state, water),
      ],
      [
        { type: "addMetroStation", point: water },
        buildingPlacementFailure(state, "metroStation", water, 0),
      ],
      [
        {
          type: "placeBuilding",
          buildingType: "smallHouse",
          origin: water,
          rotation: 0,
        },
        buildingPlacementFailure(state, "smallHouse", water, 0),
      ],
      [
        {
          type: "placeBuilding",
          buildingType: "smallHouse",
          origin: { x: shore.x, y: shore.y },
          rotation: 90,
        },
        buildingPlacementFailure(state, "smallHouse", shore, 90),
      ],
      [
        {
          type: "paintAreaRectangle",
          area: "park",
          start: water,
          end: water,
        },
        areaPaintFailure(state, water),
      ],
    ];
    for (const [intent, hover] of probes) {
      const { rejection } = await backend.dispatch(intent);
      expect(hover?.code, intent.type).toBe(rejection?.code);
      expect(rejection?.context.blockedReason, intent.type).toBe("water");
      expect(rejectionMessage(rejection!)).toBe("You can't build on water.");
      expect(placementFailureReason(hover!)).toBe("Can't build on water");
    }
  });

  it("checks station surface rules before track and allows surface builds above track", async () => {
    const backend = await createWasmBackend();
    const city = await backend.buildSandboxSnapshot({
      kind: "sandbox",
      templateId: "blankGrid",
      mapSize: "small",
      drivingSide: "right",
      economyPreset: "creative",
      startingCapital: 0,
      demandMultiplier: 1,
    });
    if (!city.ok) throw new Error(`sandbox build failed: ${city.error.code}`);
    const restored = await backend.restoreSnapshot(city.snapshot);
    if (!restored.ok) throw new Error(restored.error.code);
    let state = applyPresentationUpdate(null, restored.update);

    for (const intent of [
      {
        type: "layRoadLine",
        points: [
          { x: 4, y: 6 },
          { x: 5, y: 6 },
          { x: 6, y: 6 },
        ],
        preset: "twoWay",
      },
      {
        type: "layTrackLine",
        points: [
          { x: 5, y: 6 },
          { x: 5, y: 7 },
          { x: 8, y: 8 },
        ],
      },
      { type: "addBusStop", point: { x: 5, y: 7 } },
      {
        type: "paintAreaRectangle",
        area: "residential",
        start: { x: 10, y: 6 },
        end: { x: 11, y: 6 },
      },
      {
        type: "placeBuilding",
        buildingType: "smallHouse",
        origin: { x: 10, y: 6 },
        rotation: 0,
      },
    ] satisfies GameIntent[]) {
      const result = await backend.dispatch(intent);
      expect(result.applied, intent.type).toBe(true);
      state = applyPresentationUpdate(state, result.update);
    }

    const stationProbes: Array<
      [Point, GameplayRejection["code"], BlockedTileReason | undefined]
    > = [
      [{ x: 5, y: 7 }, "blockedTile", "busStop"],
      [{ x: 5, y: 6 }, "stationNeedsEmptyLand", undefined],
      [{ x: 4, y: 6 }, "stationNeedsEmptyLand", undefined],
      [{ x: 10, y: 6 }, "blockedTile", "building"],
      [{ x: 14, y: 6 }, "trackRequired", undefined],
    ];
    for (const [point, expectedCode, expectedReason] of stationProbes) {
      const hover = buildingPlacementFailure(state, "metroStation", point, 0);
      const { rejection } = await backend.dispatch({
        type: "addMetroStation",
        point,
      });
      expect(hover?.code).toBe(expectedCode);
      expect(rejection?.code).toBe(expectedCode);
      expect(hover?.context.blockedReason).toBe(expectedReason);
      expect(rejection?.context.blockedReason).toBe(expectedReason);
    }

    // Surface builds above track at (8, 8) (and beside road at (6, 7) with track).
    const trackPoint = { x: 8, y: 8 };
    expect(areaPaintFailure(state, trackPoint)).toBeNull();
    const zoneResult = await backend.dispatch({
      type: "paintAreaRectangle",
      area: "residential",
      start: trackPoint,
      end: { x: 9, y: 8 },
    });
    expect(zoneResult.applied).toBe(true);
    state = applyPresentationUpdate(state, zoneResult.update);

    expect(
      buildingPlacementFailure(state, "smallHouse", trackPoint, 0),
    ).toBeNull();
    expect(
      (
        await backend.dispatch({
          type: "placeBuilding",
          buildingType: "smallHouse",
          origin: trackPoint,
          rotation: 0,
        })
      ).applied,
    ).toBe(true);

    const trackBesideRoad = await backend.dispatch({
      type: "layTrackLine",
      points: [{ x: 6, y: 7 }],
    });
    expect(trackBesideRoad.applied).toBe(true);
    state = applyPresentationUpdate(state, trackBesideRoad.update);
    expect(busStopPlacementFailure(state, { x: 6, y: 7 })).toBeNull();
    expect(
      (await backend.dispatch({ type: "addBusStop", point: { x: 6, y: 7 } }))
        .applied,
    ).toBe(true);
  });
});
