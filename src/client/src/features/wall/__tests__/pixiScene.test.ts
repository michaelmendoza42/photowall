import { describe, expect, it } from 'vitest';
import { overviewPrefetchSources } from '../useOverviewPrefetch.js';
import {
  coverCropFrame,
  buildPixiSceneSprites,
  FAR_ZOOM_MAX,
  largestOnScreenVariant,
  selectTileVariant,
  overviewVariant,
  type PixiSceneView,
} from '../pixiScene.js';

const VIEW: PixiSceneView = { width: 1000, height: 800, pixelRatio: 1 };

describe('selectTileVariant', () => {
  const tile = { onScreen: true, sourceLongEdge: 6000 };

  it('keeps the overview on thumbnails regardless of tile size', () => {
    expect(selectTileVariant({ ...tile, zoom: FAR_ZOOM_MAX, displayLongEdge: 3000 })).toBe('thumb');
    expect(selectTileVariant({ ...tile, zoom: 0.6, displayLongEdge: 3000 })).toBe('thumb');
  });

  it('keeps a featured hero tile screen-sharp even on the zoomed-out overview', () => {
    expect(
      selectTileVariant({ ...tile, zoom: FAR_ZOOM_MAX, displayLongEdge: 1500, featured: true }),
    ).toBe('modal');
    expect(selectTileVariant({ ...tile, zoom: 0.6, displayLongEdge: 700, featured: true })).toBe(
      'wall',
    );
    expect(
      selectTileVariant({ ...tile, zoom: 0.6, onScreen: false, displayLongEdge: 700, featured: true }),
    ).toBe('thumb');
  });

  it('picks the smallest tier covering the drawn size once zoomed in', () => {
    expect(selectTileVariant({ ...tile, zoom: 1.5, displayLongEdge: 500 })).toBe('thumb');
    expect(selectTileVariant({ ...tile, zoom: 1.5, displayLongEdge: 700 })).toBe('wall');
    expect(selectTileVariant({ ...tile, zoom: 1.5, displayLongEdge: 1500 })).toBe('modal');
    expect(selectTileVariant({ ...tile, zoom: 2.4, displayLongEdge: 3300 })).toBe('detail');
    expect(selectTileVariant({ ...tile, zoom: 2.4, displayLongEdge: 9000 })).toBe('detail');
  });

  it('tolerates slight upscaling before stepping up a tier', () => {
    expect(selectTileVariant({ ...tile, zoom: 2, displayLongEdge: 1900 })).toBe('modal');
    expect(selectTileVariant({ ...tile, zoom: 2, displayLongEdge: 2000 })).toBe('detail');
  });

  it('never asks for more pixels than the source has', () => {
    expect(
      selectTileVariant({ zoom: 2.4, onScreen: true, displayLongEdge: 3300, sourceLongEdge: 1200 }),
    ).toBe('modal');
    expect(
      selectTileVariant({ zoom: 2.4, onScreen: true, displayLongEdge: 3300, sourceLongEdge: 120 }),
    ).toBe('thumb');
  });

  it('leaves off-screen tiles on thumbnails', () => {
    expect(
      selectTileVariant({ zoom: 2.4, onScreen: false, displayLongEdge: 3300, sourceLongEdge: 6000 }),
    ).toBe('thumb');
  });
});

describe('buildPixiSceneSprites', () => {
  it('hangs a featured hero tile in its frame, with the photo inside uncropped', () => {
    const tile = {
      key: 'hero',
      rowOffsetTop: 100,
      x: 40,
      y: 20,
      width: 1200,
      height: 700,
      photoId: 'hero',
      sourceWidth: 6000,
      sourceHeight: 3000,
      featured: true,
      frame: { style: 'walnut' as const, mat: 'frame' as const, kind: 'hero' as const },
    };
    const [sprite] = buildPixiSceneSprites([tile], 1, VIEW);
    expect(sprite!.frame).toMatchObject({
      x: 40,
      y: 120,
      width: 1200,
      height: 700,
      style: 'walnut',
      mat: 'frame',
      kind: 'hero',
    });
    expect(sprite!.frame!.moulding).toBeGreaterThan(0);
    // The photo keeps its 2:1 shape inside the frame.
    expect(sprite!.width / sprite!.height).toBeCloseTo(2, 6);
    expect(sprite!.x).toBeGreaterThan(40);
    expect(sprite!.y).toBeGreaterThan(120);
    expect(sprite!.x + sprite!.width).toBeLessThan(40 + 1200);
    expect(sprite!.y + sprite!.height).toBeLessThan(120 + 700);
    const [plain] = buildPixiSceneSprites([{ ...tile, frame: undefined }], 1, VIEW);
    expect(plain!.frame).toBeUndefined();
    expect(plain!.width).toBe(1200);
  });

  it('hangs a framed wall\'s photo uncropped in its frame, with a shadow, and grows it with no mat', () => {
    const tile = {
      key: 'framed',
      rowOffsetTop: 0,
      x: 0,
      y: 0,
      width: 300,
      height: 260,
      photoId: 'framed',
      sourceWidth: 3000,
      sourceHeight: 2000,
      frame: { style: 'natural-oak' as const, mat: 'white' as const, kind: 'gallery' as const },
      shadow: 12,
    };
    const [matted] = buildPixiSceneSprites([tile], 1, VIEW);
    expect(matted!.width / matted!.height).toBeCloseTo(1.5, 6);
    expect(matted!.x).toBeGreaterThan(0);
    expect(matted!.x + matted!.width).toBeLessThan(300);
    // Sunlight from the upper left: a soft cast shadow down and to the
    // right, then a tight contact shadow.
    const [cast, contact] = matted!.shadows!;
    expect(cast!.x).toBeGreaterThan(contact!.x);
    expect(cast!.y).toBeGreaterThan(contact!.y);
    expect(cast!.blur).toBeGreaterThan(contact!.blur);
    // Deep frames stand further off the wall than thin ones.
    const [deep] = buildPixiSceneSprites(
      [{ ...tile, frame: { ...tile.frame, style: 'baroque' as const } }],
      1,
      VIEW,
    );
    const [thin] = buildPixiSceneSprites(
      [{ ...tile, frame: { ...tile.frame, style: 'brushed-silver' as const } }],
      1,
      VIEW,
    );
    expect(deep!.shadows![0]!.y).toBeGreaterThan(thin!.shadows![0]!.y);
    const [bare] = buildPixiSceneSprites(
      [{ ...tile, frame: { ...tile.frame, mat: 'none' as const } }],
      1,
      VIEW,
    );
    expect(bare!.width).toBeGreaterThan(matted!.width);
    // The moulding follows the photo's size, so it grows with it.
    expect(bare!.frame!.moulding).toBeGreaterThan(matted!.frame!.moulding);
  });

  it('converts row-local wall tiles into absolute sprite descriptors', () => {
    const sprites = buildPixiSceneSprites(
      [
        {
          key: 'a',
          rowOffsetTop: 120,
          x: 40,
          y: 30,
          width: 200,
          height: 150,
          photoId: 'photo-1',
          sourceWidth: 1600,
          sourceHeight: 900,
          sourceMtimeMs: 1234,
        },
        {
          key: 'b',
          rowOffsetTop: 320,
          x: 10,
          y: 5,
          width: 90,
          height: 60,
          photoId: 'photo-2',
        },
      ],
      1,
      VIEW,
    );

    expect(sprites).toEqual([
      {
        key: 'a',
        x: 40,
        y: 150,
        width: 200,
        height: 150,
        photoId: 'photo-1',
        src: '/api/media/photo-1?variant=thumb&format=webp&v=1234',
        variant: 'thumb',
        sourceWidth: 1600,
        sourceHeight: 900,
        onScreen: true,
        priority: expect.any(Number),
      },
      {
        key: 'b',
        x: 10,
        y: 325,
        width: 90,
        height: 60,
        photoId: 'photo-2',
        src: '/api/media/photo-2?variant=thumb&format=webp',
        variant: 'thumb',
        sourceWidth: null,
        sourceHeight: null,
        onScreen: true,
        priority: expect.any(Number),
      },
    ]);
  });

  it('uses a custom media source resolver when provided', () => {
    const sprites = buildPixiSceneSprites(
      [
        {
          key: 'custom',
          rowOffsetTop: 8,
          x: 12,
          y: 4,
          width: 120,
          height: 80,
          photoId: 'custom:photo-7',
          sourceWidth: 900,
          sourceHeight: 600,
        },
      ],
      2,
      { ...VIEW, pixelRatio: 3 },
      ({ photo, variant }) =>
        `data:image/svg+xml,${encodeURIComponent(`${photo.id}:${variant}:${photo.width}x${photo.height}`)}`,
    );

    expect(sprites).toEqual([
      expect.objectContaining({
        key: 'custom',
        y: 12,
        variant: 'modal',
        src: 'data:image/svg+xml,custom%3Aphoto-7%3Amodal%3A900x600',
      }),
    ]);
  });

  it('sizes tiers by drawn device pixels and loads on-screen tiles nearest the center first', () => {
    const base = { rowOffsetTop: 0, y: 0, width: 400, height: 300, sourceWidth: 4000, sourceHeight: 3000 };
    const sprites = buildPixiSceneSprites(
      [
        { ...base, key: 'center', photoId: 'c', x: 50 },
        { ...base, key: 'edge', photoId: 'e', x: -150 },
        { ...base, key: 'offscreen', photoId: 'o', x: 600 },
      ],
      2,
      { ...VIEW, pixelRatio: 2 },
    );
    const byKey = new Map(sprites.map((sprite) => [sprite.key, sprite]));

    // 400 world px × zoom 2 × DPR 2 = 1600 device px.
    expect(byKey.get('center')).toMatchObject({ onScreen: true, variant: 'modal' });
    expect(byKey.get('edge')).toMatchObject({ onScreen: true, variant: 'modal' });
    expect(byKey.get('offscreen')).toMatchObject({ onScreen: false, variant: 'thumb' });
    expect(byKey.get('center')!.priority).toBeGreaterThan(byKey.get('edge')!.priority);
    expect(byKey.get('edge')!.priority).toBeGreaterThan(byKey.get('offscreen')!.priority);
    expect(largestOnScreenVariant(sprites)).toBe('modal');
  });
});

describe('coverCropFrame', () => {
  it('crops the sides of a wide photo shown in a taller tile, keeping its aspect ratio', () => {
    const frame = coverCropFrame({ width: 3000, height: 2000 }, { width: 300, height: 300 });
    expect(frame).toEqual({ x: 500, y: 0, width: 2000, height: 2000 });
  });

  it('crops top and bottom of a tall photo shown in a wider tile', () => {
    const frame = coverCropFrame({ width: 2000, height: 3000 }, { width: 400, height: 300 });
    expect(frame.x).toBe(0);
    expect(frame.width).toBe(2000);
    expect(frame.height).toBeCloseTo(1500, 6);
    expect(frame.y).toBeCloseTo(750, 6);
  });

  it('uses the whole image when the shapes already match', () => {
    expect(coverCropFrame({ width: 1600, height: 1200 }, { width: 400, height: 300 })).toEqual({
      x: 0, y: 0, width: 1600, height: 1200,
    });
  });

  it('always matches the tile shape so the photo is never stretched', () => {
    for (const [tw, th] of [[300, 520], [610, 290], [455, 455]] as const) {
      const frame = coverCropFrame({ width: 4000, height: 6000 }, { width: tw, height: th });
      expect(frame.width / frame.height).toBeCloseTo(tw / th, 6);
    }
  });
});

describe('overviewVariant (mini tier)', () => {
  it('gives photos drawn small on the zoomed-out wall the mini tier, on desktop only', () => {
    // 200 world px at the overview zoom on a 2× screen: about 250 device px.
    expect(overviewVariant(200, 2, true)).toBe('mini');
    expect(overviewVariant(200, 2, false)).toBe('thumb');
    // A favorite twice the size would be soft at 256 px: it keeps the thumbnail.
    expect(overviewVariant(400, 2, true)).toBe('thumb');
  });

  it('is what zoomed-out and off-screen tiles ask for, so a prefetched photo is the one shown', () => {
    const tile = { onScreen: true, sourceLongEdge: 6000, displayLongEdge: 200 };
    expect(selectTileVariant({ ...tile, zoom: 0.6, overview: 'mini' })).toBe('mini');
    expect(selectTileVariant({ ...tile, zoom: 1, onScreen: false, overview: 'mini' })).toBe('mini');
    // Zoomed in, on screen, drawn size decides; the mini tier is the overview's alone.
    expect(selectTileVariant({ ...tile, zoom: 1, overview: 'mini' })).toBe('thumb');
  });
});

describe('overviewPrefetchSources', () => {
  const photo = (id: string) => ({
    id,
    width: 6000,
    height: 4000,
    aspectRatio: 1.5,
    relativePath: `a/${id}.jpg`,
    directoryPath: 'a',
    filename: `${id}.jpg`,
    fileSize: 1,
    mtimeMs: 5,
    year: 2024,
    yearSource: 'top-level' as const,
  });
  const tile = (photoId: string, x: number, y: number, width = 150) => ({
    photoId, x, y, width, height: width / 1.5, sourceWidth: 6000, sourceHeight: 4000, lane: 0, mosaic: 0,
  });

  it('lists each photo once, nearest the middle first, skipping featured photos, at the tier its tile shows', () => {
    const photosById = new Map(['a', 'b', 'c', 'f'].map((id) => [id, photo(id)]));
    const rows = [
      { index: 0, offsetTop: 0, height: 500, tiles: [tile('a', 900, 0), tile('b', 480, 480), tile('f', 500, 500, 800)] },
      { index: 1, offsetTop: 500, height: 500, tiles: [tile('c', 0, 900), tile('a', 520, 520, 400)] },
    ];
    const sources = overviewPrefetchSources({
      rows: rows as never,
      featuredPhotoIds: new Set(['f']),
      photosById: photosById as never,
      pixelRatio: 2,
      miniThumbnails: true,
      center: { x: 500, y: 500 },
    });
    // By distance to the middle: b, the large a, c, the small a far out.
    expect(sources.map((src) => new URL(src, 'http://x').pathname.split('/').pop())).toEqual(['b', 'a', 'c', 'a']);
    // A photo shown at two sizes is fetched at both tiers: thumb for the large one, mini for the small.
    expect(sources[1]).toContain('variant=thumb');
    expect(sources[0]).toContain('variant=mini');
    expect(sources[3]).toContain('variant=mini');
  });
});
