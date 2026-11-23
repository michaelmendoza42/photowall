import { useMemo } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ActiveFilters } from '../../../state/filters.js';
import type { LibraryStatusResponse } from '../../../../../shared/api/library.js';
import type { PhotosQueryResponse } from '../../../../../shared/api/photos.js';
import { deriveWallScreenState, type WallScreenState } from '../wallScreenState.js';
import { derivePhotoPageData, type WallPhotos } from './useWallPhotos.js';

/** Which screen the wall shows: loading, an error, empty, or the wall itself. */
export function useWallScreen({
  statusQuery,
  photosQuery,
  pages,
  filters,
  viewerOfCuratedWall,
}: {
  statusQuery: UseQueryResult<LibraryStatusResponse>;
  photosQuery: WallPhotos['photosQuery'];
  pages: readonly PhotosQueryResponse[] | undefined;
  filters: ActiveFilters;
  /** A guest (or the curator previewing as one) on a curated wall. */
  viewerOfCuratedWall: boolean;
}): WallScreenState {
  const screenInput = useMemo(
    () => ({
      statusQuery: {
        isLoading: statusQuery.isLoading,
        error: statusQuery.error,
        data: statusQuery.data,
      },
      photoPageQuery: {
        isLoading: photosQuery.isLoading,
        error: photosQuery.error,
        data: derivePhotoPageData(pages),
      },
      filters,
      viewerOfCuratedWall,
    }),
    [
      viewerOfCuratedWall,
      statusQuery.isLoading,
      statusQuery.error,
      statusQuery.data,
      photosQuery.isLoading,
      photosQuery.error,
      pages,
      filters,
    ],
  );
  return deriveWallScreenState(screenInput);
}
