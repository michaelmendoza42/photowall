// Picture frames for featured photos, drawn on a canvas: modern gallery
// frames and a few museum classics. Each fills the hero tile's frame band
// (see featuredGeometry.ts) with a moulding and, inside it, a mat or liner
// up to the photo. Light falls from the top left, so the top and left
// faces of a moulding are lit and the bottom and right ones shaded.

import type { FrameMat, FrameStyle } from '../../../shared/api/curation.js';
import { featuredPhotoRect, FEATURED_FRAME_BAND_RATIO, type Rect } from '../features/layout/featuredGeometry.js';
import {
  FRAME_LOOKS,
  MAT_LOOKS,
  frameHash,
  type FrameLook,
  type Side,
} from '../features/layout/frameLooks.js';

/** Longest edge, in canvas px, a frame is drawn at; larger tiles scale it up. */
const MAX_CANVAS_EDGE = 2400;
const CACHE_LIMIT = 24;
const canvasCache = new Map<string, HTMLCanvasElement>();
const dataUrlCache = new Map<string, string>();
const canvasUrls = new WeakMap<HTMLCanvasElement, string>();

/**
 * A frame for a `width`×`height` hero tile (any units) holding a photo of
 * `photo`'s shape: moulding and mat, with the photo's own area left for
 * the photo itself. Cached by shape.
 */
export function featuredFrameCanvas(
  frame: FrameStyle,
  width: number,
  height: number,
  photo: { width: number; height: number },
  maxEdge = MAX_CANVAS_EDGE,
): HTMLCanvasElement {
  // Twice the tile's size for sharp high-DPI screens, within the cap.
  const factor = Math.min(2, maxEdge / Math.max(width, height, 1));
  const pixelWidth = Math.max(8, Math.round(width * factor));
  const pixelHeight = Math.max(8, Math.round(height * factor));
  const key = `${frame}:${pixelWidth}x${pixelHeight}:${(photo.width / Math.max(1, photo.height)).toFixed(4)}`;
  const cached = canvasCache.get(key);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const context = canvas.getContext('2d');
  if (context) drawFrame(context, FRAME_LOOKS[frame], pixelWidth, pixelHeight, photo, frameHash(frame));
  if (canvasCache.size >= CACHE_LIMIT) canvasCache.delete(canvasCache.keys().next().value!);
  canvasCache.set(key, canvas);
  return canvas;
}

/**
 * A gallery-wall frame: `width`×`height`, a moulding `mouldingWidth`
 * wide, and `mat` from the moulding in to `photo` (where the photo goes,
 * uncropped). Cached by shape.
 */
export function galleryFrameCanvas(
  frame: FrameStyle,
  mat: FrameMat,
  width: number,
  height: number,
  mouldingWidth: number,
  photo: Rect,
  maxEdge = 900,
): HTMLCanvasElement {
  const factor = Math.min(2, maxEdge / Math.max(width, height, 1));
  const pixelWidth = Math.max(8, Math.round(width * factor));
  const pixelHeight = Math.max(8, Math.round(height * factor));
  const key = [
    'gallery', frame, mat, pixelWidth, pixelHeight,
    ...[mouldingWidth, photo.x, photo.y, photo.width, photo.height].map((v) => Math.round(v * factor)),
  ].join(':');
  const cached = canvasCache.get(key);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const context = canvas.getContext('2d');
  if (context) {
    const style = mat === 'frame' ? FRAME_LOOKS[frame] : { ...FRAME_LOOKS[frame], mat: MAT_LOOKS[mat], floating: undefined };
    const scaled = (r: Rect): Rect => ({ x: r.x * factor, y: r.y * factor, width: r.width * factor, height: r.height * factor });
    drawFrameAround(context, style, pixelWidth, pixelHeight, mouldingWidth * factor, scaled(photo), frameHash(`${frame}:${mat}`));
  }
  if (canvasCache.size >= CACHE_LIMIT * 8) canvasCache.delete(canvasCache.keys().next().value!);
  canvasCache.set(key, canvas);
  return canvas;
}

/** Moulding width, in px, of the slice canvases below. */
const SLICE_MOULDING_PX = 96;
/** The strip of mat beside the moulding that holds its shadow. */
const SLICE_SHADOW_PX = 24;
const SLICE_SIZE_PX = 2 * (SLICE_MOULDING_PX + SLICE_SHADOW_PX) + 16;
const sliceCache = new Map<string, HTMLCanvasElement>();

/**
 * A frame drawn once for nine-slice scaling: corners and edges are the
 * moulding plus the strip of mat its shadow falls on, `border` px wide;
 * the middle is plain mat, stretched under the photo. `moulding` is the
 * moulding's own width in px.
 */
export function gallerySliceCanvas(
  style: FrameStyle,
  mat: FrameMat,
): { canvas: HTMLCanvasElement; border: number; moulding: number } {
  const key = `${style}:${mat}`;
  let canvas = sliceCache.get(key);
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.width = SLICE_SIZE_PX;
    canvas.height = SLICE_SIZE_PX;
    const context = canvas.getContext('2d');
    if (context) {
      const look: FrameLook = {
        ...FRAME_LOOKS[style],
        ...(mat === 'frame' ? {} : { mat: MAT_LOOKS[mat] }),
        floating: undefined,
      };
      // The photo covers the whole opening here; the wall draws it on top.
      const opening = {
        x: SLICE_MOULDING_PX,
        y: SLICE_MOULDING_PX,
        width: SLICE_SIZE_PX - 2 * SLICE_MOULDING_PX,
        height: SLICE_SIZE_PX - 2 * SLICE_MOULDING_PX,
      };
      drawFrameAround(context, look, SLICE_SIZE_PX, SLICE_SIZE_PX, SLICE_MOULDING_PX, opening, frameHash(key));
      // The middle stretches under the photo: plain mat, so no texture
      // smears into stripes.
      const border = SLICE_MOULDING_PX + SLICE_SHADOW_PX;
      context.fillStyle = look.mat.color;
      context.fillRect(border, border, SLICE_SIZE_PX - 2 * border, SLICE_SIZE_PX - 2 * border);
    }
    sliceCache.set(key, canvas);
  }
  return { canvas, border: SLICE_MOULDING_PX + SLICE_SHADOW_PX, moulding: SLICE_MOULDING_PX };
}

let shadowCanvas: HTMLCanvasElement | null = null;
/** How far, in px, the shadow canvas's shadow fades out beyond its core. */
export const SHADOW_SLICE_BLUR_PX = 36;
/** Nine-slice border of the shadow canvas: the fade plus a little core. */
export const SHADOW_SLICE_BORDER_PX = 48;

/**
 * A soft rectangular shadow for nine-slice scaling under hung photos and
 * frames: a solid core inset SHADOW_SLICE_BLUR_PX, fading out to the edge.
 */
export function shadowSliceCanvas(): HTMLCanvasElement {
  if (shadowCanvas) return shadowCanvas;
  const size = SHADOW_SLICE_BORDER_PX * 2 + 16;
  shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = size;
  shadowCanvas.height = size;
  const context = shadowCanvas.getContext('2d');
  if (context) {
    const inset = SHADOW_SLICE_BLUR_PX;
    // White: each shadow layer sets its own color (tint) and strength (alpha).
    context.filter = `blur(${SHADOW_SLICE_BLUR_PX / 3}px)`;
    context.fillStyle = '#ffffff';
    context.fillRect(inset * 0.6, inset * 0.6, size - 1.2 * inset, size - 1.2 * inset);
  }
  return shadowCanvas;
}

/** A framed tile's frame as a data URL for DOM previews (hover pop, photo view). */
export function galleryFrameDataUrl(
  frame: { style: FrameStyle; mat: FrameMat },
  width: number,
  height: number,
  geometry: { photo: Rect; moulding: number },
  maxEdge = 1600,
): string {
  const canvas = galleryFrameCanvas(frame.style, frame.mat, width, height, geometry.moulding, geometry.photo, maxEdge);
  let url = canvasUrls.get(canvas);
  if (!url) {
    url = canvas.toDataURL('image/png');
    canvasUrls.set(canvas, url);
  }
  return url;
}

/** The same frame as a data URL, for DOM previews. */
export function featuredFrameDataUrl(
  frame: FrameStyle,
  width: number,
  height: number,
  photo: { width: number; height: number },
  maxEdge?: number,
): string {
  const canvas = featuredFrameCanvas(frame, width, height, photo, maxEdge);
  const key = `${frame}:${canvas.width}x${canvas.height}:${(photo.width / Math.max(1, photo.height)).toFixed(4)}`;
  let url = dataUrlCache.get(key);
  if (!url) {
    url = canvas.toDataURL('image/png');
    if (dataUrlCache.size >= CACHE_LIMIT) dataUrlCache.delete(dataUrlCache.keys().next().value!);
    dataUrlCache.set(key, url);
  }
  return url;
}

function drawFrame(
  context: CanvasRenderingContext2D,
  style: FrameLook,
  width: number,
  height: number,
  photoShape: { width: number; height: number },
  seed: number,
): void {
  const tile = { x: 0, y: 0, width, height };
  const band = FEATURED_FRAME_BAND_RATIO * Math.min(width, height);
  drawFrameAround(context, style, width, height, band * style.moulding, featuredPhotoRect(tile, photoShape), seed);
}

/** A frame `width`×`height` with a moulding `mouldingWidth` wide, matted to `photo`. */
function drawFrameAround(
  context: CanvasRenderingContext2D,
  style: FrameLook,
  width: number,
  height: number,
  mouldingWidth: number,
  photo: Rect,
  seed: number,
): void {
  const tile = { x: 0, y: 0, width, height };
  const opening: Rect = {
    x: mouldingWidth,
    y: mouldingWidth,
    width: width - 2 * mouldingWidth,
    height: height - 2 * mouldingWidth,
  };
  const random = mulberry32(seed);

  drawMat(context, style, opening, photo, random);
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    context.save();
    clipSide(context, side, tile, mouldingWidth);
    drawMoulding(context, style, side, tile, mouldingWidth, random);
    context.restore();
  }
  if (style.carving) drawCorners(context, style, tile, mouldingWidth);
  // Mitre lines where the sides meet, and a crisp outer edge.
  context.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  context.lineWidth = Math.max(1, mouldingWidth * 0.012);
  context.beginPath();
  context.moveTo(0, 0);
  context.lineTo(mouldingWidth, mouldingWidth);
  context.moveTo(width, 0);
  context.lineTo(width - mouldingWidth, mouldingWidth);
  context.moveTo(width, height);
  context.lineTo(width - mouldingWidth, height - mouldingWidth);
  context.moveTo(0, height);
  context.lineTo(mouldingWidth, height - mouldingWidth);
  context.stroke();
  context.strokeStyle = 'rgba(0, 0, 0, 0.6)';
  context.lineWidth = Math.max(1, mouldingWidth * 0.03);
  context.strokeRect(0, 0, width, height);
}

function drawMat(
  context: CanvasRenderingContext2D,
  style: FrameLook,
  opening: Rect,
  photo: Rect,
  random: () => number,
): void {
  const { mat } = style;
  context.fillStyle = mat.color;
  context.fillRect(opening.x, opening.y, opening.width, opening.height);
  const size = Math.min(opening.width, opening.height);

  if (mat.texture === 'paper') {
    // Faint speckle, like cotton rag board.
    const count = Math.round((opening.width * opening.height) / 900);
    for (let index = 0; index < count; index += 1) {
      context.fillStyle = random() < 0.5 ? 'rgba(0, 0, 0, 0.035)' : 'rgba(255, 255, 255, 0.05)';
      context.fillRect(
        opening.x + random() * opening.width,
        opening.y + random() * opening.height,
        1 + random(),
        1 + random(),
      );
    }
  } else if (mat.texture === 'linen') {
    context.lineWidth = Math.max(0.6, size * 0.0012);
    const step = Math.max(2, size * 0.004);
    for (let y = opening.y; y < opening.y + opening.height; y += step) {
      context.strokeStyle = `rgba(90, 70, 40, ${0.05 + random() * 0.07})`;
      context.beginPath();
      context.moveTo(opening.x, y);
      context.lineTo(opening.x + opening.width, y + (random() - 0.5) * step);
      context.stroke();
    }
    for (let x = opening.x; x < opening.x + opening.width; x += step) {
      context.strokeStyle = `rgba(255, 250, 235, ${0.05 + random() * 0.08})`;
      context.beginPath();
      context.moveTo(x, opening.y);
      context.lineTo(x + (random() - 0.5) * step, opening.y + opening.height);
      context.stroke();
    }
  } else if (mat.texture === 'velvet') {
    const sheen = context.createLinearGradient(opening.x, opening.y, opening.x + opening.width, opening.y + opening.height);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.08)');
    sheen.addColorStop(0.5, 'rgba(0, 0, 0, 0.1)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0.05)');
    context.fillStyle = sheen;
    context.fillRect(opening.x, opening.y, opening.width, opening.height);
  }

  // The moulding's shadow falls onto the mat from the top left.
  const shadow = Math.max(2, size * 0.02);
  insetShadow(context, opening, shadow, style.floating ? 0.55 : 0.28);

  if (mat.texture !== 'none' && !style.floating && (style.innerMat || style.fillet)) {
    drawInnerMatAndFillet(context, style, photo, size);
    return;
  }

  if (style.floating) {
    // The photo floats off the backing: a soft drop shadow under it.
    context.save();
    context.shadowColor = 'rgba(0, 0, 0, 0.6)';
    context.shadowBlur = Math.max(4, size * 0.03);
    context.shadowOffsetX = Math.max(1, size * 0.008);
    context.shadowOffsetY = Math.max(2, size * 0.014);
    context.fillStyle = '#1a1a1a';
    context.fillRect(photo.x, photo.y, photo.width, photo.height);
    context.restore();
  } else if (mat.bevel) {
    // The mat's cut edge: a thin bright bevel around the photo, darker on
    // the sides facing away from the light.
    const bevel = Math.max(1.5, size * 0.006);
    context.fillStyle = mat.bevel;
    context.fillRect(photo.x - bevel, photo.y - bevel, photo.width + 2 * bevel, photo.height + 2 * bevel);
    context.fillStyle = 'rgba(0, 0, 0, 0.12)';
    context.fillRect(photo.x + photo.width, photo.y - bevel, bevel, photo.height + 2 * bevel);
    context.fillRect(photo.x - bevel, photo.y + photo.height, photo.width + 2 * bevel, bevel);
  } else {
    context.fillStyle = 'rgba(0, 0, 0, 0.35)';
    const lip = Math.max(1, size * 0.003);
    context.fillRect(photo.x - lip, photo.y - lip, photo.width + 2 * lip, photo.height + 2 * lip);
  }
}

/**
 * A fancy frame's inner mat, showing a thin reveal inside the outer mat's
 * bevelled window, and a gilt slip right around the photo.
 */
function drawInnerMatAndFillet(
  context: CanvasRenderingContext2D,
  style: FrameLook,
  photo: Rect,
  size: number,
): void {
  const fillet = style.fillet ? Math.max(2, size * 0.012) : 0;
  const reveal = style.innerMat ? Math.max(2, size * 0.018) : 0;
  const grow = (rect: Rect, by: number): Rect => ({
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + 2 * by,
    height: rect.height + 2 * by,
  });
  const window = grow(photo, fillet + reveal);
  const bevel = Math.max(1.5, size * 0.006);
  // The outer mat's cut edge.
  const outer = grow(window, bevel);
  context.fillStyle = style.mat.bevel ?? '#fbf7ee';
  context.fillRect(outer.x, outer.y, outer.width, outer.height);
  context.fillStyle = 'rgba(0, 0, 0, 0.12)';
  context.fillRect(outer.x + outer.width - bevel, outer.y, bevel, outer.height);
  context.fillRect(outer.x, outer.y + outer.height - bevel, outer.width, bevel);
  if (style.innerMat) {
    context.fillStyle = style.innerMat;
    context.fillRect(window.x, window.y, window.width, window.height);
    insetShadow(context, window, Math.max(1.5, reveal * 0.6), 0.35);
  }
  if (style.fillet) {
    // The slip: a rounded gilt strip, lit from the top left.
    const slip = grow(photo, fillet);
    const gradient = context.createLinearGradient(slip.x, slip.y, slip.x + slip.width, slip.y + slip.height);
    gradient.addColorStop(0, style.fillet.light);
    gradient.addColorStop(0.45, style.fillet.color);
    gradient.addColorStop(1, style.fillet.color);
    context.fillStyle = gradient;
    context.fillRect(slip.x, slip.y, slip.width, slip.height);
    context.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    context.lineWidth = Math.max(0.75, fillet * 0.18);
    context.strokeRect(photo.x, photo.y, photo.width, photo.height);
    context.strokeStyle = 'rgba(255, 250, 220, 0.6)';
    context.strokeRect(slip.x, slip.y, slip.width, slip.height);
  }
}

function insetShadow(context: CanvasRenderingContext2D, rect: Rect, depth: number, strength: number): void {
  const top = context.createLinearGradient(0, rect.y, 0, rect.y + depth);
  top.addColorStop(0, `rgba(0, 0, 0, ${strength})`);
  top.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = top;
  context.fillRect(rect.x, rect.y, rect.width, depth);
  const left = context.createLinearGradient(rect.x, 0, rect.x + depth, 0);
  left.addColorStop(0, `rgba(0, 0, 0, ${strength * 0.8})`);
  left.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = left;
  context.fillRect(rect.x, rect.y, depth, rect.height);
  const thin = depth * 0.35;
  const bottom = context.createLinearGradient(0, rect.y + rect.height, 0, rect.y + rect.height - thin);
  bottom.addColorStop(0, `rgba(0, 0, 0, ${strength * 0.4})`);
  bottom.addColorStop(1, 'rgba(0, 0, 0, 0)');
  context.fillStyle = bottom;
  context.fillRect(rect.x, rect.y + rect.height - thin, rect.width, thin);
}

/** Clip to one side's mitred trapezoid. */
function clipSide(context: CanvasRenderingContext2D, side: Side, tile: Rect, depth: number): void {
  const { width, height } = tile;
  context.beginPath();
  if (side === 'top') {
    context.moveTo(0, 0);
    context.lineTo(width, 0);
    context.lineTo(width - depth, depth);
    context.lineTo(depth, depth);
  } else if (side === 'right') {
    context.moveTo(width, 0);
    context.lineTo(width, height);
    context.lineTo(width - depth, height - depth);
    context.lineTo(width - depth, depth);
  } else if (side === 'bottom') {
    context.moveTo(width, height);
    context.lineTo(0, height);
    context.lineTo(depth, height - depth);
    context.lineTo(width - depth, height - depth);
  } else {
    context.moveTo(0, height);
    context.lineTo(0, 0);
    context.lineTo(depth, depth);
    context.lineTo(depth, height - depth);
  }
  context.closePath();
  context.clip();
}

/** How each face catches the top-left light: positive lightens. */
const SIDE_LIGHT: Record<Side, number> = { top: 0.9, left: 0.55, right: -0.55, bottom: -1 };

function drawMoulding(
  context: CanvasRenderingContext2D,
  style: FrameLook,
  side: Side,
  tile: Rect,
  depth: number,
  random: () => number,
): void {
  const { width, height } = tile;
  // Gradient across the moulding, outer edge to inner edge.
  const [x0, y0, x1, y1] =
    side === 'top'
      ? [0, 0, 0, depth]
      : side === 'bottom'
        ? [0, height, 0, height - depth]
        : side === 'left'
          ? [0, 0, depth, 0]
          : [width, 0, width - depth, 0];
  const gradient = context.createLinearGradient(x0, y0, x1, y1);
  style.profile.forEach((color, index) => {
    gradient.addColorStop(index / (style.profile.length - 1), color);
  });
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);

  const along = side === 'top' || side === 'bottom';
  const length = along ? width : height;
  const across = (offset: number) => (side === 'top' || side === 'left' ? offset : (along ? height : width) - offset);
  /** Fill the strip from `from` to `to` in from the outer edge, all along the side. */
  const fillAcross = (from: number, to: number) => {
    const a = across(from);
    const b = across(to);
    if (along) context.fillRect(0, Math.min(a, b), width, Math.abs(b - a));
    else context.fillRect(Math.min(a, b), 0, Math.abs(b - a), height);
  };

  if (style.grain) {
    // Long wavy grain lines running along the moulding.
    const lines = Math.round(depth * 0.9 * style.grain.density);
    for (let line = 0; line < lines; line += 1) {
      const offset = random() * depth;
      const wave = 0.6 + random() * 2.2;
      const period = length * (0.08 + random() * 0.25);
      const phase = random() * Math.PI * 2;
      context.strokeStyle = random() < 0.72 ? style.grain.color : style.grain.light;
      context.lineWidth = Math.max(0.5, depth * (0.004 + random() * 0.012));
      context.beginPath();
      for (let t = 0; t <= length; t += Math.max(4, length / 140)) {
        const o = across(offset + Math.sin(t / period + phase) * wave);
        if (along) {
          if (t === 0) context.moveTo(t, o);
          else context.lineTo(t, o);
        } else if (t === 0) context.moveTo(o, t);
        else context.lineTo(o, t);
      }
      context.stroke();
    }
  }

  if (style.brushed) {
    const lines = Math.round(depth * 2.5);
    for (let line = 0; line < lines; line += 1) {
      const offset = across(random() * depth);
      const start = random() * length;
      const run = length * (0.05 + random() * 0.4);
      context.strokeStyle = random() < 0.5 ? 'rgba(255, 255, 255, 0.16)' : 'rgba(40, 45, 50, 0.12)';
      context.lineWidth = Math.max(0.4, depth * 0.006);
      context.beginPath();
      if (along) {
        context.moveTo(start, offset);
        context.lineTo(start + run, offset);
      } else {
        context.moveTo(offset, start);
        context.lineTo(offset, start + run);
      }
      context.stroke();
    }
  }

  if (style.carving) {
    // Repeating leaves carved along the middle of the moulding.
    const leaf = depth * 0.42;
    const middle = depth * 0.42;
    for (let t = depth; t < length - depth; t += leaf * 0.9) {
      for (const [color, shift] of [
        [style.carving.dark, leaf * 0.06],
        [style.carving.light, -leaf * 0.04],
      ] as const) {
        context.fillStyle = color;
        context.beginPath();
        const cx = along ? t + shift : across(middle) + shift;
        const cy = along ? across(middle) + shift : t + shift;
        context.ellipse(cx, cy, along ? leaf * 0.38 : leaf * 0.2, along ? leaf * 0.2 : leaf * 0.38, Math.PI / 5, 0, Math.PI * 2);
        context.fill();
      }
    }
  }

  if (style.panel) {
    // A lacquered band along the middle, with gilt lips either side.
    const start = depth * 0.32;
    const end = depth * 0.62;
    const lip = depth * 0.035;
    context.fillStyle = style.profile[2] ?? '#f0d27e';
    fillAcross(start - lip, end + lip);
    context.fillStyle = style.panel;
    fillAcross(start, end);
    const sheen = along
      ? context.createLinearGradient(0, across(start), 0, across(end))
      : context.createLinearGradient(across(start), 0, across(end), 0);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.18)');
    sheen.addColorStop(0.4, 'rgba(255, 255, 255, 0)');
    sheen.addColorStop(1, 'rgba(0, 0, 0, 0.25)');
    context.fillStyle = sheen;
    fillAcross(start, end);
  }

  if (style.beads) {
    const radius = depth * 0.045;
    const offsets = [depth - radius * 2.2, ...(style.outerBeads ? [radius * 2.2] : [])];
    for (const offset of offsets) for (let t = depth; t < length - depth; t += radius * 2.3) {
      const cx = along ? t : across(offset);
      const cy = along ? across(offset) : t;
      const bead = context.createRadialGradient(cx - radius * 0.35, cy - radius * 0.35, radius * 0.1, cx, cy, radius);
      bead.addColorStop(0, style.beads.light);
      bead.addColorStop(1, style.beads.color);
      context.fillStyle = bead;
      context.beginPath();
      context.arc(cx, cy, radius, 0, Math.PI * 2);
      context.fill();
    }
  }

  // Light and shade per face.
  const light = SIDE_LIGHT[side] * style.shading;
  context.fillStyle = light > 0 ? `rgba(255, 255, 255, ${light})` : `rgba(0, 0, 0, ${-light})`;
  context.fillRect(0, 0, width, height);
  // A bright highlight on the outer and inner lips.
  const lip = Math.max(1, depth * 0.03);
  context.fillStyle = `rgba(255, 255, 255, ${0.12 + Math.max(0, light)})`;
  if (side === 'top') context.fillRect(0, 0, width, lip);
  if (side === 'left') context.fillRect(0, 0, lip, height);
  context.fillStyle = 'rgba(0, 0, 0, 0.35)';
  if (side === 'top') context.fillRect(0, depth - lip, width, lip);
  if (side === 'bottom') context.fillRect(0, height - depth, width, lip);
  if (side === 'left') context.fillRect(depth - lip, 0, lip, height);
  if (side === 'right') context.fillRect(width - depth, 0, lip, height);
}

/** Carved rosettes over the mitred corners of the ornate frames. */
function drawCorners(context: CanvasRenderingContext2D, style: FrameLook, tile: Rect, depth: number): void {
  const radius = depth * 0.48;
  for (const [cx, cy] of [
    [depth / 2, depth / 2],
    [tile.width - depth / 2, depth / 2],
    [tile.width - depth / 2, tile.height - depth / 2],
    [depth / 2, tile.height - depth / 2],
  ] as const) {
    const base = context.createRadialGradient(cx - radius * 0.3, cy - radius * 0.3, radius * 0.1, cx, cy, radius);
    const [light, mid, dark] = style.rosette ?? ['#fbe6a0', '#c99c3c', '#6e4c10'];
    base.addColorStop(0, light);
    base.addColorStop(0.55, mid);
    base.addColorStop(1, dark);
    context.fillStyle = base;
    context.beginPath();
    for (let petal = 0; petal < 8; petal += 1) {
      const angle = (petal / 8) * Math.PI * 2;
      context.moveTo(cx, cy);
      context.ellipse(
        cx + Math.cos(angle) * radius * 0.5,
        cy + Math.sin(angle) * radius * 0.5,
        radius * 0.5,
        radius * 0.24,
        angle,
        0,
        Math.PI * 2,
      );
    }
    context.fill();
    context.fillStyle = style.carving?.dark ?? 'rgba(0,0,0,0.4)';
    context.beginPath();
    context.arc(cx, cy, radius * 0.2, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = style.rosette?.[0] ?? '#f6dc8f';
    context.beginPath();
    context.arc(cx - radius * 0.06, cy - radius * 0.06, radius * 0.1, 0, Math.PI * 2);
    context.fill();
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
