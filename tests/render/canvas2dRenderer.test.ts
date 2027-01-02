import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILDING_CATALOG } from "../../src/domain/catalog/buildings";
import { createCanvas2dRenderer } from "../../src/render/canvas2d/renderer";
import {
  SPRITE_INSTANCE_FLOATS,
  VEHICLE_INSTANCE_FLOATS,
  VEHICLE_NOSE_FRACTION,
  VEHICLE_OUTLINE_PX,
  type BatchRole,
  type RenderFrame,
  type SolidBatch,
  type SpriteBatch,
  type VehicleBatch,
} from "../../src/render/gameplayRenderer";
import {
  SolidGeometry,
  shapeTriangleCountsOf,
} from "../../src/render/webgpu/primitives";
import {
  BUILDING_SPRITE_URLS,
  TREE_SPRITE_URLS,
  TRANSIT_SPRITE_URLS,
} from "../../src/render/webgpu/spriteAtlas";
import {
  BUILDING_SPRITE_LAYERS,
  SPRITE_LAYER_COUNT,
  SPRITE_TEXELS_PER_TILE,
  TRANSIT_SPRITE_LAYERS,
  type SpriteBuildingType,
} from "../../src/render/webgpu/spriteLayers";
import { drawUndergroundView } from "../../src/render/webgpu/undergroundView";
import { createUiState } from "../../src/ui/uiState";
import { createTestGameState } from "../helpers/gameState";
import { withTracks } from "../helpers/mapFixtures";

/* -- Recording 2D context ------------------------------------------------ */

/** Canvas DOMMatrix layout [a, b, c, d, e, f]; a point maps to
 *  (a·x + c·y + e, b·x + d·y + f). */
type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** Canvas transform composition: `n` is applied to points first. */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

interface PathPoint {
  x: number;
  y: number;
}

interface RecordedGradient {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  stops: { offset: number; color: string }[];
  addColorStop(offset: number, color: string): void;
}

interface DrawState {
  ctm: Matrix;
  globalAlpha: number;
  fillStyle: string | RecordedGradient;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: string;
}

type RecordedOp =
  | {
      op: "fill";
      rule: string | undefined;
      subpaths: PathPoint[][];
      state: DrawState;
    }
  | {
      op: "fillRect";
      x: number;
      y: number;
      width: number;
      height: number;
      state: DrawState;
    }
  | {
      op: "drawImage";
      image: CanvasImageSource;
      sx: number;
      sy: number;
      sw: number;
      sh: number;
      dx: number;
      dy: number;
      dw: number;
      dh: number;
      state: DrawState;
    }
  | {
      op: "getImageData";
      x: number;
      y: number;
      width: number;
      height: number;
      data: Uint8ClampedArray;
    };

/** Tracks the composed transform and full drawing state at every fill/draw,
 *  so tests assert derived geometry (rotated corners, stage resets) rather
 *  than raw call sequences. */
class Recording2dContext {
  ops: RecordedOp[] = [];
  private matrix: Matrix = [...IDENTITY] as Matrix;
  private subpaths: PathPoint[][] = [];
  private current: PathPoint[] | null = null;
  globalAlpha = 1;
  globalCompositeOperation = "source-over";
  fillStyle: string | RecordedGradient = "#000";
  imageSmoothingEnabled = true;
  imageSmoothingQuality = "low";

  constructor(readonly canvas: HTMLCanvasElement) {}

  private state(): DrawState {
    return {
      ctm: [...this.matrix] as Matrix,
      globalAlpha: this.globalAlpha,
      fillStyle: this.fillStyle,
      imageSmoothingEnabled: this.imageSmoothingEnabled,
      imageSmoothingQuality: this.imageSmoothingQuality,
    };
  }

  setTransform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ): void {
    this.matrix = [a, b, c, d, e, f];
  }

  rotate(angle: number): void {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    this.matrix = multiply(this.matrix, [cos, sin, -sin, cos, 0, 0]);
  }

  translate(x: number, y: number): void {
    this.matrix = multiply(this.matrix, [1, 0, 0, 1, x, y]);
  }

  scale(x: number, y: number): void {
    this.matrix = multiply(this.matrix, [x, 0, 0, y, 0, 0]);
  }

  beginPath(): void {
    this.subpaths = [];
    this.current = null;
  }

  moveTo(x: number, y: number): void {
    this.current = [{ x, y }];
    this.subpaths.push(this.current);
  }

  lineTo(x: number, y: number): void {
    if (this.current === null) {
      this.moveTo(x, y);
      return;
    }
    this.current.push({ x, y });
  }

  closePath(): void {}

  rect(x: number, y: number, w: number, h: number): void {
    this.subpaths.push([
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ]);
    this.current = null;
  }

  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): RecordedGradient {
    const stops: RecordedGradient["stops"] = [];
    return {
      x0,
      y0,
      x1,
      y1,
      stops,
      addColorStop(offset: number, color: string) {
        stops.push({ offset, color });
      },
    };
  }

  fill(rule?: string): void {
    this.ops.push({
      op: "fill",
      rule,
      subpaths: this.subpaths.map((subpath) => [...subpath]),
      state: this.state(),
    });
  }

  clearRect(_x: number, _y: number, _w: number, _h: number): void {}

  fillRect(x: number, y: number, width: number, height: number): void {
    this.ops.push({ op: "fillRect", x, y, width, height, state: this.state() });
  }

  drawImage(
    image: CanvasImageSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void {
    this.ops.push({
      op: "drawImage",
      image,
      sx,
      sy,
      sw,
      sh,
      dx,
      dy,
      dw,
      dh,
      state: this.state(),
    });
  }

  getImageData(x: number, y: number, width: number, height: number): ImageData {
    const data = new Uint8ClampedArray(width * height * 4);
    this.ops.push({ op: "getImageData", x, y, width, height, data });
    return { width, height, data } as ImageData;
  }
}

const contexts: Recording2dContext[] = [];

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement, type: string) {
      if (type !== "2d") return null;
      const context = new Recording2dContext(this);
      contexts.push(context);
      return context as unknown as CanvasRenderingContext2D;
    } as never,
  );
});

afterEach(() => {
  contexts.length = 0;
  vi.restoreAllMocks();
});

/* -- Fixtures ------------------------------------------------------------ */

type RGBATuple = readonly [number, number, number, number];

const RED: RGBATuple = [1, 0, 0, 1];
const BLUE: RGBATuple = [0, 0, 1, 1];

function fakeImage(width: number, height: number): HTMLImageElement {
  return { naturalWidth: width, naturalHeight: height } as HTMLImageElement;
}

/** Layer-ordered images with the shipped sprites' dimensions: 192² trees,
 *  then one catalog-footprint image per sprite-bearing building. */
function makeImages(): HTMLImageElement[] {
  return [
    ...TREE_SPRITE_URLS.map(() =>
      fakeImage(SPRITE_TEXELS_PER_TILE, SPRITE_TEXELS_PER_TILE),
    ),
    ...(Object.keys(BUILDING_SPRITE_URLS) as SpriteBuildingType[]).map((type) =>
      fakeImage(
        BUILDING_CATALOG[type].width * SPRITE_TEXELS_PER_TILE,
        BUILDING_CATALOG[type].height * SPRITE_TEXELS_PER_TILE,
      ),
    ),
    ...Object.values(TRANSIT_SPRITE_URLS).map(() => fakeImage(192, 192)),
  ];
}

function solid(
  role: BatchRole,
  color: RGBATuple,
  triangles: readonly (readonly [number, number])[][],
): SolidBatch {
  const floats: number[] = [];
  for (const triangle of triangles) {
    for (const [x, y] of triangle) {
      floats.push(x, y, color[0], color[1], color[2], color[3]);
    }
  }
  return {
    role,
    vertices: new Float32Array(floats) as Float32Array<ArrayBuffer>,
  };
}

/** Sprite instance row with identity tint and projected clip factors. */
function spriteRow(
  origin: readonly [number, number],
  angle: number,
  hx: number,
  hy: number,
  uvScale: readonly [number, number],
  layer: number,
  clipScale: readonly [number, number],
): SpriteBatch {
  const values = [
    origin[0],
    origin[1],
    angle,
    hx,
    hy,
    uvScale[0],
    uvScale[1],
    layer,
    1,
    1,
    1,
    1,
    clipScale[0],
    clipScale[1],
  ];
  if (values.length !== SPRITE_INSTANCE_FLOATS) throw new Error("bad row");
  return {
    instances: new Float32Array(values) as Float32Array<ArrayBuffer>,
  };
}

/** Vehicle instance row: origin, angle, half-extents, RGBA, and trailing
 *  world→clip factors — the host's projected 11-float layout. */
function vehicleRow(
  origin: readonly [number, number],
  angle: number,
  hx: number,
  hy: number,
  color: RGBATuple,
  clipScale: readonly [number, number],
): VehicleBatch {
  const values = [
    origin[0],
    origin[1],
    angle,
    hx,
    hy,
    color[0],
    color[1],
    color[2],
    color[3],
    clipScale[0],
    clipScale[1],
  ];
  if (values.length !== VEHICLE_INSTANCE_FLOATS) throw new Error("bad row");
  return {
    instances: new Float32Array(values) as Float32Array<ArrayBuffer>,
  };
}

const EMPTY_FRAME: RenderFrame = {
  solids: [],
  vehicles: [],
};

/** Signed area of a recorded subpath; negative means the vertices run
 *  counter-clockwise in y-down device space. */
function signedArea(points: PathPoint[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function applyCtm(m: Matrix, p: PathPoint): PathPoint {
  return {
    x: m[0] * p.x + m[2] * p.y + m[4],
    y: m[1] * p.x + m[3] * p.y + m[5],
  };
}

function fills(context: Recording2dContext[]) {
  return context
    .flatMap((c) => c.ops)
    .filter(
      (op): op is Extract<RecordedOp, { op: "fill" }> => op.op === "fill",
    );
}

/* -- 200x100 canvas mapping: clip (x, y) -> device ((x+1)*100, (1-y)*50);
       clip factors (0.5, -0.5) -> 50/25 device px per world px. ---------- */

describe("createCanvas2dRenderer", () => {
  it("exposes the canvas2d kind and no WebGPU loss signal", () => {
    const renderer = createCanvas2dRenderer(makeImages());
    expect(renderer.kind).toBe("canvas2d");
    expect(renderer.lost).toBeUndefined();
  });

  it("clears opaquely and fills same-color winding-normalized solid runs in painter order", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    const stats = renderer.render({
      solids: [
        // Triangle 1 arrives clockwise-flipped (negative area); triangle 2
        // is already positive — the run must normalize both to one winding.
        solid("structural", RED, [
          [
            [-1, -1],
            [1, -1],
            [-1, 1],
          ],
          [
            [-1, 1],
            [1, 1],
            [1, -1],
          ],
        ]),
        solid("dynamic", BLUE, [
          [
            [-1, -1],
            [1, -1],
            [1, 1],
          ],
        ]),
      ],
      overSprites: [
        solid("dynamic", BLUE, [
          [
            [-1, 1],
            [1, 1],
            [1, -1],
          ],
        ]),
      ],
      vehicles: [],
    });

    const context = contexts[0]!;
    expect(context.ops[0]).toMatchObject({
      op: "fillRect",
      x: 0,
      y: 0,
      width: 200,
      height: 100,
    });
    const clear = context.ops[0] as Extract<RecordedOp, { op: "fillRect" }>;
    expect(clear.state.fillStyle).toBe("rgb(195,217,154)");
    expect(clear.state.globalAlpha).toBe(1);
    expect(clear.state.ctm).toEqual([1, 0, 0, 1, 0, 0]);
    expect(clear.state.imageSmoothingEnabled).toBe(true);
    expect(clear.state.imageSmoothingQuality).toBe("high");

    const solidFills = fills([context]);
    // One fill per same-color run: red (2 triangles), blue (solids), blue
    // (overSprites) — not one fill per triangle or per batch.
    expect(solidFills).toHaveLength(3);
    expect(solidFills[0]!.state.fillStyle).toBe("rgb(255,0,0)");
    expect(solidFills[0]!.state.globalAlpha).toBe(1);
    expect(solidFills[1]!.state.fillStyle).toBe("rgb(0,0,255)");
    expect(solidFills[2]!.state.fillStyle).toBe("rgb(0,0,255)");

    // Every run normalizes to a positive y-down winding regardless of input
    // order; the first run carries both triangles as separate subpaths.
    const [redRun, blueRun, overSpritesRun] = solidFills;
    expect(redRun!.subpaths).toEqual([
      [
        { x: 0, y: 100 },
        { x: 0, y: 0 },
        { x: 200, y: 100 },
      ],
      [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
        { x: 200, y: 100 },
      ],
    ]);
    expect(blueRun!.subpaths).toEqual([
      [
        { x: 0, y: 100 },
        { x: 200, y: 0 },
        { x: 200, y: 100 },
      ],
    ]);
    expect(overSpritesRun!.subpaths).toEqual([
      [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
        { x: 200, y: 100 },
      ],
    ]);
    for (const run of solidFills) {
      for (const subpath of run.subpaths) {
        expect(signedArea(subpath)).toBeGreaterThan(0);
      }
      // Solid stages always draw from the identity transform.
      expect(run.state.ctm).toEqual([1, 0, 0, 1, 0, 0]);
    }

    expect(stats).toEqual({
      solidBatches: 3,
      // Four triangles across three runs (2 red + 1 blue + 1 blue).
      solidVertices: 4 * 3 * 6,
      spriteInstances: 0,
      spriteDraws: 0,
      vehicleInstances: 0,
      vehicleDraws: 0,
    });
  });

  it("draws rotated non-square sprites from the validated image and resets before overSprites", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const images = makeImages();
    const renderer = createCanvas2dRenderer(images);
    renderer.configure(canvas);

    const largeHouseLayer = BUILDING_SPRITE_LAYERS.largeHouse;
    const largeHouse = images[largeHouseLayer]!;
    expect(largeHouse.naturalWidth).toBe(576);
    expect(largeHouse.naturalHeight).toBe(384);
    // Stored through Float32Array like the host's projected frames: a
    // uvScale-derived source rect would come back as 192.0000057220459.
    const treeUvScale = Math.fround(SPRITE_TEXELS_PER_TILE / 576);

    const stats = renderer.render({
      solids: [],
      sprites: {
        instances: (() => {
          const a = spriteRow(
            [0, 0],
            Math.PI / 2,
            48,
            24,
            [1, 1],
            largeHouseLayer,
            [0.5, -0.5],
          ).instances;
          const b = spriteRow(
            [0.5, -0.5],
            0,
            12,
            12,
            [treeUvScale, Math.fround(SPRITE_TEXELS_PER_TILE / 384)],
            0,
            [0.5, -0.5],
          ).instances;
          const out = new Float32Array(a.length + b.length);
          out.set(a, 0);
          out.set(b, a.length);
          return out;
        })() as SpriteBatch["instances"],
      },
      overSprites: [
        solid("dynamic", BLUE, [
          [
            [-1, 1],
            [1, 1],
            [1, -1],
          ],
        ]),
      ],
      vehicles: [],
    });
    const context = contexts[0]!;
    const draws = context.ops.filter(
      (op): op is Extract<RecordedOp, { op: "drawImage" }> =>
        op.op === "drawImage",
    );
    expect(draws).toHaveLength(2);

    // Rotated non-square largeHouse: source rect is the whole validated
    // image (never uvScale * atlas), destination is the full extent.
    const [house, tree] = draws;
    expect(house!.image).toBe(largeHouse);
    expect(house!.sx).toBe(0);
    expect(house!.sy).toBe(0);
    expect(house!.sw).toBe(576);
    expect(house!.sh).toBe(384);
    expect(house!.dx).toBe(-48);
    expect(house!.dy).toBe(-24);
    expect(house!.dw).toBe(96);
    expect(house!.dh).toBe(48);
    expect(house!.state.globalAlpha).toBe(1);
    expect(house!.state.imageSmoothingEnabled).toBe(true);
    expect(house!.state.imageSmoothingQuality).toBe("high");

    // The recorded transform maps the image corners through angle π/2 with
    // 50/25 device px per world px around device center (100, 50). The
    // angle rode through a Float32Array like the host's projected frames,
    // so trig expectations carry ~e-5 float32 fuzz.
    const m = house!.state.ctm;
    expect(m[0]).toBeCloseTo(0, 5);
    expect(m[1]).toBeCloseTo(25, 5);
    expect(m[2]).toBeCloseTo(-50, 5);
    expect(m[3]).toBeCloseTo(0, 5);
    expect(m[4]).toBeCloseTo(100, 5);
    expect(m[5]).toBeCloseTo(50, 5);
    const corner = applyCtm(m, { x: -48, y: -24 });
    expect(corner.x).toBeCloseTo(1300, 3);
    expect(corner.y).toBeCloseTo(-1150, 3);

    // The tree's source rect must equal the 192px image exactly — deriving
    // it from the float32 uvScale overshoots the image (192.0000057…).
    expect(tree!.image).toBe(images[0]);
    expect(tree!.sw).toBe(SPRITE_TEXELS_PER_TILE);
    expect(tree!.sh).toBe(SPRITE_TEXELS_PER_TILE);
    expect(tree!.dx).toBe(-12);
    expect(tree!.dy).toBe(-12);
    expect(tree!.dw).toBe(24);
    expect(tree!.dh).toBe(24);
    expect(tree!.state.ctm).toEqual([50, 0, 0, 25, 150, 75]);

    // The overSprites fill after the sprite loop runs from a reset identity
    // transform and full alpha, in painter order after both draws.
    const solidFills = fills([context]);
    expect(solidFills).toHaveLength(1);
    expect(solidFills[0]!.state.ctm).toEqual([1, 0, 0, 1, 0, 0]);
    expect(solidFills[0]!.state.globalAlpha).toBe(1);
    expect(context.ops.indexOf(solidFills[0]!)).toBeGreaterThan(
      context.ops.indexOf(tree!),
    );

    // One drawImage per sprite instance; the one overSprites triangle fills
    // as its own run.
    expect(stats).toEqual({
      solidBatches: 1,
      solidVertices: 18,
      spriteInstances: 2,
      spriteDraws: 2,
      vehicleInstances: 0,
      vehicleDraws: 0,
    });
  });

  it("crops a rotated west-half rail in both sprite ranges", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);
    const half = spriteRow(
      [0, 0],
      Math.PI / 2,
      8,
      16,
      [96 / 576, 192 / 384],
      0,
      [0.5, -0.5],
    );
    const stats = renderer.render({
      solids: [],
      sprites: half,
      overSprites: [
        solid("dynamic", BLUE, [
          [
            [-1, 1],
            [1, 1],
            [1, -1],
          ],
        ]),
      ],
      markerSprites: half,
      overMarkers: [
        solid("dynamic", RED, [
          [
            [-1, 1],
            [1, 1],
            [1, -1],
          ],
        ]),
      ],
      vehicles: [],
    });
    const context = contexts[0]!;
    // Interleaved painter order across stages, not filtered per-kind: clear,
    // sprite draw, overSprites fill, marker draw, overMarkers fill.
    expect(context.ops.map((op) => op.op)).toEqual([
      "fillRect",
      "drawImage",
      "fill",
      "drawImage",
      "fill",
    ]);
    const draws = context.ops.filter(
      (op): op is Extract<RecordedOp, { op: "drawImage" }> =>
        op.op === "drawImage",
    );
    expect(draws).toHaveLength(2);
    for (const draw of draws) {
      expect([draw.sx, draw.sy, draw.sw, draw.sh]).toEqual([0, 0, 96, 192]);
      expect([draw.dx, draw.dy, draw.dw, draw.dh]).toEqual([-8, -16, 16, 32]);
      expect(draw.state.ctm[1]).toBeCloseTo(25);
    }
    // Each over-stage solid fills from a reset identity transform at full
    // alpha — no sprite transform or tint leaks across stage boundaries.
    const stageFills = fills([context]);
    expect(stageFills).toHaveLength(2);
    expect(stageFills[0]!.state.fillStyle).toBe("rgb(0,0,255)");
    expect(stageFills[1]!.state.fillStyle).toBe("rgb(255,0,0)");
    for (const fill of stageFills) {
      expect(fill.state.ctm).toEqual([1, 0, 0, 1, 0, 0]);
      expect(fill.state.globalAlpha).toBe(1);
    }
    expect(stats.spriteInstances).toBe(2);
    expect(stats.solidVertices).toBe(36);
  });

  it("caches white-rim tint by layer and RGB while applying opacity per draw", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);
    const rim = spriteRow(
      [0, 0],
      0,
      7,
      7,
      [192 / 576, 192 / 384],
      TRANSIT_SPRITE_LAYERS.busStopRing,
      [0.5, -0.5],
    );
    rim.instances.set([0.2, 0.4, 0.6, 0.42], 8);
    const frame = { solids: [], markerSprites: rim, vehicles: [] };
    renderer.render(frame);
    renderer.render(frame);
    expect(contexts).toHaveLength(2);
    const tinted = contexts[1]!;
    expect(tinted.globalCompositeOperation).toBe("source-in");
    expect(tinted.ops.filter((op) => op.op === "drawImage")).toHaveLength(1);
    expect(tinted.ops.filter((op) => op.op === "fillRect")).toHaveLength(1);
    const draws = contexts[0]!.ops.filter(
      (op): op is Extract<RecordedOp, { op: "drawImage" }> =>
        op.op === "drawImage",
    );
    expect(draws).toHaveLength(2);
    expect(draws[0]!.image).toBe(tinted.canvas);
    expect(draws[1]!.image).toBe(tinted.canvas);
    expect(draws[0]!.state.globalAlpha).toBeCloseTo(0.42);
    expect([draws[0]!.sw, draws[0]!.sh]).toEqual([192, 192]);
    renderer.destroy();
    renderer.configure(canvas);
    expect(() => renderer.render(frame)).toThrow(/invalid sprite layer/);
  });

  it("draws sprites at full alpha after translucent solids", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    // The GPU sprite shader composites at full alpha: a solid stage ending
    // at alpha 0.5 must not dim sprites (alpha 0 would erase them).
    const stats = renderer.render({
      solids: [
        solid(
          "dynamic",
          [0, 1, 0, 0.5],
          [
            [
              [-1, -1],
              [1, -1],
              [1, 1],
            ],
          ],
        ),
      ],
      sprites: spriteRow([0, 0], 0, 12, 12, [1, 1], 0, [0.5, -0.5]),
      vehicles: [],
    });

    const context = contexts[0]!;
    const draws = context.ops.filter(
      (op): op is Extract<RecordedOp, { op: "drawImage" }> =>
        op.op === "drawImage",
    );
    expect(draws).toHaveLength(1);
    expect(draws[0]!.state.globalAlpha).toBe(1);
    expect(draws[0]!.state.ctm).toEqual([50, 0, 0, 25, 100, 50]);
    expect(stats).toEqual({
      solidBatches: 1,
      solidVertices: 18,
      spriteInstances: 1,
      spriteDraws: 1,
      vehicleInstances: 0,
      vehicleDraws: 0,
    });
  });

  it("throws on invalid sprite layers instead of silently omitting objects", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    for (const layer of [SPRITE_LAYER_COUNT, -1, 2.5]) {
      const frame: RenderFrame = {
        solids: [],
        sprites: spriteRow([0, 0], 0, 12, 12, [1, 1], layer, [0.5, -0.5]),
        vehicles: [],
      };
      expect(() => renderer.render(frame)).toThrow(/invalid sprite layer/);
    }
  });

  it("draws vehicles as a gradient interior under a same-alpha rim ring and resets before overVehicles", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    // Shared local geometry for the 9x5 half-extent rows: the rim band is
    // VEHICLE_OUTLINE_PX (hy === VEHICLE_HALF_WIDTH), the inner rect insets
    // by it, the interior expands under the rim by eps, and the nose takes
    // the leading VEHICLE_NOSE_FRACTION on +x as a gradient stop.
    const band = VEHICLE_OUTLINE_PX;
    const innerX = band - 9;
    const innerY = band - 5;
    const innerW = (9 - band) * 2;
    const innerH = (5 - band) * 2;
    const rightX = 9 - band;
    const noseX0 = 9 * (1 - 2 * VEHICLE_NOSE_FRACTION);
    // clipScale [0.5,-0.5] on a 200x100 canvas gives |ex| = 50, |ey| = 25
    // device px per world unit, so eps = min(1.5/25, band/2) = 0.06.
    const eps = Math.min(1.5 / 25, band / 2);
    const tNose = (noseX0 - innerX) / innerW;
    const interiorRect = [
      { x: innerX - eps, y: innerY - eps },
      { x: rightX + eps, y: innerY - eps },
      { x: rightX + eps, y: innerY + innerH + eps },
      { x: innerX - eps, y: innerY + innerH + eps },
    ];
    const rimHole = [
      { x: innerX, y: innerY },
      { x: rightX, y: innerY },
      { x: rightX, y: innerY + innerH },
      { x: innerX, y: innerY + innerH },
    ];
    const rimOuter = [
      { x: -9, y: -5 },
      { x: 9, y: -5 },
      { x: 9, y: 5 },
      { x: -9, y: 5 },
    ];

    renderer.render({
      solids: [],
      vehicles: [
        {
          // Dimmed bus: body center rides the sampled route center.
          instances: (() => {
            const a = vehicleRow(
              [0, 0],
              0,
              9,
              5,
              [0.2, 0.4, 0.8, 0.5],
              [0.5, -0.5],
            ).instances;
            const b = vehicleRow(
              [-0.5, 0],
              0,
              1,
              5,
              [1, 0, 0, 1],
              [0.5, -0.5],
            ).instances;
            const c = vehicleRow(
              [0.5, 0.5],
              Math.PI / 2,
              9,
              5,
              [0.2, 0.4, 0.8, 1],
              [0.5, -0.5],
            ).instances;
            const out = new Float32Array(a.length + b.length + c.length);
            out.set(a, 0);
            out.set(b, a.length);
            out.set(c, a.length + b.length);
            return out;
          })() as VehicleBatch["instances"],
        },
      ],
      overVehicles: [
        solid("dynamic", BLUE, [
          [
            [-1, 1],
            [1, 1],
            [1, -1],
          ],
        ]),
      ],
    });

    const context = contexts[0]!;
    // The dimmed bus takes the translucent sprite path: its canonical
    // unrotated raster (clipScale [0.5,-0.5] on 200x100 -> ex = 50,
    // ey = 25 device px per world unit, hx 9 hy 5 -> 904x254 sprite) is
    // cached once, then one drawImage composites it under the conjugated
    // transform at the instance alpha. The opaque tiny and rotated buses
    // draw directly on the game canvas — no sprite, no blit.
    const sprite = contexts[1]!;
    expect(contexts).toHaveLength(2);
    expect([sprite.canvas.width, sprite.canvas.height]).toEqual([904, 254]);
    const vehicleDraws = context.ops.filter(
      (op): op is Extract<RecordedOp, { op: "drawImage" }> =>
        op.op === "drawImage",
    );
    expect(vehicleDraws).toHaveLength(1);
    const blit = vehicleDraws[0]!;
    expect(blit.image).toBe(sprite.canvas);
    expect(blit.state.globalAlpha).toBe(0.5);
    // Angle 0 -> M = S·R·S⁻¹ has identity linear part; the fractional
    // centre rides the translation while the sprite draws centred at the
    // transform origin (-w/2,-h/2) rather than at cx-w/2, cy-h/2.
    const blitCtm = blit.state.ctm;
    [1, 0, 0, 1, 100, 50].forEach((expected, index) => {
      expect(blitCtm[index]).toBeCloseTo(expected, 6);
    });
    expect(blit.state.imageSmoothingEnabled).toBe(true);
    expect(blit.state.imageSmoothingQuality).toBe("high");
    expect([blit.sx, blit.sy, blit.sw, blit.sh]).toEqual([0, 0, 904, 254]);
    expect(blit.dx).toBeCloseTo(-452, 6);
    expect(blit.dy).toBeCloseTo(-127, 6);
    expect([blit.dw, blit.dh]).toEqual([904, 254]);

    const solidFills = fills([sprite]);
    // One gradient interior + dark rim ring for the dimmed bus — opaque
    // on the sprite.
    expect(solidFills).toHaveLength(2);

    const [busInterior, busRim] = solidFills;

    // Interior is a single fill — one alpha group — covering the inner
    // rect expanded under the rim, with the line color as a hard gradient
    // stop at the nose boundary so body and nose never seam against
    // background. The sprite rasterizes it opaque; instance alpha is applied
    // once by the composite drawImage.
    expect(busInterior!.rule).toBeUndefined();
    expect(busInterior!.state.globalAlpha).toBe(1);
    expect(busInterior!.subpaths).toEqual([interiorRect]);
    const busStyle = busInterior!.state.fillStyle;
    expect(typeof busStyle).not.toBe("string");
    const busGradient = busStyle as RecordedGradient;
    expect(busGradient.x0).toBeCloseTo(innerX, 6);
    expect(busGradient.x1).toBeCloseTo(rightX, 6);
    expect(busGradient.stops).toEqual([
      { offset: 0, color: "rgb(255,255,255)" },
      { offset: tNose, color: "rgb(255,255,255)" },
      { offset: tNose, color: "rgb(51,102,204)" },
      { offset: 1, color: "rgb(51,102,204)" },
    ]);

    // Dark rim as an even-odd outer-minus-inset rectangle (1.25px band)
    // painted over the interior.
    expect(busRim!.rule).toBe("evenodd");
    expect(busRim!.state.fillStyle).toBe("rgb(38,55,70)");
    expect(busRim!.state.globalAlpha).toBe(1);
    expect(busRim!.subpaths).toEqual([rimOuter, rimHole]);

    // The opaque vehicles fill directly on the game canvas in instance
    // order: the tiny bus's half-length 1 stops inside the 1.25 rim band
    // (whole silhouette dark, no interior fill), then the rotated bus's
    // interior and rim.
    const mainFills = fills([context]);
    expect(mainFills).toHaveLength(4);
    const [tinyRim, rotatedInterior, rotatedRim, after] = mainFills;

    expect(tinyRim!.rule).toBe("evenodd");
    expect(tinyRim!.state.fillStyle).toBe("rgb(38,55,70)");
    expect(tinyRim!.state.globalAlpha).toBe(1);
    expect(tinyRim!.subpaths).toEqual([
      [
        { x: -1, y: -5 },
        { x: 1, y: -5 },
        { x: 1, y: 5 },
        { x: -1, y: 5 },
      ],
    ]);
    expect(tinyRim!.state.ctm).toEqual([50, 0, 0, 25, 50, 50]);

    // The rotated bus's direct transform maps local coords through
    // rotate-then-scale: [ex·cos, ey·sin, -ex·sin, ey·cos, cx, cy]
    // (float32 π/2 leaves ~1e-6 residue in the cos terms).
    expect(rotatedInterior!.rule).toBeUndefined();
    expect(rotatedInterior!.state.globalAlpha).toBe(1);
    const rotatedCtm = rotatedInterior!.state.ctm;
    [0, 25, -50, 0, 150, 25].forEach((expected, index) => {
      expect(rotatedCtm[index]).toBeCloseTo(expected, 4);
    });
    expect(typeof rotatedInterior!.state.fillStyle).not.toBe("string");
    expect(rotatedRim!.rule).toBe("evenodd");
    expect(rotatedRim!.state.fillStyle).toBe("rgb(38,55,70)");
    expect(rotatedRim!.state.globalAlpha).toBe(1);

    // After the vehicle loop the overVehicles fill on the game canvas
    // resets to identity/full alpha — no per-instance alpha or transform
    // leaks between stages.
    expect(after!.state.ctm).toEqual([1, 0, 0, 1, 0, 0]);
    expect(after!.state.globalAlpha).toBe(1);
    expect(after!.state.fillStyle).toBe("rgb(0,0,255)");

    const stats = renderer.render(EMPTY_FRAME);
    expect(stats).toEqual({
      solidBatches: 0,
      solidVertices: 0,
      spriteInstances: 0,
      spriteDraws: 0,
      vehicleInstances: 0,
      vehicleDraws: 0,
    });
  });

  it.each([0, -0.5] as const)(
    "skips a translucent vehicle with non-positive alpha (%s) before rasterizing",
    (alpha) => {
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 100;
      const renderer = createCanvas2dRenderer(makeImages());
      renderer.configure(canvas);

      const stats = renderer.render({
        solids: [],
        vehicles: [
          vehicleRow([0, 0], 0, 9, 5, [0.2, 0.4, 0.8, alpha], [0.05, -0.05]),
        ],
      });

      expect(contexts).toHaveLength(1);
      expect(
        contexts[0]!.ops.filter((op) => op.op === "drawImage"),
      ).toHaveLength(0);
      expect(stats.vehicleInstances).toBe(1);
      expect(stats.vehicleDraws).toBe(0);
    },
  );

  it.each([
    ["zero hx", 0, 5],
    ["zero hy", 9, 0],
    ["negative hx", -1, 5],
    ["negative hy", 9, -1],
    ["non-finite hx", Number.NaN, 5],
    ["non-finite hy", 9, Number.POSITIVE_INFINITY],
  ] as const)(
    "skips a translucent vehicle with degenerate extents (%s) before rasterizing",
    (_label, hx, hy) => {
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 100;
      const renderer = createCanvas2dRenderer(makeImages());
      renderer.configure(canvas);

      const stats = renderer.render({
        solids: [],
        vehicles: [
          vehicleRow([0, 0], 0, hx, hy, [0.2, 0.4, 0.8, 0.5], [0.05, -0.05]),
        ],
      });

      expect(contexts).toHaveLength(1);
      expect(
        contexts[0]!.ops.filter((op) => op.op === "drawImage"),
      ).toHaveLength(0);
      expect(stats.vehicleInstances).toBe(1);
      expect(stats.vehicleDraws).toBe(0);
    },
  );

  it("blits each translucent vehicle's cached sprite in instance order", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    // Two dimmed buses with different line colours: each rasterizes its
    // own canonical sprite (95x30 device px at clipScale [0.05,-0.05] —
    // float32 scale fuzz pushes the padded bounds just past the integer
    // edge) and composites it in instance order at the instance alpha
    // under its own conjugated transform — overlap classification is
    // unnecessary because the loop order IS the paint order.
    const stats = renderer.render({
      solids: [],
      vehicles: [
        vehicleRow([0, 0], 0, 9, 5, [0.2, 0.4, 0.8, 0.5], [0.05, -0.05]),
        vehicleRow([-0.8, 0.8], 0, 9, 5, [0.9, 0.3, 0.1, 0.5], [0.05, -0.05]),
      ],
      overVehicles: [
        solid("dynamic", BLUE, [
          [
            [-1, 1],
            [1, 1],
            [1, -1],
          ],
        ]),
      ],
    });

    // Main canvas + one sprite context per distinct raster.
    expect(contexts).toHaveLength(3);
    const context = contexts[0]!;
    const blits = context.ops.filter(
      (op): op is Extract<RecordedOp, { op: "drawImage" }> =>
        op.op === "drawImage",
    );
    expect(blits).toHaveLength(2);
    expect(blits[0]!.image).toBe(contexts[1]!.canvas);
    expect(blits[1]!.image).toBe(contexts[2]!.canvas);
    // Angle 0 -> identity linear part; each blit's translation carries
    // its fractional centre (cx/cy 100,50 and 20,10 — instance rows ride
    // a Float32Array, so centres carry ~1e-6 fuzz) while the sprite-
    // centred destination stays identical for equal-sized sprites.
    const centres: [number, number][] = [
      [100, 50],
      [20, 10],
    ];
    blits.forEach((blit, index) => {
      expect(blit.state.globalAlpha).toBe(0.5);
      const m = blit.state.ctm;
      [1, 0, 0, 1, centres[index]![0], centres[index]![1]].forEach(
        (expected, coefficient) => {
          expect(m[coefficient]).toBeCloseTo(expected, 4);
        },
      );
      expect(blit.state.imageSmoothingEnabled).toBe(true);
      expect([blit.dw, blit.dh]).toEqual([95, 30]);
      expect(blit.dx).toBeCloseTo(-47.5, 4);
      expect(blit.dy).toBeCloseTo(-15, 4);
    });

    // Each sprite rasterizes interior + rim once at full alpha.
    for (const sprite of [contexts[1]!, contexts[2]!]) {
      const spriteFills = fills([sprite]);
      expect(spriteFills).toHaveLength(2);
      for (const fill of spriteFills) {
        expect(fill.state.globalAlpha).toBe(1);
      }
      expect(spriteFills[0]!.rule).toBeUndefined();
      expect(spriteFills[1]!.rule).toBe("evenodd");
    }

    // Only the overVehicles solid fills on the game canvas, after the
    // in-order blits.
    const mainFills = fills([context]);
    expect(mainFills).toHaveLength(1);
    expect(mainFills[0]!.state.fillStyle).toBe("rgb(0,0,255)");
    expect(mainFills[0]!.state.ctm).toEqual([1, 0, 0, 1, 0, 0]);

    // Stats count the ops actually issued: 4 sprite fills + 2 blits.
    expect(stats.vehicleInstances).toBe(2);
    expect(stats.vehicleDraws).toBe(6);
  });

  it("reuses vehicle sprites by raster key across frames and alphas", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    // Same raster key (extents, scale, colour — the canonical sprite
    // carries no heading) but different position and instance alpha: one
    // sprite serves both blits, and the per-instance alpha applies only
    // at composite time.
    const frame: RenderFrame = {
      solids: [],
      vehicles: [
        vehicleRow([0, 0], 0, 9, 5, [0.2, 0.4, 0.8, 0.5], [0.05, -0.05]),
        vehicleRow([0.4, 0.2], 0, 9, 5, [0.2, 0.4, 0.8, 0.3], [0.05, -0.05]),
      ],
    };
    const first = renderer.render(frame);
    expect(contexts).toHaveLength(2);
    expect(first.vehicleDraws).toBe(4); // 2 sprite fills + 2 blits

    const second = renderer.render(frame);
    // Cache hits issue no raster fills: two more blits only.
    expect(contexts).toHaveLength(2);
    expect(second.vehicleDraws).toBe(2);

    const context = contexts[0]!;
    const blits = context.ops.filter(
      (op): op is Extract<RecordedOp, { op: "drawImage" }> =>
        op.op === "drawImage",
    );
    expect(blits).toHaveLength(4);
    // Instance rows ride a Float32Array, so 0.3 reads back as float32.
    blits.forEach((blit, index) => {
      expect(blit.state.globalAlpha).toBeCloseTo(
        index % 2 === 0 ? 0.5 : 0.3,
        6,
      );
    });
    for (const blit of blits) {
      expect(blit.image).toBe(contexts[1]!.canvas);
    }
    expect(fills([contexts[1]!])).toHaveLength(2);
  });

  it("reuses one canonical sprite across headings under the conjugated composite", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    // Same extents, anisotropic scale and colour at three headings:
    // clipScale [0.5,-0.25] -> ex = 50, ey = 12.5 device px per world
    // unit. The canonical sprite rasterizes once — angle is not in the
    // cache key — while each blit carries its own conjugated
    // M = S·R·S⁻¹ transform around the fractional centre.
    const angles = [0, Math.PI / 2, Math.PI / 4];
    const origins: [number, number][] = [
      [0, 0],
      [0.5, 0],
      [-0.5, 0.5],
    ];
    const frame: RenderFrame = {
      solids: [],
      vehicles: [
        {
          instances: (() => {
            const rows = angles.map(
              (angle, index) =>
                vehicleRow(
                  origins[index]!,
                  angle,
                  9,
                  5,
                  [0.2, 0.4, 0.8, 0.5],
                  [0.5, -0.25],
                ).instances,
            );
            const out = new Float32Array(rows.length * rows[0]!.length);
            rows.forEach((row, index) => out.set(row, index * row.length));
            return out;
          })() as VehicleBatch["instances"],
        },
      ],
    };
    const first = renderer.render(frame);

    // Main canvas + exactly one sprite context for all three headings:
    // one canonical raster (interior + rim) at angle 0, sized from the
    // unrotated scaled extents 2*(50*9+2) x 2*(12.5*5+2) = 904x129.
    expect(contexts).toHaveLength(2);
    const sprite = contexts[1]!;
    expect([sprite.canvas.width, sprite.canvas.height]).toEqual([904, 129]);
    expect(fills([sprite])).toHaveLength(2);

    const context = contexts[0]!;
    const blits = context.ops.filter(
      (op): op is Extract<RecordedOp, { op: "drawImage" }> =>
        op.op === "drawImage",
    );
    expect(blits).toHaveLength(3);
    const centres: [number, number][] = [
      [100, 50],
      [150, 50],
      [50, 25],
    ];
    const ex = 50;
    const ey = 12.5;
    angles.forEach((angle, index) => {
      const blit = blits[index]!;
      expect(blit.image).toBe(sprite.canvas);
      expect(blit.state.globalAlpha).toBe(0.5);
      expect(blit.state.imageSmoothingEnabled).toBe(true);
      expect(blit.state.imageSmoothingQuality).toBe("high");
      // Instance rows ride a Float32Array, so the angle reads back
      // float32-rounded; expected coefficients use the same stored value.
      const stored = Math.fround(angle);
      const cos = Math.cos(stored);
      const sin = Math.sin(stored);
      const m = blit.state.ctm;
      // M = S·R·S⁻¹ in setTransform(a,b,c,d,e,f) form:
      // a = d = cos, b = (ey/ex)·sin, c = −(ex/ey)·sin, e/f = centre.
      [
        cos,
        (ey / ex) * sin,
        -(ex / ey) * sin,
        cos,
        centres[index]![0],
        centres[index]![1],
      ].forEach((expected, coefficient) => {
        expect(m[coefficient]).toBeCloseTo(expected, 6);
      });
      // The matrix must reproduce the direct paint transform's device
      // geometry: sprite offset u = S·q lands at centre + S·R·q.
      for (const [qx, qy] of [
        [9, 5],
        [-4, 2],
        [0, -5],
      ] as const) {
        const mapped = applyCtm(m, { x: ex * qx, y: ey * qy });
        expect(mapped.x).toBeCloseTo(
          centres[index]![0] + ex * (cos * qx - sin * qy),
          4,
        );
        expect(mapped.y).toBeCloseTo(
          centres[index]![1] + ey * (sin * qx + cos * qy),
          4,
        );
      }
    });
    // Three distinct composite transforms for three headings.
    const linearParts = blits.map((blit) => blit.state.ctm.slice(0, 4));
    expect(new Set(linearParts.map((m) => m.join(","))).size).toBe(3);
    // Stats count the ops actually issued: 2 sprite fills + 3 blits.
    expect(first.vehicleInstances).toBe(3);
    expect(first.vehicleDraws).toBe(5);

    // A second identical frame hits the cache for every heading: three
    // blits, no raster fills, no new sprite context.
    const second = renderer.render(frame);
    expect(contexts).toHaveLength(2);
    expect(second.vehicleDraws).toBe(3);
  });

  it("composites an isotropic sprite under a pure rotation", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    // clipScale [0.5,-1] -> ex = ey = 50: the conjugated matrix collapses
    // to the plain rotation [cos, sin, -sin, cos] around each centre.
    const angles = [Math.PI / 3, -Math.PI / 3];
    renderer.render({
      solids: [],
      vehicles: [
        vehicleRow([0, 0], angles[0]!, 9, 5, [0.7, 0.2, 0.4, 0.5], [0.5, -1]),
        vehicleRow(
          [0.5, -0.5],
          angles[1]!,
          9,
          5,
          [0.7, 0.2, 0.4, 0.5],
          [0.5, -1],
        ),
      ],
    });

    expect(contexts).toHaveLength(2);
    const blits = contexts[0]!.ops.filter(
      (op): op is Extract<RecordedOp, { op: "drawImage" }> =>
        op.op === "drawImage",
    );
    expect(blits).toHaveLength(2);
    for (const blit of blits) {
      expect(blit.image).toBe(contexts[1]!.canvas);
    }
    const centres: [number, number][] = [
      [100, 50],
      [150, 75],
    ];
    angles.forEach((angle, index) => {
      const stored = Math.fround(angle);
      const cos = Math.cos(stored);
      const sin = Math.sin(stored);
      const m = blits[index]!.state.ctm;
      [cos, sin, -sin, cos, centres[index]![0], centres[index]![1]].forEach(
        (expected, coefficient) => {
          expect(m[coefficient]).toBeCloseTo(expected, 6);
        },
      );
    });
  });

  it("evicts the oldest vehicle sprite past the cache bound", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    // 33 distinct raster keys exceed the 32-entry bound: the first
    // vehicle's sprite is evicted when the last one inserts.
    const rows = Array.from({ length: 33 }, (_, index) =>
      vehicleRow([0, 0], 0, 9, 5, [index * 0.02, 0.4, 0.8, 0.5], [0.05, -0.05]),
    );
    renderer.render({ solids: [], vehicles: rows });
    expect(contexts).toHaveLength(34); // main + 33 sprite contexts

    // The evicted first key rasterizes again (new context) ...
    renderer.render({ solids: [], vehicles: [rows[0]!] });
    expect(contexts).toHaveLength(35);
    // ... while the most recent key still hits.
    renderer.render({ solids: [], vehicles: [rows[32]!] });
    expect(contexts).toHaveLength(35);
    // Reinserting rows[0] evicted rows[1], so it misses too.
    renderer.render({ solids: [], vehicles: [rows[1]!] });
    expect(contexts).toHaveLength(36);
  });

  it("restores frame defaults on every render and survives resize, remount, capture and destroy", async () => {
    const canvasA = document.createElement("canvas");
    canvasA.width = 200;
    canvasA.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    expect(renderer.kind).toBe("canvas2d");
    renderer.configure(canvasA);

    // Simulate the context damage a backing-store resize leaves behind,
    // and change the canvas size without reconfiguring: the renderer must
    // read the backing-store dims per frame, not cache them at configure().
    const damaged = contexts[0]!;
    damaged.setTransform(2, 0, 0, 3, 5, 7);
    damaged.globalAlpha = 0.5;
    damaged.imageSmoothingEnabled = false;
    damaged.imageSmoothingQuality = "low";
    canvasA.width = 240;
    canvasA.height = 120;

    const stats = renderer.render(EMPTY_FRAME);
    expect(stats).toEqual({
      solidBatches: 0,
      solidVertices: 0,
      spriteInstances: 0,
      spriteDraws: 0,
      vehicleInstances: 0,
      vehicleDraws: 0,
    });
    const clearOps = damaged.ops.filter(
      (op): op is Extract<RecordedOp, { op: "fillRect" }> =>
        op.op === "fillRect",
    );
    expect(clearOps).toHaveLength(1);
    expect(clearOps[0]).toMatchObject({
      x: 0,
      y: 0,
      width: 240,
      height: 120,
    });
    expect(clearOps[0]!.state.ctm).toEqual([1, 0, 0, 1, 0, 0]);
    expect(clearOps[0]!.state.globalAlpha).toBe(1);
    expect(clearOps[0]!.state.imageSmoothingEnabled).toBe(true);
    expect(clearOps[0]!.state.imageSmoothingQuality).toBe("high");

    // Capture renders onto the configured game canvas and reads it back
    // row-tight, in that order — no offscreen canvas.
    const captured = await renderer.captureFrame(EMPTY_FRAME);
    expect(captured).not.toBeNull();
    expect(captured!.width).toBe(240);
    expect(captured!.height).toBe(120);
    const readOps = damaged.ops.filter(
      (op): op is Extract<RecordedOp, { op: "getImageData" }> =>
        op.op === "getImageData",
    );
    expect(readOps).toHaveLength(1);
    expect(readOps[0]).toMatchObject({ x: 0, y: 0, width: 240, height: 120 });
    expect(captured!.pixels).toBe(readOps[0]!.data);
    // Recompute the clears after capture: the capture's own render must
    // paint onto the game canvas before the readback. (Filtering before
    // capture yields one op whose [1] is undefined and vacuously passes.)
    const captureClears = damaged.ops.filter(
      (op): op is Extract<RecordedOp, { op: "fillRect" }> =>
        op.op === "fillRect",
    );
    expect(captureClears).toHaveLength(2);
    expect(damaged.ops.indexOf(captureClears[1]!)).toBeLessThan(
      damaged.ops.indexOf(readOps[0]!),
    );

    // Unconfigure drops the context: captures return null and draws throw.
    renderer.unconfigure();
    await expect(renderer.captureFrame(EMPTY_FRAME)).resolves.toBeNull();
    expect(() => renderer.render(EMPTY_FRAME)).toThrow(/not configured/);

    // Remount onto a fresh canvas (City Library round trip) works.
    const canvasB = document.createElement("canvas");
    canvasB.width = 100;
    canvasB.height = 50;
    renderer.configure(canvasB);
    const recaptured = await renderer.captureFrame(EMPTY_FRAME);
    expect(recaptured).not.toBeNull();
    expect(recaptured!.width).toBe(100);
    expect(recaptured!.height).toBe(50);

    // Destroy is idempotent and ends every draw/capture path.
    renderer.destroy();
    renderer.destroy();
    await expect(renderer.captureFrame(EMPTY_FRAME)).resolves.toBeNull();
    expect(() => renderer.render(EMPTY_FRAME)).toThrow(/not configured/);
  });

  it("rejects configuration when the canvas provides no 2d context", () => {
    const canvas = document.createElement("canvas");
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const renderer = createCanvas2dRenderer(makeImages());
    expect(() => renderer.configure(canvas)).toThrow(/2d context/);
  });

  it("merges within each translucent shape while filling separate translucent shapes independently", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    // Two overlapping translucent coverage squares (2 triangles each) and two
    // consecutive opaque squares (2 triangles each): the translucent shapes
    // each keep their two triangles in one path (no diagonal seam) and fill
    // separately (so overlaps darken), while opaque shapes merge across shapes.
    const translucent = [0.16, 0.4, 0.7, 0.18] as const;
    const geometry = new SolidGeometry()
      .rect(0, 0, 64, 64, translucent)
      .rect(32, 0, 64, 64, translucent)
      .rect(0, 64, 32, 32, RED)
      .rect(32, 64, 32, 32, RED);
    const vertices = geometry.toFloat32Array();
    const shapeTriangleCounts = shapeTriangleCountsOf(vertices);
    expect(shapeTriangleCounts).toEqual(new Uint32Array([2, 2, 2, 2]));

    renderer.render({
      solids: [{ role: "dynamic", vertices, shapeTriangleCounts }],
      vehicles: [],
    });

    const solidFills = fills([contexts[0]!]);
    expect(solidFills).toHaveLength(3);
    expect(solidFills[0]!.subpaths).toHaveLength(2);
    expect(solidFills[0]!.state.globalAlpha).toBeCloseTo(0.18, 6);
    expect(solidFills[1]!.subpaths).toHaveLength(2);
    expect(solidFills[1]!.state.globalAlpha).toBeCloseTo(0.18, 6);
    expect(solidFills[2]!.subpaths).toHaveLength(4);
    expect(solidFills[2]!.state.globalAlpha).toBe(1);
  });

  it("renders the underground veil and dashed tunnels below lines and previews", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 300;
    const renderer = createCanvas2dRenderer(makeImages());
    renderer.configure(canvas);

    const state = withTracks(createTestGameState(), [
      { x: 2, y: 2 },
      { x: 3, y: 2 },
      { x: 4, y: 2 },
    ]);
    const underground = new SolidGeometry();
    drawUndergroundView(underground, state, {
      ...createUiState(),
      activeTool: "track",
    });
    const undergroundVertices = underground.toFloat32Array();
    const preview = new SolidGeometry()
      .rect(0, 0, 10, 10, RED)
      .toFloat32Array();

    renderer.render({
      solids: [],
      overSprites: [
        {
          role: "dynamic",
          vertices: undergroundVertices,
          shapeTriangleCounts: shapeTriangleCountsOf(undergroundVertices),
        },
        {
          role: "dynamic",
          vertices: preview,
          shapeTriangleCounts: shapeTriangleCountsOf(preview),
        },
      ],
      vehicles: [],
    });

    const solidFills = fills([contexts[0]!]);
    // 1 translucent veil run, 1 merged opaque white casing run, 1 merged opaque
    // purple dash run, then the preview run above them.
    expect(solidFills).toHaveLength(4);
    expect(solidFills[0]!.state.fillStyle).toBe("rgb(248,244,232)");
    expect(solidFills[0]!.state.globalAlpha).toBeCloseTo(0.6, 5);
    expect(solidFills[1]!.state.fillStyle).toBe("rgb(255,255,255)");
    expect(solidFills[1]!.state.globalAlpha).toBe(1);
    expect(solidFills[2]!.state.fillStyle).toBe("rgb(106,81,198)");
    expect(solidFills[2]!.state.globalAlpha).toBe(1);
    expect(solidFills[3]!.state.fillStyle).toBe("rgb(255,0,0)");
  });
});
