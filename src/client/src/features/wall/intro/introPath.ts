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
 * A gallery switch's walk: one arc from exactly the current 2D view (flat)
 * to the new gallery's view (flat), curving back from the wall and in
 * again, the heading turning toward the way it goes and back on one smooth
 * curve. How far it goes isn't known until the new albums have loaded, so
 * the arc is shaped as it goes: until then it curves back along the start
 * of an arc that deepens the longer the walk (from shallow for a quick
 * switch to well back across the hall for a long one), walking on at its
 * deepest, facing down the hall. Once the new gallery is there (`arrive`),
 * the rest of the arc curves in to its view at the depth reached.
 */
export class SwitchWalk {
  private plan: { t0: number; x0: number; v0: number; x1: number; seconds: number; p0: number; depth: number } | null = null;
  /** When the 3D took over from the 2D wall's start: it lifts into 3D from there. */
  private handoff = 0;
  /** How far the new gallery's view is along the wall when it's ready straight away (meters). */
  private readonly quickSpan: number;

  constructor(
    private readonly direction: SwitchDirection,
    /** The view's width at the wall, in meters. */
    private readonly viewWidth: number,
    private readonly tuning: IntroTuning,
  ) {
    this.quickSpan = switchSideOffset(viewWidth, tuning);
  }

  /** The 3D takes over `seconds` in: the lift into 3D starts then. */
  liftFrom(seconds: number): void {
    this.handoff = seconds;
  }

  /** When the lift into 3D is done. */
  get liftedAt(): number {
    return this.handoff + this.tuning.switchLiftSeconds;
  }

  /** The walking pace, in meters a second. */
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
    if (!plan || seconds <= plan.t0) return this.cruise(seconds);
    // Easing from the speed it had to a stop at the new view (a cubic that
    // keeps the speed it starts with, so there's no jolt).
    const T = plan.seconds;
    const s = Math.min(1, (seconds - plan.t0) / T);
    const x = (2 * s ** 3 - 3 * s ** 2 + 1) * plan.x0 + (s ** 3 - 2 * s ** 2 + s) * T * plan.v0 + (3 * s ** 2 - 2 * s ** 3) * plan.x1;
    const v = ((6 * s ** 2 - 6 * s) * plan.x0 + (3 * s ** 2 - 4 * s + 1) * T * plan.v0 + (6 * s - 6 * s ** 2) * plan.x1) / T;
    return { x, v: s >= 1 ? 0 : v };
  }

  /**
   * How far round the arc the visitor is (0 at the old view, ½ at its
   * deepest, 1 at the new view) and how deep the arc is (meters back from
   * the 2D view), `seconds` in.
   */
  arc(seconds: number): { p: number; depth: number } {
    const plan = this.plan;
    const { x } = this.along(seconds);
    if (!plan || seconds <= plan.t0) {
      // Not knowing where it ends: the arc it would be if the new view were
      // about twice as far as it's come (never nearer than a quick
      // switch's), so it reaches the middle of its arc and walks on there.
      const span = Math.hypot(this.quickSpan, 2 * x);
      return { p: span > 0 ? x / span : 0, depth: this.depthFor(span) };
    }
    const share = plan.x1 > plan.x0 ? (x - plan.x0) / (plan.x1 - plan.x0) : 1;
    return { p: plan.p0 + (1 - plan.p0) * Math.min(1, Math.max(0, share)), depth: plan.depth };
  }

  /** The new gallery is there, its view `x1` meters along the wall: curve in to it. */
  arrive(seconds: number, x1: number): void {
    if (this.plan) return;
    const { x: x0, v: v0 } = this.cruise(seconds);
    const { p: p0, depth } = this.arc(seconds);
    const distance = Math.max(0, x1 - x0);
    const pace = this.pace;
    // From a standstill, the quick walk's length; from walking pace, an
    // ease to a stop that never runs past the view.
    const quick = this.tuning.switchQuickSeconds * (1 - Math.min(1, v0 / pace));
    let T = Math.max(0.5, (1.5 * distance) / pace, quick);
    if (v0 > 0) T = Math.min(T, (3 * distance) / v0);
    this.plan = { t0: seconds, x0, v0, x1, seconds: Math.max(0.5, T), p0, depth };
  }

  /** The camera `seconds` in. */
  pose(seconds: number): WalkPose {
    const { tuning } = this;
    const end = endDistance(tuning);
    const lift = easeInOut((seconds - this.handoff) / tuning.switchLiftSeconds);
    const { x, v } = this.along(seconds);
    const { p, depth } = this.arc(seconds);
    const sign = this.direction === 'right' ? 1 : -1;
    const z = end + depth * Math.sin(Math.PI * p);
    // Facing the way they walk, turned round as far as their speed takes
    // them (turning right is a negative yaw); square to the wall until the
    // 3D has lifted off the flat 2D wall, which can't turn.
    const walking = -sign * ((tuning.switchGlanceDegrees * Math.PI) / 180) * Math.min(1, v / this.pace);
    let yaw = walking * lift;
    const plan = this.plan;
    if (plan && seconds > plan.t0) {
      // Arriving: the gaze eases from down the hall onto the new view's
      // middle (its featured photo), square to it at the end.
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

  /**
   * How deep an arc `span` meters long is: as deep as a share of its length
   * that grows from `switchArcShallow` (a quick switch) to `switchArcDeep`
   * (a walk `switchArcDeepAfter` times as long), never further back than
   * `switchArcMaxMeters`.
   */
  private depthFor(span: number): number {
    const { tuning } = this;
    const longer = Math.min(1, Math.max(0, (span / this.quickSpan - 1) / (tuning.switchArcDeepAfter - 1)));
    const share = tuning.switchArcShallow + (tuning.switchArcDeep - tuning.switchArcShallow) * longer;
    return Math.min(tuning.switchArcMaxMeters, share * span);
  }

  /** Walking along the wall at pace (no destination yet), from rest. */
  private cruise(seconds: number): { x: number; v: number } {
    if (seconds <= 0) return { x: 0, v: 0 };
    const ramp = this.tuning.switchRampSeconds;
    const pace = this.pace;
    if (seconds < ramp) {
      const u = seconds / ramp;
      return { x: pace * ramp * (u ** 3 - u ** 4 / 2), v: pace * (3 * u ** 2 - 2 * u ** 3) };
    }
    return { x: (pace * ramp) / 2 + pace * (seconds - ramp), v: pace };
  }
}
