import { describe, expect, it } from 'vitest';
import type { PhotoQueryRecord } from '../../../../../shared/api/photos.js';
import {
  COLUMN_CLEARANCE,
  COLUMN_PITCH,
  COLUMN_RADIUS,
  HALL_BAY_LENGTH,
  HALL_MIN_BAYS,
  HALL_MOSAIC_BOTTOM,
  HALL_MOSAIC_HEIGHT,
  HALL_WIDTH,
  buildHallLayout,
  hallBayStart,
  hallFrameGeometry,
  loopDelta,
  repeatHallLayout,
  splitPhotosBetweenWalls,
  type HallTile,
} from '../hallLayout.js';
import {
  dollyWalker,
  railHeading,
  stepWalker,
  startingWalker,
  wrapLap,
  NO_WALK_INPUT,
  WALK_SPEED,
} from '../hallMotion.js';
import { LOAD_RADIUS, MODAL_TIER_BUDGET, planHallTextures } from '../hallTextures.js';
import { measureHoles } from '../../layout/wallMetrics.js';
import { bendAngle, bendPoint, ringRadius, ringRepeats, RING_MIN_RADIUS } from '../hallShape.js';

function photo(index: number, overrides: Partial<PhotoQueryRecord> = {}): PhotoQueryRecord {
  const shape = index % 5;
  const [width, height] = shape === 0 ? [2000, 3000] : shape === 3 ? [3000, 3000] : shape === 4 ? [4000, 2000] : [3000, 2000];
  const album = overrides.directoryPath ?? 'a';
  return {
    id: `p${index}`,
    relativePath: `${album}/p${index}.jpg`,
    directoryPath: album,
    filename: `p${index}.jpg`,
    width,
    height,
    aspectRatio: width / height,
    fileSize: 1,
    mtimeMs: 1,
    year: 2024,
    yearSource: 'top-level',
    ...overrides,
  };
}

/** Three albums of different sizes, with favorites and a featured photo each. */
function library(): PhotoQueryRecord[] {
  const albums = [
    { name: '2024/alps', count: 160 },
    { name: '2024/coast', count: 90 },
    { name: '2024/city', count: 130 },
  ];
  let index = 0;
  return albums.flatMap(({ name, count }) =>
    Array.from({ length: count }, (_, position) => {
      const current = index;
      index += 1;
      return photo(current, {
        directoryPath: name,
        starred: position % 9 === 4,
        featured: position === 10,
      });
    }),
  );
}

const sides = ['left', 'right'] as const;
const gapHalf = ((HALL_MOSAIC_HEIGHT / 6) * 0.12) / 2;
const bayOf = (tile: HallTile): number => Math.floor(tile.along / COLUMN_PITCH);

describe('splitPhotosBetweenWalls', () => {
  it('splits favorites evenly between the walls, wherever they fall in the order', () => {
    const photos = [0, 1, 2, 3, 4, 5, 6, 7].map((index) =>
      photo(index, { starred: ![1, 5].includes(index) }),
    );
    const { left, right } = splitPhotosBetweenWalls(photos);
    expect(left.filter((p) => p.starred)).toHaveLength(3);
    expect(right.filter((p) => p.starred)).toHaveLength(3);
    expect(left.length + right.length).toBe(photos.length);
  });
});

describe('buildHallLayout', () => {
  const photos = library();
  const layout = buildHallLayout(photos);
  const originals = layout.tiles.filter((tile) => !tile.duplicate);

  it('hangs every photo exactly once, with favorites split between the walls', () => {
    expect(originals.map((tile) => tile.photoId).sort()).toEqual(photos.map((p) => p.id).sort());
    const left = originals.filter((tile) => tile.side === 'left' && tile.starred).length;
    const right = originals.filter((tile) => tile.side === 'right' && tile.starred).length;
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
    expect(left + right).toBe(photos.filter((p) => p.starred).length);
  });

  it('is one lap of whole bays, with a pair of columns at the start of each', () => {
    const bays = layout.length / COLUMN_PITCH;
    expect(Number.isInteger(Math.round(bays * 1e6) / 1e6)).toBe(true);
    expect(bays).toBeGreaterThanOrEqual(HALL_MIN_BAYS);
    expect(layout.columns).toEqual(Array.from({ length: bays }, (_, index) => index * COLUMN_PITCH));
  });

  it('keeps frames inside the mosaic band, inside a bay, clear of the columns', () => {
    for (const tile of layout.tiles) {
      expect(tile.bottom).toBeGreaterThanOrEqual(HALL_MOSAIC_BOTTOM - 1e-6);
      expect(tile.bottom + tile.height).toBeLessThanOrEqual(HALL_MOSAIC_BOTTOM + HALL_MOSAIC_HEIGHT + 1e-6);
      const start = hallBayStart(bayOf(tile));
      expect(tile.along).toBeGreaterThanOrEqual(start - 1e-6);
      expect(tile.along + tile.length).toBeLessThanOrEqual(start + HALL_BAY_LENGTH + 1e-6);
      expect(start - bayOf(tile) * COLUMN_PITCH).toBeCloseTo(COLUMN_RADIUS + COLUMN_CLEARANCE, 9);
    }
  });

  it('never overlaps frames, and leaves a gap between neighbours', () => {
    for (const side of sides) {
      const tiles = layout.tiles.filter((tile) => tile.side === side);
      for (let a = 0; a < tiles.length; a += 1) {
        for (let b = a + 1; b < tiles.length; b += 1) {
          const p = tiles[a]!;
          const q = tiles[b]!;
          const alongGap = Math.max(q.along - (p.along + p.length), p.along - (q.along + q.length));
          const upGap = Math.max(q.bottom - (p.bottom + p.height), p.bottom - (q.bottom + q.height));
          expect(Math.max(alongGap, upGap)).toBeGreaterThan(0.05);
        }
      }
    }
  });

  it('fills every bay flush to both its columns, at every height', () => {
    const bays = layout.columns.length;
    for (const side of sides) {
      for (let bay = 0; bay < bays; bay += 1) {
        const tiles = layout.tiles.filter((tile) => tile.side === side && bayOf(tile) === bay);
        for (let step = 1; step < 20; step += 1) {
          const height = HALL_MOSAIC_BOTTOM + (HALL_MOSAIC_HEIGHT * step) / 20;
          const across = tiles.filter((tile) => tile.bottom - gapHalf <= height && tile.bottom + tile.height + gapHalf >= height);
          expect(Math.min(...across.map((tile) => tile.along))).toBeCloseTo(hallBayStart(bay) + gapHalf, 3);
          expect(Math.max(...across.map((tile) => tile.along + tile.length))).toBeCloseTo(
            hallBayStart(bay) + HALL_BAY_LENGTH - gapHalf,
            3,
          );
        }
      }
    }
  });

  it('frames every photo uncropped at its own shape, and large in its frame', () => {
    for (const tile of layout.tiles) {
      const { photo: rect, moulding } = hallFrameGeometry(tile, 'baroque', 'frame');
      expect(rect.width / rect.height).toBeCloseTo(tile.sourceWidth / tile.sourceHeight, 6);
      expect(rect.x).toBeGreaterThanOrEqual(moulding - 1e-9);
      expect(rect.x + rect.width).toBeLessThanOrEqual(tile.length - moulding + 1e-9);
      // Mats take up the difference between a frame and its photo, as on a
      // framed wall, so a photo can sit in a generous mat, but never a tiny one.
      expect((rect.width * rect.height) / (tile.length * tile.height)).toBeGreaterThan(0.15);
    }
  });

  it('leaves no holes of bare wall in any bay, as on a framed wall', () => {
    const column = HALL_MOSAIC_HEIGHT / 6;
    for (const side of sides) {
      for (let bay = 0; bay < layout.columns.length; bay += 1) {
        // Back to cells (frames sit half a gap in), in the packer's units: centimeters, turned.
        const cells = layout.tiles
          .filter((tile) => tile.side === side && bayOf(tile) === bay)
          .map((tile) => ({
            photoId: tile.photoId,
            x: (tile.bottom - HALL_MOSAIC_BOTTOM - gapHalf) * 100,
            y: (tile.along - hallBayStart(bay) - gapHalf) * 100,
            width: (tile.height + 2 * gapHalf) * 100,
            height: (tile.length + 2 * gapHalf) * 100,
            sourceWidth: tile.sourceHeight,
            sourceHeight: tile.sourceWidth,
            lane: 0,
            mosaic: 0,
          }));
        expect(measureHoles(cells, column * 100).holes).toBe(0);
      }
    }
  });

  it("keeps each album to its own stretch of wall, in the wall's order", () => {
    for (const side of sides) {
      const middles = ['2024/alps', '2024/coast', '2024/city'].map((album) => {
        const along = originals
          .filter((tile) => tile.side === side && tile.photoId && photos.find((p) => p.id === tile.photoId)!.directoryPath === album)
          .map((tile) => tile.along)
          .sort((a, b) => a - b);
        return along[Math.floor(along.length / 2)]!;
      });
      expect(middles[0]).toBeLessThan(middles[1]!);
      expect(middles[1]).toBeLessThan(middles[2]!);
    }
  });

  it("hangs each album's featured photo as a large hero frame, alternating walls", () => {
    const heroes = layout.tiles.filter((tile) => tile.featured);
    expect(heroes.map((tile) => tile.photoId).sort()).toEqual(
      photos.filter((p) => p.featured).map((p) => p.id).sort(),
    );
    for (const hero of heroes) expect(hero.height).toBeGreaterThan(2 * (HALL_MOSAIC_HEIGHT / 6));
    expect(new Set(heroes.map((tile) => tile.side)).size).toBe(2);
  });

  it("hangs favorites larger, and nearer their album's hero than other photos", () => {
    const area = (tile: HallTile) => tile.length * tile.height;
    const plain = originals.filter((tile) => !tile.starred && !tile.featured);
    const favorites = originals.filter((tile) => tile.starred);
    const mean = (list: HallTile[], value: (tile: HallTile) => number) =>
      list.reduce((sum, tile) => sum + value(tile), 0) / list.length;
    expect(mean(favorites, area)).toBeGreaterThan(1.3 * mean(plain, area));
    const heroAlong = new Map(
      layout.tiles
        .filter((tile) => tile.featured)
        .map((tile) => [photos.find((p) => p.id === tile.photoId)!.directoryPath, tile.along + tile.length / 2]),
    );
    const distance = (tile: HallTile) => {
      const album = photos.find((p) => p.id === tile.photoId)!.directoryPath;
      return Math.abs(tile.along + tile.length / 2 - heroAlong.get(album)!);
    };
    expect(mean(favorites, distance)).toBeLessThan(mean(plain, distance));
  });

  it('tops a short library up to the shortest lap with repeats', () => {
    const small = buildHallLayout(Array.from({ length: 30 }, (_, index) => photo(index)));
    expect(small.length).toBeCloseTo(HALL_MIN_BAYS * COLUMN_PITCH, 9);
    expect(small.tiles.filter((tile) => !tile.duplicate)).toHaveLength(30);
    expect(small.tiles.some((tile) => tile.duplicate)).toBe(true);
    expect(new Set(small.tiles.map((tile) => tile.key)).size).toBe(small.tiles.length);
  });

  it('repeats a hall end to end, keeping tile keys unique and favorites counted once', () => {
    const twice = repeatHallLayout(layout, 2);
    expect(twice.length).toBeCloseTo(layout.length * 2, 9);
    expect(new Set(twice.tiles.map((tile) => tile.key)).size).toBe(twice.tiles.length);
    expect(twice.tiles.filter((tile) => tile.starred)).toHaveLength(layout.tiles.filter((tile) => tile.starred).length);
    expect(twice.columns).toHaveLength(layout.columns.length * 2);
  });
});

describe('loop math', () => {
  it('measures the short way round', () => {
    expect(loopDelta(1, 99, 100)).toBeCloseTo(2, 9);
    expect(loopDelta(99, 1, 100)).toBeCloseTo(-2, 9);
    expect(loopDelta(-1, -99, 100)).toBeCloseTo(-2, 9);
  });

  it('keeps the walker on the lap', () => {
    expect(wrapLap(0.5, 100)).toBeCloseTo(-99.5, 9);
    expect(wrapLap(-100.5, 100)).toBeCloseTo(-0.5, 9);
    expect(wrapLap(-100, 100)).toBe(0);
  });
});

describe('walking on the rail', () => {
  const forward = { ...NO_WALK_INPUT, forward: true };
  const back = { ...NO_WALK_INPUT, back: true };

  it('walks down the hall when facing in, easing up to walking speed', () => {
    let walker = startingWalker();
    const start = walker.z;
    for (let i = 0; i < 120; i += 1) walker = stepWalker(walker, forward, 0, 1 / 60, 100);
    expect(walker.z).toBeLessThan(start - 2);
    expect(-walker.vz).toBeCloseTo(WALK_SPEED, 1);
  });

  it('heads whichever way down the hall the walker faces, never sideways', () => {
    // Facing back up the hall, forward heads back.
    expect(railHeading(Math.PI)).toBe(1);
    expect(railHeading(0)).toBe(-1);
    // Looking at a wall, slightly down the hall, still walks down it.
    expect(railHeading(Math.PI / 2 - 0.1)).toBe(-1);
    let walker = startingWalker();
    for (let i = 0; i < 60; i += 1) walker = stepWalker(walker, forward, Math.PI, 1 / 60, 100);
    expect(walker.z).toBeGreaterThan(startingWalker().z);
  });

  it('loops: walking back past the start comes in at the far end', () => {
    let walker = { z: -1, vz: 0 };
    for (let i = 0; i < 60; i += 1) walker = stepWalker(walker, back, 0, 1 / 60, 100);
    expect(walker.z).toBeLessThan(-97);
    for (let i = 0; i < 120; i += 1) walker = stepWalker(walker, forward, 0, 1 / 60, 100);
    expect(walker.z).toBeGreaterThan(-5);
  });

  it('glides a pinch along the rail, the way the walker faces', () => {
    const start = startingWalker();
    expect(dollyWalker(start, 3, 0, 100).z).toBeCloseTo(start.z - 3, 9);
    expect(dollyWalker(start, 3, Math.PI, 100).z).toBeCloseTo(start.z + 3, 9);
    expect(dollyWalker(start, start.z - 1, 0, 100).z).toBeCloseTo(-99, 9);
  });

  it('comes to rest after the keys are released', () => {
    let walker = { z: -10, vz: -WALK_SPEED };
    for (let i = 0; i < 240; i += 1) walker = stepWalker(walker, NO_WALK_INPUT, 0, 1 / 60, 100);
    expect(walker.vz).toBe(0);
  });
});

describe('planHallTextures', () => {
  // Long enough that most of the hall is out of range.
  const layout = buildHallLayout(Array.from({ length: 1600 }, (_, index) => photo(index)));
  // Standing near the left wall, where photos are close enough for the large tier.
  const eye = { x: -1.5, y: 1.7, z: -30 };

  it('loads only nearby photos, nearest first, with a few large ones up close', () => {
    const plan = planHallTextures(layout.tiles, eye, new Map(), layout.length);
    expect(plan.tiers.size).toBeGreaterThan(0);
    expect(plan.tiers.size).toBeLessThan(layout.tiles.length);
    const modal = [...plan.tiers.values()].filter((tier) => tier === 'modal');
    expect(modal.length).toBeGreaterThan(0);
    expect(modal.length).toBeLessThanOrEqual(MODAL_TIER_BUDGET);
    expect(plan.tiers.get(plan.queue[0]!)).toBe('modal');
  });

  it('counts photos across the join as near', () => {
    const atStart = { x: 0, y: 1.7, z: -1 };
    const plan = planHallTextures(layout.tiles, atStart, new Map(), layout.length);
    const pastEnd = layout.tiles.filter((tile) => tile.along > layout.length - LOAD_RADIUS / 2);
    expect(pastEnd.some((tile) => plan.tiers.has(tile.key))).toBe(true);
  });

  it('keeps a loaded photo at its tier instead of re-queuing it', () => {
    const first = planHallTextures(layout.tiles, eye, new Map(), layout.length);
    const second = planHallTextures(layout.tiles, eye, new Map(first.tiers), layout.length);
    expect(second.queue).toEqual([]);
  });

  it('steps large textures back down once the walker has moved on', () => {
    const first = planHallTextures(layout.tiles, eye, new Map(), layout.length);
    const later = planHallTextures(layout.tiles, { ...eye, z: eye.z - 40 }, new Map(first.tiers), layout.length);
    for (const [id, tier] of first.tiers) {
      if (tier !== 'modal' || !later.tiers.has(id)) continue;
      expect(later.tiers.get(id)).toBe('wall');
    }
  });
});

describe('ring', () => {
  const lap = 600;
  const radius = ringRadius(lap);

  it('leaves the start of the hall where it is, facing down the hall', () => {
    expect(bendPoint(1.5, 2, 0, radius)).toEqual({ x: 1.5, y: 2, z: 0 });
    const ahead = bendPoint(0, 0, -0.01, radius);
    expect(ahead.z).toBeLessThan(0);
    expect(Math.abs(ahead.x)).toBeLessThan(1e-5);
  });

  it('comes round to the start after one lap, having turned a full circle', () => {
    const end = bendPoint(0, 0, -lap, radius);
    expect(end.x).toBeCloseTo(0, 6);
    expect(end.z).toBeCloseTo(0, 6);
    expect(bendAngle(-lap, radius)).toBeCloseTo(2 * Math.PI, 9);
  });

  it('curves gently, never tighter than the minimum radius', () => {
    expect(ringRepeats(600)).toBe(1);
    expect(ringRadius(600 * ringRepeats(600))).toBeGreaterThanOrEqual(RING_MIN_RADIUS);
    expect(ringRadius(47.5 * ringRepeats(47.5))).toBeGreaterThanOrEqual(RING_MIN_RADIUS);
  });

  it('keeps the walls the hall width apart all the way round', () => {
    for (const z of [-10, -150, -300, -450]) {
      const left = bendPoint(-HALL_WIDTH / 2, 0, z, radius);
      const right = bendPoint(HALL_WIDTH / 2, 0, z, radius);
      expect(Math.hypot(left.x - right.x, left.z - right.z)).toBeCloseTo(HALL_WIDTH, 6);
    }
  });
});
