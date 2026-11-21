import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  AlbumCurationResponse,
  CurationSessionResponse,
  FrameChoice,
  FrameMat,
  PhotoFeaturedConflictResponse,
  WallDisplaySettings,
} from '../../../shared/api/curation.js';
import {
  chooseCuratorPin,
  clearVipPin,
  fetchAlbumCuration,
  fetchCurationSession,
  hidePhoto,
  loginCurator,
  logoutCurator,
  rescanLibrary,
  restorePhoto,
  revertPhotoEdit,
  savePhotoEdit,
  setAlbumDisplay,
  setDefaultView,
  setVipPin,
  setPhotoPrivate,
  starPhoto,
  setPhotoFeatured,
  setPhotoFrame,
  setDisplayDefaults,
  fetchPhotoCamera,
  fetchReviewQueue,
  fetchReviewStatus,
  setPhotoFlagged,
  setPhotoProcessed,
  startReviewScan,
  stopReviewScan,
} from '../api/curation.js';
import { ApiError } from '../api/http.js';
import type { PhotoQueryRecord, ResolvedPhotoFilters } from '../../../shared/api/photos.js';
import type { ReviewQueueResponse, ReviewStatusResponse } from '../../../shared/api/review.js';
import type { PhotoCameraResponse, PhotoEdit } from '../../../shared/api/edits.js';
import { queryKeys } from './queryKeys.js';

export function useCurationSession(): UseQueryResult<CurationSessionResponse> {
  return useQuery({
    queryKey: queryKeys.curationSession,
    queryFn: ({ signal }) => fetchCurationSession(signal),
    staleTime: 60_000,
  });
}

export function useAlbumCuration(enabled: boolean): UseQueryResult<AlbumCurationResponse> {
  return useQuery({
    queryKey: queryKeys.curationAlbums,
    queryFn: ({ signal }) => fetchAlbumCuration(signal),
    enabled,
    staleTime: 30_000,
  });
}

/** What the wall shows depends on who is looking and what is on display. */
function refreshWall(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ['photos'] });
  void qc.invalidateQueries({ queryKey: queryKeys.libraryFacets });
  // Starring, editing and the rest can process a photo.
  void qc.invalidateQueries({ queryKey: queryKeys.reviewStatus });
}

export function useCuratorLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pin: string) => loginCurator(pin),
    onSuccess: (session) => {
      qc.setQueryData(queryKeys.curationSession, session);
      refreshWall(qc);
    },
  });
}

export function useChooseCuratorPin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { pin: string; code: string }) => chooseCuratorPin(input.pin, input.code),
    onSuccess: (session) => {
      qc.setQueryData(queryKeys.curationSession, session);
      refreshWall(qc);
    },
  });
}

export function useCuratorLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => logoutCurator(),
    onSuccess: (session) => {
      qc.setQueryData(queryKeys.curationSession, session);
      qc.removeQueries({ queryKey: queryKeys.curationAlbums });
      refreshWall(qc);
    },
  });
}

/** Set, change or turn off the VIP PIN; old authorized browsers are signed out. */
export function useSetVipPin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pin: string) => setVipPin(pin),
    onSuccess: (session) => qc.setQueryData(queryKeys.curationSession, session),
  });
}

export function useClearVipPin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => clearVipPin(),
    onSuccess: (session) => qc.setQueryData(queryKeys.curationSession, session),
  });
}

export function useSetAlbumDisplay() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { folder: string; onDisplay: boolean }) =>
      setAlbumDisplay(input.folder, input.onDisplay),
    onSuccess: (albums) => {
      qc.setQueryData(queryKeys.curationAlbums, albums);
      // A curator previewing as a guest sees the change on the wall.
      refreshWall(qc);
    },
  });
}

export function useSetDefaultView() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { folders: string[]; starred?: boolean }) =>
      setDefaultView(input.folders, input.starred),
    onSuccess: (albums) => {
      qc.setQueryData(queryKeys.curationAlbums, albums);
      refreshWall(qc);
    },
  });
}

export function useMovePhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { photoId: string; action: 'hide' | 'restore' }) =>
      input.action === 'hide' ? hidePhoto(input.photoId) : restorePhoto(input.photoId),
    onSuccess: () => refreshWall(qc),
  });
}

/** Save or revert a light edit; the wall reloads to pick up its new size. */
export function usePhotoEdit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { photoId: string; edit: PhotoEdit | null }) =>
      input.edit ? savePhotoEdit(input.photoId, input.edit) : revertPhotoEdit(input.photoId),
    onSuccess: () => refreshWall(qc),
  });
}

export function useStarPhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { photoId: string; starred: boolean }) =>
      starPhoto(input.photoId, input.starred),
    onSuccess: () => refreshWall(qc),
  });
}

export function useSetPhotoFeatured() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      photoId: string;
      featured: boolean;
      replace?: boolean;
      frame?: FrameChoice;
      mat?: FrameMat;
    }) => setPhotoFeatured(input.photoId, input.featured, input.replace, input.frame, input.mat),
    onSuccess: () => refreshWall(qc),
  });
}

/** The album's current featured photo, when featuring failed because of it. */
export function featuredConflictPhoto(err: unknown): PhotoQueryRecord | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const body = err.body as Partial<PhotoFeaturedConflictResponse> | null;
  return body?.error === 'featured_exists' && body.current ? body.current : null;
}

export function useSetPhotoFrame() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { photoId: string; frame: FrameChoice; mat: FrameMat }) =>
      setPhotoFrame(input.photoId, input.frame, input.mat),
    onSuccess: () => refreshWall(qc),
  });
}

/** Save the curator's display defaults; every visitor's session picks them up. */
export function useSetDisplayDefaults() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (display: Partial<WallDisplaySettings>) => setDisplayDefaults(display),
    // Show the new defaults at once; put them back if saving fails.
    onMutate: async (display) => {
      // A refetch already on its way would land with the old defaults.
      await qc.cancelQueries({ queryKey: queryKeys.curationSession });
      const previous = qc.getQueryData<CurationSessionResponse>(queryKeys.curationSession);
      if (previous) {
        qc.setQueryData<CurationSessionResponse>(queryKeys.curationSession, {
          ...previous,
          display: { ...previous.display, ...display },
        });
      }
      return { previous };
    },
    onError: (_err, _display, context) => {
      if (context?.previous) qc.setQueryData(queryKeys.curationSession, context.previous);
    },
    onSuccess: (albums) => {
      qc.setQueryData(queryKeys.curationAlbums, albums);
      void qc.invalidateQueries({ queryKey: queryKeys.curationSession });
    },
  });
}

export function useSetPhotoPrivate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { photoId: string; private: boolean }) =>
      setPhotoPrivate(input.photoId, input.private),
    onSuccess: () => refreshWall(qc),
  });
}

export function useRescanLibrary() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => rescanLibrary(),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.libraryStatus }),
  });
}

/** The review scan's progress and queue counts; polls while a scan runs. */
export function useReviewStatus(
  enabled: boolean,
  filters: ResolvedPhotoFilters | null,
): UseQueryResult<ReviewStatusResponse> {
  return useQuery({
    queryKey: [...queryKeys.reviewStatus, filters],
    queryFn: ({ signal }) => fetchReviewStatus(filters, signal),
    enabled,
    refetchInterval: (query) => (query.state.data?.scan.running ? 1500 : false),
  });
}

export function useReviewScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { start: true; filters: ResolvedPhotoFilters | null } | { start: false }) =>
      input.start ? startReviewScan(input.filters) : stopReviewScan(),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.reviewStatus }),
  });
}

/** Mark a photo processed (clearing a hand flag), or flag it by hand. */
export function useReviewMark() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { photoId: string; processed: boolean } | { photoId: string; flagged: boolean }) =>
      'processed' in input
        ? setPhotoProcessed(input.photoId, input.processed)
        : setPhotoFlagged(input.photoId, input.flagged),
    onSuccess: () => refreshWall(qc),
  });
}

/**
 * Load the review queue to step through. A one-shot action: the queue is a
 * list taken when review starts, not a cache to keep fresh.
 */
export function useLoadReviewQueue() {
  return useMutation<ReviewQueueResponse, Error, ResolvedPhotoFilters | null>({
    mutationFn: (filters) => fetchReviewQueue(filters),
  });
}

/**
 * A photo's camera details from EXIF (its focal length): pending while
 * loading; an error means unknown. Asked once per photo, never retried.
 */
export function usePhotoCamera(photoId: string): UseQueryResult<PhotoCameraResponse> {
  return useQuery({
    queryKey: queryKeys.photoCamera(photoId),
    queryFn: () => fetchPhotoCamera(photoId),
    retry: false,
    staleTime: Infinity,
  });
}
