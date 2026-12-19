import { expect, test, type Page } from "@playwright/test";
import type {
  AlignmentProbeRequest,
  AlignmentProbeResult,
  Canvas2dRasterRequest,
  Canvas2dRasterResult,
} from "./vehicleAlignment";

// Pinned independently of the production constant: if the renderer's outline
// color changes away from #263746, this spec must fail rather than follow it.
const OUTLINE_COLOR = "#263746";
const OUTLINE_RGB = [0x26, 0x37, 0x46] as [number, number, number];

function rgbDistance(
  rgb: [number, number, number],
  expected: [number, number, number],
): number {
  return Math.hypot(
    rgb[0] - expected[0],
    rgb[1] - expected[1],
    rgb[2] - expected[2],
  );
}

const REQUESTS: AlignmentProbeRequest[] = [
  { renderer: "webgpu", motion: "paused" },
  { renderer: "webgpu", motion: "moving" },
  { renderer: "canvas2d", motion: "paused" },
  { renderer: "canvas2d", motion: "moving" },
];

test("paints vehicle centers on their presented samples and pick targets", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/tests/e2e/vehicleAlignment.html");
  await page.waitForFunction(() => "__caelumVehicleAlignment" in window);

  const results: AlignmentProbeResult[] = [];
  for (const request of REQUESTS) {
    results.push(
      await page.evaluate((probe) => {
        return window.__caelumVehicleAlignment.probe(probe);
      }, request),
    );
  }

  for (const result of results) {
    for (const [index, expected] of [217, 134, 0].entries()) {
      expect(
        Math.abs(result.routeOverChevronRgb[index]! - expected),
        `${result.renderer}/${result.motion} route paints over the road chevron`,
      ).toBeLessThanOrEqual(8);
    }
    expect(
      result.vehicles.map((vehicle) => vehicle.id),
      `${result.renderer}/${result.motion} captures every fixture vehicle`,
    ).toEqual([
      "vehicle-shared-a",
      "vehicle-shared-b",
      "vehicle-dual-east",
      "vehicle-dual-west",
      "vehicle-turn",
    ]);
    for (const vehicle of result.vehicles) {
      expect(
        vehicle.measuredDevice,
        `${result.renderer}/${result.motion}/${vehicle.id} has a measurable rim`,
      ).not.toBeNull();
      expect(
        vehicle.deltaDevicePx,
        `${result.renderer}/${result.motion}/${vehicle.id} center delta`,
      ).not.toBeNull();
      expect(
        vehicle.deltaDevicePx!,
        `${result.renderer}/${result.motion}/${vehicle.id} painted center matches presented sample`,
      ).toBeLessThanOrEqual(1.75);
      expect(
        vehicle.pickedId,
        `${result.renderer}/${result.motion}/${vehicle.id} pick target`,
      ).toBe(vehicle.id);
    }

    // Dark-rim evidence on the turn fixture (rotated heading): the outer
    // band pixels at the expected rotated geometry must be near the shared
    // outline color and distinct from the adjacent white body and
    // line-color nose sampled at their own expected coordinates.
    const label = `${result.renderer}/${result.motion}`;
    const evidence = result.outlineEvidence;
    expect(evidence.vehicleId, `${label} dark-outline evidence vehicle`).toBe(
      "vehicle-turn",
    );
    expect(
      new Set(
        evidence.outline.map((sample) => `${sample.pixel.x},${sample.pixel.y}`),
      ).size,
      `${label} samples four distinct rotated outline edges`,
    ).toBe(4);
    for (const sample of evidence.outline) {
      const toOutline = rgbDistance(sample.rgb, OUTLINE_RGB);
      // Sampled on the 3x zoomed capture (~3.7 device px wide), so interior
      // band pixels receive full coverage on both WebGPU and MSAA Canvas2D.
      expect(
        toOutline,
        `${label} outline band pixel is near ${OUTLINE_COLOR}`,
      ).toBeLessThanOrEqual(24);
      expect(
        toOutline,
        `${label} outline band is distinct from the white body`,
      ).toBeLessThan(rgbDistance(sample.rgb, [255, 255, 255]));
      expect(
        toOutline,
        `${label} outline band is distinct from the line-color nose`,
      ).toBeLessThan(rgbDistance(sample.rgb, evidence.lineColor));
    }
    expect(
      rgbDistance(evidence.body.rgb, [255, 255, 255]),
      `${label} adjacent body sample stays white`,
    ).toBeLessThanOrEqual(40);
    expect(
      rgbDistance(evidence.nose.rgb, evidence.lineColor),
      `${label} adjacent nose sample stays the line color`,
    ).toBeLessThanOrEqual(40);
    // The body/nose boundary must not leak background: every seam pixel
    // stays on the white-to-line-colour segment (separately antialiased
    // fills leaked ~15 RGB units off it; the alpha-group interior sits at
    // ~0 on both renderers).
    expect(
      evidence.seamOffSegment,
      `${label} body/nose seam leaks no background`,
    ).toBeLessThan(10);

    // Minimum-size evidence on the isolated straight dual-east vehicle at
    // Fit: the clamped silhouette measures about the 26x12 CSS px minimum —
    // the uncorrected base size would measure about 18x10, so the >=22/>=11
    // floors discriminate clamped from unclamped raster output with encoder
    // tolerance (the exact minimum is covered by the encoder unit tests).
    const size = result.sizeEvidence;
    expect(size.vehicleId, `${label} minimum-size evidence vehicle`).toBe(
      "vehicle-dual-east",
    );
    expect(
      size.lengthCssPx,
      `${label} vehicle on-screen length reads clamped, not the ~18px unclamped raster`,
    ).toBeGreaterThanOrEqual(22);
    expect(
      size.lengthCssPx,
      `${label} vehicle on-screen length`,
    ).toBeLessThanOrEqual(30);
    expect(
      size.widthCssPx,
      `${label} vehicle on-screen width reads clamped, not the ~10px unclamped raster`,
    ).toBeGreaterThanOrEqual(11);
    expect(
      size.widthCssPx,
      `${label} vehicle on-screen width`,
    ).toBeLessThanOrEqual(15);

    const sharedA = result.vehicles[0]!;
    const sharedB = result.vehicles[1]!;
    // The two shared-corridor lanes are offset on opposite sides of the path:
    // their centers must not collapse onto the same lane.
    expect(
      Math.abs(sharedA.expectedWorld.y - sharedB.expectedWorld.y),
      `${result.renderer}/${result.motion} shared-corridor lane separation`,
    ).toBeGreaterThan(3.5);

    const dualEast = result.vehicles.find(
      (vehicle) => vehicle.id === "vehicle-dual-east",
    )!;
    const dualWest = result.vehicles.find(
      (vehicle) => vehicle.id === "vehicle-dual-west",
    )!;
    expect(
      dualEast.expectedWorld.y,
      `${result.renderer}/${result.motion} dual-carriageway east lane`,
    ).toBeLessThan(dualWest.expectedWorld.y);
    expect(
      Math.abs(dualEast.angle),
      `${result.renderer}/${result.motion} eastbound dual-lane angle`,
    ).toBeLessThan(0.001);
    expect(
      Math.abs(Math.abs(dualWest.angle) - Math.PI),
      `${result.renderer}/${result.motion} westbound dual-lane angle`,
    ).toBeLessThan(0.001);
    const turn = result.vehicles.find(
      (vehicle) => vehicle.id === "vehicle-turn",
    )!;
    expect(
      Math.abs(Math.sin(turn.angle)),
      `${result.renderer}/${result.motion} turn angle is neither straight east nor west`,
    ).toBeGreaterThan(0.1);
  }

  for (const renderer of ["webgpu", "canvas2d"] as const) {
    const paused = results.find(
      (result) => result.renderer === renderer && result.motion === "paused",
    )!;
    const moving = results.find(
      (result) => result.renderer === renderer && result.motion === "moving",
    )!;
    for (const pausedVehicle of paused.vehicles) {
      const movingVehicle = moving.vehicles.find(
        (vehicle) => vehicle.id === pausedVehicle.id,
      )!;
      const distance = Math.hypot(
        movingVehicle.expectedWorld.x - pausedVehicle.expectedWorld.x,
        movingVehicle.expectedWorld.y - pausedVehicle.expectedWorld.y,
      );
      expect(
        distance,
        `${renderer}/${pausedVehicle.id} moving frame interpolates instead of snapping to latest`,
      ).toBeGreaterThan(1);
    }
  }
});

test("composites dimmed vehicles as a single alpha group", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/e2e/vehicleAlignment.html");
  await page.waitForFunction(() => "__caelumVehicleAlignment" in window);

  // Emphasizing route-dual-east leaves the size-evidence vehicle opaque
  // while vehicle-turn renders at UNRELATED_ROUTE_OPACITY (0.42). Every
  // vehicle-colored pixel must equal alpha*vehicle + (1-alpha)*background:
  // a whole-vehicle alpha group. Regions blended separately — the canvas2d
  // rim-over-expanded-interior overlap — apply alpha twice and read
  // measurably brighter (>=9 RGB units off, typically ~15-47).
  const DIM_ALPHA = 0.42;
  const CHANNEL_TOLERANCE = 12;
  for (const request of [
    {
      renderer: "webgpu",
      motion: "paused",
      emphasizeRouteId: "route-dual-east",
    },
    {
      renderer: "canvas2d",
      motion: "paused",
      emphasizeRouteId: "route-dual-east",
    },
  ] satisfies AlignmentProbeRequest[]) {
    const result = await page.evaluate((probe) => {
      return window.__caelumVehicleAlignment.probe(probe);
    }, request);
    const label = `${result.renderer} dimmed`;
    const dim = result.dimEvidence;
    expect(dim, `${label} evidence`).not.toBeNull();
    expect(dim!.vehicleId, `${label} evidence vehicle`).toBe("vehicle-turn");
    expect(dim!.alpha, `${label} instance alpha`).toBeCloseTo(DIM_ALPHA, 2);
    for (const sample of dim!.samples) {
      // The probe selected this pixel geometrically (region depth, then
      // distance to the target), independently of the expected color;
      // worstChannelDelta is the residual at that selected pixel. A
      // correctly grouped vehicle composites every covered pixel within a
      // few 8-bit levels; the old separately-blended rim/interior overlap
      // deviated ~15-47.
      expect(
        sample.worstChannelDelta,
        `${label} ${sample.region} @${sample.pixel.x},${sample.pixel.y} ` +
          `(rgb ${sample.rgb} bg ${sample.background} ` +
          `vehicle ${sample.vehicle})`,
      ).toBeLessThanOrEqual(CHANNEL_TOLERANCE);
    }
  }
});

/** Device pixels differing from the frame's background corner, optionally
 *  restricted to x <= xMax so an overlap-forcing partner vehicle stays out
 *  of the measurement. */
function vehiclePixelPositions(
  result: Canvas2dRasterResult,
  xMax: number,
): { x: number; y: number }[] {
  const bg = [result.pixels[0]!, result.pixels[1]!, result.pixels[2]!];
  const points: { x: number; y: number }[] = [];
  for (let y = 0; y < result.height; y += 1) {
    for (let x = 0; x <= xMax && x < result.width; x += 1) {
      const index = (y * result.width + x) * 4;
      const delta = Math.max(
        Math.abs(result.pixels[index]! - bg[0]!),
        Math.abs(result.pixels[index + 1]! - bg[1]!),
        Math.abs(result.pixels[index + 2]! - bg[2]!),
      );
      if (delta > 12) points.push({ x, y });
    }
  }
  return points;
}

function bboxOf(points: { x: number; y: number }[]): {
  left: number;
  right: number;
  top: number;
  bottom: number;
} {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const point of points) {
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
  }
  return { left, right, top, bottom };
}

async function raster2d(
  page: Page,
  request: Canvas2dRasterRequest,
): Promise<Canvas2dRasterResult> {
  return page.evaluate((req) => {
    return window.__caelumVehicleAlignment.raster2d(req);
  }, request);
}

test("canvas2d raster harness registers without WebGPU", async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "gpu", {
      configurable: true,
      get: () => undefined,
    });
  });
  await page.goto("/tests/e2e/vehicleAlignment.html");
  await page.waitForFunction(() => "__caelumVehicleAlignment" in window);

  const result = await raster2d(page, {
    width: 64,
    height: 64,
    vehicles: [
      {
        cx: 32,
        cy: 32,
        ex: 2,
        ey: 2,
        angle: 0,
        hx: 9,
        hy: 5,
        rgb: [0.1, 0.5, 0.8],
        alpha: 0.5,
      },
    ],
  });
  expect(result.width).toBe(64);
  expect(vehiclePixelPositions(result, 63).length).toBeGreaterThan(0);
});

test("canvas2d rasterizes anisotropic rotated translucent vehicles unclipped", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("/tests/e2e/vehicleAlignment.html");
  await page.waitForFunction(() => "__caelumVehicleAlignment" in window);

  // ex=4, ey=1 at 90°: rotate-then-scale gives silhouette half-bounds
  // bx = 4*(0*9 + 1*5) = 20 and by = 1*(1*9 + 0*5) = 9 — a 40x18 px
  // vehicle. The cross-multiplied bounds used before produced ~13 px.
  // The translucent vehicle takes the cached-sprite path: its canonical
  // unrotated raster composites under the conjugated S·R·S⁻¹ transform,
  // which must reproduce this same anisotropic rotated geometry; the
  // opaque partner's silhouette stays 2 px clear of the measurement mask.
  const result = await raster2d(page, {
    width: 200,
    height: 200,
    vehicles: [
      {
        cx: 124,
        cy: 105,
        ex: 1,
        ey: 1,
        angle: 0,
        hx: 2,
        hy: 2,
        rgb: [0.8, 0.2, 0.2],
        alpha: 1,
      },
      {
        cx: 100,
        cy: 105,
        ex: 4,
        ey: 1,
        angle: Math.PI / 2,
        hx: 9,
        hy: 5,
        rgb: [0.1, 0.5, 0.8],
        alpha: 0.5,
      },
    ],
  });
  // x <= 120 keeps every evidence pixel (silhouette ends at 120 plus its
  // antialiased fringe) and excludes the partner (silhouette starts at
  // 122, fringe ~121.5).
  const points = vehiclePixelPositions(result, 120);
  expect(points.length).toBeGreaterThan(100);
  const box = bboxOf(points);
  const width = box.right - box.left + 1;
  const height = box.bottom - box.top + 1;
  // The evidence threshold (any channel delta > 12) deliberately catches
  // faint silhouette pixels, so the measured width includes the resampling
  // fringe — and the anisotropic composite amplifies that fringe by the
  // ex/ey ratio (4x) along this width: a +/-1 px sprite-space edge ramp
  // becomes +/-4 output px per side. The ramp's tail intensity at such a
  // low threshold depends on the rasterizer's drawImage filter
  // implementation (Skia CPU vs GPU paths interpolate differently), so the
  // width is inherently platform-variable: 42 px on arm64/lavapipe, 49 px
  // on x86_64 CI SwiftShader, both correct geometry. The window therefore
  // discriminates only what this test exists for — correct rotate-then-
  // scale bounds (~40 core) versus the old cross-multiplied ~13, and an
  // unclipped sprite — not a specific fringe width. Height needs no such
  // slack: the fringe along it is compressed by ey/ex, not amplified.
  expect(
    width,
    `aniso vehicle width ${width}px (expected ~40 plus amplified fringe)`,
  ).toBeGreaterThanOrEqual(34);
  expect(
    width,
    `aniso vehicle width ${width}px (expected ~40 plus amplified fringe)`,
  ).toBeLessThanOrEqual(56);
  expect(
    height,
    `aniso vehicle height ${height}px (expected ~18)`,
  ).toBeGreaterThanOrEqual(13);
  expect(
    height,
    `aniso vehicle height ${height}px (expected ~18)`,
  ).toBeLessThanOrEqual(23);
});

test("canvas2d rasterizes fractional vehicle centers without snapping", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("/tests/e2e/vehicleAlignment.html");
  await page.waitForFunction(() => "__caelumVehicleAlignment" in window);

  // The translucent vehicle takes the cached-sprite path — its composite
  // transform's fractional translation must preserve centre phase. The
  // partner sits below it (y >= 112 vs the evidence silhouette's
  // y <= 110), so a y <= 110 mask sees only the evidence vehicle at full
  // width. Centres 0.35 device px apart must shift the coverage-weighted
  // centroid by ~0.35 px each step; snapping the composite to whole
  // pixels would repeat frames instead.
  const captures: Canvas2dRasterResult[] = [];
  const deltas = [0, 0.35, 0.7, 1.05];
  for (const delta of deltas) {
    captures.push(
      await raster2d(page, {
        width: 200,
        height: 200,
        vehicles: [
          {
            cx: 120,
            cy: 114,
            ex: 1,
            ey: 1,
            angle: 0,
            hx: 2,
            hy: 2,
            rgb: [0.8, 0.2, 0.2],
            alpha: 1,
          },
          {
            cx: 98 + delta,
            cy: 100,
            ex: 2,
            ey: 2,
            angle: 0,
            hx: 9,
            hy: 5,
            rgb: [0.1, 0.5, 0.8],
            alpha: 0.5,
          },
        ],
      }),
    );
  }
  const centroids = captures.map((capture) => {
    const bg = [capture.pixels[0]!, capture.pixels[1]!, capture.pixels[2]!];
    let weightedX = 0;
    let weight = 0;
    for (let y = 0; y <= 110 && y < capture.height; y += 1) {
      for (let x = 0; x < capture.width; x += 1) {
        const index = (y * capture.width + x) * 4;
        const delta =
          Math.abs(capture.pixels[index]! - bg[0]!) +
          Math.abs(capture.pixels[index + 1]! - bg[1]!) +
          Math.abs(capture.pixels[index + 2]! - bg[2]!);
        weightedX += x * delta;
        weight += delta;
      }
    }
    expect(weight).toBeGreaterThan(0);
    return weightedX / weight;
  });
  const step = deltas[1]! - deltas[0]!;
  for (let index = 1; index < deltas.length; index += 1) {
    const moved = centroids[index]! - centroids[index - 1]!;
    expect(
      Math.abs(moved - step),
      `centroid step ${index}: ${moved.toFixed(3)}px for ${step}px centre shift`,
    ).toBeLessThanOrEqual(0.28);
    // Every sub-pixel shift must change the raster — snapped blits repeat.
    const differing = captures[index]!.pixels.filter(
      (value, pixel) => value !== captures[index - 1]!.pixels[pixel],
    ).length;
    expect(differing, `frame ${index} identical to previous`).toBeGreaterThan(
      0,
    );
  }
  const total = deltas[deltas.length - 1]! - deltas[0]!;
  expect(
    Math.abs(centroids[centroids.length - 1]! - centroids[0]! - total),
    `total centroid displacement for ${total}px centre shift`,
  ).toBeLessThanOrEqual(0.3);
});

test("canvas2d composites overlapping translucent vehicles in instance order", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("/tests/e2e/vehicleAlignment.html");
  await page.waitForFunction(() => "__caelumVehicleAlignment" in window);

  // Two translucent vehicles overlap: the bottom (drawn first) has a red
  // nose pointing +x, the top (drawn second) a blue nose pointing -x.
  // Where their silhouettes cross, the top vehicle's body (white) covers
  // the bottom's nose and the top's nose covers the bottom's body — so
  // instance order is visible in the pixels. Both take the cached-sprite
  // path — canonical rasters composited under each vehicle's own
  // conjugated transform — at alpha 0.5, once each, over the frame
  // background.
  const result = await raster2d(page, {
    width: 200,
    height: 200,
    vehicles: [
      {
        cx: 96,
        cy: 100,
        ex: 2,
        ey: 2,
        angle: 0,
        hx: 9,
        hy: 5,
        rgb: [0.9, 0.1, 0.1],
        alpha: 0.5,
      },
      {
        cx: 104,
        cy: 100,
        ex: 2,
        ey: 2,
        angle: Math.PI,
        hx: 9,
        hy: 5,
        rgb: [0.1, 0.1, 0.9],
        alpha: 0.5,
      },
    ],
  });
  const pixel = (x: number, y: number): number[] => {
    const index = (y * result.width + x) * 4;
    return [
      result.pixels[index]!,
      result.pixels[index + 1]!,
      result.pixels[index + 2]!,
    ];
  };
  const bg = pixel(0, 0);
  const white = [255, 255, 255];
  // The renderer stringifies line colours as rgb(round(c*255)) — the same
  // values the sprite gradient stops carry.
  const noseA = [230, 26, 26];
  const noseB = [26, 26, 230];
  const a = 0.5;
  // Sequential source-over: bottom vehicle over background, then top.
  const composite = (top: number[], bottom: number[]): number[] =>
    top.map(
      (channel, index) =>
        a * channel + (1 - a) * (a * bottom[index]! + (1 - a) * bg[index]!),
    );
  const distance = (lhs: number[], rhs: number[]): number =>
    Math.hypot(...lhs.map((channel, index) => channel - rhs[index]!));

  // (106,100): bottom=A nose over bg, top=B body (white) over that.
  // (92,100): bottom=A body (white), top=B nose over that.
  // Both sit >=3 device px inside uniform interior regions, clear of the
  // rim band, silhouette edge and the body/nose gradient boundary.
  const probes: {
    x: number;
    expected: number[];
    swapped: number[];
    label: string;
  }[] = [
    {
      x: 106,
      expected: composite(white, noseA),
      swapped: composite(noseA, white),
      label: "top body over bottom nose",
    },
    {
      x: 92,
      expected: composite(noseB, white),
      swapped: composite(white, noseB),
      label: "top nose over bottom body",
    },
  ];
  for (const probe of probes) {
    const measured = pixel(probe.x, 100);
    expect(
      distance(measured, probe.expected),
      `overlap pixel @${probe.x},100 (${probe.label}): ` +
        `measured ${measured} expected ${probe.expected} bg ${bg}`,
    ).toBeLessThanOrEqual(10);
    expect(
      distance(measured, probe.swapped),
      `overlap pixel @${probe.x},100 must not match swapped order ` +
        `(measured ${measured} swapped ${probe.swapped})`,
    ).toBeGreaterThan(15);
  }
});
