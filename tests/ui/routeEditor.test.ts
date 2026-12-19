import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import RouteEditorFooter from "../../src/components/hud/panels/RouteEditorFooter.svelte";
import RouteEditor from "../../src/components/hud/panels/RouteEditor.svelte";
import type { RouteEditorView } from "../../src/runtime/types";
import { ROUTE_COLOR_PALETTE } from "../../src/ui/routePalette";
import { createDraftView, FLEET_QUOTE } from "../helpers/routeEditor";

function editDraftView(
  overrides: Partial<RouteEditorView> = {},
): RouteEditorView {
  return createDraftView({
    source: "edit",
    title: "Edit Route 1",
    name: "Route 1",
    initialFleet: null,
    ...overrides,
  });
}

function editorProps(editor: RouteEditorView) {
  return {
    editor,
    onSelectWaypoint: vi.fn(),
    onRemove: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onMove: vi.fn(),
    onReverse: vi.fn(),
    onPattern: vi.fn(),
  };
}

function footerProps(editor: RouteEditorView) {
  return {
    editor,
    onSave: vi.fn(),
    onCancel: vi.fn(),
    onReload: vi.fn(),
  };
}

describe("RouteEditor", () => {
  it("offers history controls, disabled states, and duplicate notices", async () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const editor = {
      ...createDraftView(),
      canUndo: false,
      canRedo: true,
      notice: { kind: "alreadyOnRoute" as const, waypointId: "stop-001" },
    };

    render(RouteEditor, {
      props: {
        ...editorProps(editor),
        onUndo,
        onRedo,
      },
    });

    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Redo" })).toBeEnabled();
    expect(screen.getByTestId("route-draft-notice")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    expect(screen.getByTestId("route-draft-notice")).toHaveTextContent(
      "Already on this route",
    );

    await fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(onRedo).toHaveBeenCalledTimes(1);
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("renders typed route guidance supplied by the selector", () => {
    const guidance =
      "Loop can't close here; remove a stop or switch to Shuttle.";
    render(RouteEditor, {
      props: {
        ...editorProps(
          createDraftView({
            failures: [
              {
                legIndex: 1,
                fromWaypointId: "stop-002",
                toWaypointId: "stop-001",
                fromLabel: "Stop B",
                toLabel: "Stop A",
                reason: "networkDisconnected",
                legKind: "service",
                isLoopClosing: true,
                guidance,
              },
            ],
          }),
        ),
      },
    });

    expect(screen.getByText(guidance)).toBeVisible();
  });

  it("drops the inner title header but keeps the edit-live notice", async () => {
    const { rerender } = render(RouteEditor, {
      props: editorProps(createDraftView()),
    });
    expect(screen.queryByText("New bus line")).toBeNull();
    expect(
      screen.queryByText("Saved service stays live until Save."),
    ).toBeNull();

    await rerender(editorProps(editDraftView()));
    expect(
      screen.getByText("Saved service stays live until Save."),
    ).toBeVisible();
  });

  it("renders the same editor controls for creation and committed edits", async () => {
    const toolbarControls = [
      "Append",
      "Replace",
      "Insert after",
      "Reverse",
      "Undo",
      "Redo",
    ];
    const rowActionNames = (label: string) => [
      `Move up ${label}`,
      `Move down ${label}`,
      `Remove ${label}`,
    ];

    const { rerender } = render(RouteEditor, {
      props: editorProps(createDraftView()),
    });
    for (const name of toolbarControls) {
      expect(screen.getByRole("button", { name })).toBeVisible();
    }
    expect(screen.getByRole("radio", { name: "Loop" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "Shuttle" })).toBeVisible();
    // Row actions name their waypoint, so identical controls across rows
    // stay distinguishable to assistive technology.
    for (const name of [
      ...rowActionNames("Stop A"),
      ...rowActionNames("Stop B"),
    ]) {
      expect(screen.getByRole("button", { name })).toBeVisible();
    }

    await rerender(editorProps(editDraftView()));
    for (const name of toolbarControls) {
      expect(screen.getByRole("button", { name })).toBeVisible();
    }
    expect(screen.queryByRole("button", { name: "Save route" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("keeps the native pattern radio group for keyboard arrow navigation", async () => {
    const onPattern = vi.fn();
    render(RouteEditor, {
      props: {
        ...editorProps(createDraftView({ pattern: "shuttle" })),
        onPattern,
      },
    });

    const loop = screen.getByRole("radio", { name: "Loop" });
    const shuttle = screen.getByRole("radio", { name: "Shuttle" });
    expect(loop).not.toBeChecked();
    expect(shuttle).toBeChecked();

    await fireEvent.click(loop);
    expect(onPattern).toHaveBeenCalledWith("loop");
  });

  it("moves and removes through per-row controls that select their row first", async () => {
    const onSelectWaypoint = vi.fn();
    const onMove = vi.fn();
    const onRemove = vi.fn();
    const waypoints = [
      {
        id: "stop-001",
        index: 0,
        label: "Stop A",
        status: "present" as const,
        selected: false,
      },
      {
        id: "stop-002",
        index: 1,
        label: "Stop B",
        status: "present" as const,
        selected: true,
      },
      {
        id: "stop-003",
        index: 2,
        label: "Stop C",
        status: "present" as const,
        selected: false,
      },
    ];
    render(RouteEditor, {
      props: {
        ...editorProps(createDraftView({ waypoints, selectedIndex: 1 })),
        onSelectWaypoint,
        onMove,
        onRemove,
      },
    });

    expect(screen.getByTestId("route-waypoint-move-up-0")).toBeDisabled();
    expect(screen.getByTestId("route-waypoint-move-down-2")).toBeDisabled();
    expect(screen.getByTestId("route-waypoint-move-up-1")).toBeEnabled();
    expect(screen.getByTestId("route-waypoint-remove-1")).toBeEnabled();

    // Acting on an unselected waypoint selects that row before invoking the
    // move/remove handler so it cannot operate on the previously selected row.
    await fireEvent.click(screen.getByTestId("route-waypoint-move-down-0"));
    expect(onSelectWaypoint).toHaveBeenNthCalledWith(1, 0, "replace");
    expect(onMove).toHaveBeenNthCalledWith(1, 1);
    expect(onSelectWaypoint.mock.invocationCallOrder[0]).toBeLessThan(
      onMove.mock.invocationCallOrder[0]!,
    );

    await fireEvent.click(screen.getByTestId("route-waypoint-move-up-2"));
    expect(onSelectWaypoint).toHaveBeenNthCalledWith(2, 2, "replace");
    expect(onMove).toHaveBeenNthCalledWith(2, -1);
    expect(onSelectWaypoint.mock.invocationCallOrder[1]).toBeLessThan(
      onMove.mock.invocationCallOrder[1]!,
    );

    await fireEvent.click(screen.getByTestId("route-waypoint-remove-2"));
    expect(onSelectWaypoint).toHaveBeenNthCalledWith(3, 2, "replace");
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onSelectWaypoint.mock.invocationCallOrder[2]).toBeLessThan(
      onRemove.mock.invocationCallOrder[0]!,
    );
  });

  it("combines the drafting actions into one labelled group", () => {
    render(RouteEditor, { props: editorProps(createDraftView()) });

    // A plain group, not a toolbar: arrow keys do not move between buttons,
    // so the landmark must not promise toolbar keyboard behavior.
    const toolbar = screen.getByRole("group", {
      name: "Route drafting tools",
    });
    for (const name of [
      "Append",
      "Replace",
      "Insert after",
      "Reverse",
      "Undo",
      "Redo",
    ]) {
      expect(within(toolbar).getByRole("button", { name })).toBeVisible();
    }
    expect(
      within(toolbar).queryByRole("button", { name: "Move up" }),
    ).toBeNull();
  });

  it("styles an incomplete draft as neutral and a real rejection as rejected", async () => {
    const { rerender } = render(RouteEditor, {
      props: editorProps(
        createDraftView({
          canSave: false,
          previewStatus: "empty",
          previewMessage:
            "1 of 2 stops. Add one more stop and the route appears on the map.",
        }),
      ),
    });
    const status = screen.getByTestId("route-preview-status");
    expect(status).toHaveAttribute("id", "route-preview-status");
    expect(status).toHaveClass("route-preview--empty");
    expect(status).not.toHaveClass("route-preview--rejected");
    expect(status).toHaveTextContent(
      "1 of 2 stops. Add one more stop and the route appears on the map.",
    );

    await rerender(
      editorProps(
        createDraftView({
          canSave: false,
          previewStatus: "rejected",
          previewMessage: "Route preview was rejected.",
        }),
      ),
    );
    expect(screen.getByTestId("route-preview-status")).toHaveClass(
      "route-preview--rejected",
    );
  });

  it("renders retained missing waypoints directly in the editor", () => {
    render(RouteEditor, {
      props: editorProps(
        editDraftView({
          waypoints: [
            {
              id: "stop-001",
              index: 0,
              label: "Stop A",
              status: "present",
              selected: false,
            },
            {
              id: "stop-002",
              index: 1,
              label: "Missing Bus Stop",
              status: "missing",
              selected: true,
            },
          ],
          selectedIndex: 1,
          previewStatus: "broken",
          previewMessage:
            "Stop A → Missing Bus Stop includes a missing waypoint.",
        }),
      ),
    });

    expect(screen.getByTestId("route-waypoint-1")).toHaveTextContent(
      "Missing Bus Stop",
    );
    expect(screen.getByTestId("route-waypoint-1")).toHaveClass("missing");
  });

  it("shows a non-interactive next-stop placeholder row while the draft is incomplete", async () => {
    const loneStop = [
      {
        id: "stop-001",
        index: 0,
        label: "Stop A",
        status: "present" as const,
        selected: true,
      },
    ];
    const { rerender } = render(RouteEditor, {
      props: editorProps(
        createDraftView({ waypoints: loneStop, selectedIndex: 0 }),
      ),
    });

    // The r3 mockup's dashed next-stop row: rail furniture, not a control.
    const placeholder = screen.getByTestId("route-waypoint-placeholder");
    expect(placeholder).toHaveTextContent(
      "Click a second stop to draw the line",
    );
    expect(within(placeholder).queryByRole("button")).toBeNull();
    expect(placeholder.hasAttribute("tabindex")).toBe(false);

    // It leaves once the draft is complete.
    await rerender(editorProps(createDraftView()));
    expect(screen.queryByTestId("route-waypoint-placeholder")).toBeNull();
  });

  it("carries first-stop and station wording in the placeholder row", async () => {
    const { rerender } = render(RouteEditor, {
      props: editorProps(
        createDraftView({ mode: "metro", waypoints: [], selectedIndex: null }),
      ),
    });
    expect(screen.getByTestId("route-waypoint-placeholder")).toHaveTextContent(
      "Click a station to draw the line",
    );

    await rerender(
      editorProps(
        createDraftView({
          mode: "metro",
          waypoints: [
            {
              id: "station-001",
              index: 0,
              label: "North Station",
              status: "present" as const,
              selected: true,
            },
          ],
          selectedIndex: 0,
        }),
      ),
    );
    expect(screen.getByTestId("route-waypoint-placeholder")).toHaveTextContent(
      "Click a second station to draw the line",
    );
  });

  it("paints the waypoint rail in the edited route colour and stays neutral for a new draft", async () => {
    const onSelectWaypoint = vi.fn();
    const color = ROUTE_COLOR_PALETTE[0];
    const { rerender } = render(RouteEditor, {
      props: {
        ...editorProps(editDraftView()),
        color,
        onSelectWaypoint,
      },
    });

    const rail = screen
      .getByTestId("route-draft")
      .querySelector(".route-waypoints");
    expect(rail).not.toBeNull();
    expect(rail!.getAttribute("style")).toContain(`--route-color: ${color}`);
    expect(within(rail as HTMLElement).getAllByRole("button")).toHaveLength(8);
    expect(screen.getByTestId("route-waypoint-0")).toHaveTextContent("1");
    // Each row li owns its selectable row button and three row actions.
    const firstRow = screen
      .getByTestId("route-waypoint-0")
      .closest("li") as HTMLElement;
    for (const name of [
      `Move up Stop A`,
      `Move down Stop A`,
      `Remove Stop A`,
    ]) {
      expect(within(firstRow).getByRole("button", { name })).toBeVisible();
    }

    await fireEvent.click(screen.getByTestId("route-waypoint-1"));
    expect(onSelectWaypoint).toHaveBeenCalledWith(1, "replace");

    await rerender({ ...editorProps(createDraftView()), color: null });
    const neutralRail = screen
      .getByTestId("route-draft")
      .querySelector(".route-waypoints");
    expect(neutralRail!.getAttribute("style") ?? "").not.toContain(
      "--route-color",
    );
  });

  it("renders the shared shortfall card with whole-fleet wording", async () => {
    const { rerender } = render(RouteEditor, {
      props: editorProps(
        createDraftView({
          mode: "metro",
          initialFleet: {
            vehicles: 3,
            targetHeadwaySeconds: 100,
            cost: 150_000,
            estimatedDailyOperatingCost: 7_500,
            shortfall: {
              vehicleCount: 3,
              vehicleNoun: "trains",
              totalLabel: "$150,000",
              balanceLabel: "$60,000",
            },
            costLabel: "$150,000",
            runningCostLabel: "$0/day",
            qualifierLabel: FLEET_QUOTE.qualifierLabel,
          },
        }),
      ),
    });

    expect(screen.getByTestId("route-after-save-fleet")).toHaveTextContent(
      "None yet",
    );
    const card = screen.getByTestId("shortfall-card");
    expect(within(card).getByText("Saves without its 3 trains")).toBeVisible();
    expect(card).toHaveTextContent(
      "Needs $150,000; you have $60,000. Deploy from the line card later.",
    );

    await rerender(
      editorProps(
        createDraftView({
          mode: "metro",
          initialFleet: {
            vehicles: 1,
            targetHeadwaySeconds: 100,
            cost: 50_000,
            estimatedDailyOperatingCost: 2_500,
            shortfall: {
              vehicleCount: 1,
              vehicleNoun: "train",
              totalLabel: "$50,000",
              balanceLabel: "$45,300",
            },
            costLabel: "$50,000",
            runningCostLabel: "$0/day",
            qualifierLabel: FLEET_QUOTE.qualifierLabel,
          },
        }),
      ),
    );
    expect(
      within(screen.getByTestId("shortfall-card")).getByText(
        "Saves without a train",
      ),
    ).toBeVisible();
    expect(screen.getByTestId("shortfall-card")).toHaveTextContent(
      "Needs $50,000; you have $45,300. Deploy from the line card later.",
    );
  });
});

describe("RouteEditorFooter", () => {
  it("renders the quoted Save & run price with working callbacks", async () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(RouteEditorFooter, {
      props: { ...footerProps(createDraftView()), onSave, onCancel },
    });

    const save = screen.getByRole("button", { name: "Save & run · $16,000" });
    expect(save).toBeEnabled();
    await fireEvent.click(save);
    expect(onSave).toHaveBeenCalledTimes(1);

    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("button", { name: "Reload saved route" }),
    ).toBeNull();
  });

  it("offers Reload with its callback after a stale revision and keeps Cancel available", async () => {
    const props = footerProps(
      editDraftView({
        canReload: true,
        canSave: false,
        previewStatus: "rejected",
        previewMessage:
          "This route changed while you were editing it. Reload the saved route.",
      }),
    );
    render(RouteEditorFooter, { props });

    const reload = screen.getByRole("button", { name: "Reload saved route" });
    expect(reload).toBeVisible();
    await fireEvent.click(reload);
    expect(props.onReload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Save route" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  });

  it("disables Save while the preview is pending or incomplete", async () => {
    const { rerender } = render(RouteEditorFooter, {
      props: footerProps(
        createDraftView({
          canSave: false,
          previewStatus: "empty",
          previewMessage:
            "1 of 2 stops. Add one more stop and the route appears on the map.",
        }),
      ),
    });
    expect(
      screen.getByRole("button", { name: "Save & run · $16,000" }),
    ).toBeDisabled();

    await rerender(
      footerProps({
        ...createDraftView(),
        previewPending: true,
      }),
    );
    expect(
      screen.getByRole("button", { name: "Checking route…" }),
    ).toBeDisabled();
  });

  it("points the disabled pinned Save at the single next-stop explanation", () => {
    render(RouteEditorFooter, {
      props: footerProps(
        createDraftView({
          canSave: false,
          previewStatus: "empty",
          previewMessage:
            "1 of 2 stops. Add one more stop and the route appears on the map.",
        }),
      ),
    });
    const save = screen.getByRole("button", {
      name: "Save & run · $16,000",
    });
    expect(save).toBeDisabled();
    // The explanation is rendered once by the editor body; the disabled Save
    // references that node rather than repeating the sentence in the footer.
    expect(screen.queryByTestId("route-editor-footer-reason")).toBeNull();
    expect(save.getAttribute("aria-describedby")).toContain(
      "route-preview-status",
    );
  });

  it("keeps the disabled Save reason stable while an incomplete preview is pending", () => {
    render(RouteEditorFooter, {
      props: footerProps(
        createDraftView({
          waypoints: [
            {
              id: "stop-001",
              index: 0,
              label: "Stop A",
              status: "present" as const,
              selected: true,
            },
          ],
          selectedIndex: 0,
          canSave: false,
          previewStatus: "empty",
          previewMessage:
            "1 of 2 stops. Add one more stop and the route appears on the map.",
          previewPending: true,
        }),
      ),
    });
    // D1 reserves "Checking route…" for complete drafts; an incomplete
    // draft keeps its priced label and the next-stop explanation even
    // while the preview request is in flight.
    const save = screen.getByRole("button", { name: "Save & run · $16,000" });
    expect(save).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Checking route…" }),
    ).toBeNull();
    expect(screen.queryByTestId("route-editor-footer-reason")).toBeNull();
    expect(save.getAttribute("aria-describedby")).toContain(
      "route-preview-status",
    );
  });

  it("shows no footer reason while the pending Save already says Checking route…", () => {
    render(RouteEditorFooter, {
      props: footerProps({
        ...createDraftView({ canSave: false, previewStatus: "empty" }),
        previewPending: true,
      }),
    });
    expect(
      screen.getByRole("button", { name: "Checking route…" }),
    ).toBeDisabled();
    expect(screen.queryByTestId("route-editor-footer-reason")).toBeNull();
  });

  it("labels the save by source and shows the low-money Save without fleet", async () => {
    const { rerender } = render(RouteEditorFooter, {
      props: footerProps(editDraftView()),
    });
    expect(screen.getByRole("button", { name: "Save route" })).toBeEnabled();

    await rerender(
      footerProps(
        createDraftView({
          initialFleet: {
            ...FLEET_QUOTE,
            targetHeadwaySeconds: 100,
            runningCostLabel: "$0/day",
            shortfall: {
              vehicleCount: 2,
              vehicleNoun: "buses",
              totalLabel: "$16,000",
              balanceLabel: "$12,000",
            },
          },
        }),
      ),
    );
    const save = screen.getByRole("button", { name: "Save without fleet" });
    expect(save).toBeEnabled();
    expect(save).toHaveClass("route-save--deferred");
  });

  it("falls back to plain Save & run when no quote is available", () => {
    render(RouteEditorFooter, {
      props: footerProps(createDraftView({ initialFleet: null })),
    });
    expect(screen.getByRole("button", { name: "Save & run" })).toBeEnabled();
  });

  it("drops the price from Save & run on a Creative quote", () => {
    render(RouteEditorFooter, {
      props: footerProps(
        createDraftView({
          initialFleet: {
            ...FLEET_QUOTE,
            costLabel: null,
            runningCostLabel: null,
            qualifierLabel:
              "Estimate from the current quote — the actual fleet is chosen when you save and shows on the line's card.",
          },
        }),
      ),
    });
    expect(screen.getByRole("button", { name: "Save & run" })).toBeEnabled();
  });
});
