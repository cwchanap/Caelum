import type { GameMap, MapName, Point, Tile } from "../domain/types";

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

const tileAt = (map: GameMap, x: number, y: number): Tile | undefined =>
  map.tiles[y * map.width + x];

/** First and last tile, along the street's axis, of each stretch the player
 *  has left standing. A lone tile belongs to the street that crosses there. */
function standingStretches(street: MapName, map: GameMap): [number, number][] {
  const vertical = isVertical(street);
  const along = vertical ? "y" : "x";
  const onward = vertical ? "south" : "east";
  const stretches: [number, number][] = [];
  let first = street.from[along];
  for (let at = first; at <= street.to[along]; at += 1) {
    const tile = vertical
      ? tileAt(map, street.from.x, at)
      : tileAt(map, at, street.from.y);
    if (at < street.to[along] && tile?.roadConnections.includes(onward)) {
      continue;
    }
    if (at > first) stretches.push([first, at]);
    first = at + 1;
  }
  return stretches;
}

/** Centre of the longest part; of equal ones, the one nearest `middle`. */
function longestCenter(
  parts: readonly { length: number; center: number }[],
  middle: number,
): number | undefined {
  return [...parts].sort(
    (a, b) =>
      b.length - a.length ||
      Math.abs(a.center - middle) - Math.abs(b.center - middle),
  )[0]?.center;
}

/** Middle of the street's longest visible block, so the label stays on screen
 *  while panning and clear of the junctions and of the labels on the streets
 *  that cross there. */
function streetCenter(
  street: MapName,
  names: readonly MapName[],
  map: GameMap,
  visible: VisibleTiles,
): Point | null {
  const vertical = isVertical(street);
  const along = vertical ? "y" : "x";
  const across = (vertical ? street.from.x : street.from.y) + 0.5;
  const [acrossMin, acrossMax, alongMin, alongMax] = vertical
    ? [visible.minX, visible.maxX, visible.minY, visible.maxY]
    : [visible.minY, visible.maxY, visible.minX, visible.maxX];
  if (across < acrossMin || across > acrossMax) {
    return null;
  }
  const crossed = crossings(street, names);
  const middle =
    (Math.max(street.from[along], alongMin) +
      Math.min(street.to[along] + 1, alongMax)) /
    2;
  const stretches = standingStretches(street, map);
  const blocks = stretches.flatMap(([first, last]) => {
    const inside = crossed.filter((at) => at > first && at < last);
    const stops = [first, ...inside.sort((a, b) => a - b), last];
    return stops.slice(1).map((stop, index) => ({
      length: stop - stops[index]!,
      center: (stops[index]! + stop + 1) / 2,
    }));
  });
  // With no block's middle on screen, the middle of what is visible.
  const visibleParts = stretches
    .map(([first, last]) => {
      const start = Math.max(first, alongMin);
      const end = Math.min(last + 1, alongMax);
      return { length: end - start, center: (start + end) / 2 };
    })
    .filter((part) => part.length > 0);
  const center =
    longestCenter(
      blocks.filter(
        (block) => block.center > alongMin && block.center < alongMax,
      ),
      middle,
    ) ?? longestCenter(visibleParts, middle);
  if (center === undefined) {
    return null;
  }
  return vertical ? { x: across, y: center } : { x: center, y: across };
}

/** Where a park or water name sits. Water never changes; a park's name takes
 *  the longest unbroken row of the lawn that is left, nearest the park's
 *  middle, so it never lies on a road or lot. No lawn, no name. */
function areaSpot(
  name: MapName,
  map: GameMap,
): { center: Point; widthTiles: number } | null {
  const middle = {
    x: (name.from.x + name.to.x + 1) / 2,
    y: (name.from.y + name.to.y + 1) / 2,
  };
  if (name.kind === "water") {
    return { center: middle, widthTiles: name.to.x - name.from.x + 1 };
  }
  const rows: { center: Point; widthTiles: number }[] = [];
  for (let y = name.from.y; y <= name.to.y; y += 1) {
    let widthTiles = 0;
    for (let x = name.from.x; x <= name.to.x + 1; x += 1) {
      const tile = x > name.to.x ? undefined : tileAt(map, x, y);
      if (tile?.kind === "empty" && tile.area === "park") {
        widthTiles += 1;
      } else if (widthTiles > 0) {
        rows.push({
          center: { x: x - widthTiles / 2, y: y + 0.5 },
          widthTiles,
        });
        widthTiles = 0;
      }
    }
  }
  const offMiddle = ({ center }: { center: Point }): number =>
    Math.hypot(center.x - middle.x, center.y - middle.y);
  const [best] = rows.sort(
    (a, b) => b.widthTiles - a.widthTiles || offMiddle(a) - offMiddle(b),
  );
  return best ?? null;
}

/** Labels for the map's own names within the visible part of the map, for the
 *  streets and parks that still stand on it. */
export function placeMapNames(
  names: readonly MapName[],
  map: GameMap,
  visible: VisibleTiles,
): PlacedMapName[] {
  return names.flatMap((name): PlacedMapName[] => {
    if (name.kind === "street") {
      const center = streetCenter(name, names, map, visible);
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
    const spot = areaSpot(name, map);
    return spot === null
      ? []
      : [{ kind: name.kind, text: name.name, vertical: false, ...spot }];
  });
}
