import { describe, expect, it } from "vitest";
import {
  getBoardTransform,
  HUD_INSET,
  tileSize,
} from "../../src/render/boardTransform";
import type { Camera } from "../../src/render/boardTransform";
import {
  INSPECTOR_POPOVER_ARROW_INSET,
  INSPECTOR_POPOVER_EDGE,
  INSPECTOR_POPOVER_GAP,
  placeInspectorPopover,
} from "../../src/render/inspectorPlacement";
import type { GameMap } from "../../src/domain/types";

const STAGE = { width: 1000, height: 800 };
const MAP = { width: 10, height: 10 };
// Wide enough to overflow the stage at zoom 2, so a panned tile can leave it.
const WIDE_MAP = { width: 28, height: 18 };
const CARD = { width: 200, height: 150 };

function placement(
  tile: { x: number; y: number },
  camera: Camera | null = null,
  map: Pick<GameMap, "width" | "height"> = MAP,
) {
  return placeInspectorPopover({
    stage: STAGE,
    card: CARD,
    tile,
    map,
    camera,
  });
}

/** Tile box in stage CSS px for the same shared transform. */
function tileBox(tile: { x: number; y: number }) {
  const transform = getBoardTransform(STAGE, MAP);
  const size = tileSize * transform.scale;
  const left = transform.offsetX + tile.x * size;
  const top = transform.offsetY + tile.y * size;
  return {
    left,
    top,
    right: left + size,
    bottom: top + size,
  };
}

const safe = {
  left: INSPECTOR_POPOVER_EDGE,
  top: HUD_INSET.top,
  right: STAGE.width - INSPECTOR_POPOVER_EDGE,
  bottom: STAGE.height - HUD_INSET.bottom,
};

describe("placeInspectorPopover", () => {
  it("places the card beside a visible tile, inside the safe stage area", () => {
    const box = tileBox({ x: 4, y: 4 });
    const result = placement({ x: 4, y: 4 });

    expect(result).not.toBeNull();
    expect(result!.left).toBeCloseTo(box.right + INSPECTOR_POPOVER_GAP);
    expect(result!.top).toBeCloseTo(box.bottom + INSPECTOR_POPOVER_GAP);
    expect(result!.left).toBeGreaterThanOrEqual(safe.left);
    expect(result!.top).toBeGreaterThanOrEqual(safe.top);
    expect(result!.left + CARD.width).toBeLessThanOrEqual(safe.right);
    expect(result!.top + CARD.height).toBeLessThanOrEqual(safe.bottom);
  });

  it("flips left of a tile against the right stage edge", () => {
    const box = tileBox({ x: 9, y: 4 });
    const result = placement({ x: 9, y: 4 });

    expect(result).not.toBeNull();
    expect(result!.left).toBeCloseTo(
      box.left - INSPECTOR_POPOVER_GAP - CARD.width,
    );
    expect(result!.left + CARD.width).toBeLessThanOrEqual(box.left);
    expect(result!.left).toBeGreaterThanOrEqual(safe.left);
    expect(result!.top).toBeCloseTo(box.bottom + INSPECTOR_POPOVER_GAP);
  });

  it("flips above a tile against the bottom HUD band", () => {
    const box = tileBox({ x: 4, y: 9 });
    const result = placement({ x: 4, y: 9 });

    expect(result).not.toBeNull();
    expect(result!.top).toBeCloseTo(
      box.top - INSPECTOR_POPOVER_GAP - CARD.height,
    );
    expect(result!.top + CARD.height).toBeLessThanOrEqual(box.top);
    expect(result!.top).toBeGreaterThanOrEqual(safe.top);
    expect(result!.left).toBeCloseTo(box.right + INSPECTOR_POPOVER_GAP);
  });

  it("points its side hint at a tile beside the card", () => {
    expect(placement({ x: 4, y: 4 })!.side).toBe("left");
  });

  it("keeps pointing at the tile after a right-edge flip", () => {
    expect(placement({ x: 9, y: 4 })!.side).toBe("right");
  });

  it("points up from a card flipped above the bottom HUD band", () => {
    expect(placement({ x: 4, y: 9 })!.side).toBe("bottom");
  });

  it("slides the arrow along its edge to the tile center in the normal case", () => {
    // A tall card nudged up by the safe-area clamp puts the tile's center
    // inside the card's vertical span, so the left-edge arrow aligns with it.
    const card = { width: CARD.width, height: 500 };
    const transform = getBoardTransform(STAGE, MAP);
    const size = tileSize * transform.scale;
    const centerY = transform.offsetY + (3 + 0.5) * size;
    const result = placeInspectorPopover({
      stage: STAGE,
      card,
      tile: { x: 4, y: 3 },
      map: MAP,
      camera: null,
    })!;

    expect(result.side).toBe("left");
    expect(result.arrowOffset).toBeCloseTo(centerY - result.top, 6);
    expect(result.arrowOffset).toBeGreaterThan(INSPECTOR_POPOVER_ARROW_INSET);
    expect(result.arrowOffset).toBeLessThan(
      card.height - INSPECTOR_POPOVER_ARROW_INSET,
    );
  });

  it("keeps the flipped card's arrow aligned with the tile", () => {
    const card = { width: CARD.width, height: 500 };
    const transform = getBoardTransform(STAGE, MAP);
    const size = tileSize * transform.scale;
    const centerY = transform.offsetY + (3 + 0.5) * size;
    const result = placeInspectorPopover({
      stage: STAGE,
      card,
      tile: { x: 9, y: 3 },
      map: MAP,
      camera: null,
    })!;

    expect(result.side).toBe("right");
    expect(result.arrowOffset).toBeCloseTo(centerY - result.top, 6);
  });

  it("clamps the arrow inside the card edge on a diagonal flip", () => {
    // Tile in the bottom-right corner: the card flips to the upper-left, so
    // the tile sits diagonally beyond the right edge's span.
    const result = placement({ x: 9, y: 9 })!;
    expect(result.side).toBe("right");
    expect(result.arrowOffset).toBe(
      CARD.height - INSPECTOR_POPOVER_ARROW_INSET,
    );
  });

  it("clamps the arrow when the card is nudged inside the safe area", () => {
    const stage = { width: 400, height: 500 };
    const card = { width: 300, height: 100 };
    const transform = getBoardTransform(stage, MAP);
    const size = tileSize * transform.scale;
    const centerY = transform.offsetY + (4 + 0.5) * size;
    const result = placeInspectorPopover({
      stage,
      card,
      tile: { x: 4, y: 4 },
      map: MAP,
      camera: null,
    })!;

    expect(result.left).toBe(stage.width - INSPECTOR_POPOVER_EDGE - card.width);
    // Beside-placement leaves the tile center above the card top; the
    // arrow lands on the near-corner inset instead of overshooting it.
    expect(result.arrowOffset).toBe(
      Math.max(
        INSPECTOR_POPOVER_ARROW_INSET,
        Math.min(
          centerY - result.top,
          card.height - INSPECTOR_POPOVER_ARROW_INSET,
        ),
      ),
    );
  });

  it("nudges a too-wide card inside the safe area beside a visible edge tile", () => {
    const stage = { width: 400, height: 500 };
    const card = { width: 300, height: 100 };
    const tile = { x: 4, y: 4 };
    const transform = getBoardTransform(stage, MAP);
    const result = placeInspectorPopover({
      stage,
      card,
      tile,
      map: MAP,
      camera: null,
    });

    expect(transform.scale).toBeGreaterThan(0);
    expect(result).not.toBeNull();
    expect(result!.left).toBe(
      stage.width - INSPECTOR_POPOVER_EDGE - card.width,
    );
    expect(result!.left).toBeGreaterThanOrEqual(INSPECTOR_POPOVER_EDGE);
    expect(result!.top).toBeGreaterThanOrEqual(HUD_INSET.top);
  });

  it("hides when camera movement carries the anchor off-stage, and reappears when it returns", () => {
    const tile = { x: 27, y: 17 };
    const offStage = { zoom: 2, center: { x: 1, y: 1 } };
    const onTile = { zoom: 2, center: { x: 27.5, y: 17.5 } };

    // The transform itself confirms the anchor is outside the safe area.
    const transform = getBoardTransform(STAGE, WIDE_MAP, offStage);
    const hiddenX =
      transform.offsetX + (tile.x + 0.5) * tileSize * transform.scale;
    const hiddenY =
      transform.offsetY + (tile.y + 0.5) * tileSize * transform.scale;
    expect(hiddenX).toBeGreaterThan(safe.right);
    expect(hiddenY).toBeGreaterThan(safe.bottom);
    expect(placement(tile, offStage, WIDE_MAP)).toBeNull();

    const returned = placement(tile, onTile, WIDE_MAP);
    expect(returned).not.toBeNull();
    expect(returned!.left + CARD.width).toBeLessThanOrEqual(safe.right);
    expect(returned!.top + CARD.height).toBeLessThanOrEqual(safe.bottom);
  });

  it.each([
    ["left", 0],
    ["right", 83],
  ] as const)(
    "keeps a Large-map outer tile inspectable at the docked Fit (%s edge)",
    (_edge, x) => {
      // At 1024×768 with the dock open the stage is 664 px wide and the
      // 84-column framed map fills it width-limited, so an outer tile's
      // center sits inside the card's 8px placement margin.
      const stage = { width: 664, height: 768 };
      const largeMap = { width: 84, height: 54 };
      const transform = getBoardTransform(stage, largeMap);
      const size = tileSize * transform.scale;
      const centerX = transform.offsetX + (x + 0.5) * size;
      expect(centerX).toBeGreaterThan(0);
      expect(centerX).toBeLessThan(stage.width);
      expect(
        centerX < INSPECTOR_POPOVER_EDGE ||
          centerX > stage.width - INSPECTOR_POPOVER_EDGE,
      ).toBe(true);

      const result = placeInspectorPopover({
        stage,
        card: CARD,
        tile: { x, y: 8 },
        map: largeMap,
        camera: null,
      });

      expect(result).not.toBeNull();
      expect(result!.left).toBeGreaterThanOrEqual(INSPECTOR_POPOVER_EDGE);
      expect(result!.left + CARD.width).toBeLessThanOrEqual(
        stage.width - INSPECTOR_POPOVER_EDGE,
      );
      expect(result!.top).toBeGreaterThanOrEqual(HUD_INSET.top);
      expect(result!.top + CARD.height).toBeLessThanOrEqual(
        stage.height - HUD_INSET.bottom,
      );
    },
  );

  it("still hides a Large-map anchor panned past either stage edge", () => {
    const stage = { width: 664, height: 768 };
    const largeMap = { width: 84, height: 54 };
    const zoomed = { zoom: 2, center: { x: 42, y: 27 } };
    const transform = getBoardTransform(stage, largeMap, zoomed);
    const size = tileSize * transform.scale;
    const offRight = transform.offsetX + (83 + 0.5) * size;
    const offLeft = transform.offsetX + 0.5 * size;
    expect(offRight).toBeGreaterThan(stage.width);
    expect(offLeft).toBeLessThan(0);

    expect(
      placeInspectorPopover({
        stage,
        card: CARD,
        tile: { x: 83, y: 8 },
        map: largeMap,
        camera: zoomed,
      }),
    ).toBeNull();
    expect(
      placeInspectorPopover({
        stage,
        card: CARD,
        tile: { x: 0, y: 8 },
        map: largeMap,
        camera: zoomed,
      }),
    ).toBeNull();
  });

  it("hides an anchor under the top HUD band", () => {
    const tile = { x: 4, y: 4 };
    const underTopbar = { zoom: 2, center: { x: 4.5, y: 17.5 } };
    const transform = getBoardTransform(STAGE, WIDE_MAP, underTopbar);
    const anchorY =
      transform.offsetY + (tile.y + 0.5) * tileSize * transform.scale;

    expect(anchorY).toBeLessThan(HUD_INSET.top);
    expect(placement(tile, underTopbar, WIDE_MAP)).toBeNull();
  });

  it.each([
    [{ width: 0, height: 800 }, CARD],
    [STAGE, { width: 0, height: 150 }],
    [{ width: STAGE.width, height: 0 }, CARD],
  ])("skips zero-size measurements (%j, %j)", (stage, card) => {
    expect(
      placeInspectorPopover({
        stage,
        card,
        tile: { x: 4, y: 4 },
        map: MAP,
        camera: null,
      }),
    ).toBeNull();
  });

  it("skips stages too short to contain the HUD safe bands", () => {
    expect(
      placeInspectorPopover({
        stage: { width: 1000, height: HUD_INSET.top + HUD_INSET.bottom },
        card: CARD,
        tile: { x: 4, y: 4 },
        map: MAP,
        camera: null,
      }),
    ).toBeNull();
  });

  it("uses the measured goals card as occlusion instead of the whole left column", () => {
    const stage = { width: 1000, height: 800, leftInset: 332 };
    const camera = { zoom: 2, center: { x: 12, y: 9 } };
    const wideCard = { width: 700, height: 120 };
    const goalsCard = { left: 16, top: 84, width: 300, height: 220 };
    const transform = getBoardTransform(stage, WIDE_MAP, camera);
    const size = tileSize * transform.scale;
    const centerX = transform.offsetX + 0.5 * size;
    const hiddenY = transform.offsetY + 3.5 * size;
    const visibleY = transform.offsetY + 8.5 * size;

    // Tile (0,3) sits inside the real goals card box: hidden.
    expect(centerX).toBeLessThan(stage.leftInset);
    expect(hiddenY).toBeGreaterThanOrEqual(goalsCard.top);
    expect(hiddenY).toBeLessThanOrEqual(goalsCard.top + goalsCard.height);
    expect(
      placeInspectorPopover({
        stage,
        card: CARD,
        tile: { x: 0, y: 3 },
        map: WIDE_MAP,
        camera,
        occluder: goalsCard,
      }),
    ).toBeNull();

    // Tile (0,8) is left of the inset but plainly visible below the card: the
    // anchor stays inspectable and its popover is placed clear of the inset.
    expect(visibleY).toBeGreaterThan(goalsCard.top + goalsCard.height);
    expect(visibleY).toBeLessThanOrEqual(stage.height - HUD_INSET.bottom);
    const belowCard = placeInspectorPopover({
      stage,
      card: CARD,
      tile: { x: 0, y: 8 },
      map: WIDE_MAP,
      camera,
      occluder: goalsCard,
    });
    expect(belowCard).not.toBeNull();
    expect(belowCard!.left).toBeGreaterThanOrEqual(stage.leftInset);

    // A visible tile beside the right edge keeps its card right of the inset.
    const result = placeInspectorPopover({
      stage,
      card: wideCard,
      tile: { x: 8, y: 8 },
      map: WIDE_MAP,
      camera,
      occluder: goalsCard,
    });
    expect(result).not.toBeNull();
    expect(result!.left).toBeGreaterThanOrEqual(stage.leftInset);
    expect(result!.left).toBe(stage.leftInset);
    expect(result!.top).toBeGreaterThanOrEqual(HUD_INSET.top);
  });

  it("shifts a narrow-stage popover below the measured goals card", () => {
    const stage = { width: 664, height: 768 };
    const westEnd = { width: 56, height: 36 };
    const card = { width: 360, height: 240 };
    const goalsCard = { left: 16, top: 84, width: 300, height: 280 };
    const tile = { x: 31, y: 2 };
    const overlaps = (
      placed: { left: number; top: number },
      box = goalsCard,
    ): boolean =>
      placed.left < box.left + box.width &&
      placed.left + card.width > box.left &&
      placed.top < box.top + box.height &&
      placed.top + card.height > box.top;
    const input = {
      stage,
      card,
      tile,
      map: westEnd,
      camera: null,
    };

    const unprotected = placeInspectorPopover(input);
    expect(unprotected).not.toBeNull();
    expect(overlaps(unprotected!)).toBe(true);

    const result = placeInspectorPopover({ ...input, occluder: goalsCard });
    expect(result).not.toBeNull();
    expect(result!.top).toBe(
      goalsCard.top + goalsCard.height + INSPECTOR_POPOVER_GAP,
    );
    expect(overlaps(result!)).toBe(false);
    expect(result!.top + card.height).toBeLessThanOrEqual(
      stage.height - HUD_INSET.bottom,
    );
  });

  it("uses the clear space right of the goals card when a taller popover fits there", () => {
    const stage = { width: 1000, height: 768 };
    const westEnd = { width: 56, height: 36 };
    const card = { width: 360, height: 500 };
    const goalsCard = { left: 16, top: 84, width: 300, height: 280 };
    const input = {
      stage,
      card,
      tile: { x: 31, y: 2 },
      map: westEnd,
      camera: null,
    };
    const overlaps = (placed: { left: number; top: number }): boolean =>
      placed.left < goalsCard.left + goalsCard.width &&
      placed.left + card.width > goalsCard.left &&
      placed.top < goalsCard.top + goalsCard.height &&
      placed.top + card.height > goalsCard.top;

    const unprotected = placeInspectorPopover(input);
    expect(unprotected).not.toBeNull();
    expect(overlaps(unprotected!)).toBe(true);

    const result = placeInspectorPopover({ ...input, occluder: goalsCard });
    expect(result).not.toBeNull();
    expect(result!.left).toBe(
      goalsCard.left + goalsCard.width + INSPECTOR_POPOVER_GAP,
    );
    expect(result!.maxHeight).toBeUndefined();
    expect(overlaps(result!)).toBe(false);
  });

  it("caps a taller popover into the available space below the goals card", () => {
    const stage = { width: 664, height: 768 };
    const westEnd = { width: 56, height: 36 };
    const card = { width: 360, height: 276 };
    const goalsCard = { left: 16, top: 84, width: 300, height: 280 };
    const belowTop = goalsCard.top + goalsCard.height + INSPECTOR_POPOVER_GAP;
    const availableHeight = stage.height - HUD_INSET.bottom - belowTop;
    expect(availableHeight).toBeGreaterThan(0);
    expect(availableHeight).toBeLessThan(card.height);

    const result = placeInspectorPopover({
      stage,
      card,
      tile: { x: 47, y: 10 },
      map: westEnd,
      camera: null,
      occluder: goalsCard,
    });

    expect(result).not.toBeNull();
    expect(result!.top).toBe(belowTop);
    expect(result!.maxHeight).toBe(availableHeight);
    expect(result!.top + availableHeight).toBeLessThanOrEqual(
      stage.height - HUD_INSET.bottom,
    );
  });
});
