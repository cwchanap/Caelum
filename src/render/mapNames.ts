import type { MapName, Point } from "../domain/types";

/** The part of the map on screen, in tiles. */
export interface VisibleTiles {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PlacedMapName {
  kind: MapName["kind"];
  text: string;
  /** Label centre in tiles; `x: 3.5` is the middle of the tile at x = 3. */
  center: Point;
  /** Street running top to bottom: the label is turned along it. */
  vertical: boolean;
  /** Width in tiles a park or water name wraps to; streets never wrap. */
  widthTiles: number | null;
}

const SHORT_ENDINGS: readonly (readonly [RegExp, string])[] = [
  [/ Street$/, " St"],
  [/ Avenue$/, " Ave"],
];

function streetLabel(name: string): string {
  return SHORT_ENDINGS.reduce(
    (text, [ending, short]) => text.replace(ending, short),
    name,
  );
}

const isVertical = (street: MapName): boolean => street.from.x === street.to.x;

/** Where the streets crossing `street` meet it, along its own axis. */
function crossings(street: MapName, names: readonly MapName[]): number[] {
  const along = isVertical(street) ? "y" : "x";
  const across = isVertical(street) ? "x" : "y";
  return names
    .filter(
      (other) =>
        other.kind === "street" &&
        isVertical(other) !== isVertical(street) &&
        other.from[across] <= street.from[across] &&
        other.to[across] >= street.from[across] &&
        other.from[along] >= street.from[along] &&
        other.from[along] <= street.to[along],
    )
    .map((other) => other.from[along]);
}

/** Middle of the street's longest visible block, so the label stays on screen
 *  while panning and clear of the junctions and of the labels on the streets
 *  that cross there. Of equal blocks, the one nearest the middle wins. */
function streetCenter(
  street: MapName,
  names: readonly MapName[],
  visible: VisibleTiles,
): Point | null {
  const vertical = isVertical(street);
  const along = vertical ? "y" : "x";
  const across = (vertical ? street.from.x : street.from.y) + 0.5;
  const [acrossMin, acrossMax, alongMin, alongMax] = vertical
    ? [visible.minX, visible.maxX, visible.minY, visible.maxY]
    : [visible.minY, visible.maxY, visible.minX, visible.maxX];
  const start = Math.max(street.from[along], alongMin);
  const end = Math.min(street.to[along] + 1, alongMax);
  if (across < acrossMin || across > acrossMax || start >= end) {
    return null;
  }
  const middle = (start + end) / 2;
  // A street often ends at a crossing; count that place once.
  const stops = [
    ...new Set([
      street.from[along],
      ...crossings(street, names),
      street.to[along],
    ]),
  ].sort((a, b) => a - b);
  const [longest] = stops
    .slice(1)
    .map((stop, index) => ({
      length: stop - stops[index]!,
      center: (stops[index]! + stop + 1) / 2,
    }))
    .filter((block) => block.center > start && block.center < end)
    .sort(
      (a, b) =>
        b.length - a.length ||
        Math.abs(a.center - middle) - Math.abs(b.center - middle),
    );
  const center = longest?.center ?? middle;
  return vertical ? { x: across, y: center } : { x: center, y: across };
}

/** Labels for the map's own names within the visible part of the map. */
export function placeMapNames(
  names: readonly MapName[],
  visible: VisibleTiles,
): PlacedMapName[] {
  return names.flatMap((name): PlacedMapName[] => {
    if (name.kind === "street") {
      const center = streetCenter(name, names, visible);
      return center === null
        ? []
        : [
            {
              kind: name.kind,
              text: streetLabel(name.name),
              center,
              vertical: isVertical(name),
              widthTiles: null,
            },
          ];
    }
    return [
      {
        kind: name.kind,
        text: name.name,
        center: {
          x: (name.from.x + name.to.x + 1) / 2,
          y: (name.from.y + name.to.y + 1) / 2,
        },
        vertical: false,
        widthTiles: name.to.x - name.from.x + 1,
      },
    ];
  });
}
