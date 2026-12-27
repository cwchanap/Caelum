import { describe, expect, it } from "vitest";

import type { GameMap, Heading, MapName, Tile } from "../../src/domain/types";
import { placeMapNames } from "../../src/render/mapNames";
import { createTestMap } from "../helpers/gameState";

const street = (
  name: string,
  [fromX, fromY, toX, toY]: [number, number, number, number],
): MapName => ({
  name,
  kind: "street",
  from: { x: fromX, y: fromY },
  to: { x: toX, y: toY },
});

const names: MapName[] = [
  street("Davie Street", [2, 27, 54, 27]),
  street("Robson Street", [2, 1, 54, 1]),
  street("Nelson Street", [2, 14, 54, 14]),
  street("Denman Street", [2, 1, 2, 27]),
  street("Cardero Street", [18, 1, 18, 27]),
  street("Bute Street", [37, 1, 37, 27]),
  street("Burrard Street", [54, 1, 54, 27]),
  street("Beach Avenue", [6, 33, 6, 35]),
  {
    name: "Nelson Park",
    kind: "park",
    from: { x: 38, y: 15 },
    to: { x: 45, y: 17 },
  },
];

const DIRECTIONS: [Heading, number, number][] = [
  ["north", 0, -1],
  ["east", 1, 0],
  ["south", 0, 1],
  ["west", -1, 0],
];

/** The named streets and park, laid on plain land. Demolished tiles lose their
 *  road, and rezoned ones become housing lots. */
function mapWith(
  demolished: (tile: Tile) => boolean = () => false,
  rezoned: (tile: Tile) => boolean = () => false,
): GameMap {
  const map = createTestMap(56, 36);
  const inside = (kind: MapName["kind"], x: number, y: number) =>
    names.some(
      (name) =>
        name.kind === kind &&
        x >= name.from.x &&
        x <= name.to.x &&
        y >= name.from.y &&
        y <= name.to.y,
    );
  const isRoad = (tile: Tile | undefined): boolean =>
    tile !== undefined && inside("street", tile.x, tile.y) && !demolished(tile);
  const tileAt = (x: number, y: number) =>
    map.tiles.find((tile) => tile.x === x && tile.y === y);
  const tiles = map.tiles.map((tile): Tile => {
    if (isRoad(tile)) {
      return {
        ...tile,
        kind: "road",
        roadConnections: DIRECTIONS.filter(([, dx, dy]) =>
          isRoad(tileAt(tile.x + dx, tile.y + dy)),
        ).map(([heading]) => heading),
      };
    }
    return inside("park", tile.x, tile.y)
      ? { ...tile, area: rezoned(tile) ? "residential" : "park" }
      : tile;
  });
  return { ...map, tiles };
}

const WHOLE_MAP = { minX: 0, minY: 0, maxX: 56, maxY: 36 };

const placed = (
  visible: Parameters<typeof placeMapNames>[2],
  map: GameMap = mapWith(),
) =>
  new Map(placeMapNames(names, map, visible).map((name) => [name.text, name]));

describe("placeMapNames", () => {
  it("labels every name once, streets in the middle of their longest block", () => {
    const labels = placed(WHOLE_MAP);
    expect(labels.size).toBe(names.length);
    // Between Cardero (18) and Bute (37), the longest block.
    expect(labels.get("Davie St")).toMatchObject({
      center: { x: 28, y: 27.5 },
      vertical: false,
    });
    // Two blocks of 13 tiles, equally far from the middle: the first one.
    expect(labels.get("Denman St")).toMatchObject({
      center: { x: 2.5, y: 8 },
      vertical: true,
    });
    expect(labels.get("Beach Ave")!.center).toEqual({ x: 6.5, y: 34.5 });
    expect(labels.get("Nelson Park")).toMatchObject({
      center: { x: 42, y: 16.5 },
      widthTiles: 8,
    });
  });

  it("keeps a label on the visible stretch and drops streets off screen", () => {
    const labels = placed({ minX: 40, minY: 22, maxX: 56, maxY: 30 });
    // The next block over, between Bute (37) and Burrard (54).
    expect(labels.get("Davie St")!.center).toEqual({ x: 46, y: 27.5 });
    // No block middle is on screen, so the middle of what is visible.
    expect(labels.get("Burrard St")!.center).toEqual({ x: 54.5, y: 25 });
    expect(labels.has("Robson St")).toBe(false);
    expect(labels.has("Denman St")).toBe(false);
  });

  it("moves a street name to a stretch that still stands", () => {
    // Davie's longest block, between Cardero (18) and Bute (37), is gone.
    const labels = placed(
      WHOLE_MAP,
      mapWith((tile) => tile.y === 27 && tile.x > 18 && tile.x < 37),
    );
    expect(labels.get("Davie St")!.center).toEqual({ x: 46, y: 27.5 });

    // Zoomed in on the cleared block, there is nothing left to name.
    const cleared = placed(
      { minX: 20, minY: 22, maxX: 35, maxY: 32 },
      mapWith((tile) => tile.y === 27 && tile.x > 18 && tile.x < 37),
    );
    expect(cleared.has("Davie St")).toBe(false);
  });

  it("drops a street name once only its crossings are left", () => {
    const crossings = [2, 18, 37, 54];
    const labels = placed(
      WHOLE_MAP,
      mapWith((tile) => tile.y === 27 && !crossings.includes(tile.x)),
    );
    expect(labels.has("Davie St")).toBe(false);
    expect(labels.has("Bute St")).toBe(true);
  });

  it("keeps a park name off a road that splits the lawn", () => {
    const across = placed(
      WHOLE_MAP,
      mapWith(undefined, (tile) => tile.y === 16),
    );
    expect(across.get("Nelson Park")).toMatchObject({
      center: { x: 42, y: 15.5 },
      widthTiles: 8,
    });
    const down = placed(
      WHOLE_MAP,
      mapWith(undefined, (tile) => tile.x === 42),
    );
    expect(down.get("Nelson Park")).toMatchObject({
      center: { x: 40, y: 16.5 },
      widthTiles: 4,
    });
  });

  it("follows what is left of a park and drops its name with the last tile", () => {
    const half = placed(
      WHOLE_MAP,
      mapWith(undefined, (tile) => tile.x < 42),
    );
    expect(half.get("Nelson Park")).toMatchObject({
      center: { x: 44, y: 16.5 },
      widthTiles: 4,
    });
    const gone = placed(
      WHOLE_MAP,
      mapWith(undefined, () => true),
    );
    expect(gone.has("Nelson Park")).toBe(false);
  });
});
