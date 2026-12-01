import { describe, expect, it } from 'vitest';
import type { PhotoQueryRecord } from '../../../../../shared/api/photos.js';
import { buildWallLayout, featuredBoxSide, MONTAGE_MAX_AREA_SHARE } from '../wallLayout.js';
import { computeWorldWidth } from '../worldWidth.js';
import { galleryFrameGeometry } from '../wallSpacing.js';
import { galleryMouldingRatio } from '../featuredFrames.js';
import type { PackedTile } from '../packer.js';

function photo(index: number, starredEvery = 0): PhotoQueryRecord {
  const r = (index * 7919) % 100;
  const [width, height] =
    r < 62 ? [6000, 4000] : r < 92 ? [4000, 6000] : r < 97 ? [3000, 3000] : [6000, 2000];
  return {
    ...(starredEvery > 0 && index % starredEvery === 0 ? { starred: true } : {}),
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

const PHOTOS = Array.from({ length: 160 }, (_, index) => photo(index));
const BOX = { width: 1440, height: 900 };
const layoutFor = (spacing: 'none' | 'spaced' | 'framed') =>
  buildWallLayout({ photos: PHOTOS, referenceWidth: 3600, featuredBox: BOX, spacing });
/** The box a wall of `referenceWidth` lays its featured photos out in. */
const boxFor = (referenceWidth: number) => {
  const side = featuredBoxSide(referenceWidth);
  return { width: side, height: side };
};
const tilesOf = (layout: { rows: Array<{ tiles: PackedTile[] }> }) =>
  layout.rows.flatMap((row) => row.tiles);

describe('wall spacing', () => {
  it('spaces the wall out evenly, with its columns interlocking where it loops', () => {
    // Michael, 2026-11-23: "keep the old algo. but improve the edges with the
    // tesselation rule", "let's prioritize spacing".
    const none = layoutFor('none');
    const spaced = layoutFor('spaced');
    expect(none.gap).toBe(0);
    expect(spaced.gap).toBeGreaterThan(0);
    expect(spaced.worldWidth).toBeCloseTo(none.worldWidth, 6);
    const tiles = tilesOf(spaced);
    const W = spaced.worldWidth;
    const H = spaced.contentHeight;
    // One gap between neighbours everywhere, through the loop too.
    const around = [[W, 0], [0, H], [W, H], [W, -H]].flatMap(([dx, dy]) =>
      tiles.map((t) => ({ ...t, x: t.x + dx!, y: t.y + dy! })),
    );
    let closest = Number.POSITIVE_INFINITY;
    for (const a of tiles) {
      for (const b of [...tiles, ...around]) {
        if (a === b) continue;
        const dx = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
        const dy = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
        if (dy < 0) closest = Math.min(closest, dx);
        else if (dx < 0) closest = Math.min(closest, dy);
      }
    }
    expect(closest).toBeGreaterThanOrEqual(spaced.gap - 0.5);
    // Columns cross the top/bottom join at their own heights: the gap along
    // it never runs straight across the wall.
    const across = tiles.filter((t) => t.y < H - 1 && t.y + t.height > H + 1);
    expect(across.length).toBeGreaterThan(0);
    const crossings = new Set(across.map((t) => Math.round(t.y + t.height - H)));
    expect(crossings.size).toBeGreaterThan(across.length / 2);
    // The last column runs on past the right edge, into the first's place.
    expect(tiles.some((t) => t.x < W - 1 && t.x + t.width > W + 1)).toBe(true);
  });

  it('frames every photo uncropped, with even gaps between frames', () => {
    const framed = layoutFor('framed');
    expect(framed.gap).toBeGreaterThan(layoutFor('spaced').gap);
    const tiles = tilesOf(framed).filter((t) => !framed.featuredPhotoIds.has(t.photoId));
    const byId = new Map(PHOTOS.map((p) => [p.id, p]));
    for (const tile of tiles) {
      const source = byId.get(tile.photoId)!;
      // Tiles keep the photo's real size for drawing.
      expect(tile.sourceWidth).toBe(source.width);
      for (const mat of ['frame', 'none'] as const) {
        const { photo } = galleryFrameGeometry(tile, source, galleryMouldingRatio('walnut'), mat);
        expect(photo.width / photo.height).toBeCloseTo(source.aspectRatio, 6);
        expect(photo.x).toBeGreaterThanOrEqual(tile.x - 1e-6);
        expect(photo.x + photo.width).toBeLessThanOrEqual(tile.x + tile.width + 1e-6);
      }
    }
    // No two frames overlap or crowd closer than a gap.
    const all = tilesOf(framed);
    for (let a = 0; a < all.length; a += 1) {
      for (let b = a + 1; b < all.length; b += 1) {
        const p = all[a]!;
        const q = all[b]!;
        const apartX = Math.max(q.x - (p.x + p.width), p.x - (q.x + q.width));
        const apartY = Math.max(q.y - (p.y + p.height), p.y - (q.y + q.height));
        expect(Math.max(apartX, apartY)).toBeGreaterThan(framed.gap - 1e-6);
      }
    }
    // Frames hung right under one another sit exactly one gap apart.
    let gaps = 0;
    for (const above of all) {
      const below = all
        .filter((t) => t.y >= above.y + above.height && t.x < above.x + above.width && t.x + t.width > above.x)
        .sort((a, b) => a.y - b.y)[0];
      if (!below) continue;
      if (Math.abs(below.y - (above.y + above.height) - framed.gap) < 1e-6) gaps += 1;
    }
    expect(gaps / all.length).toBeGreaterThan(0.8);
  });

  it('keeps mats close to even: framed cells are shaped for framed photos', () => {
    const framed = layoutFor('framed');
    const byId = new Map(PHOTOS.map((p) => [p.id, p]));
    const imbalance = tilesOf(framed)
      .filter((t) => !t.duplicate && !framed.featuredPhotoIds.has(t.photoId))
      .map((tile) => {
        const source = byId.get(tile.photoId)!;
        const { photo, moulding } = galleryFrameGeometry(tile, source, galleryMouldingRatio('gilded'), 'frame');
        const matX = photo.x - tile.x - moulding;
        const matY = photo.y - tile.y - moulding;
        return Math.abs(matX - matY) / Math.max(photo.width, photo.height);
      })
      .sort((a, b) => a - b);
    expect(imbalance[Math.floor(imbalance.length / 2)]!).toBeLessThan(0.03);
    expect(imbalance[Math.floor(imbalance.length * 0.9)]!).toBeLessThan(0.2);
  });

  it('hangs favorites near the middle of a framed wall, two columns wide where room allows', () => {
    const photos = Array.from({ length: 300 }, (_, index) => photo(index, 9));
    const framed = buildWallLayout({ photos, referenceWidth: 3600, featuredBox: BOX, spacing: 'framed' });
    const tiles = tilesOf(framed).filter((t) => !t.duplicate && !framed.featuredPhotoIds.has(t.photoId));
    const byId = new Map(photos.map((p) => [p.id, p]));
    // The mean column width at this reference width (3600 × 0.75 / 5 factors).
    const columnWidth = (3600 * 0.75) / 5;
    const spans = tiles.filter((t) => t.width > columnWidth * 1.6);
    const wanted = tiles.filter((t) => {
      const p = byId.get(t.photoId)!;
      return p.starred || p.aspectRatio >= 1.9;
    });
    // Near the middle comes first: with one photo in nine a favorite there
    // isn't room near it for all of them two columns wide, so some hang at
    // the usual size rather than far out.
    expect(spans.length / wanted.length).toBeGreaterThan(0.2);
    // Favorites hang nearest the middle, where the wall grows out from.
    const middle = { x: framed.worldWidth / 2, y: framed.contentHeight / 2 };
    const distance = (t: PackedTile) => Math.hypot(t.x + t.width / 2 - middle.x, t.y + t.height / 2 - middle.y);
    const byDistance = tiles.map(distance).sort((a, b) => a - b);
    const rank = (t: PackedTile) => byDistance.findIndex((d) => d >= distance(t)) / byDistance.length;
    const favoriteRanks = tiles.filter((t) => byId.get(t.photoId)!.starred).map(rank).sort((a, b) => a - b);
    expect(favoriteRanks[Math.floor(favoriteRanks.length / 2)]!).toBeLessThan(0.15);
    // Even the furthest, with this many favorites hanging larger, is in the
    // nearer half.
    expect(favoriteRanks[favoriteRanks.length - 1]!).toBeLessThan(0.5);
    for (const span of spans) {
      const p = byId.get(span.photoId)!;
      expect(p.starred || p.aspectRatio >= 1.9).toBe(true);
    }
    // So favorites hang larger than the rest.
    const area = (t: PackedTile) => t.width * t.height;
    const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    expect(
      median(tiles.filter((t) => byId.get(t.photoId)!.starred).map(area)) /
        median(tiles.filter((t) => !byId.get(t.photoId)!.starred).map(area)),
    ).toBeGreaterThan(1.75);
    // Other spacings don't change sizes for favorites.
    const spaced = layoutFor('spaced');
    expect(tilesOf(spaced).every((t) => t.width < columnWidth * 1.6 || spaced.featuredPhotoIds.has(t.photoId))).toBe(true);
  });

  it('keeps every framed photo from getting small', () => {
    const framed = layoutFor('framed');
    const mean = (3600 * 0.75) / 5;
    const size = (t: PackedTile) => ((t.width + framed.gap) * (t.height + framed.gap)) / (mean * mean);
    const others = tilesOf(framed).filter((t) => !framed.featuredPhotoIds.has(t.photoId));
    expect(Math.min(...others.filter((t) => !t.duplicate).map(size))).toBeGreaterThan(0.25);
    // A repeat filling a hole nothing else fits may be as small as half a
    // column each way (Michael, 2026-11-15: "keep fillers").
    expect(Math.min(...others.map(size))).toBeGreaterThanOrEqual(0.25 - 0.001);
  });

  it('fills 90% of the screen with the featured frame on a framed wall', () => {
    const photos = PHOTOS.map((p, index) => (index === 0 ? { ...p, featured: true } : p));
    const ids = new Set([photos[0]!.id]);
    const box = BOX;
    for (const spacing of ['framed', 'spaced'] as const) {
      const layout = buildWallLayout({ photos, referenceWidth: 3600, featuredBox: box, featuredPhotoIds: ids, spacing });
      const hero = tilesOf(layout).find((t) => ids.has(t.photoId) && !t.duplicate)!;
      // Frame included, it fits the box and fills it one way.
      expect(hero.width).toBeLessThanOrEqual(box.width + 1e-6);
      expect(hero.height).toBeLessThanOrEqual(box.height + 1e-6);
      const fill = Math.max(hero.width / box.width, hero.height / box.height);
      if (spacing === 'framed') expect(fill).toBeCloseTo(1, 3);
      // Other spacings keep their gap inside the box.
      else expect(fill).toBeLessThan(1);
    }
  });

  it('hangs an unframed featured photo in its own shape on walls without frames', () => {
    const photos = PHOTOS.map((p, index) => (index === 0 ? { ...p, featured: true } : p));
    const ids = new Set([photos[0]!.id]);
    const aspect = photos[0]!.width / photos[0]!.height;
    const heroOf = (spacing: 'none' | 'spaced' | 'framed', featuredFrames: boolean) =>
      tilesOf(
        buildWallLayout({ photos, referenceWidth: 3600, featuredBox: BOX, featuredPhotoIds: ids, spacing, featuredFrames }),
      ).find((t) => ids.has(t.photoId) && !t.duplicate)!;
    for (const spacing of ['none', 'spaced'] as const) {
      const bare = heroOf(spacing, false);
      // The tile is the photo itself: no frame band, so it's never cropped.
      expect(bare.width / bare.height).toBeCloseTo(aspect, 2);
      expect(bare.width).toBeLessThanOrEqual(BOX.width + 1e-6);
      expect(bare.height).toBeLessThanOrEqual(BOX.height + 1e-6);
      expect(heroOf(spacing, true).width / heroOf(spacing, true).height).not.toBeCloseTo(aspect, 2);
    }
    // A framed wall frames it whatever the setting says.
    const framed = heroOf('framed', false);
    expect({ width: framed.width, height: framed.height }).toEqual({
      width: heroOf('framed', true).width,
      height: heroOf('framed', true).height,
    });
  });

  it('never hangs another photo even a third the size of the featured one', () => {
    const photos = Array.from({ length: 300 }, (_, index) => photo(index, 9)).map((p, index) =>
      index === 1 ? { ...p, featured: true } : p,
    );
    const ids = new Set([photos[1]!.id]);
    for (const viewport of [{ width: 1000, height: 548 }, { width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const box = boxFor(computeWorldWidth(viewport.width));
      for (const [spacing, featuredFrames] of [
        ['none', true],
        ['none', false],
        ['spaced', true],
        ['spaced', false],
        ['framed', true],
      ] as const) {
        const layout = buildWallLayout({
          photos,
          referenceWidth: computeWorldWidth(viewport.width),
          featuredBox: box,
          featuredPhotoIds: ids,
          spacing,
          featuredFrames,
        });
        const tiles = tilesOf(layout);
        const hero = tiles.find((t) => ids.has(t.photoId))!;
        expect(hero).toBeDefined();
        const largest = Math.max(...tiles.filter((t) => t !== hero && !ids.has(t.photoId)).map((t) => t.width * t.height));
        expect(largest / (hero.width * hero.height)).toBeLessThanOrEqual(MONTAGE_MAX_AREA_SHARE + 1e-3);
      }
    }
  });

  it('keeps a framed wall\'s sizes varied beside a portrait featured photo', () => {
    // New York / The City: a mostly-portrait album with a portrait
    // featured photo. Sizes keep their spread and
    // favorites hang clearly larger (Michael, 2026-11-22: "all the photos
    // are the same size and it doesn't resemble a coherent mosaic at all").
    const photos = Array.from({ length: 400 }, (_, index) => {
      const p = photo(index, 40);
      const [width, height] = index % 3 === 2 ? [6000, 4000] : [4000, 6000];
      return { ...p, width, height, aspectRatio: width / height, ...(index === 1 ? { featured: true } : {}) };
    });
    const ids = new Set([photos[1]!.id]);
    for (const viewport of [{ width: 1440, height: 900 }, { width: 2000, height: 1000 }]) {
      const layout = buildWallLayout({
        photos,
        referenceWidth: computeWorldWidth(viewport.width),
        featuredBox: boxFor(computeWorldWidth(viewport.width)),
        featuredPhotoIds: ids,
        spacing: 'framed',
      });
      const label = `${viewport.width}×${viewport.height}`;
      const tiles = tilesOf(layout).filter((t) => !t.duplicate && !ids.has(t.photoId));
      const area = (t: PackedTile) => (t.width + layout.gap) * (t.height + layout.gap);
      const starred = new Set(photos.filter((p) => p.starred).map((p) => p.id));
      const ordinary = tiles.filter((t) => !starred.has(t.photoId)).map(area).sort((a, b) => a - b);
      const favorites = tiles.filter((t) => starred.has(t.photoId)).map(area).sort((a, b) => a - b);
      const at = (xs: number[], share: number) => xs[Math.floor((xs.length - 1) * share)]!;
      // No one width takes over (it held 85% of the frames when every photo
      // squashed up against the cap).
      const widths = new Map<number, number>();
      for (const t of tiles) {
        const w = Math.round(t.width + layout.gap);
        widths.set(w, (widths.get(w) ?? 0) + 1);
      }
      expect(Math.max(...widths.values()) / tiles.length, label).toBeLessThan(0.7);
      expect(at(favorites, 0.5) / at(ordinary, 0.5), label).toBeGreaterThan(3);
    }
  });

  it('hangs photos the same size on every spacing, under a binding cap too', () => {
    // Switching spacing never changes how big photos are (Michael,
    // 2026-11-22: "let's normalize/standarize it all").
    const photos = Array.from({ length: 400 }, (_, index) => {
      const p = photo(index, 40);
      const [width, height] = index % 3 === 2 ? [6000, 4000] : [4000, 6000];
      return { ...p, width, height, aspectRatio: width / height, ...(index === 1 ? { featured: true } : {}) };
    });
    const ids = new Set([photos[1]!.id]);
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const medians = (['none', 'spaced', 'framed'] as const).map((spacing) => {
        const layout = buildWallLayout({
          photos,
          referenceWidth: computeWorldWidth(viewport.width),
          featuredBox: boxFor(computeWorldWidth(viewport.width)),
          featuredPhotoIds: ids,
          spacing,
        });
        const areas = tilesOf(layout)
          .filter((t) => !ids.has(t.photoId))
          .map((t) => (t.width + layout.gap) * (t.height + layout.gap))
          .sort((a, b) => a - b);
        return Math.sqrt(areas[Math.floor(areas.length / 2)]!);
      });
      expect(Math.max(...medians) / Math.min(...medians), `${viewport.width}×${viewport.height}`).toBeLessThan(1.15);
    }
  });

  it('keeps other photos in their own shape beside a portrait featured photo', () => {
    // A mostly-portrait album with a portrait featured photo: every photo
    // hangs, none squashed into strips to stay under the featured photo's
    // size cap.
    const photos = Array.from({ length: 400 }, (_, index) => {
      const p = photo(index);
      const [width, height] = index % 3 === 2 ? [6000, 4000] : [4000, 6000];
      return { ...p, width, height, aspectRatio: width / height, ...(index === 0 ? { featured: true } : {}) };
    });
    const ids = new Set([photos[0]!.id]);
    for (const viewport of [{ width: 1280, height: 720 }, { width: 1000, height: 390 }, { width: 1512, height: 860 }]) {
      const box = boxFor(computeWorldWidth(viewport.width));
      for (const [spacing, featuredFrames] of [
        ['none', true],
        ['none', false],
        ['spaced', true],
        ['spaced', false],
        ['framed', true],
      ] as const) {
        const layout = buildWallLayout({
          photos,
          referenceWidth: computeWorldWidth(viewport.width),
          featuredBox: box,
          featuredPhotoIds: ids,
          spacing,
          featuredFrames,
        });
        const tiles = tilesOf(layout);
        const hung = new Set(tiles.map((t) => t.photoId));
        expect(hung.size, `${spacing} at ${viewport.width}×${viewport.height}`).toBe(photos.length);
        if (spacing === 'framed') continue;
        // Column tiles keep close to their photo's shape: the median is
        // cropped no more than a mosaic usually is.
        const crops = tiles
          .filter((t) => !ids.has(t.photoId))
          .map((t) => {
            const source = photos.find((p) => p.id === t.photoId)!;
            const ratio = t.width / t.height / (source.width / source.height);
            return Math.max(ratio, 1 / ratio);
          })
          .sort((a, b) => a - b);
        expect(crops[crops.length >> 1]!, `${spacing} at ${viewport.width}×${viewport.height}`).toBeLessThan(1.3);
      }
    }
  });

  it('lays out nothing until the wall knows its size', () => {
    const unknown = buildWallLayout({ photos: PHOTOS, referenceWidth: 3600, featuredBox: null, spacing: 'framed' });
    expect(unknown.rows).toEqual([]);
  });
});
