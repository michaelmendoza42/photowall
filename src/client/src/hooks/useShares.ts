import { useMutation } from '@tanstack/react-query';
import type { ShareCreateRequest, ShareRecord } from '../../../shared/api/curation.js';
import { createShare, fetchShare } from '../api/curation.js';

/** Make a share link for the albums on the wall and the photo in view. */
export function useCreateShare() {
  return useMutation<ShareRecord, Error, ShareCreateRequest>({
    mutationFn: (input) => createShare(input),
  });
}

/**
 * Look up a share link once, as the page opens it. A one-shot action, not a
 * cached query: a refetch must never re-apply the share's albums later.
 */
export function useOpenShare() {
  return useMutation<ShareRecord, Error, string>({
    mutationFn: (id) => fetchShare(id),
  });
}
