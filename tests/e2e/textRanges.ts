/** Page-side text geometry shared by the Lines dock and Build tile
 *  single-line checks. `locator.evaluate`/`page.evaluate` serialize this
 *  function into the page, so it must stay self-contained — no
 *  module-scope references.
 *
 *  Element client rects are not enough for flex items: a wrapping flex
 *  item keeps one element box while its text fragments onto several line
 *  boxes. Range.getClientRects() returns one rect per inline fragment, so
 *  the text is single-line iff every fragment shares one line box — the
 *  pattern commandShelf.spec.ts established for Build card meta. */

export interface TextLineBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface TextLineMeasurement {
  /** Client rects on the element's own box. */
  elementRects: number;
  /** Every text fragment shares one line box (top/height within 1px). */
  singleLine: boolean;
  /** The element's border box. */
  elementBox: TextLineBox;
  /** Union of the text fragment bounds (the element box when the range
   *  yields no fragments). */
  textBox: TextLineBox;
  /** The boundary's content box: border box minus border and padding. */
  contentBox: TextLineBox;
  /** Names of ancestors between the element and the boundary (exclusive)
   *  whose overflow clips the text union, or null when none do. */
  clippedBy: string | null;
}

export function measureTextLine(
  element: Element,
  boundarySelector: string,
): TextLineMeasurement {
  const range = document.createRange();
  range.selectNodeContents(element);
  const textRects = [...range.getClientRects()];
  const elementRect = element.getBoundingClientRect();
  // Range.getClientRects() returns one rect per inline fragment, not per
  // line; single-line iff every fragment shares one line box.
  const singleLine =
    textRects.length > 0 &&
    textRects.every(
      (rect) =>
        Math.abs(rect.top - textRects[0].top) <= 1 &&
        Math.abs(rect.height - textRects[0].height) <= 1,
    );
  // Union of the fragment bounds: the element box alone can sit inside
  // the boundary while nowrap glyphs overflow it, so the text bounds get
  // their own containment check.
  const textLeft =
    textRects.length === 0
      ? elementRect.left
      : Math.min(...textRects.map((rect) => rect.left));
  const textRight =
    textRects.length === 0
      ? elementRect.right
      : Math.max(...textRects.map((rect) => rect.right));
  const textTop =
    textRects.length === 0
      ? elementRect.top
      : Math.min(...textRects.map((rect) => rect.top));
  const textBottom =
    textRects.length === 0
      ? elementRect.bottom
      : Math.max(...textRects.map((rect) => rect.bottom));

  const boundary = element.closest(boundarySelector);
  if (boundary === null) {
    throw new Error(
      `measureTextLine: no ancestor matching ${boundarySelector}`,
    );
  }
  const boundaryStyle = getComputedStyle(boundary);
  const boundaryRect = boundary.getBoundingClientRect();
  const contentBox: TextLineBox = {
    left:
      boundaryRect.left +
      parseFloat(boundaryStyle.borderLeftWidth) +
      parseFloat(boundaryStyle.paddingLeft),
    right:
      boundaryRect.right -
      parseFloat(boundaryStyle.borderRightWidth) -
      parseFloat(boundaryStyle.paddingRight),
    top:
      boundaryRect.top +
      parseFloat(boundaryStyle.borderTopWidth) +
      parseFloat(boundaryStyle.paddingTop),
    bottom:
      boundaryRect.bottom -
      parseFloat(boundaryStyle.borderBottomWidth) -
      parseFloat(boundaryStyle.paddingBottom),
  };

  // Containment is not enough: an ancestor between the element and the
  // boundary could clip the nowrap glyphs while every box still measures
  // inside. Walk that short chain and compare the text union against each
  // clipping ancestor's padding box. The walk stops at the boundary —
  // outer scroll containers are deliberately out of scope so an
  // offscreen-but-scrollable card cannot false-fail.
  const clippedBy: string[] = [];
  let clipAncestor: HTMLElement | null =
    element instanceof HTMLElement ? element : element.parentElement;
  while (clipAncestor !== null && clipAncestor !== boundary) {
    const style = getComputedStyle(clipAncestor);
    const rect = clipAncestor.getBoundingClientRect();
    const clipLeft = rect.left + parseFloat(style.borderLeftWidth);
    const clipTop = rect.top + parseFloat(style.borderTopWidth);
    const clipRight = rect.right - parseFloat(style.borderRightWidth);
    const clipBottom = rect.bottom - parseFloat(style.borderBottomWidth);
    const name =
      clipAncestor.className.trim().split(/\s+/)[0] ||
      clipAncestor.tagName.toLowerCase();
    if (
      ["hidden", "clip", "auto", "scroll"].includes(style.overflowX) &&
      (textLeft < clipLeft - 1 || textRight > clipRight + 1)
    ) {
      clippedBy.push(`${name} overflow-x`);
    }
    if (
      ["hidden", "clip", "auto", "scroll"].includes(style.overflowY) &&
      (textTop < clipTop - 1 || textBottom > clipBottom + 1)
    ) {
      clippedBy.push(`${name} overflow-y`);
    }
    clipAncestor = clipAncestor.parentElement;
  }

  return {
    elementRects: element.getClientRects().length,
    singleLine,
    elementBox: {
      left: elementRect.left,
      right: elementRect.right,
      top: elementRect.top,
      bottom: elementRect.bottom,
    },
    textBox: {
      left: textLeft,
      right: textRight,
      top: textTop,
      bottom: textBottom,
    },
    contentBox,
    clippedBy: clippedBy.length === 0 ? null : clippedBy.join(", "),
  };
}

export interface TextLineGroupResult {
  /** One measurement per selector, in input order. */
  results: TextLineMeasurement[];
  /** Every element's text vertical center sits within 2px of the others —
   *  the controls share one line box. */
  sharedLine: boolean;
}

/** Sibling of measureTextLine for control groups (the −/value/+ stepper):
 *  measures every descendant selector against `boundary` in ONE DOM read,
 *  so per-tick rebuilds cannot skew the shared-line comparison — the same
 *  atomicity measuredBox established for cross-process locator queries.
 *  Call via `locator.evaluate(measureTextLineGroup, selectors)`. */
export function measureTextLineGroup(
  boundary: Element,
  elementSelectors: string[],
): TextLineGroupResult {
  const boundaryStyle = getComputedStyle(boundary);
  const boundaryRect = boundary.getBoundingClientRect();
  const contentBox: TextLineBox = {
    left:
      boundaryRect.left +
      parseFloat(boundaryStyle.borderLeftWidth) +
      parseFloat(boundaryStyle.paddingLeft),
    right:
      boundaryRect.right -
      parseFloat(boundaryStyle.borderRightWidth) -
      parseFloat(boundaryStyle.paddingRight),
    top:
      boundaryRect.top +
      parseFloat(boundaryStyle.borderTopWidth) +
      parseFloat(boundaryStyle.paddingTop),
    bottom:
      boundaryRect.bottom -
      parseFloat(boundaryStyle.borderBottomWidth) -
      parseFloat(boundaryStyle.paddingBottom),
  };

  const results = elementSelectors.map((selector) => {
    const element = boundary.querySelector(selector);
    if (element === null) {
      throw new Error(`measureTextLineGroup: ${selector} not under boundary`);
    }
    const range = document.createRange();
    range.selectNodeContents(element);
    const textRects = [...range.getClientRects()];
    const elementRect = element.getBoundingClientRect();
    const singleLine =
      textRects.length > 0 &&
      textRects.every(
        (rect) =>
          Math.abs(rect.top - textRects[0].top) <= 1 &&
          Math.abs(rect.height - textRects[0].height) <= 1,
      );
    const textLeft =
      textRects.length === 0
        ? elementRect.left
        : Math.min(...textRects.map((rect) => rect.left));
    const textRight =
      textRects.length === 0
        ? elementRect.right
        : Math.max(...textRects.map((rect) => rect.right));
    const textTop =
      textRects.length === 0
        ? elementRect.top
        : Math.min(...textRects.map((rect) => rect.top));
    const textBottom =
      textRects.length === 0
        ? elementRect.bottom
        : Math.max(...textRects.map((rect) => rect.bottom));

    const clippedBy: string[] = [];
    let clipAncestor: HTMLElement | null =
      element instanceof HTMLElement ? element : element.parentElement;
    while (clipAncestor !== null && clipAncestor !== boundary) {
      const style = getComputedStyle(clipAncestor);
      const rect = clipAncestor.getBoundingClientRect();
      const clipLeft = rect.left + parseFloat(style.borderLeftWidth);
      const clipTop = rect.top + parseFloat(style.borderTopWidth);
      const clipRight = rect.right - parseFloat(style.borderRightWidth);
      const clipBottom = rect.bottom - parseFloat(style.borderBottomWidth);
      const name =
        clipAncestor.className.trim().split(/\s+/)[0] ||
        clipAncestor.tagName.toLowerCase();
      if (
        ["hidden", "clip", "auto", "scroll"].includes(style.overflowX) &&
        (textLeft < clipLeft - 1 || textRight > clipRight + 1)
      ) {
        clippedBy.push(`${name} overflow-x`);
      }
      if (
        ["hidden", "clip", "auto", "scroll"].includes(style.overflowY) &&
        (textTop < clipTop - 1 || textBottom > clipBottom + 1)
      ) {
        clippedBy.push(`${name} overflow-y`);
      }
      clipAncestor = clipAncestor.parentElement;
    }

    return {
      elementRects: element.getClientRects().length,
      singleLine,
      elementBox: {
        left: elementRect.left,
        right: elementRect.right,
        top: elementRect.top,
        bottom: elementRect.bottom,
      },
      textBox: {
        left: textLeft,
        right: textRight,
        top: textTop,
        bottom: textBottom,
      },
      contentBox,
      clippedBy: clippedBy.length === 0 ? null : clippedBy.join(", "),
    };
  });

  const centers = results.map(
    (result) => (result.textBox.top + result.textBox.bottom) / 2,
  );
  const sharedLine =
    centers.length > 0 && Math.max(...centers) - Math.min(...centers) <= 2;
  return { results, sharedLine };
}
