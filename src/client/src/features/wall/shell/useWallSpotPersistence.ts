import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { PhotoQueryRecord } from '../../../../../shared/api/photos.js';
import type { WallFocusNavigator } from '../focusNavigation.js';
import { readWallSpot, writeWallSpot, type WallSpot } from '../wallSpot.js';

/** How long a reload waits for the wall to lay out before giving up on its spot. */
const SPOT_WAIT_MS = 15_000;

/**
 * A reload comes back to the same spot on the wall, and reopens the photo
 * that was open, unless a share link takes over. Saved per tab when the
 * page goes away.
 */
export function useWallSpotPersistence({
  shareId,
  wallReady,
  photos,
  photosByIdRef,
  focusNavigatorRef,
  focusedPhotoIdRef,
  onPhotoOpen,
}: {
  /** The share the page opened with: it takes over from a saved spot. */
  shareId: string | null;
  wallReady: boolean;
  photos: readonly PhotoQueryRecord[];
  photosByIdRef: MutableRefObject<Map<string, PhotoQueryRecord>>;
  focusNavigatorRef: MutableRefObject<WallFocusNavigator | null>;
  focusedPhotoIdRef: MutableRefObject<string | null>;
  onPhotoOpen: (photo: PhotoQueryRecord) => unknown;
}): void {
  // Where this tab was before a reload; a share link in the address bar
  // takes over instead.
  const [initialSpot] = useState(() =>
    typeof window === 'undefined' || shareId !== null ? null : readWallSpot(),
  );
  const pendingSpotRef = useRef<WallSpot | null>(initialSpot);

  useEffect(() => {
    const spot = pendingSpotRef.current;
    if (!wallReady || !spot) return undefined;
    // The wall lays out in the background: wait until it has (it shows a
    // photo in the middle), then go back to the spot.
    const startedAt = performance.now();
    let frame = 0;
    const restore = () => {
      const navigator = focusNavigatorRef.current;
      const laidOut = navigator?.currentView().photoId != null;
      if (!navigator || (!laidOut && performance.now() - startedAt < SPOT_WAIT_MS)) {
        frame = requestAnimationFrame(restore);
        return;
      }
      pendingSpotRef.current = null;
      if (photosByIdRef.current.has(spot.photoId)) navigator.centerOn(spot.photoId, spot.zoom);
      const focused = spot.focusedPhotoId
        ? photosByIdRef.current.get(spot.focusedPhotoId)
        : undefined;
      if (focused) onPhotoOpen(focused);
    };
    frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [wallReady, photos, onPhotoOpen, photosByIdRef, focusNavigatorRef]);

  useEffect(() => {
    const save = () => {
      // Still restoring: keep the spot from before the reload.
      if (pendingSpotRef.current) return;
      const view = focusNavigatorRef.current?.currentView();
      writeWallSpot(
        view?.photoId
          ? { photoId: view.photoId, zoom: view.zoom, focusedPhotoId: focusedPhotoIdRef.current }
          : null,
      );
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') save();
    };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [focusNavigatorRef, focusedPhotoIdRef]);
}
