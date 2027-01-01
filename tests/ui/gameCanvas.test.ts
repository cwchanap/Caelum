import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import GameCanvas from "../../src/components/GameCanvas.svelte";
import type { RuntimeSnapshot } from "../../src/runtime/types";
import { selectShellState } from "../../src/runtime/runtimeSelectors";
import { createTestGameState } from "../helpers/gameState";
import { createUiState } from "../../src/ui/uiState";
import { colors } from "../../src/render/colors";

function snapshotFixture(): RuntimeSnapshot {
  const state = createTestGameState();
  const ui = createUiState();
  return {
    state,
    ui,
    shell: selectShellState(state, ui, null),
    persistence: {
      activeCity: null,
      busy: false,
      dirty: false,
      playerDirty: false,
      save: "idle",
      error: null,
    },
    backendError: null,
    rejection: null,
    sandboxResetError: null,
    camera: null,
  };
}

describe("GameCanvas", () => {
  it("mounts the runtime canvas host and exposes deterministic focus", () => {
    const detach = vi.fn();
    const runtime = {
      mountCanvas: vi.fn((host: HTMLElement) => {
        host.innerHTML = "";
        host.append(document.createElement("canvas"));
        return detach;
      }),
      adjustCamera: vi.fn(),
    };
    const onShellError = vi.fn();

    const { component, unmount } = render(GameCanvas, {
      props: { runtime, snapshot: snapshotFixture(), onShellError },
    });
    const board = screen.getByTestId("game-canvas-host");
    const surface = board.querySelector(".board-surface") as HTMLElement;

    // The runtime mounts into the surface only, so the Svelte-owned map text
    // overlay sibling survives canvas replacement.
    expect(runtime.mountCanvas).toHaveBeenCalledWith(surface);
    expect(board).toHaveAttribute("tabindex", "-1");
    expect(board).toHaveAttribute("aria-label", "City map");
    expect(board).toHaveAttribute(
      "aria-describedby",
      "game-canvas-description",
    );
    expect(surface.querySelector("canvas")).not.toBeNull();
    const description = screen.getByText(
      /Build and inspect the transport sandbox on the city map\./,
    );
    expect(description).toBeInTheDocument();
    expect(description).toBe(board.nextElementSibling);

    (component as unknown as { focus: () => void }).focus();
    expect(board).toHaveFocus();
    expect(onShellError).not.toHaveBeenCalled();

    unmount();

    expect(detach).toHaveBeenCalledTimes(1);
  });

  it("renders the map text overlay next to the runtime surface", () => {
    const runtime = {
      mountCanvas: vi.fn(() => () => {}),
      adjustCamera: vi.fn(),
    };

    render(GameCanvas, {
      props: { runtime, snapshot: snapshotFixture(), onShellError: vi.fn() },
    });

    const board = screen.getByTestId("game-canvas-host");
    const overlay = board.querySelector(".map-text-overlay");
    expect(overlay).not.toBeNull();
    expect(board.querySelector(".board-surface")!.nextElementSibling).toBe(
      overlay,
    );
  });

  it("updates the board legend without remounting the map", async () => {
    const runtime = {
      mountCanvas: vi.fn((host: HTMLElement) => {
        const canvas = document.createElement("canvas");
        host.append(canvas);
        return () => {};
      }),
      adjustCamera: vi.fn(),
    };
    const initial = snapshotFixture();
    const { rerender } = render(GameCanvas, {
      props: { runtime, snapshot: initial, onShellError: vi.fn() },
    });
    const board = screen.getByTestId("game-canvas-host");
    const canvas = board.querySelector("canvas");
    const mapTextOverlay = board.querySelector(".map-text-overlay");

    expect(screen.queryByTestId("overlay-legend")).toBeNull();

    await rerender({
      runtime,
      snapshot: {
        ...initial,
        ui: { ...initial.ui, activeOverlay: "coverage" },
      },
      onShellError: vi.fn(),
    });

    const coverageLegend = screen.getByRole("region", {
      name: "Coverage legend",
    });
    expect(coverageLegend).toHaveTextContent(
      "Shaded tiles are near stops or stations; active service can support nearby growth.",
    );
    expect(
      coverageLegend.querySelectorAll("[data-testid='overlay-legend-swatch']"),
    ).toHaveLength(1);

    await rerender({
      runtime,
      snapshot: {
        ...initial,
        ui: { ...initial.ui, activeOverlay: "crowding" },
      },
      onShellError: vi.fn(),
    });

    const crowdingLegend = screen.getByRole("region", {
      name: "Crowding legend",
    });
    expect(crowdingLegend).toHaveTextContent(
      "Red marks platforms above half capacity; darker means full or over capacity.",
    );
    expect(
      crowdingLegend.querySelectorAll("[data-testid='overlay-legend-swatch']"),
    ).toHaveLength(2);
    expect(
      crowdingLegend.querySelector(".overlay-legend__swatches"),
    ).toHaveStyle({ backgroundColor: colors.empty });

    await rerender({
      runtime,
      snapshot: {
        ...initial,
        ui: { ...initial.ui, activeOverlay: "traffic" },
      },
      onShellError: vi.fn(),
    });

    const trafficLegend = screen.getByRole("region", {
      name: "Traffic legend",
    });
    // Traffic only ever paints on road tiles, so its chips preview on road
    // grey rather than empty ground.
    expect(
      trafficLegend.querySelector(".overlay-legend__swatches"),
    ).toHaveStyle({ backgroundColor: colors.road });
    expect(trafficLegend.parentElement).toBe(board);
    expect(mapTextOverlay?.parentElement).toBe(board);
    expect(board.querySelector("canvas")).toBe(canvas);
    expect(runtime.mountCanvas).toHaveBeenCalledTimes(1);
  });

  it("positions the legend below the measured goals card in both card states", async () => {
    const runtime = {
      mountCanvas: vi.fn(() => () => {}),
      adjustCamera: vi.fn(),
    };
    const initial = snapshotFixture();
    const snapshot = {
      ...initial,
      ui: { ...initial.ui, activeOverlay: "coverage" as const },
    };
    const expandedCard = { left: 16, top: 84, width: 300, height: 220 };
    const { rerender } = render(GameCanvas, {
      props: {
        runtime,
        snapshot,
        onShellError: vi.fn(),
        occluder: expandedCard,
      },
    });

    const legend = screen.getByRole("region", { name: "Coverage legend" });
    expect((legend as HTMLElement).style.top).toBe("312px");
    expect(parseFloat((legend as HTMLElement).style.top)).toBeGreaterThan(
      expandedCard.top + expandedCard.height,
    );

    await rerender({
      runtime,
      snapshot,
      onShellError: vi.fn(),
      occluder: { ...expandedCard, height: 32 },
    });
    expect((legend as HTMLElement).style.top).toBe("124px");

    await rerender({
      runtime,
      snapshot,
      onShellError: vi.fn(),
      occluder: undefined,
    });
    expect((legend as HTMLElement).style.top).toBe("");
  });

  it("zoom buttons ask the runtime to move the camera", async () => {
    const runtime = {
      mountCanvas: vi.fn(() => () => {}),
      adjustCamera: vi.fn(),
    };
    const fitted = snapshotFixture();
    const { rerender } = render(GameCanvas, {
      props: { runtime, snapshot: fitted, onShellError: vi.fn() },
    });

    // Nothing to reset while the whole map is already shown.
    expect(
      screen.getByRole("button", { name: "Show whole map" }),
    ).toBeDisabled();

    await fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    await rerender({
      runtime,
      snapshot: { ...fitted, camera: { zoom: 2, center: { x: 5, y: 5 } } },
      onShellError: vi.fn(),
    });
    await fireEvent.click(
      screen.getByRole("button", { name: "Show whole map" }),
    );

    expect(runtime.adjustCamera.mock.calls).toEqual([
      [{ kind: "zoomIn" }],
      [{ kind: "zoomOut" }],
      [{ kind: "fit" }],
    ]);
  });

  it("renders the chapter music toggle only in a chapter city", async () => {
    const runtime = {
      mountCanvas: vi.fn(() => () => {}),
      adjustCamera: vi.fn(),
    };
    const onToggleMusic = vi.fn();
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
    const chapterSnapshot: RuntimeSnapshot = {
      ...snapshotFixture(),
      state: chapterState,
      shell: selectShellState(chapterState, createUiState(), null),
    };
    const { rerender } = render(GameCanvas, {
      props: {
        runtime,
        snapshot: chapterSnapshot,
        onShellError: vi.fn(),
        musicEnabled: true,
        onToggleMusic,
      },
    });
    const toggle = screen.getByRole("button", { name: "Chapter music" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveAccessibleName("Chapter music");
    await fireEvent.click(toggle);
    expect(onToggleMusic).toHaveBeenCalledTimes(1);

    await rerender({
      runtime,
      snapshot: chapterSnapshot,
      onShellError: vi.fn(),
      musicEnabled: false,
      onToggleMusic,
    });
    expect(toggle).toHaveAttribute("aria-pressed", "false"); // false

    await rerender({
      runtime,
      snapshot: snapshotFixture(),
      onShellError: vi.fn(),
      musicEnabled: true,
      onToggleMusic,
    });
    expect(screen.queryByRole("button", { name: "Chapter music" })).toBeNull();
  });

  it("reports mount errors to the shell", () => {
    const runtime = {
      mountCanvas: vi.fn(() => {
        throw new Error("Canvas 2D context unavailable");
      }),
      adjustCamera: vi.fn(),
    };
    const onShellError = vi.fn();

    render(GameCanvas, {
      props: { runtime, snapshot: snapshotFixture(), onShellError },
    });

    expect(onShellError).toHaveBeenCalledWith("Canvas 2D context unavailable");
  });

  it("falls back to a generic message when mount throws a non-Error", () => {
    const runtime = {
      mountCanvas: vi.fn(() => {
        throw "raw-string failure";
      }),
      adjustCamera: vi.fn(),
    };
    const onShellError = vi.fn();

    render(GameCanvas, {
      props: { runtime, snapshot: snapshotFixture(), onShellError },
    });

    expect(onShellError).toHaveBeenCalledWith("Failed to attach game canvas.");
  });
});
