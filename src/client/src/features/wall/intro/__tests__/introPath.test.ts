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
  /** A walk whose new gallery is there `readyAt` seconds in, a column-and-a-bit ahead. */
  const walkReadyAt = (readyAt: number, direction: SwitchDirection = 'right') => {
    const walk = new SwitchWalk(direction, W, T);
    walk.arrive(readyAt, Math.max(quick, walk.along(readyAt).x + quick));
    return walk;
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

  it('ready straight away, takes about 4.5 seconds along a shallow arc and ends exactly on the new 2D view', () => {
    for (const direction of directions) {
      const walk = walkReadyAt(0.05, direction);
      expect(walk.endsAt).toBeGreaterThan(4);
      expect(walk.endsAt).toBeLessThan(5);
      const done = walk.pose(walk.endsAt);
      expect(done.x).toBeCloseTo((direction === 'right' ? 1 : -1) * quick, 2);
      expect(done.z).toBeCloseTo(end, 6);
      expect(done.yaw).toBeCloseTo(0, 6);
      expect(done.depth).toBe(0);
      // Shallow: its deepest is about a seventh of its length back.
      let deepest = 0;
      for (let t = 0; t <= walk.endsAt; t += 0.01) deepest = Math.max(deepest, walk.pose(t).z - end);
      expect(deepest / quick).toBeGreaterThan(0.1);
      expect(deepest / quick).toBeLessThan(0.18);
    }
  });

  it('curves deeper the longer the new albums take, never further back than the hall allows', () => {
    const deepest = (walk: SwitchWalk) => {
      let most = 0;
      for (let t = 0; t <= walk.endsAt; t += 0.01) most = Math.max(most, walk.pose(t).z - end);
      return most;
    };
    const depths = [0.05, 1.5, 3, 6].map((readyAt) => deepest(walkReadyAt(readyAt)));
    for (let i = 1; i < depths.length; i += 1) expect(depths[i]!).toBeGreaterThanOrEqual(depths[i - 1]! - 1e-3);
    expect(depths[2]!).toBeGreaterThan(depths[0]! * 1.8);
    expect(Math.max(...depths)).toBeLessThanOrEqual(T.switchArcMaxMeters + 1e-9);
  });

  it('while the new albums load, walks on at the middle of its arc, facing down the hall', () => {
    const walk = new SwitchWalk('right', W, T);
    const later = walk.pose(10);
    expect(walk.endsAt).toBe(Number.POSITIVE_INFINITY);
    expect(walk.arc(10).p).toBeGreaterThan(0.45);
    expect((-later.yaw * 180) / Math.PI).toBeGreaterThan(T.switchGlanceDegrees * 0.95);
    expect(later.depth).toBe(1);
    expect(new SwitchWalk('left', W, T).pose(10).yaw).toBeGreaterThan(0);
  });

  it('never runs past the new view, whenever it gets there', () => {
    for (const readyAt of [0.05, 1, 2.5, 5]) {
      const walk = walkReadyAt(readyAt);
      const target = walk.along(walk.endsAt).x;
      let previous = 0;
      for (let t = 0; t <= walk.endsAt; t += 0.01) {
        const { x } = walk.along(t);
        expect(x).toBeGreaterThanOrEqual(previous - 1e-9);
        expect(x).toBeLessThanOrEqual(target + 1e-9);
        previous = x;
      }
    }
  });

  it('once locked onto the new view, settles in within a beat instead of lingering', () => {
    // Locked on: within 3% of the view's width along the wall, and of its
    // distance from it. A beat: 0.35 s.
    const lock = 0.03;
    const beat = 0.35;
    for (const readyAt of [0.05, 1, 2.5, 5]) {
      const walk = walkReadyAt(readyAt);
      const done = walk.pose(walk.endsAt);
      // The last moment it wasn't yet locked on (close along the wall and in depth).
      let lockedAt = walk.endsAt;
      for (let t = walk.endsAt; t >= 0; t -= 0.005) {
        const pose = walk.pose(t);
        if (Math.abs(pose.x - done.x) > lock * W || pose.z - end > lock * end) break;
        lockedAt = t;
      }
      expect(walk.endsAt - lockedAt).toBeLessThanOrEqual(beat);
    }
  });

  it('lifts into 3D from when it takes over from the 2D wall, flat until then', () => {
    const walk = new SwitchWalk('right', W, T);
    walk.liftFrom(0.6);
    expect(walk.pose(0.6).depth).toBe(0);
    expect(walk.pose(0.6 + T.switchLiftSeconds).depth).toBe(1);
    expect(walk.liftedAt).toBeCloseTo(0.6 + T.switchLiftSeconds, 9);
  });

  it('moves and turns continuously, with no jumps in place, speed or heading', () => {
    for (const readyAt of [0.05, 0.7, 1.3, 4]) {
      const walk = walkReadyAt(readyAt);
      let previous = walk.pose(0);
      let previousV = 0;
      for (let t = 0.001; t <= walk.endsAt; t += 0.001) {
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
