import { describe, expect, it } from 'vitest';
import type { PhotoQueryRecord } from '../../../../../shared/api/photos.js';
import { fitScale, REFERENCE_FEATURED_BOX, scaleWallLayout } from '../useRadialWallLayout.js';
import { buildWallLayout } from '../../layout/wallLayout.js';
import { REFERENCE_VIEWPORT, REFERENCE_WORLD_WIDTH } from '../../layout/worldWidth.js';
import { FEATURED_VIEWPORT_SHARE } from '../../layout/featuredGeometry.js';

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

describe('wall fitted to the window', () => {
  it('fits the featured photo to 90% of the window, on either side', () => {
    const featured = photos[1]!;
    const wall = referenceWall(featured);
    for (const viewport of [REFERENCE_VIEWPORT, { width: 390, height: 844 }, { width: 2560, height: 1080 }]) {
      const fitted = scaleWallLayout(wall, fitScale(wall, viewport));
      const hero = tiles(fitted).find((tile) => tile.photoId === featured.id)!;
      const fill = Math.max(hero.width / viewport.width, hero.height / viewport.height);
      expect(fill).toBeCloseTo(FEATURED_VIEWPORT_SHARE, 2);
    }
  });

  it('fills 90% of a short window with a portrait featured photo, the rest scaled alike', () => {
    const featured = photos[0]!;
    const wall = referenceWall(featured);
    const viewport = { width: 1200, height: 624 };
    const fitted = scaleWallLayout(wall, fitScale(wall, viewport));
    const hero = tiles(fitted).find((tile) => tile.photoId === featured.id)!;
    expect(hero.height / viewport.height).toBeCloseTo(FEATURED_VIEWPORT_SHARE, 2);
    // Every photo keeps its size relative to the others.
    const before = tiles(wall);
    const after = tiles(fitted);
    const ratio = after[5]!.width / before[5]!.width;
    for (let i = 0; i < before.length; i += 1) {
      expect(after[i]!.width / before[i]!.width).toBeCloseTo(ratio, 6);
      expect(after[i]!.height / before[i]!.height).toBeCloseTo(ratio, 6);
    }
  });

  it('lays out the same wall for any window: only its scale changes', () => {
    const wall = referenceWall(photos[1]!);
    const phone = scaleWallLayout(wall, fitScale(wall, { width: 390, height: 844 }));
    const wide = scaleWallLayout(wall, fitScale(wall, { width: 2560, height: 1440 }));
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
