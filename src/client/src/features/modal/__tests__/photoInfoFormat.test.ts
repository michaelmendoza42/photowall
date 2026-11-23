import { describe, expect, it } from 'vitest';
import { formatExposure, formatFileSize, formatTakenAt, mapsUrl } from '../photoInfoFormat.js';

describe('photo details formatting', () => {
  it("shows the camera's own clock, never shifted to the viewer's zone", () => {
    expect(formatTakenAt('2023-02-18T15:04:22+08:00')).toBe('Sat, Feb 18, 2023 · 3:04 PM');
    expect(formatTakenAt('2022-05-01T00:07:00')).toBe('Sun, May 1, 2022 · 12:07 AM');
    expect(formatTakenAt('2022-05-01T12:30:00')).toBe('Sun, May 1, 2022 · 12:30 PM');
    expect(formatTakenAt('garbage')).toBeNull();
  });

  it('writes exposure the way photographers read it', () => {
    expect(
      formatExposure({ exposureTime: 1 / 120, aperture: 1.5, iso: 64, focalLength: 5.7, focal35: 26 }),
    ).toBe('1/120 s · ƒ/1.5 · ISO 64 · 26 mm');
    expect(
      formatExposure({ exposureTime: 2, aperture: 8, iso: null, focalLength: 35, focal35: null }),
    ).toBe('2 s · ƒ/8 · 35 mm');
    expect(
      formatExposure({ exposureTime: null, aperture: null, iso: null, focalLength: null, focal35: null }),
    ).toBeNull();
  });

  it('sizes files and links a location to maps', () => {
    expect(formatFileSize(3_250_000)).toBe('3.1 MB');
    expect(formatFileSize(420_000)).toBe('410 KB');
    expect(mapsUrl(40.78306, -73.95889)).toBe(
      'https://www.google.com/maps/search/?api=1&query=40.783060,-73.958890',
    );
  });
});
