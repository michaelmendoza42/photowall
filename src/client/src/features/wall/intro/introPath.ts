// The walk-in's camera path and when it plays: pure math, kept apart from
// the three.js scene so it can be tested. The visitor starts back from the
// wall looking up at the glass ceiling, tilts down to the wall, then glides
// smoothly up to it, ending exactly on the 2D wall's opening view.

import type { IntroTuning } from './introTuning.js';

export const INTRO_SEEN_STORAGE_KEY = 'photo-wall.intro-seen.v1';

/** The intro plays on a browser's first visit only, and never over a share link or for reduced motion. */
export function shouldPlayIntro(input: { seen: boolean; shareLink: boolean; reducedMotion: boolean }): boolean {
  return !input.seen && !input.shareLink && !input.reducedMotion;
}

export interface IntroPose {
  /** Camera distance from the wall, in meters. */
  distance: number;
  /** How far up the camera looks, in radians (0 level). */
  pitch: number;
  /** 1 until the flattening, easing to 0 at the end: depth, light and the 3D wall scale by it. */
  depth: number;
}

/** Ease in and out: starts from rest, arrives at rest. */
function easeInOut(t: number): number {
  return 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, t)));
}

/** Smooth step from 1 down to 0 between `from` and 1. */
function fadeOut(t: number, from: number): number {
  if (t <= from) return 1;
  if (t >= 1) return 0;
  const u = (t - from) / (1 - from);
  return 1 - u * u * (3 - 2 * u);
}

/** Where the camera ends: the distance at which the screen shows `endViewHeightMeters` of wall. */
export function endDistance(tuning: IntroTuning): number {
  return tuning.endViewHeightMeters / 2 / Math.tan((tuning.fovDegrees * Math.PI) / 360);
}

/** The whole intro's length, in seconds. */
export function introSeconds(tuning: IntroTuning): number {
  return tuning.lookUpSeconds + tuning.tiltSeconds + tuning.walkSeconds;
}

/** The camera `seconds` into the intro. At the end it's exactly the 2D wall's opening view. */
export function introPose(seconds: number, tuning: IntroTuning): IntroPose {
  const end = endDistance(tuning);
  const start = end * tuning.startDistanceFactor;
  const tilted = (seconds - tuning.lookUpSeconds) / tuning.tiltSeconds;
  const walk = Math.min(1, Math.max(0, (seconds - tuning.lookUpSeconds - tuning.tiltSeconds) / tuning.walkSeconds));
  return {
    distance: start + (end - start) * easeInOut(walk),
    pitch: ((tuning.lookUpDegrees * Math.PI) / 180) * (1 - easeInOut(tilted)),
    depth: fadeOut(walk, 1 - tuning.flattenShare),
  };
}

/** Which way a gallery switch walks along the wall. */
export type SwitchDirection = 'left' | 'right';

export const SWITCH_DIRECTIONS: readonly SwitchDirection[] = ['left', 'right'];

/** Where the camera is and which way it looks, in the scene's meters and radians. */
export interface WalkPose {
  x: number;
  z: number;
  /** Turned left of facing the first wall (which faces +z). */
  yaw: number;
  pitch: number;
  depth: number;
}

/**
 * How far along the wall the next gallery's view is from this one's when
 * it's ready before the walk begins, for a view `viewWidth` meters wide:
 * the column between them stands `switchColumnScreens` view widths from
 * each view's middle, and the two are at least `switchMinSideMeters` apart.
 */
export function switchSideOffset(viewWidth: number, tuning: IntroTuning): number {
  return Math.max(2 * tuning.switchColumnScreens * viewWidth, tuning.switchMinSideMeters);
}

/**
 * A gallery switch's walk: one shallow arc from exactly the current 2D view
 * (flat) to the new gallery's view (flat), back from the wall and in again,
 * the heading turning toward the way it goes and back on one smooth curve.
 * It stands still on the current view until the new gallery is there and
 * its photos are in (`arrive`); then it walks, from rest, lifting into 3D
 * as it starts to move.
 */
export class SwitchWalk {
  private plan: { t0: number; x1: number; seconds: number; depth: number } | null = null;

  constructor(
    private readonly direction: SwitchDirection,
    /** The view's width at the wall, in meters. */
    private readonly viewWidth: number,
    private readonly tuning: IntroTuning,
  ) {}

  /** When the lift into 3D is done (infinite while it stands still). */
  get liftedAt(): number {
    return this.plan ? this.plan.t0 + this.tuning.switchLiftSeconds : Number.POSITIVE_INFINITY;
  }

  /** The walking pace the heading turns with, in meters a second. */
  get pace(): number {
    return this.tuning.switchWalkScreensPerSecond * this.viewWidth;
  }

  /** When the switch ends on the new gallery's 2D view, or null until it's there. */
  get arrivesAt(): number | null {
    return this.plan ? this.plan.t0 + this.plan.seconds : null;
  }

  /** When the switch ends on the new gallery's 2D view (infinite until it's there). */
  get endsAt(): number {
    return this.arrivesAt ?? Number.POSITIVE_INFINITY;
  }

  /** How far along the wall (meters) and how fast (meters a second) the visitor is `seconds` in. */
  along(seconds: number): { x: number; v: number } {
    const plan = this.plan;
    if (!plan || seconds <= plan.t0) return { x: 0, v: 0 };
    // From rest to rest at the new view, easing in and out.
    const T = plan.seconds;
    const s = Math.min(1, (seconds - plan.t0) / T);
    return { x: (3 * s ** 2 - 2 * s ** 3) * plan.x1, v: s >= 1 ? 0 : ((6 * s - 6 * s ** 2) * plan.x1) / T };
  }

  /**
   * How far round the arc the visitor is (0 at the old view, ½ at its
   * deepest, 1 at the new view) and how deep the arc is (meters back from
   * the 2D view), `seconds` in.
   */
  arc(seconds: number): { p: number; depth: number } {
    const plan = this.plan;
    if (!plan) return { p: 0, depth: 0 };
    return { p: plan.x1 > 0 ? this.along(seconds).x / plan.x1 : 1, depth: plan.depth };
  }

  /** The new gallery is there, its view `x1` meters along the wall, and its photos are in: walk to it. */
  arrive(seconds: number, x1: number): void {
    if (this.plan) return;
    const distance = Math.max(0, x1);
    // The quick walk's length, longer only if the view is much further off than usual.
    const T = Math.max(0.5, (1.5 * distance) / this.pace, this.tuning.switchQuickSeconds);
    this.plan = {
      t0: seconds,
      x1: distance,
      seconds: T,
      depth: Math.min(this.tuning.switchArcMaxMeters, this.tuning.switchArcDepth * distance),
    };
  }

  /** The camera `seconds` in. */
  pose(seconds: number): WalkPose {
    const { tuning } = this;
    const end = endDistance(tuning);
    const plan = this.plan;
    const lift = plan ? easeInOut((seconds - plan.t0) / tuning.switchLiftSeconds) : 0;
    const { x, v } = this.along(seconds);
    const { p, depth } = this.arc(seconds);
    const sign = this.direction === 'right' ? 1 : -1;
    const z = end + depth * Math.sin(Math.PI * p);
    // Facing the way they walk, turned round as far as their speed takes
    // them (turning right is a negative yaw), as they lift off the wall...
    let yaw = -sign * ((tuning.switchGlanceDegrees * Math.PI) / 180) * Math.min(1, v / this.pace) * lift;
    if (plan && seconds > plan.t0) {
      // ...and easing onto the new view's middle (its featured photo),
      // square to it at the end.
      const toView = Math.atan2(-sign * (plan.x1 - x), z);
      yaw += (toView - yaw) * easeInOut((seconds - plan.t0) / plan.seconds);
    }
    return {
      x: sign * x,
      z,
      yaw,
      pitch: 0,
      depth: Math.min(lift, fadeOut(p, 1 - tuning.flattenShare)),
    };
  }
}
