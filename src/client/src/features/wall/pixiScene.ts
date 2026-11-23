import {
  MEDIA_VARIANT_SPECS,
  type MediaVariant,
} from '../../../../shared/api/media.js';
import {
  resolveWallMediaSource,
  type WallMediaSourceResolver,
} from '../../lib/mediaSourceResolver.js';
import type { FrameMat, FrameStyle } from '../../../../shared/api/curation.js';
import { frameDepth, tileFrameGeometry } from '../layout/featuredFrames.js';
import { DEFAULT_WALL_ZOOM } from '../../lib/zoomInput.js';

export interface PixiSceneTileInput {
  key: string;
  rowOffsetTop: number;
  x: number;
  y: number;
  width: number;
  height: number;
  photoId: string;
  sourceWidth?: number;
  sourceHeight?: number;
  sourceMtimeMs?: number;
  /** Changes when the curator edits the photo, so its URL changes too. */
  sourceEditVersion?: string;
  /** Draw order (higher on top); defaults to list order. */
  zOrder?: number;
  /** An album's hero tile: screen-sharp at every zoom, overview included. */
  featured?: boolean;
  /** A framed tile: the tile is the frame, the photo sits inside it uncropped. */
  frame?: { style: FrameStyle; mat: FrameMat; kind: 'hero' | 'gallery' };
  /** Hung on a wall with gaps: casts a soft shadow this many world px wide. */
  shadow?: number;
}

export interface PixiSceneSprite {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
  photoId: string;
  src: string;
  variant: MediaVariant;
  sourceWidth: number | null;
  sourceHeight: number | null;
  /** Whether any part of the tile is on screen. */
  onScreen: boolean;
  /** Load order: on-screen tiles nearest the viewport center come first. */
  priority: number;
  zOrder?: number;
  /**
   * A framed tile's frame: the full tile rectangle, drawn under the photo,
   * which sits inside it uncropped. `moulding` is its width in world px and
   * `photo` the photo's place, both in world px.
   */
  frame?: {
    x: number;
    y: number;
    width: number;
    height: number;
    style: FrameStyle;
    mat: FrameMat;
    kind: 'hero' | 'gallery';
    moulding: number;
  };
  /**
   * Shadow layers under the tile, back to front: each a rectangle, blur
   * and strength in world px (a soft cast shadow, then a tight contact one).
   */
  shadows?: ShadowLayer[];
}

/** Screen size and device pixel ratio the wall is drawn at. */
export interface PixiSceneView {
  width: number;
  height: number;
  pixelRatio: number;
  /** Photos drawn small on the zoomed-out wall get the mini tier (desktop). */
  miniThumbnails?: boolean;
}

// The opening zoom is an overview: thumbnails keep the first real-library frame responsive.
export const FAR_ZOOM_MAX = DEFAULT_WALL_ZOOM * 1.05;

/** Wall tiers, smallest to largest. */
export const WALL_VARIANT_TIERS: readonly MediaVariant[] = ['mini', 'thumb', 'wall', 'modal', 'detail'];

/** Tiers picked by drawn size past the overview (the mini tier is the overview's alone). */
const DRAWN_SIZE_TIERS: readonly MediaVariant[] = ['thumb', 'wall', 'modal', 'detail'];

/** A tier may be stretched this much before the next tier is requested. */
const TIER_UPSCALE_TOLERANCE = 1.1;

export function variantRank(variant: MediaVariant): number {
  return WALL_VARIANT_TIERS.indexOf(variant);
}

/**
 * Past the overview zoom, each on-screen tile gets the smallest tier that
 * covers its drawn size in device pixels (never more than the source has).
 * Off-screen tiles stay on thumbnails so zooming in only pays for what is
 * visible.
 */
export function selectTileVariant(input: {
  zoom: number;
  onScreen: boolean;
  /** Longest drawn edge in device pixels. */
  displayLongEdge: number;
  sourceLongEdge: number | null;
  /** Hero tiles stay sharp even on the zoomed-out overview. */
  featured?: boolean;
  /** The tile's overview tier (overviewVariant), when not plain thumbnails. */
  overview?: MediaVariant;
}): MediaVariant {
  if (!input.onScreen || (input.zoom <= FAR_ZOOM_MAX && !input.featured)) return input.overview ?? 'thumb';
  return variantForDrawnSize(input.displayLongEdge, input.sourceLongEdge);
}

/**
 * The tier a photo shows on the zoomed-out wall, and off screen at any
 * zoom: the mini tier when it's drawn small enough at the overview zoom
 * for it to stay sharp, else the thumbnail. Off-screen tiles use it too,
 * so a photo panned into view is already loaded (see useOverviewPrefetch).
 */
export function overviewVariant(
  tileLongEdge: number,
  pixelRatio: number,
  miniThumbnails: boolean,
): MediaVariant {
  if (!miniThumbnails) return 'thumb';
  const drawn = tileLongEdge * FAR_ZOOM_MAX * pixelRatio;
  return MEDIA_VARIANT_SPECS.mini.longEdge * TIER_UPSCALE_TOLERANCE >= drawn ? 'mini' : 'thumb';
}

/** Smallest tier covering a drawn long edge (device px), capped at the source size. */
export function variantForDrawnSize(
  displayLongEdge: number,
  sourceLongEdge: number | null,
): MediaVariant {
  const needed =
    sourceLongEdge && sourceLongEdge > 0
      ? Math.min(displayLongEdge, sourceLongEdge)
      : displayLongEdge;
  for (const variant of DRAWN_SIZE_TIERS) {
    if (MEDIA_VARIANT_SPECS[variant].longEdge * TIER_UPSCALE_TOLERANCE >= needed) {
      return variant;
    }
  }
  return DRAWN_SIZE_TIERS[DRAWN_SIZE_TIERS.length - 1]!;
}

export interface ShadowLayer {
  x: number;
  y: number;
  width: number;
  height: number;
  blur: number;
  alpha: number;
}

/** An unframed print sits nearly flat on the wall. */
const PRINT_DEPTH = 0.45;

/**
 * Shadows of something hung on a wall in sunlight from the upper left: a
 * soft shadow cast down and to the right, a little longer at the bottom
 * where the frame tilts off the wall, and a tight dark contact shadow
 * along its edges. `reach` sets how far they fall, in world px.
 */
export function hangingShadows(
  rect: { x: number; y: number; width: number; height: number },
  reach: number,
): ShadowLayer[] {
  return [
    {
      x: rect.x + reach * 0.5,
      y: rect.y + reach * 0.9,
      width: rect.width,
      height: rect.height + reach * 0.15,
      blur: Math.max(1, reach * 0.7),
      alpha: 0.38,
    },
    {
      x: rect.x + reach * 0.06,
      y: rect.y + reach * 0.14,
      width: rect.width,
      height: rect.height,
      blur: Math.max(0.5, reach * 0.16),
      alpha: 0.5,
    },
  ];
}

/** Higher ratios cost GPU memory without a visible gain. */
const MAX_PIXEL_RATIO = 3;

/** Device pixel ratio the wall draws at. */
/**
 * Whether the wall uses the mini tier for photos drawn small when zoomed
 * out: on desktop (a fine pointer that hovers), not on phones and tablets,
 * which load fine as they are (Michael, 2026-11-23: "prob don't need it for
 * mobile which seems fine right now").
 */
export function wallUsesMiniThumbnails(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

export function wallPixelRatio(): number {
  const ratio = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  return Math.min(MAX_PIXEL_RATIO, Math.max(1, ratio));
}

export function buildPixiSceneSprites(
  tiles: readonly PixiSceneTileInput[],
  zoom: number,
  view: PixiSceneView,
  mediaSourceResolver?: WallMediaSourceResolver,
): PixiSceneSprite[] {
  const centerX = view.width / 2;
  const centerY = view.height / 2;

  return tiles.map((tile) => {
    const y = tile.rowOffsetTop + tile.y;
    // Tile coordinates are viewport-relative world units; zoom maps them to CSS px.
    const left = tile.x * zoom;
    const top = y * zoom;
    const right = left + tile.width * zoom;
    const bottom = top + tile.height * zoom;
    const onScreen = right > 0 && left < view.width && bottom > 0 && top < view.height;
    const distance = Math.hypot((left + right) / 2 - centerX, (top + bottom) / 2 - centerY);
    const sourceLongEdge =
      tile.sourceWidth && tile.sourceHeight
        ? Math.max(tile.sourceWidth, tile.sourceHeight)
        : null;
    const variant = selectTileVariant({
      zoom,
      onScreen,
      displayLongEdge: Math.max(tile.width, tile.height) * zoom * view.pixelRatio,
      sourceLongEdge,
      featured: tile.featured === true,
      overview: overviewVariant(Math.max(tile.width, tile.height), view.pixelRatio, view.miniThumbnails === true),
    });

    const tileRect = { x: tile.x, y, width: tile.width, height: tile.height };
    // A framed photo sits inside its frame, uncropped.
    const geometry =
      tile.frame && tile.sourceWidth && tile.sourceHeight
        ? tileFrameGeometry(tileRect, { width: tile.sourceWidth, height: tile.sourceHeight }, tile.frame)
        : null;
    const photoRect = geometry?.photo ?? tileRect;
    // Sunlight from the upper left: shadows fall down and to the right,
    // longer for frames that stand further off the wall.
    const base = tile.shadow ?? 0;
    const depth = tile.frame ? frameDepth(tile.frame.style) : PRINT_DEPTH;
    return {
      key: tile.key,
      ...(tile.zOrder !== undefined ? { zOrder: tile.zOrder } : {}),
      ...(tile.frame && geometry
        ? { frame: { ...tileRect, ...tile.frame, moulding: geometry.moulding } }
        : {}),
      ...(base > 0 ? { shadows: hangingShadows(tileRect, base * depth) } : {}),
      x: photoRect.x,
      y: photoRect.y,
      width: photoRect.width,
      height: photoRect.height,
      photoId: tile.photoId,
      src: resolveWallMediaSource(
        {
          id: tile.photoId,
          width: tile.sourceWidth ?? 0,
          height: tile.sourceHeight ?? 0,
          mtimeMs: tile.sourceMtimeMs,
          editVersion: tile.sourceEditVersion,
        },
        variant,
        mediaSourceResolver,
      ),
      variant,
      sourceWidth: tile.sourceWidth ?? null,
      sourceHeight: tile.sourceHeight ?? null,
      onScreen,
      priority: onScreen ? -distance : -1e6 - distance,
    };
  });
}

/** Largest tier any on-screen sprite asks for (diagnostics and tests). */
export function largestOnScreenVariant(sprites: readonly PixiSceneSprite[]): MediaVariant {
  let largest: MediaVariant | null = null;
  for (const sprite of sprites) {
    if (sprite.onScreen && (largest === null || variantRank(sprite.variant) > variantRank(largest))) {
      largest = sprite.variant;
    }
  }
  return largest ?? 'thumb';
}

/**
 * The centered region of a `source`-sized image that has the `target`
 * shape, in source pixels: CSS `object-fit: cover` as a texture frame.
 * Tiles may crop their photo but never stretch it.
 */
export function coverCropFrame(
  source: { width: number; height: number },
  target: { width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  if (source.width <= 0 || source.height <= 0 || target.width <= 0 || target.height <= 0) {
    return { x: 0, y: 0, width: Math.max(0, source.width), height: Math.max(0, source.height) };
  }
  const scale = Math.max(target.width / source.width, target.height / source.height);
  const width = Math.min(source.width, target.width / scale);
  const height = Math.min(source.height, target.height / scale);
  return {
    x: (source.width - width) / 2,
    y: (source.height - height) / 2,
    width,
    height,
  };
}

/**
 * Draw order matching the DOM hit targets: rows stack in order (each row
 * is its own stacking context), and inside a row, higher layers win.
 */
export function wallTileZOrder(rowIndex: number, layer: number, tileIndex: number): number {
  return rowIndex * 1_000_000 + layer * 100_000 + tileIndex;
}
