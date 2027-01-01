import { render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import MapTextOverlay, * as overlayModule from "../../src/components/MapTextOverlay.svelte";
import {
  BOARD_FRAME_OUTSET_PX,
  getBoardTransform,
  GOALS_CARD_MARGIN,
  GOALS_CARD_MIN_MAP_WIDTH,
  GOALS_CARD_WIDTH,
  HUD_INSET,
  tileSize,
  type Camera,
} from "../../src/render/boardTransform";
import {
  addTestBusRoute,
  addTestBusStop,
  createTestGameState,
} from "../helpers/gameState";
import { createDraft } from "../../src/ui/routeDraft";
import { createUiState, type UiState } from "../../src/ui/uiState";
import type { TransitPath } from "../../src/domain/types";
import {
  pointsOnColumn,
  pointsOnRow,
  withRoads,
  withTracks,
} from "../helpers/mapFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

// Pin the overlay's measured CSS box. The default makes the framed board 1:1
// inside the safe viewport; inset cases pass a width that can reserve the card.
function pinOverlayBox(
  width = 28 * tileSize + 2 * BOARD_FRAME_OUTSET_PX,
): void {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
    18 * tileSize +
      2 * BOARD_FRAME_OUTSET_PX +
      HUD_INSET.top +
      HUD_INSET.bottom,
  );
}

async function renderOverlay(
  state = createTestGameState(),
  ui?: Partial<UiState>,
  camera: Camera | null = null,
  width?: number,
) {
  pinOverlayBox(width);
  const mergedUi = { ...createUiState(), ...ui };
  const result = render(MapTextOverlay, {
    props: { state, ui: mergedUi, camera },
  });
  await tick();
  return result;
}

function expectLeaderReachesLabel(label: HTMLElement, leader: HTMLElement) {
  const rotation = /rotate\(([^)]+)rad\)/.exec(leader.style.transform);
  expect(rotation).not.toBeNull();
  const angle = Number(rotation?.[1]);
  const length = parseFloat(leader.style.width);
  const endX = parseFloat(leader.style.left) + Math.cos(angle) * length;
  const endY = parseFloat(leader.style.top) + Math.sin(angle) * length;
  const labelLeft = parseFloat(label.style.left);
  const labelTop = parseFloat(label.style.top);
  const labelWidth = parseFloat(label.style.width);
  expect(labelWidth).toBeGreaterThan(0);
  expect(endX).toBeGreaterThanOrEqual(labelLeft - 0.5);
  expect(endX).toBeLessThanOrEqual(labelLeft + labelWidth + 0.5);
  expect(endY).toBeGreaterThanOrEqual(labelTop - 0.5);
  expect(endY).toBeLessThanOrEqual(labelTop + 22.5);
}

function pathThrough(
  from: { x: number; y: number },
  to: { x: number; y: number },
): TransitPath {
  return {
    kind: "road",
    steps: [
      {
        position: from,
        enteringHeading: "east",
        leavingHeading: "east",
        movement: "straight",
        geometry: { kind: "line", from, to },
        travelSeconds: 1,
      },
    ],
    totalTravelSeconds: 1,
  };
}

function brokenChapterState(
  stops: [{ x: number; y: number }, { x: number; y: number }],
  failureReason: "networkDisconnected" | "roadCut" = "networkDisconnected",
) {
  const base = createTestGameState();
  return {
    ...base,
    transit: {
      ...base.transit,
      stops: stops.map((position, index) => ({
        id: index === 0 ? "a" : "b",
        kind: "busStop" as const,
        status: "present" as const,
        position,
        platforms: [],
      })),
      routes: [
        {
          id: "route-001",
          name: "Route 1",
          color: "#e04f39",
          stopIds: ["a", "b"],
          vehicleIds: [],
          active: true,
          pattern: "loop" as const,
          revision: 1,
          legs: [
            {
              fromWaypointId: "a",
              toWaypointId: "b",
              direction: "loop" as const,
              kind: "service" as const,
              status: "networkDisconnected" as const,
              currentPath: null,
              lastValidPath: null,
              estimatedSeconds: null,
              failureReason,
            },
          ],
          pathBroken: true,
          targetHeadwaySeconds: null,
          serviceMetrics: null,
        },
      ],
    },
    chapter: {
      id: "westEnd" as const,
      goals: [
        { kind: "streets" as const, met: false, value: 0, target: 3 },
        { kind: "residents" as const, met: false, value: 0, target: 80 },
        { kind: "transitShare" as const, met: false, value: 0, target: 50 },
      ],
      finished: false,
      growthWaitingForJobs: false,
    },
  };
}

describe("MapTextOverlay", () => {
  it("keeps a name longer than its street inside the map", async () => {
    const state = withRoads(createTestGameState(), [
      { x: 6, y: 16 },
      { x: 6, y: 17 },
    ]);
    await renderOverlay({
      ...state,
      mapNames: [
        {
          name: "Burrard Street",
          kind: "street",
          from: { x: 6, y: 16 },
          to: { x: 6, y: 17 },
        },
      ],
    });
    const top = parseFloat(screen.getByText("Burrard St").style.top);
    const mapBottom = HUD_INSET.top + BOARD_FRAME_OUTSET_PX + 18 * tileSize;
    // The turned label is about 70 px long; its street is two 32 px tiles.
    expect(top + 35).toBeLessThanOrEqual(mapBottom);
    expect(top).toBeGreaterThan(mapBottom - 40);
  });

  it("renders no labels for a resting inspect state", async () => {
    await renderOverlay();
    const overlay = screen.getByTestId("map-text-overlay");
    expect(overlay.querySelectorAll(".map-text-item")).toHaveLength(0);
    expect(screen.queryByTestId("map-text-cursor-readout")).toBeNull();
  });

  it("renders the armed-tool cursor badge above the hover tile", async () => {
    await renderOverlay(createTestGameState(), {
      activeTool: "road",
      hoverTile: { x: 2, y: 3 },
    });

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge).not.toBeNull();
    expect(badge.textContent).toContain("Street");
    // Tile center horizontally, tile top vertically (translate lifts it up).
    expect(badge.style.left).toBe(
      `${BOARD_FRAME_OUTSET_PX + 2 * tileSize + tileSize / 2}px`,
    );
    expect(badge.style.top).toBe(
      `${BOARD_FRAME_OUTSET_PX + 3 * tileSize + HUD_INSET.top}px`,
    );
    expect(badge.classList.contains("map-text-below")).toBe(false);
    // The short badge fits centered around its anchor, so neither edge
    // side-class applies; max-width is the room a centered label may take
    // (2 × distance to the nearer edge minus the 8px margin).
    expect(badge.classList.contains("map-text-side-left")).toBe(false);
    expect(badge.classList.contains("map-text-side-right")).toBe(false);
    expect(badge.style.maxWidth).toBe(
      `${2 * (BOARD_FRAME_OUTSET_PX + 2 * tileSize + tileSize / 2 - 8)}px`,
    );
  });

  it("anchors the no-hover track cue to the safe viewport, not the map", async () => {
    await renderOverlay(
      createTestGameState(),
      { activeTool: "track" },
      { zoom: 2, center: { x: 7, y: 6.5 } },
    );

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.textContent).toBe("⦿ Track · Drag at least two tiles");
    expect(badge.style.left).toBe(`${14 * tileSize + BOARD_FRAME_OUTSET_PX}px`);
    expect(badge.style.top).toBe(`${HUD_INSET.top}px`);
    expect(badge.classList.contains("map-text-below")).toBe(true);
    expect(screen.getByTestId("map-text-cursor-readout").textContent).toBe(
      "Track, Drag at least two tiles",
    );
  });

  it("flips the badge below the tile on the top row", async () => {
    await renderOverlay(createTestGameState(), {
      activeTool: "road",
      hoverTile: { x: 2, y: 0 },
    });

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    // Below-placement anchors at the flipped-to tile bottom (row 0).
    expect(badge.style.top).toBe(
      `${BOARD_FRAME_OUTSET_PX + tileSize + HUD_INSET.top}px`,
    );
    expect(badge.classList.contains("map-text-below")).toBe(true);
    expect(badge.classList.contains("map-text-side-left")).toBe(false);
    expect(badge.classList.contains("map-text-side-right")).toBe(false);
  });

  it("flips a two-line metro badge below where a one-line badge still fits", async () => {
    // Row 1's tile top sits exactly one label-rise below the safe top: a
    // one-line badge still fits above it, but the metro train note's extra
    // line height pushes the flip threshold one line lower.
    const tracked = withTracks(createTestGameState(), [{ x: 2, y: 1 }]);
    await renderOverlay(tracked, {
      activeTool: "metroStation",
      hoverTile: { x: 2, y: 1 },
    });

    const metro = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(metro.querySelector(".map-text-note")?.textContent).toBe(
      "Trains $50,000 each + $2,500/day",
    );
    expect(screen.getByTestId("map-text-cursor-readout").textContent).toBe(
      "Metro Station, $25,000, Trains $50,000 each + $2,500/day",
    );
    expect(metro.classList.contains("map-text-below")).toBe(true);
    // Below-placement anchors at the tile bottom (row 1).
    expect(metro.style.top).toBe(
      `${BOARD_FRAME_OUTSET_PX + 2 * tileSize + HUD_INSET.top}px`,
    );

    document.body.innerHTML = "";
    await renderOverlay(createTestGameState(), {
      activeTool: "road",
      hoverTile: { x: 3, y: 1 },
    });
    const road = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(road.querySelector(".map-text-note")).toBeNull();
    expect(road.classList.contains("map-text-below")).toBe(false);
  });

  it("hugs the roomier side when the metro note is the longer line", async () => {
    // Column 3 is where the centred estimate fits the main line but not the
    // note: derive both widths and the centred space from the component's own
    // constants so a retune cannot silently void the case. Track on the
    // hovered tile keeps the badge free of a "Needs metro track" reason —
    // untracked, that reason would lengthen the main line past the note and
    // the side flip would pass without exercising the note branch.
    // tsc resolves "*.svelte" through an ambient shim exposing only the
    // default export, so read the module script's real runtime constants
    // through a numeric guard instead of a type assertion.
    const numericOverlayExport = (
      name: "CHAR_PX" | "EDGE_PX" | "PAD_PX",
    ): number => {
      const value: unknown = Reflect.get(overlayModule, name);
      if (typeof value !== "number") {
        throw new TypeError(`MapTextOverlay export ${name} is not a number`);
      }
      return value;
    };
    const CHAR_PX = numericOverlayExport("CHAR_PX");
    const EDGE_PX = numericOverlayExport("EDGE_PX");
    const PAD_PX = numericOverlayExport("PAD_PX");
    const mainLine = "⦿ Metro Station · $25,000";
    const mainWidth = mainLine.length * CHAR_PX + PAD_PX;
    const noteWidth =
      "Trains $50,000 each + $2,500/day".length * CHAR_PX + PAD_PX;
    const anchorLeft = BOARD_FRAME_OUTSET_PX + 3 * tileSize + tileSize / 2;
    const boardWidth = 28 * tileSize + 2 * BOARD_FRAME_OUTSET_PX;
    const spaceLeft = Math.max(0, anchorLeft - EDGE_PX);
    const spaceRight = Math.max(0, boardWidth - anchorLeft - EDGE_PX);
    const spaceCenter = Math.max(0, Math.min(2 * spaceLeft, 2 * spaceRight));
    expect(mainWidth).toBeLessThanOrEqual(spaceCenter);
    expect(noteWidth).toBeGreaterThan(spaceCenter);

    const tracked = withTracks(createTestGameState(), [{ x: 3, y: 8 }]);
    await renderOverlay(tracked, {
      activeTool: "metroStation",
      hoverTile: { x: 3, y: 8 },
    });

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.textContent).toContain(mainLine);
    expect(badge.querySelector(".map-text-reason")).toBeNull();
    expect(badge.classList.contains("map-text-danger")).toBe(false);
    expect(badge.querySelector(".map-text-note")?.textContent).toBe(
      "Trains $50,000 each + $2,500/day",
    );
    expect(badge.classList.contains("map-text-side-left")).toBe(true);
    expect(badge.classList.contains("map-text-side-right")).toBe(false);
  });

  it("flips a second-row badge whose tile is shorter than the badge", async () => {
    // Half-size framed box: 16px tiles, so a row-1 badge would rise past
    // the top.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      14 * tileSize + BOARD_FRAME_OUTSET_PX,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      9 * tileSize + BOARD_FRAME_OUTSET_PX + HUD_INSET.top + HUD_INSET.bottom,
    );
    render(MapTextOverlay, {
      props: {
        state: createTestGameState(),
        ui: {
          ...createUiState(),
          activeTool: "road",
          hoverTile: { x: 2, y: 1 },
        },
        camera: null,
      },
    });
    await tick();

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.classList.contains("map-text-below")).toBe(true);
    expect(badge.style.top).toBe(
      `${tileSize + HUD_INSET.top + BOARD_FRAME_OUTSET_PX / 2}px`,
    );
  });

  it("follows the camera and flips on the top visible row", async () => {
    // Zoom 2 on the pinned 28x18 box: 64px tiles; the framed safe height
    // puts the view top at world row 1.75, so row 3's top lands e + one
    // zoomed tile below HUD_INSET.top.
    await renderOverlay(
      createTestGameState(),
      { activeTool: "road", hoverTile: { x: 2, y: 3 } },
      { zoom: 2, center: { x: 7, y: 6.5 } },
    );

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    // The framed safe width clamps the zoomed center to the left safe edge,
    // so offsetX is 0 and the badge sits at the unshifted zoomed position.
    expect(badge.style.left).toBe(`${2.5 * 2 * tileSize}px`);
    expect(badge.style.top).toBe(
      `${BOARD_FRAME_OUTSET_PX + (3 - 2) * 2 * tileSize + HUD_INSET.top}px`,
    );
    expect(badge.classList.contains("map-text-below")).toBe(false);

    document.body.innerHTML = "";
    await renderOverlay(
      createTestGameState(),
      { activeTool: "road", hoverTile: { x: 2, y: 1 } },
      { zoom: 2, center: { x: 7, y: 6.5 } },
    );
    const topRow = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(topRow.classList.contains("map-text-below")).toBe(true);

    // When the top of a tile is just below HUD_INSET.top, the label must still
    // flip below so it never rises into the topbar.
    document.body.innerHTML = "";
    await renderOverlay(
      createTestGameState(),
      { activeTool: "road", hoverTile: { x: 2, y: 2 } },
      { zoom: 2, center: { x: 7, y: 6.5 } },
    );
    const nearTopbar = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    // Tile row 2 at zoom 2: tileTop = e + (2 - 2) * 64 + HUD_INSET.top.
    // That sits just below the 72px topbar; rising would put it under the HUD.
    expect(nearTopbar.classList.contains("map-text-below")).toBe(true);
    expect(Number.parseFloat(nearTopbar.style.top)).toBeGreaterThanOrEqual(
      HUD_INSET.top + tileSize,
    );
  });

  it("renders Rust preview feedback in the cursor badge", async () => {
    const ui: Partial<UiState> = {
      activeTool: "road",
      hoverTile: { x: 4, y: 4 },
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        changedTiles: [
          { x: 1, y: 4 },
          { x: 2, y: 4 },
        ],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 96,
        warnings: [],
        routeImpacts: [],
        rejection: null,
      },
    };
    await renderOverlay(createTestGameState(), ui);

    const feedback = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(feedback).not.toBeNull();
    expect(
      screen.getByTestId("map-text-overlay").querySelectorAll(".map-text-item"),
    ).toHaveLength(1);
    expect(feedback.textContent).toBe("⦿ Street · $96");
    expect(feedback.style.left).toBe(
      `${BOARD_FRAME_OUTSET_PX + 4 * tileSize + tileSize / 2}px`,
    );
  });

  it("shows rejected preview details with warning styling", async () => {
    await renderOverlay(createTestGameState(), {
      activeTool: "road",
      hoverTile: { x: 4, y: 4 },
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        changedTiles: [],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 96,
        warnings: [],
        routeImpacts: [],
        rejection: { code: "blockedTile", context: {} },
      },
    });

    const feedback = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(feedback.textContent).toBe("⦿ Street · That tile is blocked. ⊘");
    expect(feedback.textContent).not.toContain("$96");
    expect(feedback.classList.contains("map-text-warning")).toBe(true);
    // The readout speaks the same preview in words, not glyphs.
    expect(screen.getByTestId("map-text-cursor-readout").textContent).toBe(
      "Street, That tile is blocked. Cannot place.",
    );
  });

  it("hugs the board edge side that leaves the most room for a long badge", async () => {
    const rejection = {
      generation: 1,
      changedTiles: [] as never[],
      skippedTiles: [] as never[],
      authoredTiles: [] as never[],
      generatedStructures: [] as never[],
      cost: 0,
      warnings: [] as never[],
      routeImpacts: [] as never[],
      rejection: { code: "blockedTile" as const, context: {} },
    };
    // Right edge: only 16px of room to the right, so the label ends at the
    // anchor and stretches left with a bounded max-width.
    await renderOverlay(createTestGameState(), {
      activeTool: "road",
      hoverTile: { x: 27, y: 4 },
      roadPreviewGeneration: 1,
      roadMutationPreview: rejection,
    });
    let badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.style.left).toBe(
      `${BOARD_FRAME_OUTSET_PX + 27.5 * tileSize}px`,
    );
    expect(badge.classList.contains("map-text-side-right")).toBe(true);
    expect(badge.style.maxWidth).toBe(
      `${BOARD_FRAME_OUTSET_PX + 27.5 * tileSize - 8}px`,
    );

    document.body.innerHTML = "";
    // Left edge: the mirror image — the label starts at the anchor.
    await renderOverlay(createTestGameState(), {
      activeTool: "road",
      hoverTile: { x: 0, y: 4 },
      roadPreviewGeneration: 1,
      roadMutationPreview: rejection,
    });
    badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.style.left).toBe(
      `${BOARD_FRAME_OUTSET_PX + 0.5 * tileSize}px`,
    );
    expect(badge.classList.contains("map-text-side-left")).toBe(true);
    expect(badge.style.maxWidth).toBe(
      `${28 * tileSize + 2 * BOARD_FRAME_OUTSET_PX - (BOARD_FRAME_OUTSET_PX + 0.5 * tileSize) - 8}px`,
    );
  });

  it("renders the catalog price on the stop-tool badge and its readout", async () => {
    // Two connected road tiles: a lone road is not usable_road for stop
    // access under the Rust parity rules.
    await renderOverlay(
      withRoads(createTestGameState(), [
        { x: 4, y: 5 },
        { x: 4, y: 6 },
      ]),
      {
        activeTool: "busStop",
        hoverTile: { x: 4, y: 4 },
      },
    );

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.textContent).toBe("⦿ Bus Stop · $2,000");
    expect(badge.classList.contains("map-text-warning")).toBe(false);
    expect(screen.getByTestId("map-text-cursor-readout").textContent).toBe(
      "Bus Stop, $2,000",
    );
  });

  it("renders the failure reason in a danger span on an invalid badge", async () => {
    // No adjacent road anywhere near the hover tile.
    await renderOverlay(createTestGameState(), {
      activeTool: "busStop",
      hoverTile: { x: 10, y: 10 },
    });

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.classList.contains("map-text-danger")).toBe(true);
    expect(badge.classList.contains("map-text-warning")).toBe(false);
    expect(badge.textContent).toBe(
      "⊘ Bus Stop · $2,000 · Needs a connected road nearby",
    );
    const reason = badge.querySelector(".map-text-reason");
    expect(reason?.textContent).toBe("Needs a connected road nearby");
    // The spoken readout carries the same reason without the glyphs.
    expect(screen.getByTestId("map-text-cursor-readout").textContent).toBe(
      "Bus Stop, $2,000, Needs a connected road nearby",
    );
    // The ⊘ invalid marker keeps its literal glyph — no CSS bullseye.
    expect(badge.querySelector(".map-text-dot")).toBeNull();
  });

  it("keeps exact badge text while drawing the ⦿ marker as a CSS dot", async () => {
    await renderOverlay(createTestGameState(), {
      activeTool: "area",
      selectedArea: "residential",
      hoverTile: { x: 8, y: 8 },
    });

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    // U+29BF has no font coverage on Linux: the glyph stays in an sr-only
    // span so textContent is byte-identical, and .map-text-dot draws the
    // visible bullseye ahead of the unchanged remainder.
    expect(badge.textContent).toBe("⦿ Residential zone · Free");
    const dot = badge.querySelector(".map-text-dot");
    expect(dot).not.toBeNull();
    expect(dot).toHaveAttribute("aria-hidden", "true");
    expect(dot?.textContent).toBe("");
    expect(badge.querySelector(".sr-only")?.textContent).toBe("⦿");
  });

  it("mirrors the preview badge in a non-live accessible readout", async () => {
    await renderOverlay(createTestGameState(), {
      activeTool: "road",
      hoverTile: { x: 4, y: 4 },
      roadPreviewGeneration: 1,
      roadMutationPreview: {
        generation: 1,
        changedTiles: [{ x: 1, y: 4 }],
        skippedTiles: [],
        authoredTiles: [],
        generatedStructures: [],
        cost: 96,
        warnings: [],
        routeImpacts: [],
        rejection: null,
      },
    });

    // The visual badge sits inside the aria-hidden overlay; this readout
    // keeps the same preview details reachable for assistive tech without a
    // live region announcing every hover change — and speaks words, not the
    // decorative glyphs.
    const readout = screen.getByTestId("map-text-cursor-readout");
    expect(readout.closest('[aria-hidden="true"]')).toBeNull();
    expect(readout).not.toHaveAttribute("aria-live");
    expect(readout).not.toHaveAttribute("role", "status");
    expect(readout.textContent).toBe("Street, $96");
  });

  it("renders numbered route waypoints centered on their nodes", async () => {
    let state = createTestGameState();
    state = addTestBusStop(state, { x: 1, y: 1 });
    state = addTestBusStop(state, { x: 4, y: 1 });
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);

    await renderOverlay(state, {
      activeTool: "busRoute",
      routeDraft: {
        ...createDraft("bus", 1),
        waypointIds: ["stop-001", "stop-002"],
        selectedIndex: null,
        interaction: "append",
        generation: 1,
        previewPending: false,
        preview: null,
      },
    });

    const numbers = [
      ...document.querySelectorAll('.map-text-item[data-kind="routeWaypoint"]'),
    ] as HTMLElement[];
    expect(numbers.map((node) => node.textContent)).toEqual(["1", "2"]);
    expect(numbers[0]!.style.left).toBe(
      `${BOARD_FRAME_OUTSET_PX + 1 * tileSize + tileSize / 2}px`,
    );
    expect(numbers[0]!.style.top).toBe(
      `${BOARD_FRAME_OUTSET_PX + 1 * tileSize + tileSize / 2 + HUD_INSET.top}px`,
    );
    // Non-cursor labels never get the cursor badge's CSS marker.
    expect(document.querySelector(".map-text-dot")).toBeNull();
  });

  it("measures the shared board box reactively on resize", async () => {
    const { component } = await renderOverlay(createTestGameState(), {
      activeTool: "road",
      hoverTile: { x: 2, y: 3 },
    });
    void component;
    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.style.left).toBe(
      `${BOARD_FRAME_OUTSET_PX + 2 * tileSize + tileSize / 2}px`,
    );
  });

  it("re-measures through ResizeObserver when the board box changes", async () => {
    // jsdom has no ResizeObserver; stub a minimal one and fire it after
    // shrinking the measured box so the transform re-derives from the new
    // CSS size.
    const callbacks: ResizeObserverCallback[] = [];
    class FakeResizeObserver implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    pinOverlayBox();
    const { unmount } = render(MapTextOverlay, {
      props: {
        state: createTestGameState(),
        ui: {
          ...createUiState(),
          activeTool: "road",
          hoverTile: { x: 2, y: 3 },
        },
        camera: null,
      },
    });
    await tick();

    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.style.left).toBe(
      `${BOARD_FRAME_OUTSET_PX + 2 * tileSize + tileSize / 2}px`,
    );

    // Shrink the box to half the map: the transform letterboxes, so the same
    // anchor lands at a smaller left offset.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      14 * tileSize + BOARD_FRAME_OUTSET_PX,
    );
    for (const callback of callbacks) {
      callback([], {} as ResizeObserver);
    }
    await tick();
    // Framed board halves to scale 0.5 with an e/2 letterbox:
    // left = e/2 + (2 + 0.5) * 32 * 0.5.
    expect(badge.style.left).toBe(`${BOARD_FRAME_OUTSET_PX / 2 + 40}px`);

    unmount();
    vi.unstubAllGlobals();
  });

  it("tears down cleanly on unmount", async () => {
    const { unmount } = await renderOverlay(createTestGameState(), {
      activeTool: "road",
      hoverTile: { x: 2, y: 3 },
    });
    expect(() => unmount()).not.toThrow();
  });

  it("aligns labels and street names with the inset board", async () => {
    const box = {
      width: GOALS_CARD_MIN_MAP_WIDTH,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const inset = GOALS_CARD_WIDTH + GOALS_CARD_MARGIN * 2;
    const chapter = {
      id: "westEnd" as const,
      goals: [
        { kind: "streets" as const, met: false, value: 0, target: 3 },
        { kind: "residents" as const, met: false, value: 0, target: 80 },
        {
          kind: "transitShare" as const,
          met: false,
          value: 0,
          target: 50,
        },
      ],
      finished: false,
      growthWaitingForJobs: false,
    };
    const state = {
      ...withRoads(createTestGameState({ chapter }), pointsOnRow(3, 2, 20)),
      mapNames: [
        {
          name: "Davie Street",
          kind: "street" as const,
          from: { x: 2, y: 3 },
          to: { x: 20, y: 3 },
        },
      ],
    };
    await renderOverlay(
      state,
      { activeTool: "road", hoverTile: { x: 5, y: 3 }, goalsCardFolded: false },
      null,
      GOALS_CARD_MIN_MAP_WIDTH,
    );
    const transform = getBoardTransform(
      { ...box, leftInset: inset },
      state.map,
      null,
    );
    const tilePx = tileSize * transform.scale;
    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.style.left).toBe(`${transform.offsetX + 5.5 * tilePx}px`);
    expect(badge.style.top).toBe(`${transform.offsetY + 3 * tilePx}px`);
    const name = document.querySelector(".map-name") as HTMLElement;
    expect(name).not.toBeNull();
    expect(name.style.left).toBe(`${transform.offsetX + 11.5 * tilePx}px`);
    expect(parseFloat(name.style.left)).toBeGreaterThan(inset);
  });

  it("keeps street names and cursor badges out from under the open card", async () => {
    const inset = GOALS_CARD_WIDTH + GOALS_CARD_MARGIN * 2;
    const chapter = {
      id: "westEnd" as const,
      goals: [
        { kind: "streets" as const, met: false, value: 0, target: 3 },
        { kind: "residents" as const, met: false, value: 0, target: 80 },
        {
          kind: "transitShare" as const,
          met: false,
          value: 0,
          target: 50,
        },
      ],
      finished: false,
      growthWaitingForJobs: false,
    };
    const state = {
      ...withRoads(createTestGameState({ chapter }), pointsOnColumn(0, 0, 17)),
      mapNames: [
        {
          name: "Burrard Street",
          kind: "street" as const,
          from: { x: 0, y: 0 },
          to: { x: 0, y: 17 },
        },
      ],
    };
    const camera: Camera = { zoom: 2, center: { x: 8.3, y: 9 } };
    // Height-limited when folded, width-limited when the open card takes room:
    // the open view starts farther into the map, hiding the leftmost street.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
    const ui = createUiState();
    const { unmount } = render(MapTextOverlay, {
      props: {
        state,
        ui: {
          ...ui,
          activeTool: "road",
          hoverTile: { x: 0, y: 8 },
          goalsCardFolded: false,
        },
        camera,
      },
    });
    await tick();

    expect(document.querySelector(".map-name")).toBeNull();
    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(parseFloat(badge.style.left)).toBe(inset + 8);

    unmount();
    document.body.innerHTML = "";
    render(MapTextOverlay, {
      props: {
        state,
        ui: {
          ...ui,
          activeTool: "road",
          hoverTile: { x: 0, y: 8 },
          goalsCardFolded: true,
        },
        camera,
      },
    });
    await tick();
    expect(document.querySelector(".map-name")).not.toBeNull();
    const foldedBadge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(parseFloat(foldedBadge.style.left)).toBe(8);
  });

  it("reserves no inset in a non-chapter city", async () => {
    const box = {
      width: 28 * tileSize + 2 * BOARD_FRAME_OUTSET_PX,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const state = createTestGameState();
    await renderOverlay(
      state,
      { activeTool: "road", hoverTile: { x: 5, y: 3 }, goalsCardFolded: false },
      null,
    );
    const transform = getBoardTransform(box, state.map, null);
    const badge = document.querySelector(
      '.map-text-item[data-kind="cursorBadge"]',
    ) as HTMLElement;
    expect(badge.style.left).toBe(
      `${transform.offsetX + 5.5 * tileSize * transform.scale}px`,
    );
  });

  it("clips a partially visible horizontal street name at the safe left edge", async () => {
    const inset = GOALS_CARD_WIDTH + GOALS_CARD_MARGIN * 2;
    const chapter = {
      id: "westEnd" as const,
      goals: [
        { kind: "streets" as const, met: false, value: 0, target: 3 },
        { kind: "residents" as const, met: false, value: 0, target: 80 },
        {
          kind: "transitShare" as const,
          met: false,
          value: 0,
          target: 50,
        },
      ],
      finished: false,
      growthWaitingForJobs: false,
    };
    const state = {
      ...withRoads(createTestGameState({ chapter }), pointsOnRow(8, 0, 27)),
      mapNames: [
        {
          name: "West Georgia Street",
          kind: "street" as const,
          from: { x: 0, y: 8 },
          to: { x: 27, y: 8 },
        },
      ],
    };
    const camera: Camera = { zoom: 2, center: { x: 20.75, y: 9 } };
    await renderOverlay(
      state,
      { activeTool: "inspect", goalsCardFolded: false },
      camera,
      GOALS_CARD_MIN_MAP_WIDTH,
    );
    const name = document.querySelector(".map-name") as HTMLElement;
    expect(name).not.toBeNull();
    expect(name.textContent).toBe("West Georgia St");
    const centerLeft = parseFloat(name.style.left);
    // The label's centre is inside the safe area, but its rendered left edge
    // still crosses under the open card; the overlay clips it at the inset.
    expect(centerLeft).toBeGreaterThan(inset);
    expect(centerLeft - (name.textContent!.length * 7) / 2).toBeLessThan(inset);
    const overlay = screen.getByTestId("map-text-overlay");
    expect(overlay.style.clipPath).toBe("");
    const nameLayer = document.querySelector(".map-name-layer") as HTMLElement;
    expect(nameLayer).not.toBeNull();
    expect(nameLayer.style.clipPath).toBe(`inset(0 0 0 ${inset}px)`);
  });

  it("keeps a waypoint number visible left of the inset below the card", async () => {
    const inset = GOALS_CARD_WIDTH + GOALS_CARD_MARGIN * 2;
    const chapter = {
      id: "westEnd" as const,
      goals: [
        { kind: "streets" as const, met: false, value: 0, target: 3 },
        { kind: "residents" as const, met: false, value: 0, target: 80 },
        {
          kind: "transitShare" as const,
          met: false,
          value: 0,
          target: 50,
        },
      ],
      finished: false,
      growthWaitingForJobs: false,
    };
    let state = createTestGameState({ chapter });
    state = addTestBusStop(state, { x: 12, y: 12 });
    state = addTestBusStop(state, { x: 14, y: 12 });
    state = addTestBusRoute(state, ["stop-001", "stop-002"]);
    const routeDraft = {
      ...createDraft("bus", 1),
      waypointIds: ["stop-001", "stop-002"],
      selectedIndex: null,
      interaction: "append" as const,
      generation: 1,
      previewPending: false,
      preview: null,
    };
    const camera: Camera = { zoom: 2, center: { x: 20.75, y: 8 } };
    await renderOverlay(
      state,
      { activeTool: "busRoute", routeDraft, goalsCardFolded: false },
      camera,
      GOALS_CARD_MIN_MAP_WIDTH,
    );
    const number = document.querySelector(
      '.map-text-item[data-kind="routeWaypoint"]',
    ) as HTMLElement;
    expect(number).not.toBeNull();
    const box = {
      width: GOALS_CARD_MIN_MAP_WIDTH,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const transform = getBoardTransform(
      { ...box, leftInset: inset },
      state.map,
      camera,
    );
    const tilePx = tileSize * transform.scale;
    expect(number.style.left).toBe(`${transform.offsetX + 12.5 * tilePx}px`);
    expect(number.style.top).toBe(`${transform.offsetY + 12.5 * tilePx}px`);
    // The visible handle sits left of the inset but below the card; its
    // number stays unclipped and centred on that handle.
    expect(parseFloat(number.style.left)).toBeLessThan(inset);
    expect(parseFloat(number.style.top)).toBeGreaterThan(400);
    expect(number.closest("[style*='clip-path']")).toBeNull();
    expect(screen.getByTestId("map-text-overlay").style.clipPath).toBe("");
  });

  it("keeps a failed-leg label for a marker centre inside the top safe edge", async () => {
    const base = createTestGameState();
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: ["a", "b"].map((id, index) => ({
          id,
          kind: "busStop" as const,
          status: "present" as const,
          position: { x: 1 + index * 4, y: 1 },
          platforms: [],
        })),
        routes: [
          {
            id: "route-001",
            name: "Route 1",
            color: "#e04f39",
            stopIds: ["a", "b"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [
              {
                fromWaypointId: "a",
                toWaypointId: "b",
                direction: "loop" as const,
                kind: "service" as const,
                status: "networkDisconnected" as const,
                currentPath: null,
                lastValidPath: null,
                estimatedSeconds: null,
                failureReason: "networkDisconnected" as const,
              },
            ],
            pathBroken: true,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(464);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(504);
    const camera: Camera = { zoom: 2, center: { x: 9, y: 6.125 } };
    render(MapTextOverlay, {
      props: {
        state,
        ui: { ...createUiState(), selectedRouteId: "route-001" },
        camera,
      },
    });
    await tick();
    const transform = getBoardTransform(
      { width: 464, height: 504 },
      state.map,
      camera,
    );
    const markerCenterY = transform.offsetY + 1.5 * tileSize * transform.scale;
    const tileTop = transform.offsetY + 1 * tileSize * transform.scale;
    // The marker centre is inside the safe area while the tile top is under
    // the top HUD band; the label flips below the tile into view.
    expect(markerCenterY).toBeCloseTo(76, 6);
    expect(tileTop).toBeCloseTo(60, 6);
    const failure = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(failure).not.toBeNull();
    expect(failure.classList.contains("map-text-below")).toBe(true);
    expect(failure.style.left).toBe(
      `${transform.offsetX + 3.5 * tileSize * transform.scale}px`,
    );
    expect(parseFloat(failure.style.top)).toBeCloseTo(92, 6);
    expect(parseFloat(failure.style.top)).toBeGreaterThanOrEqual(HUD_INSET.top);
  });

  it("hides off-screen route failures instead of clamping them into view", async () => {
    const base = createTestGameState();
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: ["a", "b"].map((id, index) => ({
          id,
          kind: "busStop" as const,
          status: "present" as const,
          position: { x: 1 + index * 4, y: 1 },
          platforms: [],
        })),
        routes: [
          {
            id: "route-001",
            name: "Route 1",
            color: "#e04f39",
            stopIds: ["a", "b"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [
              {
                fromWaypointId: "a",
                toWaypointId: "b",
                direction: "loop" as const,
                kind: "service" as const,
                status: "networkDisconnected" as const,
                currentPath: null,
                lastValidPath: null,
                estimatedSeconds: null,
                failureReason: "networkDisconnected" as const,
              },
            ],
            pathBroken: true,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
    };
    const ui = { ...createUiState(), selectedRouteId: "route-001" };
    const { unmount } = await renderOverlay(state, ui, {
      zoom: 2,
      center: { x: 20, y: 9 },
    });
    expect(
      document.querySelector('.map-text-item[data-kind="routeFailure"]'),
    ).toBeNull();

    unmount();
    document.body.innerHTML = "";
    const visibleCamera: Camera = { zoom: 2, center: { x: 8, y: 4.75 } };
    await renderOverlay(state, ui, visibleCamera);
    const failure = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(failure).not.toBeNull();
    const transform = getBoardTransform(
      {
        width: 28 * tileSize + 2 * BOARD_FRAME_OUTSET_PX,
        height:
          18 * tileSize +
          2 * BOARD_FRAME_OUTSET_PX +
          HUD_INSET.top +
          HUD_INSET.bottom,
      },
      state.map,
      visibleCamera,
    );
    expect(failure.style.left).toBe(
      `${transform.offsetX + 3.5 * tileSize * transform.scale}px`,
    );
    expect(failure.style.top).toBe(
      `${transform.offsetY + 1 * tileSize * transform.scale}px`,
    );
  });

  it("keeps a failed-leg label visible below the goals card but hides it under the card", async () => {
    const inset = GOALS_CARD_WIDTH + GOALS_CARD_MARGIN * 2;
    const base = createTestGameState();
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: ["a", "b"].map((id, index) => ({
          id,
          kind: "busStop" as const,
          status: "present" as const,
          position: { x: 1 + index * 4, y: 12 },
          platforms: [],
        })),
        routes: [
          {
            id: "route-001",
            name: "Route 1",
            color: "#e04f39",
            stopIds: ["a", "b"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [
              {
                fromWaypointId: "a",
                toWaypointId: "b",
                direction: "loop" as const,
                kind: "service" as const,
                status: "networkDisconnected" as const,
                currentPath: null,
                lastValidPath: null,
                estimatedSeconds: null,
                failureReason: "networkDisconnected" as const,
              },
            ],
            pathBroken: true,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
      chapter: {
        id: "westEnd" as const,
        goals: [
          { kind: "streets" as const, met: false, value: 0, target: 3 },
          { kind: "residents" as const, met: false, value: 0, target: 80 },
          {
            kind: "transitShare" as const,
            met: false,
            value: 0,
            target: 50,
          },
        ],
        finished: false,
        growthWaitingForJobs: false,
      },
    };
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const camera: Camera = { zoom: 2, center: { x: 13.6, y: 6 } };
    const box = {
      width: GOALS_CARD_MIN_MAP_WIDTH,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const transform = getBoardTransform(
      { ...box, leftInset: inset },
      state.map,
      camera,
    );
    const markerX = transform.offsetX + 3.5 * tileSize * transform.scale;
    const markerY = transform.offsetY + 12.5 * tileSize * transform.scale;
    const card = { left: 16, top: 84, width: 300, height: 360 };
    expect(markerX).toBeLessThan(inset);
    expect(markerY).toBeGreaterThan(card.top + card.height);
    expect(markerY).toBeLessThan(box.height - HUD_INSET.bottom);

    pinOverlayBox(GOALS_CARD_MIN_MAP_WIDTH);
    const below = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: card },
    });
    await tick();
    const clear = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(clear).not.toBeNull();
    expect(clear.classList.contains("map-text-below")).toBe(false);
    expect(parseFloat(clear.style.top)).toBeCloseTo(
      transform.offsetY + 12 * tileSize * transform.scale,
    );
    below.unmount();
    document.body.innerHTML = "";

    // A marker just below the card is visible, but its normal label above
    // the tile would sit behind the card. Flip that label below the tile.
    const tileTop = transform.offsetY + 12 * tileSize * transform.scale;
    const tilePx = tileSize * transform.scale;
    const overlapCard = {
      ...card,
      height: Math.floor(tileTop - 12 - card.top),
    };
    expect(markerY).toBeGreaterThan(overlapCard.top + overlapCard.height);
    expect(markerY).toBeLessThan(box.height - HUD_INSET.bottom);
    pinOverlayBox(GOALS_CARD_MIN_MAP_WIDTH);
    const flipped = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: overlapCard },
    });
    await tick();
    const label = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(label).not.toBeNull();
    expect(label.classList.contains("map-text-below")).toBe(true);
    expect(parseFloat(label.style.top)).toBeCloseTo(tileTop + tilePx);
    expect(parseFloat(label.style.top) + 8).toBeGreaterThanOrEqual(
      overlapCard.top + overlapCard.height,
    );
    flipped.unmount();
    document.body.innerHTML = "";

    pinOverlayBox(GOALS_CARD_MIN_MAP_WIDTH);
    const covered = render(MapTextOverlay, {
      props: {
        state,
        ui,
        camera,
        occluder: { ...card, height: 700 },
      },
    });
    await tick();
    expect(
      document.querySelector('.map-text-item[data-kind="routeFailure"]'),
    ).toBeNull();
    covered.unmount();
  });

  it("keeps colliding failed-leg labels near markers far from the goals card", async () => {
    const baseState = brokenChapterState([
      { x: 19, y: 4 },
      { x: 21, y: 4 },
    ]);
    const route = baseState.transit.routes[0];
    const state = {
      ...baseState,
      transit: {
        ...baseState.transit,
        routes: [
          {
            ...route,
            legs: [0, 1, 2].map(() => ({ ...route.legs[0] })),
          },
        ],
      },
    };
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const box = { width: 1440, height: 900 };
    const card = { left: 16, top: 84, width: 300, height: 300 };
    const transform = getBoardTransform(
      { ...box, leftInset: 332 },
      state.map,
      null,
    );
    const tilePx = tileSize * transform.scale;
    const markerCenterY = transform.offsetY + 4.5 * tilePx;
    expect(transform.offsetX + 20.5 * tilePx).toBeGreaterThan(
      card.left + card.width,
    );

    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera: null, occluder: card },
    });
    await tick();
    const labels = [
      ...document.querySelectorAll('.map-text-item[data-kind="routeFailure"]'),
    ] as HTMLElement[];
    expect(labels).toHaveLength(3);
    const floating = labels.find((label) =>
      label.classList.contains("map-text-away"),
    );
    expect(floating).toBeDefined();
    const floatingTop = parseFloat(floating!.style.top);
    expect(Math.abs(floatingTop + 11 - markerCenterY)).toBeLessThan(40);
    expect(floatingTop).not.toBe(card.top + card.height + 8);
    unmount();
  });

  it("floats a wide failed-leg label near its marker when the card does not cover it", async () => {
    const state = brokenChapterState(
      [
        { x: 8, y: 14 },
        { x: 9, y: 14 },
      ],
      "roadCut",
    );
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const box = { width: 1440, height: 900 };
    const card = { left: 16, top: 84, width: 300, height: 300 };
    const transform = getBoardTransform(
      { ...box, leftInset: 332 },
      state.map,
      null,
    );
    const tilePx = tileSize * transform.scale;
    const tileTop = transform.offsetY + 14 * tilePx;
    // The marker sits clear of the card horizontally and vertically, so no
    // card-edge strip applies.
    expect(transform.offsetX + 9 * tilePx).toBeGreaterThan(
      card.left + card.width,
    );
    expect(tileTop - 30).toBeGreaterThan(card.top + card.height);

    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera: null, occluder: card },
    });
    await tick();
    const label = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(label).not.toBeNull();
    const estimatedWidth = (label.textContent?.length ?? 0) * 7.5 + 16;
    // Too wide for every anchored side at this inset position, but readable
    // at full width floating beside its own tile rather than at the card.
    expect(label.classList.contains("map-text-away")).toBe(true);
    expect(parseFloat(label.style.width)).toBeCloseTo(estimatedWidth);
    expect(Math.abs(parseFloat(label.style.top) - (tileTop - 30))).toBeLessThan(
      40,
    );
    expect(parseFloat(label.style.top)).not.toBe(card.top + card.height + 8);
    unmount();
  });

  it("moves a failed-leg label beside the goals card when neither tile side clears it", async () => {
    const base = createTestGameState();
    const state = {
      ...base,
      transit: {
        ...base.transit,
        stops: ["a", "b"].map((id, index) => ({
          id,
          kind: "busStop" as const,
          status: "present" as const,
          position: { x: 12 + index * 4, y: 12 },
          platforms: [],
        })),
        routes: [
          {
            id: "route-001",
            name: "Route 1",
            color: "#e04f39",
            stopIds: ["a", "b"],
            vehicleIds: [],
            active: true,
            pattern: "loop" as const,
            revision: 1,
            legs: [
              {
                fromWaypointId: "a",
                toWaypointId: "b",
                direction: "loop" as const,
                kind: "service" as const,
                status: "networkDisconnected" as const,
                currentPath: null,
                lastValidPath: null,
                estimatedSeconds: null,
                failureReason: "networkDisconnected" as const,
              },
            ],
            pathBroken: true,
            targetHeadwaySeconds: null,
            serviceMetrics: null,
          },
        ],
      },
      chapter: {
        id: "westEnd" as const,
        goals: [
          { kind: "streets" as const, met: false, value: 0, target: 3 },
          { kind: "residents" as const, met: false, value: 0, target: 80 },
          {
            kind: "transitShare" as const,
            met: false,
            value: 0,
            target: 50,
          },
        ],
        finished: false,
        growthWaitingForJobs: false,
      },
    };
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const camera: Camera = { zoom: 2, center: { x: 15.7, y: 12.5 } };
    // Narrower than the 959px inset threshold: the open card overlaps the map
    // without reserving a left inset.
    const box = {
      width: 860,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const transform = getBoardTransform(
      { ...box, leftInset: 0 },
      state.map,
      camera,
    );
    const tilePx = tileSize * transform.scale;
    const markerX = transform.offsetX + 14.5 * tilePx;
    const markerY = transform.offsetY + 12.5 * tilePx;
    const card = { left: 16, top: 84, width: 300, height: 360 };
    expect(markerX).toBeGreaterThan(card.left + card.width);
    expect(markerY).toBeGreaterThan(card.top);
    expect(markerY).toBeLessThan(card.top + card.height);

    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: card },
    });
    await tick();
    const label = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(label).not.toBeNull();
    // The centred label overlaps the card above and below; extending to the
    // right of the marker clears the card horizontally.
    expect(label.classList.contains("map-text-side-left")).toBe(true);
    expect(label.classList.contains("map-text-below")).toBe(false);
    expect(parseFloat(label.style.left)).toBeCloseTo(markerX);
    expect(parseFloat(label.style.left)).toBeGreaterThan(
      card.left + card.width,
    );
    expect(parseFloat(label.style.top)).toBeCloseTo(
      transform.offsetY + 12 * tilePx,
    );
    unmount();
  });

  it("keeps a near-top failed-leg label out of the top HUD and off the goals card", async () => {
    const state = brokenChapterState([
      { x: 12, y: 0 },
      { x: 16, y: 0 },
    ]);
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const camera: Camera = { zoom: 2, center: { x: 15.7, y: 5.2 } };
    const box = {
      width: 860,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const transform = getBoardTransform(
      { ...box, leftInset: 0 },
      state.map,
      camera,
    );
    const tilePx = tileSize * transform.scale;
    const markerX = transform.offsetX + 14.5 * tilePx;
    const markerY = transform.offsetY + 0.5 * tilePx;
    const tileTop = transform.offsetY;
    const card = { left: 16, top: 84, width: 300, height: 360 };
    expect(markerX).toBeGreaterThan(card.left + card.width);
    expect(markerY).toBeGreaterThanOrEqual(HUD_INSET.top);
    expect(markerY).toBeLessThan(card.top + card.height);
    expect(tileTop - 30).toBeLessThan(HUD_INSET.top);
    expect(tileTop + tilePx + 8).toBeGreaterThan(card.top);

    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: card },
    });
    await tick();
    const label = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(label).not.toBeNull();
    // Above the tile would clear the card but sit under the top HUD, so the
    // label stays below and extends to the right of the marker.
    expect(label.classList.contains("map-text-below")).toBe(true);
    expect(label.classList.contains("map-text-side-left")).toBe(true);
    expect(parseFloat(label.style.left)).toBeCloseTo(markerX);
    expect(parseFloat(label.style.left)).toBeGreaterThan(
      card.left + card.width,
    );
    expect(parseFloat(label.style.top)).toBeCloseTo(tileTop + tilePx);
    expect(parseFloat(label.style.top) + 8).toBeGreaterThanOrEqual(
      HUD_INSET.top,
    );
    unmount();
  });

  it("keeps a readable failed-leg label near the left edge beside the card", async () => {
    const state = brokenChapterState([
      { x: 1, y: 0 },
      { x: 5, y: 0 },
    ]);
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const camera: Camera = {
      zoom: 2,
      center: { x: 10.65, y: 5.2 },
      retained: true,
    };
    const box = {
      width: 860,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const transform = getBoardTransform(
      { ...box, leftInset: 0 },
      state.map,
      camera,
    );
    const tilePx = tileSize * transform.scale;
    const markerX = transform.offsetX + 3.5 * tilePx;
    const tileTop = transform.offsetY;
    const card = { left: 16, top: 84, width: 300, height: 360 };
    expect(markerX).toBeGreaterThan(0);
    expect(markerX).toBeLessThan(8);
    expect(markerX).toBeLessThan(card.left);
    expect(tileTop - 30).toBeLessThan(HUD_INSET.top);

    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: card },
    });
    await tick();
    const label = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(label).not.toBeNull();
    // No anchored placement clears the card readably, so the guidance moves
    // outside the card aligned with the marker and keeps a visible leader.
    expect(label.classList.contains("map-text-away")).toBe(true);
    expect(label.classList.contains("map-text-below")).toBe(false);
    expect(label.classList.contains("map-text-side-left")).toBe(false);
    expect(label.classList.contains("map-text-side-right")).toBe(false);
    expect(parseFloat(label.style.maxWidth)).toBeGreaterThanOrEqual(40);
    expect(parseFloat(label.style.left)).toBeGreaterThanOrEqual(8);
    expect(parseFloat(label.style.top)).toBe(card.top + card.height + 8);
    expect(parseFloat(label.style.top)).toBeGreaterThan(card.top + card.height);
    const leader = document.querySelector(".map-text-leader") as HTMLElement;
    expect(leader).not.toBeNull();
    expect(parseFloat(leader.style.left)).toBeCloseTo(markerX);
    expect(parseFloat(leader.style.width)).toBeGreaterThan(0);
    expectLeaderReachesLabel(label, leader);
    unmount();
  });

  it("prefers a full floating label over a clipped right-edge failed-leg label", async () => {
    const state = brokenChapterState(
      [
        { x: 1, y: 12 },
        { x: 5, y: 12 },
      ],
      "roadCut",
    );
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const camera: Camera = {
      zoom: 2,
      center: { x: -2.84, y: 16.31 },
      retained: true,
    };
    const box = {
      width: 860,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const transform = getBoardTransform(
      { ...box, leftInset: 0 },
      state.map,
      camera,
    );
    const tilePx = tileSize * transform.scale;
    const markerX = transform.offsetX + 3.5 * tilePx;
    const markerY = transform.offsetY + 12.5 * tilePx;
    const card = { left: 16, top: 84, width: 300, height: 360 };
    expect(markerX).toBeGreaterThan(card.left + card.width);
    expect(markerX).toBeGreaterThan(box.width - 8 - 50);
    expect(markerY).toBeGreaterThan(card.top);
    expect(markerY).toBeLessThan(card.top + card.height);

    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: card },
    });
    await tick();
    const label = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(label).not.toBeNull();
    const estimatedWidth = (label.textContent?.length ?? 0) * 7.5 + 16;
    // The 46px right-edge place would show only a truncated stub; the
    // full-width floating placement below the card is readable.
    expect(estimatedWidth).toBeGreaterThan(600);
    expect(label.classList.contains("map-text-away")).toBe(true);
    expect(label.classList.contains("map-text-side-left")).toBe(false);
    expect(parseFloat(label.style.maxWidth)).toBeGreaterThanOrEqual(
      estimatedWidth,
    );
    expect(parseFloat(label.style.width)).toBeCloseTo(estimatedWidth);
    expect(parseFloat(label.style.top)).toBe(card.top + card.height + 8);
    const leader = document.querySelector(".map-text-leader") as HTMLElement;
    expect(leader).not.toBeNull();
    expectLeaderReachesLabel(label, leader);
    unmount();
  });

  it("separates floating labels for two failed legs near the left edge", async () => {
    const baseState = brokenChapterState([
      { x: 1, y: 1 },
      { x: 5, y: 1 },
    ]);
    const route = baseState.transit.routes[0];
    const state = {
      ...baseState,
      transit: {
        ...baseState.transit,
        routes: [
          {
            ...route,
            legs: [
              {
                ...route.legs[0],
                fromWaypointId: "a",
                toWaypointId: "b",
                failureReason: "roadCut" as const,
                lastValidPath: pathThrough({ x: 1, y: 1 }, { x: 5, y: 1 }),
              },
              {
                ...route.legs[0],
                fromWaypointId: "b",
                toWaypointId: "a",
                failureReason: "oneWayNoReturn" as const,
                lastValidPath: pathThrough({ x: 1, y: 5 }, { x: 5, y: 5 }),
              },
            ],
          },
        ],
      },
    };
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const camera: Camera = {
      zoom: 2,
      center: { x: 10.68, y: 5.31 },
      retained: true,
    };
    const box = {
      width: 860,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const card = { left: 16, top: 84, width: 300, height: 360 };
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: card },
    });
    await tick();
    const labels = [
      ...document.querySelectorAll('.map-text-item[data-kind="routeFailure"]'),
    ] as HTMLElement[];
    expect(labels).toHaveLength(2);
    expect(
      labels.every((label) => label.classList.contains("map-text-away")),
    ).toBe(true);
    const tops = labels.map((label) => parseFloat(label.style.top));
    expect(new Set(tops).size).toBe(2);
    expect(Math.abs(tops[1]! - tops[0]!)).toBeGreaterThanOrEqual(20);
    expect(labels[0]!.textContent).not.toBe(labels[1]!.textContent);
    const leaders = [
      ...document.querySelectorAll(".map-text-leader"),
    ] as HTMLElement[];
    expect(leaders).toHaveLength(2);
    labels.forEach((label, index) => {
      expectLeaderReachesLabel(label, leaders[index]!);
    });
    unmount();
  });

  it("keeps the leader clear when the marker sits above the goals card", async () => {
    const state = brokenChapterState([
      { x: 1, y: 0 },
      { x: 5, y: 0 },
    ]);
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const camera: Camera = {
      zoom: 2,
      center: { x: 8.22, y: 5.524 },
      retained: true,
    };
    const box = {
      width: 860,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const transform = getBoardTransform(
      { ...box, leftInset: 0 },
      state.map,
      camera,
    );
    const tilePx = tileSize * transform.scale;
    const markerX = transform.offsetX + 3.5 * tilePx;
    const markerY = transform.offsetY + 0.5 * tilePx;
    const card = { left: 16, top: 84, width: 300, height: 360 };
    expect(markerX).toBeGreaterThan(card.left);
    expect(markerX).toBeLessThan(card.left + card.width);
    expect(markerY).toBeGreaterThanOrEqual(HUD_INSET.top);
    expect(markerY).toBeLessThan(card.top);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: card },
    });
    await tick();
    const label = document.querySelector(
      '.map-text-item[data-kind="routeFailure"]',
    ) as HTMLElement;
    expect(label).not.toBeNull();
    expect(label.classList.contains("map-text-away")).toBe(true);
    const labelLeft = parseFloat(label.style.left);
    const labelTop = parseFloat(label.style.top);
    // Side placement beside the card keeps the horizontal leader above it.
    expect(labelLeft).toBeGreaterThan(card.left + card.width);
    expect(labelTop).toBeGreaterThanOrEqual(HUD_INSET.top);
    expect(labelTop + 22).toBeGreaterThan(markerY);
    const leader = document.querySelector(".map-text-leader") as HTMLElement;
    expect(leader).not.toBeNull();
    expect(parseFloat(leader.style.left)).toBeCloseTo(markerX);
    expect(parseFloat(leader.style.top)).toBeCloseTo(markerY);
    expect(markerY).toBeLessThan(card.top);
    expectLeaderReachesLabel(label, leader);
    unmount();
  });

  it("keeps a floating failed-leg label clear of an anchored failed-leg label", async () => {
    const baseState = brokenChapterState([
      { x: 1, y: 1 },
      { x: 5, y: 1 },
    ]);
    const route = baseState.transit.routes[0];
    const state = {
      ...baseState,
      transit: {
        ...baseState.transit,
        routes: [
          {
            ...route,
            legs: [
              {
                ...route.legs[0],
                fromWaypointId: "a",
                toWaypointId: "b",
                failureReason: "networkDisconnected" as const,
                lastValidPath: pathThrough({ x: 10, y: 16 }, { x: 14, y: 16 }),
              },
              {
                ...route.legs[0],
                fromWaypointId: "b",
                toWaypointId: "a",
                failureReason: "oneWayNoReturn" as const,
                lastValidPath: pathThrough({ x: 1, y: 10 }, { x: 5, y: 10 }),
              },
            ],
          },
        ],
      },
    };
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const camera: Camera = {
      zoom: 2,
      center: { x: 10.68, y: 14 },
      retained: true,
    };
    const box = {
      width: 860,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const card = { left: 16, top: 84, width: 300, height: 360 };
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: card },
    });
    await tick();
    const labels = [
      ...document.querySelectorAll('.map-text-item[data-kind="routeFailure"]'),
    ] as HTMLElement[];
    expect(labels).toHaveLength(2);
    const anchored = labels[0]!;
    const floating = labels[1]!;
    expect(anchored.classList.contains("map-text-away")).toBe(false);
    expect(floating.classList.contains("map-text-away")).toBe(true);
    const anchoredTop = parseFloat(anchored.style.top) - 30;
    const anchoredBottom = anchoredTop + 22;
    expect(anchoredTop).toBeGreaterThan(card.top + card.height);
    const floatingTop = parseFloat(floating.style.top);
    expect(floatingTop).toBeGreaterThanOrEqual(anchoredBottom);
    expect(floatingTop + 22).toBeLessThanOrEqual(box.height - HUD_INSET.bottom);
    const leader = document.querySelector(".map-text-leader") as HTMLElement;
    expect(leader).not.toBeNull();
    expectLeaderReachesLabel(floating, leader);
    unmount();
  });

  it("keeps a floating failed-leg label clear when an anchored label follows it", async () => {
    const baseState = brokenChapterState([
      { x: 1, y: 1 },
      { x: 5, y: 1 },
    ]);
    const route = baseState.transit.routes[0];
    const state = {
      ...baseState,
      transit: {
        ...baseState.transit,
        routes: [
          {
            ...route,
            legs: [
              {
                ...route.legs[0],
                fromWaypointId: "a",
                toWaypointId: "b",
                failureReason: "oneWayNoReturn" as const,
                lastValidPath: pathThrough({ x: 1, y: 10 }, { x: 5, y: 10 }),
              },
              {
                ...route.legs[0],
                fromWaypointId: "b",
                toWaypointId: "a",
                failureReason: "networkDisconnected" as const,
                lastValidPath: pathThrough({ x: 10, y: 16 }, { x: 14, y: 16 }),
              },
            ],
          },
        ],
      },
    };
    const ui = {
      ...createUiState(),
      selectedRouteId: "route-001",
      goalsCardFolded: false,
    };
    const camera: Camera = {
      zoom: 2,
      center: { x: 10.68, y: 14 },
      retained: true,
    };
    const box = {
      width: 860,
      height:
        18 * tileSize +
        2 * BOARD_FRAME_OUTSET_PX +
        HUD_INSET.top +
        HUD_INSET.bottom,
    };
    const card = { left: 16, top: 84, width: 300, height: 360 };
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
      box.width,
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
      box.height,
    );
    const { unmount } = render(MapTextOverlay, {
      props: { state, ui, camera, occluder: card },
    });
    await tick();
    const labels = [
      ...document.querySelectorAll('.map-text-item[data-kind="routeFailure"]'),
    ] as HTMLElement[];
    expect(labels).toHaveLength(2);
    const floating = labels.find((label) =>
      label.classList.contains("map-text-away"),
    )!;
    const anchored = labels.find(
      (label) => !label.classList.contains("map-text-away"),
    )!;
    expect(floating).toBeDefined();
    expect(anchored).toBeDefined();
    const floatingTop = parseFloat(floating.style.top);
    const anchoredTop = anchored.classList.contains("map-text-below")
      ? parseFloat(anchored.style.top) + 8
      : parseFloat(anchored.style.top) - 30;
    const separated =
      floatingTop + 22 <= anchoredTop || anchoredTop + 22 <= floatingTop;
    expect(separated).toBe(true);
    unmount();
  });
});
