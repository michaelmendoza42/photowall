// Picture frames for featured photos and framed walls: which frame and mat
// a photo hangs in, their labels, and where the photo sits inside the
// frame. Drawing the frames on a canvas is lib/frameCanvas.ts.

import {
  FANCY_FRAME_STYLES,
  FRAME_STYLES,
  STANDARD_FRAME_STYLES,
  type FrameMat,
  type RandomFramePool,
  type PhotoFrame,
  type FrameStyle,
  type FrameChoice,
} from '../../../../shared/api/curation.js';
import { featuredPhotoRect, FEATURED_FRAME_BAND_RATIO, type Rect } from './featuredGeometry.js';
import { FRAME_LOOKS, frameHash } from './frameLooks.js';
import { galleryFrameGeometry } from './wallSpacing.js';

export const FRAME_LABELS: Record<FrameChoice, string> = {
  random: 'Random',
  'gallery-black': 'Gallery black',
  'white-gallery': 'White gallery',
  'natural-oak': 'Natural oak',
  walnut: 'Walnut',
  'shadow-box': 'Shadow box',
  'brushed-silver': 'Brushed silver',
  gilded: 'Gilded',
  baroque: 'Baroque gold',
  'random-fancy': 'Random fancy',
  'museum-gilt': 'Museum gilt',
  'silver-leaf': 'Silver leaf',
  'carved-mahogany': 'Carved mahogany',
  florentine: 'Florentine',
};

const RANDOM_POOLS: Record<RandomFramePool, readonly FrameStyle[]> = {
  standard: STANDARD_FRAME_STYLES,
  fancy: FANCY_FRAME_STYLES,
  both: FRAME_STYLES,
};

/** Changes on every page load, so `random` frames change on every load too. */
const LOAD_SEED = Math.floor(Math.random() * 0x7fffffff);

/**
 * The frame a photo shows in: a random choice picks one per page load,
 * `random` from `pool` (the curator's setting) and `random-fancy` from the
 * fancy frames.
 */
export function resolveFeaturedFrame(
  choice: FrameChoice | undefined,
  photoId: string,
  pool: RandomFramePool = 'standard',
): FrameStyle {
  if (choice && choice !== 'random' && choice !== 'random-fancy') return choice;
  const styles = RANDOM_POOLS[choice === 'random-fancy' ? 'fancy' : pool];
  return styles[frameHash(`${LOAD_SEED}:${photoId}`) % styles.length]!;
}

/** The frame and mat a photo shows in: its curator's pick, or a random frame. */
export function resolvePhotoFrame(
  photo: { id: string; frame?: PhotoFrame },
  pool: RandomFramePool = 'standard',
): {
  style: FrameStyle;
  mat: FrameMat;
} {
  return { style: resolveFeaturedFrame(photo.frame?.frame, photo.id, pool), mat: photo.frame?.mat ?? 'frame' };
}

/** Whether a frame (or a random choice) is one of the fancy frames. */
export function isFancyFrame(choice: FrameChoice): boolean {
  return choice === 'random-fancy' || (FANCY_FRAME_STYLES as readonly string[]).includes(choice);
}

export const MAT_LABELS: Record<FrameMat, string> = {
  frame: 'Frame’s own',
  none: 'No mat',
  white: 'White',
  cream: 'Cream',
  grey: 'Grey',
  black: 'Black',
  linen: 'Linen',
  velvet: 'Velvet',
};
/** Moulding width of each frame as a share of the photo's shorter side, in a gallery wall. */
export function galleryMouldingRatio(frame: FrameStyle): number {
  return 0.09 * (0.5 + FRAME_LOOKS[frame].moulding);
}

/** Whether a frame with `mat` leaves a mat between moulding and photo. */
export function galleryHasMat(mat: FrameMat): boolean {
  return mat !== 'none';
}

/**
 * Where the photo sits in a framed tile and how wide the moulding is, for
 * a featured photo's hero frame or a framed wall's frame.
 */
export function tileFrameGeometry(
  tile: Rect,
  photo: { width: number; height: number },
  frame: { style: FrameStyle; mat: FrameMat; kind: 'hero' | 'gallery' },
): { photo: Rect; moulding: number } {
  if (frame.kind === 'gallery') {
    return galleryFrameGeometry(tile, photo, galleryMouldingRatio(frame.style), frame.mat);
  }
  const band = FEATURED_FRAME_BAND_RATIO * Math.min(tile.width, tile.height);
  const moulding = band * FRAME_LOOKS[frame.style].moulding;
  if (frame.mat !== 'none') return { photo: featuredPhotoRect(tile, photo), moulding };
  // No mat: the photo fills the frame's opening.
  const opening = {
    x: tile.x + moulding,
    y: tile.y + moulding,
    width: tile.width - 2 * moulding,
    height: tile.height - 2 * moulding,
  };
  const aspect = photo.width > 0 && photo.height > 0 ? photo.width / photo.height : 1;
  const width = Math.min(opening.width, opening.height * aspect);
  const height = width / aspect;
  return {
    photo: { x: tile.x + (tile.width - width) / 2, y: tile.y + (tile.height - height) / 2, width, height },
    moulding,
  };
}

/**
 * How far each frame stands off the wall, relative to a plain frame: deep
 * mouldings and shadow boxes cast longer shadows than thin modern frames.
 */
const FRAME_DEPTH: Record<FrameStyle, number> = {
  'gallery-black': 0.9,
  'white-gallery': 0.9,
  'natural-oak': 1,
  walnut: 1.15,
  'shadow-box': 1.6,
  'brushed-silver': 0.85,
  gilded: 1.4,
  baroque: 1.75,
  'museum-gilt': 1.9,
  'silver-leaf': 1.75,
  'carved-mahogany': 1.8,
  florentine: 1.8,
};

export function frameDepth(style: FrameStyle): number {
  return FRAME_DEPTH[style];
}

/** The moulding's outer edge color, which its sides (seen when it tilts) take. */
export function frameSideColor(style: FrameStyle): string {
  return FRAME_LOOKS[style].profile[0]!;
}
