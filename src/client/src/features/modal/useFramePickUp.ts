import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FRAME_PUT_BACK_MS, LIFT_PERSPECTIVE_WIDTHS, centeredBox, depthForScale, flatFlightTransform, flightPose, lerpLiftRect, simulateLift, type LiftGrip, type LiftRect } from '../layout/frameLift.js';
import { wallTileRect, type WallTileSpot } from '../../lib/wallTiles.js';
import { FOCUS_GLIDE_MS } from '../../lib/useCameraGlide.js';

/**
 * On a framed wall the photo view picks the framed photo up off the wall
 * rather than opening over it: the frame flies from its spot on the wall
 * to the middle of the screen, and back again on close. Stepping (a swipe,
 * the buttons or the arrow keys) brings the next one straight in while the
 * last flies back to its spot.
 *
 * FINAL (Michael, 2026-11-20): the hand-off from the hover pop and the way
 * in are signed off; don't change them unless he asks. See frameLift.ts.
 */
export interface FramePickUp {
  /**
   * Where the photo was when it was opened (its hover pop or its tile) and
   * where the hand holds it (where the hover took hold, or the tap).
   */
  from: {
    rect: LiftRect;
    tileKey: string | null;
    grip: LiftGrip;
    /** How its hover pop was leaning toward the cursor, eased out as it comes in. */
    lean?: { x: number; y: number };
  } | null;
  /** Where a photo hangs on screen now. */
  locate: (photoId: string) => WallTileSpot | null;
  /**
   * The shape of the frame it hangs in on the wall, which the photo view
   * keeps so the frame is the same object all the way there and back.
   */
  tileAspect: (photoId: string) => number | null;
  /** The tiles that are off the wall (their spots show bare). */
  onLiftedChange: (tileKeys: readonly string[]) => void;
  /**
   * The photo view has it: its way in has started, in the same frame, so
   * its hover pop can go now without a frame where neither shows.
   */
  onTaken: () => void;
}

/**
 * `lifting` while the frame comes off the wall, `open` once it's up,
 * `closing` while it's hung back. The backdrop is clear except when `open`.
 */
export type LiftPhase = 'lifting' | 'open' | 'closing';

const PUT_BACK_EASING = 'cubic-bezier(0.4, 0, 0.6, 1)';
/** A frame with no spot on screen fades instead of flying. */
const FADE_MS = 180;
/** The wall's blur behind the open frame (matches --lift-backdrop-blur). */
const BACKDROP_BLUR_PX = 10;

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export function useFramePickUp(input: {
  pickUp: FramePickUp | undefined;
  photoId: string;
  /** An unframed photo off a spaced wall: the same pull in, flat (no swing, rise or lean). */
  flat?: boolean;
  frameElement: HTMLElement | null;
  slideElement: HTMLElement | null;
  renderSize: { width: number; height: number };
  onClose: () => void;
}): {
  phase: LiftPhase;
  close: () => void;
  /**
   * Steps with `stepTo` at once: the next frame comes straight in while a
   * copy of this one flies back to its spot on the wall.
   */
  swipe: (stepTo: () => void) => void;
} {
  const { pickUp, frameElement, slideElement } = input;
  const [phase, setPhase] = useState<LiftPhase>(pickUp ? 'lifting' : 'open');
  const latest = useRef(input);
  latest.current = input;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const entered = useRef(false);
  const timers = useRef<number[]>([]);
  // The open frame's tile, and those of swiped-away copies still flying back.
  const currentKey = useRef<string | null>(null);
  const ghosts = useRef(new Map<HTMLElement, { key: string | null; frame: number }>());
  const claimTimer = useRef<number | null>(null);

  const later = (ms: number, run: () => void): number => {
    const id = window.setTimeout(run, ms);
    timers.current.push(id);
    return id;
  };

  const publishLifted = () => {
    const keys = new Set<string>();
    if (currentKey.current) keys.add(currentKey.current);
    for (const ghost of ghosts.current.values()) if (ghost.key) keys.add(ghost.key);
    latest.current.pickUp?.onLiftedChange([...keys]);
  };
  const setCurrentKey = (key: string | null) => {
    currentKey.current = key;
    publishLifted();
  };

  useEffect(
    () => () => {
      timers.current.forEach((id) => clearTimeout(id));
      if (claimTimer.current != null) clearTimeout(claimTimer.current);
      for (const [ghost, { frame }] of ghosts.current) {
        cancelAnimationFrame(frame);
        ghost.remove();
      }
      ghosts.current.clear();
    },
    [],
  );

  /** The frame's laid-out box: centered in the slide, before any transform. */
  const frameBox = (): LiftRect | null => {
    const slide = latest.current.slideElement;
    if (!slide) return null;
    const r = slide.getBoundingClientRect();
    return centeredBox(
      { x: r.left + r.width / 2, y: r.top + r.height / 2 },
      latest.current.renderSize,
    );
  };

  /**
   * The way in, the hover's lift again: from where it shows (its hover pop,
   * or its tile on a tap), held where the hover took hold (or the tap
   * landed), it's pulled in to the photo view's size and across to the
   * middle, swinging back by its weight and forward into square as the
   * physics plays it (any lean toward the cursor easing out as it comes).
   * Returns when the wall starts to blur.
   */
  const lift = (
    el: HTMLElement,
    spot: { rect: LiftRect; grip: LiftGrip; lean?: { x: number; y: number } } | null,
  ): number => {
    el.getAnimations().forEach((a) => a.cancel());
    const box = frameBox();
    if (!spot || !box) {
      el.animate([{ opacity: 0, offset: 0 }], { duration: FADE_MS });
      return 0;
    }
    // Seen from a few widths of the frame as it started, as on the wall.
    const perspectivePx = LIFT_PERSPECTIVE_WIDTHS * spot.rect.width;
    const startDepth = depthForScale(perspectivePx, spot.rect.width / box.width);
    const from = {
      x: spot.rect.left + spot.rect.width / 2 - (box.left + box.width / 2),
      y: spot.rect.top + spot.rect.height / 2 - (box.top + box.height / 2),
    };
    const flight = simulateLift(box.width, box.height, spot.grip, -startDepth);
    const along = (depth: number) => (startDepth < 0 ? depth / -startDepth : 1);
    el.animate(
      flight.frames.map(({ offset, depth, rise, swing }) => {
        const left = 1 - along(depth);
        const flat = latest.current.flat === true;
        return {
          offset,
          transform: flightPose(
            perspectivePx,
            box,
            spot.grip,
            { x: from.x * left, y: from.y * left },
            startDepth + depth,
            flat ? 0 : swing,
            flat ? 0 : rise,
            flat ? { x: 0, y: 0 } : { x: (spot.lean?.x ?? 0) * left, y: (spot.lean?.y ?? 0) * left },
          ),
        };
      }),
      { duration: flight.durationMs },
    );
    // The wall blurs once it's halfway in.
    const halfway = flight.frames.find((f) => along(f.depth) >= 0.5);
    return flight.durationMs * (halfway?.offset ?? 0.5);
  };

  /**
   * Animates the frame back onto its spot (or fades it); `done` once there.
   * Its spot is the very tile it was lifted from, which shows bare until
   * then, not another copy of the photo.
   */
  const putBack = (done: () => void) => {
    const el = latest.current.frameElement;
    const box = frameBox();
    const key = currentKey.current;
    const spot =
      (key ? wallTileRect(key) : null) ??
      latest.current.pickUp?.locate(latest.current.photoId)?.rect ??
      null;
    if (!el) {
      later(FADE_MS, done);
      return;
    }
    const animation =
      spot && box
        ? el.animate([{ transform: flatFlightTransform(box, spot) }], {
            duration: FRAME_PUT_BACK_MS,
            easing: PUT_BACK_EASING,
            fill: 'forwards',
          })
        : el.animate([{ opacity: 0 }], { duration: FADE_MS, fill: 'forwards' });
    animation.onfinish = done;
  };

  /**
   * A copy of the frame, left where it shows, flies back to its tile
   * (following the tile as the wall glides) and blurs into the blurred
   * wall; the tile shows again once it lands.
   */
  const flyBack = (el: HTMLElement, key: string | null) => {
    const r = el.getBoundingClientRect();
    const start: LiftRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    const ghost = el.cloneNode(true) as HTMLElement;
    ghost.dataset['testid'] = 'focused-photo-ghost';
    Object.assign(ghost.style, {
      position: 'fixed',
      left: `${start.left}px`,
      top: `${start.top}px`,
      width: `${start.width}px`,
      height: `${start.height}px`,
      margin: '0',
      transform: 'none',
      transition: 'none',
      transformOrigin: 'center center',
      pointerEvents: 'none',
    });
    // Under the incoming frame, over the dimmed backdrop.
    const container = el.closest('.yarl__container') ?? document.body;
    container.insertBefore(ghost, container.firstChild);
    let target = key ? wallTileRect(key) : null;
    const startedAt = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - startedAt) / FRAME_PUT_BACK_MS);
      const eased = easeInOut(t);
      target = (key ? wallTileRect(key) : null) ?? target;
      if (target) {
        ghost.style.transform = flatFlightTransform(start, lerpLiftRect(start, target, eased));
      } else {
        ghost.style.opacity = String(1 - eased);
      }
      ghost.style.filter = `blur(${BACKDROP_BLUR_PX * eased}px)`;
      if (t < 1) {
        ghosts.current.set(ghost, { key, frame: requestAnimationFrame(tick) });
        return;
      }
      // Its spot shows again under the landed copy before the copy goes.
      ghosts.current.delete(ghost);
      publishLifted();
      requestAnimationFrame(() => requestAnimationFrame(() => ghost.remove()));
    };
    ghosts.current.set(ghost, { key, frame: requestAnimationFrame(tick) });
  };

  // The way in: off the wall to the middle of the screen, the backdrop
  // darkening behind it.
  useLayoutEffect(() => {
    if (!pickUp || entered.current || !frameElement || !slideElement) return undefined;
    entered.current = true;
    const from = pickUp.from;
    setCurrentKey(from?.tileKey ?? null);
    const offWallMs = lift(frameElement, from);
    pickUp.onTaken();
    // The wall blurs as the frame comes in toward the viewer; two frames
    // at least so the sharp wall paints first.
    let frame = 0;
    const timer = window.setTimeout(() => {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setPhase('open'));
      });
    }, offWallMs);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [pickUp, frameElement, slideElement]);

  const swipe = useCallback((stepTo: () => void) => {
    const el = latest.current.frameElement;
    if (!latest.current.pickUp || phaseRef.current === 'closing' || !el) {
      stepTo();
      return;
    }
    el.getAnimations().forEach((a) => a.finish());
    flyBack(el, currentKey.current);
    currentKey.current = null;
    stepTo();
    // The new photo's spot goes bare once the wall has glided it to the middle.
    if (claimTimer.current != null) clearTimeout(claimTimer.current);
    claimTimer.current = window.setTimeout(() => {
      claimTimer.current = null;
      if (phaseRef.current === 'closing') return;
      const { pickUp: p, photoId } = latest.current;
      setCurrentKey(p?.locate(photoId)?.key ?? null);
    }, FOCUS_GLIDE_MS + 60);
  }, []);

  const close = useCallback(() => {
    if (!latest.current.pickUp) {
      latest.current.onClose();
      return;
    }
    if (phaseRef.current === 'closing') return;
    if (claimTimer.current != null) clearTimeout(claimTimer.current);
    setPhase('closing');
    putBack(() => {
      // Its spot shows again under the landed frame before the view goes.
      setCurrentKey(null);
      requestAnimationFrame(() => requestAnimationFrame(() => latest.current.onClose()));
    });
  }, []);

  return { phase, close, swipe };
}
