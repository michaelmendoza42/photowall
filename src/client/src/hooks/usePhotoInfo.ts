import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { PhotoInfoResponse } from '../../../shared/api/photoInfo.js';
import { fetchPhotoInfo } from '../api/photos.js';
import { queryKeys } from './queryKeys.js';

/** A photo's details for the photo view's (i) panel, fetched only while it's open. */
export function usePhotoInfo(
  photoId: string,
  enabled: boolean,
  viewAsGuest = false,
): UseQueryResult<PhotoInfoResponse> {
  return useQuery({
    queryKey: queryKeys.photoInfo(photoId, viewAsGuest),
    queryFn: ({ signal }) => fetchPhotoInfo(photoId, signal, viewAsGuest),
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}
