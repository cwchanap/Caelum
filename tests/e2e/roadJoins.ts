import { expect, type Page } from "@playwright/test";
import {
  createDefaultCity,
  dragMapTiles,
  runtimeSnapshot,
  sampleTilePixels,
  selectBuildLeaf,
  selectTool,
  settleLayout,
  type PixelProbe,
} from "./helpers";
import { grassRgb } from "./spriteFootprint";

/** colors.road — the opaque asphalt fill. */
const ROAD_FILL = [95, 109, 117] as const;
/** colors.roadCurb — the 2px kerb band inside the silhouette. */
const ROAD_CURB = [154, 167, 173] as const;
const STROKE_Y = 12;
const STROKE_XS = [6, 7, 8, 9, 10] as const;

// Shared seam oracle: inside the narrowed 80% asphalt (t = 0.22..0.78,
// clear of the inset kerbs), on the shared quad diagonal and across the
// vertical join (8,12)/(8,13). The centerline band is excluded, as before.
const SEAM_PROBES: PixelProbe[] = [];
for (let t = 0.22; t <= 0.7801; t += 0.01) {
  const dy = 32 * t - 16;
  if (Math.abs(dy) <= 3) continue;
  SEAM_PROBES.push({ tile: { x: 8, y: STROKE_Y }, dx: -dy, dy });
}
for (let t = 0.22; t <= 0.7801; t += 0.02) {
  const dx = 32 * t - 16;
  if (Math.abs(dx) <= 3) continue;
  SEAM_PROBES.push({ tile: { x: 8, y: STROKE_Y }, dx, dy: 16 });
}

// Closed-cap oracle on the west end of the stroke: grass beyond the 8px tip,
// the 2px kerb band inside it, and asphalt through the capped arm.
const CAP_PROBES: PixelProbe[] = [
  { tile: { x: 6, y: STROKE_Y }, dx: -12, dy: 0 },
  { tile: { x: 6, y: STROKE_Y }, dx: -7, dy: 0 },
  { tile: { x: 6, y: STROKE_Y }, dx: -4, dy: 0 },
  { tile: { x: 10, y: STROKE_Y }, dx: 12, dy: 0 },
  { tile: { x: 10, y: STROKE_Y }, dx: 4, dy: 0 },
];

/** Hide WebGPU before any page script runs so the production startup probe
 *  selects the Canvas2D fallback (the canvasFallback.spec.ts pattern). */
export async function hideWebGpu(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "gpu", {
      configurable: true,
      get: () => undefined,
    });
  });
}

async function roadTileKinds(page: Page): Promise<Array<string | null>> {
  const snapshot = await runtimeSnapshot(page);
  return STROKE_XS.map(
    (x) =>
      snapshot.state.map.tiles.find(
        (tile) => tile.x === x && tile.y === STROKE_Y,
      )?.kind ?? null,
  );
}

function expectRoadFill(
  sample: [number, number, number] | null,
  label: string,
): void {
  expect(sample, label).not.toBeNull();
  for (let channel = 0; channel < 3; channel += 1) {
    expect(
      Math.abs(sample![channel] - ROAD_FILL[channel]),
      `${label} channel ${channel}`,
    ).toBeLessThanOrEqual(8);
  }
}

function expectGrass(
  sample: [number, number, number] | null,
  label: string,
  tile: { x: number; y: number },
): void {
  expect(sample, label).not.toBeNull();
  const expected = grassRgb(tile);
  // Tolerance 2 still rejects the unpainted clear color: the nearest grass
  // shade is more than 2 channel units away from colors.empty.
  for (let channel = 0; channel < 3; channel += 1) {
    expect(
      Math.abs(sample![channel]! - expected[channel]!),
      `${label} channel ${channel}`,
    ).toBeLessThanOrEqual(2);
  }
}

/** One shared pixel check for both real renderers at the default (fit)
 *  ordinary zoom: open joins stay asphalt, closed ends leave ground and the
 *  inset kerb band, and the renderer kind is asserted from the live canvas. */
export async function expectRoadJoinPixels(
  page: Page,
  renderer: "webgpu" | "canvas2d",
): Promise<void> {
  await createDefaultCity(
    page,
    `Road Joins ${renderer}`,
    "blankGrid",
    renderer,
  );
  const canvas = page.locator("canvas[data-runtime-canvas='true']");
  await expect(canvas).toHaveAttribute("data-renderer", renderer);
  await expect(page.locator(".shell-error")).toHaveCount(0);

  await selectBuildLeaf(page, "roads", "road-twoWay");
  await dragMapTiles(
    page,
    canvas,
    { x: 6, y: STROKE_Y },
    { x: 10, y: STROKE_Y },
  );
  await dragMapTiles(
    page,
    canvas,
    { x: 8, y: STROKE_Y },
    { x: 8, y: STROKE_Y + 1 },
  );
  await expect
    .poll(async () => roadTileKinds(page), { timeout: 15_000 })
    .toEqual(["road", "road", "road", "road", "road"]);
  await expect
    .poll(
      async () =>
        (await runtimeSnapshot(page)).state.map.tiles.find(
          (tile) => tile.x === 8 && tile.y === STROKE_Y + 1,
        )?.kind ?? null,
      { timeout: 15_000 },
    )
    .toBe("road");

  await selectTool(page, "select");
  await settleLayout(page);

  const samples = await sampleTilePixels(page, [...SEAM_PROBES, ...CAP_PROBES]);
  SEAM_PROBES.forEach((_, index) => {
    expectRoadFill(samples[index] ?? null, `seam probe ${index}`);
  });
  const capOffset = SEAM_PROBES.length;
  const grassWest = samples[capOffset] ?? null;
  const kerbWest = samples[capOffset + 1] ?? null;
  const asphaltWest = samples[capOffset + 2] ?? null;
  const grassEast = samples[capOffset + 3] ?? null;
  const asphaltEast = samples[capOffset + 4] ?? null;

  // Closed ends stop 8 world px short: ground beyond the tip, asphalt in the
  // arm. The kerb band reads lighter than asphalt and never reaches the tip.
  expectGrass(grassWest, "west cap margin", { x: 6, y: STROKE_Y });
  expectGrass(grassEast, "east cap margin", { x: 10, y: STROKE_Y });
  expectRoadFill(asphaltWest, "west cap asphalt");
  expectRoadFill(asphaltEast, "east cap asphalt");
  expect(kerbWest, "west cap kerb").not.toBeNull();
  expect(
    Math.abs(kerbWest![0] - ROAD_CURB[0]),
    "west cap kerb red",
  ).toBeLessThanOrEqual(20);
  expect(
    Math.abs(kerbWest![1] - ROAD_CURB[1]),
    "west cap kerb green",
  ).toBeLessThanOrEqual(20);
  expect(
    Math.abs(kerbWest![2] - ROAD_CURB[2]),
    "west cap kerb blue",
  ).toBeLessThanOrEqual(20);
}
