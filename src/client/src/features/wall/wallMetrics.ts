// Measures of how well a wall is hung, for the packer visualizer
// (tools/packer-visualizer), the packer report (scripts/packer-report.ts)
// and the layout tests: seams, where favorites hang, how well frames fit
// their photos. Pure; lengths in usual column widths.

import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import type { PackedTile } from './packer.js';

/** A straight gap between frames: vertical (at an x) or horizontal (at a y). */
export interface Seam {
  axis: 'vertical' | 'horizontal';
  /** The gap's position across it, wall px. */
  at: number;
  /** Where it starts and ends along it, wall px. */
  from: number;
  to: number;
  /** Its length in usual column widths. */
  columns: number;
}

export interface WallMetrics {
  tiles: number;
  repeats: number;
  longestVertical: number;
  longestHorizontal: number;
  /** Seams longer than `seamLimit` columns, per 100 photos. */
  seamsOverLimit: number;
  /** Favorites by distance from the featured photo (or the middle): share of photos nearer. */
  favoriteMedianRank: number | null;
  favoriteWorstRank: number | null;
  /** Median favorite area over median other photo area. */
  favoriteAreaRatio: number | null;
  /** Share of frames whose shape is more than 30% off their photo's. */
  shapeMismatch: number;
  /** The smallest frame, in square columns. */
  smallestFrame: number;
  /** The largest other frame as a share of the featured photo's area. */
  largestVsFeatured: number | null;
}

export interface MeasureOptions {
  columnWidth: number;
  gap: number;
  featuredPhotoIds: ReadonlySet<string>;
  photos: readonly PhotoQueryRecord[];
  /** Seams counted in `seamsOverLimit` run longer than this, in columns. */
  seamLimit?: number;
}

/**
 * Every straight gap between frames, longest first. Frame edges a gap
 * apart (one each side of it) are on the same line; a gap continues while
 * the frames along it touch end to end. The wall's own outer edges (where
 * it loops) and a featured photo's sides aren't counted.
 */
export function measureSeams(
  tiles: readonly PackedTile[],
  options: Pick<MeasureOptions, 'columnWidth' | 'gap' | 'featuredPhotoIds'>,
): Seam[] {
  const { gap, columnWidth } = options;
  const seams: Seam[] = [];
  for (const axis of ['vertical', 'horizontal'] as const) {
    const lines = new Map<number, Array<[number, number]>>();
    for (const tile of tiles) {
      if (options.featuredPhotoIds.has(tile.photoId)) continue;
      const [start, end, along0, along1] =
        axis === 'vertical'
          ? [tile.x, tile.x + tile.width, tile.y, tile.y + tile.height]
          : [tile.y, tile.y + tile.height, tile.x, tile.x + tile.width];
      for (const at of [start - gap / 2, end + gap / 2]) {
        const key = Math.round(at);
        const spans = lines.get(key) ?? [];
        spans.push([along0 - gap / 2, along1 + gap / 2]);
        lines.set(key, spans);
      }
    }
    const keys = [...lines.keys()];
    const low = Math.min(...keys);
    const high = Math.max(...keys);
    for (const [at, spans] of lines) {
      if (at <= low + 2 || at >= high - 2) continue;
      spans.sort((a, b) => a[0] - b[0]);
      let [from, to] = spans[0]!;
      const close = () => seams.push({ axis, at, from, to, columns: (to - from) / columnWidth });
      for (const [a, b] of spans.slice(1)) {
        if (a <= to + 1) to = Math.max(to, b);
        else {
          close();
          [from, to] = [a, b];
        }
      }
      close();
    }
  }
  return seams.sort((a, b) => b.columns - a.columns);
}

export function measureWall(
  tiles: readonly PackedTile[],
  options: MeasureOptions,
): WallMetrics & { seams: Seam[] } {
  const seams = measureSeams(tiles, options);
  const byId = new Map(options.photos.map((photo) => [photo.id, photo]));
  const originals = tiles.filter((tile) => !tile.duplicate);
  const featured = originals.filter((tile) => options.featuredPhotoIds.has(tile.photoId));
  const others = originals.filter((tile) => !options.featuredPhotoIds.has(tile.photoId));
  const drawn = (tile: PackedTile) =>
    Math.max(0, tile.width - options.gap) * Math.max(0, tile.height - options.gap);
  const center = featured[0]
    ? { x: featured[0].x + featured[0].width / 2, y: featured[0].y + featured[0].height / 2 }
    : centerOf(tiles);
  const distance = (tile: PackedTile) =>
    Math.hypot(tile.x + tile.width / 2 - center.x, tile.y + tile.height / 2 - center.y);
  const byDistance = others.map(distance).sort((a, b) => a - b);
  const rank = (tile: PackedTile) =>
    byDistance.findIndex((d) => d >= distance(tile)) / Math.max(1, byDistance.length);
  const favorites = others.filter((tile) => byId.get(tile.photoId)?.starred);
  const ordinary = others.filter((tile) => !byId.get(tile.photoId)?.starred);
  const ranks = favorites.map(rank).sort((a, b) => a - b);
  const mismatched = others.filter((tile) => {
    const photo = byId.get(tile.photoId);
    if (!photo) return false;
    const a = photo.width / Math.max(1, photo.height);
    const c = tile.width / Math.max(1, tile.height);
    return Math.max(a / c, c / a) > 1.3;
  }).length;
  const limit = options.seamLimit ?? 2.5;
  const featuredArea = featured.length > 0 ? Math.min(...featured.map(drawn)) : 0;
  return {
    seams,
    tiles: tiles.length,
    repeats: tiles.length - originals.length,
    longestVertical: seams.find((seam) => seam.axis === 'vertical')?.columns ?? 0,
    longestHorizontal: seams.find((seam) => seam.axis === 'horizontal')?.columns ?? 0,
    seamsOverLimit: (100 * seams.filter((seam) => seam.columns > limit).length) / Math.max(1, tiles.length),
    favoriteMedianRank: ranks.length > 0 ? ranks[Math.floor(ranks.length / 2)]! : null,
    favoriteWorstRank: ranks.length > 0 ? ranks[ranks.length - 1]! : null,
    favoriteAreaRatio:
      favorites.length > 0 && ordinary.length > 0
        ? median(favorites.map(drawn)) / Math.max(1, median(ordinary.map(drawn)))
        : null,
    shapeMismatch: mismatched / Math.max(1, others.length),
    smallestFrame:
      others.length > 0 ? Math.min(...others.map(drawn)) / (options.columnWidth * options.columnWidth) : 0,
    largestVsFeatured:
      featuredArea > 0 && others.length > 0 ? Math.max(...others.map(drawn)) / featuredArea : null,
  };
}

function centerOf(tiles: readonly PackedTile[]): { x: number; y: number } {
  const right = Math.max(...tiles.map((tile) => tile.x + tile.width));
  const bottom = Math.max(...tiles.map((tile) => tile.y + tile.height));
  return { x: right / 2, y: bottom / 2 };
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}
