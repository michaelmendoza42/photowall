import { describe, expect, it } from 'vitest';
import {
  endDistance,
  introPose,
  introSeconds,
  shouldPlayIntro,
  switchSideOffset,
  SwitchWalk,
  switchStepBackZoom,
  type SwitchDirection,
} from '../introPath.js';
import { INTRO_TUNING } from '../introTuning.js';

describe('shouldPlayIntro', () => {
  it('plays on the first visit only, never over a share link or for reduced motion', () => {
    expect(shouldPlayIntro({ seen: false, shareLink: false, reducedMotion: false })).toBe(true);
    expect(shouldPlayIntro({ seen: true, shareLink: false, reducedMotion: false })).toBe(false);
    expect(shouldPlayIntro({ seen: false, shareLink: true, reducedMotion: false })).toBe(false);
    expect(shouldPlayIntro({ seen: false, shareLink: false, reducedMotion: true })).toBe(false);
  });
});

describe('introPose', () => {
  const T = INTRO_TUNING;
  const total = introSeconds(T);
  const tiltEnd = T.lookUpSeconds + T.tiltSeconds;

  it('starts back from the wall looking up at the ceiling, still and in full 3D', () => {
    const start = introPose(0, T);
    expect(start.pitch).toBeCloseTo((T.lookUpDegrees * Math.PI) / 180, 9);
    expect(start.distance).toBeCloseTo(endDistance(T) * T.startDistanceFactor, 9);
    expect(start.depth).toBe(1);
  });

  it('starts with the wall filling at least the bottom half of the screen, the ceiling above it', () => {
    const start = introPose(0, T);
    // The cornice is at or above the middle of the view, and the view looks above level.
    const toCornice = Math.atan2(T.wallAboveEyeMeters, start.distance);
    expect(toCornice).toBeGreaterThanOrEqual(start.pitch);
    expect(start.pitch).toBeGreaterThan(0);
    // The top of the screen reaches past the cornice: the ceiling shows.
    expect(start.pitch + (T.fovDegrees * Math.PI) / 360).toBeGreaterThan(toCornice);
  });

  it('tilts down to the wall before walking, without moving', () => {
    const mid = introPose(T.lookUpSeconds + T.tiltSeconds / 2, T);
    expect(mid.pitch).toBeGreaterThan(0);
    expect(mid.pitch).toBeLessThan((T.lookUpDegrees * Math.PI) / 180);
    expect(mid.distance).toBeCloseTo(introPose(0, T).distance, 9);
    expect(introPose(tiltEnd, T).pitch).toBeCloseTo(0, 9);
  });

  it('ends exactly on the opening view: level, at the end distance, flat', () => {
    const end = introPose(total, T);
    expect(end.distance).toBeCloseTo(endDistance(T), 9);
    expect(end.pitch).toBeCloseTo(0, 9);
    expect(end.depth).toBe(0);
  });

  it('glides smoothly toward the wall: never back, never faster in bursts', () => {
    let previous = Number.POSITIVE_INFINITY;
    let previousStep = 0;
    let speedingUp = true;
    let turns = 0;
    for (let i = 0; i <= 400; i += 1) {
      const t = tiltEnd + (i / 400) * T.walkSeconds;
      const distance = introPose(t, T).distance;
      expect(distance).toBeLessThanOrEqual(previous + 1e-12);
      const step = previous === Number.POSITIVE_INFINITY ? 0 : previous - distance;
      // One smooth speed-up then slow-down: the speed turns over only once.
      if (i > 1 && (step > previousStep) !== speedingUp) {
        turns += 1;
        speedingUp = !speedingUp;
      }
      previousStep = step;
      previous = distance;
    }
    expect(turns).toBeLessThanOrEqual(1);
  });
  it('keeps full depth until the flattening near the end of the walk', () => {
    const flatFrom = tiltEnd + T.walkSeconds * (1 - T.flattenShare);
    expect(introPose(flatFrom - 0.01, T).depth).toBe(1);
    const mid = introPose(flatFrom + (T.walkSeconds * T.flattenShare) / 2, T).depth;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });

  it('shows the tuned amount of wall on screen at the end', () => {
    const fov = (T.fovDegrees * Math.PI) / 180;
    expect(2 * endDistance(T) * Math.tan(fov / 2)).toBeCloseTo(T.endViewHeightMeters, 9);
  });
});

describe('SwitchWalk', () => {
  const T = INTRO_TUNING;
  const W = 6.4;
  const end = endDistance(T);
  const offset = switchSideOffset(W, T);
  const directions: SwitchDirection[] = ['left', 'right'];

  it('starts exactly on the current 2D view, flat', () => {
    for (const direction of directions) {
      const start = new SwitchWalk(direction, W, T).pose(0);
      expect(Math.abs(start.x)).toBe(0);
      expect(Math.abs(start.yaw)).toBe(0);
      expect(start.pitch).toBe(0);
      expect(start.depth).toBe(0);
      expect(start.z).toBeCloseTo(end, 9);
    }
  });

  it('keeps walking along the wall, facing down the hall, until the new gallery is there', () => {
    const walk = new SwitchWalk('right', W, T);
    expect(walk.endsAt).toBe(Number.POSITIVE_INFINITY);
    const later = walk.pose(20);
    expect(later.x).toBeGreaterThan(walk.pace * 15);
    expect(later.z).toBeCloseTo(T.switchBackMeters, 9);
    expect(later.depth).toBe(1);
    expect((-later.yaw * 180) / Math.PI).toBeCloseTo(T.switchGlanceDegrees, 6);
    expect(new SwitchWalk('left', W, T).pose(20).yaw).toBeGreaterThan(0);
  });

  it('ready straight away, takes the walk it always took: about 4.5 seconds to the view a column away', () => {
    for (const direction of directions) {
      const walk = new SwitchWalk(direction, W, T);
      walk.arrive(0.2, offset);
      expect(walk.endsAt).toBeGreaterThan(4);
      expect(walk.endsAt).toBeLessThan(5);
      const done = walk.pose(walk.endsAt);
      expect(done.x).toBeCloseTo((direction === 'right' ? 1 : -1) * offset, 9);
      expect(done.z).toBeCloseTo(end, 9);
      expect(done.yaw).toBeCloseTo(0, 9);
      expect(done.depth).toBe(0);
    }
  });

  it('when the new gallery is late, eases from walking pace to a stop at it, never past it', () => {
    const walk = new SwitchWalk('right', W, T);
    const late = 5;
    const at = walk.along(late);
    const target = at.x + offset;
    walk.arrive(late, target);
    let previous = walk.along(late).x;
    for (let t = late; t <= walk.arrivesAt!; t += 0.01) {
      const { x } = walk.along(t);
      expect(x).toBeGreaterThanOrEqual(previous - 1e-9);
      expect(x).toBeLessThanOrEqual(target + 1e-9);
      previous = x;
    }
    expect(walk.along(walk.arrivesAt!).x).toBeCloseTo(target, 9);
    expect(walk.pose(walk.endsAt).depth).toBe(0);
  });

  it('steps back on the 2D wall by zooming out exactly as far as the 3D steps back, so either can take over', () => {
    const walk = new SwitchWalk('right', W, T);
    for (let t = 0; t <= T.switchBackSeconds; t += 0.05) {
      // A flat wall seen from z meters looks like the 2D wall zoomed by end / z.
      expect(switchStepBackZoom(t, T) * walk.pose(t).z).toBeCloseTo(end, 9);
    }
    expect(switchStepBackZoom(0, T)).toBe(1);
  });

  it('lifts into 3D from when it takes over from the 2D wall, flat until then', () => {
    const walk = new SwitchWalk('right', W, T);
    walk.liftFrom(0.6);
    expect(walk.pose(0.6).depth).toBe(0);
    expect(walk.pose(0.6 + T.switchLiftSeconds).depth).toBe(1);
    expect(walk.liftedAt).toBeCloseTo(0.6 + T.switchLiftSeconds, 9);
  });

  it('moves continuously, with no jumps in place, speed or heading', () => {
    for (const readyAt of [0.2, 1.3, 4]) {
      const walk = new SwitchWalk('right', W, T);
      let previous = walk.pose(0);
      let previousV = 0;
      for (let t = 0.001; t <= 12; t += 0.001) {
        if (walk.arrivesAt === null && t >= readyAt) walk.arrive(t, walk.along(t).x + offset);
        if (t > walk.endsAt) break;
        const pose = walk.pose(t);
        const { v } = walk.along(t);
        expect(Math.hypot(pose.x - previous.x, pose.z - previous.z)).toBeLessThan(0.05);
        expect(Math.abs(v - previousV)).toBeLessThan(0.1);
        expect(Math.abs(pose.yaw - previous.yaw)).toBeLessThan(0.01);
        previous = pose;
        previousV = v;
      }
    }
  });
});

describe('switchSideOffset', () => {
  it('puts the column a screen and a half from each view\'s middle, the views at least the minimum apart', () => {
    expect(switchSideOffset(6.4, INTRO_TUNING)).toBeCloseTo(2 * 1.5 * 6.4, 9);
    expect(switchSideOffset(1, INTRO_TUNING)).toBeCloseTo(INTRO_TUNING.switchMinSideMeters, 9);
  });
});
