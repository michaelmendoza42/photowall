import { describe, expect, it } from 'vitest';
import type { PhotoQueryRecord } from '../../../../../shared/api/photos.js';
import { buildWallLayout, featuredBoxSide } from '../wallLayout.js';
import type { PackedTile } from '../packer.js';
import { measureWall } from '../wallMetrics.js';
import { createLoopJoinCrashAlbum } from './fixtures/loopJoinCrash.js';

function photo(index: number, seed: number, starredEvery = 9): PhotoQueryRecord {
  const r = (index * seed) % 100;
  const [width, height] = r < 62 ? [6000, 4000] : r < 92 ? [4000, 6000] : r < 97 ? [3000, 3000] : [6000, 2000];
  return {
    ...(index % starredEvery === 0 ? { starred: true } : {}),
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

const REFERENCE_WIDTH = 3200;
const COLUMN = (REFERENCE_WIDTH * 0.75) / 5;
// The box the wall lays featured photos out in (see featuredBoxSide).
const BOX = { width: featuredBoxSide(REFERENCE_WIDTH), height: featuredBoxSide(REFERENCE_WIDTH) };
const framedWall = (photos: PhotoQueryRecord[], featured = new Set([photos[1]!.id])) =>
  buildWallLayout({ photos, referenceWidth: REFERENCE_WIDTH, featuredBox: BOX, featuredPhotoIds: featured, spacing: 'framed' });
const tilesOf = (layout: { rows: Array<{ tiles: PackedTile[] }> }) => layout.rows.flatMap((row) => row.tiles);

/** The longest stretch (px) any vertical gap between frames runs straight, featured photos' own sides aside. */
function longestSeam(tiles: readonly PackedTile[], gap: number, skip: ReadonlySet<string>): number {
  const edges = new Map<number, Array<[number, number]>>();
  for (const tile of tiles) {
    if (skip.has(tile.photoId)) continue;
    for (const x of [tile.x - gap / 2, tile.x + tile.width + gap / 2]) {
      const key = Math.round(x);
      const list = edges.get(key) ?? [];
      list.push([tile.y - gap / 2, tile.y + tile.height + gap / 2]);
      edges.set(key, list);
    }
  }
  const xs = [...edges.keys()];
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  let longest = 0;
  for (const [x, spans] of edges) {
    // The wall's own edges meet the loop: not a seam between frames.
    if (x <= left + 2 || x >= right - 2) continue;
    spans.sort((a, b) => a[0] - b[0]);
    let [start, end] = spans[0]!;
    for (const [from, to] of spans.slice(1)) {
      if (from <= end + 1) end = Math.max(end, to);
      else {
        longest = Math.max(longest, end - start);
        [start, end] = [from, to];
      }
    }
    longest = Math.max(longest, end - start);
  }
  return longest;
}

describe('framed gallery wall', () => {
  it('keeps every gap between frames from running straight for long', () => {
    for (const [count, seed] of [[300, 7919], [400, 104729], [250, 15485863]] as const) {
      const photos = Array.from({ length: count }, (_, index) => photo(index, seed));
      const wall = framedWall(photos);
      const seam = longestSeam(tilesOf(wall), wall.gap, wall.featuredPhotoIds);
      // The column wall it replaced ran gaps 12 to 16 columns straight.
      expect(seam / COLUMN).toBeLessThanOrEqual(6.5);
    }
  });

  it('hangs every photo once, with few repeats filling out the wall', () => {
    const photos = Array.from({ length: 300 }, (_, index) => photo(index, 7919));
    const tiles = tilesOf(framedWall(photos));
    const originals = tiles.filter((tile) => !tile.duplicate).map((tile) => tile.photoId);
    expect(new Set(originals).size).toBe(photos.length);
    expect(originals.length).toBe(photos.length);
    // Repeats are fine: the wall loops endlessly both ways (Michael,
    // 2026-11-16: "i don't think repeats are a big deal?").
    expect(tiles.length - originals.length).toBeLessThanOrEqual(photos.length * 0.15);
  });

  it('still hangs a photo too tall for the size cap at every width, rather than nothing', () => {
    // A portrait featured photo in a short box hangs small, so the size cap
    // (a share of its area) is low; a very tall portrait fits under it at
    // no width. It hangs capped, and the rest of the wall with it.
    const photos = Array.from({ length: 300 }, (_, index) => photo(index, 7919));
    const portrait = photos.find((each) => each.height > each.width)!;
    const tall = [301, 302, 303].map((index) => ({ ...photo(index, 7919, 1000), width: 2084, height: 5236, aspectRatio: 2084 / 5236 }));
    const wall = buildWallLayout({
      photos: [...photos, ...tall],
      referenceWidth: 2650,
      featuredBox: { width: 1075, height: 550 },
      featuredPhotoIds: new Set([portrait.id]),
      spacing: 'framed',
    });
    const hung = new Set(tilesOf(wall).map((tile) => tile.photoId));
    expect(hung.size).toBe(photos.length + tall.length);
  });

  it('hangs the featured photo at the middle of the wall, where it opens', () => {
    const photos = Array.from({ length: 300 }, (_, index) => photo(index, 7919));
    const wall = framedWall(photos);
    const hero = tilesOf(wall).find((tile) => wall.featuredPhotoIds.has(tile.photoId))!;
    expect(Math.abs(hero.x + hero.width / 2 - wall.worldWidth / 2)).toBeLessThan(COLUMN);
    expect(Math.abs(hero.y + hero.height / 2 - wall.contentHeight / 2)).toBeLessThan(COLUMN);
  });

  it('packs frames in close around the featured photo, small ones where needed', () => {
    for (const [count, seed] of [[300, 7919], [400, 104729], [250, 15485863]] as const) {
      const photos = Array.from({ length: count }, (_, index) => photo(index, seed));
      const wall = framedWall(photos);
      const tiles = tilesOf(wall);
      const hero = tiles.find((tile) => wall.featuredPhotoIds.has(tile.photoId))!;
      const reach = wall.gap * 1.6;
      // How much of one side has a frame hung a gap away along it.
      const covered = (near: (t: PackedTile) => boolean, along: (t: PackedTile) => [number, number], from: number, to: number) => {
        const spans = tiles
          .filter((t) => t !== hero && near(t))
          .map(along)
          .map(([a, b]): [number, number] => [Math.max(a, from), Math.min(b, to)])
          .filter(([a, b]) => b > a)
          .sort((p, q) => p[0] - q[0]);
        let total = 0;
        let at = from;
        for (const [a, b] of spans) {
          if (b > at) {
            total += b - Math.max(a, at);
            at = b;
          }
        }
        return total / (to - from);
      };
      const across = (t: PackedTile): [number, number] => [t.x, t.x + t.width];
      const down = (t: PackedTile): [number, number] => [t.y, t.y + t.height];
      const sides = [
        covered((t) => Math.abs(hero.y - (t.y + t.height)) <= reach, across, hero.x, hero.x + hero.width),
        covered((t) => Math.abs(t.y - (hero.y + hero.height)) <= reach, across, hero.x, hero.x + hero.width),
        covered((t) => Math.abs(hero.x - (t.x + t.width)) <= reach, down, hero.y, hero.y + hero.height),
        covered((t) => Math.abs(t.x - (hero.x + hero.width)) <= reach, down, hero.y, hero.y + hero.height),
      ];
      // The gaps between the frames along a side are about a tenth of it.
      for (const side of sides) expect(side).toBeGreaterThan(0.7);
    }
  });

  it('never hangs two frames closer than the gap between frames', () => {
    for (const [count, seed] of [[300, 7919], [400, 104729], [250, 15485863]] as const) {
      const photos = Array.from({ length: count }, (_, index) => photo(index, seed));
      const wall = framedWall(photos);
      const tiles = tilesOf(wall);
      let closest = Number.POSITIVE_INFINITY;
      for (let i = 0; i < tiles.length; i += 1) {
        const a = tiles[i]!;
        for (let j = i + 1; j < tiles.length; j += 1) {
          const b = tiles[j]!;
          // How far apart across, and down (negative: they overlap that way).
          const dx = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
          const dy = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
          // Side by side or one above the other: the gap between them.
          if (dy < 0) closest = Math.min(closest, dx);
          else if (dx < 0) closest = Math.min(closest, dy);
        }
      }
      expect(closest).toBeGreaterThanOrEqual(wall.gap - 0.5);
    }
  });

  it('hangs the loop\'s joins like the rest of the wall: frames across them, the gap kept', () => {
    // Michael, 2026-11-23: "on the edge it's pure seam. the genned wall
    // should be tesselated ish", of the join where the wall loops.
    for (const [count, seed] of [[300, 7919], [400, 104729], [250, 15485863]] as const) {
      const photos = Array.from({ length: count }, (_, index) => photo(index, seed));
      const wall = framedWall(photos);
      const tiles = tilesOf(wall);
      const W = wall.worldWidth;
      const H = wall.contentHeight;
      // Every photo still hangs, once.
      expect(new Set(tiles.filter((t) => !t.duplicate).map((t) => t.photoId)).size).toBe(count);
      // Across the joins, as everywhere, no two frames come closer than the gap.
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
      expect(closest).toBeGreaterThanOrEqual(wall.gap - 0.5);
      // Frames hang across each join: it never runs straight for long.
      const straightest = (axis: 'x' | 'y') => {
        const at = axis === 'y' ? H : W;
        const length = axis === 'y' ? W : H;
        const spans = tiles
          .filter((t) => (axis === 'y' ? t.y < at && t.y + t.height > at : t.x < at && t.x + t.width > at))
          .map((t): [number, number] => (axis === 'y' ? [t.x, t.x + t.width] : [t.y, t.y + t.height]))
          .sort((p, q) => p[0] - q[0]);
        if (spans.length === 0) return length;
        let longest = 0;
        let reached = spans[0]![1];
        for (const [from, to] of spans.slice(1)) {
          longest = Math.max(longest, from - reached);
          reached = Math.max(reached, to);
        }
        // Round the loop, from the last frame across to the first.
        return Math.max(longest, length - reached + spans[0]![0]);
      };
      expect(straightest('y') / COLUMN, `${count}: top/bottom join`).toBeLessThan(3.5);
      expect(straightest('x') / COLUMN, `${count}: left/right join`).toBeLessThan(3.5);
    }
  });

  it('keeps every frame close to its photo\'s shape: its mat takes up a little, never a lot', () => {
    // A mix with panoramas and squares, the shapes that used to end up in
    // frames of mostly mat to close a gap.
    for (const seed of [7919, 104729, 15485863]) {
      const photos = Array.from({ length: 220 }, (_, index) => photo(index, seed));
      const layout = framedWall(photos);
      const tiles = tilesOf(layout);
      const { worstShape, badShapes } = measureWall(tiles, {
        columnWidth: COLUMN,
        gap: layout.gap,
        featuredPhotoIds: layout.featuredPhotoIds,
        photos,
      });
      expect(worstShape).toBeLessThanOrEqual(1.31);
      expect(badShapes).toBe(0);
    }
  });

  it('hangs no photo more than twice, repeating favorites first', () => {
    for (const spacing of ['framed', 'spaced', 'none'] as const) {
      const photos = Array.from({ length: 300 }, (_, index) => photo(index, 7919));
      const layout = buildWallLayout({
        photos,
        referenceWidth: REFERENCE_WIDTH,
        featuredBox: BOX,
        featuredPhotoIds: new Set([photos[1]!.id]),
        spacing,
      });
      const tiles = tilesOf(layout);
      const uses = new Map<string, number>();
      for (const tile of tiles) uses.set(tile.photoId, (uses.get(tile.photoId) ?? 0) + 1);
      for (const p of photos) expect(uses.get(p.id) ?? 0).toBeGreaterThanOrEqual(1);
      expect(Math.max(...uses.values())).toBeLessThanOrEqual(2);
      const repeated = tiles.filter((tile) => tile.duplicate);
      if (repeated.length === 0) continue;
      const starred = new Set(photos.filter((p) => p.starred).map((p) => p.id));
      // Favorites are a ninth of the photos; they lead the repeats.
      const share = repeated.filter((tile) => starred.has(tile.photoId)).length / repeated.length;
      expect(share).toBeGreaterThan(starred.size / photos.length);
    }
  });

  it('lays out a large selection quickly', () => {
    const photos = Array.from({ length: 2000 }, (_, index) => photo(index, 7919));
    const started = performance.now();
    const wall = framedWall(photos);
    expect(performance.now() - started).toBeLessThan(3000);
    expect(tilesOf(wall).filter((tile) => !tile.duplicate)).toHaveLength(photos.length);
  });

  it('hangs the loop\'s joins on a large album whose trial hanging took frames down', () => {
    // Its featured photos lead to frames being taken down before the joins
    // are hung; those were then looked up at stale places and the wall
    // never drew (2022/New York, 2026-12-03).
    const photos = createLoopJoinCrashAlbum();
    const referenceWidth = 900;
    const side = featuredBoxSide(referenceWidth);
    const wall = buildWallLayout({
      photos,
      referenceWidth,
      featuredBox: { width: side, height: side },
      featuredPhotoIds: new Set(photos.filter((p) => p.featured).map((p) => p.id)),
      spacing: 'framed',
    });
    expect(new Set(tilesOf(wall).map((tile) => tile.photoId))).toEqual(new Set(photos.map((p) => p.id)));
  });
});
