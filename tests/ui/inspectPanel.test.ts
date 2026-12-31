import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import InspectPanel from "../../src/components/hud/panels/InspectPanel.svelte";
import { BUILDING_CATALOG } from "../../src/domain/catalog/buildings";
import type {
  ShellBuildingInspectorState,
  ShellInspectorState,
  ShellTransitInspectorState,
  ShellVehicleInspectorState,
  ShellZoneInspectorState,
} from "../../src/runtime/types";

// jsdom ships no ResizeObserver; Svelte's offsetWidth/Height bindings only
// need a mountable one.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

const OFFICE_PATTERN = BUILDING_CATALOG.officeTower.workPattern ?? null;

function buildingInspector(
  overrides: Partial<ShellBuildingInspectorState> = {},
): ShellBuildingInspectorState {
  return {
    kind: "building",
    buildingId: "building-01",
    buildingLabel: "Office Tower",
    kindLabel: "Workplace",
    unitNoun: "jobs",
    occupancy: 0,
    capacity: 4,
    runningHint: null,
    nearbyNodeKind: null,
    workPattern: null,
    currentDestinationDemand: null,
    ...overrides,
  };
}

function renderPanel(
  inspector: ShellInspectorState,
  callbacks: {
    onAssignRouteToPlatform?: (
      nodeId: string,
      routeId: string,
      platformId: string,
    ) => void;
    onOpenServiceControls?: (routeId: string) => void;
    onClose?: () => void;
  } = {},
) {
  render(InspectPanel, {
    props: {
      inspector,
      selectedId: "7,7",
      map: { width: 28, height: 18 },
      camera: null,
      stageWidth: 0,
      stageHeight: 0,
      onAssignRouteToPlatform: callbacks.onAssignRouteToPlatform ?? vi.fn(),
      onOpenServiceControls: callbacks.onOpenServiceControls ?? vi.fn(),
      onClose: callbacks.onClose ?? vi.fn(),
    },
  });
}

function transitInspector(
  overrides: Partial<ShellTransitInspectorState> = {},
): ShellTransitInspectorState {
  return {
    kind: "transit",
    nodeId: "stop-001",
    nodeLabel: "Stop A",
    nodeKindLabel: "Bus stop",
    canReassign: true,
    platforms: [
      {
        id: "stop-001-p0",
        label: "A",
        occupancy: 4,
        capacity: 30,
        routes: [
          {
            id: "route-001",
            name: "Bus 1",
            color: "#2563eb",
            waitingCount: 2,
            longestWaitSeconds: 192,
            moveTargets: [{ platformId: "stop-001-p1", label: "B" }],
          },
        ],
      },
      {
        id: "stop-001-p1",
        label: "B",
        occupancy: 0,
        capacity: 30,
        routes: [],
      },
    ],
    ...overrides,
  };
}

function zoneInspector(
  overrides: Partial<ShellZoneInspectorState> = {},
): ShellZoneInspectorState {
  return {
    kind: "zone",
    zoneLabel: "Residential Zone",
    runningHint: {
      nodeKind: "stop",
      nodeLabel: "Stop A",
      routeName: "Bus 1",
      routeColor: "#2563eb",
    },
    nearbyNodeKind: "busStop",
    ...overrides,
  };
}

describe("InspectPanel workplace status", () => {
  it("describes an unstaffed workplace without praising zero demand", () => {
    renderPanel(
      buildingInspector({
        occupancy: 0,
        workPattern: OFFICE_PATTERN,
        currentDestinationDemand: 0,
      }),
    );
    const status = screen.getByTestId("workplace-status");
    expect(status).toHaveTextContent("Unstaffed");
    expect(status).not.toHaveTextContent(/well-served|no future demand/i);
    expect(screen.getByText("Workplace · 0 of 4 jobs")).not.toContainElement(
      status,
    );
    expect(
      screen.getByTestId("building-panel").querySelector(".workplace-pattern"),
    ).toHaveTextContent(OFFICE_PATTERN!);
  });

  it("describes a staffed workplace with no current demand as quiet", () => {
    renderPanel(
      buildingInspector({
        occupancy: 3,
        workPattern: OFFICE_PATTERN,
        currentDestinationDemand: 0,
      }),
    );
    const status = screen.getByTestId("workplace-status");
    expect(status).toHaveTextContent("Staffed · quiet now");
    expect(screen.getByText("Workplace · 3 of 4 jobs")).not.toContainElement(
      status,
    );
    expect(
      screen.getByTestId("building-panel").querySelector(".workplace-pattern"),
    ).toHaveTextContent(OFFICE_PATTERN!);
  });

  it("reports the current destination demand when staffed", () => {
    renderPanel(
      buildingInspector({
        occupancy: 2,
        workPattern: OFFICE_PATTERN,
        currentDestinationDemand: 3,
      }),
    );
    const status = screen.getByTestId("workplace-status");
    expect(status).toHaveTextContent("Staffed · current destination demand 3");
    expect(screen.getByText("Workplace · 2 of 4 jobs")).not.toContainElement(
      status,
    );
    expect(
      screen.getByTestId("building-panel").querySelector(".workplace-pattern"),
    ).toHaveTextContent(OFFICE_PATTERN!);
  });

  it("omits workplace metadata for buildings without a pattern", () => {
    renderPanel(
      buildingInspector({
        buildingLabel: "Supermarket",
        occupancy: 1,
        workPattern: null,
        currentDestinationDemand: null,
      }),
    );
    expect(screen.queryByTestId("workplace-status")).toBeNull();
    expect(
      screen.getByTestId("building-panel").querySelector(".workplace-pattern"),
    ).toBeNull();
    expect(screen.getByText("Workplace · 1 of 4 jobs")).toBeInTheDocument();
  });
});

describe("InspectPanel header, close and queue bar", () => {
  it("presents the transit identity and multi-platform kind", () => {
    renderPanel(transitInspector());

    expect(screen.getByTestId("inspect-title")).toHaveTextContent("Stop A");
    expect(screen.getByTestId("inspect-subtitle")).toHaveTextContent(
      "Bus stop · 2 platforms",
    );
    expect(screen.getByText("Platform A")).toBeInTheDocument();
    expect(screen.getByText("Platform B")).toBeInTheDocument();
    expect(screen.queryByText(/07/)).toBeNull();
  });

  it("counts a single platform in the subtitle", () => {
    const inspector = transitInspector();
    renderPanel({
      ...inspector,
      canReassign: false,
      platforms: [{ ...inspector.platforms[0], label: "C" }],
    });

    expect(screen.getByTestId("inspect-subtitle")).toHaveTextContent(
      "Bus stop · 1 platform",
    );
  });

  it("omits the platform head and its duplicate queue for one platform", () => {
    const inspector = transitInspector();
    renderPanel({
      ...inspector,
      canReassign: false,
      platforms: [inspector.platforms[0]],
    });

    expect(screen.queryByText("Platform A")).toBeNull();
    expect(screen.queryByTestId("platform-queue-stop-001-p0")).toBeNull();
    // The summary queue bar stays, and the platform's route rows render
    // directly beneath it.
    expect(screen.getByTestId("inspect-queue-text")).toHaveTextContent(
      "Queue 4/30",
    );
    expect(screen.getByTestId("route-wait-route-001")).toHaveTextContent(
      "2 waiting",
    );
    expect(
      screen.getByRole("button", { name: "Open service controls for Bus 1" }),
    ).toBeInTheDocument();
  });

  it("keeps per-platform heads and queues on a multi-platform stop", () => {
    renderPanel(transitInspector());

    expect(screen.getByText("Platform A")).toBeInTheDocument();
    expect(screen.getByText("Platform B")).toBeInTheDocument();
    expect(screen.getByTestId("platform-queue-stop-001-p0")).toHaveTextContent(
      "Queue 4/30",
    );
    expect(screen.getByTestId("platform-queue-stop-001-p1")).toHaveTextContent(
      "Queue 0/30",
    );
  });

  it("closes the inspector from the card button", async () => {
    const onClose = vi.fn();
    renderPanel(transitInspector(), { onClose });

    await fireEvent.click(screen.getByTestId("inspect-close"));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("scales one queue bar and displays numeric total to the node's occupancy over total platform capacity", () => {
    renderPanel(transitInspector());

    const bar = screen.getByTestId("inspect-queue-bar");
    expect(bar).toHaveAttribute("aria-hidden", "true");
    expect(bar).not.toHaveAttribute("role");
    expect(bar).not.toHaveAttribute("aria-label");
    expect(screen.getByTestId("inspect-queue-fill").style.width).toBe(
      `${(4 / 60) * 100}%`,
    );
    expect(screen.getByTestId("inspect-queue-text")).toHaveTextContent(
      "Queue 4/60",
    );
  });
});

describe("InspectPanel vacant zone", () => {
  it("labels the zone and hints at the nearby running service", () => {
    renderPanel(zoneInspector());

    expect(screen.getByTestId("inspect-title")).toHaveTextContent(
      "Residential Zone",
    );
    expect(screen.getByTestId("inspect-subtitle")).toHaveTextContent(
      "Zoned land · Empty",
    );
    expect(screen.getByTestId("zone-hint-route")).toHaveTextContent("Bus 1");
    expect(screen.getByTestId("zone-hint")).toHaveTextContent("Bus stop");
    expect(screen.getByTestId("zone-hint")).toHaveTextContent(
      "Covered by Bus 1. Land near running transit can develop over time.",
    );
  });

  it("names a metro station hint for station coverage", () => {
    renderPanel(
      zoneInspector({
        runningHint: {
          nodeKind: "station",
          nodeLabel: "Station A",
          routeName: "Metro 1",
          routeColor: "#111827",
        },
      }),
    );

    expect(screen.getByTestId("zone-hint")).toHaveTextContent("Metro station");
    expect(screen.getByTestId("zone-hint-route")).toHaveTextContent("Metro 1");
    expect(screen.getByTestId("zone-hint")).toHaveTextContent(
      "Covered by Metro 1. Land near running transit can develop over time.",
    );
  });

  it("stays quiet when no running line covers the zone", () => {
    renderPanel(zoneInspector({ runningHint: null, nearbyNodeKind: null }));

    expect(screen.queryByTestId("zone-hint-route")).toBeNull();
    expect(screen.getByTestId("coverage-quiet")).toHaveTextContent(
      "Outside running transit coverage.",
    );
    expect(screen.getByTestId("coverage-quiet")).not.toHaveTextContent(
      "Place a stop within walking reach",
    );
    expect(screen.getByTestId("coverage-guidance")).toHaveTextContent(
      "Place a stop within walking reach of this land, then run a line through it.",
    );
    expect(screen.getByTestId("coverage-quiet")).toHaveClass(
      "inspect-hint--uncovered",
    );
    expect(screen.getByTestId("coverage-guidance")).toHaveClass(
      "inspect-hint--guidance",
    );
  });

  it("points at the nearby node instead of telling the player to place another", () => {
    renderPanel(
      zoneInspector({ runningHint: null, nearbyNodeKind: "busStop" }),
    );

    expect(screen.getByTestId("coverage-guidance")).toHaveTextContent(
      "A nearby bus stop has no running line. Start or repair a line through it.",
    );
    expect(screen.getByTestId("coverage-guidance")).not.toHaveTextContent(
      "Place a stop within walking reach",
    );
  });

  it("names a nearby terminal rather than calling it a bus stop", () => {
    renderPanel(
      zoneInspector({ runningHint: null, nearbyNodeKind: "busTerminal" }),
    );

    expect(screen.getByTestId("coverage-guidance")).toHaveTextContent(
      "A nearby bus terminal has no running line. Start or repair a line through it.",
    );
  });
});

describe("InspectPanel building coverage", () => {
  it("shows the home occupancy line, bar and serving stop", () => {
    renderPanel(
      buildingInspector({
        buildingLabel: "Small House",
        kindLabel: "Home",
        unitNoun: "residents",
        occupancy: 4,
        capacity: 4,
        runningHint: {
          nodeKind: "stop",
          nodeLabel: "Stop A",
          routeName: "Bus 1",
          routeColor: "#2563eb",
        },
        nearbyNodeKind: "busStop",
      }),
    );

    const panel = screen.getByTestId("building-panel");
    expect(panel).toHaveTextContent("Home · 4 of 4 residents");
    expect(screen.getByTestId("building-occupancy-fill").style.width).toBe(
      "100%",
    );
    const served = screen.getByTestId("building-served-by");
    expect(served).toHaveTextContent("Served by Bus 1 at Stop A");
    expect(screen.getByTestId("building-served-route")).toHaveTextContent(
      "Bus 1",
    );
    expect(screen.queryByTestId("coverage-quiet")).toBeNull();
  });

  it("shows the shared uncovered hint on an unserved building", () => {
    renderPanel(
      buildingInspector({
        buildingLabel: "Small House",
        kindLabel: "Home",
        unitNoun: "residents",
        occupancy: 2,
        capacity: 4,
        runningHint: null,
        nearbyNodeKind: "busStop",
      }),
    );

    const panel = screen.getByTestId("building-panel");
    expect(panel).toHaveTextContent("Home · 2 of 4 residents");
    expect(screen.getByTestId("coverage-quiet")).toHaveTextContent(
      "Outside running transit coverage.",
    );
    expect(screen.getByTestId("coverage-guidance")).toHaveTextContent(
      "A nearby bus stop has no running line. Start or repair a line through it.",
    );
    expect(screen.queryByTestId("building-served-by")).toBeNull();
  });
});

describe("InspectPanel platform wait evidence", () => {
  it("labels the platform queue/capacity total separately from per-line waits", () => {
    renderPanel(transitInspector());

    expect(screen.getByTestId("platform-queue-stop-001-p0")).toHaveTextContent(
      "Queue 4/30",
    );
    const wait = screen.getByTestId("route-wait-route-001");
    expect(wait).toHaveTextContent("2 waiting");
    expect(wait).toHaveTextContent("3 h 50 min");
  });

  it("shows a serving line with zero wait as present but without a current wait", () => {
    renderPanel(
      transitInspector({
        platforms: [
          {
            id: "stop-001-p0",
            label: "A",
            occupancy: 0,
            capacity: 30,
            routes: [
              {
                id: "route-001",
                name: "Bus 1",
                color: "#2563eb",
                waitingCount: 0,
                longestWaitSeconds: null,
                moveTargets: [],
              },
            ],
          },
        ],
      }),
    );

    const wait = screen.getByTestId("route-wait-route-001");
    expect(wait).toHaveTextContent("0 waiting");
    expect(wait).toHaveTextContent("No current wait");
  });

  it("opens service controls with only the route id", async () => {
    const onOpenServiceControls = vi.fn();
    const onAssignRouteToPlatform = vi.fn();
    renderPanel(transitInspector(), { onOpenServiceControls });

    await fireEvent.click(
      screen.getByRole("button", { name: "Open service controls for Bus 1" }),
    );

    expect(onOpenServiceControls).toHaveBeenCalledTimes(1);
    expect(onOpenServiceControls).toHaveBeenCalledWith("route-001");
    expect(onAssignRouteToPlatform).not.toHaveBeenCalled();
  });

  it("keeps platform reassignment controls working", async () => {
    const onAssignRouteToPlatform = vi.fn();
    renderPanel(transitInspector(), { onAssignRouteToPlatform });

    await fireEvent.click(
      screen.getByRole("button", { name: "Move Bus 1 to Platform B" }),
    );

    expect(onAssignRouteToPlatform).toHaveBeenCalledWith(
      "stop-001",
      "route-001",
      "stop-001-p1",
    );
  });
});

describe("InspectPanel vehicle", () => {
  function vehicleInspector(
    overrides: Partial<ShellVehicleInspectorState> = {},
  ): ShellVehicleInspectorState {
    return {
      kind: "vehicle",
      vehicleId: "vehicle-001",
      vehicleLabel: "Bus",
      lineId: "route-001",
      lineName: "Bus 1",
      lineColor: "#2563eb",
      riders: 4,
      capacity: 30,
      destinationLabel: "Stop B",
      ...overrides,
    };
  }

  it("shows the bus line, live load and next stop", () => {
    renderPanel(vehicleInspector());

    expect(screen.getByTestId("vehicle-panel")).toHaveTextContent("Bus");
    expect(
      screen.getByRole("button", { name: "Open service controls for Bus 1" }),
    ).toHaveTextContent("Bus 1");
    expect(screen.getByTestId("vehicle-load")).toHaveTextContent("4 / 30");
    expect(screen.getByTestId("vehicle-destination")).toHaveTextContent(
      "Stop B",
    );
  });

  it("shows metro display", () => {
    renderPanel(
      vehicleInspector({
        vehicleLabel: "Metro",
        lineId: "metro-001",
        lineName: "Metro 1",
        destinationLabel: "Station B",
      }),
    );

    expect(screen.getByTestId("vehicle-panel")).toHaveTextContent("Metro");
    expect(screen.getByTestId("vehicle-destination")).toHaveTextContent(
      "Station B",
    );
  });

  it("shows an em dash for an unavailable destination", () => {
    renderPanel(vehicleInspector({ destinationLabel: "—" }));

    expect(screen.getByTestId("vehicle-destination")).toHaveTextContent("—");
  });

  it("opens Lines via the line chip", async () => {
    const onOpenServiceControls = vi.fn();
    renderPanel(vehicleInspector(), { onOpenServiceControls });

    await fireEvent.click(
      screen.getByRole("button", { name: "Open service controls for Bus 1" }),
    );

    expect(onOpenServiceControls).toHaveBeenCalledTimes(1);
    expect(onOpenServiceControls).toHaveBeenCalledWith("route-001");
  });
});

describe("InspectPanel visibility and placement", () => {
  it("shows and positions the card once stage and card dimensions are measured", () => {
    const offsetWidthSpy = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(240);
    const offsetHeightSpy = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(160);
    try {
      render(InspectPanel, {
        props: {
          inspector: buildingInspector(),
          selectedId: "7,7",
          map: { width: 28, height: 18 },
          camera: null,
          stageWidth: 1000,
          stageHeight: 800,
          onAssignRouteToPlatform: vi.fn(),
          onOpenServiceControls: vi.fn(),
          onClose: vi.fn(),
        },
      });

      const card = screen.getByTestId("panel-inspect");
      expect(card).toBeVisible();
      expect(card).not.toHaveClass("inspection-card--hidden");
      expect(card.style.left).not.toBe("");
      expect(card.style.top).not.toBe("");
    } finally {
      offsetWidthSpy.mockRestore();
      offsetHeightSpy.mockRestore();
    }
  });

  it("keeps scrolling on an inner region so the card itself never clips the arrow", () => {
    renderPanel(transitInspector());
    const card = screen.getByTestId("panel-inspect");
    const scrollRegion = card.querySelector(".inspection-scroll");
    expect(scrollRegion).not.toBeNull();
    // All card content — header, queue bar and sections — lives inside the
    // scroll region; the non-scrolling card carries only the placement and
    // the arrow pseudo-element outside its edge.
    expect(scrollRegion).toContainElement(screen.getByTestId("inspect-title"));
    expect(scrollRegion).toContainElement(
      screen.getByTestId("inspect-queue-bar"),
    );
    expect(scrollRegion).toContainElement(screen.getByTestId("platform-panel"));
  });

  it("keeps the card right of the board inset and uses the inset transform", () => {
    const offsetWidthSpy = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(240);
    const offsetHeightSpy = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(160);
    try {
      render(InspectPanel, {
        props: {
          inspector: buildingInspector(),
          selectedId: "4,4",
          map: { width: 28, height: 18 },
          camera: null,
          stageWidth: 1000,
          stageHeight: 800,
          leftInset: 332,
          onAssignRouteToPlatform: vi.fn(),
          onOpenServiceControls: vi.fn(),
          onClose: vi.fn(),
        },
      });

      const card = screen.getByTestId("panel-inspect");
      expect(card).not.toHaveClass("inspection-card--hidden");
      expect(parseFloat(card.style.left)).toBeGreaterThanOrEqual(332);
    } finally {
      offsetWidthSpy.mockRestore();
      offsetHeightSpy.mockRestore();
    }
  });

  it("inspects a tile below the goals card and keeps its card clear of the inset", () => {
    const offsetWidthSpy = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(240);
    const offsetHeightSpy = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(160);
    const goalsCard = { left: 16, top: 84, width: 300, height: 220 };
    try {
      const view = render(InspectPanel, {
        props: {
          inspector: buildingInspector(),
          selectedId: "0,8",
          map: { width: 28, height: 18 },
          camera: { zoom: 2, center: { x: 12, y: 9 } },
          stageWidth: 1000,
          stageHeight: 800,
          leftInset: 332,
          occluder: goalsCard,
          onAssignRouteToPlatform: vi.fn(),
          onOpenServiceControls: vi.fn(),
          onClose: vi.fn(),
        },
      });
      const card = screen.getByTestId("panel-inspect");
      expect(card).not.toHaveClass("inspection-card--hidden");
      expect(parseFloat(card.style.left)).toBeGreaterThanOrEqual(332);

      // A tile inside the real card box is still hidden.
      view.unmount();
      render(InspectPanel, {
        props: {
          inspector: buildingInspector(),
          selectedId: "0,3",
          map: { width: 28, height: 18 },
          camera: { zoom: 2, center: { x: 12, y: 9 } },
          stageWidth: 1000,
          stageHeight: 800,
          leftInset: 332,
          occluder: goalsCard,
          onAssignRouteToPlatform: vi.fn(),
          onOpenServiceControls: vi.fn(),
          onClose: vi.fn(),
        },
      });
      expect(screen.getByTestId("panel-inspect")).toHaveClass(
        "inspection-card--hidden",
      );
    } finally {
      offsetWidthSpy.mockRestore();
      offsetHeightSpy.mockRestore();
    }
  });

  it("stays hidden when card dimensions are not measured yet", () => {
    render(InspectPanel, {
      props: {
        inspector: buildingInspector(),
        selectedId: "7,7",
        map: { width: 28, height: 18 },
        camera: null,
        stageWidth: 1000,
        stageHeight: 800,
        onAssignRouteToPlatform: vi.fn(),
        onOpenServiceControls: vi.fn(),
        onClose: vi.fn(),
      },
    });

    const card = screen.getByTestId("panel-inspect");
    expect(card).toHaveClass("inspection-card--hidden");
    expect(card.style.left).toBe("");
    expect(card.style.top).toBe("");
  });
});
