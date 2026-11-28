import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  flattenPhotoPages,
  useInfinitePhotos,
  type InfinitePhotosResult,
} from '../../../hooks/useInfinitePhotos.js';
import { queryKeys } from '../../../hooks/queryKeys.js';
import { toQueryFilters, type ActiveFilters } from '../../../state/filters.js';
import {
  PHOTOS_PAGE_MAX_LIMIT,
  type PhotoQueryRecord,
  type PhotosQueryFilters,
  type PhotosQueryResponse,
  type PhotosQuerySuccessResponse,
} from '../../../../../shared/api/photos.js';

const DEV_PAGE_SIZE_ENV = import.meta.env.VITE_PHOTOS_PAGE_SIZE as string | undefined;

function parseDevPageSize(): number | undefined {
  if (!DEV_PAGE_SIZE_ENV) return undefined;
  const parsed = Number.parseInt(DEV_PAGE_SIZE_ENV, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export interface WallPhotos {
  photosQuery: InfinitePhotosResult;
  pages: PhotosQueryResponse[] | undefined;
  /** Every photo on the wall, in order. */
  photos: PhotoQueryRecord[];
  firstPage: PhotosQuerySuccessResponse | undefined;
  /** The filters the photos were asked for. */
  queryFilters: PhotosQueryFilters;
  /**
   * The albums the wall's photos are of (same albums, same key: a refetch
   * keeps the viewer's place on the wall). While newly picked albums load
   * under the last ones (`keepPrevious`), it's still the last ones' key.
   */
  selectionKey: string;
  onLoadMore: () => void;
}

/**
 * The wall's photo records: the whole selection, loaded up front, kept
 * coherent with the library's snapshot.
 */
export function useWallPhotos({
  filters,
  unprocessedOnly,
  enabled,
  guestView,
  statusSnapshotId,
  keepPrevious = false,
}: {
  filters: ActiveFilters;
  /** The curator hides photos already reviewed. */
  unprocessedOnly: boolean;
  enabled: boolean;
  guestView: boolean;
  /** The library's current snapshot. */
  statusSnapshotId: string | null;
  /**
   * Newly picked albums load under the wall that's up instead of taking
   * it down (a walk to them covers the wait), so the wall isn't rebuilt.
   */
  keepPrevious?: boolean;
}): WallPhotos {
  const queryFilters = useMemo(
    () => ({
      ...toQueryFilters(filters),
      ...(unprocessedOnly ? { unprocessed: true } : {}),
    }),
    [filters, unprocessedOnly],
  );

  const devPageSize = parseDevPageSize();
  // The wall lays out the whole selection at once, so every photo record
  // loads up front (in big pages); images still load as they come on screen.
  const photosQuery = useInfinitePhotos({
    filters: queryFilters,
    enabled,
    limit: devPageSize ?? PHOTOS_PAGE_MAX_LIMIT,
    viewAsGuest: guestView,
    keepPrevious,
  });

  // Snapshot-changed coherence: if any page in the loaded set carries
  // an error response, drop all photo pages and let the query refetch
  // from the new snapshot. Mixing pre- and post-rotation rows would
  // render rows whose photoIds no longer exist on the active snapshot.
  const queryClient = useQueryClient();
  const pages = photosQuery.data?.pages;
  const hasSnapshotChanged = useMemo(
    () => Boolean(pages && pages.some((p) => 'error' in p)),
    [pages],
  );
  useEffect(() => {
    if (!hasSnapshotChanged) return;
    queryClient.removeQueries({
      queryKey: ['photos', 'pages'],
    });
    void photosQuery.refetch();
    // `photosQuery.refetch` identity is stable across renders for the
    // same query; including it in deps is safe.
  }, [hasSnapshotChanged, queryClient, photosQuery]);

  // The wall may have opened from the saved snapshot while a rescan ran.
  // If that rescan found changes (a new snapshot id), reload the photos.
  const pagesSnapshotId =
    pages?.find((p): p is PhotosQuerySuccessResponse => !('error' in p))?.snapshotId ?? null;
  useEffect(() => {
    if (!statusSnapshotId || !pagesSnapshotId || statusSnapshotId === pagesSnapshotId) return;
    void queryClient.invalidateQueries({ queryKey: ['photos'] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.libraryFacets });
  }, [statusSnapshotId, pagesSnapshotId, queryClient]);

  const successPages = useMemo(() => flattenPhotoPages(pages), [pages]);
  const photos = useMemo(() => successPages.flatMap((p) => p.photos), [successPages]);
  const firstPage = successPages[0];

  useEffect(() => {
    if (!photosQuery.hasNextPage || photosQuery.isFetchingNextPage) return;
    void photosQuery.fetchNextPage();
  }, [photosQuery.hasNextPage, photosQuery.isFetchingNextPage, photosQuery.fetchNextPage]);

  const handleLoadMore = useCallback(() => {
    if (!photosQuery.hasNextPage || photosQuery.isFetchingNextPage) return;
    void photosQuery.fetchNextPage();
  }, [photosQuery.hasNextPage, photosQuery.isFetchingNextPage, photosQuery.fetchNextPage]);

  const requestedKey = useMemo(
    () => JSON.stringify([queryFilters, guestView]),
    [queryFilters, guestView],
  );
  // The key of the albums actually showing: the last ones' while the new
  // ones load in their place.
  const shownKeyRef = useRef(requestedKey);
  if (!photosQuery.isPlaceholderData) shownKeyRef.current = requestedKey;
  const selectionKey = shownKeyRef.current;

  return {
    photosQuery,
    pages,
    photos,
    firstPage,
    queryFilters,
    selectionKey,
    onLoadMore: handleLoadMore,
  };
}

/**
 * The shell's screen-state derivation only needs a snapshot of the
 * "first page" — enough to decide loading / no-results / ready /
 * snapshot-changed. Surface the latest error page if one exists so the
 * snapshot-changed branch still triggers; otherwise hand back the
 * first success page.
 */
export function derivePhotoPageData(
  pages: readonly PhotosQueryResponse[] | undefined,
): PhotosQueryResponse | undefined {
  if (!pages || pages.length === 0) return undefined;
  const errorPage = pages.find((p) => 'error' in p);
  if (errorPage) return errorPage;
  return pages[0];
}
