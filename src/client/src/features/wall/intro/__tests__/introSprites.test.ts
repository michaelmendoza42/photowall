import { describe, expect, it } from 'vitest';
import type { PhotoQueryRecord } from '../../../../../../shared/api/photos.js';
import { DEFAULT_OVERSCAN } from '../../../../state/layout.js';
import { packJustifiedRows } from '../../../layout/packer.js';
import { buildPixiSceneSprites, overviewVariant } from '../../pixiScene.js';
import { projectSingleStreamSceneModel } from '../../singleStreamSceneModel.js';
import { introSprites, type IntroWallSource } from '../introSprites.js';

function photo(index: number): PhotoQueryRecord {
  const [width, height] = index % 3 === 0 ? [2000, 3000] : [3000, 2000];
  return {
    id: `p${index}`,
    relativePath: `a/p${index}.jpg`,
    directoryPath: 'a',
    filename: `p${index}.jpg`,
    width,
    height,
    aspectRatio: width / height,
    fileSize: 1,
    mtimeMs: 1,
    year: 2024,
    yearSource: 'top-level',
  };
}

describe('introSprites', () => {
  const packed = packJustifiedRows(
    Array.from({ length: 400 }, (_, index) => photo(index)),
    { worldWidth: 3000, maxRowHeight: 460 },
    false,
  );
  const source: IntroWallSource = {
    selectionKey: 'albums',
    packed,
    worldWidth: 3000,
    camera: { x: 1234, y: 2345 },
    zoom: 0.8,
    viewport: { width: 1440, height: 900 },
    overscan: DEFAULT_OVERSCAN,
    pixelRatio: 1,
    decorate: (tile) => ({ ...tile, shadow: 8 }),
  };
  // What the 2D wall itself draws for this view.
  const wall = projectSingleStreamSceneModel({
    packed,
    worldWidth: 3000,
    cameraX: source.camera.x,
    cameraY: source.camera.y,
    zoom: source.zoom,
    viewportWidth: source.viewport.width,
    viewportHeight: source.viewport.height,
    overscan: DEFAULT_OVERSCAN,
  });
  const drawn = buildPixiSceneSprites(wall.pixiTiles.map(source.decorate), source.zoom, {
    ...source.viewport,
    pixelRatio: 1,
  }).filter((sprite) => sprite.onScreen);
  const key = (sprite: { photoId: string; x: number; y: number; width: number; height: number }) =>
    `${sprite.photoId}@${sprite.x.toFixed(3)},${sprite.y.toFixed(3)} ${sprite.width.toFixed(3)}x${sprite.height.toFixed(3)}`;

  it('holds every sprite the 2D wall draws in view, in exactly the same place, with the same photo tier and shadows', () => {
    const intro = introSprites(source, { across: 2.8, above: 1.8, below: 1.4 });
    const byKey = new Map(intro.map((sprite) => [key(sprite), sprite]));
    expect(drawn.length).toBeGreaterThan(5);
    for (const sprite of drawn) {
      const match = byKey.get(key(sprite));
      expect(match, key(sprite)).toBeDefined();
      expect(match!.src).toBe(sprite.src);
      expect(match!.shadows?.length).toBe(sprite.shadows?.length);
      match!.shadows?.forEach((layer, index) => {
        const own = sprite.shadows![index]!;
        for (const field of ['x', 'y', 'width', 'height', 'blur', 'alpha'] as const) {
          expect(layer[field]).toBeCloseTo(own[field], 6);
        }
      });
    }
  });

  it('reaches well past the view on every side, and higher above it, for the start of the intro', () => {
    const intro = introSprites(source, { across: 2.8, above: 1.8, below: 1.4 });
    const right = source.viewport.width / source.zoom;
    const bottom = source.viewport.height / source.zoom;
    expect(Math.min(...intro.map((s) => s.x))).toBeLessThan(-0.8 * right);
    expect(Math.max(...intro.map((s) => s.x + s.width))).toBeGreaterThan(1.8 * right);
    // Up to 1.8 screens above the view's middle, down to 1.4 below it.
    expect(Math.min(...intro.map((s) => s.y))).toBeLessThan(-1.2 * bottom);
    expect(Math.max(...intro.map((s) => s.y + s.height))).toBeGreaterThan(1.8 * bottom);
  });

  it("previews each photo with the image the 2D wall shows zoomed out, so it's already loaded", () => {
    // Small enough tiles for the mini tier on the zoomed-out wall.
    const small = packJustifiedRows(
      Array.from({ length: 400 }, (_, index) => photo(index)),
      { worldWidth: 1200, maxRowHeight: 460 },
      false,
    );
    const longEdges = new Map(
      small.rows.flatMap((row) => row.tiles).map((tile) => [tile.photoId, Math.max(tile.width, tile.height)]),
    );
    for (const miniThumbnails of [true, false]) {
      const intro = introSprites({ ...source, packed: small, worldWidth: 1200, miniThumbnails }, { across: 2.8, above: 1.8, below: 1.4 });
      for (const sprite of intro) {
        const variant = overviewVariant(longEdges.get(sprite.photoId)!, 1, miniThumbnails);
        expect(sprite.preview, sprite.photoId).toContain(`variant=${variant}&`);
      }
      expect(intro.some((sprite) => sprite.preview.includes('variant=mini&'))).toBe(miniThumbnails);
    }
  });
});
