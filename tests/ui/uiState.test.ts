import { describe, expect, it } from "vitest";
import {
  createUiState,
  heldRoadPreviewVisible,
  type DragGesture,
  type UiState,
} from "../../src/ui/uiState";

describe("createUiState road UX defaults", () => {
  it("defaults roadPreset to twoWay, compact roundabout size, and drag to null", () => {
    const ui = createUiState();
    expect(ui.roadPreset).toBe("twoWay");
    expect(ui.roundaboutSize).toBe("compact2x2");
    expect(ui.drag).toBeNull();
    expect(ui.selectedArea).toBeNull();
  });
});

describe("createUiState build menu defaults", () => {
  it("defaults command destinations and build drill-down to null", () => {
    const ui = createUiState();
    expect(ui).toMatchObject({
      activeTool: "inspect",
      activeCommandDestination: null,
      activeBuildGroup: null,
    });
    expect("activeHudCategory" in ui).toBe(false);
    expect("buildCategory" in ui).toBe(false);
  });

  it("starts the goals card fold choice unchosen", () => {
    expect(createUiState().goalsCardFolded).toBeNull();
  });
});

describe("heldRoadPreviewVisible", () => {
  const drag = (
    tool: "road" | "track" | "remove" | "removeTrack" | "area",
  ): DragGesture =>
    tool === "area"
      ? {
          tool,
          area: "residential",
          start: { x: 1, y: 1 },
          current: { x: 3, y: 1 },
        }
      : { tool, start: { x: 1, y: 1 }, current: { x: 3, y: 1 } };

  it("is visible mid-drag for every non-area tool", () => {
    for (const tool of ["road", "track", "remove", "removeTrack"] as const) {
      const ui: UiState = { ...createUiState(), drag: drag(tool) };
      expect(heldRoadPreviewVisible(ui)).toBe(true);
    }
  });

  it("is hidden mid-drag for area paints, which return before the held preview", () => {
    const ui: UiState = { ...createUiState(), drag: drag("area") };
    expect(heldRoadPreviewVisible(ui)).toBe(false);
  });

  it("is visible idle only while a road-family tool is armed", () => {
    for (const tool of [
      "road",
      "track",
      "roundabout",
      "remove",
      "removeTrack",
    ] as const) {
      const ui: UiState = { ...createUiState(), activeTool: tool };
      expect(heldRoadPreviewVisible(ui)).toBe(true);
    }
  });

  it("is hidden idle in inspect mode, so a retained preview cannot shadow arrows", () => {
    const ui: UiState = { ...createUiState(), activeTool: "inspect" };
    expect(heldRoadPreviewVisible(ui)).toBe(false);
  });
});
