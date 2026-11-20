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

/** The camera's distance from the wall `seconds` into a switch's step back. */
function steppingBack(seconds: number, tuning: IntroTuning): number {
  const end = endDistance(tuning);
  const back = Math.max(end, tuning.switchBackMeters);
  return end + (back - end) * easeInOut(seconds / tuning.switchBackSeconds);
}

/**
 * The 2D wall's zoom (relative to where it was) that shows exactly what the
 * flat wall looks like `seconds` into a switch's step back: on a flat wall
 * facing the camera, stepping back is zooming out about the middle. So a
 * switch starts stepping back on the 2D wall the moment it's picked, and
 * the 3D takes over from there whenever it's ready.
 */
export function switchStepBackZoom(seconds: number, tuning: IntroTuning): number {
  return endDistance(tuning) / steppingBack(seconds, tuning);
}

/**
 * A gallery switch's walk: from exactly the current 2D view (flat), it
 * lifts into 3D and steps back, then walks along the wall at a steady pace,
 * facing down the hall, for as long as the new gallery takes to load. Once
 * it's there (`arrive`), the walk eases to a stop at the new gallery's view
 * and walks up to it, ending exactly on its 2D view (flat).
 */
export class SwitchWalk {
  private plan: { t0: number; x0: number; v0: number; x1: number; seconds: number } | null = null;
  /** When the 3D took over from the 2D wall's step back: it lifts into 3D from there. */
  private handoff = 0;

  constructor(
    private readonly direction: SwitchDirection,
    /** The view's width at the wall, in meters. */
    private readonly viewWidth: number,
    private readonly tuning: IntroTuning,
  ) {}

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

  /** When the visitor stops in front of the new gallery, or null until it's there. */
  get arrivesAt(): number | null {
    return this.plan ? this.plan.t0 + this.plan.seconds : null;
  }

  /** When the switch ends on the new gallery's 2D view (infinite until it's there). */
  get endsAt(): number {
    const arrives = this.arrivesAt;
    return arrives === null ? Number.POSITIVE_INFINITY : arrives + this.tuning.switchApproachSeconds;
  }

  /** How far along the wall (meters) and how fast (meters a second) the visitor is `seconds` in. */
  along(seconds: number): { x: number; v: number } {
    const plan = this.plan;
    if (!plan || seconds <= plan.t0) return this.cruise(seconds);
    // Easing from the walking pace to a stop at the new view (a cubic that
    // keeps the speed it starts with, so the slow-down has no jolt).
    const T = plan.seconds;
    const s = Math.min(1, (seconds - plan.t0) / T);
    const x = (2 * s ** 3 - 3 * s ** 2 + 1) * plan.x0 + (s ** 3 - 2 * s ** 2 + s) * T * plan.v0 + (3 * s ** 2 - 2 * s ** 3) * plan.x1;
    const v = ((6 * s ** 2 - 6 * s) * plan.x0 + (3 * s ** 2 - 4 * s + 1) * T * plan.v0 + (6 * s - 6 * s ** 2) * plan.x1) / T;
    return { x, v: s >= 1 ? 0 : v };
  }

  /** The new gallery is there, its view `x1` meters along the wall: ease to a stop there. */
  arrive(seconds: number, x1: number): void {
    if (this.plan) return;
    const t0 = Math.max(seconds, this.tuning.switchBackSeconds);
    const { x: x0, v: v0 } = this.cruise(t0);
    const distance = Math.max(0, x1 - x0);
    // About two thirds of the walking pace on average from a standstill;
    // from walking pace, a slow-down that never runs past the view.
    this.plan = { t0, x0, v0, x1, seconds: Math.max(0.5, (1.5 * distance) / this.pace) };
  }

  /** The camera `seconds` in. */
  pose(seconds: number): WalkPose {
    const { tuning } = this;
    const end = endDistance(tuning);
    const back = Math.max(end, tuning.switchBackMeters);
    const lift = easeInOut((seconds - this.handoff) / tuning.switchLiftSeconds);
    const arrives = this.arrivesAt;
    const approachTime = arrives === null ? -1 : (seconds - arrives) / tuning.switchApproachSeconds;
    const depth = Math.min(lift, fadeOut(Math.min(1, Math.max(0, approachTime)), 1 - tuning.flattenShare * 1.6));
    const z = approachTime > 0 ? back + (end - back) * easeInOut(approachTime) : steppingBack(seconds, tuning);
    const { x, v } = this.along(seconds);
    const sign = this.direction === 'right' ? 1 : -1;
    // Facing down the hall the way they walk, as far as they're walking at
    // pace (turning right is a negative yaw); back to the wall as they stop.
    const facing = Math.min(1, v / this.pace);
    return {
      x: sign * x,
      z,
      yaw: -sign * ((tuning.switchGlanceDegrees * Math.PI) / 180) * facing,
      pitch: 0,
      depth,
    };
  }

  /** Walking along the wall at pace (no destination yet): starting from rest after stepping back. */
  private cruise(seconds: number): { x: number; v: number } {
    const walking = seconds - this.tuning.switchBackSeconds;
    if (walking <= 0) return { x: 0, v: 0 };
    const ramp = this.tuning.switchRampSeconds;
    const pace = this.pace;
    if (walking < ramp) {
      const u = walking / ramp;
      return { x: pace * ramp * (u ** 3 - u ** 4 / 2), v: pace * (3 * u ** 2 - 2 * u ** 3) };
    }
    return { x: (pace * ramp) / 2 + pace * (walking - ramp), v: pace };
  }
}
