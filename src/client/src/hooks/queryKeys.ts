import type { PhotosQueryFilters } from '../../../shared/api/photos.js';

// Centralised query-key namespace. Keeping these stable lets the wall
// invalidate only the affected slice (e.g. photo pages for a filter
// change) without nuking the rest of the cache.
export const queryKeys = {
  libraryStatus: ['library', 'status'] as const,
  libraryFacets: ['library', 'facets'] as const,
  curationSession: ['curation', 'session'] as const,
  curationAlbums: ['curation', 'albums'] as const,
  reviewStatus: ['curation', 'review'] as const,
  photoCamera: (photoId: string) => ['curation', 'camera', photoId] as const,
  photoInfo: (photoId: string, viewAsGuest: boolean) =>
    ['photos', 'info', photoId, viewAsGuest ? 'guest' : 'own'] as const,
  photoPages: (filters: PhotosQueryFilters, limit: number) =>
    [
      'photos',
      'pages',
      {
        years: [...(filters.years ?? [])].sort((a, b) => a - b),
        folders: [...(filters.folders ?? [])].sort(),
        excludeFolders: [...(filters.excludeFolders ?? [])].sort(),
        starred: filters.starred === true,
        unprocessed: filters.unprocessed === true,
        limit,
      },
    ] as const,
} as const;
