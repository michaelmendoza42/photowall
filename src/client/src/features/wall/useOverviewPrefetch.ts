import { useEffect, useMemo } from 'react';
import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import type { PackedRow } from '../layout/packer.js';
import {
  resolveWallMediaSource,
  type WallMediaSourceResolver,
} from '../../lib/mediaSourceResolver.js';
import { overviewVariant, wallPixelRatio, wallUsesMiniThumbnails } from './pixiScene.js';

/** Photos fetched at once in the background, leaving the rest of the browser's connections to on-screen photos. */
const PREFETCH_CONCURRENCY = 2;
/** Wait this long after the wall (re)lays out, so its first screen loads first. */
const PREFETCH_DELAY_MS = 1500;

/**
 * Every photo's zoomed-out image on the wall, once each, nearest the wall's
 * middle (where it opens) first. The URLs are exactly the ones the wall's
 * tiles ask for off screen and on the zoomed-out wall (overviewVariant), so
 * a photo panned into view comes from the browser's cache. Featured photos
 * are skipped: they always load sharper.
 */
export function overviewPrefetchSources(input: {
  rows: readonly PackedRow[];
  featuredPhotoIds: ReadonlySet<string>;
  photosById: ReadonlyMap<string, PhotoQueryRecord>;
  pixelRatio: number;
  miniThumbnails: boolean;
  center: { x: number; y: number };
  mediaSourceResolver?: WallMediaSourceResolver;
}): string[] {
  const nearest = new Map<string, { src: string; distance: number }>();
  for (const row of input.rows) {
    for (const tile of row.tiles) {
      if (input.featuredPhotoIds.has(tile.photoId)) continue;
      const photo = input.photosById.get(tile.photoId);
      if (!photo) continue;
      const variant = overviewVariant(Math.max(tile.width, tile.height), input.pixelRatio, input.miniThumbnails);
      const src = resolveWallMediaSource(photo, variant, input.mediaSourceResolver);
      const distance = Math.hypot(tile.x + tile.width / 2 - input.center.x, tile.y + tile.height / 2 - input.center.y);
      const seen = nearest.get(src);
      if (!seen || distance < seen.distance) nearest.set(src, { src, distance });
    }
  }
  return [...nearest.values()].sort((a, b) => a.distance - b.distance).map((entry) => entry.src);
}

/**
 * Loads the whole wall's zoomed-out images into the browser's cache in the
 * background (desktop, where they're the small mini tier), so panning the
 * zoomed-out wall never waits on the network (Michael, 2026-11-23: "so that
 * nothing is loading in as we scroll"). Media responses are cached as
 * immutable, so each is fetched once.
 */
export function useOverviewPrefetch(input: {
  rows: readonly PackedRow[];
  featuredPhotoIds: ReadonlySet<string>;
  photosById: ReadonlyMap<string, PhotoQueryRecord>;
  center: { x: number; y: number };
  mediaSourceResolver?: WallMediaSourceResolver | undefined;
}): void {
  const { rows, featuredPhotoIds, photosById, mediaSourceResolver } = input;
  const enabled = useMemo(() => wallUsesMiniThumbnails(), []);
  const pixelRatio = wallPixelRatio();
  const { x: centerX, y: centerY } = input.center;
  const sources = useMemo(
    () =>
      enabled
        ? overviewPrefetchSources({
            rows,
            featuredPhotoIds,
            photosById,
            pixelRatio,
            miniThumbnails: true,
            center: { x: centerX, y: centerY },
            ...(mediaSourceResolver ? { mediaSourceResolver } : {}),
          })
        : [],
    [enabled, rows, featuredPhotoIds, photosById, pixelRatio, centerX, centerY, mediaSourceResolver],
  );

  useEffect(() => {
    if (sources.length === 0 || typeof fetch !== 'function') return undefined;
    const controller = new AbortController();
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < sources.length && !controller.signal.aborted) {
        const src = sources[next]!;
        next += 1;
        try {
          const response = await fetch(src, { signal: controller.signal, priority: 'low' } as RequestInit);
          // Reading the body is what stores it in the cache.
          await response.arrayBuffer();
        } catch {
          // Aborted, or the photo is gone: the wall loads it as usual.
        }
      }
    };
    const timer = setTimeout(() => {
      for (let index = 0; index < PREFETCH_CONCURRENCY; index += 1) void worker();
    }, PREFETCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [sources]);
}
