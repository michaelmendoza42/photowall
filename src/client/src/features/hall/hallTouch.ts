// Touch controls for the photo hall: drag one finger to look around (the
// view follows the finger, as when dragging a photo sphere), and spread or
// pinch two fingers to glide forward or back.

/** Looking further up or down than this would flip the view. */
export const MAX_PITCH = (85 * Math.PI) / 180;
/** Meters walked per pixel of change in the distance between two fingers. */
export const PINCH_METERS_PER_PX = 0.035;
/** How quickly a pinch's distance is walked off, per second. */
export const DOLLY_RESPONSE = 10;

export interface HallView {
  yaw: number;
  pitch: number;
}

/**
 * Turn the view by a finger drag. Dragging right turns left and dragging
 * down tilts up, so what's under the finger stays under it.
 */
export function touchLook(view: HallView, dx: number, dy: number, radiansPerPixel: number): HallView {
  return {
    yaw: view.yaw + dx * radiansPerPixel,
    pitch: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, view.pitch + dy * radiansPerPixel)),
  };
}

/** Angle per screen pixel for a camera with this vertical field of view. */
export function radiansPerPixel(verticalFovDegrees: number, viewportHeight: number): number {
  return (verticalFovDegrees * Math.PI) / 180 / Math.max(1, viewportHeight);
}

/** Meters to walk for two fingers moving from `previousSpread` to `spread` apart. */
export function pinchDolly(previousSpread: number, spread: number): number {
  return (spread - previousSpread) * PINCH_METERS_PER_PX;
}

/** Walk off part of a pending pinch distance this frame, so the glide eases out. */
export function easeDolly(pending: number, dt: number): { step: number; pending: number } {
  const step = pending * (1 - Math.exp(-DOLLY_RESPONSE * dt));
  const rest = pending - step;
  return { step, pending: Math.abs(rest) < 1e-4 ? 0 : rest };
}
