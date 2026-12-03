import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  useLoadReviewQueue,
  useReviewScan,
  useReviewStatus,
  type useReviewMark,
} from '../../../hooks/useCuration.js';
import type { PhotoQueryRecord, ResolvedPhotoFilters } from '../../../../../shared/api/photos.js';
import type { ReviewControls, ReviewScope } from '../../controls/CuratorPanel.js';
import type { FocusedPhotoLightboxProps } from '../../modal/FocusedPhotoLightbox.js';
import type { CurationToastState } from '../CurationToast.js';
import type { FocusedPhotoSession } from './useFocusedPhotoSession.js';

const REVIEW_SCOPE_STORAGE_KEY = 'photo-wall.review-scope';
const HIDE_PROCESSED_STORAGE_KEY = 'photo-wall.hide-processed';

export interface ReviewSettings {
  scope: ReviewScope;
  onScopeChange: (scope: ReviewScope) => void;
  /** Leave processed photos off the wall. */
  hideProcessed: boolean;
  onHideProcessedChange: (on: boolean) => void;
}

/** The curator's review settings, remembered on this browser. */
export function useReviewSettings(): ReviewSettings {
  const [scope, setScope] = useState<ReviewScope>(() =>
    readStored(REVIEW_SCOPE_STORAGE_KEY) === 'library' ? 'library' : 'wall',
  );
  const [hideProcessed, setHideProcessed] = useState(
    () => readStored(HIDE_PROCESSED_STORAGE_KEY) === 'true',
  );
  const onScopeChange = useCallback((next: ReviewScope) => {
    setScope(next);
    writeStored(REVIEW_SCOPE_STORAGE_KEY, next);
  }, []);
  const onHideProcessedChange = useCallback((on: boolean) => {
    setHideProcessed(on);
    writeStored(HIDE_PROCESSED_STORAGE_KEY, String(on));
  }, []);
  return { scope, onScopeChange, hideProcessed, onHideProcessedChange };
}

export interface Review {
  /** Clicking a photo on the wall flags it for review instead of opening it. */
  flagMode: boolean;
  setFlagMode: (on: boolean) => void;
  /** Flag mode: a click on the wall flags the photo (or unflags it). */
  toggleFlag: (photo: PhotoQueryRecord) => void;
  /** The photo view's review controls for the focused photo. */
  photoReview: FocusedPhotoLightboxProps['review'];
  /** Reviewing: the photo view's next (button, swipe or key) marks the photo processed and moves on. */
  queueNext: (() => void) | undefined;
  /** The curator menu's review section. */
  controls: ReviewControls;
}

/**
 * Review: the scan and its counts, flag mode, and stepping through the
 * review queue in the photo view.
 */
export function useReview({
  canCurate,
  appliedFilters,
  settings,
  curatorMenuOpen,
  closeCuratorMenu,
  photoView,
  reviewMark,
  setToast,
  onAutoStraighten,
}: {
  canCurate: boolean;
  /** The albums on the wall, as the server resolved them. */
  appliedFilters: ResolvedPhotoFilters | null;
  settings: ReviewSettings;
  curatorMenuOpen: boolean;
  closeCuratorMenu: () => void;
  photoView: FocusedPhotoSession;
  reviewMark: ReturnType<typeof useReviewMark>;
  setToast: (toast: CurationToastState) => void;
  /** Open the editor on the photo, running Auto: General. */
  onAutoStraighten: (photo: PhotoQueryRecord) => void;
}): Review {
  const queryClient = useQueryClient();
  const { focusedPhoto, focusedPhotoIdRef, reviewQueue, reviewQueueRef, showUpdated } = photoView;
  const { step: stepFocus, close: closeFocus, startQueue } = photoView;
  const reviewMarkMutate = reviewMark.mutate;
  // Flag mode: clicking a photo on the wall flags it for review instead of opening it.
  const [flagMode, setFlagMode] = useState(false);

  // Review covers the albums on the wall, or the whole library.
  const reviewFilters = settings.scope === 'wall' ? appliedFilters : null;
  const reviewStatus = useReviewStatus(canCurate, reviewFilters);
  const reviewScan = useReviewScan();
  // Opening the menu shows fresh counts (another tab may have changed them).
  const refetchReviewStatus = reviewStatus.refetch;
  useEffect(() => {
    if (curatorMenuOpen && canCurate) void refetchReviewStatus();
  }, [curatorMenuOpen, canCurate, refetchReviewStatus]);
  // A finished scan has new flags for the wall's photos.
  const scanRunning = reviewStatus.data?.scan.running === true;
  const wasScanningRef = useRef(false);
  useEffect(() => {
    if (wasScanningRef.current && !scanRunning) {
      void queryClient.invalidateQueries({ queryKey: ['photos'] });
    }
    wasScanningRef.current = scanRunning;
  }, [scanRunning, queryClient]);

  // Flag mode: a click on the wall flags the photo (or unflags it).
  const toggleFlag = useCallback(
    (photo: PhotoQueryRecord) => {
      const flagged = photo.review?.flags.includes('manual') === true;
      const mark = (on: boolean, undoable: boolean) =>
        reviewMarkMutate(
          { photoId: photo.id, flagged: on },
          {
            onSuccess: () =>
              setToast({
                message: `${on ? 'Flagged' : 'Unflagged'}: ${photo.filename}`,
                ...(undoable ? { actionLabel: 'Undo', onAction: () => mark(!on, false) } : {}),
              }),
            onError: (err) =>
              setToast({ message: `Could not flag ${photo.filename}: ${err.message}`, tone: 'error' }),
          },
        );
      mark(!flagged, true);
    },
    [reviewMarkMutate, setToast],
  );

  // F turns flag mode on and off while the wall has the keyboard.
  useEffect(() => {
    if (!canCurate) return undefined;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'f' && event.key !== 'F') return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (focusedPhotoIdRef.current || isTypingTarget(event.target)) return;
      setFlagMode((on) => !on);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canCurate, focusedPhotoIdRef]);
  useEffect(() => {
    if (!canCurate) setFlagMode(false);
  }, [canCurate]);

  const loadReviewQueue = useLoadReviewQueue();
  const loadReviewQueueMutate = loadReviewQueue.mutate;
  const handleStartReview = useCallback(() => {
    loadReviewQueueMutate(reviewFilters, {
      onSuccess: ({ photos: queued }) => {
        if (!queued[0]) {
          setToast({ message: 'Nothing to review.' });
          return;
        }
        closeCuratorMenu();
        setFlagMode(false);
        startQueue(queued);
      },
      onError: (err) =>
        setToast({ message: `Could not load the review queue: ${err.message}`, tone: 'error' }),
    });
  }, [reviewFilters, loadReviewQueueMutate, setToast, closeCuratorMenu, startQueue]);

  // Step on through the queue, or finish it.
  const advanceReview = useCallback(() => {
    const queue = reviewQueueRef.current;
    if (!queue) return;
    if (queue.index + 1 < queue.photos.length) {
      stepFocus('next');
      return;
    }
    closeFocus();
    setToast({
      message: `Review done: ${queue.photos.length} ${queue.photos.length === 1 ? 'photo' : 'photos'}`,
    });
  }, [stepFocus, closeFocus, reviewQueueRef, setToast]);

  // Next in the queue (the button, a swipe or the key) marks the photo
  // processed as it moves on, without waiting for the server so a swipe
  // slides straight in.
  const queueNext = useCallback(() => {
    const queue = reviewQueueRef.current;
    const photo = queue?.photos[queue.index];
    if (!photo) return;
    // Marking it also takes off the curator's own flag.
    if (photo.review?.processed !== true || photo.review.flags.includes('manual')) {
      reviewMarkMutate(
        { photoId: photo.id, processed: true },
        {
          onSuccess: (result) => showUpdated(result.photo),
          onError: (err) =>
            setToast({
              message: `Could not mark ${photo.filename} processed: ${err.message}`,
              tone: 'error',
            }),
        },
      );
    }
    advanceReview();
  }, [reviewQueueRef, reviewMarkMutate, showUpdated, setToast, advanceReview]);

  const focusedPhotoRecord = focusedPhoto.photo;
  const photoReview = useMemo(() => {
    if (!focusedPhotoRecord || !canCurate) return undefined;
    const photo = focusedPhotoRecord;
    const state = photo.review;
    const processed = state?.processed === true;
    const flagged = state?.flags.includes('manual') === true;
    const mark = (input: { processed: boolean } | { flagged: boolean }, then?: () => void) =>
      reviewMarkMutate(
        { photoId: photo.id, ...input },
        {
          onSuccess: (result) => {
            showUpdated(result.photo);
            then?.();
          },
          onError: (err) =>
            setToast({ message: `Could not change ${photo.filename}: ${err.message}`, tone: 'error' }),
        },
      );
    return {
      flags: state?.flags ?? [],
      ...(state?.tiltDeg !== undefined ? { tiltDeg: state.tiltDeg } : {}),
      processed,
      flagged,
      pending: reviewMark.isPending,
      ...(reviewQueue
        ? { queue: { position: reviewQueue.index + 1, total: reviewQueue.photos.length } }
        : {}),
      onToggleProcessed: () => mark({ processed: !processed }),
      // Reviewing: mark it processed (if it isn't yet) and move on.
      onDone: () => (processed ? advanceReview() : mark({ processed: true }, advanceReview)),
      onToggleFlag: () => mark({ flagged: !flagged }),
      onAutoStraighten: () => onAutoStraighten(photo),
    };
  }, [
    focusedPhotoRecord,
    canCurate,
    reviewMarkMutate,
    reviewMark.isPending,
    reviewQueue,
    advanceReview,
    showUpdated,
    setToast,
    onAutoStraighten,
  ]);

  const reviewScanMutate = reviewScan.mutate;
  const controls: ReviewControls = {
    scope: settings.scope,
    onScopeChange: settings.onScopeChange,
    status: reviewStatus.data ?? null,
    onScan: () =>
      reviewScanMutate(
        { start: true, filters: reviewFilters },
        {
          onError: (err) =>
            setToast({ message: `Could not start the scan: ${err.message}`, tone: 'error' }),
        },
      ),
    onStopScan: () => reviewScanMutate({ start: false }),
    scanPending: reviewScan.isPending,
    onStartReview: handleStartReview,
    reviewPending: loadReviewQueue.isPending,
    flagMode,
    onFlagModeChange: setFlagMode,
    hideProcessed: settings.hideProcessed,
    onHideProcessedChange: settings.onHideProcessedChange,
  };

  return {
    flagMode,
    setFlagMode,
    toggleFlag,
    photoReview,
    queueNext: reviewQueue && canCurate ? queueNext : undefined,
    controls,
  };
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private mode or storage off: the setting lasts until reload.
  }
}

/** Typing in a field: keys are text, not shortcuts. */
function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}
