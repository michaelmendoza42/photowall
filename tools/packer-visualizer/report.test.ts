// The packer report: lays out a fixed set of walls (synthetic, and library
// albums from a running server when one answers at VIZ_API) at several
// screen sizes and prints the visualizer's measures for each, with a score
// to compare changes by (lower is better). npm run report:packer
import { it } from 'vitest';
import type { PhotoQueryRecord } from '../../src/shared/api/photos.js';
import { buildWallLayout, featuredBoxSide } from '../../src/client/src/features/layout/wallLayout.js';
import { measureWall } from '../../src/client/src/features/layout/wallMetrics.js';
import { computeWorldWidth, WORLD_WIDTH_MIN } from '../../src/client/src/features/layout/worldWidth.js';

const API = process.env['VIZ_API'] ?? 'http://127.0.0.1:5200';
const SCREENS: Array<[number, number]> = [
  [390, 844],
  [1440, 900],
  [2560, 1400],
];
const LIBRARY_SETS: Record<string, string[]> = {
  'gem-lake': ['2019/Gem Lake 2019'],
  'new-york-june-17': ['2022/New York - Edited Timezone/June 17'],
  'default-view': ['2022/New York - Edited Timezone', '2023/feb 2023 - hong kong', '2024/hong kong 2024'],
};

function synthetic(count: number, favoriteEvery: number, seed: number): PhotoQueryRecord[] {
  return Array.from({ length: count }, (_, index) => {
    const r = (index * seed) % 100;
    const [width, height] = r < 62 ? [6000, 4000] : r < 92 ? [4000, 6000] : r < 97 ? [3000, 3000] : [6000, 2000];
    return {
      ...(favoriteEvery > 0 && index % favoriteEvery === 0 ? { starred: true } : {}),
      ...(index === 1 ? { featured: true } : {}),
      id: `p${index}`,
      relativePath: `synthetic/${index}.jpg`,
      directoryPath: 'synthetic',
      filename: `${index}.jpg`,
      width,
      height,
      aspectRatio: width / height,
      fileSize: 1,
      mtimeMs: 0,
      year: 2024,
      yearSource: 'top-level',
    };
  });
}

async function library(folders: string[]): Promise<PhotoQueryRecord[] | null> {
  try {
    const photos: PhotoQueryRecord[] = [];
    let cursor: string | null = null;
    do {
      const params = new URLSearchParams({ limit: '1000' });
      for (const folder of folders) params.append('folder', folder);
      if (cursor) params.set('cursor', cursor);
      const response = await fetch(`${API}/api/photos?${params}`);
      if (!response.ok) return null;
      const body = (await response.json()) as { photos: PhotoQueryRecord[]; nextCursor: string | null };
      photos.push(...body.photos);
      cursor = body.nextCursor;
    } while (cursor);
    return photos;
  } catch {
    return null;
  }
}

it('reports how well the framed wall is hung', async () => {
  const sets: Record<string, PhotoQueryRecord[]> = {
    'synthetic-300': synthetic(300, 9, 7919),
    'synthetic-400': synthetic(400, 12, 104729),
    'synthetic-250': synthetic(250, 6, 15485863),
  };
  for (const [name, folders] of Object.entries(LIBRARY_SETS)) {
    const photos = await library(folders);
    if (photos?.length) sets[name] = photos;
  }
  const spacing = (process.env['SPACING'] ?? 'framed') as 'framed' | 'spaced' | 'none';
  const rows: string[] = [];
  const scores: number[] = [];
  // SETS=gem-lake,synthetic-300 limits the run to those walls.
  const only = process.env['SETS']?.split(',');
  for (const [name, photos] of Object.entries(sets)) {
    if (only && !only.includes(name)) continue;
    for (const [vw] of SCREENS) {
      const referenceWidth = Math.max(WORLD_WIDTH_MIN, Math.ceil(computeWorldWidth(vw) / 50) * 50);
      const columnWidth = (referenceWidth * 0.75) / 5;
      const featuredPhotoIds = new Set(photos.filter((p) => p.featured).map((p) => p.id));
      const started = performance.now();
      const layout = buildWallLayout({
        photos,
        referenceWidth,
        featuredBox: { width: featuredBoxSide(referenceWidth), height: featuredBoxSide(referenceWidth) },
        featuredPhotoIds,
        spacing,
        framedPacker: process.env['PACKER'] === 'gallery' ? 'gallery' : 'spiral',
      });
      const ms = performance.now() - started;
      const m = measureWall(
        layout.rows.flatMap((r) => r.tiles),
        { columnWidth, gap: layout.gap, featuredPhotoIds: layout.featuredPhotoIds, photos, loop: { width: layout.worldWidth, height: layout.contentHeight } },
      );
      // Lower is better: the worst seam either way, how many run long, and
      // penalties for favorites far out or small, frames off their photo's
      // shape and repeats.
      const score =
        Math.max(m.longestVertical, m.longestHorizontal) +
        m.seamsOverLimit / 5 +
        Math.max(0, (m.favoriteWorstRank ?? 0) - 0.5) * 10 +
        Math.max(0, 1.2 - (m.favoriteAreaRatio ?? 1.2)) * 5 +
        Math.max(0, m.shapeMismatch - 0.15) * 20 +
        (10 * m.repeats) / Math.max(1, m.tiles) +
        // Bare wall reads worse than a seam: a big patch costs more than the
        // longest seam does, and every patch counts.
        m.largestHole * 8 +
        m.holes;
      scores.push(score);
      const f = (v: number | null, d = 1) => (v === null ? '  —' : v.toFixed(d).padStart(5));
      rows.push(
        `${`${name}@${vw}`.padEnd(26)} score ${f(score)} | vert ${f(m.longestVertical)} horiz ${f(m.longestHorizontal)} over2.5/100 ${f(m.seamsOverLimit)} | fav near ${f(m.favoriteMedianRank, 2)} far ${f(m.favoriteWorstRank, 2)} size ${f(m.favoriteAreaRatio, 2)} | mismatch ${f(m.shapeMismatch, 2)} worst ${f(m.worstShape, 2)} bad/100 ${f(m.badShapes)} repeats ${String(m.repeats).padStart(3)} | hole ${f(m.largestHole, 2)} holes/100 ${f(m.holes)} | ${ms.toFixed(0).padStart(5)} ms`,
      );
    }
  }
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  console.log(`PACKER REPORT (${spacing}, ${process.env['PACKER'] ?? 'spiral'})\n${rows.join('\n')}\nMEAN SCORE ${mean.toFixed(2)}  (worst ${Math.max(...scores).toFixed(2)})`);
}, 600_000);
