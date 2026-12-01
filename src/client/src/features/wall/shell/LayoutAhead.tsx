import { useEffect } from 'react';
import type { WallSpacing } from '../../../../../shared/api/curation.js';
import type { LibraryFacetsResponse } from '../../../../../shared/api/library.js';
import type { ActiveFilters } from '../../../state/filters.js';
import { layWallOutAhead } from '../useRadialWallLayout.js';
import { useWallAlbums } from './useWallAlbums.js';
import { useWallPhotos } from './useWallPhotos.js';

/**
 * Albums loaded and laid out ahead of a walk to them: the ones just
 * picked, mounted from the pick until the walk lifts off the wall and they
 * become the wall's own; or (`guess`) the ones the pointer rests on in
 * the album list, which may be picked next. It asks for their photos as
 * the wall will (so the wall finds them loaded) and starts their layout
 * on a worker from the same things the wall will lay them out from (so
 * the wall finds it made, or on its way). It draws nothing.
 */
export function LayoutAhead({
  filters,
  unprocessedOnly,
  guestView,
  statusSnapshotId,
  facets,
  worldWidth,
  spacing,
  featuredFrames,
  guess = false,
}: {
  filters: ActiveFilters;
  unprocessedOnly: boolean;
  guestView: boolean;
  statusSnapshotId: string | null;
  facets: LibraryFacetsResponse | null;
  worldWidth: number;
  spacing: WallSpacing;
  featuredFrames: boolean | undefined;
  guess?: boolean;
}): null {
  const { photosQuery, photos, firstPage } = useWallPhotos({
    filters,
    unprocessedOnly,
    enabled: true,
    guestView,
    statusSnapshotId,
  });
  const { groupedFoundation, featuredPhotoIds } = useWallAlbums({
    firstPage,
    facets,
    photos,
    filters,
    statusSnapshotId,
    worldWidth,
  });
  const loaded = Boolean(firstPage) && !photosQuery.hasNextPage;
  useEffect(() => {
    if (!loaded) return;
    layWallOutAhead(
      {
        photos,
        // As the wall picks its view: albums as groups only when grouped.
        groupedFoundation: groupedFoundation?.mode === 'grouped' ? groupedFoundation : null,
        featuredPhotoIds,
        spacing,
        ...(featuredFrames === undefined ? {} : { featuredFrames }),
      },
      guess,
    );
  }, [loaded, photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames, guess]);
  return null;
}
