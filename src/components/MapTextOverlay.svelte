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

  // How far a single-line label rises above its anchor: the 8px gap, 16px
  // line, 4px vertical padding and 2px top/bottom border of .map-text-item.
  const LABEL_RISE_PX = 30;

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
    leaderCrossesCard: boolean;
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
    width?: number;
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
    const placedFailureBoxes: Array<{
      left: number;
      right: number;
      top: number;
      bottom: number;
    }> = [];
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
          leaderCrossesCard: false,
        };
      };
      const placedFailureOverlapArea = (candidate: LabelPlacement) => {
        let area = 0;
        for (const placedBox of placedFailureBoxes) {
          const overlapWidth =
            Math.min(candidate.right, placedBox.right) -
            Math.max(candidate.left, placedBox.left);
          const overlapHeight =
            Math.min(candidate.bottom, placedBox.bottom) -
            Math.max(candidate.top, placedBox.top);
          if (overlapWidth > 0 && overlapHeight > 0) {
            area += overlapWidth * overlapHeight;
          }
        }
        return area;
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
      // facing away from the card. Failed-leg guidance that still cannot
      // anchor floats near its marker with a visible leader — beside the
      // card only when the card actually covers an anchored placement.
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
      }
      if (item.kind === "routeFailure") {
        const tilePx = tileSize * transform.scale;
        const stripWidth = safeRight - safeLeft;
        const markerCenterY =
          transform.offsetY + (item.anchor.y + 0.5) * tilePx;
        const segmentCrossesCard = (
          x1: number,
          y1: number,
          x2: number,
          y2: number,
        ) => {
          if (occluder === undefined) return false;
          const cardLeft = occluder.left;
          const cardRight = occluder.left + occluder.width;
          const cardTop = occluder.top;
          const cardBottom = occluder.top + occluder.height;
          let t0 = 0;
          let t1 = 1;
          const dx = x2 - x1;
          const dy = y2 - y1;
          const checks: Array<[number, number]> = [
            [-dx, x1 - cardLeft],
            [dx, cardRight - x1],
            [-dy, y1 - cardTop],
            [dy, cardBottom - y1],
          ];
          for (const [p, q] of checks) {
            if (p === 0) {
              if (q < 0) return false;
              continue;
            }
            const t = q / p;
            if (p < 0) {
              if (t > t1) return false;
              t0 = Math.max(t0, t);
            } else {
              if (t < t0) return false;
              t1 = Math.min(t1, t);
            }
          }
          return t0 <= t1;
        };
        const step = labelHeight + 4;
        const addFloating = (
          boxLeft: number,
          desiredTop: number,
          availableWidth: number,
          minTop: number,
          maxTop: number,
        ) => {
          const renderedWidth = Math.min(width, availableWidth);
          const boxRight = boxLeft + renderedWidth;
          const collidesWithPlaced = (candidateTop: number) =>
            placedFailureBoxes.some(
              (placedBox) =>
                boxLeft < placedBox.right &&
                boxRight > placedBox.left &&
                candidateTop < placedBox.bottom &&
                candidateTop + labelHeight > placedBox.top,
            );
          const tops = [desiredTop];
          for (let offset = step; offset <= maxTop - minTop; offset += step) {
            const down = desiredTop + offset;
            const up = desiredTop - offset;
            if (down <= maxTop) tops.push(down);
            if (up >= minTop) tops.push(up);
          }
          const boxTop =
            tops.find((candidateTop) => !collidesWithPlaced(candidateTop)) ??
            desiredTop;
          const targetX = Math.min(Math.max(left, boxLeft), boxRight);
          const targetY = Math.min(
            Math.max(markerCenterY, boxTop),
            boxTop + labelHeight,
          );
          candidates.push({
            below: false,
            side: "center",
            maxWidth: availableWidth,
            left: boxLeft,
            right: boxRight,
            top: boxTop,
            bottom: boxTop + labelHeight,
            floating: true,
            leaderCrossesCard: segmentCrossesCard(
              left,
              markerCenterY,
              targetX,
              targetY,
            ),
          });
        };

        // Card-edge strips answer a card conflict only. When the card is
        // irrelevant and the collision is with another failure label, step the
        // guidance vertically beside its own marker instead of pulling it
        // across the board to the card.
        const anchoredOverlapCard =
          occluder !== undefined &&
          candidates.some((candidate) => cardOverlapArea(candidate) > 0);
        const anchoredBlockedByPlaced =
          placedFailureBoxes.length > 0 &&
          candidates.every(
            (candidate) => placedFailureOverlapArea(candidate) > 0,
          );
        const anchoredAllClipped = !candidates.some(
          (candidate) => candidate.maxWidth >= width,
        );
        if (occluder !== undefined && anchoredOverlapCard) {
          const belowTop = occluder.top + occluder.height + EDGE_PX;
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
              belowTop,
              safeBottom - labelHeight,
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
              safeTop,
              aboveBottom - labelHeight,
            );
          }
          const centeredTop = Math.min(
            Math.max(markerCenterY - labelHeight / 2, safeTop),
            Math.max(safeTop, safeBottom - labelHeight),
          );
          const rightLeft = occluder.left + occluder.width + EDGE_PX;
          const rightWidth = safeRight - rightLeft;
          if (rightWidth >= MIN_LABEL_WIDTH_PX) {
            addFloating(
              rightLeft,
              centeredTop,
              rightWidth,
              safeTop,
              safeBottom - labelHeight,
            );
          }
        } else if (
          (anchoredBlockedByPlaced || anchoredAllClipped) &&
          stripWidth >= MIN_LABEL_WIDTH_PX &&
          safeBottom - safeTop >= labelHeight
        ) {
          const renderedWidth = Math.min(width, stripWidth);
          const localLeft = Math.min(
            Math.max(left - renderedWidth / 2, safeLeft),
            safeRight - renderedWidth,
          );
          const naturalTop = Math.min(
            Math.max(candidates[0].top, safeTop),
            Math.max(safeTop, safeBottom - labelHeight),
          );
          addFloating(
            localLeft,
            naturalTop,
            stripWidth,
            safeTop,
            safeBottom - labelHeight,
          );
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
      const clearCandidates = clearPool.filter(
        (candidate) => cardOverlapArea(candidate) === 0,
      );
      const placedClearCandidates = clearCandidates.filter(
        (candidate) => placedFailureOverlapArea(candidate) === 0,
      );
      const clearAvailable =
        placedClearCandidates.length > 0
          ? placedClearCandidates
          : clearCandidates;
      const clearWithoutHiddenLeader = clearAvailable.filter(
        (candidate) => !candidate.leaderCrossesCard,
      );
      const clearChoice =
        clearWithoutHiddenLeader.length > 0
          ? clearWithoutHiddenLeader
          : clearAvailable;
      // Keep a readable clear placement that fits the guidance ahead of an
      // anchored edge candidate that would only show a few characters.
      const clearFit = clearChoice.find(
        (candidate) => candidate.maxWidth >= width,
      );
      const widestClear = clearChoice.reduce<LabelPlacement | undefined>(
        (best, candidate) =>
          best === undefined || candidate.maxWidth > best.maxWidth
            ? candidate
            : best,
        undefined,
      );
      const chosen =
        clearFit ??
        widestClear ??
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
        placedFailureBoxes.push({
          left: chosen.left,
          right: chosen.right,
          top: chosen.top,
          bottom: chosen.bottom,
        });
        return [
          {
            ...item,
            left: chosen.left,
            top: chosen.top,
            below: false,
            side: "center",
            maxWidth: chosen.maxWidth,
            width: chosen.right - chosen.left,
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
      if (item.kind === "routeFailure") {
        placedFailureBoxes.push({
          left: chosen.left,
          right: chosen.right,
          top: chosen.top,
          bottom: chosen.bottom,
        });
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
      style:width={item.width === undefined ? undefined : `${item.width}px`}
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
