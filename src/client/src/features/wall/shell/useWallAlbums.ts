import { useMemo } from 'react';
import type { ActiveFilters } from '../../../state/filters.js';
import type { LibraryFacetsResponse } from '../../../../../shared/api/library.js';
import type {
  PhotoQueryRecord,
  PhotosQuerySuccessResponse,
} from '../../../../../shared/api/photos.js';
import { deriveActiveAlbumAreaCount } from '../../layout/activeAlbumAreaCount.js';
import { deriveAlbumAreas, isShownFromBestOf, type AlbumAreaDescriptor } from '../../layout/albumAreas.js';
import { deriveGroupedWallFoundation, type GroupedWallFoundation } from '../../layout/groupedWall.js';

/** How the wall's photos group into album areas, and which are featured. */
export function useWallAlbums({
  firstPage,
  facets,
  photos,
  filters,
  statusSnapshotId,
  worldWidth,
}: {
  firstPage: PhotosQuerySuccessResponse | undefined;
  facets: LibraryFacetsResponse | null;
  photos: PhotoQueryRecord[];
  filters: ActiveFilters;
  statusSnapshotId: string | null;
  worldWidth: number;
}): {
  groupedFoundation: GroupedWallFoundation | null;
  albumAreas: AlbumAreaDescriptor[];
  activeAlbumAreaCount: number;
  featuredPhotoIds: Set<string>;
} {
  const groupedFoundation = useMemo(() => {
    if (!firstPage) return null;
    return deriveGroupedWallFoundation({
      filters: firstPage.appliedFilters,
      facets,
      photos,
      snapshotId: firstPage.snapshotId,
      worldWidth,
    });
  }, [firstPage, facets, photos, worldWidth]);

  // The wall's album areas, Favorites included, even when it lays out as
  // one stream.
  const albumAreas = useMemo(
    () =>
      firstPage
        ? deriveAlbumAreas({
            filters: firstPage.appliedFilters,
            facets,
            photos,
            snapshotId: firstPage.snapshotId,
            worldWidth,
          }).albums
        : [],
    [firstPage, facets, photos, worldWidth],
  );

  const activeAlbumAreaCount = useMemo(
    () =>
      deriveActiveAlbumAreaCount({
        filters: firstPage?.appliedFilters ?? {
          years: filters.years,
          folders: filters.folders,
          excludeFolders: filters.excludeFolders,
          ...(filters.starred ? { starred: true } : {}),
        },
        facets,
        photos,
        snapshotId: firstPage?.snapshotId ?? statusSnapshotId,
        worldWidth,
      }),
    [
      firstPage,
      filters.years,
      filters.folders,
      filters.excludeFolders,
      filters.starred,
      facets,
      photos,
      statusSnapshotId,
      worldWidth,
    ],
  );

  // Featured photos the wall draws as hero tiles: not those showing in
  // Favorites, which has no featured photo of its own.
  const featuredPhotoIds = useMemo(
    () =>
      new Set(
        photos
          .filter((photo) => photo.featured && !isShownFromBestOf(photo, albumAreas))
          .map((photo) => photo.id),
      ),
    [photos, albumAreas],
  );

  return { groupedFoundation, albumAreas, activeAlbumAreaCount, featuredPhotoIds };
}
