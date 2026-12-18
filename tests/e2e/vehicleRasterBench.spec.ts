import { expect, test } from "@playwright/test";
import type {
  Canvas2dBenchRequest,
  Canvas2dRasterVehicle,
} from "./vehicleAlignment";

// Playwright specs run under Node, but the repo tsconfig only includes DOM
// ambient types — declare the one environment variable this spec reads.
declare const process: { env: { CAELUM_RENDER_BENCH?: string } };

test.skip(
  process.env.CAELUM_RENDER_BENCH !== "1",
  "Canvas2D vehicle raster benchmarks run via CAELUM_RENDER_BENCH=1 playwright test, not in normal E2E.",
);

function percentile(samples: number[], fraction: number): number {
  const sorted = [...samples].sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.ceil(fraction * sorted.length) - 1,
  );
  return sorted[Math.max(0, index)]!;
}

function median(samples: number[]): number {
  const sorted = [...samples].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const LINE_COLORS: [number, number, number][] = [
  [0.88, 0.31, 0.22],
  [0.18, 0.62, 0.27],
  [0.86, 0.53, 0.0],
];

/** Nine distinct line colours for the varied working-set row. */
const VARIED_COLORS: [number, number, number][] = [
  [0.88, 0.31, 0.22],
  [0.18, 0.62, 0.27],
  [0.86, 0.53, 0.0],
  [0.25, 0.45, 0.85],
  [0.75, 0.25, 0.65],
  [0.35, 0.7, 0.75],
  [0.9, 0.75, 0.2],
  [0.45, 0.3, 0.8],
  [0.55, 0.55, 0.55],
];

/** Four headings interleaved with the nine colours: 36 distinct
 *  colour/heading pairs — the working set that thrashed the old
 *  angle-keyed 32-entry sprite cache (9x4 > 32). */
const VARIED_HEADINGS = [0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4];

/** A 20x10 grid of 36x20 px vehicles (hx=9, hy=5 world px at ex=ey=2)
 *  packed below their own footprint so every vehicle overlaps several
 *  neighbours — the route-selection density the overlap findings measured. */
function cluster(alphaFor: (index: number) => number): Canvas2dRasterVehicle[] {
  const vehicles: Canvas2dRasterVehicle[] = [];
  for (let row = 0; row < 10; row += 1) {
    for (let col = 0; col < 20; col += 1) {
      const index = row * 20 + col;
      vehicles.push({
        cx: 440 + col * 22 + (row % 2) * 6,
        cy: 300 + row * 16,
        ex: 2,
        ey: 2,
        angle: index % 2 === 0 ? 0 : Math.PI,
        hx: 9,
        hy: 5,
        rgb: LINE_COLORS[index % LINE_COLORS.length]!,
        alpha: alphaFor(index),
      });
    }
  }
  return vehicles;
}

/** The reviewer's thrash repro on the same packed grid: 200 overlapping
 *  dimmed vehicles cycling nine line colours across four headings.
 *  Angle-free sprite keys collapse this to nine cached rasters, so the
 *  warm-cache steady state is one blit per vehicle. */
function varied(): Canvas2dRasterVehicle[] {
  const vehicles: Canvas2dRasterVehicle[] = [];
  for (let row = 0; row < 10; row += 1) {
    for (let col = 0; col < 20; col += 1) {
      const index = row * 20 + col;
      vehicles.push({
        cx: 440 + col * 22 + (row % 2) * 6,
        cy: 300 + row * 16,
        ex: 2,
        ey: 2,
        angle: VARIED_HEADINGS[index % VARIED_HEADINGS.length]!,
        hx: 9,
        hy: 5,
        rgb: VARIED_COLORS[index % VARIED_COLORS.length]!,
        alpha: 0.42,
      });
    }
  }
  return vehicles;
}

const SCENARIOS: {
  name: string;
  request: Canvas2dBenchRequest;
  /** vehicleDraws the warm-cache final frame must report: one blit per
   *  translucent vehicle plus direct fills per opaque one. Deterministic
   *  — it catches sprite-cache thrash (repeated raster fills) without
   *  timing. */
  expectedDraws: number;
}[] = [
  {
    name: "canvas2d/dimmed-200-overlap/1280x800",
    request: {
      width: 1280,
      height: 800,
      vehicles: cluster(() => 0.42),
      frames: 100,
    },
    expectedDraws: 200,
  },
  {
    name: "canvas2d/dimmed-200-varied/1280x800",
    request: {
      width: 1280,
      height: 800,
      vehicles: varied(),
      frames: 100,
    },
    expectedDraws: 200,
  },
  {
    name: "canvas2d/half-dimmed-200-overlap/1280x800",
    request: {
      width: 1280,
      height: 800,
      vehicles: cluster((index) => (index % 2 === 0 ? 1 : 0.42)),
      frames: 100,
    },
    expectedDraws: 300,
  },
  {
    name: "canvas2d/opaque-200-overlap/1280x800",
    request: {
      width: 1280,
      height: 800,
      vehicles: cluster(() => 1),
      frames: 100,
    },
    expectedDraws: 400,
  },
  {
    // Frame-clear + flush floor on the 4K canvas: the isolated-dimmed row's
    // vehicle-stage cost is the difference between the two.
    name: "canvas2d/empty/3840x2160",
    request: { width: 3840, height: 2160, vehicles: [], frames: 60 },
    expectedDraws: 0,
  },
  {
    name: "canvas2d/isolated-dimmed-1/3840x2160",
    request: {
      width: 3840,
      height: 2160,
      vehicles: [
        {
          cx: 1900.5,
          cy: 1070.25,
          ex: 2,
          ey: 2,
          angle: 0,
          hx: 9,
          hy: 5,
          rgb: [0.88, 0.31, 0.22],
          alpha: 0.42,
        },
      ],
      frames: 60,
    },
    expectedDraws: 1,
  },
];

test("records Canvas2D vehicle raster benchmark rows", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/tests/e2e/vehicleAlignment.html");
  await page.waitForFunction(() => "__caelumVehicleAlignment" in window);

  for (const scenario of SCENARIOS) {
    const result = await page.evaluate((request) => {
      return window.__caelumVehicleAlignment.bench2d(request);
    }, scenario.request);
    const med = median(result.samples);
    const p95 = percentile(result.samples, 0.95);
    console.log(
      `${scenario.name}: median ${med.toFixed(3)}ms p95 ${p95.toFixed(3)}ms ` +
        `over ${result.samples.length} frames ` +
        `(vehicle draws ${result.vehicleDraws}, instances ${result.vehicleInstances})`,
    );
    expect(result.samples).toHaveLength(scenario.request.frames ?? 100);
    expect(result.vehicleInstances).toBe(scenario.request.vehicles.length);
    // Warm-cache draw count is deterministic: one blit per translucent
    // vehicle plus direct fills per opaque one. An angle-keyed cache
    // thrashes on the varied row and reports ~600 here instead of 200.
    expect(result.vehicleDraws).toBe(scenario.expectedDraws);
    expect(med).toBeGreaterThan(0);
    expect(p95).toBeGreaterThanOrEqual(med);
  }
});
