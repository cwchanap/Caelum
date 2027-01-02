import { describe, expect, it } from "vitest";
import type {
  GameState,
  Heading,
  PathGeometry,
  RoadPathStep,
  RouteLegPath,
  TrackPathStep,
  TransitPath,
  Vehicle,
} from "../../src/domain/types";
import {
  encodeVehicleInstances,
  interpolationAlpha,
  type WorldViewport,
} from "../../src/render/webgpu/vehicleInstances";
import { createWebGpuRenderer } from "../../src/render/webgpu/renderer";
import {
  VEHICLE_HALF_LENGTH,
  VEHICLE_HALF_WIDTH,
  VEHICLE_INSTANCE_FLOATS,
  VEHICLE_MIN_SCREEN_LENGTH_PX,
  VEHICLE_MIN_SCREEN_WIDTH_PX,
} from "../../src/render/gameplayRenderer";
import { createFakeCanvas, createFakeDevice } from "../helpers/fakeWebGpu";
import { pointAndTangentAt } from "../../src/render/pathGeometry";
import { tileSize } from "../../src/render/boardTransform";
import { createUiState } from "../../src/ui/uiState";
import { createDraft } from "../../src/ui/routeDraft";
import {
  buildCorridorGroups,
  presentationForRoute,
  renderableLines,
  UNRELATED_ROUTE_OPACITY,
} from "../../src/render/webgpu/transitBatch";
import { UNDERGROUND_BUS_OPACITY } from "../../src/render/webgpu/undergroundView";
import { parseColor } from "../../src/render/webgpu/primitives";
import { buildRenderScaleState } from "../helpers/renderScaleState";
import { createTestGameState } from "../helpers/gameState";
import { withRoadSpecs } from "../helpers/mapFixtures";

const EPSILON = 1e-4;

function pixel(point: { x: number; y: number }): { x: number; y: number } {
  return {
    x: point.x * tileSize + tileSize / 2,
    y: point.y * tileSize + tileSize / 2,
  };
}

function legWithSteps(steps: TransitPath["steps"]): RouteLegPath[] {
  const totalTravelSeconds = steps.reduce(
    (total, step) => total + step.travelSeconds,
    0,
  );
  return [
    {
      fromWaypointId: "a",
      toWaypointId: "b",
      direction: "loop",
      kind: "service",
      status: "connected",
      currentPath: {
        kind: "road",
        steps: steps as Extract<TransitPath, { kind: "road" }>["steps"],
        totalTravelSeconds,
      } as TransitPath,
      lastValidPath: null,
      estimatedSeconds: totalTravelSeconds,
      failureReason: null,
    },
  ];
}

function trackLeg(
  fromStationId: string,
  toStationId: string,
  steps: TrackPathStep[],
): RouteLegPath {
  const totalTravelSeconds = steps.reduce(
    (total, step) => total + step.travelSeconds,
    0,
  );
  return {
    fromWaypointId: fromStationId,
    toWaypointId: toStationId,
    direction: "loop",
    kind: "service",
    status: "connected",
    currentPath: { kind: "track", steps, totalTravelSeconds },
    lastValidPath: null,
    estimatedSeconds: totalTravelSeconds,
    failureReason: null,
  };
}

function trackStep(
  from: { x: number; y: number },
  to: { x: number; y: number },
  heading: Heading,
  travelSeconds = 4,
): TrackPathStep {
  return {
    position: from,
    heading,
    geometry: { kind: "line", from, to },
    travelSeconds,
  };
}

function busVehicle(overrides: Partial<Vehicle> = {}): Vehicle {
  return {
    id: "vehicle-001",
    mode: "bus",
    lineId: "route-001",
    capacity: 18,
    passengerCount: 0,
    itineraryIndex: 0,
    pathStepIndex: 0,
    stepProgress: 0,
    parkedPosition: null,
    ...overrides,
  };
}

const DEFAULT_METRO_LEGS: RouteLegPath[] = [
  trackLeg("s1", "s2", [trackStep({ x: 0, y: 6 }, { x: 1, y: 6 }, "east")]),
];

const DEFAULT_METRO_STATIONS = [
  { id: "s1", position: { x: 0, y: 6 } },
  { id: "s2", position: { x: 1, y: 6 } },
];

function stateWithVehicles(
  legs: RouteLegPath[],
  vehicles: Vehicle[],
  metroLegs: RouteLegPath[] = DEFAULT_METRO_LEGS,
  metroStations: {
    id: string;
    position: { x: number; y: number };
  }[] = DEFAULT_METRO_STATIONS,
): GameState {
  // Disjoint metro geometry: the metro corridor then holds a single line
  // (zero offset), so the route-leg assertions below pin interpolation at the
  // centerline while dedicated corridor tests pin lane offsets.
  const base = createTestGameState();
  return {
    ...base,
    transit: {
      ...base.transit,
      stops: ["a", "b"].map((id, index) => ({
        id,
        kind: "busStop" as const,
        status: "present" as const,
        position: { x: index, y: 0 },
        platforms: [],
      })),
      stations: metroStations.map((station) => ({
        id: station.id,
        status: "present" as const,
        position: station.position,
        platforms: [],
      })),
      routes: [
        {
          id: "route-001",
          name: "Route 1",
          color: "#e04f39",
          stopIds: ["a", "b"],
          vehicleIds: vehicles.map((vehicle) => vehicle.id),
          active: true,
          pattern: "loop" as const,
          revision: 1,
          legs,
          pathBroken: false,
          targetHeadwaySeconds: null,
          serviceMetrics: null,
        },
      ],
      metroLines: [
        {
          id: "metro-001",
          name: "Metro 1",
          color: "#2867b2",
          stationIds: metroStations.map((station) => station.id),
          vehicleIds: [],
          active: true,
          pattern: "loop" as const,
          revision: 1,
          legs: metroLegs,
          pathBroken: false,
          targetHeadwaySeconds: null,
          serviceMetrics: null,
        },
      ],
      vehicles,
    },
  };
}

const FULL_MAP: WorldViewport = {
  minX: -Infinity,
  minY: -Infinity,
  maxX: Infinity,
  maxY: Infinity,
};

function encode(options?: {
  previous?: GameState | null;
  latest?: GameState;
  alpha?: number;
  paused?: boolean;
  viewport?: WorldViewport;
  cssPxPerWorldPx?: number;
}): Float32Array<ArrayBuffer> {
  return encodeVehicleInstances({
    previous: options?.previous ?? null,
    latest: options?.latest ?? createTestGameState(),
    ui: createUiState(),
    alpha: options?.alpha ?? 1,
    paused: options?.paused ?? false,
    viewport: options?.viewport ?? FULL_MAP,
    // Default to a zoomed-in scale so the base half extents apply.
    cssPxPerWorldPx: options?.cssPxPerWorldPx ?? 2,
  }).instances;
}

function instancesOf(data: Float32Array): number[][] {
  const rows: number[][] = [];
  for (
    let offset = 0;
    offset < data.length;
    offset += VEHICLE_INSTANCE_FLOATS
  ) {
    rows.push(Array.from(data.slice(offset, offset + VEHICLE_INSTANCE_FLOATS)));
  }
  return rows;
}

function quadraticStep(travelSeconds = 4): RoadPathStep {
  return {
    position: { x: 1, y: 1 },
    enteringHeading: "east" as const,
    leavingHeading: "south" as const,
    movement: "rightTurn" as const,
    geometry: {
      kind: "quadraticBezier",
      from: { x: 1, y: 1 },
      control: { x: 3, y: 1 },
      to: { x: 3, y: 3 },
    },
    travelSeconds,
  };
}

function arcStep(travelSeconds = 2): RoadPathStep {
  return {
    position: { x: 2, y: 2 },
    enteringHeading: "east" as const,
    leavingHeading: "south" as const,
    movement: "rightTurn" as const,
    geometry: {
      kind: "arc",
      center: { x: 2, y: 2 },
      radius: 1,
      startRadians: 0,
      sweepRadians: Math.PI / 2,
    },
    travelSeconds,
  };
}

function lineStep(
  from: { x: number; y: number },
  to: { x: number; y: number },
  travelSeconds = 4,
): RoadPathStep {
  return {
    position: from,
    enteringHeading: "east" as const,
    leavingHeading: "east" as const,
    movement: "straight" as const,
    geometry: { kind: "line", from, to },
    travelSeconds,
  };
}

function expectNear(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThan(EPSILON);
}

describe("interpolationAlpha", () => {
  it("interpolates across a 100 ms observed interval", () => {
    expect(interpolationAlpha(0, 100, 100)).toBe(0);
    expect(interpolationAlpha(0, 100, 150)).toBeCloseTo(0.5);
    expect(interpolationAlpha(0, 100, 200)).toBe(1);
  });

  it("clamps before the latest observation and after one interval", () => {
    expect(interpolationAlpha(0, 100, 90)).toBe(0);
    expect(interpolationAlpha(0, 100, 350)).toBe(1);
  });

  it("does not reach alpha 1 after 100 ms of a 130 ms interval", () => {
    const alpha = interpolationAlpha(0, 130, 230);
    expect(alpha).toBeGreaterThan(0.7);
    expect(alpha).toBeLessThan(1);
    expect(alpha).toBeCloseTo(100 / 130);
    expect(interpolationAlpha(0, 130, 260)).toBe(1);
  });

  it("floors a degenerate zero interval to 1 ms", () => {
    expect(interpolationAlpha(1000, 1000, 1000)).toBe(0);
    expect(interpolationAlpha(1000, 1000, 1001)).toBe(1);
  });
});

describe("same-step path interpolation", () => {
  function sameStepState(
    step: ReturnType<typeof quadraticStep>,
    previousProgress: number,
    latestProgress: number,
  ): { previous: GameState; latest: GameState } {
    const legs = legWithSteps([step]);
    const previous = stateWithVehicles(legs, [
      busVehicle({ stepProgress: previousProgress }),
    ]);
    const latest = stateWithVehicles(legs, [
      busVehicle({ stepProgress: latestProgress }),
    ]);
    return { previous, latest };
  }

  it("samples the quadratic geometry at the lerped progress", () => {
    const step = quadraticStep();
    const { previous, latest } = sameStepState(step, 0.25, 0.75);
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));

    expect(instances).toHaveLength(1);
    const expected = pointAndTangentAt(step.geometry, 0.5);
    const expectedPixel = pixel(expected.point);
    expectNear(instances[0][0], expectedPixel.x);
    expectNear(instances[0][1], expectedPixel.y);
    expectNear(
      instances[0][2],
      Math.atan2(expected.tangent.y, expected.tangent.x),
    );
  });

  it("discriminates against world-space chord lerp on the quadratic", () => {
    const step = quadraticStep();
    const { previous, latest } = sameStepState(step, 0.25, 0.75);
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));

    const chordMidpoint = pixel({
      x:
        (pointAndTangentAt(step.geometry, 0.25).point.x +
          pointAndTangentAt(step.geometry, 0.75).point.x) /
        2,
      y:
        (pointAndTangentAt(step.geometry, 0.25).point.y +
          pointAndTangentAt(step.geometry, 0.75).point.y) /
        2,
    });
    const drift = Math.hypot(
      instances[0][0] - chordMidpoint.x,
      instances[0][1] - chordMidpoint.y,
    );
    expect(drift).toBeGreaterThan(1);
  });

  it("samples the arc geometry at the lerped progress", () => {
    const step = arcStep();
    const { previous, latest } = sameStepState(step, 0.1, 0.6);
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));

    expect(instances).toHaveLength(1);
    const expected = pointAndTangentAt(step.geometry, 0.35);
    const expectedPixel = pixel(expected.point);
    expectNear(instances[0][0], expectedPixel.x);
    expectNear(instances[0][1], expectedPixel.y);
    expectNear(
      instances[0][2],
      Math.atan2(expected.tangent.y, expected.tangent.x),
    );
  });

  it("pins alpha endpoints to the observed cursors", () => {
    const step = quadraticStep();
    const atZero = sameStepState(step, 0.2, 0.8);
    const zeroInstances = instancesOf(
      encode({ previous: atZero.previous, latest: atZero.latest, alpha: 0 }),
    );
    const previousPoint = pixel(
      pointAndTangentAt(step.geometry as PathGeometry, 0.2).point,
    );
    expectNear(zeroInstances[0][0], previousPoint.x);
    expectNear(zeroInstances[0][1], previousPoint.y);

    const atOne = sameStepState(step, 0.2, 0.8);
    const oneInstances = instancesOf(
      encode({ previous: atOne.previous, latest: atOne.latest, alpha: 1 }),
    );
    const latestPoint = pixel(
      pointAndTangentAt(step.geometry as PathGeometry, 0.8).point,
    );
    expectNear(oneInstances[0][0], latestPoint.x);
    expectNear(oneInstances[0][1], latestPoint.y);
  });
});

describe("adjacent-step rollover and snap rules", () => {
  const STEP_A = lineStep({ x: 1, y: 1 }, { x: 5, y: 1 });
  const STEP_B = lineStep({ x: 5, y: 1 }, { x: 5, y: 5 });

  function rolloverState(
    previousCursor: { pathStepIndex: number; stepProgress: number },
    latestCursor: { pathStepIndex: number; stepProgress: number },
    overrides: {
      previousVehicle?: Partial<Vehicle>;
      latestVehicle?: Partial<Vehicle>;
      previousLegs?: RouteLegPath[];
      latestLegs?: RouteLegPath[];
      previousLineId?: string;
    } = {},
  ): { previous: GameState; latest: GameState } {
    const legs = legWithSteps([STEP_A, STEP_B]);
    return {
      previous: stateWithVehicles(overrides.previousLegs ?? legs, [
        busVehicle({
          ...previousCursor,
          ...overrides.previousVehicle,
          lineId: overrides.previousLineId ?? "route-001",
        }),
      ]),
      latest: stateWithVehicles(overrides.latestLegs ?? legs, [
        busVehicle({ ...latestCursor, ...overrides.latestVehicle }),
      ]),
    };
  }

  function latestPixel(cursor: {
    pathStepIndex: number;
    stepProgress: number;
  }): { x: number; y: number } {
    const geometry =
      cursor.pathStepIndex === 0
        ? (STEP_A.geometry as PathGeometry)
        : (STEP_B.geometry as PathGeometry);
    return pixel(pointAndTangentAt(geometry, cursor.stepProgress).point);
  }

  it("rolls over within the previous step when target is small", () => {
    // remaining = 0.5*4 = 2, elapsed = 0.25*4 = 1, span = 3, target = 1.5.
    const cursors = {
      previousCursor: { pathStepIndex: 0, stepProgress: 0.5 },
      latestCursor: { pathStepIndex: 1, stepProgress: 0.25 },
    };
    const { previous, latest } = rolloverState(
      cursors.previousCursor,
      cursors.latestCursor,
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));

    const expected = pixel(
      pointAndTangentAt(STEP_A.geometry as PathGeometry, 1 - (2 - 1.5) / 4)
        .point,
    );
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("rolls over into the latest step when target passes the boundary", () => {
    // remaining = 2, elapsed = 1, span = 3, target = 2.7 -> latest at 0.7/4.
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.5 },
      { pathStepIndex: 1, stepProgress: 0.25 },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.9 }));

    const expected = pixel(
      pointAndTangentAt(STEP_B.geometry as PathGeometry, 0.7 / 4).point,
    );
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest on pause", () => {
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.5 },
      { pathStepIndex: 1, stepProgress: 0.25 },
    );
    const instances = instancesOf(
      encode({ previous, latest, alpha: 0.5, paused: true }),
    );
    const expected = latestPixel({ pathStepIndex: 1, stepProgress: 0.25 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest when the previous vehicle is missing (scene change)", () => {
    const { latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.5 },
      { pathStepIndex: 1, stepProgress: 0.25 },
    );
    const instances = instancesOf(
      encode({ previous: null, latest, alpha: 0.5 }),
    );
    const expected = latestPixel({ pathStepIndex: 1, stepProgress: 0.25 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest on a line change", () => {
    const otherLegs = legWithSteps([STEP_A, STEP_B]);
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.5 },
      { pathStepIndex: 1, stepProgress: 0.25 },
      { previousLineId: "route-002", previousLegs: otherLegs },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    const expected = latestPixel({ pathStepIndex: 1, stepProgress: 0.25 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest on an itinerary change", () => {
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.5 },
      { pathStepIndex: 0, stepProgress: 0.25 },
      { previousVehicle: { itineraryIndex: 1 } },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    const expected = latestPixel({ pathStepIndex: 0, stepProgress: 0.25 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest on a parked-to-path transition", () => {
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.5 },
      { pathStepIndex: 0, stepProgress: 0.25 },
      { previousVehicle: { parkedPosition: { x: 2, y: 2 } } },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    const expected = latestPixel({ pathStepIndex: 0, stepProgress: 0.25 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest on a backward cursor jump", () => {
    const { previous, latest } = rolloverState(
      { pathStepIndex: 1, stepProgress: 0.5 },
      { pathStepIndex: 0, stepProgress: 0.25 },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    const expected = latestPixel({ pathStepIndex: 0, stepProgress: 0.25 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest on backward progress within the same step", () => {
    // A same-step cursor that moves backwards cannot interpolate (the spec's
    // snap list includes backward progress); the vehicle must not slide back
    // along its lane.
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.75 },
      { pathStepIndex: 0, stepProgress: 0.25 },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    const expected = latestPixel({ pathStepIndex: 0, stepProgress: 0.25 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
    // Not the interpolated midpoint (0.5).
    const midpoint = latestPixel({ pathStepIndex: 0, stepProgress: 0.5 });
    expect(
      Math.hypot(instances[0][0] - midpoint.x, instances[0][1] - midpoint.y),
    ).toBeGreaterThan(1);
  });

  it("snaps to latest on a non-adjacent cursor jump", () => {
    const stepC = lineStep({ x: 5, y: 5 }, { x: 1, y: 5 });
    const threeSteps = legWithSteps([STEP_A, STEP_B, stepC]);
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.5 },
      { pathStepIndex: 2, stepProgress: 0.25 },
      { latestLegs: threeSteps },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    const expected = pixel(
      pointAndTangentAt(stepC.geometry as PathGeometry, 0.25).point,
    );
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest on a zero span", () => {
    // remaining = (1-1)*4 = 0, elapsed = 0*4 = 0 -> span 0.
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 1 },
      { pathStepIndex: 1, stepProgress: 0 },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    const expected = latestPixel({ pathStepIndex: 1, stepProgress: 0 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest on invalid (zero travelSeconds) span", () => {
    const zeroLegs = legWithSteps([
      lineStep({ x: 1, y: 1 }, { x: 5, y: 1 }, 0),
      lineStep({ x: 5, y: 1 }, { x: 5, y: 5 }, 0),
    ]);
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.5 },
      { pathStepIndex: 1, stepProgress: 0.25 },
      { previousLegs: zeroLegs, latestLegs: zeroLegs },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    const expected = latestPixel({ pathStepIndex: 1, stepProgress: 0.25 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest when the path geometry changed under the cursor", () => {
    const editedLegs = legWithSteps([lineStep({ x: 0, y: 0 }, { x: 2, y: 2 })]);
    const { previous, latest } = rolloverState(
      { pathStepIndex: 0, stepProgress: 0.5 },
      { pathStepIndex: 0, stepProgress: 0.25 },
      { previousLegs: editedLegs },
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    const expected = latestPixel({ pathStepIndex: 0, stepProgress: 0.25 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });
});

describe("emphasis, culling, and instance encoding", () => {
  function uiSelecting(routeId: string | null) {
    return { ...createUiState(), selectedRouteId: routeId };
  }

  function uiEditing(routeId: string) {
    return {
      ...createUiState(),
      routeDraft: {
        ...createDraft("bus", 1),
        source: { kind: "edit", routeId, expectedRevision: 1 } as const,
      },
    };
  }

  it("dims vehicles of unrelated routes and keeps emphasized routes opaque", () => {
    const legs = legWithSteps([quadraticStep()]);
    const latest = stateWithVehicles(legs, [busVehicle({ stepProgress: 0.5 })]);

    const emphasized = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: uiSelecting("route-001"),
        alpha: 1,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: FULL_MAP,
      }).instances,
    );
    expect(emphasized[0][8]).toBe(1);

    const dimmed = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: uiSelecting("route-002"),
        alpha: 1,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: FULL_MAP,
      }).instances,
    );
    expect(dimmed[0][8]).toBeCloseTo(UNRELATED_ROUTE_OPACITY);
    // RGB stays the serving route's color while alpha dims.
    const bus = parseColor("#e04f39");
    expect(dimmed[0][5]).toBeCloseTo(bus[0]);
    expect(dimmed[0][6]).toBeCloseTo(bus[1]);
    expect(dimmed[0][7]).toBeCloseTo(bus[2]);
  });

  it("dims vehicles against an edited route draft too", () => {
    const legs = legWithSteps([quadraticStep()]);
    const latest = stateWithVehicles(legs, [busVehicle({ stepProgress: 0.5 })]);
    const dimmed = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: uiEditing("route-002"),
        alpha: 1,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: FULL_MAP,
      }).instances,
    );
    expect(dimmed[0][8]).toBeCloseTo(UNRELATED_ROUTE_OPACITY);
  });

  it("encodes metro heading from a genuine vertical track in snap and interpolated samples", () => {
    // Two directional legs over one vertical track between real stations:
    // southbound (+pi/2) and northbound (-pi/2) in y-down world space.
    const metroStations = [
      { id: "s1", position: { x: 0, y: 6 } },
      { id: "s3", position: { x: 0, y: 7 } },
    ];
    const metroLegs: RouteLegPath[] = [
      trackLeg("s1", "s3", [
        trackStep({ x: 0, y: 6 }, { x: 0, y: 7 }, "south"),
      ]),
      trackLeg("s3", "s1", [
        trackStep({ x: 0, y: 7 }, { x: 0, y: 6 }, "north"),
      ]),
    ];
    const legs = legWithSteps([quadraticStep()]);
    const metroDown = {
      id: "vehicle-002",
      mode: "metro",
      lineId: "metro-001",
      itineraryIndex: 0,
    } as const;
    const metroUp = {
      id: "vehicle-003",
      mode: "metro",
      lineId: "metro-001",
      itineraryIndex: 1,
    } as const;
    const latest = stateWithVehicles(
      legs,
      [
        busVehicle({ stepProgress: 0.5 }),
        busVehicle({ ...metroDown, stepProgress: 0.5 }),
        busVehicle({ ...metroUp, stepProgress: 0.5 }),
      ],
      metroLegs,
      metroStations,
    );

    // Snap: the latest cursor sampled on its own keeps the tangent heading.
    const snapped = instancesOf(encode({ latest, alpha: 1 }));
    expect(snapped).toHaveLength(3);
    expectNear(snapped[1][2], Math.PI / 2);
    expectNear(snapped[2][2], -Math.PI / 2);

    // Interpolated active samples keep the track heading too.
    const previous = stateWithVehicles(
      legs,
      [
        busVehicle({ stepProgress: 0.25 }),
        busVehicle({ ...metroDown, stepProgress: 0.25 }),
        busVehicle({ ...metroUp, stepProgress: 0.25 }),
      ],
      metroLegs,
      metroStations,
    );
    const interpolated = instancesOf(encode({ previous, latest, alpha: 0.5 }));
    expect(interpolated).toHaveLength(3);
    expectNear(interpolated[1][2], Math.PI / 2);
    expectNear(interpolated[2][2], -Math.PI / 2);
  });

  it("encodes the enlarged body half-extents per instance", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]);
    const latest = stateWithVehicles(legs, [busVehicle({ stepProgress: 0.5 })]);
    const instances = instancesOf(encode({ latest, alpha: 1 }));

    expect(instances[0][3]).toBe(VEHICLE_HALF_LENGTH);
    expect(instances[0][4]).toBe(VEHICLE_HALF_WIDTH);
    expect(VEHICLE_HALF_LENGTH).toBeGreaterThan(7);
    expect(VEHICLE_HALF_WIDTH).toBeGreaterThan(4);
  });

  it("culls against the viewport plus a one-tile margin", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 40, y: 1 })]);
    // Samples at tile x = 11..15, pixel centers x = tile*32 + 16:
    // 368, 400, 432, 464, 496. Viewport [400, 432] plus its one-tile margin
    // keeps [368, 464]: boundary-exact neighbors survive, the tile one pixel
    // past the margin is culled.
    const vehicles = [11, 12, 13, 14, 15].map((tileX, index) =>
      busVehicle({
        id: `vehicle-${String(index).padStart(3, "0")}`,
        stepProgress: (tileX - 1) / 39,
      }),
    );
    const latest = stateWithVehicles(legs, vehicles);
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: { minX: 400, minY: 0, maxX: 432, maxY: 64 },
      }).instances,
    );
    expect(instances).toHaveLength(4);
    expectNear(instances[0][0], 368);
    expectNear(instances[3][0], 464);
  });

  it("clamps half extents to the 26x12 CSS px minimum at a small Fit scale", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]);
    const latest = stateWithVehicles(legs, [busVehicle({ stepProgress: 0.5 })]);
    // Fit on the 28x18 sandbox map draws ~0.99 CSS px per world px.
    const scale = 0.987;
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        viewport: FULL_MAP,
        cssPxPerWorldPx: scale,
      }).instances,
    );

    // 13/scale and 6/scale world px half extents draw exactly the minimum.
    expect(instances[0][3]!).toBeCloseTo(
      VEHICLE_MIN_SCREEN_LENGTH_PX / 2 / scale,
      5,
    );
    expect(instances[0][4]!).toBeCloseTo(
      VEHICLE_MIN_SCREEN_WIDTH_PX / 2 / scale,
      5,
    );
    expect(instances[0][3]! * scale * 2).toBeCloseTo(
      VEHICLE_MIN_SCREEN_LENGTH_PX,
      5,
    );
    expect(instances[0][4]! * scale * 2).toBeCloseTo(
      VEHICLE_MIN_SCREEN_WIDTH_PX,
      5,
    );
  });

  it("clamps the length and width axes independently", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]);
    const latest = stateWithVehicles(legs, [busVehicle({ stepProgress: 0.5 })]);
    // At 1.3 CSS px per world px the length needs 13/1.3 = 10 world px but
    // the width only needs 6/1.3 < the 5 px base half width.
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        viewport: FULL_MAP,
        cssPxPerWorldPx: 1.3,
      }).instances,
    );

    expect(instances[0][3]!).toBeCloseTo(10, 5);
    expect(instances[0][4]).toBe(VEHICLE_HALF_WIDTH);
  });

  it("keeps the base half extents when zoomed in", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]);
    const latest = stateWithVehicles(legs, [busVehicle({ stepProgress: 0.5 })]);
    const instances = instancesOf(encode({ latest, alpha: 1 }));

    expect(instances[0][3]).toBe(VEHICLE_HALF_LENGTH);
    expect(instances[0][4]).toBe(VEHICLE_HALF_WIDTH);
  });

  it("falls back to the base half extents for an unusable scale", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]);
    const latest = stateWithVehicles(legs, [busVehicle({ stepProgress: 0.5 })]);
    for (const cssPxPerWorldPx of [
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      const instances = instancesOf(
        encodeVehicleInstances({
          previous: null,
          latest,
          ui: createUiState(),
          alpha: 1,
          paused: false,
          viewport: FULL_MAP,
          cssPxPerWorldPx,
        }).instances,
      );
      expect(instances[0][3]).toBe(VEHICLE_HALF_LENGTH);
      expect(instances[0][4]).toBe(VEHICLE_HALF_WIDTH);
    }
  });

  it("grows the cull margin to cover a clamped half length", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 40, y: 1 })]);
    // Same five vehicles as the one-tile-margin test (centers x = 368, 400,
    // 432, 464, 496). At 0.3 CSS px per world px the clamped half length is
    // 13/0.3 ≈ 43.3 world px, wider than the 32 px tile margin, so the
    // viewport [433, 465] keeps centers in [389.7, 508.3]: four vehicles,
    // with 368 culled where the tile margin alone would have kept it.
    const vehicles = [11, 12, 13, 14, 15].map((tileX, index) =>
      busVehicle({
        id: `vehicle-${String(index).padStart(3, "0")}`,
        stepProgress: (tileX - 1) / 39,
      }),
    );
    const latest = stateWithVehicles(legs, vehicles);
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        viewport: { minX: 433, minY: 0, maxX: 465, maxY: 64 },
        cssPxPerWorldPx: 0.3,
      }).instances,
    );
    expect(instances).toHaveLength(4);
    expectNear(instances[0][0], 400);
    expectNear(instances[3][0], 496);
    expect(instances[0][3]).toBeCloseTo(
      VEHICLE_MIN_SCREEN_LENGTH_PX / 2 / 0.3,
      5,
    );
  });

  it("covers the rotated half-diagonal in the cull margin", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 40, y: 1 })]);
    // Same centers as above. At 0.3 CSS px per world px the clamped half
    // extents are 43.3 x 20 world px, so a rotated vehicle reaches
    // hypot(43.3, 20) ≈ 47.7 world px. The 400 center is 45 px left of the
    // viewport: a half-length-only margin culled it, the half-diagonal keeps
    // it.
    const vehicles = [11, 12, 13, 14, 15].map((tileX, index) =>
      busVehicle({
        id: `vehicle-${String(index).padStart(3, "0")}`,
        stepProgress: (tileX - 1) / 39,
      }),
    );
    const latest = stateWithVehicles(legs, vehicles);
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        viewport: { minX: 445, minY: 0, maxX: 477, maxY: 64 },
        cssPxPerWorldPx: 0.3,
      }).instances,
    );
    expect(instances).toHaveLength(4);
    expectNear(instances[0][0], 400);
  });

  it("drops every instance when the viewport misses the fleet", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]);
    const latest = stateWithVehicles(legs, [busVehicle({ stepProgress: 0.5 })]);
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: { minX: 5000, minY: 5000, maxX: 6000, maxY: 6000 },
      }).instances,
    );
    expect(instances).toHaveLength(0);
  });

  it("exposes the post-cull draw order and world centers for picking", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 40, y: 1 })]);
    const vehicles = [11, 20].map((tileX, index) =>
      busVehicle({
        id: `vehicle-${String(index).padStart(3, "0")}`,
        stepProgress: (tileX - 1) / 39,
      }),
    );
    const latest = stateWithVehicles(legs, vehicles);
    const { instances, vehicleIds } = encodeVehicleInstances({
      previous: null,
      latest,
      ui: createUiState(),
      alpha: 1,
      paused: false,
      cssPxPerWorldPx: 2,
      viewport: { minX: 400, minY: 0, maxX: 432, maxY: 64 },
    });
    expect(vehicleIds).toEqual(["vehicle-000"]);
    // The id order matches the instance buffer, whose position slot is the
    // world center the click picker measures.
    expectNear(instances[0]!, 368);
    expectNear(instances[1]!, 48);
  });

  it("encodes in presented order without re-sorting", () => {
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]);
    const latest = stateWithVehicles(legs, [
      busVehicle({ id: "vehicle-002", stepProgress: 0.5 }),
      busVehicle({ id: "vehicle-001", stepProgress: 0 }),
    ]);
    const instances = instancesOf(encode({ latest, alpha: 1 }));
    expect(instances).toHaveLength(2);
    const midPixel = pixel(
      pointAndTangentAt(legs[0].currentPath!.steps[0].geometry, 0.5).point,
    );
    const startPixel = pixel(
      pointAndTangentAt(legs[0].currentPath!.steps[0].geometry, 0).point,
    );
    expectNear(instances[0][0], midPixel.x);
    expectNear(instances[1][0], startPixel.x);
  });

  it("encodes every vehicle of the 5000-vehicle scale fixture", () => {
    const state = buildRenderScaleState(5000);
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest: state,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: {
          minX: 0,
          minY: 0,
          maxX: state.map.width * tileSize,
          maxY: state.map.height * tileSize,
        },
      }).instances,
    );
    expect(instances).toHaveLength(5000);
  });

  it("encodes exactly the 400 in-viewport vehicles of a 20000-vehicle fleet", () => {
    // One straight tile-per-vehicle line: vehicle i sits at tile x = 1 + i,
    // pixel x = 32*i + 48, y = 48. The viewport below (with its one-tile
    // margin) keeps exactly i in [109, 508].
    const legs = legWithSteps([
      lineStep({ x: 1, y: 1 }, { x: 20001, y: 1 }, 20000),
    ]);
    const vehicles = Array.from({ length: 20000 }, (_, index) =>
      busVehicle({ id: `vehicle-${index}`, stepProgress: index / 20000 }),
    );
    const latest = stateWithVehicles(legs, vehicles);
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: { minX: 3568, minY: 0, maxX: 16272, maxY: 100 },
      }).instances,
    );
    expect(instances).toHaveLength(400);
    // First kept vehicle is index 109: x = 32*109 + 48.
    expectNear(instances[0][0], 3536);
    expectNear(instances[399][0], 336 + 499 * 32);
  });

  it("draws 5k encoded instances with one vehicle writeBuffer and one instanced draw", () => {
    const state = buildRenderScaleState(5000);
    const instances = encodeVehicleInstances({
      previous: null,
      latest: state,
      ui: createUiState(),
      alpha: 1,
      paused: false,
      cssPxPerWorldPx: 2,
      viewport: {
        minX: 0,
        minY: 0,
        maxX: state.map.width * tileSize,
        maxY: state.map.height * tileSize,
      },
    }).instances;
    expect(instances.length / VEHICLE_INSTANCE_FLOATS).toBe(5000);

    const { device, passes, writes } = createFakeDevice();
    const renderer = createWebGpuRenderer(device, "bgra8unorm");
    renderer.configure(createFakeCanvas().canvas);
    const stats = renderer.render({
      solids: [],
      vehicles: [{ instances }],
    });

    // The static quad upload is 12 floats; only the one instance upload is a
    // multiple of the 11-float instance stride.
    const instanceWrites = writes.filter(
      (write) => write.data.length % VEHICLE_INSTANCE_FLOATS === 0,
    );
    expect(instanceWrites).toHaveLength(1);
    expect(Array.from(instanceWrites[0].data)).toEqual(Array.from(instances));
    expect(stats.vehicleInstances).toBe(5000);

    const vehicleDraws = passes[0].ops.filter(
      (op) =>
        op.kind === "draw" && op.vertexCount === 6 && op.instanceCount > 1,
    );
    expect(vehicleDraws).toHaveLength(1);
    expect(
      vehicleDraws.map((draw) =>
        draw.kind === "draw" ? draw.instanceCount : 0,
      ),
    ).toEqual([5000]);
  });
});

describe("corridor-offset lane sampling", () => {
  const SHARED_STEP = lineStep({ x: 1, y: 1 }, { x: 5, y: 1 });

  function twoRouteState(vehicles: Vehicle[]): GameState {
    const legs = legWithSteps([SHARED_STEP]);
    const base = stateWithVehicles(legs, vehicles);
    return {
      ...base,
      transit: {
        ...base.transit,
        routes: [
          ...base.transit.routes,
          {
            id: "route-002",
            name: "Route 2",
            color: "#2f9e44",
            stopIds: ["a", "b"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs,
            pathBroken: false,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
  }

  /** Expected position from the SAME offset presentation the committed route
   *  lines draw (transitBatch's corridor functions) — no duplicated math. */
  function expectedLanePixel(
    state: GameState,
    routeId: string,
    progress: number,
  ): { x: number; y: number } {
    const corridors = buildCorridorGroups(renderableLines(state));
    const presented = presentationForRoute(
      SHARED_STEP.geometry as PathGeometry,
      routeId,
      corridors,
    ).geometry;
    return pixel(pointAndTangentAt(presented, progress).point);
  }

  it("samples vehicles on their corridor-offset lane, not the raw centerline", () => {
    // Two routes share one corridor: sorted ids give route-001 -2px and
    // route-002 +2px perpendicular offsets (SHARED_CORRIDOR_GAP_PX = 4).
    const latest = twoRouteState([
      busVehicle({ id: "vehicle-001", lineId: "route-001", stepProgress: 0.5 }),
      busVehicle({ id: "vehicle-002", lineId: "route-002", stepProgress: 0.5 }),
    ]);
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: FULL_MAP,
      }).instances,
    );

    expect(instances).toHaveLength(2);
    const laneA = expectedLanePixel(latest, "route-001", 0.5);
    const laneB = expectedLanePixel(latest, "route-002", 0.5);
    expectNear(instances[0][0], laneA.x);
    expectNear(instances[0][1], laneA.y);
    expectNear(instances[1][0], laneB.x);
    expectNear(instances[1][1], laneB.y);
    // The lanes are 4px apart and both off the raw centerline.
    const centerline = pixel(
      pointAndTangentAt(SHARED_STEP.geometry, 0.5).point,
    );
    expect(
      Math.hypot(
        instances[0][0] - centerline.x,
        instances[0][1] - centerline.y,
      ),
    ).toBeGreaterThan(1);
    expect(
      Math.hypot(
        instances[1][0] - centerline.x,
        instances[1][1] - centerline.y,
      ),
    ).toBeGreaterThan(1);
  });

  it("encodes each vehicle in its own line's color", () => {
    const latest = twoRouteState([
      busVehicle({ id: "vehicle-001", lineId: "route-001", stepProgress: 0.5 }),
      busVehicle({ id: "vehicle-002", lineId: "route-002", stepProgress: 0.5 }),
    ]);
    const instances = instancesOf(
      encodeVehicleInstances({
        previous: null,
        latest,
        ui: createUiState(),
        alpha: 1,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: FULL_MAP,
      }).instances,
    );

    const routeOne = parseColor("#e04f39");
    const routeTwo = parseColor("#2f9e44");
    expectNear(instances[0][5], routeOne[0]);
    expectNear(instances[0][6], routeOne[1]);
    expectNear(instances[0][7], routeOne[2]);
    expectNear(instances[1][5], routeTwo[0]);
    expectNear(instances[1][6], routeTwo[1]);
    expectNear(instances[1][7], routeTwo[2]);
  });

  it("interpolates along the offset lane for same-step motion", () => {
    const previous = twoRouteState([
      busVehicle({
        id: "vehicle-002",
        lineId: "route-002",
        stepProgress: 0.25,
      }),
    ]);
    const latest = twoRouteState([
      busVehicle({
        id: "vehicle-002",
        lineId: "route-002",
        stepProgress: 0.75,
      }),
    ]);
    const instances = instancesOf(
      encodeVehicleInstances({
        previous,
        latest,
        ui: createUiState(),
        alpha: 0.5,
        paused: false,
        cssPxPerWorldPx: 2,
        viewport: FULL_MAP,
      }).instances,
    );

    expect(instances).toHaveLength(1);
    const expected = expectedLanePixel(latest, "route-002", 0.5);
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });
});

describe("terminal-reversal visibility", () => {
  function terminalLeg(): RouteLegPath[] {
    return [
      {
        fromWaypointId: "a",
        toWaypointId: "b",
        direction: "loop",
        kind: "service",
        status: "connected",
        currentPath: {
          kind: "road",
          steps: [],
          totalTravelSeconds: 0,
        } as TransitPath,
        lastValidPath: null,
        estimatedSeconds: 0,
        failureReason: null,
      },
    ];
  }

  it("keeps an exact-boundary vehicle visible at the terminal road-access point", () => {
    // Terminal reversal: connected empty path, no step, parkedPosition null.
    // The vehicle parks at the terminal stop's road access point instead of
    // disappearing.
    const base = stateWithVehicles(terminalLeg(), [
      busVehicle({ pathStepIndex: 0, stepProgress: 0, parkedPosition: null }),
    ]);
    const roadPoint = { x: 3, y: 1 };
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: base.transit.stops.map((stop) =>
          stop.id === "a" ? { ...stop, roadAccess: { roadPoint } } : stop,
        ),
      },
    };
    const instances = instancesOf(encode({ latest: state, alpha: 1 }));

    expect(instances).toHaveLength(1);
    const expected = pixel(roadPoint);
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
    // Parked placement has no tangent: unrotated.
    expect(instances[0][2]).toBe(0);
  });

  it("falls back to the terminal stop position when road access is missing", () => {
    const state = stateWithVehicles(terminalLeg(), [
      busVehicle({ pathStepIndex: 0, stepProgress: 0, parkedPosition: null }),
    ]);
    const instances = instancesOf(encode({ latest: state, alpha: 1 }));

    expect(instances).toHaveLength(1);
    const expected = pixel({ x: 0, y: 0 }); // stop "a" position
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("drops a terminal-reversal vehicle when the terminal stop is gone", () => {
    // The leg's from-waypoint resolves to nothing: no road access, no stop
    // position, no anchor — the vehicle stays invisible rather than parking
    // at a bogus point.
    const orphanLegs: RouteLegPath[] = [
      { ...terminalLeg()[0], fromWaypointId: "ghost" },
    ];
    const state = stateWithVehicles(orphanLegs, [
      busVehicle({ pathStepIndex: 0, stepProgress: 0, parkedPosition: null }),
    ]);
    const instances = instancesOf(encode({ latest: state, alpha: 1 }));

    expect(instances).toHaveLength(0);
  });
});

describe("unrouted and parked vehicles", () => {
  it("renders parked vehicles without an itinerary and drops unparked ones", () => {
    const latest = stateWithVehicles(
      legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]),
      [
        // No route matches these lineIds -> itinerary null.
        busVehicle({
          id: "vehicle-bus",
          lineId: "route-999",
          parkedPosition: { x: 3, y: 3 },
        }),
        busVehicle({
          id: "vehicle-metro",
          mode: "metro",
          lineId: "metro-999",
          parkedPosition: { x: 4, y: 4 },
        }),
        busVehicle({ id: "vehicle-ghost", lineId: "route-999" }),
      ],
    );
    const instances = instancesOf(encode({ latest, alpha: 1 }));

    expect(instances).toHaveLength(2);
    const busPixel = pixel({ x: 3, y: 3 });
    expectNear(instances[0][0], busPixel.x);
    expectNear(instances[0][1], busPixel.y);
    expect(instances[0][2]).toBe(0); // parked: no tangent
    const metroPixel = pixel({ x: 4, y: 4 });
    expectNear(instances[1][0], metroPixel.x);
    expectNear(instances[1][1], metroPixel.y);
  });

  it("falls back to the mode color on an unmatched lineId", () => {
    const latest = stateWithVehicles(
      legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]),
      [
        busVehicle({
          id: "vehicle-bus",
          lineId: "route-999",
          parkedPosition: { x: 3, y: 3 },
        }),
        busVehicle({
          id: "vehicle-metro",
          mode: "metro",
          lineId: "metro-999",
          parkedPosition: { x: 4, y: 4 },
        }),
      ],
    );
    const instances = instancesOf(encode({ latest, alpha: 1 }));

    expect(instances).toHaveLength(2);
    const bus = parseColor("#e04f39");
    const metro = parseColor("#2867b2");
    expectNear(instances[0][5], bus[0]);
    expectNear(instances[0][6], bus[1]);
    expectNear(instances[0][7], bus[2]);
    expectNear(instances[1][5], metro[0]);
    expectNear(instances[1][6], metro[1]);
    expectNear(instances[1][7], metro[2]);
  });

  it("anchors a parked vehicle on its route lane when the leg path is broken", () => {
    // Broken leg: no current step, but lastValidPath still presents the lane.
    const brokenLegs: RouteLegPath[] = [
      {
        ...legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })])[0],
        status: "networkDisconnected",
        currentPath: null,
      },
    ];
    const latest = stateWithVehicles(brokenLegs, [
      busVehicle({ parkedPosition: { x: 2, y: 1 } }),
    ]);
    const instances = instancesOf(encode({ latest, alpha: 1 }));

    // Single route -> zero corridor offset: parked position translates
    // through the presentation unchanged.
    const expected = pixel({ x: 2, y: 1 });
    expect(instances).toHaveLength(1);
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("anchors a parked vehicle at its position when the leg has no path at all", () => {
    const pathlessLegs: RouteLegPath[] = [
      {
        ...legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })])[0],
        status: "networkDisconnected",
        currentPath: null,
        lastValidPath: null,
      },
    ];
    const latest = stateWithVehicles(pathlessLegs, [
      busVehicle({ parkedPosition: { x: 2, y: 2 } }),
    ]);
    const instances = instancesOf(encode({ latest, alpha: 1 }));

    const expected = pixel({ x: 2, y: 2 });
    expect(instances).toHaveLength(1);
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("drops an unparked vehicle whose leg lost its step", () => {
    // Leg exists with a connected path, but the cursor's step index is past
    // the end and there is no parked position -> no visible sample.
    const latest = stateWithVehicles(
      legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]),
      [busVehicle({ pathStepIndex: 5 })],
    );
    const instances = instancesOf(encode({ latest, alpha: 1 }));
    expect(instances).toHaveLength(0);
  });

  it("parks at the raw position when the leg's presentation path is empty", () => {
    // Connected leg with a zero-step path: parkedPosition is set, so the
    // terminal-reversal branch does not apply, and there is no lane geometry
    // to translate onto — the raw parked position anchors the vehicle.
    const emptyPathLegs = legWithSteps([]);
    const latest = stateWithVehicles(emptyPathLegs, [
      busVehicle({ parkedPosition: { x: 2, y: 2 } }),
    ]);
    const instances = instancesOf(encode({ latest, alpha: 1 }));

    const expected = pixel({ x: 2, y: 2 });
    expect(instances).toHaveLength(1);
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("slides a parked stale-cursor vehicle onto its shared-corridor lane", () => {
    // Connected leg with steps, but the cursor's step index is stale and the
    // vehicle is parked: the anchor translates onto the route's corridor
    // lane. The metro leg below shares the bus corridor's geometry, so
    // route-001 (second sorted line) carries a +2px normal offset.
    const legs = legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]);
    const base = stateWithVehicles(legs, [
      busVehicle({ pathStepIndex: 9, parkedPosition: { x: 2, y: 1 } }),
    ]);
    const state = {
      ...base,
      transit: {
        ...base.transit,
        metroLines: [
          { ...base.transit.metroLines[0], legs: structuredClone(legs) },
        ],
      },
    };
    const instances = instancesOf(encode({ latest: state, alpha: 1 }));

    expect(instances).toHaveLength(1);
    const expected = pixel({ x: 2, y: 1 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y + 2);
  });

  it("parks at the raw position when the itinerary index lands on a hole", () => {
    // A corrupt cursor (NaN itinerary index) resolves no leg at all: the
    // parked anchor falls back to the raw position instead of crashing.
    const latest = stateWithVehicles(
      legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]),
      [
        busVehicle({
          itineraryIndex: Number.NaN,
          parkedPosition: { x: 2, y: 2 },
        }),
      ],
    );
    const instances = instancesOf(encode({ latest, alpha: 1 }));

    const expected = pixel({ x: 2, y: 2 });
    expect(instances).toHaveLength(1);
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("drops an unparked vehicle on an empty itinerary and keeps a parked one", () => {
    // A route with zero legs yields a non-null but empty itinerary: parked
    // vehicles still render at their position while routed cursors drop.
    const latest = stateWithVehicles(
      [],
      [
        busVehicle({ id: "vehicle-parked", parkedPosition: { x: 3, y: 3 } }),
        busVehicle({ id: "vehicle-routed" }),
      ],
    );
    const instances = instancesOf(encode({ latest, alpha: 1 }));

    expect(instances).toHaveLength(1);
    const expected = pixel({ x: 3, y: 3 });
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("drops an interpolated vehicle whose line no longer exists", () => {
    // Previous and latest both carry a vehicle bound to a route the network
    // dropped: continuous cursors still find no itinerary and fall through
    // the interpolation sampler to the drop path.
    const state = stateWithVehicles(
      legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]),
      [busVehicle({ lineId: "route-999" })],
    );
    const instances = instancesOf(
      encode({ previous: state, latest: state, alpha: 0.5 }),
    );

    expect(instances).toHaveLength(0);
  });
});

describe("same-step fallback and metro sampling", () => {
  const STEP_A = lineStep({ x: 1, y: 1 }, { x: 5, y: 1 });
  const STEP_B = lineStep({ x: 5, y: 1 }, { x: 5, y: 5 });

  it("snaps to latest when the previous observation has no step at the cursor", () => {
    // Previous commit observed the vehicle mid-leg; the leg was broken then,
    // so previousState cannot resolve the step -> snap, don't interpolate.
    const previous = stateWithVehicles(
      [
        {
          ...legWithSteps([STEP_A])[0],
          status: "networkDisconnected",
          currentPath: null,
        },
      ],
      [busVehicle({ pathStepIndex: 0, stepProgress: 0.5 })],
    );
    const latest = stateWithVehicles(legWithSteps([STEP_A]), [
      busVehicle({ pathStepIndex: 0, stepProgress: 0.75 }),
    ]);
    const instances = instancesOf(encode({ previous, latest, alpha: 0.4 }));

    const expected = pixel(pointAndTangentAt(STEP_A.geometry, 0.75).point);
    expect(instances).toHaveLength(1);
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });

  it("snaps to latest when the latest path no longer reaches the cursor step", () => {
    // Same pathStepIndex on both sides (continuous), but the latest leg's
    // path shrank to a single step -> latestStep undefined -> snap.
    const previous = stateWithVehicles(legWithSteps([STEP_A, STEP_B]), [
      busVehicle({ pathStepIndex: 1, stepProgress: 0.2 }),
    ]);
    const latest = stateWithVehicles(legWithSteps([STEP_A]), [
      busVehicle({ pathStepIndex: 1, stepProgress: 0.6 }),
    ]);
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));

    // latestSample finds no step and no parkedPosition -> dropped.
    expect(instances).toHaveLength(0);
  });

  it("encodes a metro vehicle's track heading through interpolation", () => {
    const metroLegs: RouteLegPath[] = [
      {
        fromWaypointId: "s1",
        toWaypointId: "s2",
        direction: "loop",
        kind: "service",
        status: "connected",
        currentPath: {
          kind: "track",
          steps: [
            {
              position: { x: 0, y: 6 },
              heading: "east" as const,
              geometry: {
                kind: "line" as const,
                from: { x: 0, y: 6 },
                to: { x: 1, y: 6 },
              },
              travelSeconds: 4,
            },
          ],
          totalTravelSeconds: 4,
        },
        lastValidPath: null,
        estimatedSeconds: 4,
        failureReason: null,
      },
    ];
    const metroVehicle = (stepProgress: number): Vehicle =>
      busVehicle({
        mode: "metro",
        lineId: "metro-001",
        stepProgress,
      });
    // Bus legs on a different row keep the metro corridor single-line
    // (zero offset), pinning the interpolation to the raw centerline.
    const base = stateWithVehicles(
      legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]),
      [],
    );
    const previous = {
      ...base,
      transit: {
        ...base.transit,
        metroLines: [
          { ...base.transit.metroLines[0], color: "#12aa66", legs: metroLegs },
        ],
        vehicles: [metroVehicle(0.2)],
      },
    };
    const latest = {
      ...base,
      transit: {
        ...base.transit,
        metroLines: [
          { ...base.transit.metroLines[0], color: "#12aa66", legs: metroLegs },
        ],
        vehicles: [metroVehicle(0.8)],
      },
    };
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));

    expect(instances).toHaveLength(1);
    const expected = pixel(
      pointAndTangentAt(metroLegs[0].currentPath!.steps[0].geometry, 0.5).point,
    );
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
    // Eastward track: the tangent heading is exactly 0 (±pi/2 covered by
    // the vertical-track fixture above).
    expect(instances[0][2]).toBe(0);
    const line = parseColor("#12aa66");
    expectNear(instances[0][5], line[0]);
    expectNear(instances[0][6], line[1]);
    expectNear(instances[0][7], line[2]);
  });

  it("snaps to latest when the step geometry kind changed under the cursor", () => {
    // Same step index, but the committed path changed from a line to a
    // bezier: no same-geometry interpolation is possible.
    const previous = stateWithVehicles(legWithSteps([quadraticStep()]), [
      busVehicle({ pathStepIndex: 0, stepProgress: 0.5 }),
    ]);
    const latest = stateWithVehicles(
      legWithSteps([lineStep({ x: 1, y: 1 }, { x: 5, y: 1 })]),
      [busVehicle({ pathStepIndex: 0, stepProgress: 0.25 })],
    );
    const instances = instancesOf(encode({ previous, latest, alpha: 0.5 }));

    const expected = pixel(
      pointAndTangentAt(
        { kind: "line", from: { x: 1, y: 1 }, to: { x: 5, y: 1 } },
        0.25,
      ).point,
    );
    expect(instances).toHaveLength(1);
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
  });
});

describe("metro terminal reversal", () => {
  it("parks a metro vehicle at the terminal station", () => {
    const terminalLegs: RouteLegPath[] = [
      {
        fromWaypointId: "s1",
        toWaypointId: "s2",
        direction: "loop",
        kind: "service",
        status: "connected",
        currentPath: {
          kind: "track",
          steps: [],
          totalTravelSeconds: 0,
        },
        lastValidPath: null,
        estimatedSeconds: 0,
        failureReason: null,
      },
    ];
    const base = stateWithVehicles(terminalLegs, []);
    const state = {
      ...base,
      transit: {
        ...base.transit,
        metroLines: [{ ...base.transit.metroLines[0], legs: terminalLegs }],
        vehicles: [
          busVehicle({
            mode: "metro",
            lineId: "metro-001",
            pathStepIndex: 0,
            stepProgress: 0,
            parkedPosition: null,
          }),
        ],
      },
    };
    const instances = instancesOf(encode({ latest: state, alpha: 1 }));

    // Station s1 sits at (0,6) -> pixel (16,208).
    const expected = pixel({ x: 0, y: 6 });
    expect(instances).toHaveLength(1);
    expectNear(instances[0][0], expected.x);
    expectNear(instances[0][1], expected.y);
    expect(instances[0][2]).toBe(0);
  });

  it("drops a terminal-reversal vehicle when the station is gone", () => {
    const orphanLegs: RouteLegPath[] = [
      {
        fromWaypointId: "ghost-station",
        toWaypointId: "s2",
        direction: "loop",
        kind: "service",
        status: "connected",
        currentPath: {
          kind: "track",
          steps: [],
          totalTravelSeconds: 0,
        },
        lastValidPath: null,
        estimatedSeconds: 0,
        failureReason: null,
      },
    ];
    const base = stateWithVehicles(orphanLegs, []);
    const state = {
      ...base,
      transit: {
        ...base.transit,
        metroLines: [{ ...base.transit.metroLines[0], legs: orphanLegs }],
        vehicles: [
          busVehicle({
            mode: "metro",
            lineId: "metro-001",
            pathStepIndex: 0,
            stepProgress: 0,
            parkedPosition: null,
          }),
        ],
      },
    };
    const instances = instancesOf(encode({ latest: state, alpha: 1 }));

    // No terminal station to anchor on -> the vehicle stays invisible.
    expect(instances).toHaveLength(0);
  });
});

describe("bus lanes", () => {
  /** An eastbound avenue half on row 3 with a bus lane on tiles 2 and 3. */
  function busLaneState(vehicle: Vehicle): GameState {
    const steps = [
      lineStep({ x: 1, y: 3 }, { x: 2, y: 3 }),
      lineStep({ x: 2, y: 3 }, { x: 3, y: 3 }),
    ];
    return withRoadSpecs(
      stateWithVehicles(legWithSteps(steps), [vehicle]),
      [1, 2, 3].map((x) => ({
        point: { x, y: 3 },
        connections: ["west", "east"],
        avenueSide: "north",
        oneWay: "east",
        busLane: x >= 2,
      })),
    );
  }

  function busRow(vehicle: Vehicle, state = busLaneState(vehicle)): number[] {
    const { instances } = encodeVehicleInstances({
      previous: null,
      latest: state,
      ui: createUiState(),
      alpha: 1,
      paused: false,
      cssPxPerWorldPx: 2,
      viewport: FULL_MAP,
    });
    return instancesOf(instances)[0];
  }

  function busY(vehicle: Vehicle, state?: GameState): number {
    return busRow(vehicle, state)[1];
  }

  it("turns a bus while it moves over, and straightens it again", () => {
    const angle = (stepProgress: number, pathStepIndex = 0) =>
      busRow(busVehicle({ stepProgress, pathStepIndex }))[2];
    // Eastbound is 0, and the lane is on the right.
    expectNear(angle(0), 0);
    expect(angle(0.5)).toBeGreaterThan(0.1);
    expect(angle(0.5)).toBeLessThan(0.4);
    expectNear(angle(1), 0);
    expectNear(angle(0.5, 1), 0);
  });

  it("drives a bus in the outer lane and moves it over on the way there", () => {
    const middle = pixel({ x: 0, y: 3 }).y;
    const lane = busY(busVehicle({ pathStepIndex: 1, stepProgress: 0.5 }));
    // The outer lane of a half whose other half is to the north is the south.
    expect(lane - middle).toBeGreaterThan(4);
    expect(lane + VEHICLE_HALF_WIDTH).toBeLessThan(middle + tileSize / 2);

    expectNear(busY(busVehicle({ stepProgress: 0 })), middle);
    expectNear(busY(busVehicle({ stepProgress: 0.5 })), (middle + lane) / 2);
  });

  it("keeps the buses of lines that share the road in the middle of the lane", () => {
    const middle = pixel({ x: 0, y: 3 }).y;
    const shared = (vehicle: Vehicle): GameState => {
      const state = busLaneState(vehicle);
      const [route] = state.transit.routes;
      const routes = [route, { ...route, id: "route-002", vehicleIds: [] }];
      return { ...state, transit: { ...state.transit, routes } };
    };
    const inLane = busVehicle({ pathStepIndex: 1, stepProgress: 0.5 });
    expectNear(busY(inLane, shared(inLane)), busY(inLane));
    // Before the bus lane the bus still drives on its own line.
    const before = busVehicle({ stepProgress: 0 });
    expect(Math.abs(busY(before, shared(before)) - middle)).toBeGreaterThan(1);
  });
});

describe("underground view vehicle opacity", () => {
  it("applies view-first opacity rules for buses and metro trains", () => {
    const base = stateWithVehicles(
      [],
      [
        busVehicle({
          id: "bus-1",
          mode: "bus",
          lineId: "route-001",
          parkedPosition: { x: 2, y: 2 },
        }),
        busVehicle({
          id: "metro-1",
          mode: "metro",
          lineId: "metro-001",
          parkedPosition: { x: 4, y: 4 },
        }),
      ],
    );
    const state: GameState = {
      ...base,
      transit: {
        ...base.transit,
        metroLines: [
          ...base.transit.metroLines,
          {
            ...base.transit.metroLines[0]!,
            id: "metro-002",
            name: "Metro 2",
            color: "#117733",
            vehicleIds: ["metro-2"],
          },
        ],
        vehicles: [
          ...base.transit.vehicles,
          busVehicle({
            id: "metro-2",
            mode: "metro",
            lineId: "metro-002",
            parkedPosition: { x: 5, y: 4 },
          }),
        ],
      },
    };
    const alphaById = (
      uiOverrides: Partial<ReturnType<typeof createUiState>>,
    ) => {
      const encoded = encodeVehicleInstances({
        previous: null,
        latest: state,
        ui: { ...createUiState(), ...uiOverrides },
        alpha: 1,
        paused: true,
        viewport: { minX: 0, minY: 0, maxX: 1000, maxY: 1000 },
        cssPxPerWorldPx: 1,
      });
      const result = new Map<string, number>();
      encoded.vehicleIds.forEach((id, index) => {
        result.set(id, encoded.instances[index * VEHICLE_INSTANCE_FLOATS + 8]!);
      });
      return result;
    };

    // Normal view, nothing selected: bus full, metro trains faint.
    const normalNone = alphaById({});
    expectNear(normalNone.get("bus-1")!, 1);
    expectNear(normalNone.get("metro-1")!, UNRELATED_ROUTE_OPACITY);
    expectNear(normalNone.get("metro-2")!, UNRELATED_ROUTE_OPACITY);

    // Normal view, metro-001 selected: metro-001 full, metro-002 and bus faint.
    const normalMetro = alphaById({ selectedRouteId: "metro-001" });
    expectNear(normalMetro.get("bus-1")!, UNRELATED_ROUTE_OPACITY);
    expectNear(normalMetro.get("metro-1")!, 1);
    expectNear(normalMetro.get("metro-2")!, UNRELATED_ROUTE_OPACITY);

    // Underground view, bus selected: bus STILL very faint; all metro trains full.
    const undergroundBus = alphaById({
      activeTool: "track",
      selectedRouteId: "route-001",
    });
    expectNear(undergroundBus.get("bus-1")!, UNDERGROUND_BUS_OPACITY);
    expectNear(undergroundBus.get("metro-1")!, 1);
    expectNear(undergroundBus.get("metro-2")!, 1);

    // Underground view, metro-001 selected: metro-001 full, metro-002 faint, bus very faint.
    const undergroundMetro = alphaById({
      activeTool: "track",
      selectedRouteId: "metro-001",
    });
    expectNear(undergroundMetro.get("bus-1")!, UNDERGROUND_BUS_OPACITY);
    expectNear(undergroundMetro.get("metro-1")!, 1);
    expectNear(undergroundMetro.get("metro-2")!, UNRELATED_ROUTE_OPACITY);
  });
});
