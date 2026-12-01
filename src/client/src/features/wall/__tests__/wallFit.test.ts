import { describe, expect, it } from 'vitest';
import type { PhotoQueryRecord } from '../../../../../shared/api/photos.js';
import { fitScale, openingZoom, REFERENCE_FEATURED_BOX, scaleWallLayout } from '../useRadialWallLayout.js';
import { buildWallLayout } from '../../layout/wallLayout.js';
import { REFERENCE_VIEWPORT, REFERENCE_WORLD_WIDTH } from '../../layout/worldWidth.js';
import { FEATURED_VIEWPORT_SHARE, FEATURED_VIEWPORT_SHARE_ACROSS } from '../../layout/featuredGeometry.js';
import { clampZoom, DEFAULT_WALL_ZOOM, MAX_WALL_ZOOM, MIN_WALL_ZOOM, zoomFloor } from '../../../lib/zoomInput.js';

function photo(index: number, width: number, height: number): PhotoQueryRecord {
  return {
    id: `p${index}`,
    relativePath: `2024/album/${index}.jpg`,
    directoryPath: '2024/album',
    filename: `${index}.jpg`,
    width,
    height,
    aspectRatio: width / height,
    fileSize: 1,
    mtimeMs: 0,
    year: 2024,
    yearSource: 'top-level',
  };
}

const photos = Array.from({ length: 120 }, (_, index) =>
  index % 3 === 0 ? photo(index, 4000, 6000) : photo(index, 6000, 4000),
);
const referenceWall = (featured: PhotoQueryRecord) =>
  buildWallLayout({
    photos,
    referenceWidth: REFERENCE_WORLD_WIDTH,
    featuredPhotoIds: new Set([featured.id]),
    featuredBox: REFERENCE_FEATURED_BOX,
    spacing: 'framed',
  });
const tiles = (layout: { rows: Array<{ tiles: Array<{ photoId: string; width: number; height: number }> }> }) =>
  layout.rows.flatMap((row) => row.tiles);

const fitted = (wall: ReturnType<typeof referenceWall>, viewport: { width: number; height: number }) =>
  scaleWallLayout(wall, fitScale(viewport));
/** The share of the window (the larger of across and down) a featured photo fills as its wall opens. */
const openingFill = (featured: PhotoQueryRecord, viewport: { width: number; height: number }) => {
  const wall = fitted(referenceWall(featured), viewport);
  const zoom = openingZoom(wall, viewport);
  const hero = tiles(wall).find((tile) => tile.photoId === featured.id)!;
  return { zoom, across: (hero.width * zoom) / viewport.width, down: (hero.height * zoom) / viewport.height };
};
const LANDSCAPE_SCREEN = REFERENCE_VIEWPORT;
const PORTRAIT_SCREEN = { width: 800, height: 1200 };

describe('wall fitted to the window', () => {
  it('hangs the montage the same size with or without a featured photo', () => {
    // Nothing shrinks to make room for a featured photo (Michael,
    // 2026-11-30: "all that does is shrink the rest of the wall").
    const median = (wall: ReturnType<typeof referenceWall>, skip: string | null) => {
      const areas = tiles(wall)
        .filter((tile) => tile.photoId !== skip)
        .map((tile) => tile.width * tile.height)
        .sort((x, y) => x - y);
      return areas[areas.length >> 1]!;
    };
    for (const featured of [photos[0]!, photos[1]!]) {
      const without = buildWallLayout({ photos, referenceWidth: REFERENCE_WORLD_WIDTH, featuredBox: REFERENCE_FEATURED_BOX, spacing: 'framed' });
      const ratio = median(referenceWall(featured), featured.id) / median(without, null);
      expect(ratio).toBeGreaterThan(0.85);
      expect(ratio).toBeLessThan(1.15);
      for (const viewport of [LANDSCAPE_SCREEN, PORTRAIT_SCREEN, { width: 390, height: 844 }]) {
        expect(fitted(without, viewport).worldWidth / without.worldWidth).toBeCloseTo(
          fitted(referenceWall(featured), viewport).worldWidth / referenceWall(featured).worldWidth,
          6,
        );
      }
    }
  });

  it('opens with the featured photo filling three quarters of a window turned the same way', () => {
    const landscape = openingFill(photos[1]!, LANDSCAPE_SCREEN);
    expect(Math.max(landscape.across, landscape.down)).toBeCloseTo(FEATURED_VIEWPORT_SHARE, 2);
    const portrait = openingFill(photos[0]!, PORTRAIT_SCREEN);
    expect(Math.max(portrait.across, portrait.down)).toBeCloseTo(FEATURED_VIEWPORT_SHARE, 2);
  });

  it('opens with it filling nine tenths the short way of a window turned the other way', () => {
    // Michael, 2026-11-30: "a portrait photo on a landscape screen should
    // take 90% height and vice versa".
    const portrait = openingFill(photos[0]!, LANDSCAPE_SCREEN);
    expect(portrait.down).toBeCloseTo(FEATURED_VIEWPORT_SHARE_ACROSS, 2);
    expect(portrait.across).toBeLessThan(FEATURED_VIEWPORT_SHARE);
    const landscape = openingFill(photos[1]!, PORTRAIT_SCREEN);
    expect(landscape.across).toBeCloseTo(FEATURED_VIEWPORT_SHARE_ACROSS, 2);
    expect(landscape.down).toBeLessThan(FEATURED_VIEWPORT_SHARE);
  });

  it('never opens closer than the wall zooms in, and at the usual zoom without a featured photo', () => {
    // Tiles stop growing with very wide windows: there the featured photo
    // would need more than full zoom to fill its share.
    const huge = openingFill(photos[1]!, { width: 3840, height: 2160 });
    expect(huge.zoom).toBe(MAX_WALL_ZOOM);
    const without = buildWallLayout({ photos, referenceWidth: REFERENCE_WORLD_WIDTH, featuredBox: REFERENCE_FEATURED_BOX, spacing: 'framed' });
    expect(openingZoom(fitted(without, LANDSCAPE_SCREEN), LANDSCAPE_SCREEN)).toBe(DEFAULT_WALL_ZOOM);
  });

  it('zooms out as far as it opens when that is past the usual floor, never less far', () => {
    expect(zoomFloor(0.45)).toBe(0.45);
    expect(zoomFloor(0.8)).toBe(MIN_WALL_ZOOM);
    expect(clampZoom(0.3, zoomFloor(0.45))).toBe(0.45);
    expect(clampZoom(0.3)).toBe(MIN_WALL_ZOOM);
  });

  it('lays out the same wall for any window: only its scale changes', () => {
    const wall = referenceWall(photos[1]!);
    const phone = scaleWallLayout(wall, fitScale({ width: 390, height: 844 }));
    const wide = scaleWallLayout(wall, fitScale({ width: 2560, height: 1440 }));
    expect(tiles(phone).map((tile) => tile.photoId)).toEqual(tiles(wide).map((tile) => tile.photoId));
    expect(phone.worldWidth / wide.worldWidth).toBeCloseTo(tiles(phone)[0]!.width / tiles(wide)[0]!.width, 6);
  });

  it('hangs a portrait featured photo as large as the same photo turned landscape', () => {
    const longSide = (featured: PhotoQueryRecord) => {
      const hero = tiles(referenceWall(featured)).find((tile) => tile.photoId === featured.id)!;
      return Math.max(hero.width, hero.height);
    };
    expect(longSide(photos[0]!)).toBeCloseTo(longSide(photos[1]!), 0);
  });

  it('lays out nothing until the window has a size', () => {
    const wall = referenceWall(photos[1]!);
    expect(scaleWallLayout(wall, 0).rows).toEqual([]);
  });
});
