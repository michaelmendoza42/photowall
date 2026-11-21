import { useCallback } from 'react';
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
 * Look up a share link once, as the page opens it. A plain promise, not a
 * cached query (a refetch must never re-apply the share's albums later)
 * and not a mutation: callbacks passed to `mutate` are dropped when the
 * component unsubscribes first, which StrictMode's double mount does, so
 * the share would never be applied.
 */
export function useOpenShare(): (id: string) => Promise<ShareRecord> {
  return useCallback((id: string) => fetchShare(id), []);
}
