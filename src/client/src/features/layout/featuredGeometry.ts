// Geometry of a featured photo's hero tile: the photo, uncropped, inside a
// frame. The tile is the frame's outer edge; the frame (moulding plus mat)
// is a band whose width is a fixed share of the tile's shorter side, the
// same for every frame, so the frame choice never changes the layout.

/** Share of the tile's shorter side each side of the frame takes. */
export const FEATURED_FRAME_BAND_RATIO = 0.09;
/**
 * How much of the window the featured photo fills as its wall opens (see
 * `featuredOpeningZoom`): this share of the window's width and height...
 */
export const FEATURED_VIEWPORT_SHARE = 0.75;
/** ...or this, when the photo and the window are turned opposite ways. */
export const FEATURED_VIEWPORT_SHARE_ACROSS = 0.9;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function aspectOf(photo: { width: number; height: number }): number {
  return photo.width > 0 && photo.height > 0 ? photo.width / photo.height : 1;
}

/**
 * Width / height of a hero tile whose frame holds a photo of
 * `photoAspect` with no mat left over.
 */
export function featuredTileAspect(photoAspect: number): number {
  const band = 2 * FEATURED_FRAME_BAND_RATIO;
  // The band follows the tile's shorter side: the height for a landscape
  // photo, the width for a portrait one.
  return photoAspect >= 1
    ? photoAspect * (1 - band) + band
    : 1 / ((1 / photoAspect) * (1 - band) + band);
}

/**
 * The largest hero tile for `photo` that fits inside `box`: framed, or
 * (`framed` false) the bare photo filling the box itself.
 */
export function featuredTileSize(
  photo: { width: number; height: number },
  box: { width: number; height: number },
  framed = true,
): { width: number; height: number } {
  const aspect = framed ? featuredTileAspect(aspectOf(photo)) : aspectOf(photo);
  const width = Math.min(box.width, box.height * aspect);
  return { width, height: width / aspect };
}

/**
 * A hero tile's cell in a packer whose tiles are drawn `gap` smaller than
 * their cells. A framed tile fills the box and its frame takes up the
 * difference; a bare photo's cell is a gap larger than the photo, so the
 * tile drawn in it keeps the photo's shape and is never cropped.
 */
export function featuredCellSize(
  photo: { width: number; height: number },
  box: { width: number; height: number },
  framed: boolean,
  gap: number,
): { width: number; height: number } {
  if (framed || gap <= 0) return featuredTileSize(photo, box, framed);
  const bare = featuredTileSize(photo, { width: box.width - gap, height: box.height - gap }, false);
  return { width: bare.width + gap, height: bare.height + gap };
}

/**
 * The zoom at which a featured photo's tile (`tile`, in the wall's units at
 * zoom 1) fills its share of the window: three quarters of it, or nine
 * tenths when one is portrait and the other landscape, where the photo
 * runs out of room one way long before the other (Michael, 2026-11-30: "I
 * think 75% fill. but we can flex if the screen is portrait or landscape. a
 * portrait photo on a landscape screen should take 90% height and vice
 * versa"). The fill only picks the zoom a wall opens at; it never sizes
 * the wall (Michael, same day: "that was meant to set a default zoom, not
 * necessarily anchor the size of everything else").
 */
export function featuredOpeningZoom(
  tile: { width: number; height: number },
  viewport: { width: number; height: number },
): number {
  const across =
    (tile.height > tile.width && viewport.width > viewport.height) ||
    (tile.width > tile.height && viewport.height > viewport.width);
  const share = across ? FEATURED_VIEWPORT_SHARE_ACROSS : FEATURED_VIEWPORT_SHARE;
  return Math.min((share * viewport.width) / tile.width, (share * viewport.height) / tile.height);
}

/** Where the photo sits inside a hero tile: inside the frame, uncropped, centered. */
export function featuredPhotoRect(tile: Rect, photo: { width: number; height: number }): Rect {
  const band = FEATURED_FRAME_BAND_RATIO * Math.min(tile.width, tile.height);
  const innerWidth = Math.max(0, tile.width - 2 * band);
  const innerHeight = Math.max(0, tile.height - 2 * band);
  const aspect = aspectOf(photo);
  const width = Math.min(innerWidth, innerHeight * aspect);
  const height = width / aspect;
  return {
    x: tile.x + (tile.width - width) / 2,
    y: tile.y + (tile.height - height) / 2,
    width,
    height,
  };
}
