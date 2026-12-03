import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { useReviewMark } from '../../../hooks/useCuration.js';
import {
  INITIAL_FOCUSED_PHOTO_STATE,
  closeFocusedPhoto,
  openFocusedPhoto,
  updateFocusedPhoto,
  type FocusedPhotoState,
} from '../../../state/focusedPhoto.js';
import type { PhotoQueryRecord } from '../../../../../shared/api/photos.js';
import type { FramePickUp } from '../../modal/useFramePickUp.js';
import { findWallTile, pickUpOrigin, wallTileAspect } from '../../../lib/wallTiles.js';
import type { FocusStepDirection, WallFocusNavigator } from '../focusNavigation.js';

export interface ReviewQueueState {
  photos: PhotoQueryRecord[];
  /** The photo open in the photo view. */
  index: number;
}

export interface FocusedPhotoSession {
  focusedPhoto: FocusedPhotoState;
  setFocusedPhoto: Dispatch<SetStateAction<FocusedPhotoState>>;
  /** Show a changed copy of the focused photo (starred, edited, processed). */
  showUpdated: (photo: PhotoQueryRecord) => void;
  /** The wall's navigator, set by the wall view. */
  focusNavigatorRef: MutableRefObject<WallFocusNavigator | null>;
  photosByIdRef: MutableRefObject<Map<string, PhotoQueryRecord>>;
  focusedPhotoIdRef: MutableRefObject<string | null>;
  /** True: the photo view opens, and decides when the hover pop goes (keepHoverPop). */
  open: (photo: PhotoQueryRecord) => true;
  close: () => void;
  step: (direction: FocusStepDirection) => void;
  next: () => void;
  previous: () => void;
  /** Move off a photo that is leaving the wall: step on, or close. */
  stepPast: (photoId: string, direction: FocusStepDirection) => void;
  onImageError: () => void;
  /** The framed wall's pick-up, for the photo view. */
  pickUp: FramePickUp;
  liftedTileKeys: readonly string[];
  /** The photo view has taken the photo from its hover pop. */
  pickUpTaken: boolean;
  /** The review queue while the curator steps through it. */
  reviewQueue: ReviewQueueState | null;
  reviewQueueRef: MutableRefObject<ReviewQueueState | null>;
  /** Open the photo view on the first photo of a review queue. */
  startQueue: (photos: PhotoQueryRecord[]) => void;
  /**
   * Reviewing: doing anything to a photo marks it processed (clearing a
   * hand flag), so it leaves the queue; the view stays on it.
   */
  processInQueue: (photo: PhotoQueryRecord) => void;
  /** A curator change to a photo: show it, and mark it processed in the queue. */
  applyChange: (photo: PhotoQueryRecord) => void;
}

/**
 * The photo view's session: which photo is open, stepping through the
 * wall (or a review queue), and the framed wall's pick-up.
 */
export function useFocusedPhotoSession({
  photos,
  canSeeEverything,
  reviewMark,
}: {
  photos: readonly PhotoQueryRecord[];
  /** The curator, with curating on: sees every photo. */
  canSeeEverything: boolean;
  reviewMark: ReturnType<typeof useReviewMark>;
}): FocusedPhotoSession {
  const queryClient = useQueryClient();
  const [focusedPhoto, setFocusedPhoto] = useState(INITIAL_FOCUSED_PHOTO_STATE);
  // On a framed wall the photo view lifts the photo off the wall: from
  // where it was when clicked, leaving its spot bare until it's hung back.
  const [pickUpFrom, setPickUpFrom] = useState<FramePickUp['from']>(null);
  const [liftedTileKeys, setLiftedTileKeys] = useState<readonly string[]>([]);
  // The photo view lifts a framed photo on from its hover pop, so the wall
  // keeps the pop up until the photo view has taken it.
  const [pickUpTaken, setPickUpTaken] = useState(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    function onPointerDown(event: PointerEvent): void {
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, []);
  const pickUp = useMemo<FramePickUp>(
    () => ({
      from: pickUpFrom,
      locate: findWallTile,
      tileAspect: wallTileAspect,
      onLiftedChange: setLiftedTileKeys,
      onTaken: () => setPickUpTaken(true),
    }),
    [pickUpFrom],
  );

  // The review queue while the curator steps through it in the photo view.
  const [reviewQueue, setReviewQueue] = useState<ReviewQueueState | null>(null);
  const reviewQueueRef = useRef(reviewQueue);
  reviewQueueRef.current = reviewQueue;

  const handlePhotoClose = useCallback(() => {
    setFocusedPhoto((prev) => closeFocusedPhoto(prev));
    setPickUpFrom(null);
    setLiftedTileKeys([]);
    setPickUpTaken(false);
    reviewQueueRef.current = null;
    setReviewQueue(null);
  }, []);

  const showUpdated = useCallback((photo: PhotoQueryRecord) => {
    setFocusedPhoto((prev) => updateFocusedPhoto(prev, photo));
    // The queue too, for a photo the view has already stepped past.
    setReviewQueue((queue) =>
      queue && queue.photos.some((p) => p.id === photo.id)
        ? { ...queue, photos: queue.photos.map((p) => (p.id === photo.id ? photo : p)) }
        : queue,
    );
  }, []);

  const reviewMarkMutate = reviewMark.mutate;
  const processInQueue = useCallback(
    (photo: PhotoQueryRecord) => {
      if (!reviewQueueRef.current) return;
      const review = photo.review;
      if (review?.processed && !review.flags.includes('manual')) return;
      reviewMarkMutate(
        { photoId: photo.id, processed: true },
        { onSuccess: (r) => setFocusedPhoto((prev) => updateFocusedPhoto(prev, r.photo)) },
      );
    },
    [reviewMarkMutate],
  );

  const applyChange = useCallback(
    (photo: PhotoQueryRecord) => {
      setFocusedPhoto((prev) => updateFocusedPhoto(prev, photo));
      processInQueue(photo);
    },
    [processInQueue],
  );

  const handlePhotoOpen = useCallback((photo: PhotoQueryRecord): true => {
    const origin = pickUpOrigin(photo.id, lastPointerRef.current);
    setPickUpFrom(origin);
    setPickUpTaken(false);
    // Its spot stays bare from the hover straight on into the lift.
    setLiftedTileKeys(origin?.tileKey ? [origin.tileKey] : []);
    setFocusedPhoto((prev) => openFocusedPhoto(prev, photo));
    return true;
  }, []);

  const focusNavigatorRef = useRef<WallFocusNavigator | null>(null);
  const photosByIdRef = useRef(new Map<string, PhotoQueryRecord>());
  photosByIdRef.current = useMemo(
    () => new Map(photos.map((photo) => [photo.id, photo])),
    [photos],
  );
  const focusedPhotoIdRef = useRef<string | null>(null);
  focusedPhotoIdRef.current = focusedPhoto.photo?.id ?? null;

  const lastStepDirectionRef = useRef<FocusStepDirection>('next');
  const handleFocusStep = useCallback((direction: FocusStepDirection) => {
    const currentId = focusedPhotoIdRef.current;
    if (!currentId) return;
    lastStepDirectionRef.current = direction;
    // Reviewing: step through the queue, not the wall.
    const queue = reviewQueueRef.current;
    if (queue) {
      const index = queue.index + (direction === 'next' ? 1 : -1);
      const next = queue.photos[index];
      if (!next) return;
      focusedPhotoIdRef.current = next.id;
      reviewQueueRef.current = { ...queue, index };
      setReviewQueue(reviewQueueRef.current);
      setFocusedPhoto((prev) => openFocusedPhoto(prev, next));
      return;
    }
    const nextId = focusNavigatorRef.current?.step(currentId, direction);
    const next = nextId ? photosByIdRef.current.get(nextId) : undefined;
    if (!next) return;
    // Track it now so rapid presses step from here rather than the
    // photo React has not re-rendered away from yet.
    focusedPhotoIdRef.current = next.id;
    setFocusedPhoto((prev) => openFocusedPhoto(prev, next));
  }, []);
  // Move off a photo that is leaving the wall: step on, or close when
  // there is nowhere to go.
  const stepPast = useCallback(
    (photoId: string, direction: FocusStepDirection) => {
      if (focusedPhotoIdRef.current !== photoId) return;
      handleFocusStep(direction);
      if (focusedPhotoIdRef.current === photoId) handlePhotoClose();
    },
    [handleFocusStep, handlePhotoClose],
  );
  // A visitor without the curator's rights never stays on a photo they can
  // no longer see (made private, or its album put away, since their wall
  // loaded): once the wall refreshes without it, step on the way they were
  // going, or close when nothing is left.
  const focusedId = focusedPhoto.photo?.id ?? null;
  const focusedLeftWall =
    focusedId !== null && photos.length > 0 && !photosByIdRef.current.has(focusedId);
  useEffect(() => {
    if (!focusedLeftWall || canSeeEverything || !focusedId) return;
    stepPast(focusedId, lastStepDirectionRef.current);
  }, [focusedLeftWall, canSeeEverything, focusedId, stepPast]);
  // A focused image that fails to load may be one this visitor can no
  // longer see; refresh the wall so the step above can move past it.
  const handleFocusedImageError = useCallback(() => {
    if (!canSeeEverything) void queryClient.invalidateQueries({ queryKey: ['photos'] });
  }, [canSeeEverything, queryClient]);
  const handleFocusNext = useCallback(() => handleFocusStep('next'), [handleFocusStep]);
  const handleFocusPrevious = useCallback(() => handleFocusStep('previous'), [handleFocusStep]);

  const startQueue = useCallback((queued: PhotoQueryRecord[]) => {
    const first = queued[0];
    if (!first) return;
    setPickUpFrom(null);
    reviewQueueRef.current = { photos: queued, index: 0 };
    setReviewQueue(reviewQueueRef.current);
    setFocusedPhoto((prev) => openFocusedPhoto(prev, first));
  }, []);

  // Changes to the focused photo (starred, edited, processed) show in the queue too.
  useEffect(() => {
    const photo = focusedPhoto.photo;
    if (!photo) return;
    setReviewQueue((queue) =>
      queue && queue.photos.some((p) => p.id === photo.id && p !== photo)
        ? { ...queue, photos: queue.photos.map((p) => (p.id === photo.id ? photo : p)) }
        : queue,
    );
  }, [focusedPhoto.photo]);

  return {
    focusedPhoto,
    setFocusedPhoto,
    showUpdated,
    focusNavigatorRef,
    photosByIdRef,
    focusedPhotoIdRef,
    open: handlePhotoOpen,
    close: handlePhotoClose,
    step: handleFocusStep,
    next: handleFocusNext,
    previous: handleFocusPrevious,
    stepPast,
    onImageError: handleFocusedImageError,
    pickUp,
    liftedTileKeys,
    pickUpTaken,
    reviewQueue,
    reviewQueueRef,
    startQueue,
    processInQueue,
    applyChange,
  };
}
