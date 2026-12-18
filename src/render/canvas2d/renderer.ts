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
  // Offscreen layer each vehicle is rasterized into before its single
  // alpha composite; grown on demand, never shrunk.
  let vehicleLayer: {
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D;
  } | null = null;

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
      for (const batch of frame.vehicles) {
        const instances = batch.instances;
        for (let i = 0; i < instances.length; i += VEHICLE_INSTANCE_FLOATS) {
          const cx = (instances[i]! + 1) * halfWidth;
          const cy = (1 - instances[i + 1]!) * halfHeight;
          const ex = instances[i + 9]! * halfWidth;
          const ey = -instances[i + 10]! * halfHeight;
          const angle = instances[i + 2]!;
          const alpha = instances[i + 8]!;
          const hx = instances[i + 3]!;
          const hy = instances[i + 4]!;
          // Band widths scale with the width clamp so the rim keeps its
          // on-screen thickness at Fit (equals VEHICLE_OUTLINE_PX at base
          // extents, matching the WebGPU fragment shader).
          const band = VEHICLE_OUTLINE_PX * (hy / VEHICLE_HALF_WIDTH);
          const hasBand = hx > band && hy > band;
          // Rasterize the whole opaque vehicle — interior plus rim — into a
          // layer canvas, then composite it once at the instance alpha.
          // Overlapping region edges are harmless while opaque, and no
          // region can double-blend or leak background at any alpha.
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          let boundX = 0;
          let boundY = 0;
          for (const [lx, ly] of [
            [-hx, -hy],
            [hx, -hy],
            [hx, hy],
            [-hx, hy],
          ] as const) {
            const ox = ex * cos * lx - ey * sin * ly;
            const oy = ex * sin * lx + ey * cos * ly;
            boundX = Math.max(boundX, Math.abs(ox));
            boundY = Math.max(boundY, Math.abs(oy));
          }
          const layerW = Math.ceil(2 * (boundX + 1));
          const layerH = Math.ceil(2 * (boundY + 1));
          if (vehicleLayer === null) {
            const layerCanvas = document.createElement("canvas");
            const layerContext = layerCanvas.getContext("2d");
            if (layerContext === null) {
              throw new Error("vehicle layer requires a 2d canvas context");
            }
            vehicleLayer = { canvas: layerCanvas, context: layerContext };
          }
          const layer = vehicleLayer;
          if (layer.canvas.width < layerW || layer.canvas.height < layerH) {
            layer.canvas.width = Math.max(layer.canvas.width, layerW);
            layer.canvas.height = Math.max(layer.canvas.height, layerH);
          }
          const lctx = layer.context;
          lctx.setTransform(1, 0, 0, 1, 0, 0);
          lctx.clearRect(0, 0, layerW, layerH);
          lctx.globalAlpha = 1;
          // Same linear map as the main canvas, origin at the layer centre.
          lctx.setTransform(ex, 0, 0, ey, layerW / 2, layerH / 2);
          lctx.rotate(angle);
          if (hasBand) {
            const innerX = band - hx;
            const innerY = band - hy;
            const innerW = (hx - band) * 2;
            const innerH = (hy - band) * 2;
            const rightX = hx - band;
            const noseX0 = hx * (1 - 2 * VEHICLE_NOSE_FRACTION);
            const lineColor = rgbString(
              instances[i + 5]!,
              instances[i + 6]!,
              instances[i + 7]!,
            );
            // Interior first, expanded a fraction of a device pixel under
            // the rim ring: every shared edge then has full coverage beneath
            // the rim's antialiased edge, so no background leaks through.
            // One gradient fill keeps body and nose in a single alpha group
            // — separately antialiased fills each cover their shared edge
            // only partially and composite to less than full coverage.
            const eps = Math.min(
              1.5 / Math.min(Math.abs(ex), Math.abs(ey)),
              band / 2,
            );
            lctx.beginPath();
            lctx.rect(
              innerX - eps,
              innerY - eps,
              innerW + eps * 2,
              innerH + eps * 2,
            );
            if (noseX0 < rightX) {
              const gradient = lctx.createLinearGradient(innerX, 0, rightX, 0);
              const tNose = (noseX0 - innerX) / innerW;
              gradient.addColorStop(0, VEHICLE_BODY_COLOR);
              gradient.addColorStop(tNose, VEHICLE_BODY_COLOR);
              gradient.addColorStop(tNose, lineColor);
              gradient.addColorStop(1, lineColor);
              lctx.fillStyle = gradient;
            } else {
              lctx.fillStyle = VEHICLE_BODY_COLOR;
            }
            lctx.fill();
          }
          // Dark rim as an even-odd outer-minus-inset ring over the
          // interior.
          lctx.beginPath();
          lctx.rect(-hx, -hy, hx * 2, hy * 2);
          if (hasBand) {
            lctx.rect(band - hx, band - hy, (hx - band) * 2, (hy - band) * 2);
          }
          lctx.fillStyle = VEHICLE_BAND_COLOR;
          lctx.fill("evenodd");
          // One alpha application for the whole vehicle. Nearest-neighbour
          // keeps the 1:1 blit crisp at fractional positions.
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalAlpha = alpha;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(
            layer.canvas,
            0,
            0,
            layerW,
            layerH,
            cx - layerW / 2,
            cy - layerH / 2,
            layerW,
            layerH,
          );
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
    },
  };
}
