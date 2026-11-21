import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { clearShareParam, shareLinkUrl } from '../../../app/routes.js';
import { useCreateShare, useOpenShare } from '../../../hooks/useShares.js';
import type { ActiveFilters } from '../../../state/filters.js';
import type { PhotoQueryRecord, ResolvedPhotoFilters } from '../../../../../shared/api/photos.js';
import type { CurationToastState } from '../CurationToast.js';
import type { WallFocusNavigator } from '../focusNavigation.js';

export interface ShareLinkInput {
  /** The share the page opened with (the route's share parameter). */
  shareId: string | null;
  /** The albums the wall is showing, as the server resolved them. */
  appliedFilters: ResolvedPhotoFilters | undefined;
  filters: ActiveFilters;
  setFilters: (filters: ActiveFilters) => void;
  wallReady: boolean;
  photos: readonly PhotoQueryRecord[];
  photosByIdRef: MutableRefObject<Map<string, PhotoQueryRecord>>;
  focusNavigatorRef: MutableRefObject<WallFocusNavigator | null>;
  setControlsError: (message: string | null) => void;
  setToast: (toast: CurationToastState) => void;
}

export interface ShareLink {
  onShare: () => void;
  pending: boolean;
  url: string | null;
}

/**
 * Share links: make one for the wall in view, and open the one the page
 * loaded with (adopt its albums, then center its photo once the wall is up).
 */
export function useShareLink({
  shareId,
  appliedFilters,
  filters,
  setFilters,
  wallReady,
  photos,
  photosByIdRef,
  focusNavigatorRef,
  setControlsError,
  setToast,
}: ShareLinkInput): ShareLink {
  const createShare = useCreateShare();
  const openShare = useOpenShare();
  const createShareMutate = createShare.mutate;
  const openShareMutate = openShare.mutate;
  // A share link opened on load: the photo to center once the wall is up.
  const pendingShareAnchorRef = useRef<{ photoId: string; zoom: number | null } | null>(null);
  // The last link made; it stays in the box while a new one is on its way.
  const [shareUrl, setShareUrl] = useState<string | null>(null);

  // Share the albums the wall is showing (the default view included)
  // and the photo in the middle of the screen.
  const handleShare = useCallback(() => {
    const view = focusNavigatorRef.current?.currentView() ?? { photoId: null, zoom: null };
    setControlsError(null);
    createShareMutate(
      {
        folders: appliedFilters?.folders ?? filters.folders,
        excludeFolders: appliedFilters?.excludeFolders ?? filters.excludeFolders,
        anchorPhotoId: view.photoId,
        zoom: view.zoom,
        ...((appliedFilters?.starred ?? filters.starred) ? { starred: true } : {}),
      },
      {
        onSuccess: (record) => {
          const url = shareLinkUrl(record.id);
          setShareUrl(url);
          // The clipboard API needs a secure context; over plain LAN http
          // the link stays in the box to copy by hand.
          void navigator.clipboard?.writeText(url).catch(() => undefined);
        },
        onError: (err) => setControlsError(`Could not make a share link: ${err.message}`),
      },
    );
  }, [
    appliedFilters,
    filters.folders,
    filters.excludeFolders,
    filters.starred,
    createShareMutate,
    focusNavigatorRef,
    setControlsError,
  ]);

  // Open a share link: adopt its albums, then center its photo once the
  // wall has laid out. The link is dropped from the address bar so a
  // reload keeps whatever the viewer does next.
  const shareOpenedRef = useRef(false);
  useEffect(() => {
    const id = shareId;
    if (!id || shareOpenedRef.current) return;
    shareOpenedRef.current = true;
    clearShareParam();
    openShareMutate(id, {
      onSuccess: (record) => {
        if (record.anchorPhotoId) {
          pendingShareAnchorRef.current = { photoId: record.anchorPhotoId, zoom: record.zoom };
        }
        setFilters({
          years: [],
          folders: [...record.folders].sort(),
          excludeFolders: [...record.excludeFolders].sort(),
          ...(record.starred ? { starred: true } : {}),
        });
      },
      onError: () => setToast({ message: 'That share link no longer exists.', tone: 'error' }),
    });
  }, [shareId, openShareMutate, setFilters, setToast]);

  useEffect(() => {
    const anchor = pendingShareAnchorRef.current;
    if (!wallReady || !anchor || !photosByIdRef.current.has(anchor.photoId)) return undefined;
    // Let the wall view finish its own first centering first.
    const frame = requestAnimationFrame(() => {
      if (focusNavigatorRef.current?.centerOn(anchor.photoId, anchor.zoom)) {
        pendingShareAnchorRef.current = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [wallReady, photos, photosByIdRef, focusNavigatorRef]);

  return { onShare: handleShare, pending: createShare.isPending, url: shareUrl };
}
