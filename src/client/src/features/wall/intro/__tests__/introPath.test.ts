import { describe, expect, it } from 'vitest';
import {
  endDistance,
  introPose,
  introSeconds,
  shouldPlayIntro,
  switchSideOffset,
  SwitchWalk,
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
  const quick = switchSideOffset(W, T);
  const directions: SwitchDirection[] = ['left', 'right'];
  /** A walk that stood still until `readyAt` seconds in, then walks to a gallery `x1` meters along. */
  const walkFrom = (readyAt: number, direction: SwitchDirection = 'right', x1 = quick) => {
    const walk = new SwitchWalk(direction, W, T);
    walk.arrive(readyAt, x1);
    return walk;
  };
  const deepest = (walk: SwitchWalk) => {
    let most = 0;
    for (let t = 0; t <= walk.endsAt; t += 0.01) most = Math.max(most, walk.pose(t).z - end);
    return most;
  };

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

  it('stands still, flat on the view, until the new gallery is there', () => {
    const walk = new SwitchWalk('right', W, T);
    expect(walk.endsAt).toBe(Number.POSITIVE_INFINITY);
    expect(walk.liftedAt).toBe(Number.POSITIVE_INFINITY);
    for (const t of [0.5, 2, 10]) expect(walk.pose(t)).toEqual(walk.pose(0));
    // Once it's there, it still stands still up to that moment.
    walk.arrive(2, quick);
    expect(walk.pose(1.9)).toEqual(walk.pose(0));
    expect(walk.pose(2)).toEqual(walk.pose(0));
  });

  it('then takes about 4.5 seconds along a shallow arc and ends exactly on the new 2D view', () => {
    for (const direction of directions) {
      const walk = walkFrom(1.2, direction);
      expect(walk.endsAt - 1.2).toBeGreaterThan(4);
      expect(walk.endsAt - 1.2).toBeLessThan(5);
      const done = walk.pose(walk.endsAt);
      expect(done.x).toBeCloseTo((direction === 'right' ? 1 : -1) * quick, 9);
      expect(done.z).toBeCloseTo(end, 6);
      expect(done.yaw).toBeCloseTo(0, 6);
      expect(done.depth).toBe(0);
      // Shallow: its deepest is about a seventh of its length back.
      expect(deepest(walk) / quick).toBeGreaterThan(0.1);
      expect(deepest(walk) / quick).toBeLessThan(0.18);
    }
  });

  it('never swings further back than the hall allows', () => {
    expect(deepest(walkFrom(0, 'right', 200))).toBeLessThanOrEqual(T.switchArcMaxMeters + 1e-9);
  });

  it('lifts into 3D as it starts to move', () => {
    const walk = walkFrom(0.6);
    expect(walk.pose(0.6).depth).toBe(0);
    expect(walk.pose(0.6 + T.switchLiftSeconds).depth).toBe(1);
    expect(walk.liftedAt).toBeCloseTo(0.6 + T.switchLiftSeconds, 9);
  });

  it('faces down the hall the way it walks, turned well round at its fastest', () => {
    for (const direction of directions) {
      const walk = walkFrom(0, direction);
      // Turning right is a negative yaw.
      const sign = direction === 'right' ? 1 : -1;
      let most = 0;
      for (let t = 0; t <= walk.endsAt; t += 0.01) most = Math.max(most, -sign * walk.pose(t).yaw);
      expect((most * 180) / Math.PI).toBeGreaterThan(30);
      expect((most * 180) / Math.PI).toBeLessThan(T.switchGlanceDegrees);
    }
  });

  it('never runs past the new view', () => {
    const walk = walkFrom(0.3);
    let previous = 0;
    for (let t = 0; t <= walk.endsAt; t += 0.01) {
      const { x } = walk.along(t);
      expect(x).toBeGreaterThanOrEqual(previous - 1e-9);
      expect(x).toBeLessThanOrEqual(quick + 1e-9);
      previous = x;
    }
  });

  it('once locked onto the new view, settles in within a beat instead of lingering', () => {
    // Locked on: within 3% of the view's width along the wall, and of its
    // distance from it. A beat: 0.35 s.
    const lock = 0.03;
    const beat = 0.35;
    const walk = walkFrom(0.3);
    const done = walk.pose(walk.endsAt);
    // The last moment it wasn't yet locked on (close along the wall and in depth).
    let lockedAt = walk.endsAt;
    for (let t = walk.endsAt; t >= 0; t -= 0.005) {
      const pose = walk.pose(t);
      if (Math.abs(pose.x - done.x) > lock * W || pose.z - end > lock * end) break;
      lockedAt = t;
    }
    expect(walk.endsAt - lockedAt).toBeLessThanOrEqual(beat);
  });

  it('moves and turns continuously, with no jumps in place, speed or heading', () => {
    for (const direction of directions) {
      const walk = walkFrom(0.7, direction);
      let previous = walk.pose(0);
      let previousV = 0;
      for (let t = 0.001; t <= walk.endsAt + 0.1; t += 0.001) {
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
