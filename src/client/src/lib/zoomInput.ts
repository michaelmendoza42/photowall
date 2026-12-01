// Zoom input math shared by the single-stream and grouped wall views.

/**
 * The furthest out the wall usually zooms. Further out drew too many
 * photos at once for pinch zoom to stay smooth (Michael, 2026-11-22). A
 * wall that opens further out than this, to show its featured photo
 * whole, zooms out as far as it opens (see `zoomFloor`).
 */
export const MIN_WALL_ZOOM = 0.6;
export const MAX_WALL_ZOOM = 1;
/** The zoom a wall without a featured photo opens at. */
export const DEFAULT_WALL_ZOOM = 0.6;

/** The furthest out a wall that opens at `openingZoom` zooms. */
export function zoomFloor(openingZoom: number): number {
  return Math.min(MIN_WALL_ZOOM, openingZoom);
}

/**
 * Trackpad pinch arrives as ctrl/⌘ + wheel. Browsers report a pinch that
 * doubles finger spread as roughly 70 deltaY, so this sensitivity covers the
 * whole zoom range (2.5×) in about one comfortable pinch.
 */
export const WHEEL_ZOOM_SENSITIVITY = 0.02;

/**
 * Cap on a single wheel event so a mouse wheel notch (deltaY ~100) steps
 * like the zoom buttons instead of jumping across the whole range. Trackpad
 * pinch events are small, so they never hit it.
 */
export const MAX_WHEEL_ZOOM_STEP = 1.25;

/**
 * Touch pinch amplifies finger spread so one pinch or spread (~2.3× change
 * in finger distance) covers the whole zoom range.
 */
export const PINCH_ZOOM_EXPONENT = 1.75;

/** `zoom` kept within the wall's range: from `floor` (see `zoomFloor`) to the closest it zooms in. */
export function clampZoom(zoom: number, floor = MIN_WALL_ZOOM): number {
  return Math.min(MAX_WALL_ZOOM, Math.max(floor, zoom));
}

export function wheelZoom(currentZoom: number, deltaY: number, floor = MIN_WALL_ZOOM): number {
  const factor = Math.exp(-deltaY * WHEEL_ZOOM_SENSITIVITY);
  const capped = Math.min(MAX_WHEEL_ZOOM_STEP, Math.max(1 / MAX_WHEEL_ZOOM_STEP, factor));
  return clampZoom(currentZoom * capped, floor);
}

export function pinchZoom(currentZoom: number, distanceRatio: number, floor = MIN_WALL_ZOOM): number {
  if (!(distanceRatio > 0)) return currentZoom;
  return clampZoom(currentZoom * distanceRatio ** PINCH_ZOOM_EXPONENT, floor);
}

export function stepZoom(currentZoom: number, factor: number, floor = MIN_WALL_ZOOM): number {
  return clampZoom(currentZoom * factor, floor);
}

export interface ScreenPoint {
  x: number;
  y: number;
}

/**
 * The wall scales from the screen's top-left, so zooming alone would pivot
 * there. This is the camera move (world units) that keeps the world point
 * under `before` (screen px, at `fromZoom`) under `after` (at `toZoom`).
 * Passing the same point for both pivots on it; a moving pinch midpoint
 * also pans with the fingers.
 */
export function zoomAnchorDelta(
  fromZoom: number,
  toZoom: number,
  before: ScreenPoint,
  after: ScreenPoint = before,
): { dx: number; dy: number } {
  return {
    dx: before.x / fromZoom - after.x / toZoom,
    dy: before.y / fromZoom - after.y / toZoom,
  };
}
