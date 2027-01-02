import { describe, expect, it, vi } from "vitest";
import {
  samePoint,
  type GameMap,
  type GameplayRejection,
  type Point,
  type RoadDirection,
  type RoadPreset,
  type RouteLegPath,
  type Stop,
} from "../../src/domain/types";
import type {
  GameplayUpdateResult,
  GameBackend,
  GameIntent,
  RoadMutation,
  RoadMutationPreviewResponse,
  RoutePreviewResponse,
  RustMetroLine,
  RustRoute,
  RustGameSnapshot,
  SandboxResetError,
} from "../../src/runtime/backend/types";
import { createWasmBackend } from "../../src/runtime/backend/wasmBackend";
import { createGameRuntime } from "../../src/runtime/createGameRuntime";
import { selectMapTextOverlayItems } from "../../src/render/mapTextOverlay";
import { staleHeldRoadPreview } from "../../src/runtime/runtimeSelectors";
import type {
  CreateGameHost,
  GameHost,
  GameHostContext,
} from "../../src/runtime/createGameHost";
import {
  createFakeGameHost,
  createJsdomGameHost,
  lastFakeHost,
} from "../helpers/gameHost";
import {
  createMemoryCitySaveStore,
  createMemoryCitySaveStoreFailureControls,
} from "../../src/persistence/memoryCitySaveStore";
import type { CitySummary } from "../../src/persistence/citySaveStore";
import type {
  RuntimeController,
  RuntimeSnapshot,
} from "../../src/runtime/types";
import {
  createPresentationUpdate,
  createRustSnapshot,
  previewBackendStubs,
} from "../fixtures/rustSnapshot";
import {
  createTestGameState,
  createTestServiceMetrics,
} from "../helpers/gameState";
import { createDelayedCitySaveStore } from "./delayedCitySaveStore";
import { record, seed } from "../fixtures/citySave";

const TEST_REJECTION: GameplayRejection = {
  code: "blockedTile",
  context: { affectedRouteIds: [] },
};

type BackendSpy = GameBackend & {
  intents: GameIntent[];
  rejectNextDispatch(): void;
  noopNextDispatch(): void;
  setSnapshot(next: RustGameSnapshot): void;
  /** Test-only read of the mock engine's current durable snapshot. */
  snapshotInternal(): RustGameSnapshot;
};

type DeferredDispatchBackend = BackendSpy & {
  rejectNextDispatchWith(rejection: GameplayRejection): void;
  failNextDispatch(error: Error): void;
  resolveNext(): Promise<void>;
};

function fullRustSnapshot(
  overrides: Partial<RustGameSnapshot> = {},
): RustGameSnapshot {
  const initial = createTestGameState();
  return createRustSnapshot({
    map: initial.map,
    budget: initial.budget,
    ...overrides,
  });
}

function snapshotWithTwoStops(): RustGameSnapshot {
  return fullRustSnapshot({
    transit: {
      stops: [
        createStop("stop-001", { x: 14, y: 7 }),
        createStop("stop-002", { x: 14, y: 8 }),
      ],
      stations: [],
      routes: [],
      metroLines: [],
      vehicles: [],
    },
  });
}

function snapshotWithBusRoute(): RustGameSnapshot {
  return fullRustSnapshot({
    transit: {
      stops: [
        createStop("stop-001", { x: 14, y: 7 }),
        createStop("stop-002", { x: 14, y: 8 }),
      ],
      stations: [],
      routes: [
        {
          id: "route-001",
          name: "Bus 1",
          color: "#2563eb",
          stopIds: ["stop-001", "stop-002"],
          vehicleIds: [],
          active: true,
          pattern: "loop",
          revision: 0,
          legs: [],
          pathBroken: false,
          targetHeadwaySeconds: null,
        },
      ],
      metroLines: [],
      vehicles: [],
    },
  });
}

function snapshotWithMetroLine(): RustGameSnapshot {
  return fullRustSnapshot({
    transit: {
      stops: [],
      stations: [
        {
          id: "station-001",
          status: "present",
          position: { x: 14, y: 7 },
          platforms: [
            {
              id: "station-001-p0",
              label: "A",
              capacity: 300,
              routeIds: [],
            },
          ],
        },
        {
          id: "station-002",
          status: "present",
          position: { x: 14, y: 8 },
          platforms: [
            {
              id: "station-002-p0",
              label: "A",
              capacity: 300,
              routeIds: [],
            },
          ],
        },
      ],
      routes: [],
      metroLines: [
        {
          id: "metro-001",
          name: "Metro 1",
          color: "#2563eb",
          stationIds: ["station-001", "station-002"],
          vehicleIds: [],
          active: true,
          pattern: "loop",
          revision: 0,
          legs: [],
          pathBroken: false,
          targetHeadwaySeconds: null,
        },
      ],
      vehicles: [],
    },
  });
}

function snapshotWithColocatedStopAndStation(): RustGameSnapshot {
  return fullRustSnapshot({
    transit: {
      stops: [createStop("stop-001", { x: 7, y: 8 })],
      stations: [
        {
          id: "station-001",
          status: "present",
          position: { x: 7, y: 8 },
          platforms: [
            {
              id: "station-001-p0",
              label: "A",
              capacity: 300,
              routeIds: [],
            },
            {
              id: "station-001-p1",
              label: "B",
              capacity: 300,
              routeIds: [],
            },
          ],
        },
      ],
      routes: [],
      metroLines: [],
      vehicles: [],
    },
  });
}

function snapshotWithVehicle(): RustGameSnapshot {
  return fullRustSnapshot({
    transit: {
      stops: [
        createStop("stop-001", { x: 14, y: 7 }),
        createStop("stop-002", { x: 14, y: 8 }),
      ],
      stations: [],
      routes: [
        {
          id: "route-001",
          name: "Bus 1",
          color: "#2563eb",
          stopIds: ["stop-001", "stop-002"],
          vehicleIds: ["vehicle-001"],
          active: true,
          pattern: "loop",
          revision: 0,
          legs: [
            {
              fromWaypointId: "stop-001",
              toWaypointId: "stop-002",
              direction: "loop",
              kind: "service",
              status: "connected",
              currentPath: null,
              lastValidPath: null,
              estimatedSeconds: 1,
            },
            {
              fromWaypointId: "stop-002",
              toWaypointId: "stop-001",
              direction: "loop",
              kind: "service",
              status: "connected",
              currentPath: null,
              lastValidPath: null,
              estimatedSeconds: 1,
            },
          ],
          pathBroken: false,
          targetHeadwaySeconds: null,
        },
      ],
      metroLines: [],
      vehicles: [
        {
          id: "vehicle-001",
          mode: "bus",
          lineId: "route-001",
          capacity: 30,
          passengerIds: [],
          itineraryIndex: 0,
          pathStepIndex: 0,
          stepProgress: 0,
          stoodSeconds: 0,
          parkedPosition: null,
        },
      ],
    },
  });
}

function updateTile(
  map: GameMap,
  point: Point,
  update: (tile: GameMap["tiles"][number]) => GameMap["tiles"][number],
): GameMap {
  return {
    ...map,
    tiles: map.tiles.map((tile) =>
      samePoint(tile, point) ? update(tile) : tile,
    ),
  };
}

function roadDirectionForPreset(preset: RoadPreset): RoadDirection | undefined {
  return preset === "twoWay" ? undefined : "east";
}

function createStop(id: string, position: Point): Stop {
  return {
    id,
    kind: "busStop",
    status: "present",
    position,
    platforms: [
      {
        id: `${id}-p1`,
        label: "A",
        capacity: 30,
        routeIds: [],
      },
    ],
  };
}

function previewLeg(
  fromWaypointId: string,
  toWaypointId: string,
  status: "connected" | "networkDisconnected" = "connected",
) {
  return {
    fromWaypointId,
    toWaypointId,
    direction: "loop" as const,
    kind: "service" as const,
    status,
    currentPath: null,
    lastValidPath: null,
    estimatedSeconds: status === "connected" ? 1 : null,
    failureReason: null,
  };
}

function routePreview(
  generation: number,
  waypointIds: string[],
  status: "connected" | "networkDisconnected" = "connected",
): RoutePreviewResponse {
  return {
    generation,
    legs:
      waypointIds.length < 2
        ? []
        : waypointIds.map((id, index) =>
            previewLeg(
              id,
              waypointIds[(index + 1) % waypointIds.length],
              status,
            ),
          ),
    totalTravelSeconds: status === "connected" ? waypointIds.length : 0,
    turnSummary: {
      straight: 0,
      rightTurn: 0,
      leftTurn: 0,
      uTurn: 0,
      roundaboutEntry: 0,
    },
    missingWaypointIds: [],
    warnings: [],
    rejection:
      status === "connected"
        ? null
        : {
            code: "disconnectedLeg",
            context: { affectedRouteIds: [] },
          },
    initialFleet:
      status === "connected"
        ? {
            vehicles: 2,
            targetHeadwaySeconds: 600,
            cost: 16_000,
            estimatedDailyOperatingCost: 800,
          }
        : null,
  };
}

/** Rust rejects a draft with fewer than two waypoints before building legs. */
function tooFewRoutePreview(generation: number): RoutePreviewResponse {
  return {
    generation,
    legs: [],
    totalTravelSeconds: 0,
    turnSummary: {
      straight: 0,
      rightTurn: 0,
      leftTurn: 0,
      uTurn: 0,
      roundaboutEntry: 0,
    },
    missingWaypointIds: [],
    warnings: [],
    rejection: {
      code: "tooFewRouteNodes",
      context: { affectedRouteIds: [] },
    },
    initialFleet: null,
  };
}

function routeLegProjection(leg: RouteLegPath) {
  return {
    legKey: {
      fromWaypointId: leg.fromWaypointId,
      toWaypointId: leg.toWaypointId,
      direction: leg.direction,
      kind: leg.kind,
    },
    status: leg.status,
    failureReason: leg.failureReason,
    pathSteps: leg.currentPath?.steps ?? null,
    travelSeconds: leg.estimatedSeconds,
  };
}

function roadPreview(
  generation: number,
  point: Point,
): RoadMutationPreviewResponse {
  return {
    generation,
    changedTiles: [point],
    authoredTiles: [
      {
        point,
        oneWay: null,
        roadConnections: [],
        roadStructureId: null,
      },
    ],
    generatedStructures: [],
    cost: 100,
    skippedTiles: [],
    routeImpacts: [],
    warnings: [],
    rejection: null,
  };
}

function roundaboutPreview(
  generation: number,
  origin: Point,
  size: "compact2x2" | "standard3x3" = "compact2x2",
): RoadMutationPreviewResponse {
  const width = size === "compact2x2" ? 2 : 3;
  const footprint = Array.from({ length: width * width }, (_, index) => ({
    x: origin.x + (index % width),
    y: origin.y + Math.floor(index / width),
  }));
  return {
    generation,
    changedTiles: footprint,
    authoredTiles: [],
    generatedStructures: [
      {
        kind: "roundabout",
        id: "roundabout-preview",
        origin,
        size,
        footprint,
        ports: [],
      },
    ],
    cost: size === "compact2x2" ? 1_000 : 2_000,
    skippedTiles: [],
    routeImpacts: [],
    warnings: [],
    rejection: null,
  };
}

function reassignRouteToPlatform<
  T extends { id: string; platforms: Stop["platforms"] },
>(nodes: T[], nodeId: string, routeId: string, platformId: string): T[] {
  return nodes.map((node) => {
    if (node.id !== nodeId) {
      return node;
    }
    return {
      ...node,
      platforms: node.platforms.map((platform) => ({
        ...platform,
        routeIds:
          platform.id === platformId
            ? [...platform.routeIds, routeId]
            : platform.routeIds.filter((id) => id !== routeId),
      })),
    };
  });
}

function applyIntent(
  snapshot: RustGameSnapshot,
  intent: GameIntent,
): RustGameSnapshot {
  if (intent.type === "setPaused") {
    return { ...snapshot, paused: intent.paused };
  }
  if (intent.type === "setSpeed") {
    return { ...snapshot, speed: intent.speed };
  }
  if (intent.type === "layRoad") {
    return {
      ...snapshot,
      map: updateTile(snapshot.map, intent.point, (tile) => ({
        ...tile,
        kind: "road",
      })),
    };
  }
  if (intent.type === "cycleRoadDirection") {
    return {
      ...snapshot,
      map: updateTile(snapshot.map, intent.point, (tile) => ({
        ...tile,
        oneWay: tile.oneWay === undefined ? "north" : undefined,
      })),
    };
  }
  if (intent.type === "layRoadLine") {
    const oneWay = roadDirectionForPreset(intent.preset);
    return {
      ...snapshot,
      map: intent.points.reduce(
        (map, point) =>
          updateTile(map, point, (tile) => ({
            ...tile,
            kind: "road",
            oneWay,
          })),
        snapshot.map,
      ),
    };
  }
  if (intent.type === "layTrackLine") {
    return {
      ...snapshot,
      map: intent.points.reduce(
        (map, point) =>
          updateTile(map, point, (tile) => ({
            ...tile,
            hasTrack: true,
          })),
        snapshot.map,
      ),
    };
  }
  if (intent.type === "removeTrack") {
    return {
      ...snapshot,
      map: intent.points.reduce(
        (map, point) =>
          updateTile(map, point, (tile) => ({
            ...tile,
            hasTrack: false,
          })),
        snapshot.map,
      ),
    };
  }
  if (intent.type === "removeAtTiles") {
    return {
      ...snapshot,
      map: intent.points.reduce(
        (map, point) =>
          updateTile(map, point, (tile) => {
            const { oneWay: _oneWay, ...rest } = tile;
            return { ...rest, kind: "empty" };
          }),
        snapshot.map,
      ),
    };
  }
  if (intent.type === "paintAreaRectangle") {
    const minX = Math.min(intent.start.x, intent.end.x);
    const maxX = Math.max(intent.start.x, intent.end.x);
    const minY = Math.min(intent.start.y, intent.end.y);
    const maxY = Math.max(intent.start.y, intent.end.y);
    return {
      ...snapshot,
      map: {
        ...snapshot.map,
        tiles: snapshot.map.tiles.map((tile) =>
          tile.x >= minX && tile.x <= maxX && tile.y >= minY && tile.y <= maxY
            ? { ...tile, area: intent.area }
            : tile,
        ),
      },
    };
  }
  if (intent.type === "addBusStop") {
    const id = `stop-${(snapshot.transit.stops.length + 1)
      .toString()
      .padStart(3, "0")}`;
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        stops: [...snapshot.transit.stops, createStop(id, intent.point)],
      },
    };
  }
  if (intent.type === "placeBuilding") {
    return {
      ...snapshot,
      buildings: [
        ...snapshot.buildings,
        {
          id: `building-${(snapshot.buildings.length + 1)
            .toString()
            .padStart(3, "0")}`,
          type: intent.buildingType,
          origin: intent.origin,
          rotation: intent.rotation,
          occupiedTiles: [intent.origin],
          placedAt: 0,
        },
      ],
    };
  }
  if (intent.type === "createRoute" && intent.mode === "bus") {
    const id = `route-${(snapshot.transit.routes.length + 1)
      .toString()
      .padStart(3, "0")}`;
    const route: RustRoute = {
      id,
      name: `Bus ${snapshot.transit.routes.length + 1}`,
      color: "#2563eb",
      stopIds: intent.waypointIds,
      vehicleIds: [],
      active: true,
      pattern: intent.pattern,
      revision: 0,
      legs: [],
      pathBroken: false,
      targetHeadwaySeconds: null,
    };
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        routes: [...snapshot.transit.routes, route],
      },
    };
  }
  if (intent.type === "updateRoute") {
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        routes: snapshot.transit.routes.map((route) =>
          route.id === intent.routeId
            ? {
                ...route,
                stopIds: intent.waypointIds,
                pattern: intent.pattern,
                revision: route.revision + 1,
              }
            : route,
        ),
        metroLines: snapshot.transit.metroLines.map((line) =>
          line.id === intent.routeId
            ? {
                ...line,
                stationIds: intent.waypointIds,
                pattern: intent.pattern,
                revision: line.revision + 1,
              }
            : line,
        ),
      },
    };
  }
  if (intent.type === "renameRoute") {
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        routes: snapshot.transit.routes.map((route) =>
          route.id === intent.routeId ? { ...route, name: intent.name } : route,
        ),
      },
    };
  }
  if (intent.type === "recolorRoute") {
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        routes: snapshot.transit.routes.map((route) =>
          route.id === intent.routeId
            ? { ...route, color: intent.color }
            : route,
        ),
      },
    };
  }
  if (intent.type === "setRouteActive") {
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        routes: snapshot.transit.routes.map((route) =>
          route.id === intent.routeId
            ? { ...route, active: intent.active }
            : route,
        ),
      },
    };
  }
  if (intent.type === "setServiceTargetHeadway") {
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        routes: snapshot.transit.routes.map((route) =>
          route.id === intent.lineId
            ? { ...route, targetHeadwaySeconds: intent.targetHeadwaySeconds }
            : route,
        ),
        metroLines: snapshot.transit.metroLines.map((line) =>
          line.id === intent.lineId
            ? { ...line, targetHeadwaySeconds: intent.targetHeadwaySeconds }
            : line,
        ),
      },
    };
  }
  if (intent.type === "deployInitialFleet") {
    // Mirrors `caelum-core::service_control::deploy_initial_fleet`: append the
    // required fleet and publish derived service metrics on the line.
    const route = snapshot.transit.routes.find(
      (candidate) => candidate.id === intent.lineId,
    );
    const metroLine = snapshot.transit.metroLines.find(
      (candidate) => candidate.id === intent.lineId,
    );
    if (route === undefined && metroLine === undefined) {
      throw new Error(
        `fake backend deployInitialFleet: line "${intent.lineId}" not found — real backend rejects with RouteNotFound`,
      );
    }
    const mode = route === undefined ? ("metro" as const) : ("bus" as const);
    const vehicles = [1, 2].map((index) => ({
      id: `vehicle-${(snapshot.transit.vehicles.length + index)
        .toString()
        .padStart(3, "0")}`,
      mode,
      lineId: intent.lineId,
      capacity: mode === "bus" ? 30 : 120,
      passengerIds: [],
      itineraryIndex: 0,
      pathStepIndex: 0,
      stepProgress: 0,
      stoodSeconds: 0,
      parkedPosition: null,
    }));
    // Mirrors `caelum-core::operating_cost::line_daily_operating_cost` for the
    // deployed fleet: per-vehicle daily cost (Bus 400, Metro 2_500) × 2 vehicles.
    const dailyOperatingCost = mode === "bus" ? 800 : 5_000;
    const serviceMetrics = createTestServiceMetrics({
      assignedFleet: 2,
      requiredFleet: 2,
      dailyOperatingCost,
      nominalHeadwaySeconds: 300,
      canRetireVehicle: true,
    });
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        routes: snapshot.transit.routes.map((candidate) =>
          candidate.id === intent.lineId
            ? {
                ...candidate,
                vehicleIds: vehicles.map((vehicle) => vehicle.id),
                serviceMetrics,
              }
            : candidate,
        ),
        metroLines: snapshot.transit.metroLines.map((candidate) =>
          candidate.id === intent.lineId
            ? {
                ...candidate,
                vehicleIds: vehicles.map((vehicle) => vehicle.id),
                serviceMetrics,
              }
            : candidate,
        ),
        vehicles: [...snapshot.transit.vehicles, ...vehicles],
      },
    };
  }
  if (intent.type === "deleteRoute") {
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        routes: snapshot.transit.routes.filter(
          (route) => route.id !== intent.routeId,
        ),
      },
    };
  }
  if (intent.type === "removeAtTile") {
    return {
      ...snapshot,
      map: updateTile(snapshot.map, intent.point, (tile) => {
        const { oneWay: _oneWay, ...rest } = tile;
        return { ...rest, kind: "empty" };
      }),
    };
  }
  if (intent.type === "addMetroStation") {
    const id = `station-${(snapshot.transit.stations.length + 1)
      .toString()
      .padStart(3, "0")}`;
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        stations: [
          ...snapshot.transit.stations,
          {
            id,
            status: "present",
            position: intent.point,
            platforms: [
              { id: `${id}-p0`, label: "A", capacity: 300, routeIds: [] },
              { id: `${id}-p1`, label: "B", capacity: 300, routeIds: [] },
            ],
          },
        ],
      },
    };
  }
  if (intent.type === "createRoute" && intent.mode === "metro") {
    const id = `metro-${(snapshot.transit.metroLines.length + 1)
      .toString()
      .padStart(3, "0")}`;
    const line: RustMetroLine = {
      id,
      name: `Metro ${snapshot.transit.metroLines.length + 1}`,
      color: "#2867b2",
      stationIds: intent.waypointIds,
      vehicleIds: [],
      active: true,
      pattern: intent.pattern,
      revision: 0,
      legs: [],
      pathBroken: false,
      targetHeadwaySeconds: null,
    };
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        metroLines: [...snapshot.transit.metroLines, line],
      },
    };
  }
  if (intent.type === "assignVehicle") {
    // Mirrors `caelum-core::transit::assign_vehicle`: append a vehicle and
    // link it back onto the matching route/metroLine `vehicleIds`.
    const id = `vehicle-${(snapshot.transit.vehicles.length + 1)
      .toString()
      .padStart(3, "0")}`;
    const vehicle = {
      id,
      mode: intent.mode,
      lineId: intent.lineId,
      capacity: intent.mode === "bus" ? 30 : 120,
      passengerIds: [],
      itineraryIndex: 0,
      pathStepIndex: 0,
      stepProgress: 0,
      stoodSeconds: 0,
      parkedPosition: null,
    };
    const transit =
      intent.mode === "bus"
        ? {
            ...snapshot.transit,
            vehicles: [...snapshot.transit.vehicles, vehicle],
            routes: snapshot.transit.routes.map((route) =>
              route.id === intent.lineId
                ? { ...route, vehicleIds: [...route.vehicleIds, id] }
                : route,
            ),
          }
        : {
            ...snapshot.transit,
            vehicles: [...snapshot.transit.vehicles, vehicle],
            metroLines: snapshot.transit.metroLines.map((line) =>
              line.id === intent.lineId
                ? { ...line, vehicleIds: [...line.vehicleIds, id] }
                : line,
            ),
          };
    return { ...snapshot, transit };
  }
  if (intent.type === "assignRouteToPlatform") {
    return {
      ...snapshot,
      transit: {
        ...snapshot.transit,
        stops: reassignRouteToPlatform(
          snapshot.transit.stops,
          intent.nodeId,
          intent.routeId,
          intent.platformId,
        ),
        stations: reassignRouteToPlatform(
          snapshot.transit.stations,
          intent.nodeId,
          intent.routeId,
          intent.platformId,
        ),
      },
    };
  }
  if (intent.type === "placeRoundabout") {
    const span = intent.size === "compact2x2" ? 2 : 3;
    const footprint = Array.from({ length: span * span }, (_, index) => ({
      x: intent.origin.x + (index % span),
      y: intent.origin.y + Math.floor(index / span),
    }));
    const structureId = `roundabout-${snapshot.map.roadStructures.length + 1}`;
    const inFootprint = new Set(footprint.map((p) => `${p.x},${p.y}`));
    return {
      ...snapshot,
      map: {
        ...snapshot.map,
        tiles: snapshot.map.tiles.map((tile) =>
          inFootprint.has(`${tile.x},${tile.y}`)
            ? { ...tile, kind: "road" as const, roadStructureId: structureId }
            : tile,
        ),
        roadStructures: [
          ...snapshot.map.roadStructures,
          {
            kind: "roundabout" as const,
            id: structureId,
            origin: intent.origin,
            size: intent.size,
            footprint,
            ports: [],
          },
        ],
      },
    };
  }
  if (intent.type === "setBudget") {
    return { ...snapshot, budget: intent.budget };
  }
  if (intent.type === "undoLastBuild") {
    return snapshot;
  }
  throw new Error(
    `fake backend applyIntent: unhandled intent type "${intent.type}" — add a handler or the dispatch silently no-ops`,
  );
}

function deferredDispatchBackend(
  initial: RustGameSnapshot = fullRustSnapshot(),
): DeferredDispatchBackend {
  const intents: GameIntent[] = [];
  const pending: Array<() => void> = [];
  let snapshot = initial;
  let nextRejection: GameplayRejection | null = null;
  let nextError: Error | null = null;

  return {
    ...previewBackendStubs(),
    intents,
    rejectNextDispatch() {
      nextRejection = TEST_REJECTION;
    },
    noopNextDispatch() {
      // Deferred backend doesn't simulate no-op dispatches; provided for
      // BackendSpy interface conformance.
    },
    rejectNextDispatchWith(rejection) {
      nextRejection = rejection;
    },
    failNextDispatch(error) {
      nextError = error;
    },
    setSnapshot(next) {
      snapshot = next;
    },
    snapshotInternal() {
      return snapshot;
    },
    async presentation() {
      return createPresentationUpdate(snapshot);
    },
    async previewRoute(request) {
      return routePreview(request.generation, request.waypointIds);
    },
    async dispatch(intent): Promise<GameplayUpdateResult> {
      intents.push(intent);
      await new Promise<void>((resolve) => {
        pending.push(resolve);
      });
      if (nextError !== null) {
        const error = nextError;
        nextError = null;
        throw error;
      }
      if (nextRejection !== null) {
        const rejection = nextRejection;
        nextRejection = null;
        return {
          update: createPresentationUpdate(snapshot, false),
          applied: false,
          rejection,
        };
      }
      snapshot = applyIntent(snapshot, intent);
      return {
        update: createPresentationUpdate(snapshot),
        applied: true,
        rejection: null,
      };
    },
    async tick(deltaSeconds): Promise<GameplayUpdateResult> {
      const before = snapshot;
      snapshot =
        snapshot.paused || snapshot.speed === 0
          ? snapshot
          : {
              ...snapshot,
              time: snapshot.time + deltaSeconds * snapshot.speed,
            };
      return {
        update: createPresentationUpdate(snapshot, false),
        applied: snapshot !== before,
        rejection: null,
      };
    },
    async reset() {
      snapshot = fullRustSnapshot();
      return { ok: true, update: createPresentationUpdate(snapshot) };
    },
    async resolveNext() {
      const resolve = pending.shift();
      if (resolve === undefined) {
        throw new Error("No pending dispatch");
      }
      resolve();
      await Promise.resolve();
    },
  };
}

function backendSpy(
  initial: RustGameSnapshot = fullRustSnapshot(),
): BackendSpy {
  const intents: GameIntent[] = [];
  let snapshot = initial;
  let rejectNext = false;
  let noopNext = false;

  return {
    ...previewBackendStubs(),
    intents,
    rejectNextDispatch() {
      rejectNext = true;
    },
    noopNextDispatch() {
      noopNext = true;
    },
    setSnapshot(next) {
      snapshot = next;
    },
    snapshotInternal() {
      return snapshot;
    },
    async presentation() {
      return createPresentationUpdate(snapshot);
    },
    async previewRoute(request) {
      return routePreview(request.generation, request.waypointIds);
    },
    async dispatch(intent): Promise<GameplayUpdateResult> {
      intents.push(intent);
      if (rejectNext) {
        rejectNext = false;
        return {
          update: createPresentationUpdate(snapshot, false),
          applied: false,
          rejection: TEST_REJECTION,
        };
      }
      if (noopNext) {
        noopNext = false;
        return {
          update: createPresentationUpdate(snapshot, false),
          applied: false,
          rejection: null,
        };
      }
      snapshot = applyIntent(snapshot, intent);
      return {
        update: createPresentationUpdate(snapshot),
        applied: true,
        rejection: null,
      };
    },
    async tick(deltaSeconds): Promise<GameplayUpdateResult> {
      const before = snapshot;
      snapshot =
        snapshot.paused || snapshot.speed === 0
          ? snapshot
          : {
              ...snapshot,
              time: snapshot.time + deltaSeconds * snapshot.speed,
            };
      return {
        update: createPresentationUpdate(snapshot, false),
        applied: snapshot !== before,
        rejection: null,
      };
    },
    async reset() {
      snapshot = fullRustSnapshot();
      return { ok: true, update: createPresentationUpdate(snapshot) };
    },
  };
}

function deferredPreviewBackend(initial: RustGameSnapshot) {
  const base = backendSpy(initial);
  const routeResolvers = new Map<
    number,
    Array<{
      resolve: (response: RoutePreviewResponse) => void;
      reject: (error: Error) => void;
    }>
  >();
  const roadResolvers = new Map<
    number,
    Array<{
      resolve: (response: RoadMutationPreviewResponse) => void;
      reject: (error: Error) => void;
    }>
  >();
  const roadRequestGenerations: number[] = [];
  const backend: BackendSpy = {
    ...base,
    previewRoute(request) {
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject };
        routeResolvers.set(request.generation, [
          ...(routeResolvers.get(request.generation) ?? []),
          entry,
        ]);
      });
    },
    previewRoadMutation(request) {
      roadRequestGenerations.push(request.generation);
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject };
        roadResolvers.set(request.generation, [
          ...(roadResolvers.get(request.generation) ?? []),
          entry,
        ]);
      });
    },
  };
  return {
    backend,
    roadRequestGenerations,
    resolveRoute(
      generation: number,
      response: RoutePreviewResponse,
      requestIndex = 0,
    ) {
      const entry = routeResolvers.get(generation)?.[requestIndex];
      if (entry === undefined)
        throw new Error(`No route generation ${generation}`);
      entry.resolve(response);
    },
    rejectRoute(generation: number, error: Error, requestIndex = 0) {
      const entry = routeResolvers.get(generation)?.[requestIndex];
      if (entry === undefined)
        throw new Error(`No route generation ${generation}`);
      entry.reject(error);
    },
    resolveRoad(
      generation: number,
      response: RoadMutationPreviewResponse,
      requestIndex = 0,
    ) {
      const deferred = roadResolvers.get(generation)?.[requestIndex];
      if (deferred === undefined)
        throw new Error(`No road generation ${generation}`);
      deferred.resolve(response);
    },
    rejectRoad(generation: number, error: Error, requestIndex = 0) {
      const deferred = roadResolvers.get(generation)?.[requestIndex];
      if (deferred === undefined)
        throw new Error(`No road generation ${generation}`);
      deferred.reject(error);
    },
  };
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function flushAllPromises(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}

describe("Game Runtime", () => {
  it("dispose() is the terminal display-host teardown, destroying GPU resources", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const host = lastFakeHost()!;

    // Canvas unmount cleanup (screen switches) must not destroy the host.
    runtime.mountCanvas({} as HTMLElement)();
    expect(host.destroy).not.toHaveBeenCalled();

    runtime.dispose();
    expect(host.destroy).toHaveBeenCalledTimes(1);
  });

  it("ignores an older route preview that resolves after the current generation", async () => {
    const initial = fullRustSnapshot({
      transit: {
        stops: [
          createStop("stop-0001", { x: 1, y: 1 }),
          createStop("stop-0002", { x: 2, y: 1 }),
          createStop("stop-0003", { x: 3, y: 1 }),
        ],
        stations: [],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
    const routePreviews = deferredPreviewBackend(initial);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: routePreviews.backend,
    });

    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 1, y: 1 });
    runtime.handleTileClick({ x: 2, y: 1 });
    runtime.handleTileClick({ x: 3, y: 1 });

    routePreviews.resolveRoute(
      3,
      routePreview(3, ["stop-0001", "stop-0002", "stop-0003"]),
    );
    routePreviews.resolveRoute(
      2,
      routePreview(2, ["stop-0001", "stop-0002"], "networkDisconnected"),
    );
    await flushPromises();

    expect(runtime.getSnapshot().ui.routeDraft?.generation).toBe(3);
    expect(runtime.getSnapshot().ui.routeDraft?.preview?.generation).toBe(3);
    expect(runtime.getSnapshot().shell.routeDraft?.canSave).toBe(true);
  });

  it("suppresses a response from an older draft instance with the same generation", async () => {
    const initial = fullRustSnapshot({
      transit: {
        stops: [createStop("stop-0001", { x: 1, y: 1 })],
        stations: [],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
    const previews = deferredPreviewBackend(initial);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 1, y: 1 });
    const firstInstance = runtime.getSnapshot().ui.routeDraft?.instanceId;
    runtime.cancelRouteDraft();
    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 1, y: 1 });
    const secondInstance = runtime.getSnapshot().ui.routeDraft?.instanceId;
    expect(secondInstance).not.toBe(firstInstance);

    // Both requests use generation 1. The response for the cancelled draft
    // must not be allowed to populate the fresh draft.
    previews.resolveRoute(1, routePreview(1, ["stop-0001"]), 0);
    await flushPromises();
    expect(runtime.getSnapshot().ui.routeDraft?.instanceId).toBe(
      secondInstance,
    );
    expect(runtime.getSnapshot().ui.routeDraft?.preview).toBeNull();
  });

  it("ignores a pending route preview after the runtime stops", async () => {
    const initial = fullRustSnapshot({
      transit: {
        stops: [createStop("stop-0001", { x: 1, y: 1 })],
        stations: [],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
    const previews = deferredPreviewBackend(initial);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });
    const listener = vi.fn();
    runtime.subscribe(listener);

    runtime.start();
    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 1, y: 1 });
    runtime.stop();
    listener.mockClear();
    previews.resolveRoute(1, routePreview(1, ["stop-0001"]));
    await flushPromises();

    expect(runtime.getSnapshot().ui.routeDraft?.preview).toBeNull();
    // The invalidated response is ignored (no preview applied), but
    // previewPending is cleared so the draft is not stranded in
    // "Checking route…" after stop().
    expect(runtime.getSnapshot().ui.routeDraft?.previewPending).toBe(false);
  });

  it("runs route previews outside the gameplay dispatch queue", async () => {
    const initial = fullRustSnapshot({
      transit: {
        stops: [createStop("stop-0001", { x: 1, y: 1 })],
        stations: [],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
    const base = backendSpy(initial);
    const dispatch = vi.fn(base.dispatch.bind(base));
    const previewRoute = vi.fn(
      () => new Promise<RoutePreviewResponse>(() => undefined),
    );
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: { ...base, dispatch, previewRoute },
    });
    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 1, y: 1 });

    await expect(runtime.togglePause()).resolves.toMatchObject({
      state: { paused: false },
    });
    expect(previewRoute).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "setPaused", paused: false });
  });

  it("ignores road generation 1 after generation 2 is current", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.previewRoadMutation({ type: "layRoad", point: { x: 5, y: 5 } });
    runtime.previewRoadMutation({ type: "layRoad", point: { x: 6, y: 5 } });
    previews.resolveRoad(2, roadPreview(2, { x: 6, y: 5 }));
    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    await flushPromises();

    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(2);
    expect(runtime.getSnapshot().ui.roadMutationPreview?.changedTiles).toEqual([
      { x: 6, y: 5 },
    ]);
  });

  it("keeps route and road preview counters independent when resolves interleave out of order", async () => {
    const initial = fullRustSnapshot({
      transit: {
        stops: [
          createStop("stop-0001", { x: 1, y: 1 }),
          createStop("stop-0002", { x: 2, y: 1 }),
          createStop("stop-0003", { x: 3, y: 1 }),
        ],
        stations: [],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
    const previews = deferredPreviewBackend(initial);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 1, y: 1 });
    runtime.handleTileClick({ x: 2, y: 1 });
    // route gen 2 pending (two appends)
    runtime.previewRoadMutation({ type: "layRoad", point: { x: 5, y: 5 } });
    // road gen 1 pending
    runtime.handleTileClick({ x: 3, y: 1 });
    // route gen 3 pending
    runtime.previewRoadMutation({ type: "layRoad", point: { x: 6, y: 5 } });
    // road gen 2 pending

    expect(runtime.getSnapshot().ui.routeDraft?.generation).toBe(3);
    expect(runtime.getSnapshot().ui.roadPreviewGeneration).toBe(2);

    // Resolve in reverse/mixed order: older route, older road, then current of each.
    previews.resolveRoute(
      2,
      routePreview(2, ["stop-0001", "stop-0002"], "networkDisconnected"),
    );
    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    previews.resolveRoute(
      3,
      routePreview(3, ["stop-0001", "stop-0002", "stop-0003"]),
    );
    previews.resolveRoad(2, roadPreview(2, { x: 6, y: 5 }));
    await flushPromises();

    expect(runtime.getSnapshot().ui.routeDraft?.generation).toBe(3);
    expect(runtime.getSnapshot().ui.routeDraft?.preview?.generation).toBe(3);
    expect(runtime.getSnapshot().ui.routeDraft?.preview?.legs).toHaveLength(3);
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(2);
    expect(runtime.getSnapshot().ui.roadMutationPreview?.changedTiles).toEqual([
      { x: 6, y: 5 },
    ]);
    expect(runtime.getSnapshot().shell.routeDraft?.canSave).toBe(true);
  });

  it("clears and invalidates the road hover preview on click so a stale response cannot repopulate it", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    // Resolve a road hover preview so the overlay is showing stale changed
    // tiles / cost / route impacts at the moment of the click.
    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(1);

    // The click dispatches a road mutation that changes the map. The resolved
    // hover preview is now stale and must be cleared synchronously, before the
    // dispatch enqueues, so renderOverlays does not draw the old overlay over
    // the new map.
    runtime.handleTileClick({ x: 5, y: 5 });
    const afterClick = runtime.getSnapshot();
    expect(afterClick.ui.roadMutationPreview).toBeNull();
    expect(afterClick.ui.roadMutationPreviewError).toBeNull();

    // An in-flight preview response for the invalidated request must not
    // repopulate the stale preview. Hover a new tile to start gen 2, click to
    // invalidate it, then resolve gen 2 — the preview must stay null.
    runtime.setHoverTile({ x: 6, y: 5 });
    expect(previews.roadRequestGenerations).toContain(2);
    runtime.handleTileClick({ x: 6, y: 5 });
    expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();
    previews.resolveRoad(2, roadPreview(2, { x: 6, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();
  });

  it("keeps the last resolved road preview while its replacement request is pending", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(1);

    // Moving to another buildable tile invalidates generation 1 and starts
    // generation 2 — but the resolved preview stays until the replacement
    // arrives, so the badge does not flash the one-tile fallback (and its
    // wrong ⊘) on every tile a drag crosses.
    runtime.setHoverTile({ x: 6, y: 5 });
    const pending = runtime.getSnapshot();
    expect(pending.ui.roadPreviewGeneration).toBe(2);
    expect(pending.ui.roadMutationPreview?.generation).toBe(1);

    previews.resolveRoad(2, roadPreview(2, { x: 6, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(2);
  });

  it("shows a neutral pending badge until the first road and track responses land", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    const pendingRoad = runtime.getSnapshot();
    expect(pendingRoad.ui.roadMutationPreview).toBeNull();
    expect(previews.roadRequestGenerations).toContain(1);
    expect(
      selectMapTextOverlayItems(pendingRoad.state, pendingRoad.ui).find(
        (item) => item.kind === "cursorBadge",
      ),
    ).toMatchObject({
      text: "⦿ Street …",
      a11yText: "Street, preview pending",
    });

    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    await flushPromises();
    const resolvedRoad = runtime.getSnapshot();
    expect(
      selectMapTextOverlayItems(resolvedRoad.state, resolvedRoad.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Street · $100");

    runtime.setTool("track");
    runtime.startDrag({ x: 8, y: 5 });
    runtime.setDragCurrent({ x: 9, y: 5 });
    const pendingTrack = runtime.getSnapshot();
    expect(pendingTrack.ui.roadMutationPreview).toBeNull();
    expect(
      selectMapTextOverlayItems(pendingTrack.state, pendingTrack.ui).find(
        (item) => item.kind === "cursorBadge",
      ),
    ).toMatchObject({
      text: "⦿ Track …",
      a11yText: "Track, preview pending",
    });
  });

  it("returns to a neutral label after cancelDrag and pends again on the next request", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    runtime.startDrag({ x: 5, y: 5 });
    runtime.setDragCurrent({ x: 7, y: 5 });
    const dragging = runtime.getSnapshot();
    expect(
      selectMapTextOverlayItems(dragging.state, dragging.ui).find(
        (item) => item.kind === "cursorBadge",
      ),
    ).toMatchObject({
      text: "⦿ Street …",
      a11yText: "Street, preview pending",
    });

    runtime.cancelDrag();
    const cancelled = runtime.getSnapshot();
    expect(cancelled.ui.roadMutationPreviewPending).toBe(false);
    expect(
      selectMapTextOverlayItems(cancelled.state, cancelled.ui).find(
        (item) => item.kind === "cursorBadge",
      ),
    ).toMatchObject({
      text: "⦿ Street",
      a11yText: "Street",
    });

    runtime.setHoverTile({ x: 8, y: 5 });
    const rearmed = runtime.getSnapshot();
    expect(rearmed.ui.roadMutationPreviewPending).toBe(true);
    expect(
      selectMapTextOverlayItems(rearmed.state, rearmed.ui).find(
        (item) => item.kind === "cursorBadge",
      ),
    ).toMatchObject({
      text: "⦿ Street …",
      a11yText: "Street, preview pending",
    });

    const generation = rearmed.ui.roadPreviewGeneration;
    previews.resolveRoad(generation, roadPreview(generation, { x: 8, y: 5 }));
    await flushPromises();
    const resolved = runtime.getSnapshot();
    expect(
      selectMapTextOverlayItems(resolved.state, resolved.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Street · $100");
  });

  it("returns to a neutral label after a preview host failure and recovers on re-request", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.rejectRoad(1, new Error("preview host unavailable"));
    await flushPromises();
    const failed = runtime.getSnapshot();
    expect(failed.ui.roadMutationPreviewError).toBe("preview host unavailable");
    expect(failed.ui.roadMutationPreviewPending).toBe(false);
    expect(
      selectMapTextOverlayItems(failed.state, failed.ui).find(
        (item) => item.kind === "cursorBadge",
      ),
    ).toMatchObject({
      text: "⦿ Street",
      a11yText: "Street",
    });

    runtime.setHoverTile({ x: 6, y: 5 });
    const rearmed = runtime.getSnapshot();
    expect(
      selectMapTextOverlayItems(rearmed.state, rearmed.ui).find(
        (item) => item.kind === "cursorBadge",
      ),
    ).toMatchObject({
      text: "⦿ Street …",
      a11yText: "Street, preview pending",
    });
    previews.resolveRoad(2, roadPreview(2, { x: 6, y: 5 }));
    await flushPromises();
    const resolved = runtime.getSnapshot();
    expect(resolved.ui.roadMutationPreviewError).toBeNull();
    expect(
      selectMapTextOverlayItems(resolved.state, resolved.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Street · $100");
  });

  it("drops a held preview that does not answer the drag's start tile", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(1);

    // Pressing at the resolved tile keeps the held answer: it is exactly
    // what the drag-start request will return, so the badge and overlay
    // continue seamlessly instead of flashing the local fallback.
    runtime.startDrag({ x: 5, y: 5 });
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(1);
    runtime.cancelDrag();
    expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();

    // A press on a tile the pointer never reported (before a pointermove or
    // via a synthetic call): the resolved answer belongs to tile (6,5) and
    // cannot pose as this stroke's verdict.
    runtime.setHoverTile({ x: 6, y: 5 });
    previews.resolveRoad(3, roadPreview(3, { x: 6, y: 5 }));
    await flushPromises();
    runtime.startDrag({ x: 8, y: 5 });
    expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();
    runtime.cancelDrag();

    // Moving to a new tile and pressing before its response lands: the held
    // answer is generation-mismatched and equally cannot pose as current.
    runtime.setHoverTile({ x: 7, y: 5 });
    previews.resolveRoad(5, roadPreview(5, { x: 7, y: 5 }));
    await flushPromises();
    runtime.setHoverTile({ x: 9, y: 5 });
    expect(runtime.getSnapshot().ui.roadPreviewGeneration).toBe(6);
    runtime.startDrag({ x: 9, y: 5 });
    expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();
  });

  it("drops accepted preview geometry when the stroke retracts before the replacement resolves", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.startDrag({ x: 4, y: 5 });
    runtime.setDragCurrent({ x: 7, y: 5 });
    const generation = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(generation, {
      generation,
      changedTiles: [
        { x: 4, y: 5 },
        { x: 5, y: 5 },
        { x: 6, y: 5 },
        { x: 7, y: 5 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 400,
      skippedTiles: [],
      routeImpacts: [],
      warnings: [],
      rejection: null,
    });
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(
      generation,
    );

    // Retracting to (5,5) bumps the generation, but the held answer's longer
    // stroke is not a prefix of the mutation the drag now implies: the badge
    // must read pending instead of claiming the four-tile cost, and the
    // commit carries only the retracted tiles.
    runtime.setDragCurrent({ x: 5, y: 5 });
    const pending = runtime.getSnapshot();
    expect(staleHeldRoadPreview(pending.state, pending.ui)).toBe(true);
    expect(
      selectMapTextOverlayItems(pending.state, pending.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Street …");

    await runtime.commitDrag();
    expect(previews.backend.intents.at(-1)).toEqual({
      type: "layRoadLine",
      points: [
        { x: 4, y: 5 },
        { x: 5, y: 5 },
      ],
      preset: "twoWay",
    });
  });

  it("keeps a held accepted verdict only while it prefixes the stroke — not after an axis switch or preset swap", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.startDrag({ x: 4, y: 5 });
    runtime.setDragCurrent({ x: 5, y: 5 });
    const first = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(first, {
      generation: first,
      changedTiles: [
        { x: 4, y: 5 },
        { x: 5, y: 5 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 200,
      skippedTiles: [],
      routeImpacts: [],
      warnings: [],
      rejection: null,
    });
    await flushPromises();

    // Extending past the held answer's stroke keeps it: its request is a
    // prefix of the stroke now implied, so the badge may keep the verdict.
    runtime.setDragCurrent({ x: 7, y: 5 });
    let snap = runtime.getSnapshot();
    expect(staleHeldRoadPreview(snap.state, snap.ui)).toBe(false);
    expect(
      selectMapTextOverlayItems(snap.state, snap.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Street · $200");

    // An axis switch is not a prefix — the held answer drops to pending.
    runtime.setDragCurrent({ x: 4, y: 7 });
    snap = runtime.getSnapshot();
    expect(staleHeldRoadPreview(snap.state, snap.ui)).toBe(true);

    // Resolve the vertical stroke, then swap only the preset: the held
    // answer's tiles still prefix the stroke but its mutation no longer
    // matches, so it drops to pending too.
    const second = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(second, {
      generation: second,
      changedTiles: [
        { x: 4, y: 5 },
        { x: 4, y: 6 },
        { x: 4, y: 7 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 300,
      skippedTiles: [],
      routeImpacts: [],
      warnings: [],
      rejection: null,
    });
    await flushPromises();
    snap = runtime.getSnapshot();
    expect(staleHeldRoadPreview(snap.state, snap.ui)).toBe(false);
    runtime.setRoadPreset("oneWay");
    snap = runtime.getSnapshot();
    expect(staleHeldRoadPreview(snap.state, snap.ui)).toBe(true);
  });

  it("re-requests the armed road preview when an applied update changes the world", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(1);

    // The setBudget dispatch carries a scene plus a changed budget — either
    // alone invalidates the resolved preview, which was computed against
    // the previous world. The runtime re-issues the same mutation inside
    // the commit instead of leaving the stale cost/rejection on screen.
    await runtime.debugSetBudget(0);
    expect(previews.roadRequestGenerations).toContain(2);
    expect(runtime.getSnapshot().ui.roadPreviewGeneration).toBe(2);
    // Keep-last still applies: gen 1 stays visible until gen 2 lands.
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(1);

    previews.resolveRoad(2, roadPreview(2, { x: 5, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(2);
  });

  it("does not re-request the armed road preview on a frame-only tick", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    await flushPromises();

    // A tick that only advances the clock carries no scene and no budget
    // change, so the resolved preview stays authoritative.
    await runtime.tick(1);
    expect(previews.roadRequestGenerations).toEqual([1]);
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(1);
  });

  it("settles the roundabout cursor badge after an applied click without pointer movement", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.armRoundabout("compact2x2");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.resolveRoad(1, roundaboutPreview(1, { x: 5, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(1);

    await runtime.handleTileClick({ x: 5, y: 5 });

    const pending = runtime.getSnapshot();
    expect(previews.roadRequestGenerations).toEqual([1, 2]);
    expect(pending.ui.roadPreviewGeneration).toBe(2);
    expect(pending.ui.roadMutationPreviewPending).toBe(true);
    expect(pending.ui.roadMutationPreview).toBeNull();

    previews.resolveRoad(2, {
      ...roundaboutPreview(2, { x: 5, y: 5 }),
      rejection: {
        code: "blockedFootprint",
        context: { affectedRouteIds: [] },
      },
    });
    await flushPromises();
    const settled = runtime.getSnapshot();
    expect(settled.ui.roadMutationPreviewPending).toBe(false);
    expect(
      selectMapTextOverlayItems(settled.state, settled.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Roundabout 2×2 · That tile is blocked. ⊘");
  });

  it("settles the roundabout cursor badge after a rejected click without pointer movement", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.armRoundabout("compact2x2");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.resolveRoad(1, roundaboutPreview(1, { x: 5, y: 5 }));
    await flushPromises();

    previews.backend.rejectNextDispatch();
    await runtime.handleTileClick({ x: 5, y: 5 });

    const pending = runtime.getSnapshot();
    expect(pending.rejection).toEqual(TEST_REJECTION);
    expect(previews.roadRequestGenerations).toEqual([1, 2]);
    expect(pending.ui.roadMutationPreviewPending).toBe(true);
    expect(pending.ui.roadMutationPreview).toBeNull();

    previews.resolveRoad(2, {
      ...roundaboutPreview(2, { x: 5, y: 5 }),
      rejection: {
        code: "blockedFootprint",
        context: { affectedRouteIds: [] },
      },
    });
    await flushPromises();
    const settled = runtime.getSnapshot();
    expect(settled.ui.roadMutationPreviewPending).toBe(false);
    expect(
      selectMapTextOverlayItems(settled.state, settled.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Roundabout 2×2 · That tile is blocked. ⊘");
  });

  it("restores the typed rejection preview after a rejected one-way click", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const backend: GameBackend = {
      ...previews.backend,
      dispatch(intent) {
        if (intent.type === "cycleRoadDirection") {
          return Promise.resolve({
            update: createPresentationUpdate(
              previews.backend.snapshotInternal(),
              false,
            ),
            applied: false,
            rejection: {
              code: "roadDirectionNeedsStraightRoad",
              context: { affectedRouteIds: [] },
            },
          });
        }
        return previews.backend.dispatch(intent);
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("road");
    await runtime.handleTileClick({ x: 5, y: 5 });
    expect(
      runtime
        .getSnapshot()
        .state.map.tiles.find((tile) => tile.x === 5 && tile.y === 5)?.kind,
    ).toBe("road");

    runtime.armRoad("oneWay");
    runtime.setHoverTile({ x: 5, y: 5 });
    const first = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(first, roadPreview(first, { x: 5, y: 5 }));
    await flushPromises();

    await runtime.handleTileClick({ x: 5, y: 5 });

    const pending = runtime.getSnapshot();
    expect(pending.rejection?.code).toBe("roadDirectionNeedsStraightRoad");
    expect(pending.ui.roadMutationPreviewPending).toBe(true);
    const generation = pending.ui.roadPreviewGeneration;
    expect(previews.roadRequestGenerations).toEqual([first, generation]);

    previews.resolveRoad(generation, {
      ...roadPreview(generation, { x: 5, y: 5 }),
      rejection: {
        code: "roadDirectionNeedsStraightRoad",
        context: { affectedRouteIds: [] },
      },
    });
    await flushPromises();

    const settled = runtime.getSnapshot();
    expect(settled.ui.roadMutationPreviewPending).toBe(false);
    expect(settled.ui.roadMutationPreview?.rejection?.code).toBe(
      "roadDirectionNeedsStraightRoad",
    );
    expect(
      selectMapTextOverlayItems(settled.state, settled.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ One-way street · Only straight roads can be one-way. ⊘");
  });

  it("does not re-request a cleared preview on unrelated rejected dispatches or ticks", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    await flushPromises();

    runtime.startDrag({ x: 5, y: 5 });
    runtime.cancelDrag();
    expect(previews.roadRequestGenerations).toEqual([1, 2]);
    expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();

    previews.backend.setSnapshot({
      ...previews.backend.snapshotInternal(),
      paused: false,
    });
    await runtime.tick(1);
    expect(previews.roadRequestGenerations).toEqual([1, 2]);

    previews.backend.rejectNextDispatch();
    await runtime.togglePause();
    expect(previews.roadRequestGenerations).toEqual([1, 2]);

    previews.backend.noopNextDispatch();
    await runtime.togglePause();
    expect(previews.roadRequestGenerations).toEqual([1, 2]);
  });

  it("drops a preview response that was in flight when the click invalidated it", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.armRoundabout("compact2x2");
    runtime.setHoverTile({ x: 5, y: 5 });
    expect(runtime.getSnapshot().ui.roadMutationPreviewPending).toBe(true);

    const click = runtime.handleTileClick({ x: 5, y: 5 });
    previews.resolveRoad(1, roundaboutPreview(1, { x: 5, y: 5 }));
    await click;

    const pending = runtime.getSnapshot();
    expect(pending.ui.roadMutationPreview).toBeNull();
    expect(previews.roadRequestGenerations).toEqual([1, 2]);

    previews.resolveRoad(2, roundaboutPreview(2, { x: 5, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(2);
  });

  it("clears a pending road preview flag when cancelDrag runs without a drag", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    expect(runtime.getSnapshot().ui.roadMutationPreviewPending).toBe(true);

    runtime.cancelDrag();

    const snapshot = runtime.getSnapshot();
    expect(snapshot.ui.roadMutationPreviewPending).toBe(false);
    expect(snapshot.ui.roadMutationPreview).toBeNull();
    expect(
      selectMapTextOverlayItems(snapshot.state, snapshot.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Street");
  });

  it("clears a pending road preview flag when the runtime stops", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    expect(runtime.getSnapshot().ui.roadMutationPreviewPending).toBe(true);

    runtime.stop();

    expect(runtime.getSnapshot().ui.roadMutationPreviewPending).toBe(false);
  });

  it("requests no track preview for hover or a short drag, then previews a multi-tile drag", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const mutations: RoadMutation[] = [];
    const backend: GameBackend = {
      ...previews.backend,
      previewRoadMutation(request) {
        mutations.push(request.mutation);
        return previews.backend.previewRoadMutation(request);
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("track");
    runtime.setHoverTile({ x: 5, y: 5 });
    runtime.startDrag({ x: 5, y: 5 });
    expect(mutations).toHaveLength(0);
    expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();
    expect(runtime.getSnapshot().ui.roadMutationPreviewPending).toBe(false);
    expect(
      selectMapTextOverlayItems(
        runtime.getSnapshot().state,
        runtime.getSnapshot().ui,
      ).find((item) => item.kind === "cursorBadge")?.text,
    ).toBe("⦿ Track · Drag at least two tiles");

    runtime.setDragCurrent({ x: 8, y: 6 });
    expect(mutations.at(-1)).toEqual({
      type: "layTrackLine",
      points: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
        { x: 7, y: 5 },
        { x: 8, y: 5 },
      ],
    });
  });

  it("keeps a valid multi-tile track preview across pointer movement within the stroke", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("track");
    runtime.startDrag({ x: 5, y: 5 });
    runtime.setDragCurrent({ x: 6, y: 5 });
    const generation = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(generation, {
      generation,
      changedTiles: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 1_000,
      skippedTiles: [],
      routeImpacts: [],
      warnings: [],
      rejection: null,
    });
    await flushPromises();

    runtime.setDragCurrent({ x: 7, y: 5 });
    const snap = runtime.getSnapshot();
    expect(snap.ui.drag?.tool).toBe("track");
    expect(snap.ui.roadMutationPreview?.generation).toBe(generation);
    expect(staleHeldRoadPreview(snap.state, snap.ui)).toBe(false);
    expect(
      selectMapTextOverlayItems(snap.state, snap.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Track · $1,000");
  });

  it("keeps a held track verdict only while it prefixes the drag stroke", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("track");
    runtime.startDrag({ x: 4, y: 5 });
    runtime.setDragCurrent({ x: 6, y: 5 });
    const generation = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(generation, {
      generation,
      changedTiles: [
        { x: 4, y: 5 },
        { x: 5, y: 5 },
        { x: 6, y: 5 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 1_500,
      skippedTiles: [],
      routeImpacts: [],
      warnings: [],
      rejection: null,
    });
    await flushPromises();

    runtime.setDragCurrent({ x: 7, y: 5 });
    let snap = runtime.getSnapshot();
    expect(staleHeldRoadPreview(snap.state, snap.ui)).toBe(false);
    expect(
      selectMapTextOverlayItems(snap.state, snap.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Track · $1,500");

    runtime.setDragCurrent({ x: 5, y: 5 });
    snap = runtime.getSnapshot();
    expect(staleHeldRoadPreview(snap.state, snap.ui)).toBe(true);
    expect(
      selectMapTextOverlayItems(snap.state, snap.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Track …");

    runtime.setDragCurrent({ x: 4, y: 5 });
    snap = runtime.getSnapshot();
    expect(snap.ui.roadMutationPreview).toBeNull();
    expect(snap.ui.roadMutationPreviewPending).toBe(false);
    expect(
      selectMapTextOverlayItems(snap.state, snap.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text,
    ).toBe("⦿ Track · Drag at least two tiles");
  });

  it("drops a stale-generation track response instead of repopulating the preview", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("track");
    runtime.startDrag({ x: 5, y: 5 });
    runtime.setDragCurrent({ x: 6, y: 5 });
    const firstGeneration = runtime.getSnapshot().ui.roadPreviewGeneration;
    runtime.setDragCurrent({ x: 7, y: 5 });
    const secondGeneration = runtime.getSnapshot().ui.roadPreviewGeneration;

    previews.resolveRoad(firstGeneration, {
      generation: firstGeneration,
      changedTiles: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 1_000,
      skippedTiles: [],
      routeImpacts: [],
      warnings: [],
      rejection: null,
    });
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadPreviewGeneration).toBe(
      secondGeneration,
    );
    expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();

    previews.resolveRoad(secondGeneration, {
      generation: secondGeneration,
      changedTiles: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
        { x: 7, y: 5 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 1_500,
      skippedTiles: [],
      routeImpacts: [],
      warnings: [],
      rejection: null,
    });
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(
      secondGeneration,
    );
  });

  it("surfaces a rejected track preview against its attempted footprint", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("track");
    runtime.startDrag({ x: 5, y: 5 });
    runtime.setDragCurrent({ x: 6, y: 5 });
    const generation = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(generation, {
      generation,
      changedTiles: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 0,
      skippedTiles: [],
      routeImpacts: [],
      warnings: [],
      rejection: { code: "blockedTile", context: {} },
    });
    await flushPromises();

    const snap = runtime.getSnapshot();
    const badge = selectMapTextOverlayItems(snap.state, snap.ui).find(
      (item) => item.kind === "cursorBadge",
    );
    expect(badge?.text).toBe("⦿ Track · That tile is blocked. ⊘");
    expect(badge?.tone).toBe("warning");
  });

  it("shows the track warning and actual charge for a partially unaffordable stroke", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("track");
    runtime.startDrag({ x: 2, y: 5 });
    runtime.setDragCurrent({ x: 5, y: 5 });
    const generation = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(generation, {
      generation,
      changedTiles: [
        { x: 2, y: 5 },
        { x: 3, y: 5 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 1_000,
      skippedTiles: [
        { x: 4, y: 5 },
        { x: 5, y: 5 },
      ],
      routeImpacts: [],
      warnings: [
        {
          code: "tilesUnaffordable",
          context: {
            footprint: [
              { x: 4, y: 5 },
              { x: 5, y: 5 },
            ],
          },
        },
      ],
      rejection: null,
    });
    await flushPromises();

    const snap = runtime.getSnapshot();
    const badge = selectMapTextOverlayItems(snap.state, snap.ui).find(
      (item) => item.kind === "cursorBadge",
    );
    expect(badge?.text).toBe(
      "⦿ Track · $1,000 · Not enough money, 2 tiles skipped",
    );
    expect(badge?.tone).toBe("warning");
  });

  it("does not warn a track no-op that lands only in skippedTiles", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("track");
    runtime.startDrag({ x: 2, y: 5 });
    runtime.setDragCurrent({ x: 5, y: 5 });
    const generation = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(generation, {
      generation,
      changedTiles: [
        { x: 2, y: 5 },
        { x: 3, y: 5 },
      ],
      authoredTiles: [],
      generatedStructures: [],
      cost: 1_000,
      skippedTiles: [
        { x: 4, y: 5 },
        { x: 5, y: 5 },
      ],
      routeImpacts: [],
      warnings: [],
      rejection: null,
    });
    await flushPromises();

    const snap = runtime.getSnapshot();
    const badge = selectMapTextOverlayItems(snap.state, snap.ui).find(
      (item) => item.kind === "cursorBadge",
    );
    expect(badge?.text).toBe("⦿ Track · $1,000");
    expect(badge?.tone).toBeUndefined();
  });

  it("blocks route and road previews while load is busy and drops a pre-load response", async () => {
    const initial = fullRustSnapshot({
      transit: {
        stops: [createStop("stop-0001", { x: 1, y: 1 })],
        stations: [],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
    const previews = deferredPreviewBackend(initial);
    let releaseRestore!: () => void;
    const restoreStarted = new Promise<void>((resolve) => {
      const release = resolve;
      releaseRestore = () => release();
    });
    let signalRestoreStarted!: () => void;
    const restoreBegan = new Promise<void>((resolve) => {
      signalRestoreStarted = resolve;
    });
    const backend: GameBackend = {
      ...previews.backend,
      async restoreSnapshot(snapshot) {
        signalRestoreStarted();
        await restoreStarted;
        return {
          ok: true,
          update: createPresentationUpdate(snapshot as RustGameSnapshot),
        };
      },
    };
    const store = createMemoryCitySaveStore();
    const loadedCity = {
      id: "city-loaded",
      name: "Loaded City",
      createdAt: "2026-08-08T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-08T10:00:00.000Z",
      chapter: null,
    };
    const loadedSnapshot = fullRustSnapshot({ budget: 99_000 });
    await store.createCity({
      city: {
        id: loadedCity.id,
        name: loadedCity.name,
        createdAt: loadedCity.createdAt,
        templateId: "crossroads" as const,
        chapter: null,
      },
      savedAt: loadedCity.savedAt,
      snapshot: loadedSnapshot,
    });
    const routePreviewSpy = vi.spyOn(backend, "previewRoute");
    const roadPreviewSpy = vi.spyOn(backend, "previewRoadMutation");
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      backend,
      saveStore: store,
      initialCity: null,
      hoverPreviewDebounceMs: 0,
    });
    const listener = vi.fn();
    runtime.subscribe(listener);

    runtime.setTool("busRoute");
    runtime.previewRoadMutation({ type: "layRoad", point: { x: 5, y: 5 } });
    expect(roadPreviewSpy).toHaveBeenCalledTimes(1);
    expect(routePreviewSpy).not.toHaveBeenCalled();

    const load = runtime.persistence.load(loadedCity.id);
    await restoreBegan;
    expect(runtime.getSnapshot().persistence.busy).toBe(true);
    const beforeBlockedPreview = runtime.getSnapshot();

    await runtime.handleTileClick({ x: 1, y: 1 });
    runtime.previewRoadMutation({ type: "layRoad", point: { x: 6, y: 5 } });

    expect(routePreviewSpy).not.toHaveBeenCalled();
    expect(roadPreviewSpy).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().ui.routeDraft).toEqual(
      beforeBlockedPreview.ui.routeDraft,
    );
    expect(runtime.getSnapshot().ui.routeDraft?.previewPending).toBe(false);

    releaseRestore();
    await expect(load).resolves.toEqual({ ok: true, value: loadedCity });
    listener.mockClear();

    previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
    await flushPromises();

    expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();
    expect(listener).not.toHaveBeenCalled();
  });

  it("arms a click tool and never starts a drag gesture", async () => {
    const base = backendSpy();
    const previewRoadMutation = vi.fn(base.previewRoadMutation.bind(base));
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: { ...base, previewRoadMutation },
    });
    runtime.armRoundabout("compact2x2");
    runtime.startDrag({ x: 10, y: 8 });
    runtime.setHoverTile({ x: 12, y: 10 });

    expect(runtime.getSnapshot().ui.activeTool).toBe("roundabout");
    expect(runtime.getSnapshot().ui.drag).toBeNull();
    expect(previewRoadMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mutation: {
          type: "placeRoundabout",
          origin: { x: 12, y: 10 },
          size: "compact2x2",
        },
      }),
    );
  });

  it("previews the selected stamp when armed over an existing hover tile", async () => {
    const base = backendSpy();
    const previewRoadMutation = vi.fn(base.previewRoadMutation.bind(base));
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: { ...base, previewRoadMutation },
    });

    runtime.setHoverTile({ x: 4, y: 3 });
    runtime.armRoundabout("standard3x3");

    expect(previewRoadMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mutation: {
          type: "placeRoundabout",
          origin: { x: 4, y: 3 },
          size: "standard3x3",
        },
      }),
    );
  });

  it("click dispatches the exact intent but Rust revalidates it", async () => {
    const base = backendSpy();
    const dispatch = vi.fn(base.dispatch.bind(base));
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: { ...base, dispatch },
    });
    runtime.armRoundabout("standard3x3");
    await runtime.handleTileClick({ x: 7, y: 6 });
    expect(dispatch).toHaveBeenCalledWith({
      type: "placeRoundabout",
      origin: { x: 7, y: 6 },
      size: "standard3x3",
    });
  });

  it("keeps only the latest roundabout hover preview", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.armRoundabout("compact2x2");
    runtime.setHoverTile({ x: 5, y: 5 });
    runtime.setHoverTile({ x: 8, y: 7 });
    previews.resolveRoad(2, roundaboutPreview(2, { x: 8, y: 7 }));
    previews.resolveRoad(1, roundaboutPreview(1, { x: 5, y: 5 }));
    await flushPromises();

    expect(runtime.getSnapshot().ui.roadMutationPreview).toMatchObject({
      generation: 2,
      changedTiles: expect.arrayContaining([
        { x: 8, y: 7 },
        { x: 9, y: 8 },
      ]),
      generatedStructures: [
        expect.objectContaining({
          kind: "roundabout",
          origin: { x: 8, y: 7 },
          size: "compact2x2",
        }),
      ],
    });
  });

  it("ignores a stale road preview failure after a newer hover wins", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.armRoundabout("compact2x2");
    runtime.setHoverTile({ x: 5, y: 5 });
    runtime.setHoverTile({ x: 8, y: 7 });
    previews.rejectRoad(1, new Error("stale preview failed"));
    previews.resolveRoad(2, roundaboutPreview(2, { x: 8, y: 7 }));
    await flushPromises();

    const snapshot = runtime.getSnapshot();
    expect(snapshot.backendError).toBeNull();
    expect(snapshot.ui.roadMutationPreviewError).toBeNull();
    expect(snapshot.ui.activeTool).toBe("roundabout");
    expect(snapshot.ui.roadMutationPreview?.generation).toBe(2);
  });

  it("surfaces a current road preview host failure nonfatally and recovers", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.armRoundabout("standard3x3");
    runtime.setHoverTile({ x: 5, y: 5 });
    previews.rejectRoad(1, new Error("preview host offline"));
    await flushPromises();

    let snapshot = runtime.getSnapshot();
    expect(snapshot.backendError).toBeNull();
    expect(snapshot.ui.roadMutationPreviewError).toBe("preview host offline");
    expect(snapshot.ui.activeTool).toBe("roundabout");

    runtime.setHoverTile({ x: 8, y: 7 });
    expect(previews.roadRequestGenerations).toEqual([1, 2]);
    previews.resolveRoad(
      2,
      roundaboutPreview(2, { x: 8, y: 7 }, "standard3x3"),
    );
    await flushPromises();

    snapshot = runtime.getSnapshot();
    expect(snapshot.ui.roadMutationPreviewError).toBeNull();
    expect(snapshot.ui.roadMutationPreview?.generation).toBe(2);
    await runtime.setSpeed(2);
    expect(previews.backend.intents).toContainEqual({
      type: "setSpeed",
      speed: 2,
    });
  });

  describe("hover preview debounce", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("coalesces rapid hover moves into a single preview request", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });
      runtime.setHoverTile({ x: 6, y: 5 });
      runtime.setHoverTile({ x: 7, y: 5 });

      expect(previews.roadRequestGenerations).toHaveLength(0);

      vi.advanceTimersByTime(50);
      await flushPromises();

      expect(previews.roadRequestGenerations).toHaveLength(1);
    });

    it("fires preview request after debounce delay", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });

      expect(previews.roadRequestGenerations).toHaveLength(0);

      vi.advanceTimersByTime(50);
      await flushPromises();

      expect(previews.roadRequestGenerations).toHaveLength(1);
    });

    it("cancels pending timer when hover clears to null", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });
      runtime.setHoverTile(null);

      vi.advanceTimersByTime(50);
      await flushPromises();

      expect(previews.roadRequestGenerations).toHaveLength(0);
    });

    it("clears a resolved preview when hover moves to a tile with no mutation", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      // Explicit preview while the default inspect tool has no hover mutation.
      runtime.previewRoadMutation({ type: "layRoad", point: { x: 5, y: 5 } });
      previews.resolveRoad(1, roadPreview(1, { x: 5, y: 5 }));
      await flushPromises();
      expect(runtime.getSnapshot().ui.roadMutationPreview?.generation).toBe(1);

      runtime.setHoverTile({ x: 6, y: 6 });

      expect(runtime.getSnapshot().ui.roadMutationPreview).toBeNull();
      expect(runtime.getSnapshot().ui.roadPreviewGeneration).toBe(2);
      vi.advanceTimersByTime(50);
      await flushPromises();
      // No new road-tool request: inspect hover has no mutation.
      expect(previews.roadRequestGenerations).toEqual([1]);
    });

    it("cancels pending timer on reset", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });
      runtime.reset();
      await flushPromises();

      vi.advanceTimersByTime(50);
      await flushPromises();

      expect(previews.roadRequestGenerations).toHaveLength(0);
    });

    it("cancels pending timer on resetUi", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });
      runtime.resetUi();

      vi.advanceTimersByTime(50);
      await flushPromises();

      expect(previews.roadRequestGenerations).toHaveLength(0);
    });

    it("clears the pending badge when a debounced request abandons during a busy save, then re-issues it on save end", async () => {
      const initial = fullRustSnapshot();
      const delegate = createMemoryCitySaveStore();
      const city = {
        id: "city-debounce-busy",
        name: "Debounce Busy",
        createdAt: "2026-08-08T09:00:00.000Z",
        templateId: "crossroads" as const,
        savedAt: "2026-08-08T09:30:00.000Z",
        chapter: null,
      };
      await delegate.createCity({
        city: {
          id: city.id,
          name: city.name,
          createdAt: city.createdAt,
          templateId: city.templateId,
          chapter: null,
        },
        savedAt: "2026-08-08T09:30:00.000Z",
        snapshot: initial,
      });
      const store = createDelayedCitySaveStore(delegate);
      store.defer("updateCity");
      const previews = deferredPreviewBackend(initial);
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        backend: previews.backend,
        saveStore: store,
        initialCity: city,
        hoverPreviewDebounceMs: 50,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });
      expect(runtime.getSnapshot().ui.roadMutationPreviewPending).toBe(true);

      const save = runtime.persistence.save();
      await store.waitForActive("updateCity");
      expect(runtime.getSnapshot().persistence.busy).toBe(true);

      vi.advanceTimersByTime(50);
      await flushPromises();

      expect(previews.roadRequestGenerations).toHaveLength(0);
      const abandoned = runtime.getSnapshot();
      expect(abandoned.ui.roadMutationPreviewPending).toBe(false);
      expect(
        selectMapTextOverlayItems(abandoned.state, abandoned.ui).find(
          (item) => item.kind === "cursorBadge",
        ),
      ).toMatchObject({
        text: "⦿ Street",
        a11yText: "Street",
      });

      store.releaseNext("updateCity");
      await save;
      await flushPromises();

      // Busy-end re-issues the still-armed hover preview rather than leaving
      // the badge cleared until the pointer happens to move again.
      const reissued = runtime.getSnapshot();
      const reissueGeneration = reissued.ui.roadPreviewGeneration;
      expect(reissued.ui.roadMutationPreviewPending).toBe(true);
      expect(previews.roadRequestGenerations).toEqual([reissueGeneration]);
      previews.resolveRoad(
        reissueGeneration,
        roadPreview(reissueGeneration, { x: 5, y: 5 }),
      );
      await flushPromises();

      runtime.setHoverTile({ x: 6, y: 5 });
      const rearmed = runtime.getSnapshot();
      expect(rearmed.ui.roadMutationPreviewPending).toBe(true);
      expect(
        selectMapTextOverlayItems(rearmed.state, rearmed.ui).find(
          (item) => item.kind === "cursorBadge",
        ),
      ).toMatchObject({
        text: "⦿ Street …",
        a11yText: "Street, preview pending",
      });

      vi.advanceTimersByTime(50);
      await flushPromises();
      const generation = rearmed.ui.roadPreviewGeneration;
      expect(previews.roadRequestGenerations).toEqual([
        reissueGeneration,
        generation,
      ]);
      previews.resolveRoad(generation, roadPreview(generation, { x: 6, y: 5 }));
      await flushPromises();
      const resolved = runtime.getSnapshot();
      expect(
        selectMapTextOverlayItems(resolved.state, resolved.ui).find(
          (item) => item.kind === "cursorBadge",
        )?.text,
      ).toBe("⦿ Street · $100");
    });

    it("keeps the newer request's pending flag when a stale debounce fires", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });
      runtime.startDrag({ x: 5, y: 5 });
      expect(previews.roadRequestGenerations).toEqual([2]);

      vi.advanceTimersByTime(50);
      await flushPromises();

      const snap = runtime.getSnapshot();
      expect(snap.ui.roadMutationPreviewPending).toBe(true);
      expect(
        selectMapTextOverlayItems(snap.state, snap.ui).find(
          (item) => item.kind === "cursorBadge",
        ),
      ).toMatchObject({
        text: "⦿ Street …",
        a11yText: "Street, preview pending",
      });
    });

    it("re-issues a stale-marked preview after a superseded hover debounce", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });
      // The drag's immediate preview request (gen 2) supersedes the
      // still-pending hover debounce (gen 1). The obsolete timer must be
      // cancelled: it cannot service a world refresh — it exits on
      // generation mismatch — and while installed it blocks scheduling a
      // real trailing timer and any reissue.
      runtime.startDrag({ x: 5, y: 5 });
      expect(previews.roadRequestGenerations).toEqual([2]);

      await runtime.debugSetBudget(9_999);
      previews.resolveRoad(2, roadPreview(2, { x: 5, y: 5 }));
      await flushPromises();

      vi.advanceTimersByTime(50);
      await flushPromises();

      expect(previews.roadRequestGenerations).toEqual([2, 3]);
      previews.resolveRoad(3, roadPreview(3, { x: 5, y: 5 }));
      await flushPromises();
      const settled = runtime.getSnapshot();
      expect(settled.ui.roadMutationPreviewPending).toBe(false);
      expect(settled.ui.roadMutationPreview?.generation).toBe(3);
    });

    it("re-requests the cursor preview after a rejected drag commit while a stale debounce is pending", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });
      runtime.startDrag({ x: 5, y: 5 });
      runtime.setDragCurrent({ x: 8, y: 5 });
      expect(previews.roadRequestGenerations).toEqual([2, 3]);

      previews.backend.rejectNextDispatch();
      await runtime.commitDrag();

      const pending = runtime.getSnapshot();
      expect(pending.rejection).toEqual(TEST_REJECTION);
      expect(previews.roadRequestGenerations).toEqual([2, 3, 4]);
      expect(pending.ui.roadMutationPreviewPending).toBe(true);
      expect(pending.ui.roadMutationPreview).toBeNull();

      vi.advanceTimersByTime(50);
      await flushPromises();
      expect(previews.roadRequestGenerations).toEqual([2, 3, 4]);

      previews.resolveRoad(4, roadPreview(4, { x: 5, y: 5 }));
      await flushPromises();
      const settled = runtime.getSnapshot();
      expect(settled.ui.roadMutationPreviewPending).toBe(false);
      expect(settled.ui.roadMutationPreview?.generation).toBe(4);
      expect(
        selectMapTextOverlayItems(settled.state, settled.ui).find(
          (item) => item.kind === "cursorBadge",
        )?.text,
      ).toBe("⦿ Street · $100");
    });

    it("cancels a scheduled hover preview when a no-drag cancellation runs", async () => {
      const previews = deferredPreviewBackend(fullRustSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 50,
        backend: previews.backend,
      });

      runtime.setTool("road");
      runtime.setHoverTile({ x: 5, y: 5 });
      expect(runtime.getSnapshot().ui.roadMutationPreviewPending).toBe(true);

      runtime.cancelDrag();
      const cancelled = runtime.getSnapshot();
      expect(cancelled.ui.roadMutationPreviewPending).toBe(false);
      expect(cancelled.ui.roadMutationPreview).toBeNull();

      vi.advanceTimersByTime(50);
      await flushPromises();

      const after = runtime.getSnapshot();
      expect(previews.roadRequestGenerations).toHaveLength(0);
      expect(after.ui.roadMutationPreview).toBeNull();
      expect(after.ui.roadMutationPreviewPending).toBe(false);
      expect(
        selectMapTextOverlayItems(after.state, after.ui).find(
          (item) => item.kind === "cursorBadge",
        ),
      ).toMatchObject({
        text: "⦿ Street",
        a11yText: "Street",
      });
    });
  });

  it("surfaces a current route preview host failure nonfatally and recovers", async () => {
    const initial = fullRustSnapshot({
      transit: {
        stops: [
          createStop("stop-0001", { x: 1, y: 1 }),
          createStop("stop-0002", { x: 2, y: 1 }),
        ],
        stations: [],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
    const previews = deferredPreviewBackend(initial);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 1, y: 1 });
    runtime.handleTileClick({ x: 2, y: 1 });
    previews.rejectRoute(2, new Error("preview host offline"));
    await flushPromises();

    const snapshot = runtime.getSnapshot();
    expect(snapshot.backendError).toBeNull();
    expect(snapshot.ui.routePreviewHostError).toBe("preview host offline");
    expect(snapshot.ui.routeDraft).not.toBeNull();
    expect(snapshot.ui.routeDraft?.previewPending).toBe(false);
    // The runtime stays alive — a speed change still dispatches.
    await runtime.setSpeed(2);
    expect(previews.backend.intents).toContainEqual({
      type: "setSpeed",
      speed: 2,
    });

    // A selection-only click (clicking an existing waypoint) preserves the
    // host error: the draft is generation-stable and no retry is requested,
    // so clearing the error would leave the editor without the failure or a
    // retry. A preview-relevant edit clears it and re-requests a preview.
    runtime.handleTileClick({ x: 1, y: 1 });
    expect(runtime.getSnapshot().ui.routePreviewHostError).toBe(
      "preview host offline",
    );
    runtime.setRoutePattern("shuttle");
    expect(runtime.getSnapshot().ui.routePreviewHostError).toBeNull();
    previews.resolveRoute(3, routePreview(3, ["stop-0001", "stop-0002"]));
    await flushPromises();

    expect(runtime.getSnapshot().ui.routePreviewHostError).toBeNull();
    expect(runtime.getSnapshot().ui.routeDraft?.preview?.generation).toBe(3);
  });

  it("manages game and UI state with shell-friendly selectors", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    runtime.setTool("busStop");
    await runtime.togglePause();
    await runtime.tick(1);

    const snapshot = runtime.getSnapshot();

    expect(snapshot.ui.activeTool).toBe("busStop");
    expect(snapshot.state.paused).toBe(false);
    expect(snapshot.shell.topbar.money).toMatchObject({
      balance: "$120,000",
    });
    expect(snapshot.shell.city.title).toBe("Standard Sandbox");
  });

  it("publishes state changes to subscribers", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const snapshots: RuntimeSnapshot[] = [];

    const unsubscribe = runtime.subscribe((snapshot) => {
      snapshots.push(snapshot);
    });

    runtime.setTool("busStop");
    await runtime.togglePause();

    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots[snapshots.length - 1].ui.activeTool).toBe("busStop");

    unsubscribe();
  });

  it("skips subscriber publish when commit receives identical state and ui references", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const listener = vi.fn();
    runtime.subscribe(listener);
    listener.mockClear();

    // dismissRejection with no rejection calls commit(state, ui) with the same
    // references; the nextState !== state / nextUi !== ui guard must skip publish.
    runtime.dismissRejection();
    expect(listener).not.toHaveBeenCalled();

    runtime.setTool("busStop");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("wires the host Space-tap callback through the active-city guard", async () => {
    const identity = {
      id: "city-space-tap",
      name: "Space City",
      createdAt: "2026-08-01T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-01T09:30:00.000Z",
      chapter: null,
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
      initialCity: identity,
    });

    // Same semantics as the Topbar pause button: one togglePause dispatch.
    lastFakeHost()!.context.onTogglePause();
    await vi.waitFor(() => {
      expect(runtime.getSnapshot().state.paused).toBe(false);
    });

    // With no active city (New City/library scope) nothing is dispatched.
    const detached = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    lastFakeHost()!.context.onTogglePause();
    await Promise.resolve();
    await Promise.resolve();
    expect(detached.getSnapshot().state.paused).toBe(true);
    runtime.dispose();
    detached.dispose();
  });

  it("resets through the backend and resets UI state", async () => {
    const backend = backendSpy();
    const identity = {
      id: "city-reset",
      name: "Reset City",
      createdAt: "2026-08-01T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-01T09:30:00.000Z",
      chapter: null,
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      initialCity: identity,
    });

    runtime.setTool("busRoute");
    await runtime.togglePause();
    await runtime.setSpeed(2);

    await runtime.reset();

    const snapshot = runtime.getSnapshot();
    expect(snapshot.ui.activeTool).toBe("inspect");
    expect(snapshot.state.paused).toBe(true);
    expect(snapshot.state.speed).toBe(1);
    expect(snapshot.sandboxResetError).toBeNull();
    expect(snapshot.persistence).toMatchObject({
      activeCity: identity,
      busy: false,
      dirty: true,
      playerDirty: true,
      error: null,
    });
  });

  it("marks only player work with the player-edit dirty flag", async () => {
    const backend = backendSpy(fullRustSnapshot({ paused: false }));
    const identity = {
      id: "city-dirty-source",
      name: "Dirty Source City",
      createdAt: "2026-08-01T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-01T09:30:00.000Z",
      chapter: null,
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      initialCity: identity,
    });
    const persistence = () => runtime.getSnapshot().persistence;

    // Unapplied work never dirties: a rejected dispatch and a no-op dispatch
    // leave both flags clear.
    backend.rejectNextDispatch();
    await runtime.setSpeed(2);
    expect(persistence()).toMatchObject({ dirty: false, playerDirty: false });
    backend.noopNextDispatch();
    await runtime.debugSetBudget(80_000);
    expect(persistence()).toMatchObject({ dirty: false, playerDirty: false });

    // Applied ticks and pause/speed changes dirty the durable snapshot for
    // autosave without raising the player-edit flag — even a tick that
    // applies nothing while paused keeps the calm state.
    await runtime.tick(1);
    expect(persistence()).toMatchObject({ dirty: true, playerDirty: false });
    await runtime.togglePause();
    expect(persistence()).toMatchObject({ dirty: true, playerDirty: false });
    await runtime.tick(1);
    expect(persistence()).toMatchObject({ dirty: true, playerDirty: false });
    await runtime.setSpeed(4);
    expect(persistence()).toMatchObject({ dirty: true, playerDirty: false });

    // Any other applied dispatch defaults to a player edit.
    await runtime.debugSetBudget(90_000);
    expect(persistence()).toMatchObject({ dirty: true, playerDirty: true });
    runtime.dispose();
  });

  it("surfaces a typed sandbox reset failure without changing runtime lifecycle state", async () => {
    const backend = backendSpy();
    const resetError: SandboxResetError = {
      code: "templateInvariantViolation",
      context: { templateId: "crossroads" },
    };
    backend.reset = vi.fn(
      async () => ({ ok: false, error: resetError }) as const,
    );
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("busRoute");
    backend.rejectNextDispatch();
    await runtime.setSpeed(4);
    runtime.start();
    const beforeReset = runtime.getSnapshot();

    const resetSnapshot = await runtime.reset();

    expect(resetSnapshot.state).toBe(beforeReset.state);
    expect(resetSnapshot.ui).toBe(beforeReset.ui);
    expect(resetSnapshot.rejection).toEqual(TEST_REJECTION);
    expect(resetSnapshot.sandboxResetError).toEqual(resetError);
    expect(resetSnapshot.backendError).toBeNull();
    expect(resetSnapshot.persistence).toEqual(beforeReset.persistence);
    expect(runtime.isRunning()).toBe(true);

    await runtime.setSpeed(2);
    expect(backend.intents).toContainEqual({ type: "setSpeed", speed: 2 });
  });

  it("clears an armed preview's pending flag when sandbox reset fails", async () => {
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const resetError: SandboxResetError = {
      code: "templateInvariantViolation",
      context: { templateId: "crossroads" },
    };
    previews.backend.reset = vi.fn(
      async () => ({ ok: false, error: resetError }) as const,
    );
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("road");
    runtime.setHoverTile({ x: 5, y: 5 });
    expect(runtime.getSnapshot().ui.roadMutationPreviewPending).toBe(true);

    const resetSnapshot = await runtime.reset();

    // The invalidation drops the in-flight response, so its markers must
    // clear too — a stuck pending badge is a request that no longer exists.
    expect(resetSnapshot.sandboxResetError).toEqual(resetError);
    expect(resetSnapshot.ui.roadMutationPreviewPending).toBe(false);
    expect(resetSnapshot.ui.roadMutationPreview).toBeNull();
    expect(resetSnapshot.ui.roadMutationPreviewError).toBeNull();
  });

  it("clears a typed sandbox reset error after the next successful reset", async () => {
    const backend = backendSpy();
    const resetError: SandboxResetError = {
      code: "templateInvariantViolation",
      context: { templateId: "crossroads" },
    };
    let shouldRejectReset = true;
    backend.reset = async () => {
      if (shouldRejectReset) {
        shouldRejectReset = false;
        return { ok: false, error: resetError } as const;
      }
      return {
        ok: true,
        update: createPresentationUpdate(fullRustSnapshot()),
      } as const;
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    expect((await runtime.reset()).sandboxResetError).toEqual(resetError);
    expect((await runtime.reset()).sandboxResetError).toBeNull();
  });

  it("treats a rejected reset promise as a fatal backend failure", async () => {
    const backend = backendSpy();
    backend.reset = vi.fn(async () => {
      throw new Error("reset host unavailable");
    });
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.start();
    const resetSnapshot = await runtime.reset();

    expect(resetSnapshot.backendError).toBe("reset host unavailable");
    expect(runtime.isRunning()).toBe(false);

    await runtime.setSpeed(2);
    expect(backend.intents).toEqual([]);
  });

  it("resets transient UI state without changing simulation state", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    await runtime.togglePause();
    await runtime.setSpeed(4);
    await runtime.tick(1);
    runtime.setOverlay("coverage");
    runtime.handleTileClick({ x: 5, y: 5 });
    runtime.setTool("busRoute");
    runtime.setCommandDestination("data");

    const beforeReset = runtime.getSnapshot();
    expect(beforeReset.state.paused).toBe(false);
    expect(beforeReset.state.speed).toBe(4);
    expect(beforeReset.state.time).toBeGreaterThan(0);
    expect(beforeReset.ui.activeTool).toBe("busRoute");
    expect(beforeReset.ui.activeOverlay).toBe("coverage");
    expect(beforeReset.ui.selectedId).toBeNull();
    expect(beforeReset.ui.activeCommandDestination).toBe("lines");

    runtime.resetUi();

    const snapshot = runtime.getSnapshot();
    expect(snapshot.state.paused).toBe(false);
    expect(snapshot.state.speed).toBe(4);
    expect(snapshot.state.time).toBe(beforeReset.state.time);
    expect(snapshot.ui.activeTool).toBe("inspect");
    expect(snapshot.ui.activeOverlay).toBe(null);
    expect(snapshot.ui.selectedId).toBe(null);
    expect(snapshot.ui.activeCommandDestination).toBeNull();
  });

  it("manages simulation lifecycle", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    runtime.start();
    expect(runtime.isRunning()).toBe(true);

    runtime.stop();
    expect(runtime.isRunning()).toBe(false);
  });

  describe("animation frame scheduling", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("does not schedule animation frames while paused", async () => {
      const requestAnimationFrame = vi.fn(() => 1);
      const cancelAnimationFrame = vi.fn();
      vi.stubGlobal("requestAnimationFrame", requestAnimationFrame);
      vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame);

      const runtime = await createGameRuntime({
        createHost: createJsdomGameHost,
        hoverPreviewDebounceMs: 0,
        backend: backendSpy(),
      });

      runtime.start();
      expect(requestAnimationFrame).not.toHaveBeenCalled();

      await runtime.togglePause();
      expect(requestAnimationFrame).toHaveBeenCalledTimes(1);

      runtime.stop();
      expect(cancelAnimationFrame).toHaveBeenCalledTimes(1);
    });

    it("keeps animating through a busy Save and resumes ticks after", async () => {
      let scheduledFrame: FrameRequestCallback | null = null;
      vi.stubGlobal(
        "requestAnimationFrame",
        vi.fn((callback: FrameRequestCallback) => {
          scheduledFrame = callback;
          return 1;
        }),
      );
      vi.stubGlobal("cancelAnimationFrame", vi.fn());

      const initial = fullRustSnapshot({ paused: false });
      const delegate = createMemoryCitySaveStore();
      const city = {
        id: "city-raf",
        name: "RAF City",
        createdAt: "2026-08-08T09:00:00.000Z",
        templateId: "crossroads" as const,
        savedAt: "2026-08-08T09:30:00.000Z",
        chapter: null,
      };
      await delegate.createCity({
        city: {
          id: city.id,
          name: city.name,
          createdAt: city.createdAt,
          templateId: city.templateId,
          chapter: null,
        },
        savedAt: city.savedAt,
        snapshot: initial,
      });
      const store = createDelayedCitySaveStore(delegate);
      store.defer("updateCity");
      const runtime = await createGameRuntime({
        createHost: createJsdomGameHost,
        backend: backendSpy(initial),
        saveStore: store,
        initialCity: city,
        now: () => "2026-08-08T10:00:00.000Z",
      });

      runtime.start();
      const firstFrame = scheduledFrame as FrameRequestCallback | null;
      if (firstFrame === null)
        throw new Error("runtime did not schedule a frame");
      scheduledFrame = null;
      firstFrame(0);
      const busyFrame = scheduledFrame as FrameRequestCallback | null;
      if (busyFrame === null)
        throw new Error("runtime did not reschedule a frame");

      const save = runtime.persistence.save();
      await store.waitForActive("updateCity");
      expect(runtime.getSnapshot().persistence.busy).toBe(true);

      // The WebGPU host owns its rAF loop: a busy Save drops only the tick
      // admission, never the animation schedule.
      scheduledFrame = null;
      busyFrame(16);
      await Promise.resolve();
      expect(scheduledFrame).not.toBeNull();

      store.releaseNext("updateCity");
      await save;

      // And once the save releases, the next frame's admitted tick flows.
      const before = runtime.getSnapshot().state.time;
      const resumedFrame = scheduledFrame as FrameRequestCallback | null;
      if (resumedFrame === null)
        throw new Error("runtime did not keep animating");
      resumedFrame(216);
      await Promise.resolve();
      await Promise.resolve();
      expect(runtime.getSnapshot().state.time).toBeGreaterThan(before);
    });

    it("does not fast-forward after resuming from a paused gap", async () => {
      const callbacks: Array<(timestamp: number) => void> = [];
      vi.stubGlobal(
        "requestAnimationFrame",
        vi.fn((callback: (timestamp: number) => void) => {
          callbacks.push(callback);
          return callbacks.length;
        }),
      );
      vi.stubGlobal("cancelAnimationFrame", vi.fn());

      const runtime = await createGameRuntime({
        createHost: createJsdomGameHost,
        hoverPreviewDebounceMs: 0,
        backend: backendSpy(),
      });
      runtime.start();
      await runtime.togglePause();

      callbacks.shift()?.(1_000);
      await Promise.resolve();
      expect(runtime.getSnapshot().state.time).toBe(0);

      await runtime.togglePause();
      await runtime.togglePause();

      callbacks.shift()?.(5_000);
      await Promise.resolve();
      expect(runtime.getSnapshot().state.time).toBe(0);
    });
  });

  describe("scene revision", () => {
    it("pins revision 1 after the initial scene", async () => {
      await createGameRuntime({
        createHost: createFakeGameHost,
        backend: backendSpy(),
      });
      expect(lastFakeHost()!.context.getSceneRevision()).toBe(1);
    });

    it("frame-only ticks leave the revision unchanged", async () => {
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        backend: backendSpy(fullRustSnapshot({ paused: false })),
      });
      const before = lastFakeHost()!.context.getSceneRevision();
      const beforeTime = runtime.getSnapshot().state.time;
      await runtime.tick(0.5);
      // Unpaused so the tick applies a frame-only update (time advanced) —
      // proving the revision assertion isn't vacuously satisfied by a
      // paused no-op.
      expect(runtime.getSnapshot().state.time).toBeGreaterThan(beforeTime);
      expect(lastFakeHost()!.context.getSceneRevision()).toBe(before);
    });

    it("a structural dispatch increments exactly once", async () => {
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        backend: backendSpy(),
      });
      const before = lastFakeHost()!.context.getSceneRevision();
      await runtime.debugSetBudget(42_000);
      expect(lastFakeHost()!.context.getSceneRevision()).toBe(before + 1);
    });

    it("a successful reset increments exactly once", async () => {
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        backend: backendSpy(),
      });
      const before = lastFakeHost()!.context.getSceneRevision();
      await runtime.reset();
      expect(lastFakeHost()!.context.getSceneRevision()).toBe(before + 1);
    });
  });

  describe("paused transition repaint", () => {
    /** Behavior-faithful display-host double: render() coalesces while an rAF
     *  is pending (the loop owns display), and syncAnimationLoop() cancels
     *  that rAF on paused/speed-0/stopped states. Pins the publish() ordering
     *  contract: sync before render. */
    function createCoalescingHost() {
      let running = false;
      let rafPending = false;
      let draws = 0;
      const createHost: CreateGameHost = async (context) => {
        const host: GameHost = {
          mount: () => () => {},
          render: () => {
            if (rafPending) return;
            draws += 1;
          },
          start: () => {
            running = true;
          },
          stop: () => {
            running = false;
          },
          captureFrame: async () => null,
          cameraForAction: () => undefined,
          adjustCamera: () => {},
          isInspectorAnchorVisible: () => true,
          syncAnimationLoop: () => {
            const state = context.getState();
            const animate = running && !state.paused && state.speed !== 0;
            if (!animate) rafPending = false;
          },
          isRunning: () => running,
          destroy: () => {},
        };
        return Object.assign(host, {
          setRafPending: () => {
            rafPending = true;
          },
          draws: () => draws,
        });
      };
      let current:
        | (GameHost & {
            setRafPending(): void;
            draws(): number;
          })
        | null = null;
      return {
        createHost: async (context: GameHostContext) => {
          current = (await createHost(context)) as NonNullable<typeof current>;
          return current;
        },
        host: () => {
          if (current === null) throw new Error("host not created");
          return current;
        },
      };
    }

    it("draws the final frame immediately on a running-to-paused publish", async () => {
      const coalescing = createCoalescingHost();
      const runtime = await createGameRuntime({
        createHost: coalescing.createHost,
        backend: backendSpy(fullRustSnapshot({ paused: false })),
      });
      runtime.start();
      // A running frame owns display: the next render must coalesce.
      coalescing.host().setRafPending();
      expect(coalescing.host().draws()).toBe(0);

      // Pausing cancels the rAF and must repaint the final paused frame
      // synchronously — render-before-sync would coalesce into the rAF the
      // sync then cancels, leaving the display one frame stale.
      await runtime.togglePause();
      expect(coalescing.host().draws()).toBe(1);
    });

    it("does not double-render publishes while running with the loop active", async () => {
      const coalescing = createCoalescingHost();
      const backend = backendSpy(fullRustSnapshot({ paused: true }));
      const runtime = await createGameRuntime({
        createHost: coalescing.createHost,
        backend,
      });
      runtime.start();
      coalescing.host().setRafPending();

      // Unpausing while the loop is active: the publish coalesces into the
      // owned rAF instead of drawing twice.
      await runtime.togglePause();
      expect(coalescing.host().draws()).toBe(0);
    });
  });

  describe("fatal host error", () => {
    it("terminal backendError stops the host, notifies once, and suppresses later backend operations", async () => {
      const backend = backendSpy();
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });
      runtime.start();
      expect(runtime.isRunning()).toBe(true);
      const listener = vi.fn();
      runtime.subscribe(listener);

      lastFakeHost()!.context.onFatalError(
        new Error("WebGPU device lost: boom"),
      );

      expect(runtime.getSnapshot().backendError).toBe(
        "WebGPU device lost: boom",
      );
      expect(runtime.isRunning()).toBe(false);
      expect(lastFakeHost()!.stop).toHaveBeenCalled();
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0]![0].backendError).toBe(
        "WebGPU device lost: boom",
      );

      // Later backend operations are suppressed after the terminal transition.
      const dispatchesBefore = backend.intents.length;
      await runtime.debugSetBudget(42_000);
      await runtime.tick(0.5);
      expect(backend.intents.length).toBe(dispatchesBefore);
    });
  });

  it("handles tool changes", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    runtime.setTool("metroStation");
    expect(runtime.getSnapshot().ui.activeTool).toBe("metroStation");

    runtime.setTool("inspect");
    expect(runtime.getSnapshot().ui.activeTool).toBe("inspect");
  });

  it("selects buildings separately from route tools and rotates them", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    runtime.setBuilding("busTerminal");
    runtime.rotateBuilding();
    runtime.rotateBuilding();

    const snapshot = runtime.getSnapshot();
    expect(snapshot.ui.activeTool).toBe("inspect");
    expect(snapshot.ui.selectedBuilding).toBe("busTerminal");
    expect(snapshot.ui.buildingRotation).toBe(180);
    expect(snapshot.shell.command.activeModeEyebrow).toBe("Placing");
    expect(snapshot.shell.command.activeModeLabel).toBe("Bus Terminal · 180°");
    expect(snapshot.shell.command.buildToolActive).toBe(true);
  });

  it("dispatches selected building placement through the backend on tile click", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setBuilding("smallHouse");
    runtime.rotateBuilding();
    const snapshot = await runtime.handleTileClick({ x: 2, y: 3 });

    expect(backend.intents).toContainEqual({
      type: "placeBuilding",
      buildingType: "smallHouse",
      origin: { x: 2, y: 3 },
      rotation: 90,
    });
    expect(snapshot.state.buildings[0]).toMatchObject({
      type: "smallHouse",
      origin: { x: 2, y: 3 },
      rotation: 90,
    });
  });

  it.each(["busRoute", "remove", "inspect"] as const)(
    "clears building selection when switching to %s",
    async (tool) => {
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend: backendSpy(),
      });

      runtime.setBuilding("largeHouse");
      runtime.rotateBuilding();
      runtime.setTool(tool);

      expect(runtime.getSnapshot().ui).toMatchObject({
        activeTool: tool,
        selectedBuilding: null,
        buildingRotation: 0,
      });
    },
  );

  it("handles overlay changes", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    runtime.setOverlay("coverage");
    expect(runtime.getSnapshot().ui.activeOverlay).toBe("coverage");

    runtime.setOverlay(null);
    expect(runtime.getSnapshot().ui.activeOverlay).toBe(null);
  });

  it("dispatches pause and speed through the Rust backend", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    await runtime.togglePause();
    await runtime.setSpeed(4);

    expect(backend.intents).toContainEqual({
      type: "setPaused",
      paused: false,
    });
    expect(backend.intents).toContainEqual({ type: "setSpeed", speed: 4 });
    expect(runtime.getSnapshot().state.paused).toBe(false);
    expect(runtime.getSnapshot().state.speed).toBe(4);
  });

  it("derives rapid pause toggles from the latest queued state", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    const first = runtime.togglePause();
    const second = runtime.togglePause();
    await Promise.all([first, second]);

    expect(
      backend.intents.filter((intent) => intent.type === "setPaused"),
    ).toEqual([
      { type: "setPaused", paused: false },
      { type: "setPaused", paused: true },
    ]);
    expect(runtime.getSnapshot().state.paused).toBe(true);
  });

  it("advances simulation time when ticking and unpaused", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    const beforeTime = runtime.getSnapshot().state.time;
    await runtime.togglePause();
    await runtime.tick(1);
    const afterTime = runtime.getSnapshot().state.time;

    expect(afterTime).toBeGreaterThan(beforeTime);
  });

  it("does not advance time when paused", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    const beforeTime = runtime.getSnapshot().state.time;
    await runtime.tick(1);
    const afterTime = runtime.getSnapshot().state.time;

    expect(afterTime).toBe(beforeTime);
  });

  it("does not publish or replace state when a tick is a no-op", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const listener = vi.fn();
    runtime.subscribe(listener);
    const before = runtime.getSnapshot().state;
    listener.mockClear();

    // Paused tick: the backend reports applied === false, so enqueueTick
    // commits the same state/ui references — commit's reference-equality
    // guard must skip publish and the live GameState object must survive.
    await runtime.tick(1);

    expect(runtime.getSnapshot().state).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("captures backend errors and stops the runtime", async () => {
    const backend = backendSpy();
    backend.tick = vi.fn(async () => {
      throw new Error("backend unavailable");
    });
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.start();
    const snapshot = await runtime.tick(1);

    expect(snapshot.backendError).toBe("backend unavailable");
    expect(runtime.isRunning()).toBe(false);
  });

  it("short-circuits dispatches after a fatal backend error", async () => {
    const backend = backendSpy();
    let tickCalls = 0;
    let dispatchCalls = 0;
    backend.tick = vi.fn(async () => {
      tickCalls += 1;
      if (tickCalls === 1) {
        throw new Error("backend unavailable");
      }
      return {
        update: createPresentationUpdate(fullRustSnapshot(), false),
        applied: true,
        rejection: null,
      };
    });
    const baseDispatch = backend.dispatch;
    backend.dispatch = vi.fn(async (intent) => {
      dispatchCalls += 1;
      return baseDispatch(intent);
    });
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.start();
    await runtime.tick(1);
    expect(runtime.getSnapshot().backendError).toBe("backend unavailable");

    // Subsequent dispatches and ticks must NOT reach the dead backend.
    runtime.setTool("busStop");
    const dispatchSnapshot = await runtime.handleTileClick({ x: 5, y: 5 });
    const tickSnapshot = await runtime.tick(1);

    expect(dispatchCalls).toBe(0);
    expect(tickCalls).toBe(1);
    // The short-circuit returns the last published snapshot.
    expect(dispatchSnapshot.backendError).toBe("backend unavailable");
    expect(tickSnapshot.backendError).toBe("backend unavailable");
  });

  it("short-circuits a queued dispatch at execution time when a prior queued op fails fatally", async () => {
    // The enqueue-time `dead` guard is not enough: a dispatch enqueued behind
    // a pending one may reach its closure after the first dispatch fails
    // fatally. The execution-time re-check inside the queued closure must bail
    // so the second dispatch never reaches the dead backend.
    const backend = deferredDispatchBackend();
    let dispatchCalls = 0;
    const realDispatch = backend.dispatch.bind(backend);
    let firstDispatch = true;
    backend.dispatch = vi.fn(async (intent) => {
      dispatchCalls += 1;
      const result = await realDispatch(intent);
      if (firstDispatch) {
        firstDispatch = false;
        throw new Error("backend unavailable");
      }
      return result;
    });
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    // Enqueue dispatch A (will suspend, then throw when resolved).
    runtime.setTool("busStop");
    const dispatchA = runtime.handleTileClick({ x: 5, y: 5 });
    // Enqueue dispatch B behind A (should be short-circuited at execution time).
    const dispatchB = runtime.handleTileClick({ x: 6, y: 6 });
    await Promise.resolve(); // let dispatch A start and suspend

    // Resolve dispatch A — it throws, failBackend sets dead = true.
    await backend.resolveNext();
    const postFatalSnapshot = await dispatchA;
    expect(runtime.getSnapshot().backendError).toBe("backend unavailable");

    // Dispatch B's closure runs but bails at the execution-time dead check.
    const queuedSnapshot = await dispatchB;
    expect(dispatchCalls).toBe(1); // only dispatch A reached the backend
    expect(queuedSnapshot).toEqual(postFatalSnapshot);
    expect(runtime.getSnapshot().backendError).toBe("backend unavailable");
  });

  it("handles inspect tile clicks without backend dispatch", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("inspect");
    const snapshot = await runtime.handleTileClick({ x: 5, y: 5 });

    expect(snapshot.ui.selectedId).toBe("5,5");
    expect(backend.intents).toEqual([]);
  });

  it("preserves the selected co-located station when returning to Select", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithColocatedStopAndStation()),
    });

    runtime.setTool("inspect");
    await runtime.handleTileClick({ x: 7, y: 8 });
    const station = await runtime.handleTileClick({ x: 7, y: 8 });
    expect(station.ui.selectedNodeKind).toBe("station");

    const selected = runtime.setTool("inspect");

    expect(selected.ui.selectedId).toBe("7,8");
    expect(selected.ui.selectedNodeKind).toBe("station");
    const inspector = selected.shell.inspector;
    if (inspector?.kind !== "transit") {
      throw new Error("expected transit inspector");
    }
    expect(inspector.nodeLabel).toBe("Station A");
    expect(inspector.nodeKindLabel).toBe("Metro station");
  });

  it("opens and closes one command destination", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    const before = runtime.getSnapshot().ui.activeCommandDestination;
    runtime.setCommandDestination("data");
    const after = runtime.getSnapshot().ui.activeCommandDestination;

    expect(before).toBeNull();
    expect(after).toBe("data");
    runtime.setCommandDestination("data");
    expect(runtime.getSnapshot().ui.activeCommandDestination).toBeNull();
  });

  it("auto-opens the inspect drawer when a node is clicked, and collapses it on empty tiles", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(
        fullRustSnapshot({
          transit: {
            stops: [createStop("stop-001", { x: 7, y: 8 })],
            stations: [],
            routes: [],
            metroLines: [],
            vehicles: [],
          },
        }),
      ),
    });

    runtime.setTool("inspect");
    const onNode = await runtime.handleTileClick({ x: 7, y: 8 });

    expect(onNode.ui.activeCommandDestination).toBeNull();
    expect(onNode.shell.inspector).not.toBeNull();
    expect(onNode.ui.selectedId).toBe("7,8");

    const onEmpty = await runtime.handleTileClick({ x: 20, y: 20 });
    expect(onEmpty.ui.activeCommandDestination).toBeNull();
  });

  it("opens vehicle Inspect from a map pick without a backend dispatch", async () => {
    const backend = backendSpy(snapshotWithVehicle());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("inspect");
    const snapshot = await runtime.handleTileClick(
      { x: 5, y: 5 },
      { vehicleId: "vehicle-001", lineId: null },
    );

    expect(snapshot.ui.selectedVehicleId).toBe("vehicle-001");
    expect(snapshot.ui.selectedId).toBe("5,5");
    expect(snapshot.ui.selectedNodeKind).toBeNull();
    expect(backend.intents).toEqual([]);
    const inspector = snapshot.shell.inspector;
    if (inspector?.kind !== "vehicle") {
      throw new Error("expected vehicle inspector");
    }
    expect(inspector.lineId).toBe("route-001");
    expect(inspector.lineName).toBe("Bus 1");
    expect(inspector.riders).toBe(0);
    expect(inspector.capacity).toBe(30);
    expect(inspector.destinationLabel).toBe("Stop B");
  });

  it("ignores a vehicle pick while a save is busy", async () => {
    const initial = snapshotWithVehicle();
    const delegate = createMemoryCitySaveStore();
    const city = {
      id: "city-busy-pick",
      name: "Busy City",
      createdAt: "2026-08-08T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-08T09:30:00.000Z",
      chapter: null,
    };
    await delegate.createCity({
      city: {
        id: city.id,
        name: city.name,
        createdAt: city.createdAt,
        templateId: city.templateId,
        chapter: null,
      },
      savedAt: city.savedAt,
      snapshot: initial,
    });
    const store = createDelayedCitySaveStore(delegate);
    store.defer("updateCity");
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(initial),
      saveStore: store,
      initialCity: city,
      now: () => "2026-08-08T10:00:00.000Z",
    });

    const save = runtime.persistence.save();
    await store.waitForActive("updateCity");
    expect(runtime.getSnapshot().persistence.busy).toBe(true);

    await runtime.handleTileClick(
      { x: 5, y: 5 },
      { vehicleId: "vehicle-001", lineId: null },
    );

    expect(runtime.getSnapshot().ui.selectedVehicleId).toBeNull();
    expect(runtime.getSnapshot().shell.inspector).toBeNull();

    store.releaseNext("updateCity");
    await save;
  });

  it("clears vehicle Inspect on an ordinary tile click and a tool switch", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithVehicle()),
    });

    runtime.setTool("inspect");
    await runtime.handleTileClick(
      { x: 5, y: 5 },
      { vehicleId: "vehicle-001", lineId: null },
    );
    expect(runtime.getSnapshot().ui.selectedVehicleId).toBe("vehicle-001");
    expect(runtime.getSnapshot().shell.inspector?.kind).toBe("vehicle");

    const tile = await runtime.handleTileClick({ x: 3, y: 3 });
    expect(tile.ui.selectedVehicleId).toBeNull();
    expect(tile.shell.inspector).toBeNull();

    await runtime.handleTileClick(
      { x: 5, y: 5 },
      { vehicleId: "vehicle-001", lineId: null },
    );
    const switched = runtime.setTool("road");
    expect(switched.ui.selectedVehicleId).toBeNull();
    expect(switched.shell.inspector).toBeNull();
  });

  it("closes vehicle Inspect when the selected vehicle leaves the frame", async () => {
    const backend = backendSpy({ ...snapshotWithVehicle(), paused: false });
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("inspect");
    await runtime.handleTileClick(
      { x: 5, y: 5 },
      { vehicleId: "vehicle-001", lineId: null },
    );
    expect(runtime.getSnapshot().shell.inspector?.kind).toBe("vehicle");

    backend.setSnapshot({
      ...snapshotWithVehicle(),
      paused: false,
      transit: {
        ...snapshotWithVehicle().transit,
        vehicles: [],
      },
    });
    await runtime.tick(0.016);

    const cleared = runtime.getSnapshot();
    expect(cleared.shell.inspector).toBeNull();
    expect(cleared.ui.selectedVehicleId).toBeNull();
    expect(cleared.ui.selectedId).toBeNull();

    // A later vehicle reusing the same id — the core allocates max+1, so a
    // retired top-numbered id can come back on a different bus — must not
    // resurrect the dead selection.
    backend.setSnapshot({
      ...snapshotWithVehicle(),
      paused: false,
      transit: {
        ...snapshotWithVehicle().transit,
        vehicles: [
          {
            ...snapshotWithVehicle().transit.vehicles[0]!,
            lineId: "route-001",
          },
        ],
      },
    });
    await runtime.tick(0.016);

    expect(runtime.getSnapshot().ui.selectedVehicleId).toBeNull();
    expect(runtime.getSnapshot().shell.inspector).toBeNull();
  });

  it("opens Lines with the picked route and clears vehicle Inspect, even when already selected", async () => {
    const backend = backendSpy(snapshotWithVehicle());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("inspect");
    runtime.openServiceControls("route-001");
    await runtime.handleTileClick(
      { x: 5, y: 5 },
      { vehicleId: "vehicle-001", lineId: null },
    );
    expect(runtime.getSnapshot().ui.selectedVehicleId).toBe("vehicle-001");
    expect(runtime.getSnapshot().shell.inspector?.kind).toBe("vehicle");

    const snapshot = await runtime.handleTileClick(
      { x: 6, y: 5 },
      { vehicleId: null, lineId: "route-001" },
    );

    expect(snapshot.ui.selectedVehicleId).toBeNull();
    expect(snapshot.ui.selectedRouteId).toBe("route-001");
    expect(snapshot.ui.activeCommandDestination).toBe("lines");
    expect(snapshot.shell.inspector).toBeNull();
    expect(backend.intents).toEqual([]);
  });
});

describe("runtime assignRouteToPlatform", () => {
  it("dispatches route platform reassignment through the backend", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    await runtime.assignRouteToPlatform("stop-001", "route-001", "stop-001-p1");

    expect(backend.intents).toContainEqual({
      type: "assignRouteToPlatform",
      nodeId: "stop-001",
      routeId: "route-001",
      platformId: "stop-001-p1",
    });
  });
});

describe("runtime undoLastBuild", () => {
  it("dispatches exactly one undoLastBuild intent through the gameplay queue", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    await runtime.undoLastBuild();

    expect(backend.intents).toEqual([{ type: "undoLastBuild" }]);
    expect(runtime.getSnapshot().rejection).toBeNull();
    expect(runtime.getSnapshot().backendError).toBeNull();
  });

  it("surfaces a rejected undo through the existing rejection channel", async () => {
    const backend = deferredDispatchBackend();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    const nothingToUndo: GameplayRejection = {
      code: "nothingToUndo",
      context: { affectedRouteIds: [] },
    };
    backend.rejectNextDispatchWith(nothingToUndo);
    const pending = runtime.undoLastBuild();
    await Promise.resolve();
    await backend.resolveNext();
    const snapshot = await pending;

    expect(snapshot.rejection).toEqual(nothingToUndo);
    expect(snapshot.backendError).toBeNull();
    expect(
      backend.intents.filter((intent) => intent.type === "undoLastBuild"),
    ).toHaveLength(1);
  });

  it("does not dispatch while a route draft is open", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 1, y: 1 });
    expect(runtime.getSnapshot().ui.routeDraft).not.toBeNull();

    await runtime.undoLastBuild();
    expect(backend.intents).toHaveLength(0);
  });

  it("does not reach the backend while a save is busy", async () => {
    const backend = backendSpy();
    const initial = fullRustSnapshot();
    const delegate = createMemoryCitySaveStore();
    const city = {
      id: "city-undo-busy",
      name: "Undo Busy City",
      createdAt: "2026-08-08T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-08T09:30:00.000Z",
      chapter: null,
    };
    await delegate.createCity({
      city: {
        id: city.id,
        name: city.name,
        createdAt: city.createdAt,
        templateId: city.templateId,
        chapter: null,
      },
      savedAt: city.savedAt,
      snapshot: initial,
    });
    const store = createDelayedCitySaveStore(delegate);
    store.defer("updateCity");
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: city,
      now: () => "2026-08-08T10:00:00.000Z",
    });

    const save = runtime.persistence.save();
    await store.waitForActive("updateCity");
    expect(runtime.getSnapshot().persistence.busy).toBe(true);

    await runtime.undoLastBuild();
    expect(backend.intents).toHaveLength(0);

    store.releaseNext("updateCity");
    await save;

    await runtime.undoLastBuild();
    expect(backend.intents).toEqual([{ type: "undoLastBuild" }]);
  });
});

describe("runtime road preset", () => {
  it("sets the road preset and preserves it across tool switches", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setRoadPreset("oneWay");
    expect(runtime.getSnapshot().ui.roadPreset).toBe("oneWay");
    runtime.setTool("track");
    expect(runtime.getSnapshot().ui.roadPreset).toBe("oneWay");
    runtime.setBuilding("smallHouse");
    expect(runtime.getSnapshot().ui.roadPreset).toBe("oneWay");
  });
});

describe("command destination navigation", () => {
  it("setBuildGroup changes the Build drill-down without closing the panel", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setCommandDestination("build");
    const snap = runtime.setBuildGroup("transit");
    expect(snap.ui.activeBuildGroup).toBe("transit");
    expect(snap.ui.activeCommandDestination).toBe("build");
  });

  it("setBuildGroup(null) returns to the command plate root", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setCommandDestination("build");
    runtime.setBuildGroup("transit");
    expect(runtime.setBuildGroup(null).ui.activeBuildGroup).toBeNull();
  });

  it("selecting a tool/area/building keeps the Build dock and drill-down open", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setCommandDestination("build");
    runtime.setBuildGroup("buildings");
    const building = runtime.setBuilding("smallHouse").ui;
    expect(building.activeCommandDestination).toBe("build");
    expect(building.activeBuildGroup).toBe("buildings");
    expect(building.selectedBuilding).toBe("smallHouse");

    runtime.setBuildGroup("transit");
    const track = runtime.setTool("track").ui;
    expect(track.activeCommandDestination).toBe("build");
    expect(track.activeBuildGroup).toBe("transit");

    runtime.setBuildGroup("zones");
    const area = runtime.setArea("residential").ui;
    expect(area.activeCommandDestination).toBe("build");
    expect(area.activeBuildGroup).toBe("zones");
    expect(area.selectedArea).toBe("residential");
  });

  it("keeps Build open on Zones while Residential paints and Commercial switches in one action", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setCommandDestination("build");
    runtime.setBuildGroup("zones");

    const residential = runtime.setArea("residential").ui;
    expect(residential.activeTool).toBe("area");
    expect(residential.selectedArea).toBe("residential");
    expect(residential.activeCommandDestination).toBe("build");
    expect(residential.activeBuildGroup).toBe("zones");

    const commercial = runtime.setArea("commercial").ui;
    expect(commercial.activeTool).toBe("area");
    expect(commercial.selectedArea).toBe("commercial");
    expect(commercial.activeCommandDestination).toBe("build");
    expect(commercial.activeBuildGroup).toBe("zones");
  });

  it("opens one destination and resets Build drill-down when leaving Build", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setCommandDestination("build");
    runtime.setBuildGroup("transit");
    expect(
      runtime.setCommandDestination("data").ui.activeBuildGroup,
    ).toBeNull();
    expect(runtime.getSnapshot().ui.activeCommandDestination).toBe("data");
  });

  it("armRoad selects the road tool with the given preset and closes the drawer", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const snap = runtime.armRoad("dualBidirectional");
    expect(snap.ui.activeTool).toBe("road");
    expect(snap.ui.roadPreset).toBe("dualBidirectional");
    expect(snap.ui.selectedBuilding).toBeNull();
    expect(snap.ui.activeCommandDestination).toBeNull();
    expect(snap.ui.activeBuildGroup).toBeNull();
  });

  it("starts in Select with no command panel open", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    expect(runtime.getSnapshot().ui).toMatchObject({
      activeTool: "inspect",
      activeCommandDestination: null,
      activeBuildGroup: null,
    });
  });

  it("allows only Lines to collapse and reopen while a route draft is active", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithBusRoute()),
    });
    runtime.setTool("busRoute");
    const opened = runtime.getSnapshot();
    const draft = opened.ui.routeDraft;
    expect(opened.ui.activeCommandDestination).toBe("lines");
    expect(draft).not.toBeNull();

    const collapsed = runtime.setCommandDestination(null);
    expect(collapsed.ui.activeCommandDestination).toBeNull();
    expect(collapsed.ui.routeDraft).toBe(draft);

    const blockedBuild = runtime.setCommandDestination("build");
    expect(blockedBuild.ui.routeDraftCommandBlocked).toBe(true);
    expect(blockedBuild.ui.activeCommandDestination).toBeNull();
    expect(blockedBuild.state).toBe(collapsed.state);

    const reopened = runtime.setCommandDestination("lines");
    expect(reopened.ui.activeCommandDestination).toBe("lines");
    expect(reopened.ui.routeDraft).toBe(draft);
    expect(reopened.ui.routeDraftNotice).toBeNull();
    expect(reopened.ui.routeDraftCommandBlocked).toBe(false);

    for (const next of [
      () => runtime.setCommandDestination("data"),
      () => runtime.setOverlay("coverage"),
      () => runtime.setTool("road"),
      () => runtime.setArea("commercial"),
      () => runtime.setBuilding("smallHouse"),
      () => runtime.setBuildGroup("buildings"),
      () => runtime.setRoadPreset("oneWay"),
      () => runtime.armRoad("oneWay"),
      () => runtime.armRoundabout("standard3x3"),
      () => runtime.startRouteEdit("route-001"),
    ]) {
      const after = next();
      expect(after.ui.routeDraftCommandBlocked).toBe(true);
      expect(after.ui.activeCommandDestination).toBe("lines");
      expect(after.state).toBe(reopened.state);
    }
  });

  it("opens new and edited route drafts in Lines", async () => {
    const fresh = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    expect(fresh.setTool("busRoute").ui).toMatchObject({
      activeTool: "busRoute",
      activeCommandDestination: "lines",
    });
    expect(fresh.getSnapshot().ui.routeDraft).not.toBeNull();

    const edited = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithBusRoute()),
    });
    expect(edited.startRouteEdit("route-001").ui).toMatchObject({
      activeTool: "busRoute",
      activeCommandDestination: "lines",
    });
    expect(edited.getSnapshot().ui.routeDraft).not.toBeNull();
  });

  it("returns to Select and the Lines list after successful Save", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithTwoStops()),
    });
    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    await flushPromises();
    const saved = await runtime.saveRouteDraft();
    expect(saved.ui).toMatchObject({
      activeTool: "inspect",
      activeCommandDestination: "lines",
      routeDraft: null,
    });
  });

  it("returns to Select and the Lines list after Cancel", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithTwoStops()),
    });
    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    const cancelled = runtime.cancelRouteDraft();
    expect(cancelled.ui).toMatchObject({
      activeTool: "inspect",
      activeCommandDestination: "lines",
      routeDraft: null,
    });
  });

  it("Cancel clears only the editor-owned rejection", async () => {
    const base = backendSpy(snapshotWithBusRoute());
    const backend: GameBackend = {
      ...base,
      async dispatch() {
        return {
          update: createPresentationUpdate(snapshotWithBusRoute(), false),
          applied: false,
          rejection: {
            code: "routeChangedWhileEditing" as const,
            context: {
              routeId: "route-001",
              expectedRevision: 0,
              actualRevision: 1,
              affectedRouteIds: ["route-001"],
            },
          },
        };
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    await runtime.saveRouteDraft();
    expect(runtime.getSnapshot().rejection?.code).toBe(
      "routeChangedWhileEditing",
    );

    const cancelled = runtime.cancelRouteDraft();
    expect(cancelled.rejection).toBeNull();
    expect(cancelled.ui).toMatchObject({
      activeTool: "inspect",
      activeCommandDestination: "lines",
      routeDraft: null,
    });
  });

  it("Escape clears a road drag without touching unrelated state", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("road");
    runtime.startDrag({ x: 2, y: 2 });
    const escaped = runtime.handleEscape();
    expect(escaped.ui.drag).toBeNull();
    expect(escaped.ui.activeTool).toBe("road");
    expect(escaped.ui.activeCommandDestination).toBeNull();
  });

  it("Escape cancels a collapsed busRoute draft and restores the Lines destination", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("busRoute");
    const draft = runtime.getSnapshot().ui.routeDraft;
    runtime.setCommandDestination(null);
    expect(runtime.getSnapshot().ui.activeCommandDestination).toBeNull();

    const escaped = runtime.handleEscape();
    expect(escaped.ui.routeDraft).toBeNull();
    expect(escaped.ui.activeTool).toBe("inspect");
    expect(escaped.ui.activeCommandDestination).toBe("lines");
    expect(escaped.ui.routeDraft).not.toBe(draft);
  });

  it("Escape closes the command panel without clearing the active overlay", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setCommandDestination("data");
    runtime.setOverlay("coverage");
    const escaped = runtime.handleEscape();
    expect(escaped.ui.activeCommandDestination).toBeNull();
    expect(escaped.ui.activeOverlay).toBe("coverage");
  });

  it("Escape stops a road placement before closing the Build dock", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("road");
    runtime.setCommandDestination("build");
    const firstEscape = runtime.handleEscape();
    expect(firstEscape.ui.activeTool).toBe("inspect");
    expect(firstEscape.ui.activeCommandDestination).toBe("build");
    const secondEscape = runtime.handleEscape();
    expect(secondEscape.ui.activeCommandDestination).toBeNull();
    expect(secondEscape.ui.activeBuildGroup).toBeNull();
  });

  it("Escape stops a demolish placement before closing the Build dock", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("remove");
    runtime.setCommandDestination("build");
    const firstEscape = runtime.handleEscape();
    expect(firstEscape.ui.activeTool).toBe("inspect");
    expect(firstEscape.ui.activeCommandDestination).toBe("build");
    const secondEscape = runtime.handleEscape();
    expect(secondEscape.ui.activeCommandDestination).toBeNull();
    expect(secondEscape.ui.activeBuildGroup).toBeNull();
  });

  it("Escape clears the Inspect popover before closing an open dock", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithTwoStops()),
    });
    runtime.setCommandDestination("lines");
    await runtime.handleTileClick({ x: 14, y: 7 });
    expect(runtime.getSnapshot().shell.inspector?.kind).toBe("transit");

    const firstEscape = runtime.handleEscape();
    expect(firstEscape.ui.selectedId).toBeNull();
    expect(firstEscape.ui.activeCommandDestination).toBe("lines");
    expect(firstEscape.shell.inspector).toBeNull();

    const secondEscape = runtime.handleEscape();
    expect(secondEscape.ui.activeCommandDestination).toBeNull();
    expect(secondEscape.ui.activeBuildGroup).toBeNull();
  });

  it("Escape closes an open dock when the Inspect popover anchor is hidden", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithTwoStops()),
    });
    runtime.setCommandDestination("lines");
    await runtime.handleTileClick({ x: 14, y: 7 });
    expect(runtime.getSnapshot().shell.inspector?.kind).toBe("transit");
    lastFakeHost()!.isInspectorAnchorVisible.mockReturnValue(false);

    const escaped = runtime.handleEscape();

    expect(lastFakeHost()!.isInspectorAnchorVisible).toHaveBeenCalledWith({
      x: 14,
      y: 7,
    });
    expect(escaped.ui.activeCommandDestination).toBeNull();
    expect(escaped.ui.activeBuildGroup).toBeNull();
    expect(escaped.ui.selectedId).toBe("14,7");
    expect(escaped.shell.inspector?.kind).toBe("transit");
  });

  it("Escape stops painting before closing the open Build group", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setCommandDestination("build");
    runtime.setBuildGroup("zones");
    runtime.setArea("residential");

    const firstEscape = runtime.handleEscape();
    expect(firstEscape.ui.activeTool).toBe("inspect");
    expect(firstEscape.ui.selectedArea).toBeNull();
    expect(firstEscape.ui.activeCommandDestination).toBe("build");
    expect(firstEscape.ui.activeBuildGroup).toBe("zones");

    const secondEscape = runtime.handleEscape();
    expect(secondEscape.ui.activeCommandDestination).toBeNull();
    expect(secondEscape.ui.activeBuildGroup).toBeNull();
  });

  it("keeps the exact UI object on idle Select Escape with nothing selected", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setOverlay("coverage");
    const before = runtime.getSnapshot();
    const escaped = runtime.handleEscape();
    expect(escaped.ui).toBe(before.ui);
    expect(escaped.ui.activeOverlay).toBe("coverage");
  });

  it("Escape on the idle inspect tool clears the selection but keeps the route selection", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithBusRoute()),
    });
    runtime.selectRoute("route-001");
    await runtime.handleTileClick({ x: 5, y: 5 });

    // A non-default camera must survive Escape: assert against the exact
    // object captured BEFORE the Escape, not against the post-Escape state.
    const camera = { zoom: 2, center: { x: 6, y: 6 } };
    const host = lastFakeHost()!;
    host.adjustCamera.mockImplementation(() => {
      host.context.onCameraChange(camera);
    });
    runtime.adjustCamera({ kind: "zoomIn" });
    expect(runtime.getSnapshot().camera).toBe(camera);

    const escaped = runtime.handleEscape();
    expect(escaped.ui.selectedId).toBeNull();
    expect(escaped.ui.selectedNodeKind).toBeNull();
    expect(escaped.ui.selectedVehicleId).toBeNull();
    expect(escaped.ui.selectedRouteId).toBe("route-001");
    expect(escaped.ui.activeTool).toBe("inspect");
    expect(escaped.camera).toBe(camera);
  });

  it("Escape closes the dock before clearing a selected tile", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    await runtime.handleTileClick({ x: 5, y: 5 });
    runtime.setCommandDestination("data");

    const firstEscape = runtime.handleEscape();
    expect(firstEscape.ui.activeCommandDestination).toBeNull();
    expect(firstEscape.ui.selectedId).toBe("5,5");
    const secondEscape = runtime.handleEscape();
    expect(secondEscape.ui.selectedId).toBeNull();
  });

  it("clearSelection clears the inspector selection without touching anything else", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithBusRoute()),
    });
    runtime.setOverlay("coverage");
    runtime.selectRoute("route-001");
    await runtime.handleTileClick({ x: 5, y: 5 });
    const before = runtime.getSnapshot();

    const cleared = runtime.clearSelection();
    expect(cleared.ui.selectedId).toBeNull();
    expect(cleared.ui.selectedNodeKind).toBeNull();
    expect(cleared.ui.selectedVehicleId).toBeNull();
    expect(cleared.ui.selectedRouteId).toBe("route-001");
    expect(cleared.ui.activeOverlay).toBe("coverage");
    expect(cleared.ui.activeTool).toBe("inspect");
    expect(cleared.ui).not.toBe(before.ui);

    const again = runtime.clearSelection();
    expect(again.ui).toBe(cleared.ui);
  });
});

describe("route draft blocked-command notice", () => {
  async function draftRuntime(
    initial: RustGameSnapshot = fullRustSnapshot(),
  ): Promise<{ backend: BackendSpy; runtime: RuntimeController }> {
    const backend = backendSpy(initial);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("busRoute");
    return { backend, runtime };
  }

  it("blocked command attempts commit only the notice without gameplay mutation", async () => {
    const { backend, runtime } = await draftRuntime();

    let clearInteraction: "append" | "replace" | "insertAfter" = "replace";
    for (const attempt of [
      async () => runtime.setTool("road"),
      async () => runtime.setBuilding("smallHouse"),
      async () => runtime.setArea("commercial"),
      async () => runtime.setRoadPreset("oneWay"),
      async () => runtime.armRoad("oneWay"),
      async () => runtime.armRoundabout("standard3x3"),
      async () => runtime.setOverlay("coverage"),
      async () => runtime.setCommandDestination("build"),
      async () => runtime.setCommandDestination("data"),
      async () => runtime.undoLastBuild(),
      async () => runtime.startRouteEdit("route-001"),
      async () => runtime.focusWaitLocation("route-001", "stop-001"),
      async () => runtime.openServiceControls("route-001"),
    ]) {
      // A valid generation-stable interaction clears the previous attempt's
      // notice, so every guard must set the notice itself: a later guard
      // silently no-oping cannot ride on an earlier one's commit.
      const cleared = runtime.selectRouteWaypoint(null, clearInteraction);
      expect(cleared.ui.routeDraftNotice).toBeNull();
      expect(cleared.ui.routeDraftCommandBlocked).toBe(false);
      clearInteraction =
        clearInteraction === "replace" ? "insertAfter" : "replace";
      const before = runtime.getSnapshot();

      const after = await attempt();
      expect(after.ui.routeDraftCommandBlocked).toBe(true);
      expect(after.state).toBe(before.state);
      expect(after.ui.routeDraft).toBe(before.ui.routeDraft);
      expect(after.ui.activeTool).toBe(before.ui.activeTool);
      expect(after.ui.activeCommandDestination).toBe(
        before.ui.activeCommandDestination,
      );
    }
    expect(backend.intents).toEqual([]);

    // Repeated blocked attempts stay on the same committed UI.
    const withNotice = runtime.getSnapshot();
    expect(runtime.setTool("inspect").ui).toBe(withNotice.ui);
  });

  it("an in-flight preview response still lands after blocked attempts", async () => {
    const { runtime } = await draftRuntime(snapshotWithTwoStops());
    const before = runtime.getSnapshot();

    // The waypoint clicks start preview requests; the latest stays in flight
    // while the blocked attempts commit.
    runtime.handleTileClick({ x: 14, y: 7 });
    runtime.handleTileClick({ x: 14, y: 8 });
    runtime.setTool("road");
    runtime.setOverlay("coverage");
    const blocked = runtime.getSnapshot();
    expect(blocked.ui.routeDraft?.previewPending).toBe(true);
    expect(blocked.ui.routeDraftCommandBlocked).toBe(true);

    await flushPromises();

    const after = runtime.getSnapshot();
    // The response landed: the blocked attempts bumped neither the draft's
    // preview generation (or the answer would have been discarded, leaving
    // previewPending stuck) nor the road preview generation.
    expect(after.ui.routeDraft?.previewPending).toBe(false);
    expect(after.ui.routeDraft?.preview).not.toBeNull();
    expect(after.ui.routeDraft?.generation).toBe(
      blocked.ui.routeDraft?.generation,
    );
    expect(after.ui.roadPreviewGeneration).toBe(
      before.ui.roadPreviewGeneration,
    );
    expect(after.ui.routeDraftCommandBlocked).toBe(true);
    // The notice is visible through the shell even with the dock collapsed.
    expect(after.shell.routeDraft?.commandBlocked).toBe(true);
  });

  it("a valid draft interaction clears the notice", async () => {
    const { runtime } = await draftRuntime();
    runtime.handleTileClick({ x: 1, y: 1 });
    await flushPromises();
    runtime.setOverlay("coverage");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);

    const cleared = runtime.selectRouteWaypoint(null, "replace");
    expect(cleared.ui.routeDraftNotice).toBeNull();
    expect(cleared.ui.routeDraftCommandBlocked).toBe(false);
  });

  it("keeps the notice through an incompatible node click until a valid click", async () => {
    const withStops = snapshotWithTwoStops();
    const { runtime } = await draftRuntime({
      ...withStops,
      transit: {
        ...withStops.transit,
        stations: [
          {
            id: "station-001",
            status: "present",
            position: { x: 10, y: 5 },
            platforms: [
              {
                id: "station-001-p0",
                label: "A",
                capacity: 300,
                routeIds: [],
              },
            ],
          },
        ],
      },
    });
    runtime.setCommandDestination(null);
    runtime.setCommandDestination("build");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);
    const draft = runtime.getSnapshot().ui.routeDraft;

    await runtime.handleTileClick({ x: 10, y: 5 });
    const rejected = runtime.getSnapshot();
    expect(rejected.ui.routePreviewError).toEqual({
      code: "incompatibleRouteNode",
      context: { nodeId: "station-001", affectedRouteIds: [] },
    });
    expect(rejected.ui.routeDraft).toBe(draft);
    expect(rejected.ui.routeDraftCommandBlocked).toBe(true);
    expect(rejected.shell.routeDraft?.commandBlocked).toBe(true);

    await runtime.handleTileClick({ x: 14, y: 7 });
    const valid = runtime.getSnapshot();
    expect(valid.ui.routeDraft?.waypointIds).toEqual(["stop-001"]);
    expect(valid.ui.routeDraftCommandBlocked).toBe(false);
  });

  it("idempotent draft toolbar commands clear the blocked notice", async () => {
    const { runtime } = await draftRuntime();

    runtime.setTool("road");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);
    expect(runtime.setRoutePattern("loop").ui.routeDraftCommandBlocked).toBe(
      false,
    );

    runtime.setTool("road");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);
    expect(
      runtime.selectRouteWaypoint(null, "append").ui.routeDraftCommandBlocked,
    ).toBe(false);
  });

  it("clicking an already-selected edit draft handle clears the blocked notice", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(snapshotWithBusRoute()),
    });
    runtime.startRouteEdit("route-001");
    runtime.selectRouteWaypoint(1, "append");

    runtime.setTool("road");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);
    await runtime.handleTileClick({ x: 14, y: 8 });

    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(false);
    expect(runtime.getSnapshot().ui.routeDraft?.selectedIndex).toBe(1);
  });

  it("keeps a duplicate-waypoint notice when a command is blocked", async () => {
    const { runtime } = await draftRuntime(snapshotWithTwoStops());
    runtime.handleTileClick({ x: 14, y: 7 });
    runtime.selectRouteWaypoint(0, "insertAfter");
    runtime.handleTileClick({ x: 14, y: 7 });
    expect(runtime.getSnapshot().ui.routeDraftNotice).toEqual({
      kind: "alreadyOnRoute",
      waypointId: "stop-001",
    });

    runtime.setTool("road");

    const snapshot = runtime.getSnapshot();
    expect(snapshot.ui.routeDraftNotice).toEqual({
      kind: "alreadyOnRoute",
      waypointId: "stop-001",
    });
    expect(snapshot.ui.routeDraftCommandBlocked).toBe(true);
    expect(snapshot.shell.routeDraft?.notice).toEqual({
      kind: "alreadyOnRoute",
      waypointId: "stop-001",
    });
    expect(snapshot.shell.routeDraft?.commandBlocked).toBe(true);
  });

  it("allowed Lines close clears the notice and keeps the draft; reopen clears a stale notice", async () => {
    const { runtime } = await draftRuntime();
    const draft = runtime.getSnapshot().ui.routeDraft;

    runtime.setTool("road");
    const closed = runtime.setCommandDestination(null);
    expect(closed.ui.activeCommandDestination).toBeNull();
    expect(closed.ui.routeDraft).toBe(draft);
    expect(closed.ui.routeDraftNotice).toBeNull();

    // Attempt again while closed: the notice still surfaces, and the
    // idempotent allowed reopen request clears it.
    runtime.setTool("road");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);
    const reopened = runtime.setCommandDestination("lines");
    expect(reopened.ui.activeCommandDestination).toBe("lines");
    expect(reopened.ui.routeDraft).toBe(draft);
    expect(reopened.ui.routeDraftNotice).toBeNull();
    expect(reopened.ui.routeDraftCommandBlocked).toBe(false);

    runtime.setOverlay("coverage");
    // An otherwise-idempotent allowed request (already closed) still clears
    // the stale notice.
    const idempotent = runtime.setCommandDestination(null);
    expect(idempotent.ui.activeCommandDestination).toBeNull();
    expect(idempotent.ui.routeDraftNotice).toBeNull();
    expect(idempotent.ui.routeDraftCommandBlocked).toBe(false);
  });

  it("cancel clears the notice together with the draft", async () => {
    const { runtime } = await draftRuntime();
    runtime.setCommandDestination(null);
    runtime.setTool("road");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);

    const cancelled = runtime.cancelRouteDraft();
    expect(cancelled.ui.routeDraft).toBeNull();
    expect(cancelled.ui.routeDraftNotice).toBeNull();
    expect(cancelled.ui.routeDraftCommandBlocked).toBe(false);
  });

  it("a deferred Save clears its admitted notice; a during-flight attempt survives rejection", async () => {
    const backend = deferredDispatchBackend(snapshotWithBusRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    await flushPromises();

    // A blocked attempt precedes the Save; the Save itself is valid and
    // admitted to the backend.
    runtime.setTool("road");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);

    backend.rejectNextDispatch();
    const inFlight = runtime.saveRouteDraft();
    // Admission itself clears the notice the Save was admitted with — it
    // never lingers until the rejection commit.
    expect(runtime.getSnapshot().ui.routeDraftNotice).toBeNull();
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(false);

    // A second blocked attempt lands during the same deferred Save and
    // commits the blocked marker afresh.
    runtime.setTool("road");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);
    await Promise.resolve(); // let the queued save start and suspend

    await backend.resolveNext();
    const rejected = await inFlight;
    expect(rejected.rejection).toEqual(TEST_REJECTION);
    expect(rejected.ui.routeDraft).not.toBeNull();
    // The save's rejection never touches the during-flight attempt's
    // marker — only admission cleared the earlier one.
    expect(rejected.ui.routeDraftCommandBlocked).toBe(true);
    expect(rejected.ui.routePreviewError).toEqual(TEST_REJECTION);
  });

  it("a Save after disposal leaves the terminal snapshot untouched", async () => {
    const backend = deferredDispatchBackend(snapshotWithBusRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    await flushPromises();

    // A saveable draft with a visible blocked notice: the exact state a
    // post-disposal Save must leave untouched. The public dead guard
    // returns the terminal snapshot without admitting the save, so the
    // admission side effects (token + notice clear) never fire after
    // disposal, and no intent reaches the backend.
    runtime.setTool("road");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);

    runtime.dispose();
    const terminal = runtime.getSnapshot();
    const saved = await runtime.saveRouteDraft();
    expect(saved.ui).toBe(terminal.ui);
    expect(saved.ui.routeDraftCommandBlocked).toBe(true);
    expect(backend.intents).toEqual([]);
  });

  it("missing-route Reload cleanup clears the notice", async () => {
    const previews = deferredPreviewBackend(snapshotWithBusRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });
    runtime.startRouteEdit("route-001");
    previews.resolveRoute(0, {
      ...routePreview(0, ["stop-001", "stop-002"]),
      rejection: {
        code: "routeChangedWhileEditing",
        context: {
          routeId: "route-001",
          expectedRevision: 0,
          actualRevision: 9,
          affectedRouteIds: ["route-001"],
        },
      },
    });
    await flushPromises();
    expect(runtime.getSnapshot().shell.routeDraft?.canReload).toBe(true);

    await runtime.deleteRoute("route-001");
    runtime.setCommandDestination(null);
    runtime.setTool("road");
    expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);

    const reloaded = runtime.reloadRouteDraft();
    expect(reloaded.shell.routeDraft?.canReload).toBe(false);
    expect(reloaded.ui.routeDraftNotice).toBeNull();
    expect(reloaded.ui.routeDraftCommandBlocked).toBe(false);
  });
});

describe("route creation and management", () => {
  function routeMap(): GameMap {
    return [
      { x: 14, y: 7 },
      { x: 14, y: 8 },
      { x: 14, y: 9 },
    ].reduce(
      (map, point) =>
        updateTile(map, point, (tile) => ({
          ...tile,
          kind: "road",
        })),
      fullRustSnapshot().map,
    );
  }

  function routeSnapshot(): RustGameSnapshot {
    return fullRustSnapshot({
      map: routeMap(),
      transit: {
        stops: [
          createStop("stop-001", { x: 14, y: 7 }),
          createStop("stop-002", { x: 14, y: 8 }),
          createStop("stop-003", { x: 14, y: 9 }),
        ],
        stations: [],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
  }

  function routeSnapshotWithRoute(active = true): RustGameSnapshot {
    return fullRustSnapshot({
      map: routeMap(),
      transit: {
        stops: [
          createStop("stop-001", { x: 14, y: 7 }),
          createStop("stop-002", { x: 14, y: 8 }),
          createStop("stop-003", { x: 14, y: 9 }),
        ],
        stations: [],
        routes: [
          {
            id: "route-001",
            name: "Bus 1",
            color: "#2563eb",
            stopIds: ["stop-001", "stop-002"],
            vehicleIds: [],
            active,
            pattern: "loop",
            revision: 0,
            legs: [],
            pathBroken: false,
            targetHeadwaySeconds: null,
          },
        ],
        metroLines: [],
        vehicles: [],
      },
    });
  }

  async function withTwoStops(
    backend = backendSpy(routeSnapshot()),
    initialCity: Parameters<
      typeof createGameRuntime
    >[0]["initialCity"] = undefined,
  ) {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      initialCity,
    });
    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    return { runtime, backend };
  }

  function connectedRouteBackend(
    initial = routeSnapshotWithRoute(),
  ): BackendSpy {
    const base = backendSpy(initial);
    return {
      ...base,
      async previewRoute(request) {
        return routePreview(
          request.generation,
          request.waypointIds,
          "connected",
        );
      },
    };
  }

  function countedPreviewBackend(initial: RustGameSnapshot = routeSnapshot()): {
    backend: BackendSpy;
    previewRoute: ReturnType<typeof vi.fn>;
  } {
    const base = backendSpy(initial);
    const previewRoute = vi.fn(base.previewRoute.bind(base));
    return { backend: { ...base, previewRoute }, previewRoute };
  }

  describe("route draft history", () => {
    it("records one checkpoint for each meaningful draft mutation", async () => {
      const { backend, previewRoute } = countedPreviewBackend();
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      runtime.setTool("busRoute");
      runtime.handleTileClick({ x: 14, y: 7 });
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(1);
      runtime.handleTileClick({ x: 14, y: 8 });
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(2);
      runtime.handleTileClick({ x: 14, y: 9 });
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(3);

      runtime.selectRouteWaypoint(2, "replace");
      runtime.removeRouteWaypoint();
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(4);

      runtime.selectRouteWaypoint(1, "replace");
      runtime.moveRouteWaypoint(-1);
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(5);

      runtime.reverseRouteDraft();
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(6);

      runtime.setRoutePattern("shuttle");
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(7);
      expect(previewRoute).toHaveBeenCalledTimes(7);
    });

    it("does not record selection-only changes or duplicate no-ops", async () => {
      const { backend, previewRoute } = countedPreviewBackend();
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      runtime.setTool("busRoute");
      runtime.handleTileClick({ x: 14, y: 7 });
      runtime.handleTileClick({ x: 14, y: 8 });
      const beforeSelection = runtime.getSnapshot();
      const beforeHistory = beforeSelection.ui.routeDraftHistory;
      const previewCalls = previewRoute.mock.calls.length;

      runtime.selectRouteWaypoint(0, "replace");
      expect(runtime.getSnapshot().ui.routeDraftHistory).toBe(beforeHistory);
      expect(previewRoute).toHaveBeenCalledTimes(previewCalls);

      runtime.selectRouteWaypoint(null, "append");
      const beforeDuplicate = runtime.getSnapshot();
      const duplicate = await runtime.handleTileClick({ x: 14, y: 8 });
      expect(duplicate.ui).toBe(beforeDuplicate.ui);
      expect(runtime.getSnapshot().ui.routeDraft).toBe(
        beforeDuplicate.ui.routeDraft,
      );
      expect(runtime.getSnapshot().ui.routeDraftHistory).toBe(beforeHistory);
      expect(previewRoute).toHaveBeenCalledTimes(previewCalls);
    });

    it("does not preview repeated clicks on the same stop", async () => {
      const { backend, previewRoute } = countedPreviewBackend();
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      runtime.setTool("busRoute");
      runtime.handleTileClick({ x: 14, y: 7 });
      runtime.handleTileClick({ x: 14, y: 8 });
      runtime.selectRouteWaypoint(null, "append");

      const before = runtime.getSnapshot();
      const beforeDraft = before.ui.routeDraft!;
      const beforeWaypointIds = [...beforeDraft.waypointIds];
      const beforeGeneration = beforeDraft.generation;
      const beforeHistory = before.ui.routeDraftHistory;
      const beforePreviewCalls = previewRoute.mock.calls.length;

      runtime.handleTileClick({ x: 14, y: 8 });
      runtime.handleTileClick({ x: 14, y: 8 });
      runtime.handleTileClick({ x: 14, y: 8 });

      const after = runtime.getSnapshot();
      expect(after.ui.routeDraft?.waypointIds).toEqual(beforeWaypointIds);
      expect(after.ui.routeDraft?.generation).toBe(beforeGeneration);
      expect(after.ui.routeDraftHistory).toBe(beforeHistory);
      expect(after.ui.routeDraftHistory.past).toHaveLength(
        beforeHistory.past.length,
      );
      expect(previewRoute).toHaveBeenCalledTimes(beforePreviewCalls);
    });

    it("undoes and redoes a draft while preserving its instance and refreshing preview", async () => {
      const { backend, previewRoute } = countedPreviewBackend();
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      runtime.setTool("busRoute");
      runtime.handleTileClick({ x: 14, y: 7 });
      runtime.handleTileClick({ x: 14, y: 8 });
      const instanceId = runtime.getSnapshot().ui.routeDraft!.instanceId;
      expect(previewRoute).toHaveBeenCalledTimes(2);

      const undone = runtime.undoRouteDraft();
      expect(undone.ui.routeDraft).toMatchObject({
        instanceId,
        waypointIds: ["stop-001"],
        generation: 3,
        previewPending: true,
        preview: null,
      });
      expect(undone.ui.routeDraftHistory.past).toHaveLength(1);
      expect(undone.ui.routeDraftHistory.future).toHaveLength(1);
      expect(previewRoute).toHaveBeenCalledTimes(3);

      const redone = runtime.redoRouteDraft();
      expect(redone.ui.routeDraft).toMatchObject({
        instanceId,
        waypointIds: ["stop-001", "stop-002"],
        generation: 4,
        previewPending: true,
        preview: null,
      });
      expect(redone.ui.routeDraftHistory.past).toHaveLength(2);
      expect(redone.ui.routeDraftHistory.future).toHaveLength(0);
      expect(previewRoute).toHaveBeenCalledTimes(4);

      const noOpRedo = runtime.redoRouteDraft();
      expect(noOpRedo.ui).toBe(redone.ui);
      expect(previewRoute).toHaveBeenCalledTimes(4);
    });

    it("caps past checkpoints at one hundred entries", async () => {
      const { backend } = countedPreviewBackend();
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      runtime.setTool("busRoute");
      for (let index = 0; index < 101; index += 1) {
        runtime.setRoutePattern(index % 2 === 0 ? "shuttle" : "loop");
      }

      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(100);
      expect(runtime.getSnapshot().ui.routeDraftHistory.future).toHaveLength(0);
    });

    it("clears history when a draft is cancelled", async () => {
      const { backend } = countedPreviewBackend();
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      runtime.setTool("busRoute");
      runtime.handleTileClick({ x: 14, y: 7 });
      runtime.cancelRouteDraft();

      expect(runtime.getSnapshot().ui.routeDraft).toBeNull();
      expect(runtime.getSnapshot().ui.routeDraftHistory).toEqual({
        past: [],
        future: [],
      });
      expect(runtime.getSnapshot().ui.routeDraftNotice).toBeNull();
      expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(false);
    });

    it("clears history after a successful save", async () => {
      const { backend } = countedPreviewBackend();
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      runtime.setTool("busRoute");
      runtime.handleTileClick({ x: 14, y: 7 });
      runtime.handleTileClick({ x: 14, y: 8 });
      await flushPromises();
      await runtime.saveRouteDraft();

      expect(runtime.getSnapshot().ui.routeDraft).toBeNull();
      expect(runtime.getSnapshot().ui.routeDraftHistory).toEqual({
        past: [],
        future: [],
      });
    });

    it("guards a second edit and route-tool switch while a draft is active", async () => {
      const { backend } = countedPreviewBackend(routeSnapshotWithRoute());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      runtime.startRouteEdit("route-001");
      runtime.selectRouteWaypoint(1, "replace");
      runtime.handleTileClick({ x: 14, y: 9 });
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(1);

      const beforeSecondEdit = runtime.getSnapshot();
      runtime.startRouteEdit("route-001");
      expect(runtime.getSnapshot().ui.routeDraftCommandBlocked).toBe(true);
      expect(runtime.getSnapshot().state).toBe(beforeSecondEdit.state);
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(1);

      runtime.cancelRouteDraft();
      runtime.startRouteEdit("route-001");
      runtime.selectRouteWaypoint(1, "replace");
      runtime.handleTileClick({ x: 14, y: 9 });
      expect(runtime.getSnapshot().ui.routeDraftHistory.past).toHaveLength(1);

      runtime.cancelRouteDraft();
      runtime.setTool("metroLine");
      expect(runtime.getSnapshot().ui.routeDraft?.mode).toBe("metro");
      expect(runtime.getSnapshot().ui.routeDraftHistory).toEqual({
        past: [],
        future: [],
      });
    });
  });

  it("editing leaves committed service unchanged until Save succeeds", async () => {
    const backend = connectedRouteBackend();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    const committed = runtime.getSnapshot().state.transit.routes[0];

    runtime.startRouteEdit(committed.id);
    await flushPromises();
    runtime.selectRouteWaypoint(1, "replace");
    runtime.handleTileClick({ x: 14, y: 9 });

    expect(runtime.getSnapshot().state.transit.routes[0]).toEqual(committed);
    await flushPromises();
    await runtime.saveRouteDraft();
    expect(runtime.getSnapshot().state.transit.routes[0].stopIds).toEqual([
      "stop-001",
      "stop-003",
    ]);
    expect(backend.intents).toEqual([
      {
        type: "updateRoute",
        routeId: "route-001",
        expectedRevision: 0,
        pattern: "loop",
        waypointIds: ["stop-001", "stop-003"],
      },
    ]);
  });

  it("selects a retained missing draft handle without changing or previewing the draft", async () => {
    const initial = routeSnapshotWithRoute();
    const missing = {
      ...initial,
      transit: {
        ...initial.transit,
        stops: initial.transit.stops.map((node) =>
          node.id === "stop-002"
            ? { ...node, status: "missing" as const }
            : node,
        ),
      },
    };
    const base = backendSpy(missing);
    const previewRoute = vi.fn(async (request) =>
      routePreview(request.generation, request.waypointIds),
    );
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: { ...base, previewRoute },
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    const before = runtime.getSnapshot().ui.routeDraft;

    runtime.handleTileClick({ x: 14, y: 8 });

    expect(runtime.getSnapshot().ui.routeDraft).toMatchObject({
      waypointIds: before?.waypointIds,
      generation: before?.generation,
      selectedIndex: 1,
    });
    expect(previewRoute).toHaveBeenCalledTimes(1);
  });

  it("selects a route handle from any occupied terminal footprint tile", async () => {
    const initial = routeSnapshotWithRoute();
    const terminalSnapshot: RustGameSnapshot = {
      ...initial,
      buildings: [
        {
          id: "building-terminal",
          type: "busTerminal",
          origin: { x: 14, y: 7 },
          rotation: 0,
          occupiedTiles: [
            { x: 14, y: 7 },
            { x: 15, y: 7 },
            { x: 16, y: 7 },
            { x: 14, y: 8 },
            { x: 15, y: 8 },
            { x: 16, y: 8 },
          ],
          placedAt: 0,
          transitNodeId: "stop-001",
        },
      ],
      transit: {
        ...initial.transit,
        stops: initial.transit.stops.map((stop) =>
          stop.id === "stop-001"
            ? { ...stop, kind: "busTerminal" as const }
            : stop,
        ),
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: connectedRouteBackend(terminalSnapshot),
    });

    runtime.startRouteEdit("route-001");
    await flushPromises();
    const before = runtime.getSnapshot().ui.routeDraft;

    runtime.handleTileClick({ x: 15, y: 8 });

    expect(runtime.getSnapshot().ui.routeDraft).toMatchObject({
      waypointIds: before?.waypointIds,
      generation: before?.generation,
      selectedIndex: 0,
    });
  });

  it("applies editor transforms immediately and re-requests Rust previews", async () => {
    const base = backendSpy(routeSnapshotWithRoute());
    const previewRoute = vi.fn(async (request) =>
      routePreview(request.generation, request.waypointIds),
    );
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: { ...base, previewRoute },
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();

    runtime.selectRouteWaypoint(1, "replace");
    runtime.moveRouteWaypoint(-1);
    runtime.reverseRouteDraft();
    runtime.setRoutePattern("shuttle");
    runtime.selectRouteWaypoint(1, "replace");
    runtime.removeRouteWaypoint();

    expect(runtime.getSnapshot().ui.routeDraft).toMatchObject({
      pattern: "shuttle",
      waypointIds: ["stop-002"],
      selectedIndex: 0,
      generation: 4,
      previewPending: true,
      preview: null,
    });
    // 5 calls: startRouteEdit (1) + move/reverse/setPattern/remove (4).
    // The two selectRouteWaypoint calls are selection-only (no generation
    // bump) and correctly skip the redundant no-op preview IPC.
    expect(previewRoute).toHaveBeenCalledTimes(5);
  });

  it("surfaces and clears a typed invalid waypoint selection error", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: connectedRouteBackend(),
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    const draft = runtime.getSnapshot().ui.routeDraft;

    const invalid = runtime.selectRouteWaypoint(99, "replace");

    expect(invalid.ui.routeDraft).toBe(draft);
    expect(invalid.ui.routePreviewError).toEqual({
      code: "invalidRouteDraftInteraction",
      context: { operation: "selectWaypoint", waypointIndex: 99 },
    });

    const valid = runtime.selectRouteWaypoint(1, "replace");
    expect(valid.ui.routePreviewError).toBeNull();
  });

  it("silently ignores selecting the already-current waypoint interaction", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: connectedRouteBackend(),
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    const before = runtime.getSnapshot();

    const unchanged = runtime.selectRouteWaypoint(null, "append");

    expect(unchanged.ui).toBe(before.ui);
    expect(unchanged.ui.routePreviewError).toBeNull();
  });

  it("keeps a local interaction error when an older preview resolves", async () => {
    const previews = deferredPreviewBackend(routeSnapshotWithRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });
    runtime.startRouteEdit("route-001");
    runtime.selectRouteWaypoint(99, "replace");

    previews.resolveRoute(0, routePreview(0, ["stop-001", "stop-002"]));
    await flushPromises();

    expect(runtime.getSnapshot().ui.routePreviewError).toEqual({
      code: "invalidRouteDraftInteraction",
      context: { operation: "selectWaypoint", waypointIndex: 99 },
    });
  });

  it("preserves an incompatible-click error across a pending preview resolution", async () => {
    // Snapshot with a bus route and a metro station at a tile with no stop,
    // so clicking the station while editing the bus route yields
    // `incompatibleRouteNode`.
    const snapshotWithStation = fullRustSnapshot({
      map: routeMap(),
      transit: {
        stops: [
          createStop("stop-001", { x: 14, y: 7 }),
          createStop("stop-002", { x: 14, y: 8 }),
        ],
        stations: [
          {
            id: "station-001",
            status: "present",
            position: { x: 10, y: 5 },
            platforms: [
              {
                id: "station-001-p0",
                label: "A",
                capacity: 300,
                routeIds: [],
              },
            ],
          },
        ],
        routes: [
          {
            id: "route-001",
            name: "Bus 1",
            color: "#2563eb",
            stopIds: ["stop-001", "stop-002"],
            vehicleIds: [],
            active: true,
            pattern: "loop",
            revision: 0,
            legs: [],
            pathBroken: false,
            targetHeadwaySeconds: null,
          },
        ],
        metroLines: [],
        vehicles: [],
      },
    });
    const previews = deferredPreviewBackend(snapshotWithStation);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });
    runtime.startRouteEdit("route-001");
    // The preview for generation 0 is now pending.
    expect(runtime.getSnapshot().ui.routeDraft?.previewPending).toBe(true);

    // Click the metro station tile — incompatible with a bus route draft.
    runtime.handleTileClick({ x: 10, y: 5 });

    // The click error must surface immediately, even while the preview is
    // still pending (not hidden behind "Checking route…").
    const pendingSnapshot = runtime.getSnapshot();
    expect(pendingSnapshot.ui.routePreviewError).toEqual({
      code: "incompatibleRouteNode",
      context: { nodeId: "station-001", affectedRouteIds: [] },
    });
    expect(pendingSnapshot.shell.routeDraft?.previewStatus).toBe("rejected");
    expect(pendingSnapshot.shell.routeDraft?.previewMessage).toBe(
      "Choose a stop or station that matches this route.",
    );

    // Resolve the pending preview — the transient click error must survive.
    previews.resolveRoute(0, routePreview(0, ["stop-001", "stop-002"]));
    await flushPromises();

    const resolvedSnapshot = runtime.getSnapshot();
    expect(resolvedSnapshot.ui.routePreviewError).toEqual({
      code: "incompatibleRouteNode",
      context: { nodeId: "station-001", affectedRouteIds: [] },
    });
    expect(resolvedSnapshot.shell.routeDraft?.previewStatus).toBe("rejected");
    expect(resolvedSnapshot.shell.routeDraft?.previewMessage).toBe(
      "Choose a stop or station that matches this route.",
    );
  });

  it("keeps a transient incompatible-click error when a deferred one-stop preview resolves TooFew", async () => {
    // D1 regression: a one-stop create draft is expected progress, so Rust
    // deliberately returns `tooFewRouteNodes` with no legs. That resolution
    // must not overwrite an incompatible-click error made while the preview
    // was pending, and the incomplete draft stays neutral (not red) with
    // Save still disabled until a valid interaction resumes the draft.
    const snapshotWithStation = fullRustSnapshot({
      map: routeMap(),
      transit: {
        stops: [
          createStop("stop-001", { x: 14, y: 7 }),
          createStop("stop-002", { x: 14, y: 8 }),
        ],
        stations: [
          {
            id: "station-001",
            status: "present",
            position: { x: 10, y: 5 },
            platforms: [
              {
                id: "station-001-p0",
                label: "A",
                capacity: 300,
                routeIds: [],
              },
            ],
          },
        ],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
    const previews = deferredPreviewBackend(snapshotWithStation);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });

    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    expect(runtime.getSnapshot().ui.routeDraft?.waypointIds).toEqual([
      "stop-001",
    ]);
    expect(runtime.getSnapshot().ui.routeDraft?.previewPending).toBe(true);

    // Click the metro station tile — incompatible with a bus route draft —
    // before the pending one-stop preview returns.
    runtime.handleTileClick({ x: 10, y: 5 });
    expect(runtime.getSnapshot().ui.routePreviewError).toEqual({
      code: "incompatibleRouteNode",
      context: { nodeId: "station-001", affectedRouteIds: [] },
    });

    // Resolve the pending preview with the expected TooFew rejection.
    previews.resolveRoute(1, tooFewRoutePreview(1));
    await flushPromises();

    const resolved = runtime.getSnapshot();
    expect(resolved.ui.routePreviewError).toEqual({
      code: "incompatibleRouteNode",
      context: { nodeId: "station-001", affectedRouteIds: [] },
    });
    // The authoritative TooFew response is still stored unchanged.
    expect(resolved.ui.routeDraft?.preview).toEqual(tooFewRoutePreview(1));
    // The click error remains shown (the selector must not reinterpret it),
    // and Save stays disabled.
    expect(resolved.shell.routeDraft?.previewMessage).toBe(
      "Choose a stop or station that matches this route.",
    );
    expect(resolved.shell.routeDraft?.canSave).toBe(false);

    // A generation-stable interaction — selecting the existing waypoint —
    // clears the transient click error without changing the preview
    // generation, revealing the neutral one-stop hint on the same settled
    // TooFew preview; Save stays disabled.
    runtime.selectRouteWaypoint(0, "append");
    const resumed = runtime.getSnapshot();
    expect(resumed.ui.routePreviewError).toBeNull();
    expect(resumed.ui.routeDraft?.generation).toBe(1);
    expect(resumed.ui.routeDraft?.previewPending).toBe(false);
    expect(resumed.ui.routeDraft?.preview).toEqual(tooFewRoutePreview(1));
    expect(resumed.shell.routeDraft?.previewMessage).toBe(
      "1 of 2 stops. Add one more stop and the route appears on the map.",
    );
    expect(resumed.shell.routeDraft?.canSave).toBe(false);
  });

  it("replaces a transient click error with a persistent routeChangedWhileEditing rejection when the preview resolves stale", async () => {
    // P2 regression: when a preview resolves with `routeChangedWhileEditing`
    // while a transient click error (incompatibleRouteNode) is stored, the
    // persistent rejection must override the transient error. Otherwise a
    // subsequent valid selection click clears the transient error and
    // permanently hides the stale-revision rejection — Save disabled, Reload
    // unavailable, message reads "Add at least two waypoints."
    const snapshotWithStation = fullRustSnapshot({
      map: routeMap(),
      transit: {
        stops: [
          createStop("stop-001", { x: 14, y: 7 }),
          createStop("stop-002", { x: 14, y: 8 }),
        ],
        stations: [
          {
            id: "station-001",
            status: "present",
            position: { x: 10, y: 5 },
            platforms: [
              {
                id: "station-001-p0",
                label: "A",
                capacity: 300,
                routeIds: [],
              },
            ],
          },
        ],
        routes: [
          {
            id: "route-001",
            name: "Bus 1",
            color: "#2563eb",
            stopIds: ["stop-001", "stop-002"],
            vehicleIds: [],
            active: true,
            pattern: "loop",
            revision: 0,
            legs: [],
            pathBroken: false,
            targetHeadwaySeconds: null,
          },
        ],
        metroLines: [],
        vehicles: [],
      },
    });
    const previews = deferredPreviewBackend(snapshotWithStation);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });
    runtime.startRouteEdit("route-001");
    // The preview for generation 0 is now pending.
    expect(runtime.getSnapshot().ui.routeDraft?.previewPending).toBe(true);

    // Click the metro station tile — incompatible with a bus route draft.
    runtime.handleTileClick({ x: 10, y: 5 });
    expect(runtime.getSnapshot().ui.routePreviewError).toEqual({
      code: "incompatibleRouteNode",
      context: { nodeId: "station-001", affectedRouteIds: [] },
    });

    // Resolve the pending preview with a stale-revision rejection. Rust
    // returns this before populating any legs.
    previews.resolveRoute(0, {
      generation: 0,
      legs: [],
      totalTravelSeconds: 0,
      turnSummary: {
        straight: 0,
        rightTurn: 0,
        leftTurn: 0,
        uTurn: 0,
        roundaboutEntry: 0,
      },
      missingWaypointIds: [],
      warnings: [],
      rejection: {
        code: "routeChangedWhileEditing" as const,
        context: {
          routeId: "route-001",
          expectedRevision: 0,
          actualRevision: 1,
          affectedRouteIds: ["route-001"],
        },
      },
      initialFleet: null,
    });
    await flushPromises();

    // The persistent rejection must override the transient click error.
    const staleSnapshot = runtime.getSnapshot();
    expect(staleSnapshot.ui.routePreviewError?.code).toBe(
      "routeChangedWhileEditing",
    );
    expect(staleSnapshot.shell.routeDraft?.canSave).toBe(false);
    expect(staleSnapshot.shell.routeDraft?.canReload).toBe(true);
    expect(staleSnapshot.shell.routeDraft?.previewMessage).toBe(
      "Saved route changed. Reload the latest revision.",
    );

    // Click a valid existing waypoint (selection-only, generation-stable).
    // This must NOT clear the persistent rejection or request a new preview.
    runtime.handleTileClick({ x: 14, y: 7 });
    const finalSnapshot = runtime.getSnapshot();
    expect(finalSnapshot.ui.routePreviewError?.code).toBe(
      "routeChangedWhileEditing",
    );
    expect(finalSnapshot.shell.routeDraft?.canSave).toBe(false);
    expect(finalSnapshot.shell.routeDraft?.canReload).toBe(true);
    expect(finalSnapshot.shell.routeDraft?.previewMessage).toBe(
      "Saved route changed. Reload the latest revision.",
    );
  });

  it("surfaces typed errors for invalid remove and move operations", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: connectedRouteBackend(),
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();

    expect(runtime.removeRouteWaypoint().ui.routePreviewError).toEqual({
      code: "invalidRouteDraftInteraction",
      context: { operation: "removeWaypoint", waypointIndex: null },
    });

    runtime.selectRouteWaypoint(0, "replace");
    expect(runtime.moveRouteWaypoint(-1).ui.routePreviewError).toEqual({
      code: "invalidRouteDraftInteraction",
      context: {
        operation: "moveWaypoint",
        waypointIndex: 0,
        delta: -1,
      },
    });

    const valid = runtime.moveRouteWaypoint(1);
    expect(valid.ui.routePreviewError).toBeNull();
  });

  it("keeps the draft after typed rejection or host failure", async () => {
    for (const outcome of [
      { kind: "rejection" as const, code: "disconnectedLeg" as const },
      {
        kind: "rejection" as const,
        code: "routeChangedWhileEditing" as const,
      },
      { kind: "failure" as const },
    ]) {
      const base = connectedRouteBackend();
      const backend: GameBackend = {
        ...base,
        async dispatch(_intent) {
          if (outcome.kind === "failure") {
            throw new Error("host unavailable");
          }
          return {
            update: createPresentationUpdate(routeSnapshotWithRoute(), false),
            applied: false,
            rejection: {
              code: outcome.code,
              context: { affectedRouteIds: ["route-001"] },
            },
          };
        },
      };
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });
      runtime.startRouteEdit("route-001");
      await flushPromises();
      const before = runtime.getSnapshot().ui.routeDraft;

      await runtime.saveRouteDraft();

      expect(runtime.getSnapshot().ui.routeDraft).toMatchObject({
        source: before?.source,
        waypointIds: before?.waypointIds,
      });
    }
  });

  it("does not clear a newer draft when an older Save resolves", async () => {
    const saves = deferredDispatchBackend(routeSnapshotWithRoute());
    const backend: GameBackend = {
      ...saves,
      async previewRoute(request) {
        return routePreview(request.generation, request.waypointIds);
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    const save = runtime.saveRouteDraft();
    await Promise.resolve();
    runtime.selectRouteWaypoint(0, "replace");
    runtime.handleTileClick({ x: 14, y: 9 });

    await saves.resolveNext();
    await save;

    expect(runtime.getSnapshot().ui.routeDraft?.waypointIds[0]).toBe(
      "stop-003",
    );
  });

  it("does not clear a replacement draft with the same source and generation", async () => {
    const saves = deferredDispatchBackend(routeSnapshotWithRoute());
    const backend: GameBackend = {
      ...saves,
      async previewRoute(request) {
        return routePreview(request.generation, request.waypointIds);
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    const oldInstance = runtime.getSnapshot().ui.routeDraft!.instanceId;
    const save = runtime.saveRouteDraft();
    await Promise.resolve();
    runtime.cancelRouteDraft();
    runtime.startRouteEdit("route-001");
    const replacement = runtime.getSnapshot().ui.routeDraft!;
    expect(replacement.generation).toBe(0);
    expect(replacement.instanceId).not.toBe(oldInstance);

    await saves.resolveNext();
    await save;

    expect(runtime.getSnapshot().ui.routeDraft?.instanceId).toBe(
      replacement.instanceId,
    );
  });

  it("does not attach an old Save rejection to a replacement draft", async () => {
    const saves = deferredDispatchBackend(routeSnapshotWithRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: saves,
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    const save = runtime.saveRouteDraft();
    await Promise.resolve();
    runtime.cancelRouteDraft();
    runtime.startRouteEdit("route-001");
    saves.rejectNextDispatchWith({
      code: "routeChangedWhileEditing",
      context: { routeId: "route-001", affectedRouteIds: ["route-001"] },
    });

    await saves.resolveNext();
    await save;

    const snapshot = runtime.getSnapshot();
    expect(snapshot.rejection).toBeNull();
    expect(snapshot.backendError).toBeNull();
    expect(snapshot.shell.routeDraft?.canReload).toBe(false);
  });

  it("does not attach an old Save host error to a replacement draft", async () => {
    const saves = deferredDispatchBackend(routeSnapshotWithRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: saves,
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    const save = runtime.saveRouteDraft();
    await Promise.resolve();
    runtime.cancelRouteDraft();
    runtime.startRouteEdit("route-001");
    saves.failNextDispatch(new Error("old save unavailable"));

    await saves.resolveNext();
    await save;

    const snapshot = runtime.getSnapshot();
    expect(snapshot.rejection).toBeNull();
    expect(snapshot.backendError).toBeNull();
    expect(snapshot.shell.routeDraft?.canReload).toBe(false);
  });

  it("Cancel and Escape discard only the draft", async () => {
    for (const cancel of [
      (runtime: RuntimeController) => runtime.cancelRouteDraft(),
      (runtime: RuntimeController) => runtime.handleEscape(),
    ]) {
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend: connectedRouteBackend(),
      });
      const committed = structuredClone(
        runtime.getSnapshot().state.transit.routes,
      );
      runtime.startRouteEdit("route-001");

      cancel(runtime);

      expect(runtime.getSnapshot().ui.routeDraft).toBeNull();
      expect(runtime.getSnapshot().state.transit.routes).toEqual(committed);
    }
  });

  it("keeps the route tool and Lines editor after Save rejection or Reload", async () => {
    const initial = routeSnapshotWithRoute();
    const latest = {
      ...initial,
      transit: {
        ...initial.transit,
        routes: initial.transit.routes.map((route) => ({
          ...route,
          revision: 9,
        })),
      },
    };
    const base = connectedRouteBackend(initial);
    const backend: GameBackend = {
      ...base,
      async dispatch(intent) {
        if (intent.type === "setRouteActive") {
          // An applied superseding edit delivers the newest scene (revision 9);
          // rejected dispatches are frame-only under the presentation wire.
          return {
            update: createPresentationUpdate(latest),
            applied: true,
            rejection: null,
          };
        }
        if (intent.type === "updateRoute") {
          return {
            update: createPresentationUpdate(latest, false),
            applied: false,
            rejection: {
              code: "routeChangedWhileEditing",
              context: {
                routeId: "route-001",
                expectedRevision: 0,
                actualRevision: 9,
                affectedRouteIds: ["route-001"],
              },
            },
          };
        }
        return base.dispatch(intent);
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    // A superseding applied edit bumps the live route revision while the
    // stale draft (expectedRevision 0) is still open.
    await runtime.toggleRouteActive("route-001");
    await flushPromises();
    await runtime.saveRouteDraft();
    expect(runtime.getSnapshot().ui).toMatchObject({
      activeTool: "busRoute",
      activeCommandDestination: "lines",
    });

    runtime.reloadRouteDraft();

    expect(runtime.getSnapshot().ui).toMatchObject({
      activeTool: "busRoute",
      activeCommandDestination: "lines",
    });
    expect(runtime.getSnapshot().ui.routeDraft?.source).toEqual({
      kind: "edit",
      routeId: "route-001",
      expectedRevision: 9,
    });
  });

  it("Reload is a no-op without a matching stale edit rejection", async () => {
    const base = connectedRouteBackend();
    const previewRoute = vi.fn(base.previewRoute.bind(base));
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: { ...base, previewRoute },
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    const before = runtime.getSnapshot().ui.routeDraft;

    const snapshot = runtime.reloadRouteDraft();

    expect(snapshot.ui.routeDraft).toBe(before);
    expect(snapshot.rejection).toBeNull();
    expect(previewRoute).toHaveBeenCalledTimes(1);
  });

  it("does not carry a stale rejection into a fresh edit of the same route", async () => {
    const initial = routeSnapshotWithRoute();
    const latest = {
      ...initial,
      transit: {
        ...initial.transit,
        routes: initial.transit.routes.map((route) => ({
          ...route,
          revision: 9,
        })),
      },
    };
    const base = connectedRouteBackend(initial);
    const backend: GameBackend = {
      ...base,
      async dispatch(intent) {
        if (intent.type === "setRouteActive") {
          // Applied superseding edit: delivers the revision-9 scene.
          return {
            update: createPresentationUpdate(latest),
            applied: true,
            rejection: null,
          };
        }
        if (intent.type === "updateRoute") {
          return {
            update: createPresentationUpdate(latest, false),
            applied: false,
            rejection: {
              code: "routeChangedWhileEditing",
              context: {
                routeId: "route-001",
                expectedRevision: 0,
                actualRevision: 9,
                affectedRouteIds: ["route-001"],
              },
            },
          };
        }
        return base.dispatch(intent);
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.startRouteEdit("route-001");
    await flushPromises();
    // Applied superseding edit bumps the live revision while the stale draft
    // (expectedRevision 0) is still open.
    await runtime.toggleRouteActive("route-001");
    await flushPromises();
    await runtime.saveRouteDraft();
    runtime.cancelRouteDraft();

    runtime.startRouteEdit("route-001");
    const fresh = runtime.getSnapshot();

    expect(fresh.ui.routeDraft?.source).toEqual({
      kind: "edit",
      routeId: "route-001",
      expectedRevision: 9,
    });
    expect(fresh.rejection).toBeNull();
    expect(fresh.shell.routeDraft?.canReload).toBe(false);

    const afterReload = runtime.reloadRouteDraft();
    expect(afterReload.ui.routeDraft).toBe(fresh.ui.routeDraft);
  });

  it("Reload honours a stale flag that only survives on the draft preview", async () => {
    const previews = deferredPreviewBackend(routeSnapshotWithRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });
    runtime.startRouteEdit("route-001");
    previews.resolveRoute(0, {
      ...routePreview(0, ["stop-001", "stop-002"]),
      rejection: {
        code: "routeChangedWhileEditing",
        context: {
          routeId: "route-001",
          expectedRevision: 0,
          actualRevision: 9,
          affectedRouteIds: ["route-001"],
        },
      },
    });
    await flushPromises();
    // A transient interaction error replaces the route-preview error while
    // the stale flag stays recorded on the draft's own preview.
    runtime.selectRouteWaypoint(5, "replace");
    const armed = runtime.getSnapshot();
    expect(armed.ui.routePreviewError?.code).toBe(
      "invalidRouteDraftInteraction",
    );
    expect(armed.rejection).toBeNull();
    expect(armed.shell.routeDraft?.canReload).toBe(true);

    const draftBefore = armed.ui.routeDraft;
    const reloaded = runtime.reloadRouteDraft();

    expect(reloaded.ui.routeDraft?.source).toEqual({
      kind: "edit",
      routeId: "route-001",
      expectedRevision: 0,
    });
    expect(reloaded.ui.routeDraft?.instanceId).not.toBe(
      draftBefore?.instanceId,
    );
    expect(reloaded.ui.routePreviewError).toBeNull();
  });

  it("Reload retires the stale flag when the edited route no longer exists", async () => {
    const previews = deferredPreviewBackend(routeSnapshotWithRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });
    runtime.startRouteEdit("route-001");
    previews.resolveRoute(0, {
      ...routePreview(0, ["stop-001", "stop-002"]),
      rejection: {
        code: "routeChangedWhileEditing",
        context: {
          routeId: "route-001",
          expectedRevision: 0,
          actualRevision: 9,
          affectedRouteIds: ["route-001"],
        },
      },
    });
    await flushPromises();
    expect(runtime.getSnapshot().shell.routeDraft?.canReload).toBe(true);

    // The route is deleted while its edit draft is still open; the
    // scene-triggered preview refresh stays in flight on purpose — Reload
    // must unstick the stale markers without waiting for it.
    await runtime.deleteRoute("route-001");
    const reloaded = runtime.reloadRouteDraft();

    expect(reloaded.shell.routeDraft?.canReload).toBe(false);
    expect(reloaded.ui.routePreviewError).toBeNull();
    // The world-change refresh already cleared the held preview — including
    // the stale flag that had armed Reload — so nothing stale survives.
    expect(reloaded.ui.routeDraft?.preview).toBeNull();

    // When the refresh answer lands, the editor reports the missing route.
    previews.resolveRoute(1, {
      ...routePreview(1, ["stop-001", "stop-002"]),
      rejection: {
        code: "routeNotFound",
        context: { routeId: "route-001", affectedRouteIds: ["route-001"] },
      },
    });
    await flushPromises();
    expect(runtime.getSnapshot().ui.routePreviewError?.code).toBe(
      "routeNotFound",
    );
  });

  it("successful creation save deploys the initial fleet after the route", async () => {
    const base = backendSpy(routeSnapshot());
    const dispatch = vi.fn(base.dispatch.bind(base));
    const backend: BackendSpy = {
      ...base,
      dispatch,
      async previewRoute(request) {
        return routePreview(request.generation, request.waypointIds);
      },
    };
    const { runtime } = await withTwoStops(backend);
    await flushPromises();

    await runtime.saveRouteDraft();

    expect(dispatch.mock.calls.map(([intent]) => intent)).toEqual([
      {
        type: "createRoute",
        mode: "bus",
        pattern: "loop",
        waypointIds: ["stop-001", "stop-002"],
      },
      { type: "deployInitialFleet", lineId: "route-001" },
    ]);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "assignVehicle" }),
    );
  });

  it("selects the line an accepted create saves, with or without an initial fleet", async () => {
    const noFleetBase = backendSpy(routeSnapshot());
    const noFleetBackend: BackendSpy = {
      ...noFleetBase,
      async previewRoute(request) {
        return {
          ...routePreview(request.generation, request.waypointIds),
          initialFleet: null,
        };
      },
    };
    const noFleet = await withTwoStops(noFleetBackend);
    await flushPromises();

    const savedWithoutFleet = await noFleet.runtime.saveRouteDraft();

    expect(
      noFleetBackend.intents.filter(
        (intent) => intent.type === "deployInitialFleet",
      ),
    ).toHaveLength(0);
    expect(savedWithoutFleet.ui.routeDraft).toBeNull();
    expect(savedWithoutFleet.ui.selectedRouteId).toBe("route-001");
    expect(
      savedWithoutFleet.shell.routes.find((route) => route.id === "route-001")
        ?.selected,
    ).toBe(true);

    const fleet = await withTwoStops(backendSpy(routeSnapshot()));
    await flushPromises();

    const savedWithFleet = await fleet.runtime.saveRouteDraft();

    expect(savedWithFleet.ui.selectedRouteId).toBe("route-001");
    expect(
      savedWithFleet.shell.routes.find((route) => route.id === "route-001")
        ?.service.assignedFleet,
    ).toBe(2);
  });

  it("does not select a create whose save was rejected or superseded", async () => {
    const rejectedBase = backendSpy(routeSnapshot());
    const rejectedBackend: BackendSpy = {
      ...rejectedBase,
      async dispatch(intent) {
        if (intent.type === "createRoute") {
          return {
            update: createPresentationUpdate(
              rejectedBase.snapshotInternal(),
              false,
            ),
            applied: false,
            rejection: TEST_REJECTION,
          };
        }
        return rejectedBase.dispatch(intent);
      },
    };
    const { runtime: rejectedRuntime } = await withTwoStops(rejectedBackend);
    await flushPromises();

    const rejected = await rejectedRuntime.saveRouteDraft();
    expect(rejected.ui.selectedRouteId).toBeNull();

    const deferred = deferredDispatchBackend(routeSnapshot());
    const supersededBackend: BackendSpy = {
      ...deferred,
      async previewRoute(request) {
        return {
          ...routePreview(request.generation, request.waypointIds),
          initialFleet: null,
        };
      },
    };
    const { runtime: supersededRuntime } =
      await withTwoStops(supersededBackend);
    await flushPromises();

    const save = supersededRuntime.saveRouteDraft();
    await Promise.resolve();
    supersededRuntime.cancelRouteDraft();
    supersededRuntime.setTool("busRoute");
    await deferred.resolveNext();
    await save;

    const superseded = supersededRuntime.getSnapshot();
    expect(superseded.state.transit.routes).toHaveLength(1);
    expect(superseded.ui.routeDraft).not.toBeNull();
    expect(superseded.ui.selectedRouteId).toBeNull();
  });

  it("matches independently computed real-core preview and committed route legs", async () => {
    const backend = await createWasmBackend();
    const roadPoints = Array.from({ length: 9 }, (_, index) => ({
      x: index + 3,
      y: 4,
    }));
    const road = await backend.dispatch({
      type: "layRoadLine",
      points: roadPoints,
      preset: "twoWay",
    });
    expect(road.applied).toBe(true);

    const firstStop = await backend.dispatch({
      type: "addBusStop",
      point: { x: 3, y: 3 },
    });
    expect(firstStop.applied).toBe(true);
    const secondStop = await backend.dispatch({
      type: "addBusStop",
      point: { x: 11, y: 3 },
    });
    expect(secondStop.applied).toBe(true);
    const presented = await backend.presentation();
    const waypointIds = presented.scene!.stops.map((stop) => stop.id);
    expect(waypointIds).toHaveLength(2);

    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      backend,
    });
    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 3, y: 3 });
    runtime.handleTileClick({ x: 11, y: 3 });
    await flushPromises();

    const preview = runtime.getSnapshot().ui.routeDraft?.preview;
    if (preview === null || preview === undefined) {
      throw new Error("real core route preview did not settle");
    }
    expect(preview.legs).toHaveLength(2);
    expect(preview.legs.every((leg) => leg.status === "connected")).toBe(true);

    await runtime.saveRouteDraft();

    const committed = runtime.getSnapshot().state.transit.routes.at(-1);
    if (committed === undefined) {
      throw new Error("real core route save did not commit");
    }
    expect(committed.legs).toHaveLength(preview.legs.length);
    expect(committed.legs).not.toBe(preview.legs);
    expect(committed.legs.map(routeLegProjection)).toEqual(
      preview.legs.map(routeLegProjection),
    );
    // New routes carry the Rust default: 100 sim s = 2 game hours.
    expect(committed.targetHeadwaySeconds).toBe(100);
    expect(committed.vehicleIds.length).toBeGreaterThan(0);
  });

  it("surfaces an initial fleet host failure after Save commits the route", async () => {
    const base = await createWasmBackend();
    const road = await base.dispatch({
      type: "layRoadLine",
      points: Array.from({ length: 9 }, (_, index) => ({ x: index + 3, y: 4 })),
      preset: "twoWay",
    });
    expect(road.applied).toBe(true);
    for (const point of [
      { x: 3, y: 3 },
      { x: 11, y: 3 },
    ]) {
      const stop = await base.dispatch({ type: "addBusStop", point });
      expect(stop.applied).toBe(true);
    }
    const backend: GameBackend = {
      ...base,
      async dispatch(intent) {
        if (intent.type === "deployInitialFleet") {
          throw new Error("fleet deployment unavailable");
        }
        return base.dispatch(intent);
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      initialCity: {
        id: "city-route-save",
        name: "Route Save City",
        createdAt: "2026-08-08T09:00:00.000Z",
        templateId: "crossroads" as const,
        savedAt: "2026-08-08T09:30:00.000Z",
        chapter: null,
      },
    });
    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 3, y: 3 });
    runtime.handleTileClick({ x: 11, y: 3 });
    await flushPromises();

    await runtime.saveRouteDraft();

    const snapshot = runtime.getSnapshot();
    const savedRoute = snapshot.state.transit.routes.at(-1);
    // New routes carry the Rust default: 100 sim s = 2 game hours.
    expect(savedRoute?.targetHeadwaySeconds).toBe(100);
    expect(savedRoute?.vehicleIds).toHaveLength(0);
    expect(snapshot.state.transit.vehicles).toHaveLength(0);
    expect(snapshot.persistence.dirty).toBe(true);
    expect(snapshot.persistence.playerDirty).toBe(true);
    expect(snapshot.ui.routeDraft).toBeNull();
    expect(snapshot.backendError).toBe("fleet deployment unavailable");
    expect(snapshot.rejection).toBeNull();
    expect(snapshot.shell.actionFeedback).toBeNull();
  });

  it("creates and deploys a Metro line through Save", async () => {
    const initial = fullRustSnapshot({
      map: routeMap(),
      transit: {
        stops: [],
        stations: [
          {
            id: "station-001",
            status: "present",
            position: { x: 14, y: 7 },
            platforms: [
              { id: "station-001-p0", label: "A", capacity: 300, routeIds: [] },
            ],
          },
          {
            id: "station-002",
            status: "present",
            position: { x: 14, y: 8 },
            platforms: [
              { id: "station-002-p0", label: "A", capacity: 300, routeIds: [] },
            ],
          },
        ],
        routes: [],
        metroLines: [],
        vehicles: [],
      },
    });
    const backend = backendSpy(initial);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("metroLine");
    runtime.handleTileClick({ x: 14, y: 7 });
    runtime.handleTileClick({ x: 14, y: 8 });
    await flushPromises();

    await runtime.saveRouteDraft();

    expect(backend.intents.map((intent) => intent.type)).toEqual([
      "createRoute",
      "deployInitialFleet",
    ]);
    expect(
      runtime.getSnapshot().state.transit.metroLines[0].vehicleIds,
    ).toHaveLength(2);
  });

  it("keeps a created Bus line and manual Deploy fallback after budget rejection", async () => {
    const base = await createWasmBackend();
    const road = await base.dispatch({
      type: "layRoadLine",
      points: Array.from({ length: 9 }, (_, index) => ({ x: index + 3, y: 4 })),
      preset: "twoWay",
    });
    expect(road.applied).toBe(true);
    for (const point of [
      { x: 3, y: 3 },
      { x: 11, y: 3 },
    ]) {
      const stop = await base.dispatch({ type: "addBusStop", point });
      expect(stop.applied).toBe(true);
    }
    const backend: GameBackend = {
      ...base,
      async dispatch(intent) {
        if (intent.type === "deployInitialFleet") {
          return {
            update: await base.presentation(),
            applied: false,
            rejection: {
              code: "insufficientBudget",
              context: {
                requiredBudget: 800,
                availableBudget: 0,
                affectedRouteIds: [intent.lineId],
              },
            },
          };
        }
        return base.dispatch(intent);
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 3, y: 3 });
    runtime.handleTileClick({ x: 11, y: 3 });
    await flushPromises();

    const published: RuntimeSnapshot[] = [];
    runtime.subscribe((snapshot) => published.push(snapshot));
    await runtime.saveRouteDraft();

    const snapshot = runtime.getSnapshot();
    const route = snapshot.state.transit.routes[0];
    const row = snapshot.shell.routes[0];
    // New routes carry the Rust default: 100 sim s = 2 game hours.
    expect(route.targetHeadwaySeconds).toBe(100);
    expect(route.vehicleIds).toEqual([]);
    expect(snapshot.state.transit.vehicles).toHaveLength(0);
    expect(snapshot.ui.routeDraft).toBeNull();
    expect(snapshot.rejection).toEqual({
      code: "insufficientBudget",
      context: {
        requiredBudget: 800,
        availableBudget: 0,
        affectedRouteIds: [route.id],
        savedWithoutFleet: true,
      },
    });
    expect(snapshot.shell.actionFeedback?.message).toBe(
      "Saved without fleet: Needs $800; only $0 is available.",
    );
    expect(published.at(-1)?.shell.actionFeedback?.message).toBe(
      "Saved without fleet: Needs $800; only $0 is available.",
    );
    // No intermediate alert: the untagged insufficient-budget message must
    // never reach any published snapshot — the deployment result is tagged
    // before its single publish.
    for (const publishedSnapshot of published) {
      const message = publishedSnapshot.shell.actionFeedback?.message;
      if (message !== undefined && message !== null) {
        expect(message.startsWith("Saved without fleet")).toBe(true);
      }
    }
    expect(row).toMatchObject({
      status: { primary: "noFleet" },
      service: { targetHeadwaySeconds: 100, assignedFleet: 0 },
    });
    expect(row.service.requiredFleet).not.toBeNull();
  });

  it("suppresses a deployment rejection the editor already warned about", async () => {
    const base = backendSpy(routeSnapshot());
    const quoted = {
      vehicles: 3,
      targetHeadwaySeconds: 600,
      cost: 1_000_000,
      estimatedDailyOperatingCost: 1_200,
    };
    let deployAttempts = 0;
    const backend: BackendSpy = {
      ...base,
      async previewRoute(request) {
        return {
          ...routePreview(request.generation, request.waypointIds),
          initialFleet: quoted,
        };
      },
      async dispatch(intent) {
        if (intent.type === "deployInitialFleet") {
          deployAttempts += 1;
          return {
            update: createPresentationUpdate(base.snapshotInternal(), false),
            applied: false,
            rejection: {
              code: "insufficientBudget",
              context: {
                requiredBudget: quoted.cost,
                availableBudget: 120_000,
                affectedRouteIds: [intent.lineId],
              },
            },
          };
        }
        return base.dispatch(intent);
      },
    };
    const { runtime } = await withTwoStops(backend);
    await flushPromises();

    const published: RuntimeSnapshot[] = [];
    runtime.subscribe((snapshot) => published.push(snapshot));
    const saved = await runtime.saveRouteDraft();

    // Save still creates the line and still attempts the authoritative
    // deployment; only the expected feedback is suppressed.
    expect(deployAttempts).toBe(1);
    expect(saved.ui.routeDraft).toBeNull();
    expect(saved.ui.selectedRouteId).toBe("route-001");
    expect(saved.rejection).toBeNull();
    expect(saved.shell.actionFeedback).toBeNull();
    for (const publishedSnapshot of published) {
      expect(publishedSnapshot.rejection?.code).not.toBe("insufficientBudget");
      expect(publishedSnapshot.shell.actionFeedback?.source).not.toBe(
        "rejection",
      );
    }
    const route = saved.state.transit.routes.find(
      (candidate) => candidate.id === "route-001",
    );
    expect(route?.vehicleIds).toEqual([]);
  });

  it("commits a deferred deployment with the UI current at completion", async () => {
    const base = backendSpy(routeSnapshot());
    const deferredDeploys: Array<(result: GameplayUpdateResult) => void> = [];
    let deployPending = false;
    const backend: BackendSpy = {
      ...base,
      dispatch(intent) {
        if (intent.type === "deployInitialFleet") {
          // Hold the deployment open so the test can mutate the draft while
          // it is pending — the completion must not restore the UI captured
          // before this await.
          deployPending = true;
          return new Promise<GameplayUpdateResult>((resolve) => {
            deferredDeploys.push(resolve);
          });
        }
        return base.dispatch(intent);
      },
    };
    const { runtime } = await withTwoStops(backend);
    await flushPromises();

    const saving = runtime.saveRouteDraft();
    for (let i = 0; i < 100 && !deployPending; i += 1) {
      await flushPromises();
    }
    expect(deployPending).toBe(true);

    // While the deployment is pending, the player opens a replacement draft.
    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    await flushPromises();
    const replacement = runtime.getSnapshot().ui.routeDraft;
    expect(replacement).not.toBeNull();

    // The deployment completes later and must commit with the UI current at
    // completion: the replacement draft survives and the fleet lands.
    const deployResult = await base.dispatch({
      type: "deployInitialFleet",
      lineId: "route-001",
    });
    deferredDeploys[0]?.(deployResult);
    const final = await saving;

    expect(final.ui.routeDraft?.instanceId).toBe(replacement?.instanceId);
    expect(final.ui.routeDraft?.waypointIds).toEqual(replacement?.waypointIds);
    expect(
      final.state.transit.routes.find(
        (candidate) => candidate.id === "route-001",
      )?.vehicleIds,
    ).toHaveLength(2);
  });

  it("does not resurrect feedback dismissed while a deferred deployment waits", async () => {
    const base = backendSpy(routeSnapshot());
    const quoted = {
      vehicles: 3,
      targetHeadwaySeconds: 600,
      cost: 1_000_000,
      estimatedDailyOperatingCost: 1_200,
    };
    const deferredDeploys: Array<(result: GameplayUpdateResult) => void> = [];
    let deployPending = false;
    const backend: BackendSpy = {
      ...base,
      async previewRoute(request) {
        return {
          ...routePreview(request.generation, request.waypointIds),
          initialFleet: quoted,
        };
      },
      dispatch(intent) {
        if (intent.type === "deployInitialFleet") {
          // Hold the deployment open so the test can dismiss feedback
          // while it waits; completion must not restore pre-await state.
          deployPending = true;
          return new Promise<GameplayUpdateResult>((resolve) => {
            deferredDeploys.push(resolve);
          });
        }
        return base.dispatch(intent);
      },
    };
    const { runtime } = await withTwoStops(backend);
    await flushPromises();

    // Unrelated feedback is visible before Save (not owned by the editor,
    // so it survives the accepted create while the deployment waits).
    base.rejectNextDispatch();
    const rejected = await runtime.setSpeed(2);
    expect(rejected.rejection).not.toBeNull();

    const saving = runtime.saveRouteDraft();
    for (let i = 0; i < 100 && !deployPending; i += 1) {
      await flushPromises();
    }
    expect(deployPending).toBe(true);

    // While the deployment waits, the player dismisses the feedback.
    runtime.dismissRejection();
    expect(runtime.getSnapshot().rejection).toBeNull();

    const published: RuntimeSnapshot[] = [];
    runtime.subscribe((snapshot) => published.push(snapshot));
    const deployResult: GameplayUpdateResult = {
      update: createPresentationUpdate(base.snapshotInternal(), false),
      applied: false,
      rejection: {
        code: "insufficientBudget",
        context: {
          requiredBudget: quoted.cost,
          availableBudget: 120_000,
          affectedRouteIds: ["route-001"],
        },
      },
    };
    deferredDeploys[0]?.(deployResult);
    const final = await saving;

    // The expected shortage keeps the CURRENT feedback (dismissed stays
    // dismissed) — it must not resurrect the pre-await rejection.
    expect(final.rejection).toBeNull();
    expect(final.shell.actionFeedback).toBeNull();
    expect(final.ui.routeDraft).toBeNull();
    expect(final.ui.selectedRouteId).toBe("route-001");
    for (const snapshot of published) {
      expect(snapshot.rejection?.code).not.toBe("insufficientBudget");
      expect(snapshot.shell.actionFeedback?.source).not.toBe("rejection");
    }
  });

  it("preserves a deferred roadDirectionNotice when an expected fleet shortage is suppressed", async () => {
    const base = deferredDispatchBackend(routeSnapshotWithRoute());
    const quoted = {
      vehicles: 3,
      targetHeadwaySeconds: 600,
      cost: 1_000_000,
      estimatedDailyOperatingCost: 1_200,
    };
    const backend: DeferredDispatchBackend = {
      ...base,
      async previewRoute(request) {
        return {
          ...routePreview(request.generation, request.waypointIds),
          initialFleet: quoted,
        };
      },
      async dispatch(intent) {
        if (intent.type === "deployInitialFleet") {
          return {
            update: createPresentationUpdate(base.snapshotInternal(), false),
            applied: false,
            rejection: {
              code: "insufficientBudget",
              context: {
                requiredBudget: quoted.cost,
                availableBudget: 120_000,
                affectedRouteIds: [intent.lineId],
              },
            },
          };
        }
        const result = await base.dispatch(intent);
        if (
          intent.type === "cycleRoadDirection" &&
          result.applied &&
          result.update.scene !== null
        ) {
          return {
            ...result,
            update: {
              ...result.update,
              scene: {
                ...result.update.scene,
                routes: result.update.scene.routes.map((route) =>
                  route.id === "route-001"
                    ? { ...route, pathBroken: true }
                    : route,
                ),
              },
            },
          };
        }
        return result;
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    // Queue a one-way change that breaks Bus 1, then open a new route draft
    // before it resolves so roadDirectionNotice stays deferred behind the draft.
    runtime.setTool("road");
    runtime.setRoadPreset("oneWay");
    const cycle = runtime.handleTileClick({ x: 14, y: 7 });
    await flushPromises();

    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    await base.resolveNext();
    await cycle;
    await flushPromises();
    expect(
      runtime.getSnapshot().ui.roadDirectionNotice?.brokenRouteNames,
    ).toEqual(["Bus 1"]);

    const savePromise = runtime.saveRouteDraft();
    await flushPromises();
    await base.resolveNext();
    const saved = await savePromise;

    expect(saved.ui.routeDraft).toBeNull();
    expect(saved.rejection).toBeNull();
    expect(saved.ui.roadDirectionNotice?.brokenRouteNames).toEqual(["Bus 1"]);
    expect(saved.shell.actionFeedback?.source).toBe("roadDirection");
  });

  it("routes Save through the selected service pattern", async () => {
    const backend = connectedRouteBackend(routeSnapshot());
    const { runtime } = await withTwoStops(backend);
    await flushPromises();
    runtime.setRoutePattern("shuttle");
    await flushPromises();

    await runtime.saveRouteDraft();

    expect(backend.intents).toContainEqual({
      type: "createRoute",
      mode: "bus",
      pattern: "shuttle",
      waypointIds: ["stop-001", "stop-002"],
    });
  });

  it("dispatches route save and clears the draft only after Rust accepts it", async () => {
    const backend = backendSpy(routeSnapshot());
    const { runtime } = await withTwoStops(backend);
    expect(runtime.getSnapshot().ui.routeDraft?.waypointIds).toEqual([
      "stop-001",
      "stop-002",
    ]);

    backend.rejectNextDispatch();
    await runtime.saveRouteDraft();
    expect(runtime.getSnapshot().ui.routeDraft?.waypointIds).toEqual([
      "stop-001",
      "stop-002",
    ]);

    await runtime.saveRouteDraft();

    expect(backend.intents).toContainEqual({
      type: "createRoute",
      mode: "bus",
      pattern: "loop",
      waypointIds: ["stop-001", "stop-002"],
    });
    expect(runtime.getSnapshot().ui.routeDraft).toBeNull();
  });

  it("Save creates the route before requesting the initial fleet", async () => {
    const backend = backendSpy(routeSnapshot());
    const { runtime } = await withTwoStops(backend);

    await runtime.saveRouteDraft();

    expect(backend.intents).toEqual([
      {
        type: "createRoute",
        mode: "bus",
        pattern: "loop",
        waypointIds: ["stop-001", "stop-002"],
      },
      { type: "deployInitialFleet", lineId: "route-001" },
    ]);
    expect(backend.intents).not.toContainEqual({
      type: "assignVehicle",
      mode: "bus",
      lineId: "route-001",
    });
  });

  it("saves a connected route without deploying when its fleet quote is unavailable", async () => {
    const base = backendSpy(routeSnapshot());
    const backend: BackendSpy = {
      ...base,
      async previewRoute(request) {
        return {
          ...routePreview(request.generation, request.waypointIds),
          initialFleet: null,
        };
      },
    };
    const { runtime } = await withTwoStops(backend);
    await flushPromises();

    await runtime.saveRouteDraft();

    expect(runtime.getSnapshot().state.transit.routes).toHaveLength(1);
    expect(runtime.getSnapshot().ui.routeDraft).toBeNull();
    expect(backend.intents.map((intent) => intent.type)).toEqual([
      "createRoute",
    ]);
  });

  it("does not dispatch assignVehicle when the backend rejects the route", async () => {
    const backend = backendSpy(routeSnapshot());
    const { runtime } = await withTwoStops(backend);

    backend.rejectNextDispatch();
    await runtime.saveRouteDraft();

    expect(backend.intents.some((i) => i.type === "assignVehicle")).toBe(false);
    expect(runtime.getSnapshot().state.transit.vehicles).toHaveLength(0);
  });

  it("surfaces a current Save rejection into the route draft panel", async () => {
    const backend = backendSpy(routeSnapshot());
    const { runtime } = await withTwoStops(backend);
    await flushPromises();
    expect(runtime.getSnapshot().shell.routeDraft?.previewStatus).toBe(
      "connected",
    );

    backend.rejectNextDispatch();
    await runtime.saveRouteDraft();

    const snapshot = runtime.getSnapshot();
    expect(snapshot.ui.routeDraft).not.toBeNull();
    expect(snapshot.rejection).toEqual(TEST_REJECTION);
    expect(snapshot.ui.routePreviewError).toEqual(TEST_REJECTION);
    expect(snapshot.shell.routeDraft?.previewStatus).not.toBe("connected");
    expect(snapshot.shell.actionFeedback).toBeNull();
  });

  it("Cancel clears a current create-route Save rejection owned by the editor", async () => {
    const backend = backendSpy(routeSnapshot());
    const { runtime } = await withTwoStops(backend);

    backend.rejectNextDispatch();
    await runtime.saveRouteDraft();

    const rejected = runtime.getSnapshot();
    expect(rejected.rejection).toBe(TEST_REJECTION);
    expect(rejected.ui.routePreviewError).toBe(TEST_REJECTION);

    const cancelled = runtime.cancelRouteDraft();

    expect(cancelled.rejection).toBeNull();
    expect(cancelled.ui.routePreviewError).toBeNull();
  });

  it.each([
    {
      name: "a new Bus draft over a rejection",
      expectedSource: "rejection",
      snapshot: routeSnapshot,
      seed: async (runtime: RuntimeController, backend: BackendSpy) => {
        backend.rejectNextDispatch();
        await runtime.setSpeed(2);
      },
      enter: (runtime: RuntimeController) => runtime.setTool("busRoute"),
    },
    {
      name: "a new Metro draft over a road-direction notice",
      expectedSource: "roadDirection",
      snapshot: routeSnapshot,
      seed: async (runtime: RuntimeController) => {
        runtime.setTool("road");
        runtime.setRoadPreset("oneWay");
        await runtime.handleTileClick({ x: 14, y: 7 });
      },
      enter: (runtime: RuntimeController) => runtime.setTool("metroLine"),
    },
    {
      name: "an existing-line edit over a rejection",
      expectedSource: "rejection",
      snapshot: routeSnapshotWithRoute,
      seed: async (runtime: RuntimeController, backend: BackendSpy) => {
        backend.rejectNextDispatch();
        await runtime.setSpeed(2);
      },
      enter: (runtime: RuntimeController) =>
        runtime.startRouteEdit("route-001"),
    },
    {
      name: "an existing-line edit over a road-direction notice",
      expectedSource: "roadDirection",
      snapshot: routeSnapshotWithRoute,
      seed: async (runtime: RuntimeController) => {
        runtime.setTool("road");
        runtime.setRoadPreset("oneWay");
        await runtime.handleTileClick({ x: 14, y: 7 });
      },
      enter: (runtime: RuntimeController) =>
        runtime.startRouteEdit("route-001"),
    },
  ])(
    "opening $name clears earlier gameplay feedback and Cancel does not restore it",
    async ({ expectedSource, snapshot, seed, enter }) => {
      const backend = backendSpy(snapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      await seed(runtime, backend);
      const seeded = runtime.getSnapshot();
      expect(seeded.shell.actionFeedback?.source).toBe(expectedSource);

      const entered = enter(runtime);
      expect(entered.ui.routeDraft).not.toBeNull();
      expect(entered.ui.activeCommandDestination).toBe("lines");
      expect(entered.rejection).toBeNull();
      expect(entered.ui.roadDirectionNotice).toBeNull();
      expect(entered.shell.actionFeedback).toBeNull();

      const cancelled = runtime.cancelRouteDraft();
      expect(cancelled.ui.routeDraft).toBeNull();
      expect(cancelled.rejection).toBeNull();
      expect(cancelled.ui.roadDirectionNotice).toBeNull();
      expect(cancelled.shell.actionFeedback).toBeNull();
    },
  );

  it.each([
    {
      name: "a rejection",
      expectedSource: "rejection",
      seed: async (runtime: RuntimeController, backend: BackendSpy) => {
        backend.rejectNextDispatch();
        await runtime.setSpeed(2);
      },
    },
    {
      name: "a road-direction notice",
      expectedSource: "roadDirection",
      seed: async (runtime: RuntimeController) => {
        runtime.setTool("road");
        runtime.setRoadPreset("oneWay");
        await runtime.handleTileClick({ x: 14, y: 7 });
      },
    },
  ])(
    "keeps earlier gameplay feedback ($name) when Lines opens without a draft",
    async ({ expectedSource, seed }) => {
      const backend = backendSpy(routeSnapshot());
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      await seed(runtime, backend);
      expect(runtime.getSnapshot().shell.actionFeedback?.source).toBe(
        expectedSource,
      );

      const navigated = runtime.setCommandDestination("lines");

      expect(navigated.ui.activeCommandDestination).toBe("lines");
      expect(navigated.ui.routeDraft).toBeNull();
      expect(navigated.shell.actionFeedback?.source).toBe(expectedSource);
    },
  );

  it("does not let a delayed road-direction reply surface over an open draft", async () => {
    const deferred = deferredDispatchBackend(routeSnapshotWithRoute());
    const backend: DeferredDispatchBackend = {
      ...deferred,
      async dispatch(intent) {
        const result = await deferred.dispatch(intent);
        if (
          intent.type === "cycleRoadDirection" &&
          result.applied &&
          result.update.scene !== null
        ) {
          return {
            ...result,
            update: {
              ...result.update,
              scene: {
                ...result.update.scene,
                routes: result.update.scene.routes.map((route) =>
                  route.id === "route-001"
                    ? { ...route, pathBroken: true }
                    : route,
                ),
              },
            },
          };
        }
        return result;
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("road");
    runtime.setRoadPreset("oneWay");
    const cycle = runtime.handleTileClick({ x: 14, y: 7 });
    await flushPromises();

    runtime.setTool("busRoute");
    const draft = runtime.getSnapshot().ui.routeDraft;
    expect(draft).not.toBeNull();

    await backend.resolveNext();
    await cycle;
    await flushPromises();

    const snapshot = runtime.getSnapshot();
    expect(snapshot.ui.routeDraft?.instanceId).toBe(draft?.instanceId);
    expect(
      snapshot.state.map.tiles.find((tile) => tile.x === 14 && tile.y === 7)
        ?.oneWay,
    ).toBe("north");
    expect(snapshot.state.transit.routes[0]?.pathBroken).toBe(true);
    // The notice stays recorded but hidden — nothing may render over the
    // pinned editor. It surfaces once the draft closes.
    expect(snapshot.ui.roadDirectionNotice?.brokenRouteNames).toEqual([
      "Bus 1",
    ]);
    expect(snapshot.rejection).toBeNull();
    expect(snapshot.shell.actionFeedback).toBeNull();

    // An unrelated successful dispatch while the draft hides the strip must
    // not discard the deferred notice before it ever surfaces.
    const speed = runtime.setSpeed(2);
    await flushPromises();
    await backend.resolveNext();
    await speed;
    const afterSpeed = runtime.getSnapshot();
    expect(afterSpeed.ui.routeDraft).not.toBeNull();
    expect(afterSpeed.ui.roadDirectionNotice?.brokenRouteNames).toEqual([
      "Bus 1",
    ]);
    expect(afterSpeed.shell.actionFeedback).toBeNull();

    const cancelled = runtime.cancelRouteDraft();
    expect(cancelled.shell.actionFeedback?.source).toBe("roadDirection");
    expect(cancelled.shell.actionFeedback?.details).toEqual([
      "Bus 1 became broken after this direction change.",
    ]);
  });

  it("warns about a line a quick road stroke broke before its preview answered", async () => {
    const previews = deferredPreviewBackend(routeSnapshotWithRoute());
    const base = previews.backend;
    const backend: BackendSpy = {
      ...base,
      async dispatch(intent) {
        const result = await base.dispatch(intent);
        // Only the extended stroke breaks Bus 1: a release that dispatched
        // the stale held stroke would end at (12, 5), mark nothing broken,
        // and fail the warning assertions below.
        if (
          intent.type === "layRoadLine" &&
          intent.points.at(-1)?.x === 14 &&
          intent.points.at(-1)?.y === 5 &&
          result.applied &&
          result.update.scene !== null
        ) {
          return {
            ...result,
            update: {
              ...result.update,
              scene: {
                ...result.update.scene,
                routes: result.update.scene.routes.map((route) =>
                  route.id === "route-001"
                    ? { ...route, pathBroken: true }
                    : route,
                ),
              },
            },
          };
        }
        return result;
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    // Hold a preview that breaks nothing, extend the stroke, and release on
    // an end that breaks Bus 1 before the replacement preview answers: the
    // post-build warning comes from the dispatch comparison, not the chip.
    runtime.setTool("road");
    runtime.startDrag({ x: 10, y: 5 });
    runtime.setDragCurrent({ x: 12, y: 5 });
    const held = runtime.getSnapshot().ui.roadPreviewGeneration;
    previews.resolveRoad(held, roadPreview(held, { x: 12, y: 5 }));
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadMutationPreview?.routeImpacts).toEqual(
      [],
    );

    runtime.setDragCurrent({ x: 14, y: 5 });
    const extended = runtime.getSnapshot().ui;
    // The replacement request for the extended stroke is in flight and
    // unanswered when the release lands below.
    expect(extended.roadPreviewGeneration).toBe(held + 1);
    expect(extended.roadMutationPreviewPending).toBe(true);
    expect(extended.roadMutationPreview?.generation).toBe(held);
    expect(previews.roadRequestGenerations).toContain(held + 1);

    await runtime.commitDrag();
    await flushPromises();

    // The release carried the extended stroke's endpoint, not the held
    // preview's shorter one.
    expect(previews.backend.intents).toContainEqual({
      type: "layRoadLine",
      points: [
        { x: 10, y: 5 },
        { x: 11, y: 5 },
        { x: 12, y: 5 },
        { x: 13, y: 5 },
        { x: 14, y: 5 },
      ],
      preset: "twoWay",
    });

    const snapshot = runtime.getSnapshot();
    expect(snapshot.state.transit.routes[0]?.pathBroken).toBe(true);
    expect(snapshot.ui.roadDirectionNotice).toEqual({
      kind: "stroke",
      brokenRouteNames: ["Bus 1"],
    });
    expect(snapshot.shell.actionFeedback).toMatchObject({
      source: "roadDirection",
      tone: "warning",
      message: "Some lines broke.",
      details: ["Bus 1 became broken after this road change."],
      dismissible: true,
      announce: true,
    });
  });

  it("defers a delayed dispatch rejection while a draft is open", async () => {
    const backend = deferredDispatchBackend(routeSnapshotWithRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("road");
    runtime.setRoadPreset("oneWay");
    backend.rejectNextDispatch();
    const click = runtime.handleTileClick({ x: 14, y: 7 });
    await flushPromises();

    runtime.setTool("busRoute");
    expect(runtime.getSnapshot().ui.routeDraft).not.toBeNull();

    await backend.resolveNext();
    await click;
    await flushPromises();

    // The rejection lands while the draft is open: it stays recorded but must
    // not render over the pinned editor, then surfaces once the draft closes.
    const during = runtime.getSnapshot();
    expect(during.rejection).toEqual(TEST_REJECTION);
    expect(during.shell.actionFeedback).toBeNull();

    // An unrelated successful dispatch while the draft hides the strip must
    // not discard the deferred rejection before it ever surfaces.
    const toggled = runtime.togglePause();
    await flushPromises();
    await backend.resolveNext();
    await toggled;
    const afterPause = runtime.getSnapshot();
    expect(afterPause.ui.routeDraft).not.toBeNull();
    expect(afterPause.rejection).toEqual(TEST_REJECTION);
    expect(afterPause.shell.actionFeedback).toBeNull();

    const cancelled = runtime.cancelRouteDraft();
    expect(cancelled.shell.actionFeedback?.source).toBe("rejection");
  });

  it("re-requests the open draft's preview when a queued dispatch changes the route", async () => {
    const deferred = deferredDispatchBackend(routeSnapshotWithRoute());
    const previews = deferredPreviewBackend(routeSnapshotWithRoute());
    const backend: DeferredDispatchBackend = {
      ...deferred,
      previewRoute: previews.backend.previewRoute,
      async dispatch(intent) {
        const result = await deferred.dispatch(intent);
        if (
          intent.type === "cycleRoadDirection" &&
          result.applied &&
          result.update.scene !== null
        ) {
          // The direction change re-broke the route: its revision moves.
          return {
            ...result,
            update: {
              ...result.update,
              scene: {
                ...result.update.scene,
                routes: result.update.scene.routes.map((route) =>
                  route.id === "route-001" ? { ...route, revision: 1 } : route,
                ),
              },
            },
          };
        }
        return result;
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("road");
    runtime.setRoadPreset("oneWay");
    const cycle = runtime.handleTileClick({ x: 14, y: 7 });
    await flushPromises();

    runtime.startRouteEdit("route-001");
    previews.resolveRoute(0, routePreview(0, ["stop-001", "stop-002"]));
    await flushPromises();
    expect(runtime.getSnapshot().shell.routeDraft?.canSave).toBe(true);

    await backend.resolveNext();
    await cycle;
    await flushPromises();

    // While the revalidation request is in flight, the accepted preview it
    // replaced was computed against the pre-change world — Save must not
    // stay armed on it (the refresh bumps the draft generation, so the old
    // preview could not match even if it were kept).
    const pending = runtime.getSnapshot();
    expect(pending.ui.routeDraft?.previewPending).toBe(true);
    expect(pending.ui.routeDraft?.preview).toBeNull();
    expect(pending.shell.routeDraft?.canSave).toBe(false);
    expect(pending.shell.actionFeedback).toBeNull();

    previews.resolveRoute(1, {
      ...routePreview(1, ["stop-001", "stop-002"]),
      rejection: {
        code: "routeChangedWhileEditing",
        context: {
          routeId: "route-001",
          expectedRevision: 0,
          actualRevision: 1,
          affectedRouteIds: ["route-001"],
        },
      },
    });
    await flushPromises();

    const snapshot = runtime.getSnapshot();
    expect(snapshot.ui.routeDraft).not.toBeNull();
    expect(snapshot.ui.routePreviewError?.code).toBe(
      "routeChangedWhileEditing",
    );
    expect(snapshot.shell.routeDraft?.canReload).toBe(true);
    expect(snapshot.shell.routeDraft?.canSave).toBe(false);
    expect(snapshot.shell.actionFeedback).toBeNull();
  });

  it("keeps the replacement refresh pending when the invalidated preview resolves first", async () => {
    const deferred = deferredDispatchBackend(routeSnapshotWithRoute());
    const previews = deferredPreviewBackend(routeSnapshotWithRoute());
    const backend: DeferredDispatchBackend = {
      ...deferred,
      previewRoute: previews.backend.previewRoute,
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("road");
    runtime.setRoadPreset("oneWay");
    const cycle = runtime.handleTileClick({ x: 14, y: 7 });
    await flushPromises();

    // Leave the initial edit preview (generation 0) unresolved when the
    // queued dispatch lands, so its invalidated response races the refresh.
    runtime.startRouteEdit("route-001");
    await flushPromises();

    await backend.resolveNext();
    await cycle;
    await flushPromises();

    const pending = runtime.getSnapshot();
    expect(pending.ui.routeDraft?.previewPending).toBe(true);
    expect(pending.ui.routeDraft?.preview).toBeNull();
    expect(pending.shell.routeDraft?.canSave).toBe(false);

    // The invalidated generation-0 request resolves to null; it must not
    // match the refreshed draft, or the editor would drop "Checking route…"
    // for a no-preview state while the replacement is still in flight.
    previews.resolveRoute(0, routePreview(0, ["stop-001", "stop-002"]));
    await flushPromises();

    const stillPending = runtime.getSnapshot();
    expect(stillPending.ui.routeDraft?.previewPending).toBe(true);
    expect(stillPending.ui.routeDraft?.preview).toBeNull();
    expect(stillPending.shell.routeDraft?.canSave).toBe(false);

    previews.resolveRoute(1, routePreview(1, ["stop-001", "stop-002"]));
    await flushPromises();

    const resolved = runtime.getSnapshot();
    expect(resolved.ui.routeDraft?.previewPending).toBe(false);
    expect(resolved.ui.routeDraft?.preview).not.toBeNull();
    expect(resolved.shell.routeDraft?.canSave).toBe(true);
  });

  it("does not let a slow route finish clear a newer draft", async () => {
    const deferred = deferredDispatchBackend(routeSnapshot());
    const backend: DeferredDispatchBackend = {
      ...deferred,
      async dispatch(intent) {
        if (intent.type === "deployInitialFleet") {
          throw new Error("fleet deployment unavailable");
        }
        return deferred.dispatch(intent);
      },
    };
    const city = {
      id: "city-route-save",
      name: "Route Save City",
      createdAt: "2026-08-08T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-08T09:30:00.000Z",
      chapter: null,
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      initialCity: city,
    });
    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    await flushPromises();

    const firstFinish = runtime.saveRouteDraft();
    await Promise.resolve();

    runtime.cancelRouteDraft();
    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    expect(runtime.getSnapshot().ui.routeDraft?.waypointIds).toEqual([
      "stop-001",
      "stop-002",
    ]);

    await backend.resolveNext();
    await firstFinish;

    expect(runtime.getSnapshot().state.transit.routes).toHaveLength(1);
    expect(runtime.getSnapshot().persistence.dirty).toBe(true);
    expect(runtime.getSnapshot().persistence.playerDirty).toBe(true);
    expect(runtime.getSnapshot().backendError).toBeNull();
    expect(runtime.getSnapshot().ui.routeDraft?.waypointIds).toEqual([
      "stop-001",
      "stop-002",
    ]);
  });

  it("keeps a replacement draft when deployment fails after it opens", async () => {
    const backend = deferredDispatchBackend(routeSnapshot());
    const city = {
      id: "city-route-save",
      name: "Route Save City",
      createdAt: "2026-08-08T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-08T09:30:00.000Z",
      chapter: null,
    };
    const { runtime } = await withTwoStops(backend, city);
    await flushPromises();

    const save = runtime.saveRouteDraft();
    await Promise.resolve();
    await backend.resolveNext();
    await flushPromises();
    expect(runtime.getSnapshot().ui.routeDraft).toBeNull();

    runtime.setTool("busRoute");
    const replacement = runtime.getSnapshot().ui.routeDraft;
    expect(replacement).not.toBeNull();
    backend.failNextDispatch(new Error("fleet deployment unavailable"));
    await backend.resolveNext();
    await save;

    const snapshot = runtime.getSnapshot();
    expect(snapshot.state.transit.routes).toHaveLength(1);
    expect(snapshot.state.transit.vehicles).toHaveLength(0);
    expect(snapshot.persistence.dirty).toBe(true);
    expect(snapshot.persistence.playerDirty).toBe(true);
    expect(snapshot.ui.routeDraft?.instanceId).toBe(replacement?.instanceId);
    expect(snapshot.backendError).toBeNull();
    expect(snapshot.rejection).toBeNull();
    expect(snapshot.shell.actionFeedback).toBeNull();
  });

  it("does not annotate an unrelated budget rejection after a superseded save's no-op deployment", async () => {
    const deferred = deferredDispatchBackend(routeSnapshot());
    const backend: DeferredDispatchBackend = {
      ...deferred,
      async dispatch(intent) {
        if (intent.type === "deployInitialFleet") {
          return {
            update: createPresentationUpdate(
              deferred.snapshotInternal(),
              false,
            ),
            applied: false,
            rejection: null,
          };
        }
        return deferred.dispatch(intent);
      },
    };
    const { runtime } = await withTwoStops(backend);
    await flushPromises();

    const earlier = runtime.setSpeed(2);
    await flushPromises();
    const save = runtime.saveRouteDraft();
    runtime.cancelRouteDraft();
    runtime.setTool("busRoute");

    const unrelated: GameplayRejection = {
      code: "insufficientBudget",
      context: {
        requiredBudget: 200,
        availableBudget: 100,
        affectedRouteIds: [],
      },
    };
    backend.rejectNextDispatchWith(unrelated);
    await backend.resolveNext();
    await earlier;
    await flushPromises();
    expect(runtime.getSnapshot().rejection).toEqual(unrelated);

    await backend.resolveNext();
    await save;

    expect(runtime.getSnapshot().state.transit.routes).toHaveLength(1);
    expect(runtime.getSnapshot().ui.routeDraft).not.toBeNull();
    expect(runtime.getSnapshot().rejection).toEqual(unrelated);
  });

  it("suppresses deployment failure after a replacement draft is cancelled", async () => {
    const backend = deferredDispatchBackend(routeSnapshot());
    const city = {
      id: "city-route-save",
      name: "Route Save City",
      createdAt: "2026-08-08T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-08T09:30:00.000Z",
      chapter: null,
    };
    const { runtime } = await withTwoStops(backend, city);
    await flushPromises();

    const save = runtime.saveRouteDraft();
    await Promise.resolve();
    await backend.resolveNext();
    await flushPromises();
    expect(runtime.getSnapshot().ui.routeDraft).toBeNull();

    runtime.setTool("busRoute");
    expect(runtime.getSnapshot().ui.routeDraft).not.toBeNull();
    expect(runtime.cancelRouteDraft().ui.routeDraft).toBeNull();
    backend.failNextDispatch(new Error("fleet deployment unavailable"));
    await backend.resolveNext();
    await save;

    const snapshot = runtime.getSnapshot();
    expect(snapshot.state.transit.routes).toHaveLength(1);
    expect(snapshot.state.transit.vehicles).toHaveLength(0);
    expect(snapshot.persistence.dirty).toBe(true);
    expect(snapshot.persistence.playerDirty).toBe(true);
    expect(snapshot.ui.routeDraft).toBeNull();
    expect(snapshot.backendError).toBeNull();
    expect(snapshot.rejection).toBeNull();
    expect(snapshot.shell.actionFeedback).toBeNull();
  });

  it("clears a stale rejection when a superseded save succeeds", async () => {
    const backend = deferredDispatchBackend(routeSnapshot());
    const { runtime } = await withTwoStops(backend);

    // First attempt on the current draft: rejected, sets a stale rejection.
    backend.rejectNextDispatchWith(TEST_REJECTION);
    const firstAttempt = runtime.saveRouteDraft();
    await flushPromises();
    await backend.resolveNext();
    await firstAttempt;
    expect(runtime.getSnapshot().rejection).toEqual(TEST_REJECTION);

    // Second attempt on the same draft: deferred, will succeed later.
    const secondAttempt = runtime.saveRouteDraft();
    await flushPromises();

    // The draft moves on (new instance) before the second attempt resolves,
    // so its token is no longer current when the success arrives. Cancel
    // clears the mirrored rejection before that superseded save completes.
    const cancelled = runtime.cancelRouteDraft();
    expect(cancelled.rejection).toBeNull();
    expect(cancelled.shell.actionFeedback).toBeNull();
    runtime.setTool("busRoute");
    await runtime.handleTileClick({ x: 14, y: 7 });
    await runtime.handleTileClick({ x: 14, y: 8 });
    expect(runtime.getSnapshot().rejection).toBeNull();

    await backend.resolveNext();
    await flushPromises();
    await backend.resolveNext();
    await secondAttempt;

    // A successful save clears the stale rejection even though the
    // succeeding token is no longer the current draft, and the newer draft
    // is preserved.
    expect(runtime.getSnapshot().rejection).toBeNull();
    expect(runtime.getSnapshot().ui.routeDraft?.waypointIds).toEqual([
      "stop-001",
      "stop-002",
    ]);
  });

  it("does not resurrect a superseded Save rejection after Cancel", async () => {
    const backend = deferredDispatchBackend(routeSnapshot());
    const { runtime } = await withTwoStops(backend);

    backend.rejectNextDispatchWith(TEST_REJECTION);
    const firstAttempt = runtime.saveRouteDraft();
    await flushPromises();
    await backend.resolveNext();
    await firstAttempt;

    const secondAttempt = runtime.saveRouteDraft();
    await flushPromises();
    const cancelled = runtime.cancelRouteDraft();
    expect(cancelled.rejection).toBeNull();
    expect(cancelled.shell.actionFeedback).toBeNull();

    backend.rejectNextDispatchWith(TEST_REJECTION);
    await backend.resolveNext();
    await secondAttempt;

    const finished = runtime.getSnapshot();
    expect(finished.rejection).toBeNull();
    expect(finished.shell.actionFeedback).toBeNull();
  });

  it("does not resurrect a superseded Save host failure after Cancel", async () => {
    const backend = deferredDispatchBackend(routeSnapshot());
    const { runtime } = await withTwoStops(backend);

    backend.rejectNextDispatchWith(TEST_REJECTION);
    const firstAttempt = runtime.saveRouteDraft();
    await flushPromises();
    await backend.resolveNext();
    await firstAttempt;

    const secondAttempt = runtime.saveRouteDraft();
    await flushPromises();
    const cancelled = runtime.cancelRouteDraft();
    expect(cancelled.rejection).toBeNull();
    expect(cancelled.shell.actionFeedback).toBeNull();

    backend.failNextDispatch(new Error("superseded save unavailable"));
    await backend.resolveNext();
    await secondAttempt;

    const finished = runtime.getSnapshot();
    expect(finished.rejection).toBeNull();
    expect(finished.shell.actionFeedback).toBeNull();
    expect(finished.backendError).toBeNull();
  });

  it("invalidates and re-requests the current draft preview when a superseded save bumps the revision", async () => {
    // A save is in flight on the original edit draft; before it resolves the
    // user re-opens the same route, so the replacement draft's preview is
    // computed against the pre-save revision. When the superseded save
    // succeeds and bumps the route revision, the replacement draft's preview
    // must be invalidated and re-requested — otherwise Save stays enabled on
    // the stale expectedRevision and the next save is rejected with
    // `routeChangedWhileEditing` without any UI signal.
    const initial = routeSnapshotWithRoute();
    let routeRevision = 0;
    const saves = deferredDispatchBackend(initial);
    const backend: GameBackend = {
      ...saves,
      async previewRoute(request) {
        if (
          request.routeId === "route-001" &&
          request.expectedRevision !== null &&
          request.expectedRevision !== routeRevision
        ) {
          return {
            ...routePreview(request.generation, request.waypointIds),
            rejection: {
              code: "routeChangedWhileEditing" as const,
              context: {
                routeId: "route-001",
                expectedRevision: request.expectedRevision,
                actualRevision: routeRevision,
                affectedRouteIds: ["route-001"],
              },
            },
          };
        }
        return routePreview(request.generation, request.waypointIds);
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.startRouteEdit("route-001");
    await flushPromises();
    expect(runtime.getSnapshot().shell.routeDraft?.canSave).toBe(true);

    const firstSave = runtime.saveRouteDraft();
    await Promise.resolve();

    // Re-open the same route before the save resolves. The route revision is
    // still 0, so the replacement draft carries expectedRevision 0 and its
    // preview resolves connected.
    runtime.cancelRouteDraft();
    runtime.startRouteEdit("route-001");
    await flushPromises();
    const replacement = runtime.getSnapshot().ui.routeDraft!;
    expect(replacement.source).toEqual({
      kind: "edit",
      routeId: "route-001",
      expectedRevision: 0,
    });
    expect(runtime.getSnapshot().shell.routeDraft?.canSave).toBe(true);

    // The superseded save succeeds and bumps the route revision to 1.
    routeRevision = 1;
    await saves.resolveNext();
    await firstSave;
    await flushPromises();

    // The replacement draft is preserved, but its preview is re-requested
    // against the post-save snapshot. The stale expectedRevision (0) now
    // mismatches the actual revision (1), so the fresh preview surfaces
    // `routeChangedWhileEditing`, disabling Save and enabling Reload.
    const snapshot = runtime.getSnapshot();
    expect(snapshot.ui.routeDraft?.instanceId).toBe(replacement.instanceId);
    expect(snapshot.ui.routePreviewError?.code).toBe(
      "routeChangedWhileEditing",
    );
    expect(snapshot.shell.routeDraft?.canSave).toBe(false);
    expect(snapshot.shell.routeDraft?.canReload).toBe(true);
  });

  it("does not strand a replacement draft pending while Rename is busy after a superseded route save", async () => {
    const initial = routeSnapshotWithRoute();
    const saves = deferredDispatchBackend(initial);
    const delegate = createMemoryCitySaveStore();
    const city = {
      id: "city-route-draft",
      name: "Route Draft City",
      createdAt: "2026-08-08T09:00:00.000Z",
      templateId: "crossroads" as const,
      savedAt: "2026-08-08T09:30:00.000Z",
      chapter: null,
    };
    await delegate.createCity({
      city: {
        id: city.id,
        name: city.name,
        createdAt: city.createdAt,
        templateId: city.templateId,
        chapter: null,
      },
      savedAt: city.savedAt,
      snapshot: initial,
    });
    const store = createDelayedCitySaveStore(delegate);
    store.defer("renameCity");
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: saves,
      saveStore: store,
      initialCity: city,
    });

    runtime.startRouteEdit("route-001");
    await flushPromises();
    const firstSave = runtime.saveRouteDraft();
    await Promise.resolve();

    runtime.cancelRouteDraft();
    runtime.startRouteEdit("route-001");
    await flushPromises();
    expect(runtime.getSnapshot().ui.routeDraft?.previewPending).toBe(false);

    const rename = runtime.persistence.renameCity(city.id, "Renamed City");
    expect(runtime.getSnapshot().persistence.busy).toBe(true);

    await saves.resolveNext();
    await firstSave;
    await store.waitForActive("renameCity");

    expect(runtime.getSnapshot().ui.routeDraft?.previewPending).toBe(false);

    store.releaseNext("renameCity");
    await rename;
  });

  it("leaves queued finish validation to Rust after state changes", async () => {
    const backend = deferredDispatchBackend(routeSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("busStop");
    runtime.handleTileClick({ x: 20, y: 20 });
    await Promise.resolve();

    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 14, y: 7 });
    runtime.handleTileClick({ x: 14, y: 8 });
    await flushPromises();
    const finishPromise = runtime.saveRouteDraft();

    // The queued state changes after preview. Runtime must still dispatch the
    // submitted intent so Rust recomputes and accepts/rejects authoritatively.
    backend.setSnapshot({ ...routeSnapshot(), budget: 0 });
    await backend.resolveNext();
    await flushPromises();
    await backend.resolveNext();
    await flushPromises();
    await backend.resolveNext();
    await finishPromise;

    expect(
      backend.intents.some((intent) => intent.type === "createRoute"),
    ).toBe(true);
  });

  it("keeps an accepted atomic snapshot even when the backend surfaces no new id", async () => {
    const base = backendSpy(routeSnapshot());
    const backend: BackendSpy = {
      ...base,
      async dispatch(intent) {
        if (intent.type === "createRoute") {
          return {
            update: createPresentationUpdate(base.snapshotInternal()),
            applied: true,
            rejection: null,
          };
        }
        return base.dispatch(intent);
      },
    };
    const { runtime } = await withTwoStops(backend);

    await runtime.saveRouteDraft();

    expect(
      backend.intents.some((intent) => intent.type === "deployInitialFleet"),
    ).toBe(false);
    expect(runtime.getSnapshot().state.transit.routes).toHaveLength(0);
    expect(runtime.getSnapshot().state.transit.vehicles).toHaveLength(0);
  });

  it("does not duplicate a route on concurrent Saves", async () => {
    const backend = backendSpy(routeSnapshot());
    const { runtime } = await withTwoStops(backend);

    // Two synchronous calls (double-click) both enqueue before either
    // resolves. The second closure must bail when it sees the draft was
    // cleared by the first — no duplicate route or fleet deployment.
    const first = runtime.saveRouteDraft();
    const second = runtime.saveRouteDraft();
    await Promise.all([first, second]);

    const createRouteCount = backend.intents.filter(
      (intent) => intent.type === "createRoute",
    ).length;
    expect(createRouteCount).toBe(1);
    expect(
      backend.intents.filter((intent) => intent.type === "deployInitialFleet"),
    ).toHaveLength(1);
    expect(runtime.getSnapshot().state.transit.routes).toHaveLength(1);
    expect(runtime.getSnapshot().state.transit.routes[0].vehicleIds).toEqual([
      "vehicle-001",
      "vehicle-002",
    ]);
    expect(runtime.getSnapshot().state.transit.vehicles).toHaveLength(2);
  });

  it("deduplicates deferred Saves for the same draft", async () => {
    const backend = deferredDispatchBackend(routeSnapshot());
    const { runtime } = await withTwoStops(backend);
    await flushPromises();

    const save = runtime.saveRouteDraft();
    const finish = runtime.saveRouteDraft();
    await Promise.resolve();

    expect(
      backend.intents.filter((intent) => intent.type === "createRoute"),
    ).toHaveLength(1);
    await backend.resolveNext();
    await flushPromises();
    await backend.resolveNext();
    await Promise.all([save, finish]);
    expect(runtime.getSnapshot().state.transit.routes).toHaveLength(1);
    expect(
      backend.intents.filter((intent) => intent.type === "deployInitialFleet"),
    ).toHaveLength(1);
  });

  it("removes a draft stop and cancels a draft", async () => {
    const { runtime } = await withTwoStops();
    runtime.selectRouteWaypoint(0, "replace");
    const afterRemove = runtime.removeRouteWaypoint();
    expect(afterRemove.ui.routeDraft?.waypointIds).toEqual(["stop-002"]);
    expect(afterRemove.ui.routeDraft?.preview).toBeNull();

    const afterCancel = runtime.cancelRouteDraft();
    expect(afterCancel.ui.routeDraft).toBeNull();
  });

  it("renames, recolors, toggles, selects, and deletes a route", async () => {
    const { runtime } = await withTwoStops();
    await runtime.saveRouteDraft();

    expect(
      (await runtime.renameRoute("route-001", "Loop")).state.transit.routes[0]
        .name,
    ).toBe("Loop");
    expect(
      (await runtime.recolorRoute("route-001", "#abcdef")).state.transit
        .routes[0].color,
    ).toBe("#abcdef");
    expect(
      (await runtime.toggleRouteActive("route-001")).state.transit.routes[0]
        .active,
    ).toBe(false);
    expect(runtime.getSnapshot().ui.selectedRouteId).toBe("route-001");
    expect(runtime.selectRoute("route-001").ui.selectedRouteId).toBe(null);
    expect(runtime.selectRoute("route-001").ui.selectedRouteId).toBe(
      "route-001",
    );
    expect(
      (await runtime.deleteRoute("route-001")).state.transit.routes,
    ).toEqual([]);
  });

  it("sets a service target headway and deploys an initial fleet through dispatch", async () => {
    const backend = backendSpy(snapshotWithBusRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    const afterHeadway = await runtime.setServiceTargetHeadway(
      "route-001",
      360,
    );
    expect(afterHeadway.state.transit.routes[0].targetHeadwaySeconds).toBe(360);
    const headwayIntent = backend.intents.find(
      (intent) => intent.type === "setServiceTargetHeadway",
    );
    expect(headwayIntent).toEqual({
      type: "setServiceTargetHeadway",
      lineId: "route-001",
      targetHeadwaySeconds: 360,
    });
    expect(headwayIntent).not.toHaveProperty("mode");

    const afterDeploy = await runtime.deployInitialFleet("route-001");
    const deployIntent = backend.intents.find(
      (intent) => intent.type === "deployInitialFleet",
    );
    expect(deployIntent).toEqual({
      type: "deployInitialFleet",
      lineId: "route-001",
    });
    expect(deployIntent).not.toHaveProperty("mode");
    expect(afterDeploy.state.transit.routes[0].vehicleIds).toHaveLength(2);
    expect(afterDeploy.state.transit.routes[0].serviceMetrics).toEqual(
      createTestServiceMetrics({
        assignedFleet: 2,
        requiredFleet: 2,
        dailyOperatingCost: 800,
        nominalHeadwaySeconds: 300,
        canRetireVehicle: true,
      }),
    );
  });

  it("keys Metro service intents by line ID without a mode", async () => {
    const backend = backendSpy(snapshotWithMetroLine());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    const afterHeadway = await runtime.setServiceTargetHeadway(
      "metro-001",
      360,
    );
    expect(afterHeadway.state.transit.metroLines[0].targetHeadwaySeconds).toBe(
      360,
    );
    const headwayIntent = backend.intents.find(
      (intent) => intent.type === "setServiceTargetHeadway",
    );
    expect(headwayIntent).toEqual({
      type: "setServiceTargetHeadway",
      lineId: "metro-001",
      targetHeadwaySeconds: 360,
    });
    expect(headwayIntent).not.toHaveProperty("mode");

    const afterDeploy = await runtime.deployInitialFleet("metro-001");
    expect(afterDeploy.state.transit.metroLines[0].vehicleIds).toHaveLength(2);
    const deployIntent = backend.intents.find(
      (intent) => intent.type === "deployInitialFleet",
    );
    expect(deployIntent).toEqual({
      type: "deployInitialFleet",
      lineId: "metro-001",
    });
    expect(deployIntent).not.toHaveProperty("mode");
  });

  it("dispatches a line-only service vehicle top-up intent", async () => {
    const initial = snapshotWithMetroLine();
    const backend = backendSpy(initial);
    const dispatch = vi.fn(
      async (_intent: GameIntent): Promise<GameplayUpdateResult> => ({
        update: createPresentationUpdate(initial, false),
        applied: false,
        rejection: null,
      }),
    );
    backend.dispatch = dispatch;
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    await runtime.addServiceVehicle("metro-001");

    expect(dispatch).toHaveBeenCalledWith({
      type: "addServiceVehicle",
      lineId: "metro-001",
    });
    const intent = dispatch.mock.calls[0]?.[0];
    expect(intent).not.toHaveProperty("mode");
  });

  it("dispatches a line-only retire service vehicle intent", async () => {
    const initial = snapshotWithMetroLine();
    const backend = backendSpy(initial);
    const dispatch = vi.fn(
      async (_intent: GameIntent): Promise<GameplayUpdateResult> => ({
        update: createPresentationUpdate(initial, false),
        applied: false,
        rejection: null,
      }),
    );
    backend.dispatch = dispatch;
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    await runtime.retireServiceVehicle("metro-001");

    expect(dispatch).toHaveBeenCalledWith({
      type: "retireServiceVehicle",
      lineId: "metro-001",
    });
    const intent = dispatch.mock.calls[0]?.[0];
    expect(intent).not.toHaveProperty("mode");
  });

  it("surfaces a headwayNotSet rejection from deployInitialFleet with player copy", async () => {
    const backend = deferredDispatchBackend(snapshotWithBusRoute());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    backend.rejectNextDispatchWith({
      code: "headwayNotSet",
      context: { routeId: "route-001", affectedRouteIds: [] },
    });
    const deploy = runtime.deployInitialFleet("route-001");
    await flushPromises();
    await backend.resolveNext();
    await deploy;

    const snapshot = runtime.getSnapshot();
    expect(snapshot.rejection).toEqual({
      code: "headwayNotSet",
      context: { routeId: "route-001", affectedRouteIds: [] },
    });
    expect(snapshot.shell.actionFeedback?.message).toBe(
      "Set a target interval before deploying a fleet.",
    );
  });

  it("derives rapid route active toggles from the latest queued state", async () => {
    const backend = backendSpy(routeSnapshotWithRoute(true));
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    const first = runtime.toggleRouteActive("route-001");
    const second = runtime.toggleRouteActive("route-001");
    await Promise.all([first, second]);

    expect(
      backend.intents.filter((intent) => intent.type === "setRouteActive"),
    ).toEqual([
      { type: "setRouteActive", routeId: "route-001", active: false },
      { type: "setRouteActive", routeId: "route-001", active: true },
    ]);
    expect(runtime.getSnapshot().state.transit.routes[0].active).toBe(true);
  });

  it("retains the selected route in Select and clears it for another tool", async () => {
    const { runtime } = await withTwoStops();
    await runtime.saveRouteDraft();
    expect(runtime.getSnapshot().ui.selectedRouteId).toBe("route-001");
    const selected = runtime.setTool("inspect");
    expect(selected.ui.selectedRouteId).toBe("route-001");
    expect(selected.ui.activeCommandDestination).toBe("lines");
    expect(runtime.setTool("road").ui.selectedRouteId).toBeNull();
  });

  it("keeps Lines open when Select disarms a building", async () => {
    const { runtime } = await withTwoStops();
    await runtime.saveRouteDraft();
    runtime.setBuilding("smallHouse");
    runtime.setCommandDestination("lines");

    const selected = runtime.setTool("inspect");
    expect(selected.ui.activeCommandDestination).toBe("lines");
    expect(selected.ui.selectedBuilding).toBeNull();
    expect(selected.ui.activeTool).toBe("inspect");
  });

  it("focuses a route failure without toggling route selection", async () => {
    const backend = backendSpy(routeSnapshotWithRoute(true));
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    const snapshot = runtime.focusRouteFailure("route-001", 2);

    expect(snapshot.ui.selectedRouteId).toBe("route-001");
    expect(snapshot.ui.routeFailureFocus).toEqual({
      routeId: "route-001",
      legIndex: 2,
    });
  });

  it("clears the selected route when it is deleted", async () => {
    const { runtime } = await withTwoStops();
    await runtime.saveRouteDraft();
    expect(runtime.getSnapshot().ui.selectedRouteId).toBe("route-001");
    const snapshot = await runtime.deleteRoute("route-001");
    expect(snapshot.ui.selectedRouteId).toBe(null);
    expect(snapshot.state.transit.routes).toEqual([]);
  });

  it("keeps the selected route when the backend rejects the delete", async () => {
    const backend = backendSpy(routeSnapshotWithRoute(true));
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.selectRoute("route-001");
    expect(runtime.getSnapshot().ui.selectedRouteId).toBe("route-001");

    backend.rejectNextDispatch();
    const snapshot = await runtime.deleteRoute("route-001");

    // The route still exists after a rejected delete, so its selection must
    // survive (the clear is gated on `applied`).
    expect(snapshot.ui.selectedRouteId).toBe("route-001");
    expect(snapshot.state.transit.routes).toHaveLength(1);
  });

  describe("wait location and service navigation", () => {
    async function navigationRuntime(initial = routeSnapshotWithRoute()) {
      const backend = backendSpy(initial);
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });
      return { backend, runtime };
    }

    it("focuses a present stop without dispatching and keeps the route selected", async () => {
      const { backend, runtime } = await navigationRuntime();
      runtime.setCommandDestination("lines");

      const snapshot = runtime.focusWaitLocation("route-001", "stop-001");

      expect(snapshot.ui.activeTool).toBe("inspect");
      expect(snapshot.ui.selectedId).toBe("14,7");
      expect(snapshot.ui.selectedNodeKind).toBe("stop");
      expect(snapshot.ui.selectedRouteId).toBe("route-001");
      expect(snapshot.ui.activeCommandDestination).toBe("lines");
      expect(snapshot.ui.routeDraft).toBeNull();
      expect(backend.intents).toEqual([]);
    });

    it("centers the map camera on the focused wait location in one commit", async () => {
      const { runtime } = await navigationRuntime();
      const focused = { zoom: 2, center: { x: 14.5, y: 7.5 } };
      lastFakeHost()!.cameraForAction.mockReturnValue(focused);
      const published: RuntimeSnapshot[] = [];
      const unsubscribe = runtime.subscribe((snapshot) =>
        published.push(snapshot),
      );

      runtime.focusWaitLocation("route-001", "stop-001");
      unsubscribe();

      expect(lastFakeHost()!.cameraForAction).toHaveBeenCalledWith({
        kind: "centerOn",
        point: { x: 14, y: 7 },
      });
      // The host is asked, not told: the camera lands inside the commit
      // rather than arriving through a separate adjustCamera → publish.
      expect(lastFakeHost()!.adjustCamera).not.toHaveBeenCalled();
      expect(runtime.getSnapshot().camera).toBe(focused);
      // Subscribers see exactly one snapshot carrying the camera move and
      // the Inspect selection together — no intermediate new-camera/old-UI.
      expect(published).toHaveLength(1);
      expect(published[0]!.camera).toBe(focused);
      expect(published[0]!.ui.selectedId).toBe("14,7");
      expect(published[0]!.ui.activeTool).toBe("inspect");
    });

    it("disarms an armed building or area when focusing a wait location", async () => {
      const { backend, runtime } = await navigationRuntime();

      runtime.setBuilding("smallHouse");
      const armed = runtime.focusWaitLocation("route-001", "stop-001");

      expect(armed.ui.activeTool).toBe("inspect");
      expect(armed.ui.selectedBuilding).toBeNull();
      expect(armed.ui.selectedArea).toBeNull();
      expect(armed.ui.selectedId).toBe("14,7");
      expect(armed.ui.selectedRouteId).toBe("route-001");

      // The follow-up canvas click inspects instead of placing the building
      // the player had armed before navigating.
      await runtime.handleTileClick({ x: 2, y: 2 });
      expect(backend.intents).toEqual([]);

      runtime.setArea("residential");
      const fromArea = runtime.focusWaitLocation("route-001", "stop-001");
      expect(fromArea.ui.selectedArea).toBeNull();
      expect(fromArea.shell.command.activeModeLabel).toBe("Select");
    });

    it("focuses a station wait location with station parity", async () => {
      const { backend, runtime } = await navigationRuntime(
        snapshotWithMetroLine(),
      );
      runtime.setCommandDestination("lines");

      const snapshot = runtime.focusWaitLocation("metro-001", "station-001");

      expect(snapshot.ui.selectedId).toBe("14,7");
      expect(snapshot.ui.selectedNodeKind).toBe("station");
      expect(snapshot.ui.selectedRouteId).toBe("metro-001");
      expect(snapshot.ui.activeCommandDestination).toBe("lines");
      expect(backend.intents).toEqual([]);
    });

    it("no-ops focusWaitLocation while a route draft is active", async () => {
      const { runtime } = await navigationRuntime();
      runtime.setTool("busRoute");
      const before = runtime.getSnapshot();

      const snapshot = runtime.focusWaitLocation("route-001", "stop-001");

      expect(snapshot.ui.routeDraftCommandBlocked).toBe(true);
      expect(snapshot.state).toBe(before.state);
      expect(snapshot.ui.routeDraft).toBe(before.ui.routeDraft);
      expect(lastFakeHost()!.cameraForAction).not.toHaveBeenCalled();
      expect(lastFakeHost()!.adjustCamera).not.toHaveBeenCalled();
    });

    it("no-ops focusWaitLocation for a missing route, node, or tombstone", async () => {
      const initial = routeSnapshotWithRoute();
      initial.transit.stops.push({
        id: "stop-tomb",
        kind: "busStop",
        status: "missing",
        position: { x: 14, y: 10 },
        platforms: [],
      });
      const { runtime } = await navigationRuntime(initial);
      const before = runtime.getSnapshot();

      expect(runtime.focusWaitLocation("route-404", "stop-001").ui).toBe(
        before.ui,
      );
      expect(runtime.focusWaitLocation("route-001", "stop-404").ui).toBe(
        before.ui,
      );
      expect(runtime.focusWaitLocation("route-001", "stop-tomb").ui).toBe(
        before.ui,
      );
      expect(lastFakeHost()!.cameraForAction).not.toHaveBeenCalled();
      expect(lastFakeHost()!.adjustCamera).not.toHaveBeenCalled();
    });

    it("clears the focused route and stop when the city is replaced", async () => {
      const { runtime } = await navigationRuntime();
      runtime.focusWaitLocation("route-001", "stop-001");
      expect(runtime.getSnapshot().ui.selectedRouteId).toBe("route-001");

      const snapshot = await runtime.reset();

      expect(snapshot.ui.selectedRouteId).toBeNull();
      expect(snapshot.ui.selectedId).toBeNull();
      expect(snapshot.ui.selectedNodeKind).toBeNull();
    });

    it("opens service controls while preserving the selected stop", async () => {
      const { backend, runtime } = await navigationRuntime();
      runtime.focusWaitLocation("route-001", "stop-001");
      runtime.focusRouteFailure("route-001", 0);

      const snapshot = runtime.openServiceControls("route-001");

      expect(snapshot.ui.selectedRouteId).toBe("route-001");
      expect(snapshot.ui.activeCommandDestination).toBe("lines");
      expect(snapshot.ui.activeBuildGroup).toBeNull();
      expect(snapshot.ui.routeFailureFocus).toBeNull();
      expect(snapshot.ui.selectedId).toBe("14,7");
      expect(snapshot.ui.selectedNodeKind).toBe("stop");
      expect(backend.intents).toEqual([]);
    });

    it("keeps the route selected when service controls are opened twice", async () => {
      const { runtime } = await navigationRuntime();

      const first = runtime.openServiceControls("route-001");
      const second = runtime.openServiceControls("route-001");

      expect(first.ui.selectedRouteId).toBe("route-001");
      expect(second.ui.selectedRouteId).toBe("route-001");
      expect(second.ui.activeCommandDestination).toBe("lines");
    });

    it("no-ops service controls for a missing route, draft, or dead runtime", async () => {
      const { runtime } = await navigationRuntime();
      const before = runtime.getSnapshot();
      expect(runtime.openServiceControls("route-404").ui).toBe(before.ui);

      runtime.setTool("busRoute");
      const draftUi = runtime.getSnapshot().ui;
      const blocked = runtime.openServiceControls("route-001");
      expect(blocked.ui.routeDraftCommandBlocked).toBe(true);
      expect(blocked.ui.routeDraft).toBe(draftUi.routeDraft);
      expect(blocked.ui.selectedRouteId).toBe(draftUi.selectedRouteId);

      runtime.dispose();
      const terminal = runtime.getSnapshot();
      expect(runtime.openServiceControls("route-001").ui).toBe(terminal.ui);
    });
  });

  it("surfaces gameplay rejections from regular dispatches on the snapshot", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    backend.rejectNextDispatch();
    const snapshot = await runtime.setSpeed(2);

    expect(snapshot.rejection).toEqual(TEST_REJECTION);
    expect(snapshot.backendError).toBeNull();

    // A subsequent successful dispatch auto-clears the rejection.
    const next = await runtime.setSpeed(4);
    expect(next.rejection).toBeNull();
  });

  it("preserves a placement rejection across a tick (not cleared ~16ms later)", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    await runtime.togglePause();

    // Surface a rejection via a rejected dispatch.
    backend.rejectNextDispatch();
    const rejected = await runtime.setSpeed(2);
    expect(rejected.rejection).toEqual(TEST_REJECTION);

    // A tick must NOT overwrite the rejection — the Rust engine never returns
    // a rejection from tick(), so the banner should persist until dismissed.
    await runtime.tick(1);
    expect(runtime.getSnapshot().rejection).toEqual(TEST_REJECTION);

    // Dismissing still works after a tick.
    runtime.dismissRejection();
    expect(runtime.getSnapshot().rejection).toBeNull();
  });

  it("preserves a placement rejection across a no-op dispatch (not cleared by unchanged intent)", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    // Surface a rejection via a rejected dispatch.
    backend.rejectNextDispatch();
    const rejected = await runtime.setSpeed(2);
    expect(rejected.rejection).toEqual(TEST_REJECTION);

    // A no-op dispatch (applied === false, rejection === null — e.g. setting
    // pause to the value it already holds) must NOT clear the prior rejection.
    backend.noopNextDispatch();
    const noop = await runtime.setSpeed(4);
    expect(noop.rejection).toEqual(TEST_REJECTION);

    // A subsequent successful dispatch still clears the rejection.
    const next = await runtime.setSpeed(1);
    expect(next.rejection).toBeNull();
  });
});

describe("runtime road drag", () => {
  function tileKind(runtime: RuntimeController, x: number, y: number) {
    return runtime
      .getSnapshot()
      .state.map.tiles.find((t) => t.x === x && t.y === y)?.kind;
  }

  it("commits road drag as one Rust layRoadLine intent", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("road");
    runtime.setRoadPreset("oneWay");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 3, y: 0 });
    await runtime.commitDrag();

    expect(backend.intents).toContainEqual({
      type: "layRoadLine",
      points: [
        { x: 1, y: 0 },
        { x: 2, y: 0 },
        { x: 3, y: 0 },
      ],
      preset: "oneWay",
    });
    expect(runtime.getSnapshot().ui.drag).toBeNull();
  });

  it.each([
    ["a different preset", "oneWay"],
    ["the same preset", "twoWay"],
  ] as const)(
    "keeps an in-progress road drag when arming %s",
    async (_label, preset) => {
      const backend = backendSpy();
      const runtime = await createGameRuntime({
        createHost: createFakeGameHost,
        hoverPreviewDebounceMs: 0,
        backend,
      });

      runtime.setTool("road");
      runtime.startDrag({ x: 1, y: 0 });
      runtime.setDragCurrent({ x: 3, y: 0 });
      const drag = runtime.getSnapshot().ui.drag;

      const armed = runtime.armRoad(preset);
      expect(armed.ui.drag).toEqual(drag);
      expect(armed.ui.roadPreset).toBe(preset);

      await runtime.commitDrag();
      expect(backend.intents).toContainEqual({
        type: "layRoadLine",
        points: [
          { x: 1, y: 0 },
          { x: 2, y: 0 },
          { x: 3, y: 0 },
        ],
        preset,
      });
    },
  );

  it("does not let a slow drag completion clear a newer drag", async () => {
    const backend = deferredDispatchBackend();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("road");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 3, y: 0 });
    const firstCommit = runtime.commitDrag();

    runtime.startDrag({ x: 5, y: 0 });
    runtime.setDragCurrent({ x: 7, y: 0 });

    await Promise.resolve();
    await backend.resolveNext();
    await firstCommit;

    expect(runtime.getSnapshot().ui.drag).toEqual({
      tool: "road",
      start: { x: 5, y: 0 },
      current: { x: 7, y: 0 },
    });
  });

  it("clears the drag synchronously when committing, before the backend resolves", async () => {
    const backend = deferredDispatchBackend();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("road");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 3, y: 0 });
    runtime.commitDrag();
    await Promise.resolve();

    // The gesture is gone immediately — no lingering stale drag during the
    // dispatch window that a stray pointermove could resurrect by identity
    // mismatch with a deferred clear.
    expect(runtime.getSnapshot().ui.drag).toBeNull();

    await backend.resolveNext();
    expect(runtime.getSnapshot().ui.drag).toBeNull();
  });

  it("builds a road line from startDrag -> move -> commitDrag", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("road");
    runtime.setRoadPreset("twoWay");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 4, y: 0 });
    const snap = await runtime.commitDrag();
    for (const x of [1, 2, 3, 4]) {
      expect(tileKind(runtime, x, 0)).toBe("road");
    }
    expect(snap.ui.drag).toBeNull();
  });

  it("treats a zero-length drag as a tap (cycles an existing road's direction)", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("road");
    runtime.setRoadPreset("twoWay");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 2, y: 0 });
    await runtime.commitDrag();

    runtime.setRoadPreset("oneWay");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 1, y: 0 });
    await runtime.commitDrag();
    expect(
      runtime.getSnapshot().state.map.tiles.find((t) => t.x === 1 && t.y === 0)
        ?.oneWay,
    ).toBe("north");
  });

  it("defers a road click's lay-vs-cycle decision until queued road updates drain", async () => {
    // A road click enqueued behind a pending road drag must re-read the tile
    // kind at execution time. Without the deferral the click would capture
    // `layRoad` at enqueue time (tile still empty) and lay a road on a tile
    // the draining drag had just turned into a road, instead of cycling that
    // road's direction.
    const backend = deferredDispatchBackend();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("road");
    runtime.setRoadPreset("oneWay");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 3, y: 0 });
    const dragCommit = runtime.commitDrag(); // enqueues layRoadLine, suspends

    // Enqueue a road click on a tile the drag is about to turn into a road.
    const clickPromise = runtime.handleTileClick({ x: 2, y: 0 });
    await Promise.resolve(); // let the drag dispatch start and suspend

    // Resolve the drag: tiles (1,0)-(3,0) become road.
    await backend.resolveNext();
    await dragCommit;

    // The click's computed intent now runs against the drained state, sees
    // (2,0) is a road, and dispatches cycleRoadDirection (not layRoad).
    await backend.resolveNext();
    await clickPromise;

    expect(backend.intents).toContainEqual({
      type: "cycleRoadDirection",
      point: { x: 2, y: 0 },
    });
    expect(
      backend.intents.some(
        (intent) =>
          intent.type === "layRoad" &&
          intent.point.x === 2 &&
          intent.point.y === 0,
      ),
    ).toBe(false);
  });

  it("keeps the preset captured at commit time when a queued road click drains", async () => {
    const backend = deferredDispatchBackend();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("road");
    runtime.setRoadPreset("twoWay");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 3, y: 0 });
    const dragCommit = runtime.commitDrag();

    runtime.setRoadPreset("oneWay");
    const clickPromise = runtime.handleTileClick({ x: 2, y: 0 });
    await Promise.resolve();
    runtime.setRoadPreset("twoWay");

    await backend.resolveNext();
    await dragCommit;
    await backend.resolveNext();
    await clickPromise;

    expect(backend.intents).toContainEqual({
      type: "cycleRoadDirection",
      point: { x: 2, y: 0 },
    });
  });

  it("dispatches nothing when an existing road is clicked under a lane preset", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("road");
    runtime.setRoadPreset("twoWay");
    await runtime.handleTileClick({ x: 1, y: 0 });
    expect(
      runtime.getSnapshot().state.map.tiles.find((t) => t.x === 1 && t.y === 0)
        ?.kind,
    ).toBe("road");

    const intentsBefore = backend.intents.length;
    const clicked = await runtime.handleTileClick({ x: 1, y: 0 });

    expect(backend.intents).toHaveLength(intentsBefore);
    expect(clicked.rejection).toBeNull();
    expect(
      clicked.state.map.tiles.find((t) => t.x === 1 && t.y === 0)?.oneWay,
    ).toBeUndefined();
  });

  it("uses the same inclusive rectangle for remove preview and commit", async () => {
    const previewMutations: RoadMutation[] = [];
    const backend = backendSpy();
    backend.previewRoadMutation = vi.fn(async (request) => {
      previewMutations.push(request.mutation);
      const changedTiles =
        request.mutation.type === "removeAtTiles"
          ? request.mutation.points
          : request.mutation.type === "removeAtTile"
            ? [request.mutation.point]
            : [];
      return {
        generation: request.generation,
        changedTiles,
        authoredTiles: [],
        generatedStructures: [],
        cost: 0,
        skippedTiles: [],
        routeImpacts: [],
        warnings: [],
        rejection: null,
      };
    });
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      backend,
      hoverPreviewDebounceMs: 0,
    });

    runtime.setTool("remove");
    runtime.startDrag({ x: 2, y: 3 });
    runtime.setDragCurrent({ x: 4, y: 4 });

    const expected = [
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 4, y: 3 },
      { x: 2, y: 4 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
    ];
    expect(previewMutations.at(-1)).toEqual({
      type: "removeAtTiles",
      points: expected,
    });

    await runtime.commitDrag();
    expect(backend.intents.at(-1)).toEqual({
      type: "removeAtTiles",
      points: expected,
    });
  });

  it("bulldozes a line with the remove tool drag", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("road");
    runtime.setRoadPreset("twoWay");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 3, y: 0 });
    await runtime.commitDrag();
    runtime.setTool("remove");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 3, y: 0 });
    await runtime.commitDrag();
    for (const x of [1, 2, 3]) {
      expect(tileKind(runtime, x, 0)).toBe("empty");
    }
  });

  it("cancelDrag clears the drag without building", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("road");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 4, y: 0 });
    runtime.cancelDrag();
    expect(runtime.getSnapshot().ui.drag).toBeNull();
    expect(tileKind(runtime, 4, 0)).toBe("empty");
  });

  it("startDrag captures the tool and ignores a non-drag tool", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("inspect");
    runtime.startDrag({ x: 1, y: 0 });
    expect(runtime.getSnapshot().ui.drag).toBeNull();
  });

  it("startDrag on the area tool without a selected area is a no-op", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("area");

    const before = runtime.getSnapshot();
    const after = runtime.startDrag({ x: 1, y: 1 });

    expect(after.ui.drag).toBeNull();
    expect(after.state).toBe(before.state);
    expect(after.ui).toBe(before.ui);
  });

  it("setDragCurrent ignores an off-map (null) move so the preview holds", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("road");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 4, y: 0 });
    runtime.setDragCurrent(null);
    const gesture = runtime.getSnapshot().ui.drag;
    expect(gesture).not.toBeNull();
    expect(gesture?.current).toEqual({ x: 4, y: 0 });
  });

  it("builds one street tile when an avenue drag retracts to its start", async () => {
    // The brief's chip rule end to end: hover names Street with the avenue
    // drag hint, dragging out names the armed preset, pulling back to the
    // start restores the one-tile street, and the release builds the same
    // layRoad a click sends — never a layRoadLine.
    const previews = deferredPreviewBackend(fullRustSnapshot());
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: previews.backend,
    });
    const badgeText = (snap: RuntimeSnapshot) =>
      selectMapTextOverlayItems(snap.state, snap.ui).find(
        (item) => item.kind === "cursorBadge",
      )?.text;

    runtime.setTool("road");
    runtime.setRoadPreset("dualBidirectional");

    // Hover: one tile is always a street; the hint names what a drag lays.
    runtime.setHoverTile({ x: 5, y: 5 });
    expect(badgeText(runtime.getSnapshot())).toBe(
      "⦿ Street · Drag for an avenue …",
    );

    // Press and drag out: the stroke names the armed preset.
    runtime.startDrag({ x: 5, y: 5 });
    runtime.setDragCurrent({ x: 8, y: 5 });
    expect(badgeText(runtime.getSnapshot())).toBe("⦿ Avenue …");

    // Pull back to the start: the chip returns to the one-tile street.
    runtime.setDragCurrent({ x: 5, y: 5 });
    expect(badgeText(runtime.getSnapshot())).toBe(
      "⦿ Street · Drag for an avenue …",
    );

    // Release: the same single-tile layRoad a click sends.
    await runtime.commitDrag();
    await flushPromises();
    expect(previews.backend.intents).toContainEqual({
      type: "layRoad",
      point: { x: 5, y: 5 },
    });
    expect(
      previews.backend.intents.some((intent) => intent.type === "layRoadLine"),
    ).toBe(false);
    expect(tileKind(runtime, 5, 5)).toBe("road");
    expect(
      runtime
        .getSnapshot()
        .state.map.tiles.find((tile) => tile.x === 5 && tile.y === 5)?.oneWay,
    ).toBeUndefined();
  });
});

describe("runtime track tap feedback", () => {
  it("replaces earlier feedback without a dispatch and clears on a valid drag", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    backend.rejectNextDispatch();
    await runtime.setSpeed(2);
    expect(runtime.getSnapshot().shell.actionFeedback?.source).toBe(
      "rejection",
    );
    const dispatched = backend.intents.length;

    runtime.setTool("track");
    const tap = await runtime.handleTileClick({ x: 5, y: 5 });
    expect(backend.intents).toHaveLength(dispatched);
    expect(tap.rejection).toBeNull();
    expect(tap.shell.actionFeedback).toEqual({
      source: "trackTap",
      tone: "info",
      message:
        "Track needs at least two tiles. Drag across any tiles on the map to run metro track underground.",
      details: [],
      dismissible: true,
      announce: true,
    });

    // A touch-style jitter inside one tile is the same tap, not a dispatch.
    runtime.startDrag({ x: 5, y: 5 });
    runtime.setDragCurrent({ x: 5, y: 5 });
    await runtime.commitDrag();
    expect(backend.intents).toHaveLength(dispatched);
    expect(runtime.getSnapshot().shell.actionFeedback?.source).toBe("trackTap");

    runtime.startDrag({ x: 5, y: 5 });
    runtime.setDragCurrent({ x: 7, y: 5 });
    const dragged = await runtime.commitDrag();
    expect(backend.intents).toContainEqual({
      type: "layTrackLine",
      points: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
        { x: 7, y: 5 },
      ],
    });
    expect(dragged.ui.trackTapNotice).toBeNull();
    expect(dragged.shell.actionFeedback).toBeNull();
  });

  it("removes track on single click, single-tile drag, and rectangle drag and reports Removing / Track mode", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    const armed = runtime.setTool("removeTrack");
    expect(armed.shell.command.activeModeEyebrow).toBe("Removing");
    expect(armed.shell.command.activeModeLabel).toBe("Track");
    expect(armed.shell.command.buildToolActive).toBe(true);

    await runtime.handleTileClick({ x: 4, y: 4 });
    expect(backend.intents.at(-1)).toEqual({
      type: "removeTrack",
      points: [{ x: 4, y: 4 }],
    });

    const started = runtime.startDrag({ x: 5, y: 5 });
    expect(started.ui).toMatchObject({
      activeTool: "removeTrack",
      drag: {
        tool: "removeTrack",
        start: { x: 5, y: 5 },
        current: { x: 5, y: 5 },
      },
    });
    await runtime.commitDrag();
    expect(backend.intents.at(-1)).toEqual({
      type: "removeTrack",
      points: [{ x: 5, y: 5 }],
    });

    runtime.startDrag({ x: 2, y: 3 });
    runtime.setDragCurrent({ x: 3, y: 4 });
    await runtime.commitDrag();
    expect(backend.intents.at(-1)).toEqual({
      type: "removeTrack",
      points: [
        { x: 2, y: 3 },
        { x: 3, y: 3 },
        { x: 2, y: 4 },
        { x: 3, y: 4 },
      ],
    });
  });
  it("keeps a tap notice when a dispatch queued before the tap resolves", async () => {
    const backend = deferredDispatchBackend();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    const queued = runtime.setSpeed(2);
    await flushPromises();
    runtime.setTool("track");
    await runtime.handleTileClick({ x: 5, y: 5 });
    expect(runtime.getSnapshot().shell.actionFeedback?.source).toBe("trackTap");

    await backend.resolveNext();
    await queued;
    await flushPromises();

    expect(runtime.getSnapshot().shell.actionFeedback?.source).toBe("trackTap");
    expect(runtime.getSnapshot().ui.trackTapNotice).not.toBeNull();
  });
});

describe("gameplay feedback lifetime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("expires visible feedback after four seconds across applied ticks and gives deferred feedback its full interval", async () => {
    const backend = backendSpy(fullRustSnapshot({ paused: false }));
    const rejectionRuntime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    const rejectionListener = vi.fn();
    rejectionRuntime.subscribe(rejectionListener);

    backend.rejectNextDispatch();
    await rejectionRuntime.setSpeed(2);
    expect(rejectionRuntime.getSnapshot().shell.actionFeedback?.source).toBe(
      "rejection",
    );
    rejectionListener.mockClear();

    // An applied tick partway through the interval publishes but must not
    // restart the deadline.
    vi.advanceTimersByTime(1_000);
    await rejectionRuntime.tick(1);
    expect(rejectionListener).toHaveBeenCalled();

    // A later hover, after fake time has already advanced, must not restart
    // the deadline either.
    vi.advanceTimersByTime(1_000);
    rejectionRuntime.setHoverTile({ x: 5, y: 5 });
    vi.advanceTimersByTime(1_999);
    expect(rejectionRuntime.getSnapshot().shell.actionFeedback?.source).toBe(
      "rejection",
    );

    const beforeExpiry = rejectionListener.mock.calls.length;
    vi.advanceTimersByTime(1);
    expect(rejectionRuntime.getSnapshot().shell.actionFeedback).toBeNull();
    // The runtime delivered the cleared snapshot itself: one publish at the
    // original deadline, no input or tick needed for subscribers to see it.
    expect(rejectionListener).toHaveBeenCalledTimes(beforeExpiry + 1);
    expect(
      rejectionListener.mock.calls.at(-1)?.[0].shell.actionFeedback,
    ).toBeNull();

    // Deferred behind an open draft (paused runtime): the interval starts only
    // once Cancel surfaces it, so it still receives all four seconds and the
    // subscriber receives the cleared snapshot at expiry.
    const deferred = deferredDispatchBackend();
    const draftRuntime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: deferred,
    });
    deferred.rejectNextDispatchWith({
      code: "blockedTile",
      context: { affectedRouteIds: [] },
    });
    const dispatch = draftRuntime.setSpeed(2);
    await flushPromises();
    draftRuntime.setTool("busRoute");
    expect(draftRuntime.getSnapshot().ui.routeDraft).not.toBeNull();
    await deferred.resolveNext();
    await dispatch;
    await flushPromises();

    const hidden = draftRuntime.getSnapshot();
    expect(hidden.rejection).not.toBeNull();
    expect(hidden.shell.actionFeedback).toBeNull();
    vi.advanceTimersByTime(5_000);
    expect(draftRuntime.getSnapshot().rejection).not.toBeNull();

    draftRuntime.cancelRouteDraft();
    expect(draftRuntime.getSnapshot().shell.actionFeedback?.source).toBe(
      "rejection",
    );
    const draftListener = vi.fn();
    draftRuntime.subscribe(draftListener);

    vi.advanceTimersByTime(3_999);
    expect(draftRuntime.getSnapshot().shell.actionFeedback?.source).toBe(
      "rejection",
    );

    const beforeDeferredExpiry = draftListener.mock.calls.length;
    vi.advanceTimersByTime(1);
    expect(draftRuntime.getSnapshot().shell.actionFeedback).toBeNull();
    expect(draftListener).toHaveBeenCalledTimes(beforeDeferredExpiry + 1);
    expect(
      draftListener.mock.calls.at(-1)?.[0].shell.actionFeedback,
    ).toBeNull();
  });

  it("expiring only the visible rejection reveals a waiting road-direction notice", async () => {
    const baseSnapshot = fullRustSnapshot();
    const backend = deferredDispatchBackend({
      ...baseSnapshot,
      map: updateTile(baseSnapshot.map, { x: 14, y: 7 }, (tile) => ({
        ...tile,
        kind: "road",
      })),
    });
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    runtime.setTool("road");
    runtime.setRoadPreset("oneWay");
    const cycle = runtime.handleTileClick({ x: 14, y: 7 });
    await flushPromises();
    runtime.setTool("busRoute");
    await backend.resolveNext();
    await cycle;
    await flushPromises();
    expect(runtime.getSnapshot().ui.roadDirectionNotice).not.toBeNull();
    expect(runtime.getSnapshot().shell.actionFeedback).toBeNull();

    backend.rejectNextDispatch();
    const rejected = runtime.setSpeed(2);
    await flushPromises();
    await backend.resolveNext();
    await rejected;
    await flushPromises();

    const surfaced = runtime.cancelRouteDraft();
    expect(surfaced.shell.actionFeedback?.source).toBe("rejection");
    expect(surfaced.ui.roadDirectionNotice).not.toBeNull();

    vi.advanceTimersByTime(4_000);

    expect(runtime.getSnapshot().rejection).toBeNull();
    expect(runtime.getSnapshot().shell.actionFeedback?.source).toBe(
      "roadDirection",
    );
    expect(runtime.getSnapshot().ui.roadDirectionNotice).not.toBeNull();
  });

  it("never lets an old timer clear replacement feedback, explicit dismissal, or teardown", async () => {
    const backend = deferredDispatchBackend(
      fullRustSnapshot({ paused: false }),
    );
    const pendingTick: { release: (() => void) | null } = { release: null };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: {
        ...backend,
        async tick(deltaSeconds) {
          await new Promise<void>((resolve) => {
            pendingTick.release = resolve;
          });
          return backend.tick(deltaSeconds);
        },
      },
    });
    const listener = vi.fn();
    runtime.subscribe(listener);

    const rejectAs = async (rejection: GameplayRejection): Promise<void> => {
      backend.rejectNextDispatchWith(rejection);
      const dispatch = runtime.setSpeed(2);
      await flushPromises();
      await backend.resolveNext();
      await dispatch;
      await flushPromises();
    };

    await rejectAs({ code: "blockedTile", context: { affectedRouteIds: [] } });
    expect(runtime.getSnapshot().shell.actionFeedback?.source).toBe(
      "rejection",
    );

    vi.advanceTimersByTime(2_000);
    await rejectAs({
      code: "buildingRequiresMatchingZone",
      context: { affectedRouteIds: [] },
    });
    const zoneCopy =
      "Buildings need zoned land. Paint a matching zone here first.";
    expect(runtime.getSnapshot().shell.actionFeedback?.message).toBe(zoneCopy);

    // The first rejection's deadline passes without clearing the replacement.
    vi.advanceTimersByTime(2_000);
    expect(runtime.getSnapshot().shell.actionFeedback?.message).toBe(zoneCopy);

    // The replacement clears on its own deadline.
    vi.advanceTimersByTime(1_999);
    expect(runtime.getSnapshot().shell.actionFeedback?.message).toBe(zoneCopy);
    vi.advanceTimersByTime(1);
    expect(runtime.getSnapshot().shell.actionFeedback).toBeNull();

    // Explicit dismissal cancels the pending expiry.
    await rejectAs({ code: "blockedTile", context: { affectedRouteIds: [] } });
    vi.advanceTimersByTime(1_000);
    const beforeDismiss = listener.mock.calls.length;
    runtime.dismissRejection();
    expect(runtime.getSnapshot().shell.actionFeedback).toBeNull();
    const afterDismiss = listener.mock.calls.length;
    // Clearing only the out-of-UI rejection must still publish once.
    expect(afterDismiss).toBe(beforeDismiss + 1);
    vi.advanceTimersByTime(4_000);
    expect(listener.mock.calls.length).toBe(afterDismiss);
    expect(runtime.getSnapshot().shell.actionFeedback).toBeNull();

    // Teardown cancels the pending expiry and suppresses re-arming from an
    // update already admitted before stop().
    await rejectAs({ code: "blockedTile", context: { affectedRouteIds: [] } });
    vi.advanceTimersByTime(1_000);
    const tick = runtime.tick(1);
    await flushPromises();
    const release = pendingTick.release;
    if (release === null) throw new Error("tick was not admitted");
    runtime.stop();
    release();
    await tick;
    await flushPromises();
    const afterStop = listener.mock.calls.length;
    vi.advanceTimersByTime(4_000);
    expect(listener.mock.calls.length).toBe(afterStop);
    expect(runtime.getSnapshot().rejection?.code).toBe("blockedTile");

    // Restart resumes the lifetime for feedback still on screen.
    runtime.start();
    const afterStart = listener.mock.calls.length;
    vi.advanceTimersByTime(4_000);
    expect(listener.mock.calls.length).toBe(afterStart + 1);
    expect(runtime.getSnapshot().shell.actionFeedback).toBeNull();
  });
});

describe("day-end notice", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const CLOSED_DAY = {
    day: 0,
    fares: 5_400,
    runningCosts: 800,
    trips: 120,
    transitTrips: 45,
  };

  /** Tick backend whose applied ticks re-post the armed day as a fresh
   *  closed-day record, like the engine's per-frame record allocation. */
  function rolloverBackend() {
    const base = backendSpy(fullRustSnapshot({ paused: false }));
    let repostDay: number | null = null;
    const backend: BackendSpy = {
      ...base,
      async tick(deltaSeconds) {
        const result = await base.tick(deltaSeconds);
        if (result.applied && repostDay !== null) {
          base.setSnapshot({
            ...base.snapshotInternal(),
            lastClosedDay: { ...CLOSED_DAY, day: repostDay },
          });
          return {
            update: createPresentationUpdate(base.snapshotInternal(), false),
            applied: true,
            rejection: null,
          };
        }
        return result;
      },
    };
    return { backend, setRepostDay: (day: number | null) => (repostDay = day) };
  }

  it("announces one live rollover, ignores re-posted frames, expires after four seconds, and never replays a restored summary", async () => {
    const { backend, setRepostDay } = rolloverBackend();
    const store = createMemoryCitySaveStore();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: null,
    });
    const listener = vi.fn();
    runtime.subscribe(listener);

    expect(runtime.getSnapshot().ui.dayEndNotice).toBeNull();

    // A live tick that closes day 0 (zero-based) arms exactly one notice.
    setRepostDay(0);
    await runtime.tick(1);
    const noticed = runtime.getSnapshot();
    expect(noticed.state.lastClosedDay).toEqual(CLOSED_DAY);
    expect(noticed.ui.dayEndNotice).toEqual(CLOSED_DAY);
    expect(noticed.shell.dayEndNotice).toBe(
      "Day 1 closed. Fares +$5,400 · running costs −$800",
    );

    // Re-posted frames allocate a fresh equal-day record; identity is the
    // day, so the notice object and its remaining lifetime never restart.
    listener.mockClear();
    vi.advanceTimersByTime(1_000);
    await runtime.tick(1);
    expect(runtime.getSnapshot().state.lastClosedDay).not.toBe(
      noticed.state.lastClosedDay,
    );
    expect(runtime.getSnapshot().state.lastClosedDay).toEqual(CLOSED_DAY);
    expect(runtime.getSnapshot().ui.dayEndNotice).toBe(noticed.ui.dayEndNotice);

    vi.advanceTimersByTime(2_999);
    expect(runtime.getSnapshot().ui.dayEndNotice).toBe(noticed.ui.dayEndNotice);

    const beforeExpiry = listener.mock.calls.length;
    const dirtyBeforeExpiry = runtime.getSnapshot().persistence.dirty;
    vi.advanceTimersByTime(1);
    const expired = runtime.getSnapshot();
    expect(expired.ui.dayEndNotice).toBeNull();
    expect(expired.shell.dayEndNotice).toBeNull();
    // Expiry is UI-only: it neither dirties nor cleans the save.
    expect(expired.persistence.dirty).toBe(dirtyBeforeExpiry);
    expect(listener).toHaveBeenCalledTimes(beforeExpiry + 1);
    expect(listener.mock.calls.at(-1)?.[0].ui.dayEndNotice).toBeNull();

    // A persisted summary restored from a save never replays the notice:
    // restore installs fresh UI through createUiState().
    await store.createCity({
      city: {
        id: "city-closed",
        name: "Closed City",
        createdAt: "2026-12-11T09:00:00.000Z",
        templateId: "crossroads",
        chapter: null,
      },
      savedAt: "2026-12-11T10:00:00.000Z",
      snapshot: fullRustSnapshot({ lastClosedDay: CLOSED_DAY }),
    });
    await runtime.persistence.load("city-closed");
    const restored = runtime.getSnapshot();
    expect(restored.state.lastClosedDay).toEqual(CLOSED_DAY);
    expect(restored.ui.dayEndNotice).toBeNull();
    expect(restored.shell.dayEndNotice).toBeNull();

    // A tick admitted after stop still applies and publishes its new closed
    // day, but the suspended lifetime cannot arm until start() resumes it;
    // the surfaced notice then receives its full four seconds.
    runtime.stop();
    setRepostDay(1);
    await runtime.tick(1);
    const stopped = runtime.getSnapshot();
    expect(stopped.state.lastClosedDay?.day).toBe(1);
    expect(stopped.ui.dayEndNotice).toEqual({ ...CLOSED_DAY, day: 1 });
    vi.advanceTimersByTime(10_000);
    expect(runtime.getSnapshot().ui.dayEndNotice).not.toBeNull();

    runtime.start();
    vi.advanceTimersByTime(3_999);
    expect(runtime.getSnapshot().ui.dayEndNotice).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(runtime.getSnapshot().ui.dayEndNotice).toBeNull();
  });

  it("replaces an active notice with a newer closed day for a full four seconds", async () => {
    const { backend, setRepostDay } = rolloverBackend();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    setRepostDay(0);
    await runtime.tick(1);
    const firstNotice = runtime.getSnapshot().ui.dayEndNotice;
    expect(firstNotice).toEqual(CLOSED_DAY);

    vi.advanceTimersByTime(1_000);
    setRepostDay(1);
    await runtime.tick(1);
    const secondNotice = runtime.getSnapshot().ui.dayEndNotice;
    expect(secondNotice).toEqual({ ...CLOSED_DAY, day: 1 });
    expect(secondNotice).not.toBe(firstNotice);

    vi.advanceTimersByTime(3_999);
    expect(runtime.getSnapshot().ui.dayEndNotice).toBe(secondNotice);
    vi.advanceTimersByTime(1);
    expect(runtime.getSnapshot().ui.dayEndNotice).toBeNull();
  });

  it("cancels an active notice timer on stop and resumes a fresh lifetime on start", async () => {
    const { backend, setRepostDay } = rolloverBackend();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    setRepostDay(0);
    await runtime.tick(1);
    const notice = runtime.getSnapshot().ui.dayEndNotice;
    expect(notice).toEqual(CLOSED_DAY);

    vi.advanceTimersByTime(1_000);
    runtime.stop();
    vi.advanceTimersByTime(10_000);
    expect(runtime.getSnapshot().ui.dayEndNotice).toBe(notice);

    runtime.start();
    vi.advanceTimersByTime(3_999);
    expect(runtime.getSnapshot().ui.dayEndNotice).toBe(notice);
    vi.advanceTimersByTime(1);
    expect(runtime.getSnapshot().ui.dayEndNotice).toBeNull();
  });
});

describe("runtime area drag", () => {
  function areaAt(runtime: RuntimeController, x: number, y: number) {
    return runtime
      .getSnapshot()
      .state.map.tiles.find((tile) => tile.x === x && tile.y === y)?.area;
  }

  it("selects an area independently from buildings and tools", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    runtime.setArea("residential");

    expect(runtime.getSnapshot().ui).toMatchObject({
      activeTool: "area",
      selectedArea: "residential",
      selectedBuilding: null,
      drag: null,
    });
    expect(runtime.getSnapshot().shell.command).toMatchObject({
      activeModeEyebrow: "Painting",
      activeModeLabel: "Residential zone",
      buildToolActive: true,
    });
  });

  it("paints an area rectangle from startDrag -> move -> commitDrag", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setArea("commercial");
    runtime.startDrag({ x: 1, y: 1 });
    runtime.setDragCurrent({ x: 2, y: 2 });

    const snap = await runtime.commitDrag();

    expect(areaAt(runtime, 1, 1)).toBe("commercial");
    expect(areaAt(runtime, 2, 1)).toBe("commercial");
    expect(areaAt(runtime, 1, 2)).toBe("commercial");
    expect(areaAt(runtime, 2, 2)).toBe("commercial");
    expect(areaAt(runtime, 3, 2)).toBeUndefined();
    expect(snap.ui.drag).toBeNull();
  });

  it("paints a single tile area drag", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setArea("office");
    runtime.startDrag({ x: 1, y: 1 });

    await runtime.commitDrag();

    expect(areaAt(runtime, 1, 1)).toBe("office");
  });

  it("clears area selection when a building is selected", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setArea("residential");
    runtime.setBuilding("smallHouse");

    expect(runtime.getSnapshot().ui.selectedArea).toBeNull();
  });
});

describe("Build destination persistence", () => {
  it("keeps the Build dock open on its group when any Build item is picked", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setCommandDestination("build");
    runtime.setBuildGroup("roads");

    const road = runtime.armRoad("oneWay").ui;
    expect(road.activeTool).toBe("road");
    expect(road.activeCommandDestination).toBe("build");
    expect(road.activeBuildGroup).toBe("roads");

    runtime.setRoadPreset("dualBidirectional");
    expect(runtime.getSnapshot().ui.activeCommandDestination).toBe("build");

    runtime.setBuildGroup("buildings");
    const building = runtime.setBuilding("smallHouse").ui;
    expect(building.activeCommandDestination).toBe("build");
    expect(building.activeBuildGroup).toBe("buildings");

    runtime.setBuildGroup("roads");
    const roundabout = runtime.armRoundabout("compact2x2").ui;
    expect(roundabout.activeTool).toBe("roundabout");
    expect(roundabout.activeCommandDestination).toBe("build");
    expect(roundabout.activeBuildGroup).toBe("roads");

    const select = runtime.setTool("inspect").ui;
    expect(select.activeCommandDestination).toBe("build");
    expect(select.activeBuildGroup).toBe("roads");

    const demolish = runtime.setTool("remove").ui;
    expect(demolish.activeCommandDestination).toBe("build");
    expect(demolish.activeBuildGroup).toBe("roads");
  });

  it("still opens Lines over Build and clears the drill-down", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setCommandDestination("build");
    runtime.setBuildGroup("roads");

    const draft = runtime.setTool("busRoute").ui;
    expect(draft.routeDraft).not.toBeNull();
    expect(draft.activeCommandDestination).toBe("lines");
    expect(draft.activeBuildGroup).toBeNull();
  });
});

describe("fake backend applyIntent coverage", () => {
  function tileAt(snapshot: RustGameSnapshot, x: number, y: number) {
    return snapshot.map.tiles.find((tile) => tile.x === x && tile.y === y);
  }

  // Guards against regressions where a GameIntent silently falls through the
  // reducer and no-ops while the spy still reports `applied: true`.
  it("applies layTrackLine and removeAtTile to the map", async () => {
    const backend = backendSpy();

    const laid = await backend.dispatch({
      type: "layTrackLine",
      points: [
        { x: 2, y: 3 },
        { x: 3, y: 3 },
      ],
    });
    expect(laid.applied).toBe(true);
    expect(tileAt(backend.snapshotInternal(), 2, 3)?.hasTrack).toBe(true);

    const removedSurface = await backend.dispatch({
      type: "removeAtTile",
      point: { x: 2, y: 3 },
    });
    expect(removedSurface.applied).toBe(true);
    expect(tileAt(backend.snapshotInternal(), 2, 3)?.kind).toBe("empty");
    expect(tileAt(backend.snapshotInternal(), 2, 3)?.hasTrack).toBe(true);

    const removedTrack = await backend.dispatch({
      type: "removeTrack",
      points: [{ x: 2, y: 3 }],
    });
    expect(removedTrack.applied).toBe(true);
    expect(tileAt(backend.snapshotInternal(), 2, 3)?.hasTrack).toBe(false);
  });

  it("applies addMetroStation and atomic createRoute to transit", async () => {
    const backend = backendSpy();

    const _station = await backend.dispatch({
      type: "addMetroStation",
      point: { x: 4, y: 5 },
    });
    expect(backend.snapshotInternal().transit.stations).toHaveLength(1);
    expect(
      backend.snapshotInternal().transit.stations[0].platforms,
    ).toHaveLength(2);

    const _line = await backend.dispatch({
      type: "createRoute",
      mode: "metro",
      pattern: "loop",
      waypointIds: ["station-001"],
    });
    expect(backend.snapshotInternal().transit.metroLines).toHaveLength(1);
    expect(backend.snapshotInternal().transit.metroLines[0].stationIds).toEqual(
      ["station-001"],
    );
  });

  it("applies assignRouteToPlatform to the targeted platform", async () => {
    const backend = backendSpy();
    await backend.dispatch({ type: "addBusStop", point: { x: 1, y: 1 } });
    await backend.dispatch({
      type: "createRoute",
      mode: "bus",
      pattern: "loop",
      waypointIds: ["stop-001"],
    });

    const _reassigned = await backend.dispatch({
      type: "assignRouteToPlatform",
      nodeId: "stop-001",
      routeId: "route-001",
      platformId: "stop-001-p1",
    });
    const platform = backend
      .snapshotInternal()
      .transit.stops[0].platforms.find(
        (candidate) => candidate.id === "stop-001-p1",
      );
    expect(platform?.routeIds).toContain("route-001");
  });

  it("dispatches addBusStop through handleTileClick with the busStop tool", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("busStop");
    await runtime.handleTileClick({ x: 5, y: 5 });
    expect(backend.intents).toContainEqual({
      type: "addBusStop",
      point: { x: 5, y: 5 },
    });
  });

  it("dispatches addMetroStation through handleTileClick with the metroStation tool", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("metroStation");
    await runtime.handleTileClick({ x: 4, y: 4 });
    expect(backend.intents).toContainEqual({
      type: "addMetroStation",
      point: { x: 4, y: 4 },
    });
  });

  it("does not dispatch or dirty the city when clicking with the track tool", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("track");
    const before = runtime.getSnapshot();
    await runtime.handleTileClick({ x: 2, y: 3 });
    const after = runtime.getSnapshot();
    expect(backend.intents).toHaveLength(0);
    expect(after.state).toBe(before.state);
    expect(after.persistence.dirty).toBe(before.persistence.dirty);
    expect(after.persistence.playerDirty).toBe(before.persistence.playerDirty);
  });

  it("dispatches removeAtTile through handleTileClick with the remove tool", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("remove");
    await runtime.handleTileClick({ x: 2, y: 3 });
    expect(backend.intents).toContainEqual({
      type: "removeAtTile",
      point: { x: 2, y: 3 },
    });
  });

  it("commitDrag is a no-op when no drag gesture is active", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const before = runtime.getSnapshot();
    await runtime.commitDrag();
    const after = runtime.getSnapshot();
    expect(after.state).toBe(before.state);
    expect(after.ui).toBe(before.ui);
  });

  it("commits no intent for zero-length, jittered, or retracted track drags", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("track");
    const before = runtime.getSnapshot();

    runtime.startDrag({ x: 3, y: 3 });
    await runtime.commitDrag();
    runtime.startDrag({ x: 4, y: 4 });
    runtime.setDragCurrent({ x: 4, y: 4 });
    await runtime.commitDrag();
    runtime.startDrag({ x: 5, y: 5 });
    runtime.setDragCurrent({ x: 7, y: 5 });
    runtime.setDragCurrent({ x: 5, y: 5 });
    await runtime.commitDrag();

    const after = runtime.getSnapshot();
    expect(backend.intents).toHaveLength(0);
    expect(after.state).toBe(before.state);
    expect(after.persistence.dirty).toBe(before.persistence.dirty);
    expect(after.persistence.playerDirty).toBe(before.persistence.playerDirty);
    expect(after.ui.roadMutationPreview).toBeNull();
    expect(after.ui.roadMutationPreviewPending).toBe(false);
  });

  it("commits a multi-tile track drag as a layTrackLine intent", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    runtime.setTool("track");
    runtime.startDrag({ x: 1, y: 0 });
    runtime.setDragCurrent({ x: 3, y: 0 });
    await runtime.commitDrag();
    expect(backend.intents).toContainEqual({
      type: "layTrackLine",
      points: [
        { x: 1, y: 0 },
        { x: 2, y: 0 },
        { x: 3, y: 0 },
      ],
    });
  });

  it("saveRouteDraft is a no-op when the active tool is not a route tool", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setTool("inspect");
    const before = runtime.getSnapshot();
    await runtime.saveRouteDraft();
    const after = runtime.getSnapshot();
    expect(after.state).toBe(before.state);
    expect(after.ui).toBe(before.ui);
  });

  it("saveRouteDraft defers one-way closing validation to Rust", async () => {
    const backend = backendSpy();
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });
    // Build a one-way road so the closing loop can't path back.
    runtime.setTool("road");
    runtime.setRoadPreset("oneWay");
    runtime.startDrag({ x: 7, y: 8 });
    runtime.setDragCurrent({ x: 15, y: 8 });
    await runtime.commitDrag();
    // Add two stops and draft a route.
    runtime.setTool("busStop");
    await runtime.handleTileClick({ x: 7, y: 8 });
    await runtime.handleTileClick({ x: 15, y: 8 });
    runtime.setTool("busRoute");
    runtime.handleTileClick({ x: 7, y: 8 });
    runtime.handleTileClick({ x: 15, y: 8 });
    await flushPromises();
    await runtime.saveRouteDraft();
    const after = runtime.getSnapshot();
    expect(backend.intents).toContainEqual({
      type: "createRoute",
      mode: "bus",
      pattern: "loop",
      waypointIds: ["stop-001", "stop-002"],
    });
    expect(after.ui.routeDraft).toBeNull();
  });

  it("toggleRouteActive is a no-op when the route does not exist at call time", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const before = runtime.getSnapshot();
    await runtime.toggleRouteActive("route-999");
    const after = runtime.getSnapshot();
    expect(after.state).toBe(before.state);
    expect(after.ui).toBe(before.ui);
  });

  it("toggleRouteActive bails when the route is deleted between enqueue and execution", async () => {
    // The route exists at call time (sync lookup passes), but a prior queued
    // deleteRoute resolves before the toggle's closure runs, so the closure
    // finds the route gone and returns null (no setRouteActive dispatched).
    const snapshotWithRoute = fullRustSnapshot({
      transit: {
        stops: [
          createStop("stop-001", { x: 14, y: 7 }),
          createStop("stop-002", { x: 14, y: 8 }),
        ],
        stations: [],
        routes: [
          {
            id: "route-001",
            name: "Bus 1",
            color: "#2563eb",
            stopIds: ["stop-001", "stop-002"],
            vehicleIds: [],
            active: true,
            pattern: "loop",
            revision: 0,
            legs: [],
            pathBroken: false,
            targetHeadwaySeconds: null,
          },
        ],
        metroLines: [],
        vehicles: [],
      },
    });
    const backend = deferredDispatchBackend(snapshotWithRoute);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
    });

    // Queue a deleteRoute (deferred — won't resolve until resolveNext).
    const deletePromise = runtime.deleteRoute("route-001");
    // The sync lookup in toggleRouteActive still sees the route (delete hasn't
    // resolved yet), so it queues its closure behind the delete.
    const togglePromise = runtime.toggleRouteActive("route-001");

    // Yield so the deleteRoute's queued operation starts and pushes its
    // deferred dispatch to the pending queue.
    await Promise.resolve();
    // Resolve the delete dispatch — the route is removed from state.
    // The toggle's closure then runs automatically in the queue chain: it
    // re-reads state, finds the route gone, returns null (no backend.dispatch),
    // and commits without dispatching setRouteActive.
    await backend.resolveNext();
    await deletePromise;
    await togglePromise;

    expect(backend.intents.some((i) => i.type === "setRouteActive")).toBe(
      false,
    );
  });

  it("dismissRejection is a no-op when there is no active rejection", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const before = runtime.getSnapshot();
    runtime.dismissRejection();
    const after = runtime.getSnapshot();
    expect(after.rejection).toBeNull();
    expect(after.state).toBe(before.state);
    expect(after.ui).toBe(before.ui);
  });
});

describe("UI helper no-op coverage", () => {
  it("setHoverTile is a no-op commit when the hover tile does not change", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    runtime.setHoverTile({ x: 3, y: 3 });
    const listener = vi.fn();
    runtime.subscribe(listener);
    const before = runtime.getSnapshot();
    runtime.setHoverTile({ x: 3, y: 3 });
    // Same point: commit receives identical state+ui references, does not
    // publish, and leaves the snapshot unchanged.
    expect(listener).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toEqual(before);
    expect(runtime.getSnapshot().ui.hoverTile).toEqual({ x: 3, y: 3 });
  });

  it("setRoutePattern is a no-op when no route draft is active", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const listener = vi.fn();
    runtime.subscribe(listener);
    const before = runtime.getSnapshot();
    runtime.setRoutePattern("shuttle");
    expect(listener).not.toHaveBeenCalled();
    expect(runtime.getSnapshot()).toEqual(before);
  });
});

describe("debugCaptureFrame", () => {
  it("forwards the capture to the game host and returns its frame", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    const frame = {
      width: 2,
      height: 1,
      pixels: new Uint8ClampedArray(8),
    };
    lastFakeHost()!.captureFrame.mockResolvedValue(frame);

    await expect(runtime.debugCaptureFrame()).resolves.toBe(frame);
    expect(lastFakeHost()!.captureFrame).toHaveBeenCalledOnce();
  });

  it("surfaces a null capture when the host has no canvas mounted", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });

    await expect(runtime.debugCaptureFrame()).resolves.toBeNull();
  });
});

describe("default game host", () => {
  it("rejects construction when the production host cannot start in Node", async () => {
    // No createHost seam: the runtime falls back to the production
    // createGameHost. It selects the Canvas2D fallback when WebGPU is
    // unavailable, but in Node neither renderer can start — sprite decoding
    // hits the missing Image global first — so construction rejects with
    // exactly that failure, while a fake seam would construct happily,
    // proving this exercises the production default.
    await expect(createGameRuntime({ backend: backendSpy() })).rejects.toThrow(
      "Image is not defined",
    );
  });
});

describe("chapter finish", () => {
  const CHAPTER_CITY: CitySummary = {
    id: "city-chapter",
    name: "West End",
    createdAt: "2026-12-01T09:00:00.000Z",
    templateId: "westEnd",
    savedAt: "2026-12-01T10:00:00.000Z",
    chapter: { id: "westEnd", finished: false },
  };
  const FINISHED_CITY: CitySummary = {
    ...CHAPTER_CITY,
    chapter: { id: "westEnd", finished: true },
  };
  const FINISHED_SAVED_AT = "2026-12-31T12:05:00.000Z";
  const OPEN_CHAPTER = {
    id: "westEnd" as const,
    metGoals: [false, false, false],
  };
  const FINISHED_CHAPTER = {
    id: "westEnd" as const,
    metGoals: [true, true, true],
  };

  function createChapterBackend(
    chapter: { id: "westEnd"; metGoals: boolean[] },
    paused = false,
  ) {
    const base = backendSpy(fullRustSnapshot({ paused, chapter }));
    return {
      ...base,
      async snapshotForSave() {
        return { ok: true as const, snapshot: base.snapshotInternal() };
      },
    };
  }

  // A chapter reset keeps the chapter and clears its goals, like the core.
  function createResettingChapterBackend(
    chapter: { id: "westEnd"; metGoals: boolean[] } = FINISHED_CHAPTER,
  ) {
    const base = createChapterBackend(chapter, true);
    return {
      ...base,
      async reset() {
        const resetSnapshot = fullRustSnapshot({
          paused: false,
          chapter: OPEN_CHAPTER,
        });
        base.setSnapshot(resetSnapshot);
        return {
          ok: true as const,
          update: createPresentationUpdate(resetSnapshot),
        };
      },
    };
  }

  it("opens the results card, marks the city player-edited, and saves the finish at once without waiting for autosave", async () => {
    const store = createMemoryCitySaveStore();
    await seed(
      store,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const updateCity = vi.spyOn(store, "updateCity");
    const backend = createChapterBackend(OPEN_CHAPTER);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });

    backend.setSnapshot(
      fullRustSnapshot({ paused: false, chapter: FINISHED_CHAPTER }),
    );
    await runtime.tick(1);
    expect(runtime.getSnapshot()).toMatchObject({
      state: { chapter: { id: "westEnd", finished: true } },
      ui: { chapterResultsOpen: true },
    });

    await flushAllPromises();

    expect(updateCity).toHaveBeenCalledTimes(1);
    await expect(store.readCity(CHAPTER_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: {
        city: { chapter: { id: "westEnd", finished: true } },
        savedAt: FINISHED_SAVED_AT,
        snapshot: {
          chapter: { id: "westEnd", metGoals: [true, true, true] },
        },
      },
    });
    expect(runtime.getSnapshot()).toMatchObject({
      ui: { chapterResultsOpen: true },
      persistence: {
        busy: false,
        dirty: false,
        playerDirty: false,
        save: "idle",
      },
    });
  });

  it("saves a new finish immediately after reset even when the stored mark was already finished", async () => {
    const store = createMemoryCitySaveStore();
    await seed(
      store,
      record(
        FINISHED_CITY,
        fullRustSnapshot({ paused: true, chapter: FINISHED_CHAPTER }),
      ),
    );
    const updateCity = vi.spyOn(store, "updateCity");
    const backend = createResettingChapterBackend(FINISHED_CHAPTER);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: FINISHED_CITY,
      now: () => FINISHED_SAVED_AT,
    });
    expect(runtime.getSnapshot().ui.chapterResultsOpen).toBe(false);

    const reset = await runtime.reset();
    expect(reset.state.chapter).toMatchObject({
      id: "westEnd",
      finished: false,
    });
    expect(reset.ui.chapterResultsOpen).toBe(false);
    expect(reset.persistence.activeCity?.chapter).toEqual({
      id: "westEnd",
      finished: true,
    });
    expect(updateCity).not.toHaveBeenCalled();

    backend.setSnapshot(
      fullRustSnapshot({ paused: false, chapter: FINISHED_CHAPTER }),
    );
    await runtime.tick(1);
    expect(runtime.getSnapshot()).toMatchObject({
      state: { chapter: { id: "westEnd", finished: true } },
      ui: { chapterResultsOpen: true },
    });

    await flushAllPromises();

    expect(updateCity).toHaveBeenCalledTimes(1);
    await expect(store.readCity(FINISHED_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: {
        city: { chapter: { id: "westEnd", finished: true } },
        savedAt: FINISHED_SAVED_AT,
        snapshot: {
          chapter: { id: "westEnd", metGoals: [true, true, true] },
        },
      },
    });
  });

  it("saves a reset and refinished chapter once after a rename holding the gate releases", async () => {
    const baseStore = createMemoryCitySaveStore();
    await seed(
      baseStore,
      record(
        FINISHED_CITY,
        fullRustSnapshot({ paused: true, chapter: FINISHED_CHAPTER }),
      ),
    );
    const store = createDelayedCitySaveStore(baseStore);
    store.defer("renameCity");
    const backend = createResettingChapterBackend(FINISHED_CHAPTER);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: FINISHED_CITY,
      now: () => FINISHED_SAVED_AT,
    });
    const updateCity = vi.spyOn(store, "updateCity");
    await runtime.reset();

    backend.setSnapshot(
      fullRustSnapshot({ paused: false, chapter: FINISHED_CHAPTER }),
    );
    const tick = runtime.tick(1);
    const rename = runtime.persistence.renameCity(
      FINISHED_CITY.id,
      "Renamed West End",
    );
    await store.waitForActive("renameCity");

    expect(runtime.getSnapshot()).toMatchObject({
      state: { chapter: { finished: true } },
      ui: { chapterResultsOpen: true },
      persistence: { busy: true, playerDirty: true },
    });
    expect(updateCity).not.toHaveBeenCalled();

    store.releaseNext("renameCity");
    await rename;
    await tick;
    await flushAllPromises();

    expect(updateCity).toHaveBeenCalledTimes(1);
    await expect(baseStore.readCity(FINISHED_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: {
        city: {
          name: "Renamed West End",
          chapter: { id: "westEnd", finished: true },
        },
        savedAt: FINISHED_SAVED_AT,
        snapshot: {
          chapter: { id: "westEnd", metGoals: [true, true, true] },
        },
      },
    });
  });

  it("does not start a second save when an in-flight save already stores the finish", async () => {
    const store = createMemoryCitySaveStore();
    await seed(
      store,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const updateCity = vi.spyOn(store, "updateCity");
    const backend = createChapterBackend(OPEN_CHAPTER);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });

    backend.setSnapshot(
      fullRustSnapshot({ paused: false, chapter: FINISHED_CHAPTER }),
    );
    const tick = runtime.tick(1);
    const save = runtime.persistence.save();
    await expect(save).resolves.toMatchObject({
      ok: true,
      value: { chapter: { id: "westEnd", finished: true } },
    });
    await tick;
    await flushAllPromises();

    expect(updateCity).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().persistence).toMatchObject({
      busy: false,
      dirty: false,
      playerDirty: false,
      save: "idle",
    });
  });

  it("does not immediately retry when an in-flight save capturing the finish fails", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(
      store,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const updateCity = vi.spyOn(store, "updateCity");
    const backend = createChapterBackend(OPEN_CHAPTER);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });

    backend.setSnapshot(
      fullRustSnapshot({ paused: false, chapter: FINISHED_CHAPTER }),
    );
    failures.failNext("updateCity", "failed");
    const tick = runtime.tick(1);
    const save = runtime.persistence.save();
    await expect(save).resolves.toMatchObject({
      ok: false,
      error: { kind: "store", error: { operation: "updateCity" } },
    });
    await tick;
    await flushAllPromises();

    expect(updateCity).toHaveBeenCalledTimes(1);
    expect(runtime.getSnapshot().persistence).toMatchObject({
      busy: false,
      dirty: true,
      playerDirty: true,
      save: "failed",
    });
  });

  it("keeps the results card and player-edited leave prompt when the immediate finish save fails", async () => {
    const failures = createMemoryCitySaveStoreFailureControls();
    const store = createMemoryCitySaveStore({ failures });
    await seed(
      store,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const backend = createChapterBackend(OPEN_CHAPTER);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });

    backend.setSnapshot(
      fullRustSnapshot({ paused: false, chapter: FINISHED_CHAPTER }),
    );
    failures.failNext("updateCity", "failed");
    await runtime.tick(1);
    await flushAllPromises();

    expect(runtime.getSnapshot()).toMatchObject({
      ui: { chapterResultsOpen: true },
      persistence: {
        busy: false,
        dirty: true,
        playerDirty: true,
        save: "failed",
      },
    });
    await expect(store.readCity(CHAPTER_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: {
        city: { chapter: { id: "westEnd", finished: false } },
        savedAt: CHAPTER_CITY.savedAt,
      },
    });
  });

  it("saves the finished chapter once after a rename holding the gate releases", async () => {
    const baseStore = createMemoryCitySaveStore();
    await seed(
      baseStore,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const store = createDelayedCitySaveStore(baseStore);
    store.defer("renameCity");
    const backend = createChapterBackend(OPEN_CHAPTER);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });
    const updateCity = vi.spyOn(store, "updateCity");

    backend.setSnapshot(
      fullRustSnapshot({ paused: false, chapter: FINISHED_CHAPTER }),
    );
    const tick = runtime.tick(1);
    const rename = runtime.persistence.renameCity(
      CHAPTER_CITY.id,
      "Renamed West End",
    );
    await store.waitForActive("renameCity");

    expect(runtime.getSnapshot()).toMatchObject({
      state: { chapter: { finished: true } },
      ui: { chapterResultsOpen: true },
      persistence: { busy: true, playerDirty: true },
    });
    expect(updateCity).not.toHaveBeenCalled();

    store.releaseNext("renameCity");
    await rename;
    await tick;
    await flushAllPromises();

    expect(updateCity).toHaveBeenCalledTimes(1);
    expect(store.mutationOrder()).toEqual(["renameCity", "updateCity"]);
    await expect(baseStore.readCity(CHAPTER_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: {
        city: {
          name: "Renamed West End",
          chapter: { id: "westEnd", finished: true },
        },
        savedAt: FINISHED_SAVED_AT,
      },
    });
  });

  it("never opens the results card or saves when a finished chapter city is loaded", async () => {
    const store = createMemoryCitySaveStore();
    const finishedCity: CitySummary = {
      ...CHAPTER_CITY,
      chapter: { id: "westEnd", finished: true },
    };
    const finishedSnapshot = fullRustSnapshot({
      paused: true,
      chapter: FINISHED_CHAPTER,
    });
    await seed(store, record(finishedCity, finishedSnapshot));
    const updateCity = vi.spyOn(store, "updateCity");
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: createChapterBackend(OPEN_CHAPTER),
      saveStore: store,
      initialCity: null,
    });
    expect(runtime.getSnapshot().ui.chapterResultsOpen).toBe(false);

    await expect(runtime.persistence.load(finishedCity.id)).resolves.toEqual({
      ok: true,
      value: finishedCity,
    });
    await flushAllPromises();

    expect(runtime.getSnapshot()).toMatchObject({
      state: { chapter: { id: "westEnd", finished: true } },
      ui: { chapterResultsOpen: false },
    });
    expect(updateCity).not.toHaveBeenCalled();
    await expect(store.readCity(finishedCity.id)).resolves.toMatchObject({
      ok: true,
      value: { savedAt: CHAPTER_CITY.savedAt },
    });

    const initialRuntime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: createChapterBackend(FINISHED_CHAPTER, true),
      saveStore: store,
      initialCity: finishedCity,
    });
    expect(initialRuntime.getSnapshot().ui.chapterResultsOpen).toBe(false);
  });

  it("keeps space and togglePause inert behind the card, then Keep playing sends explicit not-paused", async () => {
    const store = createMemoryCitySaveStore();
    await seed(
      store,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const finishedSnapshot = fullRustSnapshot({
      paused: true,
      chapter: FINISHED_CHAPTER,
    });
    const base = createChapterBackend(OPEN_CHAPTER, false);
    const backend = {
      ...base,
      async tick() {
        base.setSnapshot(finishedSnapshot);
        return {
          update: createPresentationUpdate(finishedSnapshot),
          applied: true as const,
          rejection: null,
        };
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });

    await runtime.tick(1);
    await flushAllPromises();
    expect(runtime.getSnapshot()).toMatchObject({
      state: { paused: true, chapter: { finished: true } },
      ui: { chapterResultsOpen: true },
    });
    const intentsBefore = backend.intents.length;

    lastFakeHost()!.context.onTogglePause();
    await runtime.togglePause();
    await flushAllPromises();
    expect(runtime.getSnapshot()).toMatchObject({
      state: { paused: true },
      ui: { chapterResultsOpen: true },
    });
    expect(backend.intents).toHaveLength(intentsBefore);

    const kept = await runtime.keepPlayingChapter();
    expect(kept).toMatchObject({
      state: { paused: false, chapter: { finished: true } },
      ui: { chapterResultsOpen: false },
    });
    expect(backend.intents).toHaveLength(intentsBefore + 1);
    expect(backend.intents.at(-1)).toEqual({
      type: "setPaused",
      paused: false,
    });
    await expect(store.readCity(CHAPTER_CITY.id)).resolves.toMatchObject({
      ok: true,
      value: { city: { chapter: { id: "westEnd", finished: true } } },
    });
  });

  it("closes the results card paused for Campaign without unloading the city", async () => {
    const store = createMemoryCitySaveStore();
    await seed(
      store,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const backend = createChapterBackend(OPEN_CHAPTER, false);
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });
    backend.setSnapshot(
      fullRustSnapshot({ paused: false, chapter: FINISHED_CHAPTER }),
    );
    await runtime.tick(1);
    await flushAllPromises();
    expect(runtime.getSnapshot()).toMatchObject({
      state: { paused: false, chapter: { finished: true } },
      ui: { chapterResultsOpen: true },
    });

    const closed = await runtime.closeChapterResults();
    expect(closed).toMatchObject({
      state: { paused: true, chapter: { finished: true } },
      ui: { chapterResultsOpen: false },
      persistence: { activeCity: { id: CHAPTER_CITY.id } },
    });
    expect(backend.intents.at(-1)).toEqual({
      type: "setPaused",
      paused: true,
    });
  });

  it("admits only the first results action while a slow pause dispatch is pending", async () => {
    const store = createMemoryCitySaveStore();
    await seed(
      store,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const finishedSnapshot = fullRustSnapshot({
      paused: true,
      chapter: FINISHED_CHAPTER,
    });
    const base = deferredDispatchBackend(
      fullRustSnapshot({ paused: false, chapter: OPEN_CHAPTER }),
    );
    const backend: DeferredDispatchBackend = {
      ...base,
      async snapshotForSave() {
        return { ok: true as const, snapshot: base.snapshotInternal() };
      },
      async tick() {
        base.setSnapshot(finishedSnapshot);
        return {
          update: createPresentationUpdate(finishedSnapshot),
          applied: true as const,
          rejection: null,
        };
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });
    await runtime.tick(1);
    await flushAllPromises();
    expect(runtime.getSnapshot()).toMatchObject({
      state: { paused: true, chapter: { finished: true } },
      ui: { chapterResultsOpen: true },
    });
    expect(backend.intents).toEqual([]);

    // Back to campaign first, then Keep playing while Back's dispatch is slow.
    const back = runtime.closeChapterResults();
    const keep = runtime.keepPlayingChapter();
    await flushAllPromises();
    await backend.resolveNext();
    await flushAllPromises();
    expect(backend.intents).toEqual([{ type: "setPaused", paused: true }]);
    expect(runtime.getSnapshot()).toMatchObject({
      state: { paused: true, chapter: { finished: true } },
      ui: { chapterResultsOpen: false },
    });
    if (backend.intents.length > 1) {
      await backend.resolveNext();
      await flushAllPromises();
    }
    await back;
    await keep;
    expect(runtime.getSnapshot().state.paused).toBe(true);
  });

  it("admits only Keep playing when it wins the slow dispatch race, leaving the city running", async () => {
    const store = createMemoryCitySaveStore();
    await seed(
      store,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const finishedSnapshot = fullRustSnapshot({
      paused: false,
      chapter: FINISHED_CHAPTER,
    });
    const base = deferredDispatchBackend(
      fullRustSnapshot({ paused: false, chapter: OPEN_CHAPTER }),
    );
    const backend: DeferredDispatchBackend = {
      ...base,
      async snapshotForSave() {
        return { ok: true as const, snapshot: base.snapshotInternal() };
      },
      async tick() {
        base.setSnapshot(finishedSnapshot);
        return {
          update: createPresentationUpdate(finishedSnapshot),
          applied: true as const,
          rejection: null,
        };
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });
    await runtime.tick(1);
    await flushAllPromises();
    expect(runtime.getSnapshot().ui.chapterResultsOpen).toBe(true);

    const keep = runtime.keepPlayingChapter();
    const back = runtime.closeChapterResults();
    await flushAllPromises();
    await backend.resolveNext();
    await flushAllPromises();
    expect(backend.intents).toEqual([{ type: "setPaused", paused: false }]);
    expect(runtime.getSnapshot()).toMatchObject({
      state: { paused: false, chapter: { finished: true } },
      ui: { chapterResultsOpen: false },
    });
    if (backend.intents.length > 1) {
      await backend.resolveNext();
      await flushAllPromises();
    }
    await keep;
    await back;
    expect(runtime.getSnapshot().state.paused).toBe(false);
  });

  it("ignores results card actions while a save holds the gate, then runs them after release", async () => {
    const baseStore = createMemoryCitySaveStore();
    await seed(
      baseStore,
      record(
        CHAPTER_CITY,
        fullRustSnapshot({ paused: true, chapter: OPEN_CHAPTER }),
      ),
    );
    const store = createDelayedCitySaveStore(baseStore);
    store.defer("updateCity");
    const finishedSnapshot = fullRustSnapshot({
      paused: true,
      chapter: FINISHED_CHAPTER,
    });
    const base = createChapterBackend(OPEN_CHAPTER, false);
    const backend = {
      ...base,
      async tick() {
        base.setSnapshot(finishedSnapshot);
        return {
          update: createPresentationUpdate(finishedSnapshot),
          applied: true as const,
          rejection: null,
        };
      },
    };
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend,
      saveStore: store,
      initialCity: CHAPTER_CITY,
      now: () => FINISHED_SAVED_AT,
    });
    await runtime.tick(1);
    await store.waitForActive("updateCity");
    expect(runtime.getSnapshot()).toMatchObject({
      ui: { chapterResultsOpen: true },
      persistence: { busy: true },
    });
    const intentsBefore = backend.intents.length;

    await runtime.keepPlayingChapter();
    await runtime.closeChapterResults();
    expect(runtime.getSnapshot()).toMatchObject({
      state: { paused: true },
      ui: { chapterResultsOpen: true },
      persistence: { busy: true },
    });
    expect(backend.intents).toHaveLength(intentsBefore);

    store.releaseNext("updateCity");
    await flushAllPromises();
    expect(runtime.getSnapshot().persistence.busy).toBe(false);
    const kept = await runtime.keepPlayingChapter();
    expect(kept).toMatchObject({
      state: { paused: false },
      ui: { chapterResultsOpen: false },
    });
  });
});

describe("goals card fold state", () => {
  it("starts unchosen, stores the player's choice, and resets on resetUi/reset", async () => {
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
    });
    expect(runtime.getSnapshot().ui.goalsCardFolded).toBeNull();

    runtime.setGoalsCardFolded(true);
    expect(runtime.getSnapshot().ui.goalsCardFolded).toBe(true);
    runtime.setGoalsCardFolded(false);
    expect(runtime.getSnapshot().ui.goalsCardFolded).toBe(false);

    runtime.setGoalsCardFolded(true);
    runtime.resetUi();
    expect(runtime.getSnapshot().ui.goalsCardFolded).toBeNull();

    runtime.setGoalsCardFolded(true);
    await runtime.reset();
    expect(runtime.getSnapshot().ui.goalsCardFolded).toBeNull();
  });

  it("starts fresh when a city is loaded", async () => {
    const store = createMemoryCitySaveStore();
    const city: CitySummary = {
      id: "city-fold-load",
      name: "Fold Load",
      createdAt: "2026-12-01T09:00:00.000Z",
      templateId: "crossroads",
      savedAt: "2026-12-01T10:00:00.000Z",
      chapter: null,
    };
    await seed(store, record(city, fullRustSnapshot()));
    const runtime = await createGameRuntime({
      createHost: createFakeGameHost,
      hoverPreviewDebounceMs: 0,
      backend: backendSpy(),
      saveStore: store,
      initialCity: null,
    });

    runtime.setGoalsCardFolded(true);
    await expect(runtime.persistence.load(city.id)).resolves.toMatchObject({
      ok: true,
    });
    expect(runtime.getSnapshot().ui.goalsCardFolded).toBeNull();
  });
});
