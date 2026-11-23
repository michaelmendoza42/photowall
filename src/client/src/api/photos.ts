import {
  PHOTOS_QUERY_PATH,
  encodePhotosQuery,
  type PhotoPageQueryInput,
  type PhotosQueryResponse,
} from '../../../shared/api/photos.js';
import { VIEW_AS_GUEST, VIEW_AS_HEADER } from '../../../shared/api/curation.js';
import { photoInfoPath, type PhotoInfoResponse } from '../../../shared/api/photoInfo.js';
import { fetchJson } from './http.js';

export type { PhotoPageQueryInput } from '../../../shared/api/photos.js';

/** Kept under its old name for callers; the encoder lives with its schema in shared. */
export const buildPhotosQueryParams = encodePhotosQuery;

export async function fetchPhotosPage(
  input: PhotoPageQueryInput,
  signal?: AbortSignal,
  viewAsGuest = false,
): Promise<PhotosQueryResponse> {
  return fetchJson<PhotosQueryResponse>(PHOTOS_QUERY_PATH, {
    signal,
    searchParams: buildPhotosQueryParams(input),
    ...(viewAsGuest ? { headers: GUEST_VIEW_HEADERS } : {}),
  });
}

/** A photo's details panel; the server leaves out what this visitor may not see. */
export async function fetchPhotoInfo(
  photoId: string,
  signal?: AbortSignal,
  viewAsGuest = false,
): Promise<PhotoInfoResponse> {
  return fetchJson<PhotoInfoResponse>(photoInfoPath(photoId), {
    signal,
    ...(viewAsGuest ? { headers: GUEST_VIEW_HEADERS } : {}),
  });
}

/** Sent by a curator previewing the wall as a guest. */
export const GUEST_VIEW_HEADERS: Record<string, string> = { [VIEW_AS_HEADER]: VIEW_AS_GUEST };
