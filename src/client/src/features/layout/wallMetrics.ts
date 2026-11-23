// Measures of how well a wall is hung, for the packer visualizer
// (tools/packer-visualizer), the packer report (scripts/packer-report.ts)
// and the layout tests: seams, where favorites hang, how well frames fit
// their photos. Pure; lengths in usual column widths.

import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import type { PackedTile } from './packer.js';
import { framedCellAspect } from './wallSpacing.js';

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
  /**
   * The frame furthest off its photo's shape, as a ratio of at least 1: the
   * frame against the photo framed with an even band (moulding and mat), so
   * a properly framed photo is 1 and only extra mat counts.
   */
  worstShape: number;
  /** Frames more than 1.3× off their photo's framed shape (the packer's limit), per 100 frames. */
  badShapes: number;
  /** The biggest patch of bare wall, in square columns. */
  largestHole: number;
  /** Bare-wall patches bigger than a fifth of a square column, per 100 photos. */
  holes: number;
  /** Where those patches are (their bounding boxes, wall px). */
  holeBoxes: Array<{ x: number; y: number; width: number; height: number; area: number }>;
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
  /**
   * The wall's size where it loops: frames crossing its right or bottom
   * edge cover the far side too, so the wall there isn't bare.
   */
  loop?: { width: number; height: number };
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
  const offShape = others.map((tile) => {
    const photo = byId.get(tile.photoId);
    if (!photo) return 1;
    // Tiles are drawn a gap smaller than their cells; framedCellAspect takes the cells.
    const framed = framedCellAspect(photo, tile.width + options.gap, options.gap);
    const c = (tile.width + options.gap) / Math.max(1, tile.height + options.gap);
    return Math.max(framed / c, c / framed);
  });
  const mismatched = offShape.filter((ratio) => ratio > 1.3).length;
  const limit = options.seamLimit ?? 2.5;
  const featuredArea = featured.length > 0 ? Math.min(...featured.map(drawn)) : 0;
  return {
    seams,
    tiles: tiles.length,
    repeats: tiles.length - originals.length,
    longestVertical: seams.find((seam) => seam.axis === 'vertical')?.columns ?? 0,
    longestHorizontal: seams.find((seam) => seam.axis === 'horizontal')?.columns ?? 0,
    seamsOverLimit: (100 * seams.filter((seam) => seam.columns > limit).length) / Math.max(1, tiles.length),
    ...measureHoles(tiles, options.columnWidth, undefined, options.loop),
    favoriteMedianRank: ranks.length > 0 ? ranks[Math.floor(ranks.length / 2)]! : null,
    favoriteWorstRank: ranks.length > 0 ? ranks[ranks.length - 1]! : null,
    favoriteAreaRatio:
      favorites.length > 0 && ordinary.length > 0
        ? median(favorites.map(drawn)) / Math.max(1, median(ordinary.map(drawn)))
        : null,
    shapeMismatch: mismatched / Math.max(1, others.length),
    worstShape: offShape.length > 0 ? Math.max(...offShape) : 1,
    badShapes: (100 * offShape.filter((ratio) => ratio > 1.31).length) / Math.max(1, others.length),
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

/**
 * Bare wall between frames: a sixteenth-of-a-column raster of the wall,
 * where a raster cell counts as bare when it and every cell around it are
 * outside all frames (so a featured photo's thin margin in its cells and
 * the even gap inside frames don't count). Patches are the bare cells
 * that touch.
 */
export function measureHoles(
  tiles: readonly PackedTile[],
  columnWidth: number,
  /** Patches smaller than this (square columns) aren't counted. */
  minArea = 0.2,
  /** The wall's size where it loops (see MeasureOptions.loop). */
  loop?: { width: number; height: number },
): { largestHole: number; holes: number; holeBoxes: Array<{ x: number; y: number; width: number; height: number; area: number }> } {
  if (tiles.length === 0 || !(columnWidth > 0)) return { largestHole: 0, holes: 0, holeBoxes: [] };
  const step = columnWidth / 16;
  let width = 0;
  let height = 0;
  for (const tile of tiles) {
    width = Math.max(width, tile.x + tile.width);
    height = Math.max(height, tile.y + tile.height);
  }
  if (loop) {
    width = loop.width;
    height = loop.height;
  }
  const cols = Math.ceil(width / step);
  const rows = Math.ceil(height / step);
  const covered = new Uint8Array(cols * rows);
  for (const tile of tiles) {
    const x0 = Math.floor(tile.x / step + 0.25);
    const x1 = Math.ceil((tile.x + tile.width) / step - 0.25);
    const y0 = Math.floor(tile.y / step + 0.25);
    const y1 = Math.ceil((tile.y + tile.height) / step - 0.25);
    if (loop) {
      // Through the loop, a frame past an edge covers the far side.
      for (let y = y0; y < y1; y += 1) {
        const row = ((y % rows) + rows) % rows;
        for (let x = x0; x < x1; x += 1) covered[row * cols + (((x % cols) + cols) % cols)] = 1;
      }
      continue;
    }
    for (let y = Math.max(0, y0); y < Math.min(rows, y1); y += 1) {
      covered.fill(1, y * cols + Math.max(0, x0), y * cols + Math.min(cols, x1));
    }
  }
  const bare = new Uint8Array(cols * rows);
  const at = (x: number, y: number) =>
    loop ? covered[(((y % rows) + rows) % rows) * cols + (((x % cols) + cols) % cols)] : covered[y * cols + x];
  // Without a loop the wall's outer cells aren't judged (nothing lies past them).
  const inset = loop ? 0 : 1;
  for (let y = inset; y < rows - inset; y += 1) {
    for (let x = inset; x < cols - inset; x += 1) {
      let empty = true;
      for (let dy = -1; dy <= 1 && empty; dy += 1) {
        for (let dx = -1; dx <= 1 && empty; dx += 1) if (at(x + dx, y + dy)) empty = false;
      }
      if (empty) bare[y * cols + x] = 1;
    }
  }
  let largest = 0;
  let count = 0;
  const holeBoxes: Array<{ x: number; y: number; width: number; height: number; area: number }> = [];
  const stack: number[] = [];
  for (let start = 0; start < bare.length; start += 1) {
    if (bare[start] !== 1) continue;
    bare[start] = 2;
    stack.push(start);
    let size = 0;
    let bx0 = cols;
    let by0 = rows;
    let bx1 = 0;
    let by1 = 0;
    while (stack.length > 0) {
      const at = stack.pop()!;
      size += 1;
      const x = at % cols;
      const y = Math.floor(at / cols);
      bx0 = Math.min(bx0, x);
      by0 = Math.min(by0, y);
      bx1 = Math.max(bx1, x + 1);
      by1 = Math.max(by1, y + 1);
      for (const next of [at - 1, at + 1, at - cols, at + cols]) {
        if (next < 0 || next >= bare.length || bare[next] !== 1) continue;
        if ((next === at - 1 && x === 0) || (next === at + 1 && x === cols - 1)) continue;
        bare[next] = 2;
        stack.push(next);
      }
    }
    // Back to square columns, counting the eroded rim.
    const area = size / 256;
    largest = Math.max(largest, area);
    if (area > minArea) {
      count += 1;
      // Back out by the eroded rim.
      holeBoxes.push({ x: (bx0 - 1) * step, y: (by0 - 1) * step, width: (bx1 - bx0 + 2) * step, height: (by1 - by0 + 2) * step, area });
    }
  }
  return { largestHole: largest, holes: (100 * count) / tiles.length, holeBoxes };
}
