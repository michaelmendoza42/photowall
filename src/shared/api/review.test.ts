import { describe, expect, it } from 'vitest';
import { measuredFlags, reviewState } from './review.js';

describe('review flags', () => {
  it('flags clearly visible faces, not small or doubtful ones', () => {
    expect(measuredFlags({ faces: [{ h: 0.08, score: 0.9 }], tilt: null })).toEqual(['faces']);
    expect(measuredFlags({ faces: [{ h: 0.03, score: 0.95 }], tilt: null })).toEqual([]);
    expect(measuredFlags({ faces: [{ h: 0.2, score: 0.65 }], tilt: null })).toEqual([]);
  });

  it('flags a crooked photo by its roll', () => {
    expect(measuredFlags({ faces: [], tilt: { rotate: -2, vertical: 0, horizontal: 0 } })).toEqual(['tilt']);
    expect(measuredFlags({ faces: [], tilt: { rotate: 0.8, vertical: 6, horizontal: 0 } })).toEqual([]);
  });

  it('queues auto flags until processed, and hand flags regardless', () => {
    const measures = { faces: [{ h: 0.1, score: 0.9 }], tilt: null };
    expect(reviewState({ measures, manual: false, processed: false }).queued).toBe(true);
    expect(reviewState({ measures, manual: false, processed: true }).queued).toBe(false);
    expect(reviewState({ measures: undefined, manual: true, processed: true })).toMatchObject({
      flags: ['manual'],
      queued: true,
    });
  });
});
