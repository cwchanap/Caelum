import { describe, expect, it } from "vitest";
import { BUILDING_CATALOG } from "../../src/domain/catalog/buildings";
import type {
  ClosedDayEconomy,
  GameState,
  ServiceMetrics,
  LegFailureReason,
  RouteLegPath,
} from "../../src/domain/types";
import {
  budgetShortfall,
  buildRoadMutationPreview,
  formatSignedMoney,
  selectRouteFailures,
  selectShellState,
} from "../../src/runtime/runtimeSelectors";
import { normalizeRoutePreviewResponse } from "../../src/runtime/backend/shared";
import { routeFailureGuidance } from "../../src/runtime/rejectionMessages";
import type { RoadMutationPreviewResponse } from "../../src/runtime/backend/types";
import { createUiState } from "../../src/ui/uiState";
import {
  canSaveRouteDraft,
  createDraft,
  editDraft,
} from "../../src/ui/routeDraft";
import type { RoutePreviewResponse } from "../../src/runtime/backend/types";
import {
  addTestBusRoute,
  addTestBusStop,
  assignTestVehicle,
  addTestMetroLine,
  addTestMetroStation,
  createTestGameState,
  createTestServiceMetrics,
  placeTestBuilding,
  withTestZone,
} from "../helpers/gameState";
import {
  pointsOnColumn,
  pointsOnRow,
  withRoads,
  withTracks,
} from "../helpers/mapFixtures";

// Platform occupancy is a presentation row in the Rust-backed runtime, so the
// inspector reads `state.platformOccupancy`. Build a waiting row.
function platformRow(platformId: string, count: number, capacity: number) {
  return { platformId, count, capacity };
}

function buildingRow(buildingId: string, occupancy: number) {
  return { buildingId, occupancy };
}

describe("selectShellState inspector", () => {
  function inspectAt(selectedId: string) {
    return {
      ...createUiState(),
      activeTool: "inspect" as const,
      selectedId,
    };
  }

  it("does not inspect a stale selection while a building, area or route draft is armed", () => {
    const state = placeTestBuilding(
      createTestGameState(),
      "smallHouse",
      { x: 1, y: 1 },
      0,
    );
    const selected = inspectAt("1,1");
    expect(selectShellState(state, selected).inspector).not.toBeNull();
    expect(
      selectShellState(state, { ...selected, selectedBuilding: "smallHouse" })
        .inspector,
    ).toBeNull();
    expect(
      selectShellState(state, { ...selected, selectedArea: "residential" })
        .inspector,
    ).toBeNull();
    expect(
      selectShellState(state, {
        ...selected,
        activeTool: "busRoute",
        routeDraft: createDraft("bus", 1),
      }).inspector,
    ).toBeNull();
  });

  it("emits a residents building inspector from presentation occupancy", () => {
    let state = createTestGameState();
    state = placeTestBuilding(state, "smallHouse", { x: 1, y: 1 }, 0);
    const building = state.buildings[0];
    state = {
      ...state,
      buildingOccupancy: [buildingRow(building.id, 1)],
    };

    const inspector = selectShellState(state, inspectAt("1,1")).inspector;

    expect(inspector).toEqual({
      kind: "building",
      buildingId: building.id,
      buildingLabel: "Small House",
      kindLabel: "Home",
      unitNoun: "residents",
      occupancy: 1,
      capacity: 4,
      runningHint: null,
      nearbyNodeKind: null,
      workPattern: null,
      currentDestinationDemand: null,
    });
  });

  it("emits a jobs building inspector from presentation occupancy", () => {
    let state = createTestGameState();
    state = placeTestBuilding(state, "supermarket", { x: 5, y: 1 }, 0);
    const building = state.buildings[0];
    state = {
      ...state,
      buildingOccupancy: [buildingRow(building.id, 1)],
    };

    const inspector = selectShellState(state, inspectAt("5,1")).inspector;

    expect(inspector).toEqual({
      kind: "building",
      buildingId: building.id,
      buildingLabel: "Supermarket",
      kindLabel: "Workplace",
      unitNoun: "jobs",
      occupancy: 1,
      capacity: 4,
      runningHint: null,
      nearbyNodeKind: null,
      workPattern: null,
      currentDestinationDemand: null,
    });
  });

  it("derives office work pattern with zero demand before any flow rows", () => {
    let state = createTestGameState();
    state = placeTestBuilding(state, "officeTower", { x: 5, y: 1 }, 0);
    const building = state.buildings[0];
    state = { ...state, buildingOccupancy: [buildingRow(building.id, 0)] };

    const shell = selectShellState(state, inspectAt("5,1"));

    expect(shell.inspector).toMatchObject({
      kind: "building",
      kindLabel: "Workplace",
      unitNoun: "jobs",
      occupancy: 0,
      capacity: 4,
      workPattern: BUILDING_CATALOG.officeTower.workPattern,
      currentDestinationDemand: 0,
    });
  });

  it("keeps a staffed office quiet when no demand rows exist", () => {
    let state = createTestGameState();
    state = placeTestBuilding(state, "officeTower", { x: 5, y: 1 }, 0);
    const building = state.buildings[0];
    state = { ...state, buildingOccupancy: [buildingRow(building.id, 3)] };

    const shell = selectShellState(state, inspectAt("6,2"));

    expect(shell.inspector).toMatchObject({
      kind: "building",
      occupancy: 3,
      workPattern: BUILDING_CATALOG.officeTower.workPattern,
      currentDestinationDemand: 0,
    });
  });

  it("sums demand rows across the office footprint and ignores outside tiles", () => {
    let state = createTestGameState();
    state = placeTestBuilding(state, "officeTower", { x: 5, y: 1 }, 0);
    const building = state.buildings[0];
    state = {
      ...state,
      buildingOccupancy: [buildingRow(building.id, 2)],
      demandFlow: [
        { point: { x: 5, y: 1 }, count: 2 },
        { point: { x: 6, y: 2 }, count: 3 },
        { point: { x: 9, y: 9 }, count: 40 },
      ],
    };

    const shell = selectShellState(state, inspectAt("5,2"));

    expect(shell.inspector).toMatchObject({
      kind: "building",
      occupancy: 2,
      workPattern: BUILDING_CATALOG.officeTower.workPattern,
      currentDestinationDemand: 5,
    });
  });

  it("returns no inspector for a zero-capacity building without a node", () => {
    let state = createTestGameState();
    state = placeTestBuilding(state, "busStop", { x: 4, y: 4 }, 0);
    state = { ...state, transit: { ...state.transit, stops: [] } };

    expect(selectShellState(state, inspectAt("4,4")).inspector).toBeNull();
  });

  it("emits an inspector block for a selected terminal with route chips", () => {
    let state = { ...createTestGameState(), budget: 1_000_000 };
    state = withRoads(state, pointsOnColumn(14, 7, 8));
    state = addTestBusStop(state, { x: 14, y: 7 }, "busTerminal");
    state = addTestBusStop(state, { x: 14, y: 8 });
    state = addTestBusRoute(
      state,
      state.transit.stops.map((s) => s.id),
    );
    const terminal = state.transit.stops.find((s) => s.kind === "busTerminal")!;
    const routeId = state.transit.routes[0].id;

    const ui = {
      ...createUiState(),
      activeTool: "inspect" as const,
      selectedId: "14,7",
    };
    const shell = selectShellState(state, ui);

    const inspector = shell.inspector;
    if (inspector?.kind !== "transit") {
      throw new Error("expected transit inspector");
    }
    expect(inspector.nodeId).toBe(terminal.id);
    expect(inspector.nodeLabel).toBe("Stop A");
    expect(inspector.nodeKindLabel).toBe("Bus terminal");
    const editor = selectShellState(state, {
      ...createUiState(),
      activeTool: "busRoute",
      routeDraft: { ...createDraft("bus", 1), waypointIds: [terminal.id] },
    }).routeDraft;
    expect(editor?.waypoints[0].label).toBe(inspector.nodeLabel);
    expect(inspector.canReassign).toBe(true);
    const routeIds = inspector.platforms.flatMap((p) =>
      p.routes.map((r) => r.id),
    );
    expect(routeIds).toContain(routeId);
    const routeChip = inspector.platforms
      .flatMap((p) => p.routes)
      .find((r) => r.id === routeId)!;
    expect(routeChip.moveTargets.map((t) => t.label).sort()).toEqual([
      "B",
      "C",
    ]);
  });

  it("reports platform occupancy from presentation rows", () => {
    let state = { ...createTestGameState(), budget: 1_000_000 };
    state = withRoads(state, pointsOnColumn(14, 7, 8));
    state = addTestBusStop(state, { x: 14, y: 7 }, "busTerminal");
    state = addTestBusStop(state, { x: 14, y: 8 });
    state = addTestBusRoute(
      state,
      state.transit.stops.map((s) => s.id),
    );
    const terminal = state.transit.stops.find((s) => s.kind === "busTerminal")!;
    const routeId = state.transit.routes[0].id;

    const routedPlatform = terminal.platforms.find((platform) =>
      platform.routeIds.includes(routeId),
    )!;
    state = {
      ...state,
      platformOccupancy: [
        platformRow(routedPlatform.id, 1, routedPlatform.capacity),
      ],
    };

    const ui = {
      ...createUiState(),
      activeTool: "inspect" as const,
      selectedId: "14,7",
    };
    const shell = selectShellState(state, ui);

    const inspector = shell.inspector;
    if (inspector?.kind !== "transit") {
      throw new Error("expected transit inspector");
    }
    const routedPlatforms = inspector.platforms.filter((p) =>
      p.routes.some((r) => r.id === routeId),
    );
    // Non-vacuous: the route lives on exactly one platform.
    expect(routedPlatforms).toHaveLength(1);
    expect(routedPlatforms[0].occupancy).toBe(1);
  });

  it("joins wait rows into serving route chips without conflating platform occupancy", () => {
    let state = { ...createTestGameState(), budget: 1_000_000 };
    state = withRoads(state, pointsOnColumn(14, 7, 8));
    state = addTestBusStop(state, { x: 14, y: 7 }, "busTerminal");
    state = addTestBusStop(state, { x: 14, y: 8 });
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    // Two serving routes share terminal platform A; route-003 serves B.
    state = {
      ...state,
      transit: {
        ...state.transit,
        stops: state.transit.stops.map((stop) =>
          stop.id === "stop-001"
            ? {
                ...stop,
                platforms: stop.platforms.map((platform) => {
                  if (platform.id === "stop-001-p0") {
                    return {
                      ...platform,
                      routeIds: ["route-001", "route-002"],
                    };
                  }
                  return platform.id === "stop-001-p1"
                    ? { ...platform, routeIds: ["route-003"] }
                    : platform;
                }),
              }
            : stop,
        ),
      },
      // Platform total 6 exceeds the admitted per-line waits (2 + 1), so a
      // label that summed line waits could never masquerade as the total.
      platformOccupancy: [
        { platformId: "stop-001-p0", count: 6, capacity: 80 },
      ],
      waitingLocations: [
        {
          lineId: "route-001",
          platformId: "stop-001-p0",
          waitingCount: 2,
          atRiskCount: 1,
          longestWaitSeconds: 120,
        },
        {
          lineId: "route-002",
          platformId: "stop-001-p0",
          waitingCount: 1,
          atRiskCount: 0,
          longestWaitSeconds: 30,
        },
      ],
    };

    const shell = selectShellState(state, inspectAt("14,7"));
    const inspector = shell.inspector;
    if (inspector?.kind !== "transit") {
      throw new Error("expected transit inspector");
    }

    const platformA = inspector.platforms.find((p) => p.id === "stop-001-p0")!;
    expect(platformA.occupancy).toBe(6);
    expect(
      platformA.routes.map((r) => [r.id, r.waitingCount, r.longestWaitSeconds]),
    ).toEqual([
      ["route-001", 2, 120],
      ["route-002", 1, 30],
    ]);
    expect(platformA.routes.map((r) => r.name)).toEqual(["Bus 1", "Bus 2"]);
    expect(platformA.routes.map((r) => r.color)).toEqual([
      "#e04f39",
      "#2867b2",
    ]);
    // Warning classification stays off the inspector route model.
    expect("atRiskCount" in platformA.routes[0]).toBe(false);
    expect(platformA.routes[0].moveTargets.map((t) => t.label).sort()).toEqual([
      "B",
      "C",
    ]);

    // No matching wait row yields 0 / null.
    const platformB = inspector.platforms.find((p) => p.id === "stop-001-p1")!;
    expect(platformB.routes[0]).toMatchObject({
      id: "route-003",
      waitingCount: 0,
      longestWaitSeconds: null,
    });
    expect(platformB.routes[0].moveTargets.map((t) => t.label).sort()).toEqual([
      "A",
      "C",
    ]);
  });

  it("emits a metro-station inspector with line route chips", () => {
    let state = { ...createTestGameState(), budget: 1_000_000 };
    state = withTracks(state, pointsOnRow(2, 7, 22));
    state = addTestMetroStation(state, { x: 7, y: 2 });
    state = addTestMetroStation(state, { x: 22, y: 2 });
    state = addTestMetroLine(
      state,
      state.transit.stations.map((s) => s.id),
    );

    // Non-vacuous preconditions.
    expect(state.transit.stations).toHaveLength(2);
    expect(state.transit.metroLines).toHaveLength(1);

    const station = state.transit.stations[0];
    const line = state.transit.metroLines[0];

    const ui = {
      ...createUiState(),
      activeTool: "inspect" as const,
      selectedId: "7,2",
    };
    const shell = selectShellState(state, ui);

    const inspector = shell.inspector;
    if (inspector?.kind !== "transit") {
      throw new Error("expected transit inspector");
    }
    expect(inspector.nodeId).toBe(station.id);
    expect(inspector.nodeLabel).toBe("Station A");
    expect(inspector.nodeKindLabel).toBe("Metro station");
    const editor = selectShellState(state, {
      ...createUiState(),
      activeTool: "metroLine",
      routeDraft: { ...createDraft("metro", 1), waypointIds: [station.id] },
    }).routeDraft;
    expect(editor?.waypoints[0].label).toBe(inspector.nodeLabel);
    expect(inspector.canReassign).toBe(true);

    const lineChip = inspector.platforms
      .flatMap((p) => p.routes)
      .find((r) => r.id === line.id);
    expect(lineChip).toBeDefined();
    expect(lineChip!.name).toBe(line.name);
    expect(lineChip!.color).toBe(line.color);
  });

  it("keeps transit inspection first when a building overlaps its tile", () => {
    let state = createTestGameState();
    state = placeTestBuilding(state, "busTerminal", { x: 14, y: 7 }, 0);
    state = placeTestBuilding(state, "smallHouse", { x: 14, y: 7 }, 0);
    const terminal = state.transit.stops[0];

    const inspector = selectShellState(state, inspectAt("14,7")).inspector;

    if (inspector?.kind !== "transit") {
      throw new Error("expected transit inspector");
    }
    expect(inspector.nodeId).toBe(terminal.id);
  });

  it("emits null inspector for an empty tile", () => {
    const state = createTestGameState();
    const ui = { ...createUiState(), selectedId: "0,0" };
    expect(selectShellState(state, ui).inspector).toBeNull();
  });

  function inspectVehicle(vehicleId: string) {
    return {
      ...createUiState(),
      activeTool: "inspect" as const,
      selectedId: "10,8",
      selectedVehicleId: vehicleId,
    };
  }

  function busVehicleState(): GameState {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(8, 7, 15));
    state = addTestBusStop(state, { x: 7, y: 8 });
    state = addTestBusStop(state, { x: 15, y: 8 });
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = assignTestVehicle(state, "bus", "route-001");
    return state;
  }

  it("emits a bus vehicle inspector with its line, live load and next stop", () => {
    let state = busVehicleState();
    state = {
      ...state,
      transit: {
        ...state.transit,
        vehicles: state.transit.vehicles.map((vehicle) => ({
          ...vehicle,
          passengerCount: 5,
        })),
      },
    };

    const inspector = selectShellState(
      state,
      inspectVehicle("vehicle-001"),
    ).inspector;

    expect(inspector).toEqual({
      kind: "vehicle",
      vehicleId: "vehicle-001",
      vehicleLabel: "Bus",
      lineId: "route-001",
      lineName: "Bus 1",
      lineColor: "#e04f39",
      riders: 5,
      capacity: 18,
      destinationLabel: "Stop B",
    });
  });

  it("emits a metro vehicle inspector with its line, live load and next station", () => {
    let state = createTestGameState();
    state = withTracks(state, pointsOnRow(8, 7, 15));
    state = addTestMetroStation(state, { x: 7, y: 8 });
    state = addTestMetroStation(state, { x: 15, y: 8 });
    state = addTestMetroLine(state, ["station-001", "station-002"]);
    state = assignTestVehicle(state, "metro", "metro-001");
    state = {
      ...state,
      transit: {
        ...state.transit,
        vehicles: state.transit.vehicles.map((vehicle) => ({
          ...vehicle,
          passengerCount: 12,
        })),
      },
    };

    const inspector = selectShellState(
      state,
      inspectVehicle("vehicle-001"),
    ).inspector;

    expect(inspector).toEqual({
      kind: "vehicle",
      vehicleId: "vehicle-001",
      vehicleLabel: "Metro",
      lineId: "metro-001",
      lineName: "Metro 1",
      lineColor: "#2867b2",
      riders: 12,
      capacity: 90,
      destinationLabel: "Station B",
    });
  });

  it("shows an em dash destination when the current leg path is broken", () => {
    let state = createTestGameState();
    state = addTestBusStop(state, { x: 7, y: 8 });
    state = addTestBusStop(state, { x: 15, y: 8 });
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = assignTestVehicle(state, "bus", "route-001");

    const inspector = selectShellState(
      state,
      inspectVehicle("vehicle-001"),
    ).inspector;

    if (inspector?.kind !== "vehicle") {
      throw new Error("expected vehicle inspector");
    }
    expect(inspector.destinationLabel).toBe("—");
  });

  it("returns null inspector when the selected vehicle is absent", () => {
    const state = busVehicleState();

    expect(
      selectShellState(state, inspectVehicle("vehicle-999")).inspector,
    ).toBeNull();
  });
});

function closedDay(
  overrides: Partial<ClosedDayEconomy> = {},
): ClosedDayEconomy {
  return {
    day: 0,
    fares: 0,
    runningCosts: 0,
    trips: 0,
    transitTrips: 0,
    ...overrides,
  };
}

describe("selectShellState money card", () => {
  function stateWithClosedDay(closed: ClosedDayEconomy): GameState {
    return { ...createTestGameState(), lastClosedDay: closed };
  }

  it("falls back to the live daily-cost sum until the first close", () => {
    // No routes and no closed day yet: the live sum (0 here; the nonzero
    // aggregation is covered above) is the honest neutral fallback.
    const state = createTestGameState();

    expect(selectShellState(state, createUiState()).topbar.money).toEqual({
      kind: "standard",
      balance: "$120,000",
      netLabel: "Daily cost $0",
      netTone: "neutral",
      netTitle: "Daily cost $0",
    });
  });

  it("posts the prior day's negative net with the danger tone and a day title", () => {
    const money = selectShellState(
      stateWithClosedDay(
        closedDay({ day: 1, fares: 2_100, runningCosts: 5_400 }),
      ),
      createUiState(),
    ).topbar.money;

    expect(money).toEqual({
      kind: "standard",
      balance: "$120,000",
      netLabel: "−$3,300 / day",
      netTone: "negative",
      netTitle: "Day 2 closed: fares $2,100, running costs $5,400",
    });
  });

  it("posts the prior day's positive net with the accent tone", () => {
    const money = selectShellState(
      stateWithClosedDay(
        closedDay({ day: 0, fares: 5_400, runningCosts: 800 }),
      ),
      createUiState(),
    ).topbar.money;

    expect(money).toMatchObject({
      netLabel: "+$4,600 / day",
      netTone: "positive",
      netTitle: "Day 1 closed: fares $5,400, running costs $800",
    });
  });

  it("posts a zero net as a neutral real summary", () => {
    const money = selectShellState(
      stateWithClosedDay(closedDay({ day: 3, fares: 800, runningCosts: 800 })),
      createUiState(),
    ).topbar.money;

    expect(money).toMatchObject({
      netLabel: "$0 / day",
      netTone: "neutral",
      netTitle: "Day 4 closed: fares $800, running costs $800",
    });
  });

  // A seeded route whose real operating cost feeds the live daily-cost sum.
  function seededRouteState(): GameState {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(8, 7, 15));
    state = addTestBusStop(state, { x: 7, y: 8 });
    state = addTestBusStop(state, { x: 15, y: 8 });
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    return {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          serviceMetrics: createTestServiceMetrics({
            assignedFleet: 1,
            requiredFleet: 1,
            dailyOperatingCost: 800,
          }),
        })),
      },
    };
  }

  it("keeps yesterday's net fixed through current-day fleet and balance changes", () => {
    // The seeded route is real: its cost is the pre-close fallback.
    expect(
      selectShellState(seededRouteState(), createUiState()).topbar.money,
    ).toMatchObject({ netLabel: "Daily cost $800" });

    const closed: GameState = {
      ...seededRouteState(),
      lastClosedDay: closedDay({ day: 1, fares: 2_100, runningCosts: 5_400 }),
    };
    const before = selectShellState(closed, createUiState()).topbar.money;
    if (before.kind !== "standard") {
      throw new Error("expected a standard money view");
    }
    expect(before.netLabel).toBe("−$3,300 / day");

    const moved = selectShellState(
      {
        ...closed,
        budget: 45_000,
        transit: {
          ...closed.transit,
          routes: closed.transit.routes.map((route) => ({
            ...route,
            serviceMetrics: createTestServiceMetrics({
              assignedFleet: 3,
              requiredFleet: 3,
              dailyOperatingCost: 9_000,
            }),
          })),
        },
      },
      createUiState(),
    ).topbar.money;

    if (moved.kind !== "standard") {
      throw new Error("expected a standard money view");
    }
    // Yesterday's figure stays fixed; only the balance line moves.
    expect(moved.netLabel).toBe(before.netLabel);
    expect(moved.netTitle).toBe(before.netTitle);
    expect(moved.netTone).toBe(before.netTone);
    expect(moved.balance).toBe("$45,000");
  });

  it("replaces the money card with the free-building notice in Creative", () => {
    const base = createTestGameState();
    const state: GameState = {
      ...stateWithClosedDay(
        closedDay({ day: 0, fares: 5_400, runningCosts: 800 }),
      ),
      rules: { ...base.rules, economyPreset: "creative" },
    };

    expect(selectShellState(state, createUiState()).topbar.money).toEqual({
      kind: "creative",
      label: "Creative",
      hint: "building is free",
    });
  });

  it("signs notice amounts and keeps negative-zero debits signed", () => {
    expect(formatSignedMoney(5_400)).toBe("+$5,400");
    expect(formatSignedMoney(800)).toBe("+$800");
    expect(formatSignedMoney(-800)).toBe("−$800");
    expect(formatSignedMoney(0)).toBe("+$0");
    expect(formatSignedMoney(-0)).toBe("−$0");
  });
});

describe("selectShellState day-end notice", () => {
  it("formats the closed-day line from the stored record", () => {
    const ui = {
      ...createUiState(),
      dayEndNotice: closedDay({ day: 1, fares: 5_400, runningCosts: 800 }),
    };

    expect(selectShellState(createTestGameState(), ui).dayEndNotice).toBe(
      "Day 2 closed. Fares +$5,400 · running costs −$800",
    );
  });

  it("keeps a quiet day's zero amounts signed", () => {
    const ui = {
      ...createUiState(),
      dayEndNotice: closedDay({ day: 0, fares: 0, runningCosts: 0 }),
    };

    expect(selectShellState(createTestGameState(), ui).dayEndNotice).toBe(
      "Day 1 closed. Fares +$0 · running costs −$0",
    );
  });

  it("is null while no notice is armed", () => {
    expect(
      selectShellState(createTestGameState(), createUiState()).dayEndNotice,
    ).toBeNull();
  });
});

describe("route selectors", () => {
  function routePreview(waypointIds: string[]): RoutePreviewResponse {
    return {
      generation: 1,
      legs: waypointIds.map((id, index) => ({
        fromWaypointId: id,
        toWaypointId: waypointIds[(index + 1) % waypointIds.length],
        direction: "loop",
        kind: "service",
        status: "connected",
        currentPath: null,
        lastValidPath: null,
        estimatedSeconds: 1,
        failureReason: null,
      })),
      totalTravelSeconds: waypointIds.length,
      turnSummary: {
        straight: 0,
        rightTurn: 0,
        leftTurn: 0,
        uTurn: 0,
        roundaboutEntry: 0,
      },
      missingWaypointIds: [],
      warnings: [],
      rejection: null,
      initialFleet: null,
    };
  }

  function busDraft(waypointIds: string[], preview = false) {
    return {
      ...createDraft("bus", 1),
      waypointIds,
      generation: 1,
      previewPending: false,
      preview: preview ? routePreview(waypointIds) : null,
    };
  }

  function twoStops() {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(8, 7, 15));
    state = addTestBusStop(state, { x: 7, y: 8 });
    state = addTestBusStop(state, { x: 15, y: 8 });
    return state;
  }

  function twoStations() {
    let state = createTestGameState();
    state = withTracks(state, pointsOnRow(2, 7, 15));
    state = addTestMetroStation(state, { x: 7, y: 2 });
    state = addTestMetroStation(state, { x: 15, y: 2 });
    return state;
  }

  function failedLeg(
    fromWaypointId: string,
    toWaypointId: string,
    status: RouteLegPath["status"],
    failureReason: RouteLegPath["failureReason"],
    kind: RouteLegPath["kind"] = "service",
  ): RouteLegPath {
    return {
      fromWaypointId,
      toWaypointId,
      direction: "loop",
      kind,
      status,
      currentPath: null,
      lastValidPath: null,
      estimatedSeconds: null,
      failureReason,
    };
  }

  it.each([
    {
      reason: "oneWayNoReturn" as const,
      pattern: "loop" as const,
      legKind: "service" as const,
      isLoopClosing: true,
      guidance:
        "One-way streets block this leg. Add a turnaround, a roundabout or a two-way road.",
    },
    {
      reason: "noRoadAccess" as const,
      pattern: "shuttle" as const,
      legKind: "service" as const,
      isLoopClosing: false,
      guidance: "Stop has no adjacent road.",
    },
    {
      reason: "networkDisconnected" as const,
      pattern: "loop" as const,
      legKind: "service" as const,
      isLoopClosing: true,
      guidance: "Loop can't close here; remove a stop or switch to Shuttle.",
    },
    {
      reason: "noLegalEntryHeading" as const,
      pattern: "shuttle" as const,
      legKind: "service" as const,
      isLoopClosing: false,
      guidance: "Road direction doesn't allow serving this stop here.",
    },
    {
      reason: "noLegalExitHeading" as const,
      pattern: "shuttle" as const,
      legKind: "service" as const,
      isLoopClosing: false,
      guidance: "Road direction doesn't allow serving this stop here.",
    },
    {
      reason: "noLegalTurnaround" as const,
      pattern: "shuttle" as const,
      legKind: "terminalReversal" as const,
      isLoopClosing: false,
      guidance: "No legal U-turn here; add a junction or roundabout.",
    },
  ] satisfies Array<{
    reason: LegFailureReason;
    pattern: "loop" | "shuttle";
    legKind: RouteLegPath["kind"];
    isLoopClosing: boolean;
    guidance: string;
  }>)(
    "projects $reason with endpoint labels, leg context, and guidance",
    (failure) => {
      const rows = selectRouteFailures(
        twoStops(),
        failure.pattern,
        ["stop-001", "stop-002"],
        [
          failedLeg(
            "stop-002",
            "stop-001",
            "networkDisconnected",
            failure.reason,
            failure.legKind,
          ),
        ],
      );

      expect(rows).toEqual([
        {
          legIndex: 0,
          fromWaypointId: "stop-002",
          toWaypointId: "stop-001",
          fromLabel: "Stop B",
          toLabel: "Stop A",
          reason: failure.reason,
          legKind: failure.legKind,
          isLoopClosing: failure.isLoopClosing,
          guidance: failure.guidance,
        },
      ]);
    },
  );

  it.each([
    {
      kind: "stop" as const,
      state: () => {
        const state = twoStops();
        return {
          ...state,
          transit: {
            ...state.transit,
            stops: state.transit.stops.map((stop) =>
              stop.id === "stop-002"
                ? { ...stop, status: "missing" as const }
                : stop,
            ),
          },
        };
      },
      waypointIds: ["stop-001", "stop-002"],
      fromWaypointId: "stop-001",
      toWaypointId: "stop-002",
      fromLabel: "Stop A",
      toLabel: "Missing Bus Stop",
    },
    {
      kind: "station" as const,
      state: () => {
        const state = twoStations();
        return {
          ...state,
          transit: {
            ...state.transit,
            stations: state.transit.stations.map((station) =>
              station.id === "station-002"
                ? { ...station, status: "missing" as const }
                : station,
            ),
          },
        };
      },
      waypointIds: ["station-001", "station-002"],
      fromWaypointId: "station-001",
      toWaypointId: "station-002",
      fromLabel: "Station A",
      toLabel: "Missing Metro Station",
    },
  ])("projects missing $kind labels and missingNodeKind", (failure) => {
    const rows = selectRouteFailures(
      failure.state(),
      "loop",
      failure.waypointIds,
      [
        failedLeg(
          failure.fromWaypointId,
          failure.toWaypointId,
          "missingNode",
          null,
        ),
      ],
    );

    expect(rows).toEqual([
      {
        legIndex: 0,
        fromWaypointId: failure.fromWaypointId,
        toWaypointId: failure.toWaypointId,
        fromLabel: failure.fromLabel,
        toLabel: failure.toLabel,
        reason: "missingNode",
        legKind: "service",
        isLoopClosing: false,
        guidance: "Restore the missing node at its former location.",
        missingNodeKind: failure.kind,
      },
    ]);
  });

  it("returns null draft when not drafting", () => {
    const shell = selectShellState(createTestGameState(), createUiState());
    expect(shell.routeDraft).toBe(null);
  });

  it("derives a bus editor with waypoint labels and a Save gate", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: ["stop-001"],
      },
    };
    const shell = selectShellState(state, ui);
    expect(shell.routeDraft?.mode).toBe("bus");
    expect(shell.routeDraft?.waypoints).toEqual([
      {
        id: "stop-001",
        index: 0,
        label: "Stop A",
        status: "present",
        selected: false,
      },
    ]);
    expect(shell.routeDraft?.canSave).toBe(false);
    expect(shell.routeDraft?.previewMessage).toBe(
      "1 of 2 stops. Add one more stop and the route appears on the map.",
    );
  });

  it("derives route history controls and notices into the editor view", () => {
    const state = createTestGameState();
    const checkpoint = {
      waypointIds: ["stop-001"],
      pattern: "loop" as const,
      selectedIndex: null,
      interaction: "append" as const,
      mode: "bus" as const,
      source: { kind: "create" as const },
    };
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: createDraft("bus", 1),
      routeDraftHistory: {
        past: [checkpoint],
        future: [checkpoint],
      },
      routeDraftNotice: {
        kind: "alreadyOnRoute" as const,
        waypointId: "stop-001",
      },
    };

    expect(selectShellState(state, ui).routeDraft).toMatchObject({
      canUndo: true,
      canRedo: true,
      notice: { kind: "alreadyOnRoute", waypointId: "stop-001" },
    });
  });

  it("enables Save at two connected stops", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: busDraft(["stop-001", "stop-002"], true),
    };
    expect(selectShellState(state, ui).routeDraft?.canSave).toBe(true);
  });

  it("titles the dock header truthfully from the draft source", () => {
    const state = twoStops();
    const withDraft = (mode: "bus" | "metro") => ({
      ...createUiState(),
      activeTool:
        mode === "bus" ? ("busRoute" as const) : ("metroLine" as const),
      routeDraft: {
        ...busDraft(["stop-001"]),
        mode,
      },
    });
    expect(selectShellState(state, withDraft("bus")).routeDraft).toMatchObject({
      title: "New bus line",
      name: null,
    });
    expect(
      selectShellState(state, withDraft("metro")).routeDraft,
    ).toMatchObject({
      title: "New metro line",
      name: null,
    });

    const edited = selectShellState(
      addTestBusRoute(state, ["stop-001", "stop-002"]),
      {
        ...createUiState(),
        activeTool: "busRoute" as const,
        routeDraft: editDraft(
          {
            routeId: "route-001",
            expectedRevision: 0,
            mode: "bus",
            pattern: "loop",
            waypointIds: ["stop-001"],
          },
          1,
        ),
      },
    ).routeDraft;
    expect(edited).toMatchObject({
      title: "Edit Bus 1",
      name: "Bus 1",
    });
    expect(edited?.color).toBeTruthy();
  });

  it("keeps the selector Save gate in parity with the shared predicate", () => {
    const state = twoStops();
    const routeDraft = busDraft(["stop-001", "stop-002"], true);
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft,
    };

    expect(selectShellState(state, ui).routeDraft?.canSave).toBe(
      canSaveRouteDraft(routeDraft),
    );
  });

  it("allows Save for a free Metro creation", () => {
    const state = { ...twoStations(), budget: 1_000 };
    const ui = {
      ...createUiState(),
      activeTool: "metroLine" as const,
      routeDraft: {
        ...createDraft("metro", 1),
        waypointIds: ["station-001", "station-002"],
        generation: 1,
        previewPending: false,
        preview: {
          ...routePreview(["station-001", "station-002"]),
        },
      },
    };
    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.canSave).toBe(true);
    expect(draft?.previewMessage).toBe("Connected");
  });

  it("returns the exact missing amount below the quoted fleet price", () => {
    expect(budgetShortfall("standard", 15_999, 16_000)).toBe(1);
    // Zero-valued quote at a negative budget is still short by 1; this is
    // distinct from the literal-"free" bypass in BuildPanel.
    expect(budgetShortfall("standard", -1, 0)).toBe(1);
  });

  it("returns zero for affordable and exactly-priced Standard budgets", () => {
    expect(budgetShortfall("standard", 16_000, 16_000)).toBe(0);
    expect(budgetShortfall("standard", 20_000, 16_000)).toBe(0);
    expect(budgetShortfall("standard", 0, 0)).toBe(0);
  });

  it("never flags Creative nominal prices", () => {
    expect(budgetShortfall("creative", 0, 16_000)).toBe(0);
  });

  it("projects the quoted initial fleet into new-draft editor views", () => {
    const state = { ...twoStops(), budget: 12_000 };
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...busDraft(["stop-001", "stop-002"], true),
        preview: {
          ...routePreview(["stop-001", "stop-002"]),
          initialFleet: {
            vehicles: 2,
            targetHeadwaySeconds: 600,
            cost: 16_000,
            estimatedDailyOperatingCost: 800,
          },
        },
      },
    };

    expect(selectShellState(state, ui).routeDraft?.initialFleet).toEqual({
      vehicles: 2,
      targetHeadwaySeconds: 600,
      cost: 16_000,
      estimatedDailyOperatingCost: 800,
      shortfall: {
        vehicleCount: 2,
        vehicleNoun: "buses",
        totalLabel: "$16,000",
        balanceLabel: "$12,000",
      },
      costLabel: "$16,000",
      runningCostLabel: "$0/day",
      qualifierLabel:
        "Estimate from the current quote — actual fleet and cost depend on your budget when you save and show on the line's card.",
    });
  });

  it("shows an affordable quote without a shortfall reason", () => {
    const state = { ...twoStops(), budget: 120_000 };
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...busDraft(["stop-001", "stop-002"], true),
        preview: {
          ...routePreview(["stop-001", "stop-002"]),
          initialFleet: {
            vehicles: 2,
            targetHeadwaySeconds: 600,
            cost: 16_000,
            estimatedDailyOperatingCost: 800,
          },
        },
      },
    };

    expect(selectShellState(state, ui).routeDraft?.initialFleet).toEqual({
      vehicles: 2,
      targetHeadwaySeconds: 600,
      cost: 16_000,
      estimatedDailyOperatingCost: 800,
      shortfall: null,
      costLabel: "$16,000",
      runningCostLabel: "$800/day",
      qualifierLabel:
        "Estimate from the current quote — actual fleet and cost depend on your budget when you save and show on the line's card.",
    });
  });

  it("hides the initial-fleet view from edits and stale previews", () => {
    const state = { ...twoStops(), budget: 12_000 };
    const quotedPreview = {
      ...routePreview(["stop-001", "stop-002"]),
      initialFleet: {
        vehicles: 2,
        targetHeadwaySeconds: 600,
        cost: 16_000,
        estimatedDailyOperatingCost: 800,
      },
    };

    const editUi = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...editDraft(
          {
            routeId: "route-001",
            expectedRevision: 0,
            mode: "bus",
            pattern: "loop",
            waypointIds: ["stop-001", "stop-002"],
          },
          1,
        ),
        generation: 1,
        preview: quotedPreview,
      },
    };
    expect(selectShellState(state, editUi).routeDraft?.initialFleet).toBeNull();

    const staleUi = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...busDraft(["stop-001", "stop-002"], true),
        generation: 2,
        preview: quotedPreview,
      },
    };
    expect(
      selectShellState(state, staleUi).routeDraft?.initialFleet,
    ).toBeNull();
  });

  it("offers Reload after a stale edit rejection", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...editDraft(
          {
            routeId: "route-001",
            expectedRevision: 0,
            mode: "bus",
            pattern: "loop",
            waypointIds: ["stop-001", "stop-002"],
          },
          1,
        ),
        generation: 1,
        previewPending: false,
        preview: routePreview(["stop-001", "stop-002"]),
      },
    };

    const draft = selectShellState(state, ui, {
      code: "routeChangedWhileEditing",
      context: { routeId: "route-001", affectedRouteIds: ["route-001"] },
    }).routeDraft;

    expect(draft).toMatchObject({
      canReload: true,
      canSave: false,
      previewStatus: "rejected",
      previewMessage:
        "This route changed while you were editing it. Reload the saved route.",
    });
  });

  it("does not apply another route's stale rejection to the active editor", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...editDraft(
          {
            routeId: "route-001",
            expectedRevision: 0,
            mode: "bus",
            pattern: "loop",
            waypointIds: ["stop-001", "stop-002"],
          },
          1,
        ),
        generation: 1,
        previewPending: false,
        preview: routePreview(["stop-001", "stop-002"]),
      },
    };

    expect(
      selectShellState(state, ui, {
        code: "routeChangedWhileEditing",
        context: {
          routeId: "route-999",
          affectedRouteIds: ["route-999"],
        },
      }).routeDraft,
    ).toMatchObject({
      canReload: false,
      canSave: true,
      previewStatus: "connected",
      previewMessage: "Connected",
    });
  });

  it("builds an edit view that retains missing-node labels and names rejected endpoints", () => {
    let state = twoStops();
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        stops: state.transit.stops.map((node) =>
          node.id === "stop-002"
            ? { ...node, status: "missing" as const }
            : node,
        ),
      },
    };
    const preview = routePreview(["stop-001", "stop-002"]);
    preview.legs[0] = {
      ...preview.legs[0],
      status: "missingNode",
      currentPath: null,
    };
    preview.missingWaypointIds = ["stop-002"];
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...editDraft(
          {
            routeId: "route-001",
            expectedRevision: 0,
            mode: "bus",
            pattern: "loop",
            waypointIds: ["stop-001", "stop-002"],
          },
          1,
        ),
        previewPending: false,
        preview,
      },
    };

    const editor = selectShellState(state, ui).routeDraft;
    expect(editor).toMatchObject({
      source: "edit",
      title: "Edit Bus 1",
      name: "Bus 1",
      previewStatus: "broken",
    });
    expect(editor?.waypoints[1]).toMatchObject({
      id: "stop-002",
      status: "missing",
      label: "Missing Bus Stop",
    });
    expect(editor?.previewMessage).toContain("Stop A");
    expect(editor?.previewMessage).toContain("Missing Bus Stop");
    expect(editor?.failures).toMatchObject([
      {
        legIndex: 0,
        reason: "missingNode",
        legKind: "service",
        isLoopClosing: false,
        guidance: "Restore the missing node at its former location.",
      },
    ]);
  });

  it("projects normalized loop-closing failures into draft and persisted views", () => {
    let state = twoStops();
    const preview = routePreview(["stop-001", "stop-002"]);
    preview.legs[1] = {
      ...preview.legs[1],
      status: "networkDisconnected",
      failureReason: undefined as unknown as null,
      currentPath: null,
    };
    const normalizedPreview = normalizeRoutePreviewResponse(preview);
    const draft = selectShellState(state, {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...busDraft(["stop-001", "stop-002"]),
        preview: normalizedPreview,
      },
    }).routeDraft;

    expect(draft?.failures).toMatchObject([
      {
        legIndex: 1,
        fromWaypointId: "stop-002",
        toWaypointId: "stop-001",
        fromLabel: "Stop B",
        toLabel: "Stop A",
        reason: "networkDisconnected",
        legKind: "service",
        isLoopClosing: true,
        guidance: routeFailureGuidance("networkDisconnected", {
          isLoopClosing: true,
          legKind: "service",
        }),
      },
    ]);

    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          pathBroken: true,
          legs: route.legs.map((leg, index) =>
            index === 1
              ? {
                  ...leg,
                  status: "networkDisconnected" as const,
                  currentPath: null,
                  failureReason: null,
                }
              : leg,
          ),
        })),
      },
    };

    const persisted = selectShellState(state, createUiState()).routes[0];
    expect(persisted.failures[0]).toMatchObject({
      legIndex: 1,
      reason: "networkDisconnected",
      legKind: "service",
      isLoopClosing: true,
      guidance: draft?.failures[0].guidance,
    });
  });

  it("keeps terminal reversal failures out of loop-closing guidance", () => {
    const state = twoStops();
    const preview = routePreview(["stop-001", "stop-002"]);
    preview.legs[1] = {
      ...preview.legs[1],
      kind: "terminalReversal",
      status: "networkDisconnected",
      failureReason: "noLegalTurnaround",
      currentPath: null,
    };
    const editor = selectShellState(state, {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...busDraft(["stop-001", "stop-002"]),
        pattern: "shuttle",
        preview,
      },
    }).routeDraft;

    expect(editor?.failures[0]).toMatchObject({
      reason: "noLegalTurnaround",
      legKind: "terminalReversal",
      isLoopClosing: false,
      guidance: "No legal U-turn here; add a junction or roundabout.",
    });
  });

  it("lists routes and metro lines with selection state", () => {
    let state = twoStops();
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = withTracks(state, pointsOnRow(0, 3, 9));
    state = addTestMetroStation(state, { x: 3, y: 0 });
    state = addTestMetroStation(state, { x: 9, y: 0 });
    state = addTestMetroLine(state, ["station-001", "station-002"]);
    const ui = { ...createUiState(), selectedRouteId: "route-001" };
    const shell = selectShellState(state, ui);
    expect(shell.routes).toEqual([
      {
        id: "route-001",
        name: "Bus 1",
        color: "#e04f39",
        mode: "bus",
        pattern: "loop",
        stopCount: 2,
        active: true,
        selected: true,
        status: { primary: "noFleet", pausedAfterRepair: false },
        service: {
          targetHeadwaySeconds: null,
          ...createTestServiceMetrics(),
          roundTripSeconds: null,
          shortfall: null,
          nextVehicleCostLabel: null,
          dailyOperatingCostLabel: "$0/day",
          estimatedDeploymentCostLabel: "—",
          estimatedDailyOperatingCostLabel: null,
          retireRefundLabel: "no refund",
        },
        waitLocations: [],
        failures: [],
      },
      {
        id: "metro-001",
        name: "Metro 1",
        color: "#2867b2",
        mode: "metro",
        pattern: "loop",
        stopCount: 2,
        active: true,
        selected: false,
        status: { primary: "noFleet", pausedAfterRepair: false },
        service: {
          targetHeadwaySeconds: null,
          ...createTestServiceMetrics(),
          roundTripSeconds: null,
          shortfall: null,
          nextVehicleCostLabel: null,
          dailyOperatingCostLabel: "$0/day",
          estimatedDeploymentCostLabel: "—",
          estimatedDailyOperatingCostLabel: null,
          retireRefundLabel: "no refund",
        },
        waitLocations: [],
        failures: [],
      },
    ]);
  });

  it("aggregates actual daily costs without including hypothetical estimates", () => {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(8, 7, 15));
    state = addTestBusStop(state, { x: 7, y: 8 });
    state = addTestBusStop(state, { x: 15, y: 8 });
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = withTracks(state, pointsOnRow(0, 3, 9));
    state = addTestMetroStation(state, { x: 3, y: 0 });
    state = addTestMetroStation(state, { x: 9, y: 0 });
    state = addTestMetroLine(state, ["station-001", "station-002"]);
    state = assignTestVehicle(state, "bus", "route-002");
    state = assignTestVehicle(state, "metro", "metro-001");
    state = {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) =>
          route.id === "route-001"
            ? {
                ...route,
                id: "setup",
                serviceMetrics: createTestServiceMetrics({
                  requiredFleet: 1,
                  estimatedDailyOperatingCost: 1_200,
                }),
              }
            : {
                ...route,
                serviceMetrics: createTestServiceMetrics({
                  assignedFleet: 1,
                  requiredFleet: 1,
                  dailyOperatingCost: 400,
                  nominalHeadwaySeconds: 600,
                }),
              },
        ),
        metroLines: state.transit.metroLines.map((line) => ({
          ...line,
          serviceMetrics: createTestServiceMetrics({
            assignedFleet: 1,
            requiredFleet: 1,
            dailyOperatingCost: 2_500,
            nominalHeadwaySeconds: 600,
          }),
        })),
      },
    };

    const shell = selectShellState(state, createUiState());

    expect(shell.topbar.money).toMatchObject({
      kind: "standard",
      netLabel: "Daily cost $2,900",
    });
    expect(
      shell.routes.find((route) => route.id === "setup")?.service,
    ).toMatchObject({
      dailyOperatingCost: 0,
      estimatedDailyOperatingCost: 1_200,
    });
    expect(
      shell.routes.find((route) => route.id === "route-002")?.service,
    ).toMatchObject({
      dailyOperatingCost: 400,
    });
  });

  function busRouteWithMetrics(
    metrics: ServiceMetrics | null,
    targetHeadwaySeconds: number | null = null,
  ) {
    let state = twoStops();
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    return {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          targetHeadwaySeconds,
          serviceMetrics: metrics,
        })),
      },
    };
  }

  it("flags an active connected bus with zero assigned fleet as noFleet", () => {
    const state = busRouteWithMetrics(null);
    expect(selectShellState(state, createUiState()).routes[0]).toMatchObject({
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: {
        targetHeadwaySeconds: null,
        ...createTestServiceMetrics(),
        roundTripSeconds: null,
      },
    });
  });

  it("states the structured deploy shortfall on a noFleet card the Standard budget cannot cover", () => {
    const state = {
      ...busRouteWithMetrics(
        createTestServiceMetrics({
          requiredFleet: 1,
          estimatedDeploymentCost: 16_000,
        }),
      ),
      budget: 15_999,
    };
    expect(
      selectShellState(state, createUiState()).routes[0]?.service,
    ).toMatchObject({
      shortfall: {
        vehicleCount: 1,
        vehicleNoun: "bus",
        totalLabel: "$16,000",
        balanceLabel: "$15,999",
      },
    });
  });

  it("omits the deploy shortfall when the Standard budget covers the estimate", () => {
    const state = {
      ...busRouteWithMetrics(
        createTestServiceMetrics({
          requiredFleet: 1,
          estimatedDeploymentCost: 16_000,
        }),
      ),
      budget: 16_000,
    };
    expect(
      selectShellState(state, createUiState()).routes[0]?.service.shortfall,
    ).toBeNull();
  });

  it("never states a deploy shortfall in Creative mode", () => {
    const base = busRouteWithMetrics(
      createTestServiceMetrics({
        requiredFleet: 1,
        estimatedDeploymentCost: 16_000,
      }),
    );
    const creative = {
      ...base,
      budget: 0,
      rules: { ...base.rules, economyPreset: "creative" as const },
    };
    expect(
      selectShellState(creative, createUiState()).routes[0]?.service.shortfall,
    ).toBeNull();
  });

  it("keeps the deploy shortfall off cards without a Deploy affordance", () => {
    // A paused zero-fleet card renders no Deploy button, so no shortfall line.
    const base = busRouteWithMetrics(
      createTestServiceMetrics({
        requiredFleet: 1,
        estimatedDeploymentCost: 16_000,
      }),
    );
    const paused = {
      ...base,
      budget: 0,
      transit: {
        ...base.transit,
        routes: base.transit.routes.map((route) => ({
          ...route,
          active: false,
        })),
      },
    };
    expect(
      selectShellState(paused, createUiState()).routes[0]?.service.shortfall,
    ).toBeNull();
  });

  it("quotes the whole metro fleet and the real balance when Standard budget is negative", () => {
    // Whole-fleet wiring end to end: Rust's requiredFleet (3) pairs with the
    // whole-fleet estimatedDeploymentCost ($150,000) — never a per-vehicle
    // price — and a debt balance renders verbatim like the topbar's
    // formatBudget output instead of clamping to $0.
    let state = twoStations();
    state = addTestMetroLine(state, ["station-001", "station-002"]);
    state = {
      ...state,
      budget: -2_500,
      transit: {
        ...state.transit,
        metroLines: state.transit.metroLines.map((line) => ({
          ...line,
          targetHeadwaySeconds: 300,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            requiredFleet: 3,
            estimatedDeploymentCost: 150_000,
          }),
        })),
      },
    };

    expect(selectShellState(state, createUiState()).routes[0]).toMatchObject({
      mode: "metro",
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: {
        shortfall: {
          vehicleCount: 3,
          vehicleNoun: "trains",
          totalLabel: "$150,000",
          balanceLabel: "$-2,500",
        },
      },
    });
  });

  it("uses route vehicle IDs for fleet lifecycle when service metrics are unavailable", () => {
    let state = busRouteWithMetrics(null);
    state = assignTestVehicle(state, "bus", "route-001");

    expect(selectShellState(state, createUiState()).routes[0]).toMatchObject({
      status: { primary: "running", pausedAfterRepair: false },
      service: {
        assignedFleet: 1,
        roundTripSeconds: null,
        requiredFleet: null,
        estimatedDeploymentCost: null,
        nextVehicleCost: null,
        nominalHeadwaySeconds: null,
        waitingAtRiskCount: 0,
        longestWaitSeconds: null,

        canRetireVehicle: false,
      },
    });
  });

  it("keeps noFleet below paused and broken in status precedence", () => {
    const base = busRouteWithMetrics(null);
    const paused = {
      ...base,
      transit: {
        ...base.transit,
        routes: base.transit.routes.map((route) => ({
          ...route,
          active: false,
        })),
      },
    };
    expect(selectShellState(paused, createUiState()).routes[0]).toMatchObject({
      status: { primary: "paused", pausedAfterRepair: false },
    });

    const broken = {
      ...base,
      transit: {
        ...base.transit,
        routes: base.transit.routes.map((route) => ({
          ...route,
          pathBroken: true,
        })),
      },
    };
    expect(selectShellState(broken, createUiState()).routes[0]).toMatchObject({
      status: { primary: "broken", pausedAfterRepair: false },
    });
  });

  it("forwards canRetireVehicle true from service metrics without deriving from vehicle IDs", () => {
    let state = busRouteWithMetrics(
      createTestServiceMetrics({
        assignedFleet: 2,
        requiredFleet: 2,
        nominalHeadwaySeconds: 300,
        canRetireVehicle: true,
      }),
    );
    state = assignTestVehicle(state, "bus", "route-001");

    expect(
      selectShellState(state, createUiState()).routes[0]?.service,
    ).toMatchObject({
      assignedFleet: 1,
      canRetireVehicle: true,
    });
  });

  it("forwards canRetireVehicle false from service metrics even with multiple vehicles", () => {
    let state = busRouteWithMetrics(
      createTestServiceMetrics({
        assignedFleet: 2,
        requiredFleet: 2,
        nominalHeadwaySeconds: 300,
      }),
    );
    state = assignTestVehicle(state, "bus", "route-001");
    state = assignTestVehicle(state, "bus", "route-001");

    expect(
      selectShellState(state, createUiState()).routes[0]?.service,
    ).toMatchObject({
      assignedFleet: 2,
      canRetireVehicle: false,
    });
  });

  it("forwards the Rust rider wait from service metrics unchanged", () => {
    let state = busRouteWithMetrics(
      createTestServiceMetrics({
        assignedFleet: 2,
        requiredFleet: 2,
        nominalHeadwaySeconds: 300,
        riderWaitSeconds: 22.75,
      }),
    );
    state = assignTestVehicle(state, "bus", "route-001");

    expect(
      selectShellState(state, createUiState()).routes[0]?.service,
    ).toMatchObject({
      riderWaitSeconds: 22.75,
    });
  });

  it("defaults canRetireVehicle to false when service metrics are unavailable", () => {
    const state = busRouteWithMetrics(null);

    expect(
      selectShellState(state, createUiState()).routes[0]?.service,
    ).toMatchObject({
      canRetireVehicle: false,
    });
  });

  it("exposes target headway and required fleet before deployment", () => {
    const state = busRouteWithMetrics(
      createTestServiceMetrics({
        requiredFleet: 2,
      }),
      300,
    );
    expect(selectShellState(state, createUiState()).routes[0]).toMatchObject({
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: {
        targetHeadwaySeconds: 300,
        ...createTestServiceMetrics({ requiredFleet: 2 }),
      },
    });
  });

  it("exposes nominal headway and assigned fleet after deployment", () => {
    let state = busRouteWithMetrics(
      createTestServiceMetrics({
        assignedFleet: 2,
        requiredFleet: 2,
        nominalHeadwaySeconds: 300,
      }),
      300,
    );
    state = assignTestVehicle(state, "bus", "route-001");
    state = assignTestVehicle(state, "bus", "route-001");
    expect(selectShellState(state, createUiState()).routes[0]).toMatchObject({
      status: { primary: "running", pausedAfterRepair: false },
      service: {
        targetHeadwaySeconds: 300,
        ...createTestServiceMetrics({
          assignedFleet: 2,
          requiredFleet: 2,
          nominalHeadwaySeconds: 300,
        }),
      },
    });
  });

  it("flags an active connected metro with zero assigned fleet as noFleet", () => {
    let state = twoStations();
    state = addTestMetroLine(state, ["station-001", "station-002"]);
    expect(selectShellState(state, createUiState()).routes[0]).toMatchObject({
      mode: "metro",
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: {
        targetHeadwaySeconds: null,
        ...createTestServiceMetrics(),
        roundTripSeconds: null,
      },
    });
  });

  it("passes Metro Rust service metrics through the generic service row", () => {
    let state = twoStations();
    state = addTestMetroLine(state, ["station-001", "station-002"]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        metroLines: state.transit.metroLines.map((line) => ({
          ...line,
          targetHeadwaySeconds: 300,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            requiredFleet: 3,
            estimatedDeploymentCost: 150_000,
          }),
        })),
      },
    };

    expect(selectShellState(state, createUiState()).routes[0]).toMatchObject({
      mode: "metro",
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: {
        targetHeadwaySeconds: 300,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 3,
          estimatedDeploymentCost: 150_000,
        }),
      },
    });
  });

  it("shows a Metro row running with Rust nominal headway after vehicles exist", () => {
    let state = twoStations();
    state = addTestMetroLine(state, ["station-001", "station-002"]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        metroLines: state.transit.metroLines.map((line) => ({
          ...line,
          targetHeadwaySeconds: 300,
          serviceMetrics: createTestServiceMetrics({
            roundTripSeconds: 900,
            assignedFleet: 2,
            requiredFleet: 3,
            estimatedDeploymentCost: 150_000,
            nominalHeadwaySeconds: 300,
          }),
        })),
      },
    };
    state = assignTestVehicle(state, "metro", "metro-001");
    state = assignTestVehicle(state, "metro", "metro-001");

    expect(selectShellState(state, createUiState()).routes[0]).toMatchObject({
      mode: "metro",
      status: { primary: "running", pausedAfterRepair: false },
      service: {
        targetHeadwaySeconds: 300,
        assignedFleet: 2,
        nominalHeadwaySeconds: 300,
        estimatedDeploymentCost: 150_000,
        dailyOperatingCost: 0,
        estimatedDailyOperatingCost: null,
        nextVehicleCost: null,
        waitingAtRiskCount: 0,
        longestWaitSeconds: null,
        canRetireVehicle: false,
      },
    });
  });

  it("displays supplied Rust service metrics verbatim even when leg timing disagrees", () => {
    // Deliberate disagreement fixture: cached leg timing (`estimatedSeconds`)
    // sums to 2s while Rust reports a 600s round trip. The row must show the
    // Rust-derived timing and required values — TypeScript must not recompute
    // path timing or derive the fleet from serviceMetrics.
    let state = twoStops();
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = assignTestVehicle(state, "bus", "route-001");
    state = {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) => ({
          ...route,
          targetHeadwaySeconds: 120,
          legs: route.legs.map((leg) => ({ ...leg, estimatedSeconds: 1 })),
          serviceMetrics: createTestServiceMetrics({
            assignedFleet: 1,
            requiredFleet: 5,
            nextVehicleCost: 42_000,
            nominalHeadwaySeconds: 600,
            waitingAtRiskCount: 2,
            longestWaitSeconds: 95,
          }),
        })),
      },
    };
    const service = selectShellState(state, createUiState()).routes[0].service;
    expect(service).toMatchObject({
      targetHeadwaySeconds: 120,
      roundTripSeconds: 600,
      assignedFleet: 1,
      requiredFleet: 5,
      estimatedDeploymentCost: null,
      dailyOperatingCost: 0,
      estimatedDailyOperatingCost: null,
      nextVehicleCost: 42_000,
      nominalHeadwaySeconds: 600,
      waitingAtRiskCount: 2,
      longestWaitSeconds: 95,

      canRetireVehicle: false,
    });
    expect(service.waitingAtRiskCount).toBe(2);
    expect(service.longestWaitSeconds).toBe(95);
  });

  it("pins route wait locations to the Rust-projected at-risk warning count", () => {
    let state = twoStops();
    state = addTestBusStop(state, { x: 11, y: 8 });
    state = addTestBusStop(state, { x: 19, y: 8 });
    state = addTestBusStop(state, { x: 23, y: 8 });
    state = addTestBusRoute(state, ["stop-001", "stop-003", "stop-002"]);
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        routes: state.transit.routes.map((route) =>
          route.id === "route-001"
            ? {
                ...route,
                serviceMetrics: createTestServiceMetrics({
                  assignedFleet: 1,
                  requiredFleet: 1,
                  nominalHeadwaySeconds: 600,
                  waitingAtRiskCount: 4,
                  longestWaitSeconds: 190,
                }),
              }
            : route,
        ),
      },
      // Frame rows deliberately scrambled against itinerary order; the two
      // stop-004/stop-005 rows are off-route and sort last by node ID.
      waitingLocations: [
        {
          lineId: "route-001",
          platformId: "stop-005-p0",
          waitingCount: 1,
          atRiskCount: 1,
          longestWaitSeconds: 60,
        },
        {
          lineId: "route-001",
          platformId: "stop-002-p0",
          waitingCount: 1,
          atRiskCount: 1,
          longestWaitSeconds: 120,
        },
        {
          lineId: "route-001",
          platformId: "stop-001-p0",
          waitingCount: 4,
          atRiskCount: 0,
          longestWaitSeconds: 40,
        },
        {
          lineId: "route-001",
          platformId: "stop-004-p0",
          waitingCount: 1,
          atRiskCount: 1,
          longestWaitSeconds: 95,
        },
        {
          lineId: "route-001",
          platformId: "stop-003-p0",
          waitingCount: 1,
          atRiskCount: 1,
          longestWaitSeconds: 190,
        },
        {
          lineId: "route-002",
          platformId: "stop-001-p0",
          waitingCount: 2,
          atRiskCount: 2,
          longestWaitSeconds: 60,
        },
      ],
    };

    const routes = selectShellState(state, createUiState()).routes;
    const [route, other] = routes;

    // The warning total stays the untouched Rust projection.
    expect(route.service.waitingAtRiskCount).toBe(4);
    expect(route.waitLocations).toEqual([
      {
        nodeId: "stop-003",
        nodeLabel: "Stop C",
        atRiskCount: 1,
        longestWaitSeconds: 190,
      },
      {
        nodeId: "stop-002",
        nodeLabel: "Stop B",
        atRiskCount: 1,
        longestWaitSeconds: 120,
      },
      {
        nodeId: "stop-004",
        nodeLabel: "Stop D",
        atRiskCount: 1,
        longestWaitSeconds: 95,
      },
      {
        nodeId: "stop-005",
        nodeLabel: "Stop E",
        atRiskCount: 1,
        longestWaitSeconds: 60,
      },
    ]);
    // Summed location at-risk counts equal the Rust-projected warning count.
    expect(
      route.waitLocations.reduce((total, row) => total + row.atRiskCount, 0),
    ).toBe(route.service.waitingAtRiskCount);

    // Unrelated line rows never leak across lines sharing a platform.
    expect(other.waitLocations).toEqual([
      {
        nodeId: "stop-001",
        nodeLabel: "Stop A",
        atRiskCount: 2,
        longestWaitSeconds: 60,
      },
    ]);
  });

  it("prioritizes Broken while preserving paused-after-repair state", () => {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(8, 7, 15));
    state = addTestBusStop(state, { x: 7, y: 8 });
    state = addTestBusStop(state, { x: 11, y: 8 });
    state = addTestBusStop(state, { x: 15, y: 8 });
    state = addTestBusRoute(state, ["stop-001", "stop-002", "stop-003"]);
    state = {
      ...state,
      transit: {
        ...state.transit,
        stops: state.transit.stops.map((stop) =>
          stop.id === "stop-003" ? { ...stop, status: "missing" } : stop,
        ),
        routes: state.transit.routes.map((route) => ({
          ...route,
          active: false,
          pathBroken: true,
          legs: route.legs.map((leg, legIndex) =>
            legIndex === 1
              ? { ...leg, status: "missingNode", currentPath: null }
              : leg,
          ),
        })),
      },
    };

    expect(selectShellState(state, createUiState()).routes[0]).toMatchObject({
      status: { primary: "broken", pausedAfterRepair: true },
      failures: [
        {
          legIndex: 1,
          fromWaypointId: "stop-002",
          toWaypointId: "stop-003",
          fromLabel: "Stop B",
          toLabel: "Missing Bus Stop",
          reason: "missingNode",
        },
      ],
    });
  });

  it("shows an incompatibleRouteNode click error before a stale host error", () => {
    // When a prior preview request failed (host error) and the user then
    // clicks an incompatible node, the click error must surface first so
    // the user gets feedback about the wrong click. The host error remains
    // in state (Save stays disabled) and resurfaces once the click error
    // is cleared.
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: busDraft(["stop-001", "stop-002"], true),
      routePreviewError: {
        code: "incompatibleRouteNode" as const,
        context: { nodeId: "station-001", affectedRouteIds: [] },
      },
      routePreviewHostError: "backend unreachable",
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("rejected");
    expect(draft?.previewMessage).toBe(
      "Choose a stop or station that matches this route.",
    );
    expect(draft?.canSave).toBe(false);
  });

  it("shows a missingRouteNode click error before a stale host error", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: busDraft(["stop-001", "stop-002"], true),
      routePreviewError: {
        code: "missingRouteNode" as const,
        context: { nodeId: "stop-999", affectedRouteIds: [] },
      },
      routePreviewHostError: "backend unreachable",
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("rejected");
    expect(draft?.previewMessage).toBe("That route node is missing.");
  });

  it("surfaces the host error once a transient click error is cleared", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: busDraft(["stop-001", "stop-002"], true),
      routePreviewError: null,
      routePreviewHostError: "backend unreachable",
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("rejected");
    expect(draft?.previewMessage).toBe("backend unreachable");
  });

  it("keeps surfacing a preview-level missingRouteNode rejection after a generation-stable selection clears the click error", () => {
    // Deferred-preview regression: Rust returns `missingRouteNode` during
    // validate_waypoints with an empty leg list. The runtime stores that
    // authoritative rejection in both `draft.preview.rejection` and
    // `routePreviewError`. A subsequent successful selection-only click is
    // generation-stable (no new preview request), so `applyUiTileClick` /
    // `commitRouteDraft` clear `routePreviewError` (the code is classified
    // transient), but `draft.preview.rejection` stays non-null. The selector
    // must derive the persistent failure from `draft.preview.rejection` —
    // not show "Add at least two waypoints" while Save is disabled.
    const state = twoStops();
    const previewRejection = {
      code: "missingRouteNode" as const,
      context: { nodeId: "stop-999", affectedRouteIds: [] },
    };
    const previewWithRejection: RoutePreviewResponse = {
      generation: 1,
      legs: [],
      totalTravelSeconds: 0,
      turnSummary: {
        straight: 0,
        rightTurn: 0,
        leftTurn: 0,
        uTurn: 0,
        roundaboutEntry: 0,
      },
      missingWaypointIds: ["stop-999"],
      warnings: [],
      rejection: previewRejection,
      initialFleet: null,
    };
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...busDraft(["stop-001", "stop-002"]),
        preview: previewWithRejection,
      },
      // The successful generation-stable selection cleared the click error;
      // the preview rejection lives on in `draft.preview.rejection`.
      routePreviewError: null,
      routePreviewHostError: null,
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("rejected");
    expect(draft?.previewMessage).not.toBe("Add at least two waypoints.");
    expect(draft?.canSave).toBe(false);
  });

  it("shows neutral zero-waypoint guidance before the first preview returns", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: busDraft([]),
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("empty");
    expect(draft?.previewMessage).toBe("Add at least two waypoints.");
    expect(draft?.canSave).toBe(false);
  });

  it("keeps neutral progress while an incomplete draft's preview is pending", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...busDraft(["stop-001"]),
        previewPending: true,
      },
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("empty");
    // D1: pending incomplete previews keep the stable one-stop guidance —
    // "Checking route…" is reserved for complete drafts.
    expect(draft?.previewMessage).toBe(
      "1 of 2 stops. Add one more stop and the route appears on the map.",
    );
    expect(draft?.canSave).toBe(false);
  });

  it("shows the interaction hint over guidance while an incomplete draft's preview is pending", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...busDraft(["stop-001"]),
        previewPending: true,
      },
      routePreviewError: {
        code: "invalidRouteDraftInteraction" as const,
        context: { operation: "removeWaypoint" as const, waypointIndex: null },
      },
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("empty");
    expect(draft?.previewMessage).toBe("Select a waypoint to remove.");
    expect(draft?.canSave).toBe(false);
  });

  it("classifies a settled TooFew one-stop preview as neutral progress, not a rejection", () => {
    // Rust deliberately rejects a one-stop draft with `tooFewRouteNodes` and
    // no legs; the runtime mirrors it into `routePreviewError` and stores it
    // in `draft.preview.rejection`. The incomplete draft is progress, so the
    // selector must classify it neutral with the one-more-stop guidance.
    const state = twoStops();
    const tooFew: RoutePreviewResponse = {
      ...routePreview([]),
      rejection: {
        code: "tooFewRouteNodes" as const,
        context: { affectedRouteIds: [] },
      },
    };
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: { ...busDraft(["stop-001"]), preview: tooFew },
      routePreviewError: {
        code: "tooFewRouteNodes" as const,
        context: { affectedRouteIds: [] },
      },
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("empty");
    expect(draft?.previewMessage).toBe(
      "1 of 2 stops. Add one more stop and the route appears on the map.",
    );
    expect(draft?.canSave).toBe(false);
  });

  it("classifies a mirrored TooFew local error as neutral for a zero-stop draft", () => {
    const state = twoStops();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: busDraft([]),
      routePreviewError: {
        code: "tooFewRouteNodes" as const,
        context: { affectedRouteIds: [] },
      },
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("empty");
    expect(draft?.previewMessage).toBe("Add at least two waypoints.");
    expect(draft?.canSave).toBe(false);
  });

  it("uses station wording for an incomplete metro draft", () => {
    const state = twoStations();
    const ui = {
      ...createUiState(),
      activeTool: "metroLine" as const,
      routeDraft: {
        ...createDraft("metro", 1),
        waypointIds: ["station-001"],
        generation: 1,
        previewPending: false,
        preview: null,
      },
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("empty");
    expect(draft?.previewMessage).toBe(
      "1 of 2 stations. Add one more station and the route appears on the map.",
    );
    expect(draft?.canSave).toBe(false);
  });

  it("does not let the expected incomplete TooFew mask a persistent stale rejection", () => {
    const state = twoStops();
    const tooFew = {
      ...routePreview([]),
      rejection: {
        code: "tooFewRouteNodes" as const,
        context: { affectedRouteIds: [] },
      },
    };
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...editDraft(
          {
            routeId: "route-001",
            expectedRevision: 0,
            mode: "bus",
            pattern: "loop",
            waypointIds: ["stop-001"],
          },
          1,
        ),
        generation: 1,
        previewPending: false,
        preview: tooFew,
      },
      routePreviewError: {
        code: "routeChangedWhileEditing" as const,
        context: { routeId: "route-001", affectedRouteIds: ["route-001"] },
      },
    };

    const draft = selectShellState(state, ui).routeDraft;
    expect(draft?.previewStatus).toBe("rejected");
    expect(draft?.previewMessage).toBe(
      "Saved route changed. Reload the latest revision.",
    );
    expect(draft?.canSave).toBe(false);
    expect(draft?.canReload).toBe(true);
  });

  it("keeps Creative quotes nominal while every presentation label is null", () => {
    const base = {
      ...busRouteWithMetrics(
        createTestServiceMetrics({
          requiredFleet: 2,
          estimatedDeploymentCost: 16_000,
          estimatedDailyOperatingCost: 800,
          dailyOperatingCost: 0,
          nextVehicleCost: 8_000,
        }),
      ),
      budget: 0,
      rules: {
        ...twoStops().rules,
        economyPreset: "creative" as const,
      },
    };
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      routeDraft: {
        ...busDraft(["stop-001", "stop-002"], true),
        preview: {
          ...routePreview(["stop-001", "stop-002"]),
          initialFleet: {
            vehicles: 2,
            targetHeadwaySeconds: 600,
            cost: 16_000,
            estimatedDailyOperatingCost: 800,
          },
        },
      },
      roadMutationPreview: {
        generation: 3,
        changedTiles: [{ x: 9, y: 8 }],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 300,
        routeImpacts: [],
        warnings: [],
        rejection: null,
      },
    };

    const shell = selectShellState(base, ui);
    // Money card is the Creative free-building notice.
    expect(shell.topbar.money).toEqual({
      kind: "creative",
      label: "Creative",
      hint: "building is free",
    });
    // Route editor: numerics and gates intact, price labels null.
    expect(shell.routeDraft?.initialFleet).toEqual({
      vehicles: 2,
      targetHeadwaySeconds: 600,
      cost: 16_000,
      estimatedDailyOperatingCost: 800,
      shortfall: null,
      costLabel: null,
      runningCostLabel: null,
      qualifierLabel:
        "Estimate from the current quote — the actual fleet is chosen when you save and shows on the line's card.",
    });
    // Lines card: numerics and gates intact, labels null, no shortfall.
    expect(shell.routes[0]?.status.primary).toBe("noFleet");
    expect(shell.routes[0]?.service).toEqual({
      targetHeadwaySeconds: null,
      roundTripSeconds: 600,
      assignedFleet: 0,
      requiredFleet: 2,
      estimatedDeploymentCost: 16_000,
      dailyOperatingCost: 0,
      estimatedDailyOperatingCost: 800,
      nextVehicleCost: 8_000,
      nominalHeadwaySeconds: null,
      riderWaitSeconds: null,
      waitingAtRiskCount: 0,
      longestWaitSeconds: null,
      canRetireVehicle: false,
      shortfall: null,
      nextVehicleCostLabel: null,
      dailyOperatingCostLabel: null,
      estimatedDeploymentCostLabel: null,
      estimatedDailyOperatingCostLabel: null,
      retireRefundLabel: null,
    });
    // Road preview keeps its numeric cost; only the label goes null.
    expect(buildRoadMutationPreview(base, ui)).toMatchObject({
      cost: 300,
      costLabel: null,
    });
  });
});

describe("action feedback selector", () => {
  function roadPreview(
    overrides: Partial<RoadMutationPreviewResponse> = {},
  ): RoadMutationPreviewResponse {
    return {
      generation: 3,
      changedTiles: [{ x: 9, y: 8 }],
      skippedTiles: [],
      authoredTiles: [],
      generatedStructures: [],
      cost: 0,
      routeImpacts: [],
      warnings: [],
      rejection: null,
      ...overrides,
    };
  }

  it.each([
    [
      { code: "invalidHeadway" as const, context: {} },
      "Target interval must be at least 30 min (game clock).",
    ],
    [
      { code: "headwayNotSet" as const, context: {} },
      "Set a target interval before deploying a fleet.",
    ],
    [
      { code: "fleetAlreadyAssigned" as const, context: {} },
      "This route already has a fleet.",
    ],
    [
      { code: "vehiclesOccupied" as const, context: {} },
      "Every removable vehicle on this line has riders.",
    ],
  ])("maps bus service rejection %s to player copy", (rejection, message) => {
    const shell = selectShellState(
      createTestGameState(),
      createUiState(),
      rejection,
    );
    expect(shell.actionFeedback).toEqual({
      source: "rejection",
      tone: "error",
      message,
      details: [],
      dismissible: true,
      announce: true,
    });
  });

  it("keeps a global gameplay rejection in the action strip", () => {
    const state = createTestGameState();
    const rejection = {
      code: "insufficientBudget" as const,
      context: { requiredBudget: 1_200, availableBudget: 0 },
    };
    const outcomes = [
      {
        roadMutationPreviewError: "host timed out",
        roadMutationPreview: roadPreview({
          cost: 1_200,
          routeImpacts: [{ routeId: "route-001", kind: "rerouted" as const }],
          rejection: {
            code: "blockedTile" as const,
            context: { point: { x: 9, y: 8 } },
          },
        }),
      },
      {
        roadMutationPreviewError: null,
        roadMutationPreview: roadPreview({ cost: 1_200 }),
      },
    ];

    for (const outcome of outcomes) {
      const shell = selectShellState(
        state,
        {
          ...createUiState(),
          roadPreviewGeneration: 3,
          ...outcome,
        },
        rejection,
      );
      expect(shell.actionFeedback).toEqual({
        source: "rejection",
        tone: "error",
        message: "Needs $1,200; only $0 is available.",
        details: [],
        dismissible: true,
        announce: true,
      });
    }
  });

  it("keeps a current route Save rejection inside its reloadable editor", () => {
    const state = addTestBusStop(
      addTestBusStop(createTestGameState(), { x: 7, y: 7 }),
      { x: 11, y: 7 },
    );
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...editDraft(
          {
            routeId: "route-001",
            expectedRevision: 0,
            mode: "bus",
            pattern: "loop",
            waypointIds: ["stop-001", "stop-002"],
          },
          1,
        ),
        generation: 1,
        previewPending: false,
        preview: null,
      },
    };
    const shell = selectShellState(state, ui, {
      code: "routeChangedWhileEditing",
      context: { routeId: "route-001", affectedRouteIds: ["route-001"] },
    });

    expect(shell.routeDraft?.canReload).toBe(true);
    expect(shell.actionFeedback).toBeNull();
  });

  it("keeps a matching non-reloadable route-save rejection inside the editor", () => {
    const state = addTestBusStop(
      addTestBusStop(createTestGameState(), { x: 7, y: 7 }),
      { x: 11, y: 7 },
    );
    const rejection = {
      code: "routeRevisionExhausted" as const,
      context: { routeId: "route-001", actualRevision: 9 },
    };
    const ui = {
      ...createUiState(),
      routeDraft: {
        ...editDraft(
          {
            routeId: "route-001",
            expectedRevision: 0,
            mode: "bus",
            pattern: "loop",
            waypointIds: ["stop-001", "stop-002"],
          },
          1,
        ),
        generation: 1,
        previewPending: false,
        preview: null,
      },
      routePreviewError: rejection,
    };
    const shell = selectShellState(state, ui, rejection);

    expect(shell.routeDraft?.canReload).toBe(false);
    expect(shell.actionFeedback).toBeNull();
  });

  it("shows a road preview host error in the action strip", () => {
    const shell = selectShellState(createTestGameState(), {
      ...createUiState(),
      roadPreviewGeneration: 3,
      roadMutationPreviewError: "host timed out",
      roadMutationPreview: roadPreview({
        cost: 1_200,
        routeImpacts: [{ routeId: "route-001", kind: "rerouted" as const }],
        rejection: {
          code: "blockedTile" as const,
          context: { point: { x: 9, y: 8 } },
        },
      }),
    });

    expect(shell.actionFeedback).toEqual({
      source: "roadHostError",
      tone: "warning",
      message: "Road preview unavailable: host timed out",
      details: [],
      dismissible: false,
      announce: false,
    });
  });

  it("does not add preview-only hover feedback to the action strip", () => {
    const state = createTestGameState();
    expect(
      selectShellState(state, {
        ...createUiState(),
        roadPreviewGeneration: 3,
        roadMutationPreview: roadPreview({
          cost: 1_200,
          routeImpacts: [{ routeId: "route-001", kind: "rerouted" as const }],
          rejection: {
            code: "blockedTile" as const,
            context: { point: { x: 9, y: 8 } },
          },
        }),
      }).actionFeedback,
    ).toBeNull();
  });
});

describe("ShellCommandState and ShellCityState", () => {
  it("formats Rust frame clock and population rows", () => {
    const state = createTestGameState({
      day: 1,
      clockMinutes: 9 * 60 + 5,
      populationCount: 2,
    });

    const shell = selectShellState(state, createUiState());

    expect(shell.topbar.time).toBe("Day 2 09:05");
    expect(shell.topbar.population).toBe("2");
  });

  it("starts in Select with no command destination", () => {
    const state = createTestGameState();
    const ui = createUiState();
    const shell = selectShellState(state, ui);

    expect(shell.command).toMatchObject({
      activeDestination: null,
      activeModeEyebrow: "Active mode",
      activeModeLabel: "Select",
      buildToolActive: false,
      routeDraftActive: false,
      selectActive: true,
      demolishActive: false,
      lineCount: 0,
      activeOverlayLabel: null,
    });
    expect("brief" in shell).toBe(false);
    expect("hud" in shell).toBe(false);
  });

  it("derives Select and Demolish command labels and active overlays", () => {
    const state = createTestGameState();
    expect(
      selectShellState(state, {
        ...createUiState(),
        activeOverlay: "coverage",
      }).command,
    ).toMatchObject({
      activeModeEyebrow: "Active mode",
      activeModeLabel: "Select",
      activeOverlayLabel: "Coverage",
    });
    expect(
      selectShellState(state, {
        ...createUiState(),
        activeTool: "remove",
      }).command,
    ).toMatchObject({
      activeModeEyebrow: "Active mode",
      activeModeLabel: "Demolish",
      buildToolActive: false,
      demolishActive: true,
      selectActive: false,
    });
  });

  it("pins a route draft to Lines and counts bus plus metro lines", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "busRoute" as const,
      activeCommandDestination: "lines" as const,
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: ["stop-001"],
      },
    };
    expect(selectShellState(state, ui).command).toMatchObject({
      activeDestination: "lines",
      routeDraftActive: true,
    });
  });

  it("formats a zone placement as Painting plus the zone name", () => {
    const state = createTestGameState();
    const ui = {
      ...createUiState(),
      activeTool: "area" as const,
      selectedArea: "commercial" as const,
    };
    expect(selectShellState(state, ui).command).toMatchObject({
      activeModeEyebrow: "Painting",
      activeModeLabel: "Commercial zone",
      buildToolActive: true,
    });
  });

  it("formats building and tool placements with the Placing eyebrow", () => {
    const state = createTestGameState();

    const building = selectShellState(state, {
      ...createUiState(),
      selectedBuilding: "factory",
      buildingRotation: 90,
    }).command;
    expect(building).toMatchObject({
      activeModeEyebrow: "Placing",
      activeModeLabel: "Factory · 90°",
      buildToolActive: true,
    });

    const stop = selectShellState(state, {
      ...createUiState(),
      activeTool: "busStop",
    }).command;
    expect(stop).toMatchObject({
      activeModeEyebrow: "Placing",
      activeModeLabel: "Bus Stop",
      buildToolActive: true,
    });

    const road = selectShellState(state, {
      ...createUiState(),
      activeTool: "road",
      roadPreset: "oneWay",
    }).command;
    expect(road).toMatchObject({
      activeModeEyebrow: "Placing",
      activeModeLabel: "Road",
      buildToolActive: true,
    });
  });

  it("keeps line drafts on the Active mode eyebrow without lighting Build", () => {
    const state = createTestGameState();
    const command = selectShellState(state, {
      ...createUiState(),
      activeTool: "busRoute",
    }).command;
    expect(command).toMatchObject({
      activeModeEyebrow: "Active mode",
      activeModeLabel: "Bus line",
      buildToolActive: false,
    });
  });

  it("returns city summary values from the current sandbox snapshot", () => {
    const base = createTestGameState();
    const state = {
      ...base,
      rules: {
        ...base.rules,
        economyPreset: "creative" as const,
        sandbox: { ...base.rules.sandbox, templateId: "blankGrid" as const },
      },
      paused: true,
      metrics: { ...base.metrics, lateTrips: 4, unservedTrips: 2 },
    };
    expect(selectShellState(state, createUiState()).city).toMatchObject({
      title: "Creative Sandbox",
      template: "Blank Grid",
      simulation: "Paused",
      population: "0",
      lineCount: "0",
      networkSummary: "4 late · 2 unserved",
    });

    expect(selectShellState(state, createUiState()).topbar).toMatchObject({
      late: "4",
      unserved: "2",
      lateWarning: true,
      unservedWarning: true,
    });
    expect(selectShellState(state, createUiState()).topbar).not.toHaveProperty(
      "networkSummary",
    );
  });

  it("uses the chapter city mode in the city panel while sandbox labels stay unchanged", () => {
    const chapterState = createTestGameState({
      chapter: {
        id: "westEnd",
        goals: [
          { kind: "streets", met: false, value: 0, target: 3 },
          { kind: "residents", met: false, value: 0, target: 80 },
          { kind: "transitShare", met: false, value: 0, target: 50 },
        ],
        finished: false,
        growthWaitingForJobs: false,
      },
    });

    expect(selectShellState(chapterState, createUiState()).city.title).toBe(
      "Campaign city",
    );
    expect(
      selectShellState(createTestGameState(), createUiState()).city.title,
    ).toBe("Standard Sandbox");
  });
});

describe("selectShellState vacant zone", () => {
  function inspectAt(selectedId: string) {
    return {
      ...createUiState(),
      activeTool: "inspect" as const,
      selectedId,
    };
  }

  function runningBusState(): GameState {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(1, 2, 6));
    state = addTestBusStop(state, { x: 2, y: 1 });
    state = addTestBusStop(state, { x: 6, y: 1 });
    state = addTestBusRoute(
      state,
      state.transit.stops.map((s) => s.id),
    );
    return assignTestVehicle(state, "bus", state.transit.routes[0].id);
  }

  it("projects a zoned empty tile near a running stop into a proximity hint", () => {
    let state = runningBusState();
    state = withTestZone(state, { x: 4, y: 3 }, "residential");
    const routeColor = state.transit.routes[0].color;

    const inspector = selectShellState(state, inspectAt("4,3")).inspector;

    expect(inspector).toEqual({
      kind: "zone",
      zoneLabel: "Residential Zone",
      runningHint: {
        nodeKind: "stop",
        nodeLabel: "Stop A",
        routeName: "Bus 1",
        routeColor,
      },
      nearbyNodeKind: "busStop",
    });
  });

  it("reports a nearby node whose line is not running", () => {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(1, 2, 6));
    state = addTestBusStop(state, { x: 2, y: 1 });
    state = addTestBusStop(state, { x: 6, y: 1 });
    state = addTestBusRoute(
      state,
      state.transit.stops.map((s) => s.id),
    );
    state = withTestZone(state, { x: 4, y: 3 }, "commercial");

    const inspector = selectShellState(state, inspectAt("4,3")).inspector;

    expect(inspector).toEqual({
      kind: "zone",
      zoneLabel: "Commercial Zone",
      runningHint: null,
      nearbyNodeKind: "busStop",
    });
  });

  it("keeps the terminal kind when only a terminal is in reach", () => {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(1, 2, 6));
    state = addTestBusStop(state, { x: 2, y: 1 }, "busTerminal");
    state = withTestZone(state, { x: 4, y: 3 }, "residential");

    const inspector = selectShellState(state, inspectAt("4,3")).inspector;

    expect(inspector).toEqual({
      kind: "zone",
      zoneLabel: "Residential Zone",
      runningHint: null,
      nearbyNodeKind: "busTerminal",
    });
  });

  it("keeps the zone variant for zoned land far from every node", () => {
    let state = runningBusState();
    state = withTestZone(state, { x: 12, y: 8 }, "industrial");

    const inspector = selectShellState(state, inspectAt("12,8")).inspector;

    expect(inspector).toEqual({
      kind: "zone",
      zoneLabel: "Industrial Zone",
      runningHint: null,
      nearbyNodeKind: null,
    });
  });

  it("honours the bus-stop Chebyshev coverage radius", () => {
    let state = runningBusState();
    state = withTestZone(state, { x: 2, y: 3 }, "residential");
    const nearHint = selectShellState(state, inspectAt("2,3")).inspector;
    expect(nearHint).toMatchObject({
      kind: "zone",
      runningHint: { nodeKind: "stop" },
    });

    state = withTestZone(state, { x: 3, y: 4 }, "residential");
    const farHint = selectShellState(state, inspectAt("3,4")).inspector;
    expect(farHint).toMatchObject({ kind: "zone", runningHint: null });
  });

  it("honours the terminal and station coverage radii", () => {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(1, 2, 6));
    state = addTestBusStop(state, { x: 2, y: 1 }, "busTerminal");
    state = addTestBusStop(state, { x: 6, y: 1 });
    state = addTestBusRoute(
      state,
      state.transit.stops.map((s) => s.id),
    );
    state = assignTestVehicle(state, "bus", state.transit.routes[0].id);
    state = withTestZone(state, { x: 2, y: 5 }, "residential");
    expect(selectShellState(state, inspectAt("2,5")).inspector).toMatchObject({
      kind: "zone",
      runningHint: { nodeKind: "stop" },
    });

    state = withTestZone(state, { x: 2, y: 6 }, "residential");
    expect(selectShellState(state, inspectAt("2,6")).inspector).toMatchObject({
      kind: "zone",
      runningHint: null,
    });

    let metroState = createTestGameState();
    metroState = withTracks(metroState, pointsOnRow(2, 7, 22));
    metroState = addTestMetroStation(metroState, { x: 7, y: 2 });
    metroState = addTestMetroStation(metroState, { x: 22, y: 2 });
    metroState = addTestMetroLine(
      metroState,
      metroState.transit.stations.map((s) => s.id),
    );
    metroState = assignTestVehicle(
      metroState,
      "metro",
      metroState.transit.metroLines[0].id,
    );
    metroState = withTestZone(metroState, { x: 7, y: 6 }, "residential");
    expect(
      selectShellState(metroState, inspectAt("7,6")).inspector,
    ).toMatchObject({
      kind: "zone",
      runningHint: { nodeKind: "station", routeName: "Metro 1" },
    });

    metroState = withTestZone(metroState, { x: 7, y: 7 }, "residential");
    expect(
      selectShellState(metroState, inspectAt("7,7")).inspector,
    ).toMatchObject({ kind: "zone", runningHint: null });
  });

  it("keeps unzoned and occupied tiles without a zone inspector", () => {
    let state = runningBusState();
    state = withRoads(state, [{ x: 12, y: 8 }]);

    expect(selectShellState(state, inspectAt("12,9")).inspector).toBeNull();
    expect(selectShellState(state, inspectAt("12,8")).inspector).toBeNull();
  });

  it("skips the zone inspector on land growth cannot develop, but keeps it above track", () => {
    let state = runningBusState();
    // Civic and park land never grows in caelum-core; underground track no
    // longer blocks growth on zoned land.
    state = withTestZone(state, { x: 4, y: 3 }, "park");
    state = withTestZone(state, { x: 4, y: 4 }, "civic");
    state = withTracks(withTestZone(state, { x: 4, y: 5 }, "residential"), [
      { x: 4, y: 5 },
    ]);

    expect(selectShellState(state, inspectAt("4,3")).inspector).toBeNull();
    expect(selectShellState(state, inspectAt("4,4")).inspector).toBeNull();
    expect(selectShellState(state, inspectAt("4,5")).inspector).toMatchObject({
      kind: "zone",
      zoneLabel: "Residential Zone",
    });
  });

  it("prefers the building inspector on an occupied zoned tile", () => {
    let state = runningBusState();
    state = withTestZone(state, { x: 12, y: 8 }, "residential");
    state = placeTestBuilding(state, "smallHouse", { x: 12, y: 8 }, 0);

    const inspector = selectShellState(state, inspectAt("12,8")).inspector;

    expect(inspector?.kind).toBe("building");
  });
});

describe("selectShellState building transit coverage", () => {
  function inspectAt(selectedId: string) {
    return {
      ...createUiState(),
      activeTool: "inspect" as const,
      selectedId,
    };
  }

  function runningBusState(): GameState {
    let state = createTestGameState();
    state = withRoads(state, pointsOnRow(1, 2, 6));
    state = addTestBusStop(state, { x: 2, y: 1 });
    state = addTestBusStop(state, { x: 6, y: 1 });
    state = addTestBusRoute(
      state,
      state.transit.stops.map((s) => s.id),
    );
    return assignTestVehicle(state, "bus", state.transit.routes[0].id);
  }

  it("names the serving line and stop on a covered house", () => {
    let state = runningBusState();
    state = placeTestBuilding(state, "smallHouse", { x: 3, y: 2 }, 0);
    const building = state.buildings[0];
    state = { ...state, buildingOccupancy: [buildingRow(building.id, 4)] };
    const routeColor = state.transit.routes[0].color;

    const inspector = selectShellState(state, inspectAt("3,2")).inspector;

    expect(inspector).toEqual({
      kind: "building",
      buildingId: building.id,
      buildingLabel: "Small House",
      kindLabel: "Home",
      unitNoun: "residents",
      occupancy: 4,
      capacity: 4,
      runningHint: {
        nodeKind: "stop",
        nodeLabel: "Stop A",
        routeName: "Bus 1",
        routeColor,
      },
      nearbyNodeKind: "busStop",
      workPattern: null,
      currentDestinationDemand: null,
    });
  });

  it("covers a multi-tile building through any occupied tile", () => {
    let state = runningBusState();
    state = placeTestBuilding(state, "largeHouse", { x: 2, y: 3 }, 0);
    const building = state.buildings[0];
    state = { ...state, buildingOccupancy: [buildingRow(building.id, 2)] };

    // (2,4) sits outside every coverage square, but the footprint's y=3 row
    // still reaches the running stop — the hint must not depend on which
    // occupied tile was clicked.
    const inspector = selectShellState(state, inspectAt("2,4")).inspector;

    expect(inspector).toMatchObject({
      kind: "building",
      kindLabel: "Home",
      unitNoun: "residents",
      runningHint: {
        nodeKind: "stop",
        nodeLabel: "Stop A",
        routeName: "Bus 1",
      },
      nearbyNodeKind: "busStop",
    });
  });

  it("leaves a house outside coverage without a running hint", () => {
    let state = runningBusState();
    state = placeTestBuilding(state, "smallHouse", { x: 12, y: 8 }, 0);
    const building = state.buildings[0];
    state = { ...state, buildingOccupancy: [buildingRow(building.id, 1)] };

    const inspector = selectShellState(state, inspectAt("12,8")).inspector;

    expect(inspector).toMatchObject({
      kind: "building",
      kindLabel: "Home",
      unitNoun: "residents",
      occupancy: 1,
      capacity: 4,
      runningHint: null,
      nearbyNodeKind: null,
    });
  });
});

describe("selectShellState route list", () => {
  function listUi(selectedId: string | null = null) {
    return { ...createUiState(), selectedRouteId: selectedId };
  }

  it("projects the domain route pattern onto each Lines card", () => {
    let state = createTestGameState();
    state = addTestBusRoute(state, []);
    state = addTestMetroLine(state, []);
    state = {
      ...state,
      transit: {
        ...state.transit,
        metroLines: state.transit.metroLines.map((line) => ({
          ...line,
          pattern: "shuttle" as const,
        })),
      },
    };

    const shell = selectShellState(state, listUi());

    expect(shell.routes).toHaveLength(2);
    expect(shell.routes.find((route) => route.mode === "bus")?.pattern).toBe(
      "loop",
    );
    expect(shell.routes.find((route) => route.mode === "metro")?.pattern).toBe(
      "shuttle",
    );
  });
});
