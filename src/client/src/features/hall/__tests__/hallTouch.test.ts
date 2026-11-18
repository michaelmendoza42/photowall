import { describe, expect, it } from 'vitest';
import {
  MAX_PITCH,
  PINCH_METERS_PER_PX,
  easeDolly,
  pinchDolly,
  radiansPerPixel,
  touchLook,
} from '../hallTouch.js';

describe('touchLook', () => {
  it('keeps what is under the finger under it: drag right turns left, drag down tilts up', () => {
    const view = touchLook({ yaw: 0, pitch: 0 }, 100, 50, 0.01);
    expect(view.yaw).toBeCloseTo(1, 9);
    expect(view.pitch).toBeCloseTo(0.5, 9);
  });

  it("never tips the view past straight up or down", () => {
    expect(touchLook({ yaw: 0, pitch: 0 }, 0, 10_000, 0.01).pitch).toBe(MAX_PITCH);
    expect(touchLook({ yaw: 0, pitch: 0 }, 0, -10_000, 0.01).pitch).toBe(-MAX_PITCH);
  });

  it('turns a full screen height of drag into the field of view', () => {
    expect(radiansPerPixel(70, 700) * 700).toBeCloseTo((70 * Math.PI) / 180, 9);
  });
});

describe('pinch dolly', () => {
  it('walks forward when fingers spread and back when they pinch', () => {
    expect(pinchDolly(100, 300)).toBeCloseTo(200 * PINCH_METERS_PER_PX, 9);
    expect(pinchDolly(300, 100)).toBeLessThan(0);
  });

  it('eases a pinch out over a few frames, walking all of it', () => {
    let pending = 5;
    let walked = 0;
    let frames = 0;
    while (pending !== 0 && frames < 600) {
      const eased = easeDolly(pending, 1 / 60);
      walked += eased.step;
      pending = eased.pending;
      frames += 1;
    }
    expect(walked).toBeCloseTo(5, 3);
    expect(frames).toBeGreaterThan(10);
    expect(frames).toBeLessThan(120);
  });
});
