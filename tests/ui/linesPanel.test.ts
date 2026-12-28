import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import LinesPanel from "../../src/components/hud/panels/LinesPanel.svelte";
import type { BuildingType, Tool } from "../../src/domain/types";
import type {
  RouteEditorView,
  ShellRouteListItem,
  ShellRouteListState,
  ShellServiceState,
} from "../../src/runtime/types";
import { formatQuote } from "../../src/runtime/runtimeSelectors";
import { ROUTE_COLOR_PALETTE } from "../../src/ui/routePalette";
import { createTestServiceMetrics } from "../helpers/gameState";
import { createDraftView } from "../helpers/routeEditor";

function callbacks() {
  return {
    onSetTool: vi.fn(),
    onSelectWaypoint: vi.fn(),
    onRemove: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onMove: vi.fn(),
    onReverse: vi.fn(),
    onPattern: vi.fn(),
    onRenameRoute: vi.fn(),
    onRecolorRoute: vi.fn(),
    onToggleRouteActive: vi.fn(),
    onDeleteRoute: vi.fn(),
    onFocusRouteFailure: vi.fn(),
    onEditRoute: vi.fn(),
    onSelectRoute: vi.fn(),
    onFocusWaitLocation: vi.fn(),
    onSetServiceTargetHeadway: vi.fn(),
    onDeployInitialFleet: vi.fn(),
    onAddServiceVehicle: vi.fn(() => Promise.resolve()),
    onRetireServiceVehicle: vi.fn(() => Promise.resolve()),
  };
}

function routeFixtures(): ShellRouteListState {
  return [
    {
      id: "route-bus-001",
      name: "Harbour Bus",
      color: ROUTE_COLOR_PALETTE[0],
      mode: "bus",
      pattern: "loop",
      stopCount: 3,
      active: true,
      selected: false,
      status: { primary: "running", pausedAfterRepair: false },
      service: withLabels({
        shortfall: null,
        targetHeadwaySeconds: null,
        ...createTestServiceMetrics(),
        roundTripSeconds: null,
      }),
      waitLocations: [],
      failures: [],
    },
    {
      id: "line-metro-001",
      name: "North Metro",
      color: ROUTE_COLOR_PALETTE[1],
      mode: "metro",
      pattern: "shuttle",
      stopCount: 5,
      active: false,
      selected: false,
      status: { primary: "broken", pausedAfterRepair: true },
      service: withLabels({
        shortfall: null,
        targetHeadwaySeconds: null,
        ...createTestServiceMetrics(),
        roundTripSeconds: null,
      }),
      waitLocations: [],
      failures: [
        {
          legIndex: 1,
          fromWaypointId: "station-001",
          toWaypointId: "station-002",
          fromLabel: "North Station",
          toLabel: "Harbour Station",
          reason: "missingNode",
          missingNodeKind: "station",
          legKind: "service",
          isLoopClosing: false,
          guidance: "Restore the missing station at its former location.",
        },
      ],
    },
  ];
}

function serviceValue(scope: HTMLElement, label: string): string | null {
  const row = [...scope.querySelectorAll(".route-service-row")].find(
    (candidate) =>
      candidate.querySelector(".route-service-label")?.textContent === label,
  );
  return row?.querySelector(".route-service-value")?.textContent ?? null;
}

/** Completes a Standard service fixture with the presentation labels the
 *  shell projection derives (Creative cards carry `null` labels; the focused
 *  Creative test below writes them explicitly). */
function withLabels(
  service: Omit<
    ShellServiceState,
    | "nextVehicleCostLabel"
    | "dailyOperatingCostLabel"
    | "estimatedDeploymentCostLabel"
    | "estimatedDailyOperatingCostLabel"
    | "retireRefundLabel"
  >,
): ShellServiceState {
  return {
    ...service,
    nextVehicleCostLabel:
      service.nextVehicleCost === null
        ? null
        : formatQuote("standard", service.nextVehicleCost),
    dailyOperatingCostLabel: `${formatQuote("standard", service.dailyOperatingCost)}/day`,
    estimatedDeploymentCostLabel:
      service.estimatedDeploymentCost === null
        ? "—"
        : formatQuote("standard", service.estimatedDeploymentCost),
    estimatedDailyOperatingCostLabel:
      service.estimatedDailyOperatingCost === null
        ? null
        : formatQuote("standard", service.estimatedDailyOperatingCost),
    retireRefundLabel: "no refund",
  };
}

function panelProps(
  overrides: Partial<{
    activeTool: Tool;
    selectedBuilding: BuildingType | null;
    routeDraft: RouteEditorView | null;
    routes: ShellRouteListState;
    busy: boolean;
    pendingServiceActions: Record<string, boolean>;
  }> = {},
) {
  return {
    activeTool: "inspect" as Tool,
    selectedBuilding: null,
    routeDraft: null,
    routes: routeFixtures(),
    busy: false,
    pendingServiceActions: {},
    ...callbacks(),
    ...overrides,
  };
}

describe("LinesPanel line workspace", () => {
  it("offers new line actions and shows both modes with status controls", async () => {
    const props = panelProps();
    render(LinesPanel, { props });

    expect(screen.getByRole("button", { name: "New bus line" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "New metro line" }),
    ).toBeVisible();
    expect(screen.getByTestId("lines-count")).toHaveTextContent("2 lines");
    expect(screen.getByTestId("route-name-route-bus-001")).toHaveTextContent(
      "Harbour Bus",
    );
    expect(screen.getAllByText("Harbour Bus")).toHaveLength(1);
    // The mode icon is decorative inside the chip; pattern and stop count
    // read as one compact meta line in the card head.
    expect(document.querySelectorAll(".route-mode-icon")).toHaveLength(2);
    expect(screen.getByTestId("route-meta-route-bus-001")).toHaveTextContent(
      "Loop · 3 stops",
    );
    expect(screen.getByTestId("route-status-route-bus-001")).toHaveTextContent(
      "Running",
    );
    expect(screen.getByTestId("route-name-line-metro-001")).toHaveTextContent(
      "North Metro",
    );
    expect(screen.getByTestId("route-meta-line-metro-001")).toHaveTextContent(
      "Shuttle · 5 stations",
    );
    expect(screen.getByTestId("route-status-line-metro-001")).toHaveTextContent(
      "Broken",
    );
    expect(screen.getByText("Paused after repair")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Pause Harbour Bus" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Resume North Metro" }),
    ).toBeVisible();
    // Each card's palette sits behind its own closed disclosure; one card's
    // palette is open at a time, so each toggle exposes exactly one group.
    await fireEvent.click(
      screen.getByRole("button", { name: "Recolor Harbour Bus" }),
    );
    expect(screen.getAllByRole("group", { name: "Route color" })).toHaveLength(
      1,
    );
    await fireEvent.click(
      screen.getByRole("button", { name: "Recolor North Metro" }),
    );
    expect(screen.getAllByRole("group", { name: "Route color" })).toHaveLength(
      1,
    );
    expect(
      screen.queryByTestId(
        `route-color-route-bus-001-${ROUTE_COLOR_PALETTE[1]}`,
      ),
    ).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Focus North Station to Harbour Station",
      }),
    ).toBeVisible();
    expect(
      screen.getAllByRole("button", { name: /Delete route/ }),
    ).toHaveLength(2);

    await fireEvent.click(screen.getByRole("button", { name: "New bus line" }));
    expect(props.onSetTool).toHaveBeenCalledWith("busRoute");
    await fireEvent.click(
      screen.getByRole("button", { name: "New metro line" }),
    );
    expect(props.onSetTool).toHaveBeenCalledWith("metroLine");
  });

  it("shows the line icon and one actionable sentence before any line exists", () => {
    render(LinesPanel, { props: panelProps({ routes: [] }) });

    expect(screen.queryByTestId("lines-count")).toBeNull();
    const empty = screen.getByTestId("lines-empty");
    expect(empty.querySelector("svg")).not.toBeNull();
    expect(screen.getByText("No lines yet")).toBeVisible();
    expect(
      screen.getByText(
        "Place two bus stops on a road, then start a bus line and click them in order.",
      ),
    ).toBeVisible();
  });

  it("keeps the select button and rename pencil as distinct sibling controls on the chip", () => {
    render(LinesPanel, { props: panelProps() });

    const select = screen.getByRole("button", { name: "Select Harbour Bus" });
    const pencil = screen.getByRole("button", { name: "Rename Harbour Bus" });
    expect(select.tagName).toBe("BUTTON");
    expect(pencil.tagName).toBe("BUTTON");
    expect(select.parentElement).toBe(pencil.parentElement);
    expect(pencil.contains(select)).toBe(false);
    expect(select.contains(pencil)).toBe(false);
  });

  it("carries the full name on the chip's title and selection state for a long line name", () => {
    const longName =
      "Harbour Loop with a very long descriptive line name for overflow";
    const routes = routeFixtures();
    routes[0] = { ...routes[0], name: longName, selected: true };
    render(LinesPanel, { props: panelProps({ routes }) });

    const select = screen.getByRole("button", { name: `Select ${longName}` });
    expect(select).toHaveAttribute("title", longName);
    expect(select).toHaveAttribute("aria-pressed", "true");
    expect(select).toHaveTextContent(longName);
    const chip = select.closest(".route-name-chip");
    expect(chip).not.toBeNull();
    expect(chip).toHaveClass("route-name-chip--selected");
  });

  it("selects a route from the name chip without opening the editor", async () => {
    const routes = routeFixtures();
    routes[0].selected = true;
    const props = panelProps({ routes });
    render(LinesPanel, { props });

    const select = screen.getByRole("button", { name: "Select Harbour Bus" });
    expect(select.closest(".route-name-chip")).toHaveClass(
      "route-name-chip--selected",
    );
    expect(select).toHaveAttribute("aria-pressed", "true");

    await fireEvent.click(select);
    expect(props.onSelectRoute).toHaveBeenCalledTimes(1);
    expect(props.onSelectRoute).toHaveBeenCalledWith("route-bus-001");
    expect(props.onEditRoute).not.toHaveBeenCalled();
  });

  it("clears an armed delete when the line's name chip is selected", async () => {
    const props = panelProps();
    render(LinesPanel, { props });
    const del = screen.getByTestId("route-delete-route-bus-001");

    await fireEvent.click(del);
    expect(del).toHaveClass("route-delete--armed");
    await fireEvent.click(
      screen.getByRole("button", { name: "Select Harbour Bus" }),
    );
    expect(del).not.toHaveClass("route-delete--armed");
    expect(props.onDeleteRoute).not.toHaveBeenCalled();
  });

  it("offers an explicit Edit route action that launches route editing", async () => {
    const props = panelProps();
    render(LinesPanel, { props });

    await fireEvent.click(
      screen.getByRole("button", { name: "Edit route Harbour Bus" }),
    );
    expect(props.onEditRoute).toHaveBeenCalledTimes(1);
    expect(props.onEditRoute).toHaveBeenCalledWith("route-bus-001");
    expect(props.onSelectRoute).not.toHaveBeenCalled();
  });

  it("feeds the draft's own route colour into the route rail regardless of list selection", () => {
    const routes = routeFixtures();
    routes[1].selected = true;
    render(LinesPanel, {
      props: panelProps({
        routeDraft: createDraftView({
          source: "edit",
          title: "Edit Harbour Bus",
          name: "Harbour Bus",
          color: routes[0].color,
          initialFleet: null,
        }),
        routes,
      }),
    });

    const rail = screen
      .getByTestId("route-draft")
      .querySelector(".route-waypoints");
    expect(rail).not.toBeNull();
    expect(rail!.getAttribute("style")).toContain(
      `--route-color: ${routes[0].color}`,
    );
  });

  it("highlights the selected service card's real fleet, target and daily cost and scrolls to it once per selection change", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      selected: true,
      service: withLabels({
        shortfall: null,
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          assignedFleet: 2,
          requiredFleet: 3,
          dailyOperatingCost: 800,
          nominalHeadwaySeconds: 348,
        }),
      }),
    };
    const { rerender } = render(LinesPanel, { props: panelProps({ routes }) });

    const card = screen.getByTestId("route-item-route-bus-001");
    expect(card).toHaveClass("route-item--selected");
    expect(
      within(card).getByRole("button", { name: "Select Harbour Bus" }),
    ).toHaveAttribute("aria-pressed", "true");
    const service = within(card).getByTestId("route-service-route-bus-001");
    expect(serviceValue(service, "Every")).toBe("6 h 58 min");
    expect(
      within(card).getByTestId("route-headway-route-bus-001"),
    ).toHaveTextContent("7 h 12 min");
    expect(serviceValue(service, "Fleet")).toBe("2 buses");
    expect(service.querySelector(".route-fleet-cost")).toHaveTextContent(
      "$800/day",
    );

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.instances[0]).toBe(card);

    // A tick republishes the list; an unchanged selection must not scroll again.
    await rerender(
      panelProps({
        routes: routes.map((route) => ({
          ...route,
          service: withLabels({
            ...route.service,
            dailyOperatingCost: route.service.dailyOperatingCost + 100,
          }),
        })),
      }),
    );
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    // A real selection change scrolls the newly selected card into view.
    await rerender(
      panelProps({
        routes: routes.map((route) => ({
          ...route,
          selected: route.id === "line-metro-001",
        })),
      }),
    );
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
    expect(scrollIntoView.mock.instances[1]).toBe(
      screen.getByTestId("route-item-line-metro-001"),
    );

    scrollIntoView.mockRestore();
  });

  it("scrolls the newly selected card when the route draft closes", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const { rerender } = render(LinesPanel, {
      props: panelProps({ routeDraft: createDraftView() }),
    });
    expect(scrollIntoView).not.toHaveBeenCalled();

    const routes = routeFixtures();
    routes[0].selected = true;
    await rerender(panelProps({ routes }));

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByTestId("route-item-route-bus-001"),
    );

    scrollIntoView.mockRestore();
  });

  it("scrolls a route selected during editing when its card returns after save", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const draft = createDraftView({
      source: "edit",
      title: "Edit Harbour Bus",
      name: "Harbour Bus",
      initialFleet: null,
    });
    const { rerender } = render(LinesPanel, {
      props: panelProps({ routeDraft: draft }),
    });

    // startRouteEdit selects the edited line while the editor replaces the
    // list, so there is no card to scroll to yet.
    const routes = routeFixtures();
    routes[0].selected = true;
    await rerender(panelProps({ routeDraft: draft, routes }));
    expect(scrollIntoView).not.toHaveBeenCalled();

    // Saving the edit restores the list with the same selected ID; the
    // pending selection must still scroll now that the card exists.
    await rerender(panelProps({ routeDraft: null, routes }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByTestId("route-item-route-bus-001"),
    );

    scrollIntoView.mockRestore();
  });

  it("scrolls the selected card again when editing closes over the same selection", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const routes = routeFixtures();
    routes[0].selected = true;
    const { rerender } = render(LinesPanel, { props: panelProps({ routes }) });

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByTestId("route-item-route-bus-001"),
    );

    // The editor replaces the list while the selection stays put. If the
    // panel scroller clamps while the shorter editor is up, the card must
    // scroll back into view once the list returns.
    const draft = createDraftView({
      source: "edit",
      title: "Edit Harbour Bus",
      name: "Harbour Bus",
      initialFleet: null,
    });
    await rerender(panelProps({ routeDraft: draft, routes }));
    await rerender(panelProps({ routes }));

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
    expect(scrollIntoView.mock.instances[1]).toBe(
      screen.getByTestId("route-item-route-bus-001"),
    );

    scrollIntoView.mockRestore();
  });

  it("shows actual fleet and daily cost on a selected zero-fleet card", () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      selected: true,
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        shortfall: null,
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 3,
          estimatedDeploymentCost: 150_000,
          dailyOperatingCost: 400,
          estimatedDailyOperatingCost: 1_200,
        }),
      }),
    };
    render(LinesPanel, { props: panelProps({ routes }) });

    const card = screen.getByTestId("route-item-route-bus-001");
    expect(card).toHaveClass("route-item--selected");
    expect(
      within(card).getByTestId("route-meta-route-bus-001"),
    ).toHaveTextContent("· 18 h round trip");
    const service = within(card).getByTestId("route-service-route-bus-001");
    expect(serviceValue(service, "Fleet")).toBe("0 buses");
    expect(service.querySelector(".route-fleet-cost")).toHaveTextContent(
      "$400/day",
    );
    // The undeployed card never implies live departures: the interval row
    // reads as not-yet-service even when a planning target exists.
    expect(serviceValue(service, "Every")).toBe("No service yet");
    // Deployment estimates and actions stay in the zero-fleet setup block.
    expect(serviceValue(service, "Recommended")).toBe("3 buses");
    expect(serviceValue(service, "Est. deploy cost")).toBe("$150,000");
    expect(serviceValue(service, "Est. daily cost")).toBe("$1,200");
    const deploy = within(service).getByRole("button", {
      name: "Deploy fleet",
    });
    expect(deploy).toBeVisible();
    // An affordable quote keeps the manual deploy dispatchable.
    expect(deploy).toBeEnabled();
  });

  it("renders the Creative no-fleet card as a control-only deploy row", () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      selected: true,
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: {
        shortfall: null,
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 3,
          estimatedDeploymentCost: 150_000,
          dailyOperatingCost: 400,
          estimatedDailyOperatingCost: 1_200,
          nextVehicleCost: 12_500,
        }),
        // Creative: every price/refund presentation label is null while the
        // numeric quotes above stay available for the disabled gates.
        nextVehicleCostLabel: null,
        dailyOperatingCostLabel: null,
        estimatedDeploymentCostLabel: null,
        estimatedDailyOperatingCostLabel: null,
        retireRefundLabel: null,
      },
    };
    render(LinesPanel, { props: panelProps({ routes }) });

    const card = screen.getByTestId("route-item-route-bus-001");
    const service = within(card).getByTestId("route-service-route-bus-001");
    // No price rows, values or daily-cost suffix render at all.
    expect(serviceValue(service, "Est. deploy cost")).toBeNull();
    expect(serviceValue(service, "Est. daily cost")).toBeNull();
    expect(service.querySelector(".route-fleet-cost")).toBeNull();
    expect(card.textContent).not.toContain("$");
    // The deploy row keeps its action and its described-by note.
    const deploy = within(service).getByRole("button", {
      name: "Deploy fleet",
    });
    expect(deploy).toBeEnabled();
    expect(deploy.getAttribute("aria-describedby")).toBe(
      "route-deploy-shortfall-route-bus-001",
    );
    expect(
      within(card).getByTestId("route-deploy-shortfall-route-bus-001"),
    ).toHaveTextContent("Ready to deploy.");
    // Creative never raises the money-shortfall card.
    expect(within(card).queryByTestId("shortfall-card")).toBeNull();
    // Fleet controls carry no currency in their accessible text, and the
    // numeric quote — not a label — keeps the add control enabled.
    const add = within(service).getByTestId("route-add-vehicle-route-bus-001");
    expect(add).toBeEnabled();
    expect(add).toHaveAttribute("title", "Add bus");
    expect(add.getAttribute("aria-label")).toBe("Add bus on Harbour Bus");
    const retire = within(service).getByTestId(
      "route-retire-vehicle-route-bus-001",
    );
    expect(retire).toHaveAttribute("title", "Retire bus");
    expect(retire.getAttribute("aria-label")).toBe("Retire bus on Harbour Bus");
  });

  it("disables an unaffordable Deploy inside the shared shortfall card", async () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      selected: true,
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 1,
          estimatedDeploymentCost: 150_000,
        }),
        shortfall: {
          vehicleCount: 1,
          vehicleNoun: "bus",
          totalLabel: "$150,000",
          balanceLabel: "$7,999",
        },
      }),
    };
    const props = panelProps({ routes });
    render(LinesPanel, { props });

    const card = screen.getByTestId("route-item-route-bus-001");
    const service = within(card).getByTestId("route-service-route-bus-001");
    const shortfallCard = within(card).getByTestId("shortfall-card");
    expect(
      within(shortfallCard).getByText("Not enough money for a bus"),
    ).toBeVisible();
    expect(shortfallCard).toHaveTextContent(
      "First bus $150,000 · you have $7,999",
    );
    // The card replaces the estimate row and the note paragraph; the card
    // body carries the Deploy button's described-by id instead.
    expect(serviceValue(service, "Est. deploy cost")).toBeNull();
    expect(
      within(card).queryByTestId("route-deploy-shortfall-route-bus-001"),
    ).toBeNull();
    const description = document.getElementById(
      "route-deploy-shortfall-route-bus-001",
    );
    expect(description).toHaveClass("shortfall-card-body");
    expect(description).toHaveTextContent(
      "First bus $150,000 · you have $7,999",
    );
    // The gated Deploy sits inside the card and cannot dispatch while the
    // Standard budget cannot cover the Rust quote.
    const deploy = within(shortfallCard).getByRole("button", {
      name: "Deploy fleet",
    });
    expect(deploy).toHaveAttribute(
      "aria-describedby",
      "route-deploy-shortfall-route-bus-001",
    );
    expect(deploy).toBeDisabled();
    await fireEvent.click(deploy);
    expect(props.onDeployInitialFleet).not.toHaveBeenCalled();

    await fireEvent.click(
      screen.getByTestId("route-headway-decrease-route-bus-001"),
    );
    expect(props.onSetServiceTargetHeadway).toHaveBeenCalledWith(
      "route-bus-001",
      300,
    );
    await fireEvent.click(
      screen.getByTestId("route-headway-increase-route-bus-001"),
    );
    expect(props.onSetServiceTargetHeadway).toHaveBeenLastCalledWith(
      "route-bus-001",
      600,
    );
  });

  it("quotes a one-train shortfall card with the whole-fleet price and balance", () => {
    const routes = routeFixtures();
    routes[1] = {
      ...routes[1],
      active: true,
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        targetHeadwaySeconds: 600,
        ...createTestServiceMetrics({
          roundTripSeconds: 1_200,
          requiredFleet: 1,
          estimatedDeploymentCost: 50_000,
        }),
        shortfall: {
          vehicleCount: 1,
          vehicleNoun: "train",
          totalLabel: "$50,000",
          balanceLabel: "$45,300",
        },
      }),
    };
    render(LinesPanel, { props: panelProps({ routes }) });

    const card = screen.getByTestId("route-item-line-metro-001");
    const shortfallCard = within(card).getByTestId("shortfall-card");
    expect(
      within(shortfallCard).getByText("Not enough money for a train"),
    ).toBeVisible();
    expect(shortfallCard).toHaveTextContent(
      "First train $50,000 · you have $45,300",
    );
    const deploy = within(shortfallCard).getByRole("button", {
      name: "Deploy fleet",
    });
    expect(deploy).toBeDisabled();
    expect(deploy).toHaveAttribute(
      "aria-describedby",
      "route-deploy-shortfall-line-metro-001",
    );
    expect(
      document.getElementById("route-deploy-shortfall-line-metro-001"),
    ).toHaveTextContent("First train $50,000 · you have $45,300");
  });

  it("quotes a three-train shortfall card with the whole-fleet total", () => {
    const routes = routeFixtures();
    routes[1] = {
      ...routes[1],
      active: true,
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        targetHeadwaySeconds: 600,
        ...createTestServiceMetrics({
          roundTripSeconds: 3_600,
          requiredFleet: 3,
          estimatedDeploymentCost: 150_000,
        }),
        shortfall: {
          vehicleCount: 3,
          vehicleNoun: "trains",
          totalLabel: "$150,000",
          balanceLabel: "$60,000",
        },
      }),
    };
    render(LinesPanel, { props: panelProps({ routes }) });

    const card = screen.getByTestId("route-item-line-metro-001");
    const shortfallCard = within(card).getByTestId("shortfall-card");
    expect(
      within(shortfallCard).getByText("Not enough money for 3 trains"),
    ).toBeVisible();
    expect(shortfallCard).toHaveTextContent(
      "3 trains $150,000 · you have $60,000",
    );
    expect(
      within(shortfallCard).getByRole("button", { name: "Deploy fleet" }),
    ).toBeDisabled();
  });

  it("keeps Deploy dispatchable in Creative when only the budget gate would block it", async () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 1,
          estimatedDeploymentCost: 150_000,
        }),
        // Creative never receives a shortfall line from the selector.
        shortfall: null,
      }),
    };
    const props = panelProps({ routes });
    render(LinesPanel, { props });

    // The note paragraph always renders so the Deploy button's
    // aria-describedby target exists in every state; affordable and
    // unblocked it truthfully reads as ready.
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).toHaveTextContent("Ready to deploy.");
    await fireEvent.click(screen.getByRole("button", { name: "Deploy fleet" }));
    expect(props.onDeployInitialFleet).toHaveBeenCalledWith("route-bus-001");
  });

  it("disables Deploy with a reason while the fleet estimate is unavailable", () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 3,
          estimatedDeploymentCost: null,
        }),
        shortfall: null,
      }),
    };
    render(LinesPanel, { props: panelProps({ routes }) });

    const deploy = screen.getByTestId("route-deploy-route-bus-001");
    expect(deploy).toBeDisabled();
    expect(deploy).toHaveTextContent("Deploy fleet");
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).toHaveTextContent(/target interval/i);
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).toHaveClass("route-deploy-shortfall--warning");
  });

  it("holds Deploy while persistence is busy", () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 1,
          estimatedDeploymentCost: 150_000,
        }),
        shortfall: null,
      }),
    };
    render(LinesPanel, { props: panelProps({ routes, busy: true }) });

    expect(screen.getByTestId("route-deploy-route-bus-001")).toBeDisabled();
    // A quoted, affordable Deploy held by persistence states a truthful generic reason.
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).toHaveTextContent("Another city action is already in progress.");
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).not.toHaveClass("route-deploy-shortfall--warning");
  });

  it("disables Deploy with a reason while the route's service action is pending", async () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 1,
          estimatedDeploymentCost: 150_000,
        }),
        shortfall: null,
      }),
    };
    const props = panelProps({
      routes,
      pendingServiceActions: { "route-bus-001": true },
    });
    render(LinesPanel, { props });

    const deploy = screen.getByTestId("route-deploy-route-bus-001");
    expect(deploy).toBeDisabled();
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).toHaveTextContent("Working…");
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).not.toHaveClass("route-deploy-shortfall--warning");
    await fireEvent.click(deploy);
    expect(props.onDeployInitialFleet).not.toHaveBeenCalled();
  });

  it("disables every card mutation while persistence is busy and forced clicks send nothing", async () => {
    const routes = routeFixtures();
    // The bus card carries every control's own gate passed (in-bounds target,
    // priced top-up, full deploy quote), so any disabled state below is the
    // busy gate, not the control's own rule.
    routes[0] = {
      ...routes[0],
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        shortfall: null,
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 3,
          estimatedDeploymentCost: 150_000,
          nextVehicleCost: 50_000,
        }),
        roundTripSeconds: null,
      }),
    };
    // The metro card carries the retire gate passed (fleet + Rust permission).
    routes[1] = {
      ...routes[1],
      active: true,
      status: { primary: "running", pausedAfterRepair: false },
      service: withLabels({
        shortfall: null,
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          assignedFleet: 2,
          requiredFleet: 2,
          nominalHeadwaySeconds: 300,
          nextVehicleCost: 50_000,
          canRetireVehicle: true,
        }),
        roundTripSeconds: null,
      }),
    };
    const props = panelProps({ routes, busy: true });
    render(LinesPanel, { props });

    for (const name of ["New bus line", "New metro line"]) {
      const create = screen.getByRole("button", { name });
      expect(create).toBeDisabled();
      await fireEvent.click(create);
    }

    // Non-mutating controls stay usable while the save drains: the Select
    // chip and the palette disclosure (opening it mutates nothing).
    expect(
      screen.getByRole("button", { name: "Select Harbour Bus" }),
    ).toBeEnabled();
    const edit = screen.getByRole("button", { name: "Edit route Harbour Bus" });
    expect(edit).toBeDisabled();
    await fireEvent.click(edit);
    const recolorToggle = screen.getByRole("button", {
      name: "Recolor Harbour Bus",
    });
    expect(recolorToggle).toBeEnabled();
    await fireEvent.click(recolorToggle);

    const mutationTestIds = [
      "route-headway-decrease-route-bus-001",
      "route-headway-increase-route-bus-001",
      "route-add-vehicle-route-bus-001",
      "route-toggle-route-bus-001",
      "route-delete-route-bus-001",
      `route-color-route-bus-001-${ROUTE_COLOR_PALETTE[1]}`,
      "route-deploy-route-bus-001",
      "route-retire-vehicle-line-metro-001",
    ];
    for (const testId of mutationTestIds) {
      expect(screen.getByTestId(testId), testId).toBeDisabled();
      // jsdom/fireEvent can dispatch clicks at disabled buttons, so each
      // handler must also refuse to fire.
      await fireEvent.click(screen.getByTestId(testId));
    }
    expect(props.onSetTool).not.toHaveBeenCalled();
    expect(props.onEditRoute).not.toHaveBeenCalled();
    expect(props.onSetServiceTargetHeadway).not.toHaveBeenCalled();
    expect(props.onAddServiceVehicle).not.toHaveBeenCalled();
    expect(props.onToggleRouteActive).not.toHaveBeenCalled();
    expect(props.onDeleteRoute).not.toHaveBeenCalled();
    expect(props.onRecolorRoute).not.toHaveBeenCalled();
    expect(props.onDeployInitialFleet).not.toHaveBeenCalled();
    expect(props.onRetireServiceVehicle).not.toHaveBeenCalled();
    // The delete handler refused the forced click: confirmation did not arm
    // (a single unguarded click would only arm it).
    expect(screen.getByTestId("route-delete-route-bus-001")).toHaveAttribute(
      "aria-label",
      "Delete route Harbour Bus",
    );
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).toHaveTextContent("Another city action is already in progress.");
  });

  it("keeps the palette behind a closed Recolor disclosure that opens and closes", async () => {
    render(LinesPanel, { props: panelProps() });

    // Closed by default: no swatch controls anywhere on the card.
    expect(
      screen.queryByTestId(
        `route-color-route-bus-001-${ROUTE_COLOR_PALETTE[1]}`,
      ),
    ).toBeNull();

    const toggle = screen.getByRole("button", { name: "Recolor Harbour Bus" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute(
      "aria-controls",
      "route-palette-route-bus-001",
    );
    await fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByTestId(`route-color-route-bus-001-${ROUTE_COLOR_PALETTE[1]}`),
    ).toBeVisible();

    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByTestId(
        `route-color-route-bus-001-${ROUTE_COLOR_PALETTE[1]}`,
      ),
    ).toBeNull();
  });

  it("commits a palette recolor from the opened disclosure", async () => {
    const props = panelProps();
    render(LinesPanel, { props });

    await fireEvent.click(
      screen.getByRole("button", { name: "Recolor Harbour Bus" }),
    );
    await fireEvent.click(
      screen.getByTestId(`route-color-route-bus-001-${ROUTE_COLOR_PALETTE[1]}`),
    );

    expect(props.onRecolorRoute).toHaveBeenCalledWith(
      "route-bus-001",
      ROUTE_COLOR_PALETTE[1],
    );
    expect(
      screen.getByRole("button", { name: "Recolor Harbour Bus" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByTestId(
        `route-color-route-bus-001-${ROUTE_COLOR_PALETTE[1]}`,
      ),
    ).toBeNull();
  });

  it("offers a disabled Deploy with a reason when a noFleet card has no target yet", async () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        shortfall: null,
        targetHeadwaySeconds: null,
        ...createTestServiceMetrics(),
        roundTripSeconds: null,
      }),
    };
    const props = panelProps({ routes });
    render(LinesPanel, { props });

    const deploy = screen.getByTestId("route-deploy-route-bus-001");
    expect(deploy).toBeDisabled();
    expect(deploy).toHaveTextContent("Deploy fleet");
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).toHaveTextContent("No estimate yet. Set a target interval.");
    await fireEvent.click(deploy);
    expect(props.onDeployInitialFleet).not.toHaveBeenCalled();
  });

  it("shows a ready deploy note when the budget covers the estimate", () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      selected: true,
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 1,
          estimatedDeploymentCost: 150_000,
        }),
        shortfall: null,
      }),
    };
    render(LinesPanel, { props: panelProps({ routes }) });

    // No shortfall text — the always-rendered note truthfully reads as
    // ready so the gated Deploy always has its describedby target.
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).toHaveTextContent("Ready to deploy.");
    expect(
      screen.getByTestId("route-deploy-shortfall-route-bus-001"),
    ).not.toHaveClass("route-deploy-shortfall--warning");
  });

  it("keeps the dock body free of a duplicate Lines heading while drafting", () => {
    render(LinesPanel, {
      props: panelProps({ routeDraft: createDraftView() }),
    });

    expect(screen.queryByRole("heading", { name: "Lines" })).toBeNull();
    expect(screen.getByTestId("route-draft")).toBeVisible();
  });

  it("commits a route rename once when Enter is followed by blur", async () => {
    const props = panelProps();
    render(LinesPanel, { props });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Bus" }),
    );
    const input = screen.getByTestId("route-name-route-bus-001");
    await fireEvent.input(input, { target: { value: "Harbour Express" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.blur(input);

    expect(props.onRenameRoute).toHaveBeenCalledTimes(1);
    expect(props.onRenameRoute).toHaveBeenCalledWith(
      "route-bus-001",
      "Harbour Express",
    );
  });

  it("disables the route name editor while persistence is busy", async () => {
    const props = panelProps({ busy: true });
    render(LinesPanel, { props });

    const pencil = screen.getByRole("button", { name: "Rename Harbour Bus" });
    expect(pencil).toBeDisabled();
    await fireEvent.click(pencil);

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(props.onRenameRoute).not.toHaveBeenCalled();
  });

  it("restores the canonical name and contains Escape in the route editor", async () => {
    const props = panelProps();
    render(LinesPanel, { props });

    await fireEvent.click(
      screen.getByRole("button", { name: "Rename Harbour Bus" }),
    );
    const input = screen.getByTestId("route-name-route-bus-001");
    const parentEscape = vi.fn();
    window.addEventListener("keydown", parentEscape);

    await fireEvent.input(input, { target: { value: "Unsaved name" } });
    await fireEvent.keyDown(input, { key: "Escape" });

    expect(props.onRenameRoute).not.toHaveBeenCalled();
    expect(parentEscape).not.toHaveBeenCalled();
    expect(screen.getByTestId("route-name-route-bus-001")).toHaveTextContent(
      "Harbour Bus",
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    window.removeEventListener("keydown", parentEscape);
  });

  it("requires two Delete clicks before removing a route", async () => {
    const props = panelProps();
    render(LinesPanel, { props });
    const del = screen.getByTestId("route-delete-route-bus-001");

    await fireEvent.click(del);
    expect(del).toHaveClass("route-delete--armed");
    expect(props.onDeleteRoute).not.toHaveBeenCalled();
    await fireEvent.click(del);
    expect(props.onDeleteRoute).toHaveBeenCalledTimes(1);
    expect(props.onDeleteRoute).toHaveBeenCalledWith("route-bus-001");
  });

  it("keeps the draft editor in the dock body without the list or a visible gate sentence", () => {
    render(LinesPanel, {
      props: panelProps({ routeDraft: createDraftView() }),
    });

    // The blocked-command hint lives in the stage's live region, not in the
    // panel body; the sr-only shelf gate owns the disabled-description role.
    expect(screen.queryByTestId("route-draft-panel-gate")).toBeNull();
    expect(screen.queryByText(/before changing commands/i)).toBeNull();
    expect(screen.getByTestId("route-draft")).toBeVisible();
    expect(screen.queryByRole("button", { name: "New bus line" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New metro line" })).toBeNull();
    expect(screen.queryByTestId("lines-list")).toBeNull();
    expect(screen.queryByText("Harbour Bus")).toBeNull();
  });

  it("shows the pre-deployment bus service block and dispatches target/fleet actions", async () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-001",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "noFleet", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              requiredFleet: 3,
              estimatedDeploymentCost: 150_000,
              estimatedDailyOperatingCost: 1_200,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    expect(screen.getByText("No fleet")).toBeVisible();
    const service = screen.getByTestId("route-service-route-bus-001");
    expect(service).toHaveTextContent("Target");
    expect(serviceValue(service, "Every")).toBe("No service yet");
    expect(service).toHaveTextContent("Recommended");
    expect(service).toHaveTextContent("3 buses");
    expect(service).toHaveTextContent("Est. daily cost");
    expect(service).toHaveTextContent("$1,200");
    // Zero-fleet setup still reports the actual fleet and daily cost.
    expect(serviceValue(service, "Fleet")).toBe("0 buses");
    expect(service.querySelector(".route-fleet-cost")).toHaveTextContent(
      "$0/day",
    );
    // The off-ladder persisted target renders its converted duration and
    // steps to the nearest presets; Rust validates and authorizes each set.
    const targetValue = screen.getByTestId("route-headway-route-bus-001");
    expect(targetValue).toHaveTextContent("7 h 12 min");
    const decrease = screen.getByTestId("route-headway-decrease-route-bus-001");
    const increase = screen.getByTestId("route-headway-increase-route-bus-001");
    expect(decrease).toBeEnabled();
    expect(increase).toBeEnabled();
    expect(screen.getByRole("button", { name: "Deploy fleet" })).toBeVisible();

    await fireEvent.click(decrease);
    expect(props.onSetServiceTargetHeadway).toHaveBeenCalledTimes(1);
    expect(props.onSetServiceTargetHeadway).toHaveBeenCalledWith(
      "route-bus-001",
      300,
    );

    await fireEvent.click(increase);
    expect(props.onSetServiceTargetHeadway).toHaveBeenCalledTimes(2);
    expect(props.onSetServiceTargetHeadway).toHaveBeenLastCalledWith(
      "route-bus-001",
      600,
    );

    await fireEvent.click(screen.getByRole("button", { name: "Deploy fleet" }));
    expect(props.onDeployInitialFleet).toHaveBeenCalledTimes(1);
    expect(props.onDeployInitialFleet).toHaveBeenCalledWith("route-bus-001");
  });

  it("reuses setup controls for a Metro row with quoted Rust deployment estimate", async () => {
    const props = panelProps({
      routes: [
        {
          id: "line-metro-setup",
          name: "North Metro",
          color: ROUTE_COLOR_PALETTE[1],
          mode: "metro",
          pattern: "shuttle",
          stopCount: 5,
          active: true,
          selected: false,
          status: { primary: "noFleet", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 300,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              requiredFleet: 2,
              estimatedDeploymentCost: 240_000,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const service = screen.getByTestId("route-service-line-metro-setup");
    expect(screen.getByText("No fleet")).toBeVisible();
    expect(service).toHaveTextContent("Target");
    expect(serviceValue(service, "Every")).toBe("No service yet");
    expect(service).toHaveTextContent("Recommended");
    expect(service).toHaveTextContent("2 trains");
    expect(service).toHaveTextContent("Est. deploy cost");
    expect(screen.getByRole("button", { name: "Deploy fleet" })).toBeVisible();

    // The on-ladder 300 sim s target (5 game hours) steps down to 200.
    await fireEvent.click(
      screen.getByTestId("route-headway-decrease-line-metro-setup"),
    );
    expect(props.onSetServiceTargetHeadway).toHaveBeenCalledWith(
      "line-metro-setup",
      200,
    );
    await fireEvent.click(screen.getByRole("button", { name: "Deploy fleet" }));
    expect(props.onDeployInitialFleet).toHaveBeenCalledWith("line-metro-setup");
  });

  it("shows setup controls for paused or broken zero-fleet bus routes without Deploy", () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-paused",
          name: "Paused Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: false,
          selected: false,
          status: { primary: "paused", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              requiredFleet: 3,
              waitingAtRiskCount: 1,
              longestWaitSeconds: 150,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
        {
          id: "route-bus-broken",
          name: "Broken Bus",
          color: ROUTE_COLOR_PALETTE[1],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "broken", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              requiredFleet: 3,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    for (const routeId of ["route-bus-paused", "route-bus-broken"]) {
      const service = screen.getByTestId(`route-service-${routeId}`);
      expect(service).toHaveTextContent("Target");
      expect(service).toHaveTextContent("Recommended");
      expect(screen.queryByTestId(`route-deploy-${routeId}`)).toBeNull();
    }
    // The status pill and the paused card's interval row both read "Paused";
    // a broken card's interval is an em dash, not an implied departure.
    expect(screen.getAllByText("Paused")).toHaveLength(2);
    expect(screen.getByText("Broken")).toBeVisible();
    expect(screen.queryByTestId("route-health-route-bus-paused")).toBeNull();
  });

  it("shows Rust-projected zero daily cost for paused or broken deployed lines", () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-paused-deployed",
          name: "Paused Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: false,
          selected: false,
          status: { primary: "paused", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 1,
              requiredFleet: 3,
              nominalHeadwaySeconds: 900,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
        {
          id: "route-bus-broken-deployed",
          name: "Broken Bus",
          color: ROUTE_COLOR_PALETTE[1],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "broken", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 1,
              requiredFleet: 3,
              nominalHeadwaySeconds: 900,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    for (const routeId of [
      "route-bus-paused-deployed",
      "route-bus-broken-deployed",
    ]) {
      const service = screen.getByTestId(`route-service-${routeId}`);
      expect(service.querySelector(".route-fleet-cost")).toHaveTextContent(
        "$0/day",
      );
      expect(service).not.toHaveTextContent("Est. daily cost");
    }
  });

  it("keeps the service interval unavailable for a broken route instead of its target", () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-001",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "broken", pausedAfterRepair: false },
          // Rust withholds service metrics while no cycle is derivable; the
          // card mirrors that projection. The target stays in its editor.
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            roundTripSeconds: null,
            assignedFleet: 1,
            requiredFleet: null,
            estimatedDeploymentCost: null,
            dailyOperatingCost: 0,
            estimatedDailyOperatingCost: null,
            nextVehicleCost: null,
            nominalHeadwaySeconds: null,
            riderWaitSeconds: null,
            waitingAtRiskCount: 0,
            longestWaitSeconds: null,
            canRetireVehicle: false,
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const service = screen.getByTestId("route-service-route-bus-001");
    expect(serviceValue(service, "Every")).toBe("—");
  });

  it("shows the live interval, one target editor, and Fleet stepper after deployment", async () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-002",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 4,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 2,
              requiredFleet: 3,
              dailyOperatingCost: 800,
              nominalHeadwaySeconds: 348,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
        {
          id: "line-metro-001",
          name: "North Metro",
          color: ROUTE_COLOR_PALETTE[1],
          mode: "metro",
          pattern: "shuttle",
          stopCount: 5,
          active: false,
          selected: false,
          status: { primary: "broken", pausedAfterRepair: true },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 2,
              requiredFleet: 2,
              nominalHeadwaySeconds: 300,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const service = screen.getByTestId("route-service-route-bus-002");
    expect(serviceValue(service, "Every")).toBe("6 h 58 min");
    expect(serviceValue(service, "Fleet")).toBe("2 buses");
    expect(serviceValue(service, "Recommended")).toBe("3 buses");
    expect(service.querySelector(".route-fleet-cost")).toHaveTextContent(
      "$800/day",
    );
    expect(service.textContent).not.toContain("required");
    expect(service.textContent).not.toContain("Est. daily cost");

    // The deployed row keeps the ladder target stepper and dispatches
    // integer sim seconds.
    const serviceScope = within(service);
    expect(
      serviceScope.getByTestId("route-headway-route-bus-002"),
    ).toHaveTextContent("7 h 12 min");
    await fireEvent.click(
      serviceScope.getByTestId("route-headway-decrease-route-bus-002"),
    );
    expect(props.onSetServiceTargetHeadway).toHaveBeenCalledTimes(1);
    expect(props.onSetServiceTargetHeadway).toHaveBeenCalledWith(
      "route-bus-002",
      300,
    );

    // Setup-only deploy controls stay absent after deployment.
    expect(screen.queryByTestId("route-deploy-route-bus-002")).toBeNull();
    expect(screen.queryByRole("button", { name: /Deploy/ })).toBeNull();

    const metroService = screen.getByTestId("route-service-line-metro-001");
    // A broken card never implies live departures even with a metric.
    expect(serviceValue(metroService, "Every")).toBe("—");
    expect(serviceValue(metroService, "Fleet")).toBe("2 trains");
    expect(serviceValue(metroService, "Recommended")).toBe("2 trains");
    expect(metroService.querySelector(".route-fleet-cost")).toHaveTextContent(
      "$0/day",
    );
    expect(screen.queryByTestId("route-health-route-bus-002")).toBeNull();
    expect(screen.queryByTestId("route-health-line-metro-001")).toBeNull();
  });

  it("shows raw Longest wait on a paused deployed row without the running-service warning", () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-paused-wait",
          name: "Paused Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: false,
          selected: false,
          status: { primary: "paused", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 2,
              requiredFleet: 3,
              nominalHeadwaySeconds: 300,
              longestWaitSeconds: 150,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const service = screen.getByTestId("route-service-route-bus-paused-wait");
    expect(serviceValue(service, "Longest wait")).toBe("3 h");
    expect(
      screen.queryByTestId("route-health-route-bus-paused-wait"),
    ).toBeNull();
  });

  it("never implies live departures on paused or broken cards even when a nominal interval is projected", () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-paused-nominal",
          name: "Paused Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: false,
          selected: false,
          status: { primary: "paused", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 2,
              nominalHeadwaySeconds: 300,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
        {
          id: "route-bus-broken-nominal",
          name: "Broken Bus",
          color: ROUTE_COLOR_PALETTE[1],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "broken", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 2,
              nominalHeadwaySeconds: 300,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    expect(
      serviceValue(
        screen.getByTestId("route-service-route-bus-paused-nominal"),
        "Every",
      ),
    ).toBe("Paused");
    expect(
      serviceValue(
        screen.getByTestId("route-service-route-bus-broken-nominal"),
        "Every",
      ),
    ).toBe("—");
  });

  it("renders a zero-second wait as zero and hides the warning at zero risk count", () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-zero-wait",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 3,
              requiredFleet: 3,
              nominalHeadwaySeconds: 300,
              longestWaitSeconds: 0,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const service = screen.getByTestId("route-service-route-bus-zero-wait");
    expect(serviceValue(service, "Longest wait")).toBe("0 min");
    expect(screen.queryByTestId("route-health-route-bus-zero-wait")).toBeNull();
  });

  it("still offers Add at or above the recommendation when Rust prices a vehicle", () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-above-rec",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 4,
              requiredFleet: 3,
              nextVehicleCost: 2_000,
              nominalHeadwaySeconds: 300,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const service = screen.getByTestId("route-service-route-bus-above-rec");
    expect(serviceValue(service, "Fleet")).toBe("4 buses");
    expect(serviceValue(service, "Recommended")).toBe("3 buses");
    expect(serviceValue(service, "Longest wait")).toBeNull();
    expect(
      screen.getByTestId("route-add-vehicle-route-bus-above-rec"),
    ).toBeEnabled();
  });

  it("offers a Rust-priced bus top-up and dispatches it once", async () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-top-up",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 1,
              requiredFleet: 99,
              nextVehicleCost: 12_500,
              nominalHeadwaySeconds: 450,
              waitingAtRiskCount: 2,
              longestWaitSeconds: 192,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const service = screen.getByTestId("route-service-route-bus-top-up");
    expect(serviceValue(service, "Longest wait")).toBe("3 h 50 min");
    const health = screen.getByTestId("route-health-route-bus-top-up");
    expect(health).toHaveTextContent("2 riders at risk");
    expect(health).not.toHaveTextContent("longest");
    expect(health).not.toHaveTextContent("recover");
    expect(health).not.toHaveTextContent("Add bus");
    const add = screen.getByRole("button", {
      name: "Add bus on Harbour Bus · $12,500",
    });
    expect(add).toBeVisible();
    expect(serviceValue(service, "Fleet")).toBe("1 bus");

    await fireEvent.click(add);
    expect(props.onAddServiceVehicle).toHaveBeenCalledTimes(1);
    expect(props.onAddServiceVehicle).toHaveBeenCalledWith("route-bus-top-up");
  });

  it("labels a Metro top-up as a train", () => {
    const props = panelProps({
      routes: [
        {
          id: "line-metro-top-up",
          name: "North Metro",
          color: ROUTE_COLOR_PALETTE[1],
          mode: "metro",
          pattern: "shuttle",
          stopCount: 4,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 300,
            ...createTestServiceMetrics({
              roundTripSeconds: 720,
              assignedFleet: 1,
              requiredFleet: 3,
              nextVehicleCost: 80_000,
              nominalHeadwaySeconds: 720,
              waitingAtRiskCount: 1,
              longestWaitSeconds: 150,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const health = screen.getByTestId("route-health-line-metro-top-up");
    expect(health).toHaveTextContent("1 rider at risk");
    expect(health).not.toHaveTextContent("recover");
    expect(
      screen.getByRole("button", {
        name: "Add train on North Metro · $80,000",
      }),
    ).toBeVisible();
  });

  it("offers retire below recommendation when Rust sets canRetireVehicle", async () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-below-rec",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 2,
              requiredFleet: 4,
              dailyOperatingCost: 500,
              nextVehicleCost: 12_500,
              nominalHeadwaySeconds: 450,
              canRetireVehicle: true,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const service = screen.getByTestId("route-service-route-bus-below-rec");
    expect(serviceValue(service, "Fleet")).toBe("2 buses");
    expect(serviceValue(service, "Recommended")).toBe("4 buses");
    expect(
      screen.getByRole("button", {
        name: "Add bus on Harbour Bus · $12,500",
      }),
    ).toBeVisible();
    const retire = screen.getByRole("button", {
      name: "Retire bus on Harbour Bus · no refund",
    });
    expect(retire).toBeVisible();
    // Sighted players get the same price/no-refund facts as native tooltips,
    // keeping the fixed − / count / + layout intact.
    expect(retire).toHaveAttribute("title", "Retire bus · no refund");
    expect(
      screen.getByRole("button", {
        name: "Add bus on Harbour Bus · $12,500",
      }),
    ).toHaveAttribute("title", "Add bus · $12,500");

    await fireEvent.click(retire);
    expect(props.onRetireServiceVehicle).toHaveBeenCalledTimes(1);
    expect(props.onRetireServiceVehicle).toHaveBeenCalledWith(
      "route-bus-below-rec",
    );
  });

  it("hints the add price on the stepper even when the quote is unavailable", () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-no-price",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 2,
              requiredFleet: 4,
              dailyOperatingCost: 500,
              nextVehicleCost: null,
              nominalHeadwaySeconds: 450,
              canRetireVehicle: false,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    expect(
      screen.getByTestId("route-add-vehicle-route-bus-no-price"),
    ).toHaveAttribute("title", "Add bus");
  });

  it("disables a route's Add/Retire controls while its service action is pending", async () => {
    const routes = [
      {
        id: "route-bus-a",
        name: "Route A",
        color: ROUTE_COLOR_PALETTE[0],
        mode: "bus" as const,
        pattern: "loop" as const,
        stopCount: 3,
        active: true,
        selected: false,
        status: { primary: "running" as const, pausedAfterRepair: false },
        service: withLabels({
          shortfall: null,
          targetHeadwaySeconds: 360,
          ...createTestServiceMetrics({
            roundTripSeconds: 900,
            assignedFleet: 2,
            requiredFleet: 4,
            nextVehicleCost: 12_500,
            nominalHeadwaySeconds: 450,
            canRetireVehicle: true,
          }),
        }),
        waitLocations: [],
        failures: [],
      },
      {
        id: "route-bus-b",
        name: "Route B",
        color: ROUTE_COLOR_PALETTE[1],
        mode: "bus" as const,
        pattern: "loop" as const,
        stopCount: 3,
        active: true,
        selected: false,
        status: { primary: "running" as const, pausedAfterRepair: false },
        service: withLabels({
          shortfall: null,
          targetHeadwaySeconds: 360,
          ...createTestServiceMetrics({
            roundTripSeconds: 900,
            assignedFleet: 2,
            requiredFleet: 4,
            nextVehicleCost: 12_500,
            nominalHeadwaySeconds: 450,
            canRetireVehicle: true,
          }),
        }),
        waitLocations: [],
        failures: [],
      },
    ];
    const props = panelProps({ routes });
    props.pendingServiceActions = { "route-bus-a": true };
    render(LinesPanel, { props });

    // The latch is per route: only route A's controls are disabled.
    expect(screen.getByTestId("route-add-vehicle-route-bus-a")).toBeDisabled();
    expect(
      screen.getByTestId("route-retire-vehicle-route-bus-a"),
    ).toBeDisabled();
    const addB = screen.getByTestId("route-add-vehicle-route-bus-b");
    expect(addB).toBeEnabled();

    await fireEvent.click(addB);
    expect(props.onAddServiceVehicle).toHaveBeenCalledWith("route-bus-b");
  });

  it("holds Deploy and the target stepper while the line's service action is pending", async () => {
    const routes = routeFixtures();
    routes[0] = {
      ...routes[0],
      status: { primary: "noFleet", pausedAfterRepair: false },
      service: withLabels({
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          requiredFleet: 3,
          estimatedDeploymentCost: 150_000,
        }),
        shortfall: null,
      }),
    };
    const props = panelProps({ routes });
    props.pendingServiceActions = { "route-bus-001": true };
    render(LinesPanel, { props });

    // One in-flight command holds both actions on that line: Deploy cannot
    // submit against a stale quote and the target cannot be stepped while
    // the pending command authorizes.
    const deploy = screen.getByRole("button", { name: "Deploy fleet" });
    expect(deploy).toBeDisabled();
    await fireEvent.click(deploy);
    expect(props.onDeployInitialFleet).not.toHaveBeenCalled();
    const increase = screen.getByTestId("route-headway-increase-route-bus-001");
    expect(increase).toBeDisabled();
    await fireEvent.click(increase);
    expect(props.onSetServiceTargetHeadway).not.toHaveBeenCalled();
  });

  it("disables retire when canRetireVehicle is false even with multiple vehicles", async () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-no-retire",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 3,
              requiredFleet: 2,
              nominalHeadwaySeconds: 300,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const retire = screen.getByTestId(
      "route-retire-vehicle-route-bus-no-retire",
    );
    expect(retire).toBeDisabled();
    // A disabled stepper button cannot dispatch its service action.
    await fireEvent.click(retire);
    expect(props.onRetireServiceVehicle).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", {
        name: "Retire bus on Harbour Bus · no refund",
      }),
    ).toBeDisabled();
  });

  it("labels Metro retire as a train", () => {
    const props = panelProps({
      routes: [
        {
          id: "line-metro-retire",
          name: "North Metro",
          color: ROUTE_COLOR_PALETTE[1],
          mode: "metro",
          pattern: "shuttle",
          stopCount: 4,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 300,
            ...createTestServiceMetrics({
              roundTripSeconds: 720,
              assignedFleet: 2,
              requiredFleet: 3,
              nominalHeadwaySeconds: 360,
              canRetireVehicle: true,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    expect(
      screen.getByRole("button", {
        name: "Retire train on North Metro · no refund",
      }),
    ).toBeVisible();
  });

  it("disables the top-up when Rust provides no offer regardless of fleet values", async () => {
    const props = panelProps({
      routes: [
        {
          id: "route-bus-no-offer",
          name: "Harbour Bus",
          color: ROUTE_COLOR_PALETTE[0],
          mode: "bus",
          pattern: "loop",
          stopCount: 3,
          active: true,
          selected: false,
          status: { primary: "running", pausedAfterRepair: false },
          service: withLabels({
            shortfall: null,
            targetHeadwaySeconds: 360,
            ...createTestServiceMetrics({
              roundTripSeconds: 900,
              assignedFleet: 2,
              requiredFleet: 99,
              nominalHeadwaySeconds: 450,
              waitingAtRiskCount: 1,
              longestWaitSeconds: 150,
            }),
          }),
          waitLocations: [],
          failures: [],
        },
      ],
    });
    render(LinesPanel, { props });

    const service = screen.getByTestId("route-service-route-bus-no-offer");
    expect(serviceValue(service, "Longest wait")).toBe("3 h");
    const health = screen.getByTestId("route-health-route-bus-no-offer");
    expect(health).toHaveTextContent("1 rider at risk");
    expect(health).not.toHaveTextContent("recover");
    const add = screen.getByTestId("route-add-vehicle-route-bus-no-offer");
    expect(add).toBeDisabled();
    // A disabled stepper button cannot dispatch its service action.
    await fireEvent.click(add);
    expect(props.onAddServiceVehicle).not.toHaveBeenCalled();
    expect(serviceValue(service, "Fleet")).toBe("2 buses");
  });

  it("focuses the Lines list without scrolling after a draft is canceled", async () => {
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    const { rerender } = render(LinesPanel, {
      props: panelProps({ routeDraft: createDraftView() }),
    });

    await rerender(panelProps({ routeDraft: null }));

    await waitFor(() => {
      expect(screen.getByTestId("lines-list")).toHaveFocus();
    });
    const list = screen.getByTestId("lines-list");
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(list).toHaveAttribute("aria-label", "Lines list");
    expect(list).toHaveAttribute("tabindex", "-1");
    expect(list.tagName).toBe("SECTION");
    focusSpy.mockRestore();
  });
});

describe("LinesPanel rider wait line", () => {
  function routeWithWait(
    overrides: Partial<ShellRouteListItem> = {},
    waitOverride: Partial<ShellServiceState> = {},
  ): ShellRouteListItem {
    return {
      id: "route-001",
      name: "Harbour Bus",
      color: ROUTE_COLOR_PALETTE[0],
      mode: "bus",
      pattern: "loop",
      stopCount: 4,
      active: true,
      selected: false,
      status: { primary: "running", pausedAfterRepair: false },
      service: withLabels({
        shortfall: null,
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          assignedFleet: 1,
          requiredFleet: 1,
          nominalHeadwaySeconds: 450,
          riderWaitSeconds: 25,
        }),
        ...waitOverride,
      }),
      waitLocations: [],
      failures: [],
      ...overrides,
    };
  }

  it("shows the Rust wait on a running card in game time, under Every and above Fleet", () => {
    render(LinesPanel, { props: panelProps({ routes: [routeWithWait()] }) });

    const wait = screen.getByTestId("route-rider-wait-route-001");
    // 25 sim seconds is 30 game-clock minutes; the panel formats game time,
    // it never halves the interval itself.
    expect(wait).toHaveTextContent("Riders wait about 30 min");
    const service = screen.getByTestId("route-service-route-001");
    const every = service.querySelector(".route-service-row--split");
    const fleet = service.querySelector(".route-service-row--fleet");
    expect(every).not.toBeNull();
    expect(fleet).not.toBeNull();
    expect(
      wait.compareDocumentPosition(every!) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    expect(
      wait.compareDocumentPosition(fleet!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows no wait line on a paused card even when the wait is present", () => {
    render(LinesPanel, {
      props: panelProps({
        routes: [
          routeWithWait({
            status: { primary: "paused", pausedAfterRepair: false },
          }),
        ],
      }),
    });

    expect(screen.queryByTestId("route-rider-wait-route-001")).toBeNull();
  });

  it("shows no wait line while Rust sends none (a line without vehicles)", () => {
    render(LinesPanel, {
      props: panelProps({
        routes: [routeWithWait({}, { riderWaitSeconds: null })],
      }),
    });

    expect(screen.queryByTestId("route-rider-wait-route-001")).toBeNull();
  });

  it("shows no wait line on a noFleet card even when the wait is present", () => {
    render(LinesPanel, {
      props: panelProps({
        routes: [
          routeWithWait(
            { status: { primary: "noFleet", pausedAfterRepair: false } },
            { assignedFleet: 0, riderWaitSeconds: 25 },
          ),
        ],
      }),
    });

    expect(screen.queryByTestId("route-rider-wait-route-001")).toBeNull();
  });
});

describe("LinesPanel wait locations", () => {
  function atRiskRoute(
    id: string,
    overrides: Partial<ShellRouteListItem> = {},
  ): ShellRouteListItem {
    return {
      id,
      name: `Route ${id}`,
      color: ROUTE_COLOR_PALETTE[0],
      mode: "bus",
      pattern: "loop",
      stopCount: 2,
      active: true,
      selected: false,
      status: { primary: "running", pausedAfterRepair: false },
      service: withLabels({
        shortfall: null,
        targetHeadwaySeconds: 360,
        ...createTestServiceMetrics({
          roundTripSeconds: 900,
          assignedFleet: 2,
          requiredFleet: 3,
          nominalHeadwaySeconds: 348,
          waitingAtRiskCount: 1,
          longestWaitSeconds: 192,
        }),
      }),
      waitLocations: [
        {
          nodeId: `node-${id}`,
          nodeLabel: "Bus Stop B",
          atRiskCount: 1,
          longestWaitSeconds: 192,
        },
      ],
      failures: [],
      ...overrides,
    };
  }

  it("scopes the wait-location list to the route's own at-risk stops", () => {
    const props = panelProps({
      routes: [
        atRiskRoute("route-001"),
        atRiskRoute("route-002", {
          waitLocations: [
            {
              nodeId: "node-C",
              nodeLabel: "Bus Stop C",
              atRiskCount: 2,
              longestWaitSeconds: 60,
            },
          ],
        }),
      ],
    });
    render(LinesPanel, { props });

    const own = screen.getByTestId("route-wait-locations-route-001");
    expect(own).toHaveTextContent("Bus Stop B · 1 rider at risk · 3 h 50 min");
    expect(own).not.toHaveTextContent("Bus Stop C");

    const other = screen.getByTestId("route-wait-locations-route-002");
    expect(other).toHaveTextContent(
      "Bus Stop C · 2 riders at risk · 1 h 12 min",
    );
    expect(other).not.toHaveTextContent("Bus Stop B");
  });

  it("hides the wait-location list when the running warning gate is closed", () => {
    const props = panelProps({
      routes: [
        atRiskRoute("route-001", {
          status: { primary: "paused", pausedAfterRepair: false },
        }),
      ],
    });
    render(LinesPanel, { props });

    expect(screen.queryByTestId("route-wait-locations-route-001")).toBeNull();
  });

  it("focuses a wait location through the runtime with route and node ids", async () => {
    const props = panelProps({ routes: [atRiskRoute("route-001")] });
    render(LinesPanel, { props });

    await fireEvent.click(
      screen.getByTestId("route-wait-location-route-001-node-route-001"),
    );

    expect(props.onFocusWaitLocation).toHaveBeenCalledTimes(1);
    expect(props.onFocusWaitLocation).toHaveBeenCalledWith(
      "route-001",
      "node-route-001",
    );
    expect(props.onEditRoute).not.toHaveBeenCalled();
  });
});
