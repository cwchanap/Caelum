import { describe, expect, it, vi } from "vitest";
import {
  applyCameraAction,
  canvasToTile,
  canvasToWorld,
  chapterGoalsFolded,
  chapterGoalsInset,
  clampCamera,
  BOARD_FRAME_OUTSET_PX,
  fitScale,
  getBoardTransform,
  GOALS_CARD_MARGIN,
  GOALS_CARD_MIN_MAP_WIDTH,
  GOALS_CARD_WIDTH,
  HUD_INSET,
  maxZoom,
  panCamera,
  rebaseCameraForResize,
  syncCanvasSize,
  tileSize,
  visibleWorldRect,
  ZOOM_STEP,
  zoomCameraAt,
  type Camera,
} from "../../src/render/boardTransform";
import { createTestGameState } from "../helpers/gameState";

function mockRect(width: number, height: number) {
  return {
    width,
    height,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  };
}

function safeViewport(board: { width: number; height: number }) {
  return {
    x: 0,
    y: HUD_INSET.top,
    width: board.width,
    height: board.height - HUD_INSET.top - HUD_INSET.bottom,
  };
}

describe("board transform", () => {
  it("fits the whole map into the safe viewport between the HUD bands", () => {
    const map = createTestGameState().map;
    const board = { width: 1280, height: 800 };
    const transform = getBoardTransform(board, map);
    const safe = safeViewport(board);

    // The 18-tile map height binds against the safe viewport, not the board;
    // the fit denominator reserves the rim outset on both axes.
    expect(transform.scale).toBeCloseTo(
      safe.height / (map.height * tileSize + 2 * BOARD_FRAME_OUTSET_PX),
    );
    expect(transform.width).toBeCloseTo(map.width * tileSize * transform.scale);
    expect(transform.height).toBeCloseTo(
      safe.height - 2 * BOARD_FRAME_OUTSET_PX * transform.scale,
    );
    expect(transform.offsetY).toBeCloseTo(
      safe.y + BOARD_FRAME_OUTSET_PX * transform.scale,
    );
    expect(transform.offsetX).toBeCloseTo(
      safe.x + (safe.width - transform.width) / 2,
    );
    expect(transform.offsetY + transform.height).toBeCloseTo(
      safe.y + safe.height - BOARD_FRAME_OUTSET_PX * transform.scale,
    );
  });

  it.each([
    ["width-limited", { width: 1200, height: 2000 }],
    ["height-limited", { width: 3000, height: 700 }],
  ] as const)(
    "keeps all four outer frame edges inside the safe rect at canonical Fit (%s)",
    (_label, board) => {
      const map = { width: 28, height: 18 };
      const transform = getBoardTransform(board, map);
      const safe = safeViewport(board);
      const outsetPx = BOARD_FRAME_OUTSET_PX * transform.scale;
      expect(transform.offsetX - outsetPx).toBeGreaterThanOrEqual(
        safe.x - 1e-6,
      );
      expect(transform.offsetY - outsetPx).toBeGreaterThanOrEqual(
        safe.y - 1e-6,
      );
      expect(
        transform.offsetX + transform.width + outsetPx,
      ).toBeLessThanOrEqual(safe.x + safe.width + 1e-6);
      expect(
        transform.offsetY + transform.height + outsetPx,
      ).toBeLessThanOrEqual(safe.y + safe.height + 1e-6);
    },
  );

  it("syncs canvas dimensions to its rendered bounds", () => {
    const canvas = document.createElement("canvas");
    vi.stubGlobal("devicePixelRatio", 2);
    Object.defineProperty(canvas, "getBoundingClientRect", {
      value: () => mockRect(320.4, 200.6),
    });

    expect(syncCanvasSize(canvas)).toBe(true);
    expect(canvas.width).toBe(641);
    expect(canvas.height).toBe(401);
    expect(canvas.style.width).toBe("320px");
    expect(canvas.style.height).toBe("201px");
    expect(syncCanvasSize(canvas)).toBe(false);
    vi.unstubAllGlobals();
  });

  it("maps client coordinates to map tiles", () => {
    const canvas = document.createElement("canvas");
    const map = createTestGameState().map;

    canvas.width = map.width * 32 + 2 * BOARD_FRAME_OUTSET_PX;
    canvas.height =
      map.height * 32 +
      2 * BOARD_FRAME_OUTSET_PX +
      HUD_INSET.top +
      HUD_INSET.bottom;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      value: () => mockRect(canvas.width, canvas.height),
    });

    expect(
      canvasToTile(
        canvas,
        BOARD_FRAME_OUTSET_PX + 16,
        HUD_INSET.top + BOARD_FRAME_OUTSET_PX + 16,
        map,
      ),
    ).toEqual({
      x: 0,
      y: 0,
    });
    // The rim is decorative: a point in the outset band rejects like off-map.
    expect(
      canvasToTile(
        canvas,
        BOARD_FRAME_OUTSET_PX / 2,
        HUD_INSET.top + BOARD_FRAME_OUTSET_PX / 2,
        map,
      ),
    ).toBeNull();
    expect(canvasToTile(canvas, canvas.width + 1, 16, map)).toBeNull();
  });

  it("maps client coordinates through a zoomed, panned camera", () => {
    const canvas = document.createElement("canvas");
    const map = createTestGameState().map;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      value: () =>
        mockRect(
          map.width * tileSize + 2 * BOARD_FRAME_OUTSET_PX,
          map.height * tileSize +
            2 * BOARD_FRAME_OUTSET_PX +
            HUD_INSET.top +
            HUD_INSET.bottom,
        ),
    });
    // Zoom 2 shows half the map; the view origin sits at tile (10, 4).
    const camera = { zoom: 2, center: { x: 17, y: 8.5 } };

    expect(
      canvasToTile(
        canvas,
        1 + BOARD_FRAME_OUTSET_PX,
        HUD_INSET.top + 1 + BOARD_FRAME_OUTSET_PX,
        map,
        camera,
      ),
    ).toEqual({
      x: 10,
      y: 4,
    });
    expect(
      canvasToTile(
        canvas,
        65 + BOARD_FRAME_OUTSET_PX,
        HUD_INSET.top + 1 + BOARD_FRAME_OUTSET_PX,
        map,
        camera,
      ),
    ).toEqual({
      x: 11,
      y: 4,
    });
  });

  it("rejects captured-pointer coordinates past the canvas edge", () => {
    const canvas = document.createElement("canvas");
    const map = createTestGameState().map;
    const boardHeight =
      map.height * tileSize +
      2 * BOARD_FRAME_OUTSET_PX +
      HUD_INSET.top +
      HUD_INSET.bottom;
    const boardWidth = map.width * tileSize + 2 * BOARD_FRAME_OUTSET_PX;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      value: () => mockRect(boardWidth, boardHeight),
    });
    const camera = { zoom: 2, center: { x: 17, y: 8.5 } };

    // Zoomed in, the map overflows the board: a pointer past the edge still
    // resolves to a real in-map tile, but nothing is visible out there.
    expect(canvasToTile(canvas, boardWidth + 1, 1, map, camera)).toBeNull();
    expect(canvasToTile(canvas, -1, 1, map, camera)).toBeNull();
    expect(canvasToTile(canvas, 1, boardHeight + 4, map, camera)).toBeNull();
    expect(canvasToTile(canvas, 1, -4, map, camera)).toBeNull();
  });
});

describe("camera", () => {
  const map = { width: 84, height: 54 };
  const board = { width: 1280, height: 800 };

  it("a missing camera and zoom 1 are both the fitted view", () => {
    const fitted = getBoardTransform(board, map);
    const zoomOne = getBoardTransform(board, map, {
      zoom: 1,
      center: { x: 3, y: 50 },
    });

    expect(zoomOne).toEqual(fitted);
    // Before the board has a size nothing is culled.
    expect(visibleWorldRect({ width: 0, height: 0 }, map, null)).toEqual({
      minX: 0,
      minY: 0,
      maxX: map.width * tileSize,
      maxY: map.height * tileSize,
    });
    expect(visibleWorldRect(board, map, null)).toEqual({
      minX: 0,
      minY: 0,
      maxX: map.width * tileSize,
      maxY: map.height * tileSize,
    });
  });

  it("zooming keeps the world point under the cursor fixed", () => {
    const anchor = { x: 900, y: 200 };
    const before = getBoardTransform(board, map);
    const worldX = (anchor.x - before.offsetX) / before.scale;
    const worldY = (anchor.y - before.offsetY) / before.scale;

    const camera = zoomCameraAt(board, map, null, 3, anchor);
    const after = getBoardTransform(board, map, camera);

    expect(camera?.zoom).toBeCloseTo(3);
    expect(after.offsetX + worldX * after.scale).toBeCloseTo(anchor.x);
    expect(after.offsetY + worldY * after.scale).toBeCloseTo(anchor.y);
  });

  it("clamps zoom and keeps the view on the map", () => {
    const zoomedFar = zoomCameraAt(board, map, null, 1000, { x: 0, y: 0 })!;
    expect(zoomedFar.zoom).toBe(maxZoom(board, map));

    // Dragging far past the top-left corner stops with the map edge at the
    // safe-viewport edge.
    const panned = panCamera(board, map, zoomedFar, 1e6, 1e6);
    const transform = getBoardTransform(board, map, panned);
    expect(transform.offsetX).toBeCloseTo(0);
    expect(transform.offsetY).toBeCloseTo(HUD_INSET.top);

    // Zooming out past the whole map is the fitted view again.
    expect(zoomCameraAt(board, map, zoomedFar, 1e-6, { x: 0, y: 0 })).toBe(
      null,
    );
    expect(panCamera(board, map, null, 50, 50)).toBe(null);
    expect(applyCameraAction(board, map, zoomedFar, { kind: "fit" })).toBe(
      null,
    );
  });

  it("keeps every map edge reachable inside the safe viewport at maximum zoom", () => {
    const zoomed = zoomCameraAt(board, map, null, 1000, {
      x: board.width / 2,
      y: board.height / 2,
    })!;
    expect(zoomed.zoom).toBe(maxZoom(board, map));
    const safe = safeViewport(board);

    const bottomRight = panCamera(board, map, zoomed, -1e6, -1e6);
    const afterBottomRight = getBoardTransform(board, map, bottomRight);
    expect(afterBottomRight.offsetX + afterBottomRight.width).toBeCloseTo(
      safe.x + safe.width,
    );
    expect(afterBottomRight.offsetY + afterBottomRight.height).toBeCloseTo(
      safe.y + safe.height,
    );

    const topLeft = panCamera(board, map, zoomed, 1e6, 1e6);
    const afterTopLeft = getBoardTransform(board, map, topLeft);
    expect(afterTopLeft.offsetX).toBeCloseTo(safe.x);
    expect(afterTopLeft.offsetY).toBeCloseTo(safe.y);
  });

  it("stays finite and no-ops when the HUD bands consume the whole board", () => {
    const board = {
      width: 1280,
      height: HUD_INSET.top + HUD_INSET.bottom,
    };
    const camera = { zoom: 2, center: { x: 40, y: 30 } };

    expect(fitScale(board, map)).toBe(0);
    expect(Number.isFinite(maxZoom(board, map))).toBe(true);
    expect(clampCamera(board, map, camera)).toEqual(camera);
    expect(zoomCameraAt(board, map, camera, 2, { x: 0, y: 0 })).toEqual(camera);
    expect(panCamera(board, map, camera, 40, 40)).toEqual(camera);
    expect(applyCameraAction(board, map, camera, { kind: "zoomIn" })).toEqual(
      camera,
    );
    expect(
      applyCameraAction(board, map, camera, { kind: "pan", x: 1, y: 0 }),
    ).toEqual(camera);

    for (const candidate of [camera, null]) {
      const transform = getBoardTransform(board, map, candidate);
      expect(transform.scale).toBe(0);
      expect(Number.isFinite(transform.offsetX)).toBe(true);
      expect(Number.isFinite(transform.offsetY)).toBe(true);
    }
  });

  it("centers the focused tile's marker while preserving the active zoom", () => {
    const camera = applyCameraAction(
      board,
      map,
      { zoom: 3, center: { x: 40, y: 30 } },
      { kind: "centerOn", point: { x: 30, y: 20 } },
    );

    expect(camera).toEqual({ zoom: 3, center: { x: 30.5, y: 20.5 } });
    const transform = getBoardTransform(board, map, camera);
    const safe = safeViewport(board);
    expect(transform.offsetX + 30.5 * tileSize * transform.scale).toBeCloseTo(
      safe.x + safe.width / 2,
    );
    expect(transform.offsetY + 20.5 * tileSize * transform.scale).toBeCloseTo(
      safe.y + safe.height / 2,
    );
  });

  it("sizes keyboard pan steps from the safe viewport", () => {
    const zoomed = zoomCameraAt(board, map, null, 4, {
      x: board.width / 2,
      y: board.height / 2,
    })!;
    const safe = safeViewport(board);
    expect(
      applyCameraAction(board, map, zoomed, { kind: "pan", x: 0, y: 1 }),
    ).toEqual(panCamera(board, map, zoomed, 0, -safe.height * 0.2));
    expect(
      applyCameraAction(board, map, zoomed, { kind: "pan", x: 1, y: 0 }),
    ).toEqual(panCamera(board, map, zoomed, -safe.width * 0.2, 0));
  });

  it("centers at a bounded 2x zoom from the fitted view", () => {
    const point = { x: 30, y: 20 };
    const camera = applyCameraAction(board, map, null, {
      kind: "centerOn",
      point,
    });

    expect(camera).toEqual({ zoom: 2, center: { x: 30.5, y: 20.5 } });
    expect(
      applyCameraAction(
        board,
        map,
        { zoom: 1, center: { x: 42, y: 27 } },
        { kind: "centerOn", point },
      ),
    ).toEqual({ zoom: 2, center: { x: 30.5, y: 20.5 } });
    // A board fitting at least 3x caps the zoom at 1 (max tile size), so
    // centering on a point stays the canonical Fit.
    expect(
      applyCameraAction({ width: 8200, height: 5520 }, map, null, {
        kind: "centerOn",
        point,
      }),
    ).toBeNull();
  });
});

describe("passive dock resize", () => {
  const map = { width: 84, height: 54 };
  const full = { width: 1280, height: 800 };
  const docked = { width: 800, height: 800 };
  /** A real non-null framed camera: a dock opening preserves its pixels. */
  const framed: Camera = {
    zoom: 1.2,
    center: { x: map.width / 2, y: map.height / 2 },
  };

  /** Rendered CSS scale and offsets a board+camera pair draws with. */
  function rendered(
    board: { width: number; height: number },
    camera: Camera | null,
  ) {
    const t = getBoardTransform(board, map, camera);
    return { scale: t.scale, offsetX: t.offsetX, offsetY: t.offsetY };
  }

  function expectSameRender(
    a: ReturnType<typeof rendered>,
    b: ReturnType<typeof rendered>,
  ) {
    expect(a.scale).toBeCloseTo(b.scale, 9);
    expect(a.offsetX).toBeCloseTo(b.offsetX, 6);
    expect(a.offsetY).toBeCloseTo(b.offsetY, 6);
  }

  it("a zoomed view keeps its rendered scale and offsets across dock open and close", () => {
    const zoomed = zoomCameraAt(full, map, null, 3, { x: 900, y: 300 });
    expect(zoomed).not.toBeNull();
    const before = rendered(full, zoomed);

    // A zoomed in-bounds view stays in bounds on the narrower board — the
    // safe viewport keeps pointing inside the map — so the rebase comes
    // back as an ordinary camera, not a retained one.
    const opened = rebaseCameraForResize(full, docked, map, zoomed);
    expect(opened?.retained).toBeFalsy();
    expectSameRender(rendered(docked, opened), before);

    // The exact round trip lands back on the pre-dock camera, which the
    // ordinary clamp already satisfies — it comes back without `retained`,
    // so later zooms apply the normal limits instead of parking blank
    // margins around the map.
    const closed = rebaseCameraForResize(docked, full, map, opened);
    expect(closed?.retained).toBeFalsy();
    expectSameRender(rendered(full, closed), before);
  });

  it("a default Fit dock round trip stays null and refits on each size", () => {
    expect(rebaseCameraForResize(full, docked, map, null)).toBeNull();

    // The narrower stage draws its own canonical safe fit: the whole map,
    // centered between the HUD bands.
    const fit = getBoardTransform(docked, map, null);
    const safe = safeViewport(docked);
    expect(fit.scale).toBeCloseTo(fitScale(docked, map), 9);
    expect(fit.width).toBeLessThanOrEqual(safe.width + 1e-6);
    expect(fit.height).toBeLessThanOrEqual(safe.height + 1e-6);
    expect(fit.offsetX).toBeCloseTo(safe.x + (safe.width - fit.width) / 2, 6);
    expect(fit.offsetY).toBeCloseTo(safe.y + (safe.height - fit.height) / 2, 6);

    // Closing refits the full stage rather than preserving docked pixels.
    expect(rebaseCameraForResize(docked, full, map, null)).toBeNull();
    expect(getBoardTransform(full, map, null).scale).toBeGreaterThan(fit.scale);
  });

  it("closing the dock after a docked Fit refits the larger board", () => {
    const dockedFit = rendered(docked, null);
    expect(rebaseCameraForResize(docked, full, map, null)).toBeNull();

    const after = rendered(full, null);
    expect(after.scale).toBeCloseTo(fitScale(full, map), 9);
    expect(after.scale).toBeGreaterThan(dockedFit.scale);
  });

  it("a non-null docked view that matches the new Fit coalesces back to null", () => {
    // A docked board can draw exactly the full board's canonical Fit pixels
    // (a framed view rebased before the dock opened). Closing the dock then
    // rebases a non-null camera onto its own canonical Fit, which must clear
    // rather than keep a retained copy of identical pixels.
    const fitted = getBoardTransform(full, map, null);
    const tileCssPx = fitted.scale * tileSize;
    const dockedSafe = safeViewport(docked);
    const preservedFit: Camera = {
      zoom: fitted.scale / fitScale(docked, map),
      center: {
        x: (dockedSafe.x + dockedSafe.width / 2 - fitted.offsetX) / tileCssPx,
        y: (dockedSafe.y + dockedSafe.height / 2 - fitted.offsetY) / tileCssPx,
      },
      retained: true,
    };
    expectSameRender(rendered(docked, preservedFit), {
      scale: fitted.scale,
      offsetX: fitted.offsetX,
      offsetY: fitted.offsetY,
    });

    expect(rebaseCameraForResize(docked, full, map, preservedFit)).toBeNull();
  });

  it("a retained sub-fit view ignores pan and Zoom Out and anchors Zoom In without a jump", () => {
    // What a framed docked view becomes after the board grows. Off-center:
    // anchoring and the no-op rules are only meaningful away from the
    // letterboxed midpoint.
    const retained: Camera = {
      zoom: 0.6,
      center: { x: map.width / 2 - 6, y: map.height / 2 + 4 },
      retained: true,
    };
    expect(retained.zoom).toBeLessThan(1);
    expect(retained.center.x).not.toBeCloseTo(map.width / 2);
    expect(retained.center.y).not.toBeCloseTo(map.height / 2);

    expect(panCamera(full, map, retained, 50, 50)).toBe(retained);
    expect(
      applyCameraAction(full, map, retained, { kind: "pan", x: 1, y: 0 }),
    ).toBe(retained);
    expect(
      zoomCameraAt(full, map, retained, 1 / ZOOM_STEP, { x: 100, y: 200 }),
    ).toBe(retained);
    expect(applyCameraAction(full, map, retained, { kind: "zoomOut" })).toBe(
      retained,
    );

    // A tiny wheel zoom-in over the map keeps the world point under the
    // cursor fixed and stays retained below fit.
    const anchor = { x: 500, y: 300 };
    const before = getBoardTransform(full, map, retained);
    const worldUnder = {
      x: (anchor.x - before.offsetX) / before.scale,
      y: (anchor.y - before.offsetY) / before.scale,
    };
    const wheeled = zoomCameraAt(full, map, retained, 1.01, anchor);
    expect(wheeled?.retained).toBe(true);
    const wheeledRender = getBoardTransform(full, map, wheeled);
    expect(
      wheeledRender.offsetX + worldUnder.x * wheeledRender.scale,
    ).toBeCloseTo(anchor.x, 6);
    expect(
      wheeledRender.offsetY + worldUnder.y * wheeledRender.scale,
    ).toBeCloseTo(anchor.y, 6);
  });

  it("small Zoom In steps stay retained below fit without jumping", () => {
    // A much narrower dock leaves a passive sub-fit camera after close.
    const start: Camera = {
      zoom: 0.6,
      center: { x: map.width / 2, y: map.height / 2 },
      retained: true,
    };
    expect(start.zoom).toBeLessThan(0.8);

    // Each small step stays passive below fit and keeps the world point
    // under the safe midpoint fixed.
    const anchor = { x: 640, y: 392 };
    const before = getBoardTransform(full, map, start);
    const worldUnder = {
      x: (anchor.x - before.offsetX) / before.scale,
      y: (anchor.y - before.offsetY) / before.scale,
    };
    let camera: Camera | null = start;
    for (let step = 0; step < 2; step += 1) {
      camera = zoomCameraAt(full, map, camera, ZOOM_STEP, anchor);
      expect(camera?.retained).toBe(true);
      expect(camera!.zoom).toBeLessThan(1);
      const t = getBoardTransform(full, map, camera);
      expect(t.offsetX + worldUnder.x * t.scale).toBeCloseTo(anchor.x, 6);
      expect(t.offsetY + worldUnder.y * t.scale).toBeCloseTo(anchor.y, 6);
    }
  });

  it("a retained view landing on exactly Fit zoom stays put unless it is the canonical Fit", () => {
    // A passive sub-fit view with noncanonical (letterboxed) offsets along the
    // horizontally letterboxed axis: one ×1.25 step lands zoom on exactly 1,
    // and the anchored view must not snap to the canonical Fit transform.
    const retained = {
      zoom: 0.8,
      center: { x: map.width / 2 + 0.3, y: map.height / 2 },
      retained: true,
    };
    const anchor = { x: 640, y: 372 };
    const before = getBoardTransform(full, map, retained);
    const worldUnder = {
      x: (anchor.x - before.offsetX) / before.scale,
      y: (anchor.y - before.offsetY) / before.scale,
    };

    const landed = zoomCameraAt(full, map, retained, ZOOM_STEP, anchor);
    expect(landed!.zoom).toBe(1);
    expect(landed?.retained).toBe(true);
    // The world point under the anchor never moves (no Fit snap).
    const after = getBoardTransform(full, map, landed);
    expect(after.offsetX + worldUnder.x * after.scale).toBeCloseTo(anchor.x, 6);
    expect(after.offsetY + worldUnder.y * after.scale).toBeCloseTo(anchor.y, 6);
    // Subsequent interactions: sub-fit rules still apply while contained and
    // retained — pan and Zoom Out are no-ops, and zooming past the letterbox
    // margin resumes ordinary clamped navigation.
    expect(panCamera(full, map, landed, 50, 50)).toBe(landed);
    expect(zoomCameraAt(full, map, landed, 1 / ZOOM_STEP, anchor)).toBe(landed);
    const nextStep = zoomCameraAt(full, map, landed, 1.5, anchor);
    expect(nextStep?.retained).toBeFalsy();
    expect(nextStep!.zoom).toBeGreaterThan(1);

    // A retained view whose complete transform already is the canonical Fit
    // still coalesces back to `null` at zoom 1.
    const canonicalCenter = {
      zoom: 0.8,
      center: { x: map.width / 2, y: map.height / 2 },
      retained: true,
    };
    const middle = {
      x: full.width / 2,
      y: (HUD_INSET.top + full.height - HUD_INSET.bottom) / 2,
    };
    const fitted = zoomCameraAt(full, map, canonicalCenter, ZOOM_STEP, middle);
    expect(fitted).toBeNull();
  });

  it("zooming in from a passive view never snaps and resumes ordinary navigation", () => {
    const letterboxed = rebaseCameraForResize(full, docked, map, framed)!;
    const anchor = { x: 400, y: 392 };
    const before = getBoardTransform(docked, map, letterboxed);
    const worldUnder = {
      x: (anchor.x - before.offsetX) / before.scale,
      y: (anchor.y - before.offsetY) / before.scale,
    };

    let camera: Camera | null = letterboxed;
    for (let step = 0; step < 6; step += 1) {
      camera = zoomCameraAt(docked, map, camera, ZOOM_STEP, anchor);
      // The drawn point under the anchor never jumps, passive or not.
      const t = getBoardTransform(docked, map, camera);
      expect(t.offsetX + worldUnder.x * t.scale).toBeCloseTo(anchor.x, 6);
      expect(t.offsetY + worldUnder.y * t.scale).toBeCloseTo(anchor.y, 6);
      if (camera?.retained !== true) break;
    }
    // Once zoomed past fit with the view inside the ordinary clamp range,
    // the passive flag hands control back to clamped navigation.
    expect(camera?.retained).toBeFalsy();
    expect(camera!.zoom).toBeGreaterThan(1);
  });

  it("a retained zoomed pan stays bounded and resumes ordinary clamped navigation", () => {
    // A framed docked camera leaves a passive above-fit view with a cropped
    // edge; an endless drag must stop at the ordinary map boundary instead of
    // pushing the whole map off the board.
    const opened = rebaseCameraForResize(full, docked, map, framed)!;
    expect(opened.retained).toBe(true);
    const dragged = panCamera(docked, map, opened, -1e6, -1e6)!;
    expect(dragged).toEqual(clampCamera(docked, map, dragged));
    const drawn = getBoardTransform(docked, map, dragged);
    expect(drawn.offsetX).toBeLessThan(docked.width);
    expect(drawn.offsetX + drawn.width).toBeGreaterThan(0);
    expect(drawn.offsetY).toBeLessThan(docked.height);
    expect(drawn.offsetY + drawn.height).toBeGreaterThan(0);

    // Closing the dock on a corner-anchored zoom can park a passive center
    // outside the ordinary range. Panning further out is blocked at the
    // passive placement; panning back re-enters ordinary clamped navigation.
    const corner = zoomCameraAt(docked, map, null, 3, { x: 650, y: 392 })!;
    const offRange = rebaseCameraForResize(docked, full, map, corner)!;
    expect(offRange.retained).toBe(true);
    const ordinary = clampCamera(full, map, offRange);
    expect(ordinary.zoom).toBeCloseTo(offRange.zoom, 9);
    expect(ordinary.center).not.toEqual(offRange.center);

    const outward = panCamera(full, map, offRange, -400, 0)!;
    expect(outward.center.x).toBe(offRange.center.x);
    expect(outward.retained).toBe(true);

    const backIn = panCamera(full, map, offRange, 1e6, 0)!;
    expect(backIn.retained).toBeFalsy();
    expect(backIn).toEqual(clampCamera(full, map, backIn));
  });

  it("Zoom Out on a retained view with a cropped edge shrinks below fit until the whole map is inside", () => {
    // The dock-toggle trap: a framed camera rebased onto the narrower docked
    // board parks the camera with the map's right edge cropped offscreen.
    // Zoom Out must not stop at zoom 1 — it crosses below fit until every
    // edge is inside the safe viewport.
    const opened = rebaseCameraForResize(full, docked, map, framed)!;
    expect(opened.retained).toBe(true);
    expect(opened.zoom).toBeGreaterThan(1);
    const parked = getBoardTransform(docked, map, opened);
    expect(parked.offsetX + parked.width).toBeGreaterThan(docked.width);

    let camera: Camera | null = opened;
    const safe = safeViewport(docked);
    for (let step = 0; step < 12; step += 1) {
      const next = applyCameraAction(docked, map, camera, {
        kind: "zoomOut",
      });
      if (next === camera) break;
      camera = next;
    }
    // Recovery crossed below zoom 1 and stayed retained rather than snapping
    // back to canonical Fit (`null`).
    expect(camera).not.toBeNull();
    expect(camera?.retained).toBe(true);
    expect(camera!.zoom).toBeLessThan(1);
    const t = getBoardTransform(docked, map, camera);
    expect(t.offsetX).toBeGreaterThanOrEqual(safe.x - 1e-6);
    expect(t.offsetX + t.width).toBeLessThanOrEqual(safe.x + safe.width + 1e-6);
    expect(t.offsetY).toBeGreaterThanOrEqual(safe.y - 1e-6);
    expect(t.offsetY + t.height).toBeLessThanOrEqual(
      safe.y + safe.height + 1e-6,
    );
    // Once the whole map is inside, Zoom Out becomes a no-op again.
    expect(applyCameraAction(docked, map, camera, { kind: "zoomOut" })).toBe(
      camera,
    );
  });

  it("wheel Zoom Out anchored in an exposed HUD inset cannot collapse the map into the HUD", () => {
    // Same docked crop as above, but the wheel pointer sits on exposed
    // canvas above the 72px safe top: anchoring the shrink there would
    // converge the map onto a point it can never bring inside the safe
    // viewport. The anchor must fall back to the safe edge so the shrink
    // still lands the whole map inside and then stops.
    const opened = rebaseCameraForResize(full, docked, map, framed)!;
    expect(opened.retained).toBe(true);

    let camera: Camera | null = opened;
    const safe = safeViewport(docked);
    const anchor = { x: 10, y: 10 };
    for (let step = 0; step < 100; step += 1) {
      const next = zoomCameraAt(docked, map, camera, 1 / ZOOM_STEP, anchor);
      if (next === camera) break;
      camera = next;
    }

    const t = getBoardTransform(docked, map, camera);
    expect(t.offsetX).toBeGreaterThanOrEqual(safe.x - 1e-6);
    expect(t.offsetX + t.width).toBeLessThanOrEqual(safe.x + safe.width + 1e-6);
    expect(t.offsetY).toBeGreaterThanOrEqual(safe.y - 1e-6);
    expect(t.offsetY + t.height).toBeLessThanOrEqual(
      safe.y + safe.height + 1e-6,
    );
    expect(zoomCameraAt(docked, map, camera, 1 / ZOOM_STEP, anchor)).toBe(
      camera,
    );
  });

  it("wheel Zoom Out anchored in an exposed HUD inset lands a top-cropped map inside", () => {
    // The fixture above starts with the map's top already at the safe edge.
    // With the top cropped offscreen instead, the shrink anchors at the
    // clamped safe edge (anchor.y = 10 lands on safe.y) and the cropped
    // edge approaches it without crossing — still converging until every
    // edge is inside.
    let camera: Camera | null = {
      zoom: 1.4,
      center: { x: 42, y: 33 },
      retained: true,
    };
    const safe = safeViewport(docked);
    const parked = getBoardTransform(docked, map, camera);
    expect(parked.offsetY).toBeLessThan(safe.y);
    expect(parked.offsetX).toBeLessThan(safe.x);

    const anchor = { x: 10, y: 10 };
    for (let step = 0; step < 100; step += 1) {
      const next = zoomCameraAt(docked, map, camera, 1 / ZOOM_STEP, anchor);
      if (next === camera) break;
      camera = next;
    }

    const t = getBoardTransform(docked, map, camera);
    expect(t.offsetX).toBeGreaterThanOrEqual(safe.x - 1e-6);
    expect(t.offsetX + t.width).toBeLessThanOrEqual(safe.x + safe.width + 1e-6);
    expect(t.offsetY).toBeGreaterThanOrEqual(safe.y - 1e-6);
    expect(t.offsetY + t.height).toBeLessThanOrEqual(
      safe.y + safe.height + 1e-6,
    );
    expect(zoomCameraAt(docked, map, camera, 1 / ZOOM_STEP, anchor)).toBe(
      camera,
    );
  });

  it("wheel Zoom Out anchored a pixel inside a cropped safe edge cannot collapse the map to a dot", () => {
    // A pointer just inside the safe top edge anchors the shrink to a
    // world point deep in the map, so the cropped edge's approach to the
    // safe boundary is proportional to tilePx: the map could collapse to
    // a few CSS pixels before mapInsideSafe ever stopped it.
    const smallBoard = { width: 600, height: 500 };
    const largeBoard = { width: 1600, height: 1000 };
    const zoomed = zoomCameraAt(smallBoard, map, null, 2, {
      x: 300,
      y: 250,
    })!;
    const pannedToBottom = panCamera(smallBoard, map, zoomed, 0, -1e6)!;
    const resized = rebaseCameraForResize(
      smallBoard,
      largeBoard,
      map,
      pannedToBottom,
    )!;
    expect(resized.retained).toBe(true);
    expect(getBoardTransform(largeBoard, map, resized).offsetY).toBeLessThan(
      HUD_INSET.top,
    );

    const safe = safeViewport(largeBoard);
    const anchor = { x: 100, y: safe.y + 1 };
    let camera: Camera | null = resized;
    for (let step = 0; step < 100; step += 1) {
      const next = zoomCameraAt(largeBoard, map, camera, 1 / ZOOM_STEP, anchor);
      if (next === camera) break;
      camera = next;
    }

    const t = getBoardTransform(largeBoard, map, camera);
    expect(t.offsetX).toBeGreaterThanOrEqual(safe.x - 1e-6);
    expect(t.offsetX + t.width).toBeLessThanOrEqual(safe.x + safe.width + 1e-6);
    expect(t.offsetY).toBeGreaterThanOrEqual(safe.y - 1e-6);
    expect(t.offsetY + t.height).toBeLessThanOrEqual(
      safe.y + safe.height + 1e-6,
    );
    // The recovered view keeps the map at a useful size instead of
    // shrinking toward the anchor until nothing is left.
    expect(t.height).toBeGreaterThan(safe.height / 2);
    expect(zoomCameraAt(largeBoard, map, camera, 1 / ZOOM_STEP, anchor)).toBe(
      camera,
    );
  });

  it("a tiny wheel Zoom Out on a retained cropped view never snaps larger", () => {
    const letterboxed = rebaseCameraForResize(full, docked, map, framed)!;
    expect(letterboxed.zoom).toBeGreaterThan(1);

    const anchor = { x: 400, y: 392 };
    const before = getBoardTransform(docked, map, letterboxed);
    const worldUnder = {
      x: (anchor.x - before.offsetX) / before.scale,
      y: (anchor.y - before.offsetY) / before.scale,
    };
    const wheeled = zoomCameraAt(docked, map, letterboxed, 0.99, anchor);
    // Not snapped up toward Fit, and the drawn point stays under the cursor.
    expect(wheeled!.zoom).toBeCloseTo(letterboxed.zoom * 0.99, 9);
    const after = getBoardTransform(docked, map, wheeled);
    expect(after.offsetX + worldUnder.x * after.scale).toBeCloseTo(anchor.x, 6);
    expect(after.offsetY + worldUnder.y * after.scale).toBeCloseTo(anchor.y, 6);
  });

  it("wheel-zooming over the blank margin after a framed dock cannot push the map offstage", () => {
    const stage = { width: 1024, height: 768 };
    const dockedStage = { width: 664, height: 768 };
    // A framed camera is docked, then the dock closes to expose a blank
    // margin at x = 664..1024.
    const dockedFramed: Camera = {
      zoom: 1.1,
      center: { x: map.width / 2, y: map.height / 2 },
    };
    let camera: Camera | null = rebaseCameraForResize(
      dockedStage,
      stage,
      map,
      dockedFramed,
    );
    expect(camera?.retained).toBe(true);

    // Repeatedly wheel-zoom in with the cursor in the blank margin (x = 970).
    for (let step = 0; step < 20; step += 1) {
      camera = zoomCameraAt(stage, map, camera, ZOOM_STEP, {
        x: 970,
        y: 384,
      });
    }

    const drawn = getBoardTransform(stage, map, camera);
    expect(drawn.offsetX).toBeLessThan(stage.width);
    expect(drawn.offsetX + drawn.width).toBeGreaterThan(0);
    expect(drawn.offsetY).toBeLessThan(stage.height);
    expect(drawn.offsetY + drawn.height).toBeGreaterThan(0);
    // At least a quarter-stage strip of the map stays visible onstage.
    expect(drawn.offsetX + drawn.width).toBeGreaterThanOrEqual(
      stage.width * 0.25 - 1e-6,
    );
  });

  it("allows panning back into view when a sub-fit retained camera still has a cropped edge", () => {
    const smallBoard = { width: 600, height: 500 };
    const largeBoard = { width: 1600, height: 1000 };
    const zoomed = zoomCameraAt(smallBoard, map, null, 2, { x: 300, y: 250 })!;
    const pannedToRightEdge = panCamera(smallBoard, map, zoomed, -1e6, 0)!;
    const resized = rebaseCameraForResize(
      smallBoard,
      largeBoard,
      map,
      pannedToRightEdge,
    )!;
    expect(resized.retained).toBe(true);
    expect(resized.zoom).toBeLessThan(1);

    const before = getBoardTransform(largeBoard, map, resized);
    expect(before.offsetX).toBeLessThan(0);

    // Dragging/panning further left cannot push the cropped left edge further offscreen.
    const outward = panCamera(largeBoard, map, resized, -100, 0)!;
    expect(outward.center.x).toBe(resized.center.x);

    // Dragging/keyboard-panning right recovers the cropped left side without snapping zoom.
    const stepped = applyCameraAction(largeBoard, map, resized, {
      kind: "pan",
      x: -1,
      y: 0,
    })!;
    expect(stepped.zoom).toBeCloseTo(resized.zoom, 9);
    const afterStep = getBoardTransform(largeBoard, map, stepped);
    expect(afterStep.offsetX).toBeGreaterThan(before.offsetX);

    const fullyRecovered = panCamera(largeBoard, map, stepped, 1e6, 0)!;
    expect(fullyRecovered.zoom).toBeCloseTo(resized.zoom, 9);
    const afterFull = getBoardTransform(largeBoard, map, fullyRecovered);
    expect(afterFull.offsetX).toBeGreaterThanOrEqual(0);
    expect(afterFull.offsetX + afterFull.width).toBeLessThanOrEqual(
      largeBoard.width,
    );
  });
});

describe("chapter goals dot", () => {
  const map = createTestGameState().map;
  const width = 1280;
  const height = 800;
  const inset = GOALS_CARD_WIDTH + GOALS_CARD_MARGIN * 2;
  const openBoard = { width, height, leftInset: inset };
  const closedBoard = { width, height };

  it("resolves folded state and reserves room only for an open chapter card on a wide map", () => {
    expect(chapterGoalsFolded(null, GOALS_CARD_MIN_MAP_WIDTH - 1)).toBe(true);
    expect(chapterGoalsFolded(null, GOALS_CARD_MIN_MAP_WIDTH)).toBe(false);
    expect(chapterGoalsFolded(false, GOALS_CARD_MIN_MAP_WIDTH - 1)).toBe(false);
    expect(chapterGoalsFolded(true, GOALS_CARD_MIN_MAP_WIDTH)).toBe(true);

    expect(
      chapterGoalsInset({
        width: GOALS_CARD_MIN_MAP_WIDTH,
        isChapter: true,
        folded: false,
      }),
    ).toBe(inset);
    expect(
      chapterGoalsInset({
        width: GOALS_CARD_MIN_MAP_WIDTH - 1,
        isChapter: true,
        folded: false,
      }),
    ).toBe(0);
    expect(chapterGoalsInset({ width, isChapter: true, folded: true })).toBe(0);
    expect(chapterGoalsInset({ width, isChapter: true, folded: null })).toBe(
      inset,
    );
    expect(chapterGoalsInset({ width, isChapter: false, folded: false })).toBe(
      0,
    );
  });

  it("auto-folds a 924 px Build stage before West End street names fall below their floor", () => {
    const westEnd = { width: 56, height: 36 };
    const buildStage = { width: 924, height: 768 };

    expect(
      chapterGoalsInset({
        width: buildStage.width,
        isChapter: true,
        folded: null,
      }),
    ).toBe(0);
    expect(fitScale(buildStage, westEnd) * tileSize).toBeGreaterThanOrEqual(11);

    const openAtThreshold = {
      width: GOALS_CARD_MIN_MAP_WIDTH,
      height: buildStage.height,
      leftInset: GOALS_CARD_WIDTH + GOALS_CARD_MARGIN * 2,
    };
    expect(fitScale(openAtThreshold, westEnd) * tileSize).toBeCloseTo(11, 5);
  });

  it("fits and centers the map inside the safe area right of the inset", () => {
    const transform = getBoardTransform(openBoard, map);
    const safe = {
      x: inset,
      y: HUD_INSET.top,
      width: width - inset,
      height: height - HUD_INSET.top - HUD_INSET.bottom,
    };
    expect(transform.scale).toBeCloseTo(fitScale(openBoard, map), 9);
    expect(transform.offsetX).toBeCloseTo(
      safe.x + (safe.width - transform.width) / 2,
      6,
    );
    expect(transform.offsetY).toBeCloseTo(
      safe.y + (safe.height - transform.height) / 2,
      6,
    );
  });

  it("maps a click to the same tile with and without the inset", () => {
    const canvas = document.createElement("canvas");
    Object.defineProperty(canvas, "getBoundingClientRect", {
      value: () => mockRect(width, height),
    });
    const tile = { x: 5, y: 3 };
    const point = (transform: ReturnType<typeof getBoardTransform>) => ({
      clientX: transform.offsetX + (tile.x + 0.5) * tileSize * transform.scale,
      clientY: transform.offsetY + (tile.y + 0.5) * tileSize * transform.scale,
    });
    const openTransform = getBoardTransform(openBoard, map);
    const closedTransform = getBoardTransform(closedBoard, map);

    expect(
      canvasToWorld(
        canvas,
        point(openTransform).clientX,
        point(openTransform).clientY,
        map,
        openTransform,
      )?.tile,
    ).toEqual(tile);
    expect(
      canvasToWorld(
        canvas,
        point(closedTransform).clientX,
        point(closedTransform).clientY,
        map,
        closedTransform,
      )?.tile,
    ).toEqual(tile);
    expect(point(openTransform).clientX).not.toBeCloseTo(
      point(closedTransform).clientX,
      1,
    );
  });

  it("keeps a zoomed map's pixels and refits a fitted map across the inset", () => {
    // Width-limited so the inset shrinks the fit scale and the rebased zoom
    // has to compensate to preserve drawn pixels.
    const wideClosed = { width, height: 1200 };
    const wideOpen = { width, height: 1200, leftInset: inset };
    const zoomed = zoomCameraAt(wideClosed, map, null, 2, { x: 500, y: 400 })!;
    const before = getBoardTransform(wideClosed, map, zoomed);
    const rebased = rebaseCameraForResize(wideClosed, wideOpen, map, zoomed);
    expect(rebased).not.toBeNull();
    const opened = getBoardTransform(wideOpen, map, rebased);
    expect(opened.scale).toBeCloseTo(before.scale, 9);
    expect(opened.offsetX).toBeCloseTo(before.offsetX, 6);
    expect(opened.offsetY).toBeCloseTo(before.offsetY, 6);
    expect(rebased?.zoom).not.toBeCloseTo(zoomed.zoom, 6);

    const foldedBack = rebaseCameraForResize(
      wideOpen,
      wideClosed,
      map,
      rebased,
    );
    const back = getBoardTransform(wideClosed, map, foldedBack);
    expect(back.scale).toBeCloseTo(before.scale, 9);
    expect(back.offsetX).toBeCloseTo(before.offsetX, 6);
    expect(back.offsetY).toBeCloseTo(before.offsetY, 6);

    // Canonical Fit stays null and refits to the space right of the card,
    // then centres again on the full board when folded.
    expect(rebaseCameraForResize(wideClosed, wideOpen, map, null)).toBeNull();
    const openFit = getBoardTransform(wideOpen, map, null);
    const closedFit = getBoardTransform(wideClosed, map, null);
    expect(rebaseCameraForResize(wideOpen, wideClosed, map, null)).toBeNull();
    expect(openFit.offsetX).toBeGreaterThan(closedFit.offsetX);
    expect(getBoardTransform(wideClosed, map, null).offsetX).toBeCloseTo(
      closedFit.offsetX,
      6,
    );
  });
});
