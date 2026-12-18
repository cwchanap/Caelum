import { colors } from "../colors";
import {
  SPRITE_INSTANCE_FLOATS,
  SPRITE_CLIP_OFFSET,
  SPRITE_TINT_OFFSET,
  VEHICLE_HALF_WIDTH,
  VEHICLE_INSTANCE_FLOATS,
  VEHICLE_NOSE_FRACTION,
  VEHICLE_OUTLINE_COLOR,
  VEHICLE_OUTLINE_PX,
  type CapturedFrame,
  type GameplayRenderer,
  type RenderFrame,
  type RenderStats,
  type SolidBatch,
  type SpriteBatch,
} from "../gameplayRenderer";
import { parseColor } from "../webgpu/primitives";
import {
  SPRITE_ATLAS_HEIGHT,
  SPRITE_ATLAS_WIDTH,
} from "../webgpu/spriteLayers";

function rgbString(r: number, g: number, b: number): string {
  return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(
    b * 255,
  )})`;
}

const [EMPTY_R, EMPTY_G, EMPTY_B] = parseColor(colors.empty);
const CLEAR_COLOR = rgbString(EMPTY_R, EMPTY_G, EMPTY_B);
const VEHICLE_BODY_COLOR = rgbString(1, 1, 1);
const [bandR, bandG, bandB] = parseColor(VEHICLE_OUTLINE_COLOR);
const VEHICLE_BAND_COLOR = rgbString(bandR, bandG, bandB);

/**
 * Limited Canvas2D fallback gameplay renderer (HPA-1144): paints the same
 * already-projected `RenderFrame` as the WebGPU renderer, in the same
 * painter order `solids → sprites → overSprites → markerSprites → overMarkers → vehicles →
 * overVehicles`. Constructed with the validated sprite images from
 * `loadSpriteImages()`; every sprite row's layer must index `images`.
 *
 * The host hands over clip-space data (solid vertices in NDC with a y-flip,
 * instance origins projected with trailing world→clip factors), so every
 * stage maps clip → device pixels as `x = (clipX + 1) * width / 2`,
 * `y = (1 - clipY) * height / 2`; the trailing clip factors become the
 * per-instance device-px-per-world-px scale (the y factor flips sign back).
 *
 * Solid triangles fill as runs of consecutive same-RGBA triangles with one
 * normalized winding, so shared edges never double-blend or cancel. Sprite
 * UV scales are rounded and clamped to the decoded image dimensions.
 * An invalid sprite layer throws instead
 * of silently omitting the object.
 *
 * A backing-store resize resets all Canvas2D context state, so every
 * render restores identity transform, `globalAlpha = 1`,
 * `imageSmoothingEnabled = true` and `imageSmoothingQuality = "high"` at
 * the top of the frame, after the solid stages (whose trailing run alpha
 * must not dim the sprites), and again after the sprite and vehicle
 * loops, whose per-item transforms and alphas must not leak into later
 * stages.
 */
export function createCanvas2dRenderer(
  images: readonly HTMLImageElement[],
): GameplayRenderer {
  // Cleared by destroy() so the validated Image elements release with the
  // renderer; drawing after destroy() throws on the missing context first.
  let activeImages = images;
  const tintCache = new Map<string, HTMLCanvasElement>();
  let canvas: HTMLCanvasElement | null = null;
  let context: CanvasRenderingContext2D | null = null;
  // Offscreen layers translucent vehicles are rasterized into before their
  // single alpha composite: `vehicleLayer` is a grow-only bbox canvas for
  // vehicles that overlap another vehicle (blitted in instance order), and
  // `batchLayer` is a full-canvas layer shared by collision-free vehicles
  // of one alpha, blitted once per alpha after the loop.
  let vehicleLayer: {
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D;
  } | null = null;
  let batchLayer: {
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D;
  } | null = null;

  /** One vehicle's parsed instance row plus its device-space bounds. The
   *  paint transform `setTransform(ex,0,0,ey,tx,ty)` + `rotate(angle)`
   *  rotates first, then applies the anisotropic scale, then translates:
   *  `x' = ex*(cos·lx - sin·ly) + tx`, `y' = ey*(sin·lx + cos·ly) + ty`, so
   *  each axis bound uses only its own scale factor. */
  type VehiclePaint = {
    cx: number;
    cy: number;
    ex: number;
    ey: number;
    angle: number;
    alpha: number;
    hx: number;
    hy: number;
    r: number;
    g: number;
    b: number;
    band: number;
    hasBand: boolean;
    /** Device-px half extents of the rotated silhouette (no padding). */
    bx: number;
    by: number;
  };

  /** Rasterizes the opaque vehicle — gradient interior under the even-odd
   *  rim ring — at the given device-space translation. The caller owns
   *  `globalAlpha`: direct draws pass the instance alpha (always 1 on this
   *  path), layer draws pass 1 so the blit applies alpha exactly once.
   *  Returns the number of fill ops issued. */
  const paintVehicle = (
    vctx: CanvasRenderingContext2D,
    v: VehiclePaint,
    tx: number,
    ty: number,
  ): number => {
    vctx.setTransform(v.ex, 0, 0, v.ey, tx, ty);
    vctx.rotate(v.angle);
    let fills = 0;
    if (v.hasBand) {
      const innerX = v.band - v.hx;
      const innerY = v.band - v.hy;
      const innerW = (v.hx - v.band) * 2;
      const innerH = (v.hy - v.band) * 2;
      const rightX = v.hx - v.band;
      const noseX0 = v.hx * (1 - 2 * VEHICLE_NOSE_FRACTION);
      const lineColor = rgbString(v.r, v.g, v.b);
      // Interior first, expanded a fraction of a device pixel under the
      // rim ring: every shared edge then has full coverage beneath the
      // rim's antialiased edge, so no background leaks through. One
      // gradient fill keeps body and nose in a single alpha group —
      // separately antialiased fills each cover their shared edge only
      // partially and composite to less than full coverage.
      const eps = Math.min(
        1.5 / Math.min(Math.abs(v.ex), Math.abs(v.ey)),
        v.band / 2,
      );
      vctx.beginPath();
      vctx.rect(
        innerX - eps,
        innerY - eps,
        innerW + eps * 2,
        innerH + eps * 2,
      );
      if (noseX0 < rightX) {
        const gradient = vctx.createLinearGradient(innerX, 0, rightX, 0);
        const tNose = (noseX0 - innerX) / innerW;
        gradient.addColorStop(0, VEHICLE_BODY_COLOR);
        gradient.addColorStop(tNose, VEHICLE_BODY_COLOR);
        gradient.addColorStop(tNose, lineColor);
        gradient.addColorStop(1, lineColor);
        vctx.fillStyle = gradient;
      } else {
        vctx.fillStyle = VEHICLE_BODY_COLOR;
      }
      vctx.fill();
      fills += 1;
    }
    // Dark rim as an even-odd outer-minus-inset ring over the interior.
    vctx.beginPath();
    vctx.rect(-v.hx, -v.hy, v.hx * 2, v.hy * 2);
    if (v.hasBand) {
      vctx.rect(
        v.band - v.hx,
        v.band - v.hy,
        (v.hx - v.band) * 2,
        (v.hy - v.band) * 2,
      );
    }
    vctx.fillStyle = VEHICLE_BAND_COLOR;
    vctx.fill("evenodd");
    fills += 1;
    return fills;
  };

  /** Fills each stage's solid batches with normalized winding: triangles
   *  within one shape always merge into one path (no internal seams), while
   *  consecutive shapes merge only when their RGBA is identical and fully
   *  opaque (so overlapping translucent shapes composite and darken). Returns
   *  the fill run count and consumed vertex floats for RenderStats. */
  const drawSolids = (
    batches: readonly SolidBatch[],
    halfWidth: number,
    halfHeight: number,
  ): { runs: number; floats: number } => {
    const ctx = context!;
    let runs = 0;
    let floats = 0;
    const appendTriangle = (
      vertices: Float32Array<ArrayBuffer>,
      offset: number,
    ): void => {
      const x1 = (vertices[offset]! + 1) * halfWidth;
      const y1 = (1 - vertices[offset + 1]!) * halfHeight;
      let x2 = (vertices[offset + 6]! + 1) * halfWidth;
      let y2 = (1 - vertices[offset + 7]!) * halfHeight;
      let x3 = (vertices[offset + 12]! + 1) * halfWidth;
      let y3 = (1 - vertices[offset + 13]!) * halfHeight;
      // Normalize winding so one path can union triangles without
      // opposite-winding overlap cancelling under nonzero fill.
      const area = (x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1);
      if (area < 0) {
        [x2, x3] = [x3, x2];
        [y2, y3] = [y3, y2];
      }
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineTo(x3, y3);
      ctx.closePath();
    };
    for (const batch of batches) {
      const vertices = batch.vertices;
      if (vertices.length === 0) continue;
      floats += vertices.length;
      const shapeCounts = batch.shapeTriangleCounts;
      const totalTriangles = vertices.length / 18;
      let triIndex = 0;
      let shapeIndex = 0;
      let activeColor: { r: number; g: number; b: number; a: number } | null =
        null;
      const flushRun = (): void => {
        if (activeColor === null) return;
        ctx.globalAlpha = activeColor.a;
        ctx.fillStyle = rgbString(activeColor.r, activeColor.g, activeColor.b);
        ctx.fill();
        runs += 1;
        activeColor = null;
      };
      while (triIndex < totalTriangles) {
        const shapeTriangles =
          shapeCounts !== undefined && shapeIndex < shapeCounts.length
            ? Math.max(1, shapeCounts[shapeIndex++]!)
            : 1;
        const shapeEnd = Math.min(totalTriangles, triIndex + shapeTriangles);
        const firstOffset = triIndex * 18;
        const r = vertices[firstOffset + 2]!;
        const g = vertices[firstOffset + 3]!;
        const b = vertices[firstOffset + 4]!;
        const a = vertices[firstOffset + 5]!;
        // Merge across shapes only when fully opaque with identical RGBA;
        // translucent shapes fill one path per shape so overlaps darken.
        const canMergeWithActive =
          activeColor !== null &&
          a === 1 &&
          activeColor.a === 1 &&
          activeColor.r === r &&
          activeColor.g === g &&
          activeColor.b === b;
        if (!canMergeWithActive) {
          flushRun();
          ctx.beginPath();
          activeColor = { r, g, b, a };
        }
        while (triIndex < shapeEnd) {
          appendTriangle(vertices, triIndex * 18);
          triIndex += 1;
        }
        if (a !== 1) {
          flushRun();
        }
      }
      flushRun();
    }
    return { runs, floats };
  };

  /** Paints one frame against the configured canvas; both the presented
   *  render() and captureFrame() run through here so a captured frame is
   *  what the canvas shows. Throws while unconfigured. */
  const drawFrame = (frame: RenderFrame): RenderStats => {
    const ctx = context;
    if (ctx === null || canvas === null) {
      throw new Error("Canvas2D renderer is not configured");
    }
    // A backing-store resize resets the entire context state; restore
    // the frame defaults at the top of every render.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const width = canvas.width;
    const height = canvas.height;
    const halfWidth = width / 2;
    const halfHeight = height / 2;

    ctx.fillStyle = CLEAR_COLOR;
    ctx.fillRect(0, 0, width, height);

    const solids = drawSolids(frame.solids, halfWidth, halfHeight);

    let spriteInstances = 0;
    let spriteDraws = 0;
    const drawSprites = (batch: SpriteBatch | undefined): void => {
      const instances = batch?.instances;
      if (instances === undefined) return;
      spriteInstances += instances.length / SPRITE_INSTANCE_FLOATS;
      for (let i = 0; i < instances.length; i += SPRITE_INSTANCE_FLOATS) {
        const layer = instances[i + 7]!;
        if (
          !Number.isInteger(layer) ||
          layer < 0 ||
          layer >= activeImages.length
        ) {
          throw new Error(
            `invalid sprite layer ${layer} (expected 0..${
              activeImages.length - 1
            })`,
          );
        }
        const image = activeImages[layer]!;
        const r = instances[i + SPRITE_TINT_OFFSET]!;
        const g = instances[i + SPRITE_TINT_OFFSET + 1]!;
        const b = instances[i + SPRITE_TINT_OFFSET + 2]!;
        let source: CanvasImageSource = image;
        if (r !== 1 || g !== 1 || b !== 1) {
          const color = rgbString(r, g, b);
          const key = `${layer}:${color}`;
          let tinted = tintCache.get(key);
          if (tinted === undefined) {
            tinted = document.createElement("canvas");
            tinted.width = image.naturalWidth;
            tinted.height = image.naturalHeight;
            const tintContext = tinted.getContext("2d");
            if (tintContext === null)
              throw new Error("sprite tint requires a 2d canvas context");
            tintContext.drawImage(image, 0, 0);
            tintContext.globalCompositeOperation = "source-in";
            tintContext.fillStyle = color;
            tintContext.fillRect(0, 0, tinted.width, tinted.height);
            tintCache.set(key, tinted);
          }
          source = tinted;
        }
        const cx = (instances[i]! + 1) * halfWidth;
        const cy = (1 - instances[i + 1]!) * halfHeight;
        const ex = instances[i + SPRITE_CLIP_OFFSET]! * halfWidth;
        const ey = -instances[i + SPRITE_CLIP_OFFSET + 1]! * halfHeight;
        ctx.setTransform(ex, 0, 0, ey, cx, cy);
        ctx.rotate(instances[i + 2]!);
        ctx.globalAlpha = instances[i + SPRITE_TINT_OFFSET + 3]!;
        const hx = instances[i + 3]!;
        const hy = instances[i + 4]!;
        ctx.drawImage(
          source,
          0,
          0,
          Math.min(
            image.naturalWidth,
            Math.round(instances[i + 5]! * SPRITE_ATLAS_WIDTH),
          ),
          Math.min(
            image.naturalHeight,
            Math.round(instances[i + 6]! * SPRITE_ATLAS_HEIGHT),
          ),
          -hx,
          -hy,
          hx * 2,
          hy * 2,
        );
        spriteDraws += 1;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
    };
    drawSprites(frame.sprites);
    const overSprites = drawSolids(
      frame.overSprites ?? [],
      halfWidth,
      halfHeight,
    );
    drawSprites(frame.markerSprites);
    const overMarkers = drawSolids(
      frame.overMarkers ?? [],
      halfWidth,
      halfHeight,
    );

    let vehicleInstances = 0;
    let vehicleDraws = 0;
    const vehicleFloats = frame.vehicles.reduce(
      (sum, batch) => sum + batch.instances.length,
      0,
    );
    if (vehicleFloats > 0) {
      vehicleInstances = vehicleFloats / VEHICLE_INSTANCE_FLOATS;
      const paints: VehiclePaint[] = [];
      for (const batch of frame.vehicles) {
        const instances = batch.instances;
        for (let i = 0; i < instances.length; i += VEHICLE_INSTANCE_FLOATS) {
          const cx = (instances[i]! + 1) * halfWidth;
          const cy = (1 - instances[i + 1]!) * halfHeight;
          const ex = instances[i + 9]! * halfWidth;
          const ey = -instances[i + 10]! * halfHeight;
          const angle = instances[i + 2]!;
          const hx = instances[i + 3]!;
          const hy = instances[i + 4]!;
          // Band widths scale with the width clamp so the rim keeps its
          // on-screen thickness at Fit (equals VEHICLE_OUTLINE_PX at base
          // extents, matching the WebGPU fragment shader).
          const band = VEHICLE_OUTLINE_PX * (hy / VEHICLE_HALF_WIDTH);
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          const ac = Math.abs(cos);
          const as = Math.abs(sin);
          paints.push({
            cx,
            cy,
            ex,
            ey,
            angle,
            alpha: instances[i + 8]!,
            hx,
            hy,
            r: instances[i + 5]!,
            g: instances[i + 6]!,
            b: instances[i + 7]!,
            band,
            hasBand: hx > band && hy > band,
            bx: Math.abs(ex) * (ac * hx + as * hy),
            by: Math.abs(ey) * (as * hx + ac * hy),
          });
        }
      }
      // A translucent vehicle may share the per-alpha batch layer only when
      // its padded device box intersects no other vehicle's — deferred
      // compositing would otherwise reorder it against overlapping
      // neighbours. PAD covers the antialiased fringe and rounding; false
      // positives only cost an individual layer, never correctness.
      const count = paints.length;
      const PAD = 2;
      const involved = new Uint8Array(count);
      {
        const order = paints
          .map((_, index) => index)
          .sort((a, b) => paints[a]!.cx - paints[b]!.cx);
        let maxBX = 0;
        for (const v of paints) maxBX = Math.max(maxBX, v.bx);
        for (let oi = 0; oi < count; oi += 1) {
          const i = order[oi]!;
          const pi = paints[i]!;
          const xReach = pi.bx + maxBX + PAD * 2;
          for (let oj = oi + 1; oj < count; oj += 1) {
            const j = order[oj]!;
            const pj = paints[j]!;
            const dx = pj.cx - pi.cx;
            if (dx > xReach) break;
            if (
              dx <= pi.bx + pj.bx + PAD * 2 &&
              Math.abs(pj.cy - pi.cy) <= pi.by + pj.by + PAD * 2
            ) {
              involved[i] = 1;
              involved[j] = 1;
            }
          }
        }
      }
      const translucentByAlpha = new Map<number, VehiclePaint[]>();
      for (let i = 0; i < count; i += 1) {
        const v = paints[i]!;
        if (!(v.alpha < 1)) {
          // Opaque fast path: paint directly in instance order — no layer,
          // no blit, same cost class as before layers existed.
          ctx.globalAlpha = v.alpha;
          vehicleDraws += paintVehicle(ctx, v, v.cx, v.cy);
          continue;
        }
        if (involved[i] === 1) {
          // Overlaps another vehicle: private integer-origin layer blitted
          // in instance order. The paint transform translates by the
          // fractional (cx - origin) so sub-pixel centre phase survives;
          // the 1:1 integer blit never resamples.
          const x0 = Math.floor(v.cx - v.bx - PAD);
          const y0 = Math.floor(v.cy - v.by - PAD);
          const w = Math.ceil(v.cx + v.bx + PAD) - x0;
          const h = Math.ceil(v.cy + v.by + PAD) - y0;
          if (vehicleLayer === null) {
            const layerCanvas = document.createElement("canvas");
            const layerContext = layerCanvas.getContext("2d");
            if (layerContext === null) {
              throw new Error("vehicle layer requires a 2d canvas context");
            }
            vehicleLayer = { canvas: layerCanvas, context: layerContext };
          }
          const layer = vehicleLayer;
          if (layer.canvas.width < w) layer.canvas.width = w;
          if (layer.canvas.height < h) layer.canvas.height = h;
          const lctx = layer.context;
          lctx.setTransform(1, 0, 0, 1, 0, 0);
          lctx.clearRect(0, 0, w, h);
          lctx.globalAlpha = 1;
          vehicleDraws += paintVehicle(lctx, v, v.cx - x0, v.cy - y0);
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalAlpha = v.alpha;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(layer.canvas, 0, 0, w, h, x0, y0, w, h);
          vehicleDraws += 1;
          continue;
        }
        const group = translucentByAlpha.get(v.alpha);
        if (group === undefined) {
          translucentByAlpha.set(v.alpha, [v]);
        } else {
          group.push(v);
        }
      }
      // Collision-free translucent vehicles composite after the loop, one
      // alpha application per group; they intersect nothing, so deferral
      // cannot reorder them against any other vehicle.
      if (translucentByAlpha.size > 0) {
        if (batchLayer === null) {
          const layerCanvas = document.createElement("canvas");
          const layerContext = layerCanvas.getContext("2d");
          if (layerContext === null) {
            throw new Error("vehicle batch layer requires a 2d canvas context");
          }
          batchLayer = { canvas: layerCanvas, context: layerContext };
        }
        const layer = batchLayer;
        if (layer.canvas.width !== width || layer.canvas.height !== height) {
          layer.canvas.width = width;
          layer.canvas.height = height;
        }
        const lctx = layer.context;
        for (const [alpha, group] of translucentByAlpha) {
          lctx.setTransform(1, 0, 0, 1, 0, 0);
          lctx.clearRect(0, 0, width, height);
          lctx.globalAlpha = 1;
          for (const v of group) {
            vehicleDraws += paintVehicle(lctx, v, v.cx, v.cy);
          }
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalAlpha = alpha;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(layer.canvas, 0, 0, width, height, 0, 0, width, height);
          vehicleDraws += 1;
        }
      }
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    const overVehicles = drawSolids(
      frame.overVehicles ?? [],
      halfWidth,
      halfHeight,
    );

    return {
      solidBatches:
        solids.runs + overSprites.runs + overMarkers.runs + overVehicles.runs,
      solidVertices:
        solids.floats +
        overSprites.floats +
        overMarkers.floats +
        overVehicles.floats,
      spriteInstances,
      spriteDraws,
      vehicleInstances,
      vehicleDraws,
    };
  };

  return {
    kind: "canvas2d",

    configure(target: HTMLCanvasElement): void {
      const ctx = target.getContext("2d", { alpha: false });
      if (ctx === null) {
        throw new Error("canvas does not provide a 2d context");
      }
      canvas = target;
      context = ctx;
    },

    unconfigure(): void {
      // Canvas2D has no configure/unconfigure protocol; dropping the
      // reference is the whole operation.
      canvas = null;
      context = null;
    },

    resize(): void {
      // The host sizes the backing store directly; the 2D renderer reads
      // canvas.width/height per frame, so nothing to record here.
    },

    render(frame: RenderFrame): RenderStats {
      return drawFrame(frame);
    },

    async captureFrame(frame: RenderFrame): Promise<CapturedFrame | null> {
      if (context === null || canvas === null) {
        return null;
      }
      drawFrame(frame);
      const width = canvas.width;
      const height = canvas.height;
      const data = context.getImageData(0, 0, width, height);
      return { width, height, pixels: data.data };
    },

    destroy(): void {
      canvas = null;
      context = null;
      activeImages = [];
      tintCache.clear();
      vehicleLayer = null;
      batchLayer = null;
    },
  };
}
