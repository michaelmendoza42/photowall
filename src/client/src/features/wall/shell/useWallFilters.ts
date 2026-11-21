import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import {
  ACTIVE_FILTERS_STORAGE_KEY,
  EMPTY_FILTERS,
  parseActiveFilters,
  pruneMissingFolders,
  type ActiveFilters,
} from '../../../state/filters.js';
import type { LibraryFacetsResponse } from '../../../../../shared/api/library.js';

/**
 * The albums the wall shows. Remembered on this browser so a reload
 * returns to the same selection, and pruned of folders that have since
 * left the library.
 */
export function useWallFilters(
  /** The curator's own folders, so previewing as a guest never prunes closed albums. */
  facetFolders: LibraryFacetsResponse['folders'] | undefined,
): [ActiveFilters, Dispatch<SetStateAction<ActiveFilters>>] {
  const [filters, setFilters] = useState<ActiveFilters>(() => {
    if (typeof window === 'undefined') return EMPTY_FILTERS;
    // Persist the operator's active wall selection so a reload returns
    // to the same filtered browsing context instead of silently dropping
    // back to the global wall.
    return parseActiveFilters(window.localStorage.getItem(ACTIVE_FILTERS_STORAGE_KEY));
  });

  // Saved selections can name folders that have since disappeared from
  // the library; drop them once the scanned folder list is known.
  useEffect(() => {
    if (!facetFolders || facetFolders.length === 0) return;
    const paths = facetFolders.map((f) => f.path);
    setFilters((prev) => pruneMissingFolders(prev, paths));
  }, [facetFolders]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(ACTIVE_FILTERS_STORAGE_KEY, JSON.stringify(filters));
  }, [filters]);

  return [filters, setFilters];
}
