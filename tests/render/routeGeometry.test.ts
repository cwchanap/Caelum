import { describe, expect, it } from "vitest";
import type {
  PathGeometry,
  RoadPathStep,
  RouteLegPath,
  TransitPath,
  TripPosition,
} from "../../src/domain/types";
import { pointAndTangentAt } from "../../src/render/pathGeometry";
import {
  canonicalCorridorPrimitive,
  corridorOffsets,
  directionArrowSamples,
  offsetGeometry,
  routePathPresentation,
} from "../../src/render/routeGeometry";
import {
  buildCorridorGroups,
  presentationForRoute,
  type RenderableLine,
} from "../../src/render/webgpu/transitBatch";

function curvedMovementPath(): TransitPath {
  return {
    kind: "road",
    steps: [
      {
        position: { x: 0, y: 0 },
        enteringHeading: "east",
        leavingHeading: "west",
        movement: "uTurn",
        geometry: {
          kind: "quadraticBezier",
          from: { x: 0, y: 0 },
          control: { x: 2, y: -2 },
          to: { x: 0, y: -4 },
        },
        travelSeconds: 1,
      },
      {
        position: { x: 0, y: -4 },
        enteringHeading: "west",
        leavingHeading: "south",
        movement: "roundaboutCirculation",
        geometry: {
          kind: "arc",
          center: { x: 2, y: -4 },
          radius: 2,
          startRadians: Math.PI,
          sweepRadians: -Math.PI,
        },
        travelSeconds: 1,
      },
    ],
    totalTravelSeconds: 2,
  };
}

describe("corridorOffsets", () => {
  it("centers stable offsets by sorted route id", () => {
    expect(
      corridorOffsets(["route-0003", "route-0001", "route-0002"], 3),
    ).toEqual(
      new Map([
        ["route-0001", -3],
        ["route-0002", 0],
        ["route-0003", 3],
      ]),
    );
  });

  it("gives the same offsets regardless of insertion order", () => {
    expect([...corridorOffsets(["b", "a", "c"], 4)]).toEqual([
      ...corridorOffsets(["c", "b", "a"], 4),
    ]);
  });

  it("groups opposite directions under one canonical primitive", () => {
    const eastbound = {
      kind: "line" as const,
      from: { x: 1, y: 3 },
      to: { x: 5, y: 3 },
    };
    const westbound = {
      kind: "line" as const,
      from: eastbound.to,
      to: eastbound.from,
    };

    const forward = canonicalCorridorPrimitive(eastbound);
    const reverse = canonicalCorridorPrimitive(westbound);

    expect(reverse.key).toBe(forward.key);
    expect(reverse.canonicalTangent).toEqual(forward.canonicalTangent);
  });

  it("groups reversed quadratic and arc primitives without direction labels", () => {
    const quadratic = {
      kind: "quadraticBezier" as const,
      from: { x: 1, y: 2 },
      control: { x: 3, y: 4 },
      to: { x: 5, y: 2 },
    };
    const reverseQuadratic = {
      ...quadratic,
      from: quadratic.to,
      to: quadratic.from,
    };
    const arc = {
      kind: "arc" as const,
      center: { x: 8, y: 8 },
      radius: 2,
      startRadians: 0,
      sweepRadians: Math.PI / 2,
    };
    const reverseArc = {
      ...arc,
      startRadians: Math.PI / 2,
      sweepRadians: -Math.PI / 2,
    };

    expect(canonicalCorridorPrimitive(reverseQuadratic)).toEqual(
      canonicalCorridorPrimitive(quadratic),
    );
    const forwardArc = canonicalCorridorPrimitive(arc);
    const backwardArc = canonicalCorridorPrimitive(reverseArc);
    expect(backwardArc.key).toBe(forwardArc.key);
    expect(backwardArc.canonicalTangent.x).toBeCloseTo(
      forwardArc.canonicalTangent.x,
      10,
    );
    expect(backwardArc.canonicalTangent.y).toBeCloseTo(
      forwardArc.canonicalTangent.y,
      10,
    );
  });
});

describe("routePathPresentation", () => {
  it("maps points on a zero-sweep arc without dividing by zero", () => {
    const presentation = routePathPresentation(
      {
        kind: "arc",
        center: { x: 2, y: 2 },
        radius: 1,
        startRadians: 0,
        sweepRadians: 0,
      },
      0.5,
      { x: 0, y: 1 },
    );
    const mapped = presentation.translatePoint({ x: 3, y: 2 });
    expect(Number.isFinite(mapped.x)).toBe(true);
    expect(Number.isFinite(mapped.y)).toBe(true);
  });

  it("maps an arc endpoint to the offset endpoint, not the offset start", () => {
    // Quarter arc from angle 0 (point {3,2}) to angle pi/2 (point {2,3}).
    // Canonical tangent at the start is {0,1}; offset shrinks the radius to
    // 0.75, so the offset start is {2.75,2} and the offset end is {2,2.75}.
    const arc = {
      kind: "arc" as const,
      center: { x: 2, y: 2 },
      radius: 1,
      startRadians: 0,
      sweepRadians: Math.PI / 2,
    };
    const presentation = routePathPresentation(arc, 0.25, { x: 0, y: 1 });

    const startMapped = presentation.translatePoint({ x: 3, y: 2 });
    expect(startMapped.x).toBeCloseTo(2.75, 8);
    expect(startMapped.y).toBeCloseTo(2, 8);

    const endMapped = presentation.translatePoint({ x: 2, y: 3 });
    expect(endMapped.x).toBeCloseTo(2, 8);
    expect(endMapped.y).toBeCloseTo(2.75, 8);
  });

  it("maps an arc endpoint whose raw progress wraps across the atan2 seam", () => {
    // Start at 3pi/2 (point {2,1}), sweep +pi/2 to angle 2pi == 0 (point
    // {3,2}). atan2 of the endpoint returns 0, so the raw progress is
    // (0 - 3pi/2) / (pi/2) = -3, which is equivalent to 1 once normalized by
    // the sweep period (2pi / (pi/2) = 4).
    const arc = {
      kind: "arc" as const,
      center: { x: 2, y: 2 },
      radius: 1,
      startRadians: (3 * Math.PI) / 2,
      sweepRadians: Math.PI / 2,
    };
    // Tangent at start (angle 3pi/2, CCW) is (-sin(3pi/2), cos(3pi/2)) = (1, 0).
    const presentation = routePathPresentation(arc, 0.25, { x: 1, y: 0 });

    const endMapped = presentation.translatePoint({ x: 3, y: 2 });
    // Offset grows the radius (radial at start is {0,-1}, canonical normal is
    // {0,1}, dot = -1 < 0 -> shrink; radial at the canonical endpoint {2,1} is
    // {0,-1}). The canonical endpoint is the start {2,1} (pointKey "2,1" <=
    // "3,2"), radial {0,-1}, dot({0,1},{0,-1}) = -1 < 0 -> radius 0.75.
    // End (angle 0) on the offset arc: {2 + 0.75, 2} = {2.75, 2}.
    expect(endMapped.x).toBeCloseTo(2.75, 8);
    expect(endMapped.y).toBeCloseTo(2, 8);
  });
});

describe("offsetGeometry", () => {
  it("offsets an axis-aligned 90° Bézier to the straight-road sides, control moved by both offsets", () => {
    const offset = offsetGeometry(
      {
        kind: "quadraticBezier",
        from: { x: 1, y: 2 },
        control: { x: 2, y: 2 },
        to: { x: 2, y: 3 },
      },
      0.25,
      { x: 1, y: 0 },
    );

    // End tangents (2, 0) and (0, 2): the horizontal end moves to the
    // south side its straight road uses, the vertical end moves west, and
    // the control point moves by both offsets together.
    expect(offset).toEqual({
      kind: "quadraticBezier",
      from: { x: 1, y: 2.25 },
      control: { x: 1.75, y: 2.25 },
      to: { x: 1.75, y: 3 },
    });
  });

  it("keeps the local-normal offset for a non-axis-aligned 90° Bézier", () => {
    const offset = offsetGeometry(
      {
        kind: "quadraticBezier",
        from: { x: 1, y: 2 },
        control: { x: 2, y: 3 },
        to: { x: 3, y: 2 },
      },
      0.25,
      { x: 1, y: 0 },
    );

    // End tangents (2, 2) and (2, -2) are perpendicular but not
    // axis-aligned, so the straight-road-side rule does not apply. Both
    // local normals already point toward canonical normal (0, 1).
    const n = 0.25 / Math.sqrt(2);
    expect(offset.kind).toBe("quadraticBezier");
    if (offset.kind !== "quadraticBezier") return;
    expect(offset.from.x).toBeCloseTo(1 - n, 10);
    expect(offset.from.y).toBeCloseTo(2 + n, 10);
    expect(offset.control.x).toBeCloseTo(2, 10);
    expect(offset.control.y).toBeCloseTo(3 + n, 10);
    expect(offset.to.x).toBeCloseTo(3 + n, 10);
    expect(offset.to.y).toBeCloseTo(2 + n, 10);
  });

  it("keeps the local-normal offset for U-turn Béziers", () => {
    // Antiparallel end tangents: not a 90° curve, so each endpoint moves
    // along its local normal toward the canonical side (canonical tangent
    // (1, 0) gives the canonical normal (0, 1)) and the control keeps the
    // average offset.
    const offset = offsetGeometry(
      {
        kind: "quadraticBezier",
        from: { x: 4, y: 6 },
        control: { x: 3.5, y: 7 },
        to: { x: 3, y: 6 },
      },
      0.25,
      { x: 1, y: 0 },
    );
    const n = 0.25 / Math.sqrt(5);
    expect(offset.kind).toBe("quadraticBezier");
    if (offset.kind !== "quadraticBezier") return;
    expect(offset.from.x).toBeCloseTo(4 + 2 * n, 10);
    expect(offset.from.y).toBeCloseTo(6 + n, 10);
    expect(offset.control.x).toBeCloseTo(3.5, 10);
    expect(offset.control.y).toBeCloseTo(7 + n, 10);
    expect(offset.to.x).toBeCloseTo(3 - 2 * n, 10);
    expect(offset.to.y).toBeCloseTo(6 + n, 10);
  });

  it("offsets arcs by adjusting the radius", () => {
    const offset = offsetGeometry(
      {
        kind: "arc",
        center: { x: 2, y: 2 },
        radius: 1,
        startRadians: 0,
        sweepRadians: Math.PI / 2,
      },
      0.25,
      // Tangent at start (0°, CCW) is (0, 1); canonical normal is (-1, 0).
      // Radial at start is (1, 0). dot((-1,0), (1,0)) = -1 < 0 → decrease.
      { x: 0, y: 1 },
    );

    expect(offset).toEqual({
      kind: "arc",
      center: { x: 2, y: 2 },
      radius: 0.75,
      startRadians: 0,
      sweepRadians: Math.PI / 2,
    });
  });
});

describe("directionArrowSamples", () => {
  it("arrow tangents follow a U-turn and roundabout arc", () => {
    const arrows = directionArrowSamples(curvedMovementPath(), 1.5);

    expect(arrows.map((arrow) => arrow.movement)).toEqual(
      expect.arrayContaining(["uTurn", "roundaboutCirculation"]),
    );
    expect(arrows.every((arrow) => Number.isFinite(arrow.angleRadians))).toBe(
      true,
    );
  });

  it("returns concrete quadratic U-turn positions and tangents", () => {
    const path: TransitPath = {
      kind: "road",
      steps: [
        {
          position: { x: 0, y: 0 },
          enteringHeading: "east",
          leavingHeading: "west",
          movement: "uTurn",
          geometry: {
            kind: "quadraticBezier",
            from: { x: 0, y: 0 },
            control: { x: 1, y: 1 },
            to: { x: 2, y: 0 },
          },
          travelSeconds: 1,
        },
      ],
      totalTravelSeconds: 1,
    };

    expect(directionArrowSamples(path, 1)).toEqual([
      {
        point: {
          x: expect.closeTo(0.8528943093, 8),
          y: expect.closeTo(0.4891799579, 8),
        },
        angleRadians: expect.closeTo(0.1460581325, 8),
        movement: "uTurn",
      },
    ]);
  });

  it("returns concrete roundabout arc positions and tangents", () => {
    const path: TransitPath = {
      kind: "road",
      steps: [
        {
          position: { x: 2, y: 0 },
          enteringHeading: "south",
          leavingHeading: "west",
          movement: "roundaboutCirculation",
          geometry: {
            kind: "arc",
            center: { x: 0, y: 0 },
            radius: 2,
            startRadians: 0,
            sweepRadians: Math.PI / 2,
          },
          travelSeconds: 1,
        },
      ],
      totalTravelSeconds: 1,
    };

    expect(directionArrowSamples(path, Math.PI / 2)).toEqual([
      {
        point: {
          x: expect.closeTo(1.4124261858, 8),
          y: expect.closeTo(1.4159986828, 8),
        },
        angleRadians: expect.closeTo(2.3574575589, 8),
        movement: "roundaboutCirculation",
      },
    ]);
  });
});

/** Shared-line helpers: the real corridor groups across approach, curve and
 *  exit, for two routes that share every step (D3's "lines meet" cases). */

function roadStep(
  geometry: PathGeometry,
  movement: RoadPathStep["movement"],
): RoadPathStep {
  return {
    position: { x: 0, y: 0 },
    enteringHeading: "east",
    leavingHeading: "east",
    movement,
    geometry,
    travelSeconds: 1,
  };
}

function sharedLines(
  steps: PathGeometry[],
  movements: RoadPathStep["movement"][],
): RenderableLine[] {
  const leg = (): RouteLegPath => ({
    fromWaypointId: "stop-001",
    toWaypointId: "stop-002",
    direction: "loop",
    kind: "service",
    status: "connected",
    currentPath: {
      kind: "road",
      steps: steps.map((geometry, index) =>
        roadStep(geometry, movements[index] ?? "straight"),
      ),
      totalTravelSeconds: steps.length,
    },
    lastValidPath: null,
    estimatedSeconds: null,
    failureReason: null,
  });
  return ["route-0001", "route-0002"].map((id) => ({
    id,
    mode: "bus" as const,
    color: "#111111",
    lineWidth: 5,
    waypointIds: ["stop-001", "stop-002"],
    legs: [leg()],
  }));
}

function endpointAt(geometry: PathGeometry, progress: number): TripPosition {
  return pointAndTangentAt(geometry, progress).point;
}

function expectSamePoint(first: TripPosition, second: TripPosition): void {
  expect(Math.hypot(first.x - second.x, first.y - second.y)).toBeLessThan(1e-9);
}

function samplePolyline(
  geometry: PathGeometry,
  segments: number,
): TripPosition[] {
  return Array.from({ length: segments + 1 }, (_, index) =>
    endpointAt(geometry, index / segments),
  );
}

function countCrossings(first: TripPosition[], second: TripPosition[]): number {
  // Same-parameter samples: a crossing is a flip of the side each second
  // sample sits on relative to the first polyline's segment. A sample
  // vertex hit scores zero, so a flip through it is counted once across
  // the two adjacent segments, and a touch that returns to the same side
  // is no crossing.
  const sideOf = (index: number): number => {
    const origin = first[Math.min(index, first.length - 2)];
    const end = first[Math.min(index + 1, first.length - 1)];
    const point = second[index];
    return Math.sign(
      (end.x - origin.x) * (point.y - origin.y) -
        (end.y - origin.y) * (point.x - origin.x),
    );
  };
  let crossings = 0;
  let previous = 0;
  for (let index = 0; index < second.length; index += 1) {
    const side = sideOf(index);
    if (side === 0) continue;
    if (previous !== 0 && side !== previous) crossings += 1;
    previous = side;
  }
  return crossings;
}

/** One gap in tile units: SHARED_CORRIDOR_GAP_PX (4 px) over tileSize. */
const SHARED_GAP_TILES = 4 / 32;

/** The four left turns through the 2×2 junction of a 2-Lane cross, with the
 *  curve geometry the core reports (entry port tile, meeting tile, exit
 *  lane tile) plus one straight approach and exit step. `crossings` is D3's
 *  table for two lines that share the whole turn. */
const LEFT_TURNS: Array<{
  name: string;
  crossings: number;
  steps: PathGeometry[];
}> = [
  {
    name: "east to north",
    crossings: 1,
    steps: [
      { kind: "line", from: { x: 5, y: 3 }, to: { x: 6, y: 3 } },
      {
        kind: "quadraticBezier",
        from: { x: 6, y: 3 },
        control: { x: 7, y: 3 },
        to: { x: 7, y: 1 },
      },
      { kind: "line", from: { x: 7, y: 1 }, to: { x: 7, y: 0 } },
    ],
  },
  {
    name: "south to east",
    crossings: 0,
    steps: [
      { kind: "line", from: { x: 6, y: 1 }, to: { x: 6, y: 2 } },
      {
        kind: "quadraticBezier",
        from: { x: 6, y: 2 },
        control: { x: 6, y: 3 },
        to: { x: 8, y: 3 },
      },
      { kind: "line", from: { x: 8, y: 3 }, to: { x: 9, y: 3 } },
    ],
  },
  {
    name: "west to south",
    crossings: 1,
    steps: [
      { kind: "line", from: { x: 8, y: 2 }, to: { x: 7, y: 2 } },
      {
        kind: "quadraticBezier",
        from: { x: 7, y: 2 },
        control: { x: 6, y: 2 },
        to: { x: 6, y: 4 },
      },
      { kind: "line", from: { x: 6, y: 4 }, to: { x: 6, y: 5 } },
    ],
  },
  {
    name: "north to west",
    crossings: 0,
    steps: [
      { kind: "line", from: { x: 7, y: 4 }, to: { x: 7, y: 3 } },
      {
        kind: "quadraticBezier",
        from: { x: 7, y: 3 },
        control: { x: 7, y: 2 },
        to: { x: 5, y: 2 },
      },
      { kind: "line", from: { x: 5, y: 2 }, to: { x: 4, y: 2 } },
    ],
  },
];

describe("shared lines through 90° curves", () => {
  it("counts a crossing that falls exactly on a sample vertex", () => {
    // The strict-straddle segment test scored an exact vertex hit as 0 on
    // both adjacent segments, so a zero-crossing assertion could hide a
    // real crossing. Same-parameter samples that flip the relative side at
    // a shared vertex count one crossing.
    const first: TripPosition[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ];
    const second: TripPosition[] = [
      { x: 1, y: -1 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
    ];
    expect(countCrossings(first, second)).toBe(1);
  });

  it("meets both ends of all four left turns, crossing only where D3 lists it", () => {
    for (const turn of LEFT_TURNS) {
      const movements: RoadPathStep["movement"][] = [
        "straight",
        "leftTurn",
        "straight",
      ];
      const corridors = buildCorridorGroups(sharedLines(turn.steps, movements));
      const first = turn.steps.map(
        (geometry) =>
          presentationForRoute(geometry, "route-0001", corridors).geometry,
      );
      const second = turn.steps.map(
        (geometry) =>
          presentationForRoute(geometry, "route-0002", corridors).geometry,
      );
      for (const presented of [first, second]) {
        expectSamePoint(
          endpointAt(presented[0], 1),
          endpointAt(presented[1], 0),
        );
        expectSamePoint(
          endpointAt(presented[1], 1),
          endpointAt(presented[2], 0),
        );
      }
      expect(
        countCrossings(
          samplePolyline(first[1], 64),
          samplePolyline(second[1], 64),
        ),
      ).toBe(turn.crossings);
      // The gap never pinches: same-parameter distance stays at the shared
      // gap all the way around the corner.
      for (let index = 0; index <= 32; index += 1) {
        const progress = index / 32;
        const a = endpointAt(first[1], progress);
        const b = endpointAt(second[1], progress);
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(
          SHARED_GAP_TILES - 1e-9,
        );
      }
    }
  });

  it("meets both ends of the roundabout circulation and exit curves", () => {
    // Entering a 2×2 roundabout from the east, circulating counterclockwise
    // to the south port: the same curve shapes the core reports.
    const steps: PathGeometry[] = [
      { kind: "line", from: { x: 13, y: 4 }, to: { x: 12, y: 4 } },
      { kind: "line", from: { x: 12, y: 4 }, to: { x: 11, y: 4 } },
      { kind: "line", from: { x: 11, y: 4 }, to: { x: 10.5, y: 4 } },
      {
        kind: "quadraticBezier",
        from: { x: 10.5, y: 4 },
        control: { x: 10, y: 4 },
        to: { x: 10, y: 4.5 },
      },
      {
        kind: "quadraticBezier",
        from: { x: 10, y: 4.5 },
        control: { x: 10, y: 5 },
        to: { x: 10, y: 6 },
      },
      { kind: "line", from: { x: 10, y: 6 }, to: { x: 10, y: 7 } },
    ];
    const movements: RoadPathStep["movement"][] = [
      "straight",
      "straight",
      "roundaboutEntry",
      "roundaboutCirculation",
      "roundaboutExit",
      "straight",
    ];
    const corridors = buildCorridorGroups(sharedLines(steps, movements));
    const perRoute = ["route-0001", "route-0002"].map((routeId) =>
      steps.map(
        (geometry) =>
          presentationForRoute(geometry, routeId, corridors).geometry,
      ),
    );
    for (const presented of perRoute) {
      for (let index = 0; index < presented.length - 1; index += 1) {
        expectSamePoint(
          endpointAt(presented[index], 1),
          endpointAt(presented[index + 1], 0),
        );
      }
    }
    // The circulation curves of the two routes keep the shared gap.
    for (let index = 0; index <= 16; index += 1) {
      const progress = index / 16;
      const a = endpointAt(perRoute[0][3], progress);
      const b = endpointAt(perRoute[1][3], progress);
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(
        SHARED_GAP_TILES - 1e-9,
      );
    }
  });

  it("meets both joins of a straight 3×3 roundabout circulation Bézier", () => {
    // The top edge of a standard 3×3 roundabout at origin (9,4): the ring
    // enters at (11,4), runs west through (10,4), then turns south at (9,4).
    const steps: PathGeometry[] = [
      {
        kind: "quadraticBezier",
        from: { x: 11, y: 4.5 },
        control: { x: 11, y: 4 },
        to: { x: 10.5, y: 4 },
      },
      {
        kind: "quadraticBezier",
        from: { x: 10.5, y: 4 },
        control: { x: 10, y: 4 },
        to: { x: 9.5, y: 4 },
      },
      {
        kind: "quadraticBezier",
        from: { x: 9.5, y: 4 },
        control: { x: 9, y: 4 },
        to: { x: 9, y: 4.5 },
      },
    ];
    const movements: RoadPathStep["movement"][] = [
      "roundaboutCirculation",
      "roundaboutCirculation",
      "roundaboutCirculation",
    ];
    const corridors = buildCorridorGroups(sharedLines(steps, movements));
    for (const routeId of ["route-0001", "route-0002"]) {
      const presented = steps.map(
        (geometry) =>
          presentationForRoute(geometry, routeId, corridors).geometry,
      );
      expectSamePoint(endpointAt(presented[0], 1), endpointAt(presented[1], 0));
      expectSamePoint(endpointAt(presented[1], 1), endpointAt(presented[2], 0));
    }
  });

  it("keeps two shared lines on their sides between tiles 9 and 10, and 99 and 100", () => {
    for (const [from, to] of [
      [8, 10],
      [98, 100],
    ] as const) {
      const steps: PathGeometry[] = [
        { kind: "line", from: { x: from, y: 6 }, to: { x: from + 1, y: 6 } },
        { kind: "line", from: { x: from + 1, y: 6 }, to: { x: to, y: 6 } },
      ];
      const corridors = buildCorridorGroups(
        sharedLines(steps, ["straight", "straight"]),
      );
      for (const routeId of ["route-0001", "route-0002"]) {
        const presented = steps.map(
          (geometry) =>
            presentationForRoute(geometry, routeId, corridors).geometry,
        );
        expectSamePoint(
          endpointAt(presented[0], 1),
          endpointAt(presented[1], 0),
        );
      }
    }
  });

  it("keeps the pre-branch offset side for a junction U-turn Bézier", () => {
    // The review's multi-tile junction U-turn: eastbound entry at (10,6),
    // control half a tile ahead and one row north, westbound exit at (9,4).
    // Numeric ordering stays a straight-road-side fix; the U-turn's canonical
    // tangent decision must remain the pre-branch one — the start tangent
    // (1,-2), because "10,6" sorts before "9,4" — so both shared lines keep
    // the offset side they had before the 90° rule landed.
    const steps: PathGeometry[] = [
      { kind: "line", from: { x: 8, y: 6 }, to: { x: 10, y: 6 } },
      {
        kind: "quadraticBezier",
        from: { x: 10, y: 6 },
        control: { x: 10.5, y: 5 },
        to: { x: 9, y: 4 },
      },
      { kind: "line", from: { x: 9, y: 4 }, to: { x: 7, y: 4 } },
    ];
    const movements: RoadPathStep["movement"][] = [
      "straight",
      "uTurn",
      "straight",
    ];
    const corridors = buildCorridorGroups(sharedLines(steps, movements));
    const n5 = 1 / Math.sqrt(5);
    const n13 = 1 / Math.sqrt(13);
    ["route-0001", "route-0002"].forEach((routeId, index) => {
      const pixels = ((index - 0.5) * 4) / 32;
      const presented = presentationForRoute(
        steps[1],
        routeId,
        corridors,
      ).geometry;
      expect(presented.kind).toBe("quadraticBezier");
      if (presented.kind !== "quadraticBezier") return;
      // Canonical tangent (1,-2): each endpoint moves along its local
      // normal on the + side, the control keeps the average offset.
      expect(presented.from.x).toBeCloseTo(10 + pixels * 2 * n5, 10);
      expect(presented.from.y).toBeCloseTo(6 + pixels * 1 * n5, 10);
      expect(presented.to.x).toBeCloseTo(9 + pixels * 2 * n13, 10);
      expect(presented.to.y).toBeCloseTo(4 - pixels * 3 * n13, 10);
      expect(presented.control.x).toBeCloseTo(
        10.5 + (pixels * (2 * n5 + 2 * n13)) / 2,
        10,
      );
      expect(presented.control.y).toBeCloseTo(
        5 + (pixels * (1 * n5 - 3 * n13)) / 2,
        10,
      );
    });
  });
});
