import { describe, expect, it } from "vitest";

import type { MapName } from "../../src/domain/types";
import { placeMapNames } from "../../src/render/mapNames";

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

const placed = (visible: Parameters<typeof placeMapNames>[1]) =>
  new Map(placeMapNames(names, visible).map((name) => [name.text, name]));

describe("placeMapNames", () => {
  it("labels every name once, streets in the middle of their longest block", () => {
    const labels = placed({ minX: 0, minY: 0, maxX: 56, maxY: 36 });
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
});
