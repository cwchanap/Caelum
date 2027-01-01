<script module lang="ts">
  // Estimated label width: 12px Inter advances ~7.5px/char at this weight;
  // padding is 6px each side plus slack for the inset border. Overestimating
  // is safe — it only flips the label to a roomier side sooner.
  export const CHAR_PX = 7.5;
  export const PAD_PX = 16;
  export const EDGE_PX = 8;
</script>

<script lang="ts">
  import type { GameState } from "../domain/types";
  import type { UiState } from "../ui/uiState";
  import {
    chapterGoalsInset,
    getBoardTransform,
    HUD_INSET,
    tileSize,
    type Camera,
  } from "../render/boardTransform";
  import {
    selectMapTextOverlayItems,
    type MapTextOverlayItem,
  } from "../render/mapTextOverlay";
  import { placeMapNames } from "../render/mapNames";

  interface Props {
    state: GameState;
    ui: UiState;
    camera: Camera | null;
    /** Measured chapter goals card box in board CSS px, if it is visible. */
    occluder?: { left: number; top: number; width: number; height: number };
  }

  // Renamed to `game` so the local binding does not collide with the
  // `$state` rune.
  let { state: game, ui, camera, occluder }: Props = $props();

  let box = $state<{ width: number; height: number } | null>(null);

  // The overlay shares the board's full CSS box; feed that same box into
  // getBoardTransform so DOM labels land on the GPU-drawn geometry.
  function measureHost(element: HTMLDivElement) {
    const measure = () => {
      box = { width: element.clientWidth, height: element.clientHeight };
    };
    measure();
    if (typeof ResizeObserver !== "function") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return { destroy: () => observer.disconnect() };
  }

  const items = $derived(selectMapTextOverlayItems(game, ui));

  // The cursor badge is the only place preview cost, route impacts, and
  // rejections render, and the overlay below is aria-hidden. Mirror its
  // spoken text in a non-live sr-only element so assistive tech can inspect
  // the same preview before a click without announcing every hover change.
  const cursorReadout = $derived(
    items.find((item) => item.kind === "cursorBadge")?.a11yText ?? null,
  );

  // How far a label rises above its anchor: the 8px gap, 16px line and 2px
  // top/bottom padding of .map-text-item in styles.css.
  const LABEL_RISE_PX = 28;

  // A readable label needs at least a few characters beyond its padding; a
  // clipped edge candidate must not win just because it misses the card.
  const MIN_LABEL_WIDTH_PX = PAD_PX + CHAR_PX * 4;

  type LabelPlacement = {
    below: boolean;
    side: "left" | "center" | "right";
    maxWidth: number;
    left: number;
    right: number;
    top: number;
    bottom: number;
    floating: boolean;
  };

  // A cursor-badge note renders as a second block line, so the rise gains
  // exactly one .map-text-item line height (16px in styles.css).
  const NOTE_LINE_PX = 16;

  // Sits between a badge's price and its failure reason. A constant (not a
  // bare {" · "} mustache) because the linter rejects literal mustaches and
  // Svelte trims literal text whitespace at block edges.
  const REASON_SEPARATOR = " · ";

  // Leading space keeps the note's text separate from the main line's in
  // textContent; the block layout already breaks the visual line and a
  // line-initial space collapses.
  const NOTE_SEPARATOR = " ";

  // U+29BF (⦿) has no coverage in the fonts installed on the Linux test and
  // browser image, so it painted as a missing-glyph box. The badge keeps the
  // raw glyph in an sr-only span — textContent stays byte-identical for the
  // unit and e2e text assertions — while .map-text-dot draws the bullseye.
  const BULLET_GLYPH = "⦿";

  type PlacedItem = MapTextOverlayItem & {
    left: number;
    top: number;
    below: boolean;
    side: "left" | "center" | "right";
    maxWidth: number | null;
    floating?: boolean;
    leader?: {
      x1: number;
      y1: number;
      length: number;
      angle: number;
    };
  };

  const leftInset = $derived(
    box === null
      ? 0
      : chapterGoalsInset({
          width: box.width,
          isChapter: game.chapter !== null,
          folded: ui.goalsCardFolded,
        }),
  );
  const nameClipPath = $derived(
    leftInset > 0 ? `inset(0 0 0 ${leftInset}px)` : undefined,
  );

  const placed = $derived.by(() => {
    const transform =
      box === null
        ? null
        : getBoardTransform({ ...box, leftInset }, game.map, camera);
    if (transform === null) {
      return [] as PlacedItem[];
    }
    const boardWidth = box?.width ?? 0;
    const safeWidth = Math.max(0, boardWidth - leftInset);
    const safeLeft = leftInset + EDGE_PX;
    const safeRight = Math.max(safeLeft, boardWidth - EDGE_PX);
    const safeHeight = Math.max(
      0,
      (box?.height ?? 0) - HUD_INSET.top - HUD_INSET.bottom,
    );
    const safeTop = HUD_INSET.top;
    const safeBottom = safeTop + safeHeight;
    return items.flatMap((item): PlacedItem[] => {
      const viewportAnchor =
        item.kind === "cursorBadge" ? item.viewportAnchor : undefined;
      const anchorLeft =
        viewportAnchor === undefined
          ? transform.offsetX +
            (item.anchor.x + 0.5) * tileSize * transform.scale
          : leftInset + viewportAnchor.x * safeWidth;
      if (item.kind === "routeWaypoint") {
        // Centered inside the GPU-drawn handle circle.
        return [
          {
            ...item,
            left: anchorLeft,
            top:
              transform.offsetY +
              (item.anchor.y + 0.5) * tileSize * transform.scale,
            below: false,
            side: "center",
            maxWidth: null,
          },
        ];
      }
      // Labels hover above their tile, flipping below it on the top visible
      // row, or lower when tiles are too short to hold the label's rise.
      const tileTop =
        viewportAnchor === undefined
          ? transform.offsetY + item.anchor.y * tileSize * transform.scale
          : HUD_INSET.top + viewportAnchor.y * safeHeight;
      if (item.kind === "routeFailure") {
        // Failure guidance stays on its failed leg; a leg outside the visible
        // map must not be pulled into view and imply a visible failure. Test
        // the drawn marker centre (x and y), matching the canvas marker.
        const bottomEdge = (box?.height ?? 0) - HUD_INSET.bottom;
        const markerCenterY =
          transform.offsetY +
          (item.anchor.y + 0.5) * tileSize * transform.scale;
        const underCard =
          occluder === undefined
            ? anchorLeft < leftInset
            : anchorLeft >= occluder.left &&
              anchorLeft <= occluder.left + occluder.width &&
              markerCenterY >= occluder.top &&
              markerCenterY <= occluder.top + occluder.height;
        if (
          anchorLeft < 0 ||
          anchorLeft > boardWidth ||
          markerCenterY < HUD_INSET.top ||
          markerCenterY > bottomEdge ||
          underCard
        ) {
          return [];
        }
      }
      // Only cursor guidance is clamped into the safe viewport; map-anchored
      // labels and waypoint numbers keep their tile positions.
      const left =
        item.kind === "cursorBadge"
          ? Math.min(Math.max(anchorLeft, safeLeft), safeRight)
          : anchorLeft;
      const note = item.kind === "cursorBadge" ? item.note : undefined;
      const below =
        viewportAnchor !== undefined
          ? true
          : tileTop <
            Math.max(transform.offsetY, HUD_INSET.top) +
              Math.max(
                tileSize * transform.scale,
                LABEL_RISE_PX + (note === undefined ? 0 : NOTE_LINE_PX),
              );
      // The nowrap label cannot wrap and the overlay clips overflow, so the
      // flip is by *estimated fit*, not board thirds: center when the whole
      // label fits around the anchor, otherwise the side with the most room.
      // maxWidth caps the box inside the board with an ellipsis as backstop.
      // A danger badge appends " · <reason>", so count it in the estimate;
      // a note is its own line, so the longer of the two lines wins.
      const reasonChars =
        item.kind === "cursorBadge" && item.reason !== undefined
          ? item.reason.length + 3
          : 0;
      const width =
        Math.max(item.text.length + reasonChars, note?.length ?? 0) * CHAR_PX +
        PAD_PX;
      const spaceLeft = Math.max(0, left - safeLeft);
      const spaceRight = Math.max(0, safeRight - left);
      const spaceCenter = Math.max(0, Math.min(2 * spaceLeft, 2 * spaceRight));
      const side =
        width <= spaceCenter
          ? ("center" as const)
          : spaceRight >= spaceLeft
            ? ("left" as const)
            : ("right" as const);
      const labelHeight =
        LABEL_RISE_PX - 8 + (note === undefined ? 0 : NOTE_LINE_PX);
      const sideMaxWidth = (candidateSide: "left" | "center" | "right") =>
        candidateSide === "center"
          ? spaceCenter
          : candidateSide === "left"
            ? spaceRight
            : spaceLeft;
      const labelBox = (
        candidateBelow: boolean,
        candidateSide: "left" | "center" | "right",
      ): LabelPlacement => {
        const candidateMaxWidth = sideMaxWidth(candidateSide);
        const renderedWidth = Math.min(width, candidateMaxWidth);
        const labelLeft =
          candidateSide === "center"
            ? left - renderedWidth / 2
            : candidateSide === "left"
              ? left
              : left - renderedWidth;
        const boxTop = candidateBelow
          ? tileTop +
            (viewportAnchor === undefined ? tileSize * transform.scale : 0) +
            8
          : tileTop - LABEL_RISE_PX - (note === undefined ? 0 : NOTE_LINE_PX);
        return {
          below: candidateBelow,
          side: candidateSide,
          maxWidth: candidateMaxWidth,
          left: labelLeft,
          right: labelLeft + renderedWidth,
          top: boxTop,
          bottom: boxTop + labelHeight,
          floating: false,
        };
      };
      const cardOverlapArea = (candidate: LabelPlacement) => {
        if (occluder === undefined) return 0;
        const overlapWidth =
          Math.min(candidate.right, occluder.left + occluder.width) -
          Math.max(candidate.left, occluder.left);
        const overlapHeight =
          Math.min(candidate.bottom, occluder.top + occluder.height) -
          Math.max(candidate.top, occluder.top);
        return overlapWidth > 0 && overlapHeight > 0
          ? overlapWidth * overlapHeight
          : 0;
      };
      // A visible label must not sit behind the measured goals card: prefer
      // its normal placement, then the opposite tile side, then the side
      // facing away from the card. If all anchored placements are covered or
      // clipped, place the failed-leg guidance outside the card, aligned to
      // its marker, and keep that marker-to-label leader visible.
      const candidates: LabelPlacement[] = [labelBox(below, side)];
      const addCandidate = (
        candidateBelow: boolean,
        candidateSide: "left" | "center" | "right",
      ) => {
        if (
          !candidates.some(
            (candidate) =>
              candidate.below === candidateBelow &&
              candidate.side === candidateSide,
          )
        ) {
          candidates.push(labelBox(candidateBelow, candidateSide));
        }
      };
      if (occluder !== undefined) {
        addCandidate(!below, side);
        const awaySide =
          left > occluder.left + occluder.width
            ? ("left" as const)
            : left < occluder.left
              ? ("right" as const)
              : undefined;
        for (const candidateSide of [
          awaySide,
          "left",
          "right",
          "center",
        ] as const) {
          if (candidateSide === undefined) continue;
          addCandidate(below, candidateSide);
          addCandidate(!below, candidateSide);
        }
        if (item.kind === "routeFailure") {
          const tilePx = tileSize * transform.scale;
          const cardRight = occluder.left + occluder.width;
          const cardBottom = occluder.top + occluder.height;
          const stripWidth = safeRight - safeLeft;
          const addFloating = (
            boxLeft: number,
            boxTop: number,
            availableWidth: number,
          ) => {
            const renderedWidth = Math.min(width, availableWidth);
            candidates.push({
              below: false,
              side: "center",
              maxWidth: availableWidth,
              left: boxLeft,
              right: boxLeft + renderedWidth,
              top: boxTop,
              bottom: boxTop + labelHeight,
              floating: true,
            });
          };
          const belowTop = cardBottom + EDGE_PX;
          if (
            stripWidth >= MIN_LABEL_WIDTH_PX &&
            safeBottom - belowTop >= labelHeight
          ) {
            const renderedWidth = Math.min(width, stripWidth);
            addFloating(
              Math.min(
                Math.max(left - renderedWidth / 2, safeLeft),
                safeRight - renderedWidth,
              ),
              belowTop,
              stripWidth,
            );
          }
          const aboveBottom = occluder.top - EDGE_PX;
          if (
            stripWidth >= MIN_LABEL_WIDTH_PX &&
            aboveBottom - safeTop >= labelHeight
          ) {
            const renderedWidth = Math.min(width, stripWidth);
            addFloating(
              Math.min(
                Math.max(left - renderedWidth / 2, safeLeft),
                safeRight - renderedWidth,
              ),
              aboveBottom - labelHeight,
              stripWidth,
            );
          }
          const clampedBoxTop = (candidateBelow: boolean) => {
            const preferredTop = candidateBelow
              ? tileTop + tilePx + 8
              : tileTop - LABEL_RISE_PX;
            if (
              preferredTop >= safeTop &&
              preferredTop + labelHeight <= safeBottom
            ) {
              return preferredTop;
            }
            const flippedTop = candidateBelow
              ? tileTop - LABEL_RISE_PX
              : tileTop + tilePx + 8;
            if (
              flippedTop >= safeTop &&
              flippedTop + labelHeight <= safeBottom
            ) {
              return flippedTop;
            }
            return Math.min(
              Math.max(preferredTop, safeTop),
              Math.max(safeTop, safeBottom - labelHeight),
            );
          };
          const rightLeft = cardRight + EDGE_PX;
          const rightWidth = safeRight - rightLeft;
          if (rightWidth >= MIN_LABEL_WIDTH_PX) {
            addFloating(rightLeft, clampedBoxTop(below), rightWidth);
          }
          const leftWidth = occluder.left - EDGE_PX - safeLeft;
          if (leftWidth >= MIN_LABEL_WIDTH_PX) {
            const renderedWidth = Math.min(width, leftWidth);
            addFloating(
              occluder.left - EDGE_PX - renderedWidth,
              clampedBoxTop(below),
              leftWidth,
            );
          }
        }
      }
      const candidatesInSafeArea = candidates.filter(
        (candidate) =>
          candidate.top >= safeTop && candidate.bottom <= safeBottom,
      );
      const placementPool =
        candidatesInSafeArea.length > 0 ? candidatesInSafeArea : candidates;
      const usablePool = placementPool.filter(
        (candidate) => candidate.maxWidth >= MIN_LABEL_WIDTH_PX,
      );
      const clearPool = usablePool.length > 0 ? usablePool : placementPool;
      const chosen =
        clearPool.find((candidate) => cardOverlapArea(candidate) === 0) ??
        clearPool.reduce((best, candidate) =>
          cardOverlapArea(candidate) < cardOverlapArea(best) ? candidate : best,
        );
      if (chosen.floating) {
        const markerCenterY =
          transform.offsetY +
          (item.anchor.y + 0.5) * tileSize * transform.scale;
        const targetX = Math.min(Math.max(left, chosen.left), chosen.right);
        const targetY = Math.min(
          Math.max(markerCenterY, chosen.top),
          chosen.bottom,
        );
        const dx = targetX - left;
        const dy = targetY - markerCenterY;
        return [
          {
            ...item,
            left: chosen.left,
            top: chosen.top,
            below: false,
            side: "center",
            maxWidth: chosen.maxWidth,
            floating: true,
            leader: {
              x1: left,
              y1: markerCenterY,
              length: Math.hypot(dx, dy),
              angle: Math.atan2(dy, dx),
            },
          },
        ];
      }
      return [
        {
          ...item,
          left,
          top: chosen.below
            ? tileTop +
              (viewportAnchor === undefined ? tileSize * transform.scale : 0)
            : tileTop,
          below: chosen.below,
          side: chosen.side,
          maxWidth: chosen.maxWidth,
        },
      ];
    });
  });
  // Below this tile size the names would run into each other. A whole Medium
  // map beside an open panel still reaches it in the smallest window.
  const MIN_NAME_TILE_PX = 11;
  const NAME_CHAR_PX = 7;

  const mapNames = $derived.by(() => {
    if (box === null || game.mapNames.length === 0) return [];
    const { offsetX, offsetY, scale } = getBoardTransform(
      { ...box, leftInset },
      game.map,
      camera,
    );
    const tilePx = tileSize * scale;
    if (tilePx < MIN_NAME_TILE_PX) return [];
    return placeMapNames(game.mapNames, game.map, {
      minX: (leftInset - offsetX) / tilePx,
      minY: (HUD_INSET.top - offsetY) / tilePx,
      maxX: (box.width - offsetX) / tilePx,
      maxY: (box.height - HUD_INSET.bottom - offsetY) / tilePx,
    }).map((name) => {
      const top = offsetY + name.center.y * tilePx;
      // A name longer than its street stays inside the map's bottom edge.
      const lowestTop =
        offsetY +
        game.map.height * tilePx -
        (name.text.length * NAME_CHAR_PX) / 2;
      return {
        ...name,
        left: offsetX + name.center.x * tilePx,
        top: name.vertical ? Math.min(top, lowestTop) : top,
        maxWidth:
          name.widthTiles === null
            ? undefined
            : `${name.widthTiles * tilePx}px`,
      };
    });
  });
</script>

{#if cursorReadout !== null}
  <p class="sr-only" data-testid="map-text-cursor-readout">{cursorReadout}</p>
{/if}
<div
  class="map-text-overlay"
  data-testid="map-text-overlay"
  use:measureHost
  aria-hidden="true"
>
  <div class="map-name-layer" style:clip-path={nameClipPath}>
    {#each mapNames as name (name.text)}
      <span
        class={["map-name", name.vertical && "map-name-vertical"]}
        data-kind={name.kind}
        style="left: {name.left}px; top: {name.top}px"
        style:max-width={name.maxWidth}>{name.text}</span
      >
    {/each}
  </div>
  {#each placed as item, index (index)}
    {#if item.leader}
      <span
        class="map-text-leader"
        style="left: {item.leader.x1}px; top: {item.leader.y1}px; width: {item
          .leader.length}px; transform: rotate({item.leader.angle}rad)"
      ></span>
    {/if}
    <span
      class={[
        "map-text-item",
        !item.floating && item.below && "map-text-below",
        !item.floating && item.side === "left" && "map-text-side-left",
        !item.floating && item.side === "right" && "map-text-side-right",
        item.floating && "map-text-away",
        item.kind === "cursorBadge" &&
          item.tone === "warning" &&
          "map-text-warning",
        item.kind === "cursorBadge" &&
          item.tone === "danger" &&
          "map-text-danger",
      ]}
      data-kind={item.kind}
      style="left: {item.left}px; top: {item.top}px"
      style:max-width={item.maxWidth === null
        ? undefined
        : `${item.maxWidth}px`}
      >{#if item.kind === "cursorBadge" && item.text.startsWith(BULLET_GLYPH)}<span
          class="sr-only">{BULLET_GLYPH}</span
        ><span class="map-text-dot" aria-hidden="true"></span>{item.text.slice(
          BULLET_GLYPH.length,
        )}{:else}{item.text}{/if}{#if item.kind === "cursorBadge" && item.reason !== undefined}{REASON_SEPARATOR}<span
          class="map-text-reason">{item.reason}</span
        >{/if}{#if item.kind === "cursorBadge" && item.note !== undefined}{NOTE_SEPARATOR}<span
          class="map-text-note">{item.note}</span
        >{/if}</span
    >
  {/each}
</div>
