import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  useLibraryFacets,
  useLibraryStatus,
  useUpdateLibraryRoot,
} from '../../hooks/useLibrary.js';
import {
  flattenPhotoPages,
  useInfinitePhotos,
} from '../../hooks/useInfinitePhotos.js';
import {
  useMovePhoto,
  usePhotoEdit,
  useSetPhotoFeatured,
  useSetPhotoFrame,
  useSetPhotoPrivate,
  useStarPhoto,
  useReviewMark,
  useReviewScan,
  useReviewStatus,
} from '../../hooks/useCuration.js';
import { fetchReviewQueue } from '../../api/curation.js';
import { queryKeys } from '../../hooks/queryKeys.js';
import {
  isInHiddenFolder,
  type FrameChoice,
  type FrameMat,
  type PhotoFeaturedConflictResponse,
  type PhotoFrame,
  type WallSpacing,
} from '../../../../shared/api/curation.js';
import { ApiError } from '../../api/http.js';
import type { PinEntry } from '../../app/routes.js';
import { useCuratorSession } from './shell/useCuratorSession.js';
import { useCuratorControls } from './shell/useCuratorControls.js';
import { useWallDisplay } from './shell/useWallDisplay.js';
import { useSpacingVeil } from './shell/useSpacingVeil.js';
import { derivePhotoPageData, useWallPhotos } from './shell/useWallPhotos.js';
import { useFocusedPhotoSession } from './shell/useFocusedPhotoSession.js';
import { useWallSpotPersistence } from './shell/useWallSpotPersistence.js';
import { useShareLink } from './shell/useShareLink.js';
import { resolvePhotoFrame } from './featuredFrames.js';
import { findWallTile, pickUpOrigin, wallTileAspect } from './frameLift.js';
import type { FramePickUp } from '../modal/useFramePickUp.js';
import { CurationToast, type CurationToastState } from './CurationToast.js';
import {
  EMPTY_FILTERS,
  ACTIVE_FILTERS_STORAGE_KEY,
  parseActiveFilters,
  pruneMissingFolders,
  toQueryFilters,
  type ActiveFilters,
} from '../../state/filters.js';
import {
  INITIAL_CAMERA,
  withViewport,
  withWorldBounds,
} from '../../state/camera.js';
import { FocusedPhotoLightbox } from '../modal/FocusedPhotoLightbox.js';
import { PhotoEditor } from '../editor/PhotoEditor.js';
import { isNeutralEdit, type PhotoEdit } from '../../../../shared/api/edits.js';
import { ControlsPanel } from '../controls/ControlsPanel.js';
import { CuratorPanel, type ReviewScope } from '../controls/CuratorPanel.js';
import {
  INITIAL_FOCUSED_PHOTO_STATE,
  closeFocusedPhoto,
  openFocusedPhoto,
  updateFocusedPhoto,
} from '../../state/focusedPhoto.js';
import {
  ConfigErrorState,
  EmptyLibraryState,
  LoadingState,
  NoResultsState,
  NothingOnDisplayState,
  ScanningState,
  SnapshotChangedState,
} from './WallScreens.js';
import { deriveWallScreenState } from './wallScreenState.js';
import {
  type WallStats,
} from './WallCanvas.js';
import { PhotoWallSurface } from './PhotoWallSurface.js';
import { deriveGroupedWallFoundation } from './groupedWall.js';
import { deriveAlbumAreas, isShownFromBestOf, photoAlbumName } from './albumAreas.js';
import {
  computeWorldWidth,
  WORLD_WIDTH_MAX,
} from './worldWidth.js';
import { deriveActiveAlbumAreaCount } from './activeAlbumAreaCount.js';
import type {
  FocusStepDirection,
  WallFocusNavigator,
} from './focusNavigation.js';
import {
  PHOTOS_PAGE_MAX_LIMIT,
  type PhotoQueryRecord,
  type PhotosQueryResponse,
  type PhotosQuerySuccessResponse,
} from '../../../../shared/api/photos.js';

export interface WallShellProps {
  /** The PIN form the page opened on (the unlisted curator and VIP routes). */
  pinEntryRoute: PinEntry | null;
  /** The share link the page opened with, if any. */
  shareId: string | null;
}

export function WallShell({ pinEntryRoute, shareId }: WallShellProps): JSX.Element {
  const [filters, setFilters] = useState<ActiveFilters>(() => {
    if (typeof window === 'undefined') return EMPTY_FILTERS;
    // Persist the operator's active wall selection so a reload returns
    // to the same filtered browsing context instead of silently dropping
    // back to the global wall.
    return parseActiveFilters(window.localStorage.getItem(ACTIVE_FILTERS_STORAGE_KEY));
  });
  // The PIN routes open the menu straight onto the PIN form.
  const [menuOpen, setMenuOpen] = useState(pinEntryRoute !== null);
  const [controlsError, setControlsError] = useState<string | null>(null);
  const [libraryRootError, setLibraryRootError] = useState<string | null>(null);
  const [camera, setCamera] = useState(INITIAL_CAMERA);
  const [wallStats, setWallStats] = useState<WallStats | null>(null);
  const statusQuery = useLibraryStatus();
  const updateLibraryRoot = useUpdateLibraryRoot();
  // A saved snapshot is enough to show the wall; a background rescan
  // doesn't need to finish first.
  const hasSnapshot = Boolean(statusQuery.data?.snapshotId);
  const curator = useCuratorSession({ pinEntryRoute, setControlsError });
  const { session, isCurator, canCurate, guestView } = curator;
  const { display, controls: wallControls } = useWallDisplay(session?.display);
  // The curator's own menu, and its review settings (scope and hiding
  // processed photos are remembered on this browser).
  const [curatorMenuOpen, setCuratorMenuOpen] = useState(false);
  const [reviewScope, setReviewScope] = useState<ReviewScope>(() =>
    readStored(REVIEW_SCOPE_STORAGE_KEY) === 'library' ? 'library' : 'wall',
  );
  const [hideProcessed, setHideProcessed] = useState(
    () => readStored(HIDE_PROCESSED_STORAGE_KEY) === 'true',
  );
  // Flag mode: clicking a photo on the wall flags it for review instead of opening it.
  const [flagMode, setFlagMode] = useState(false);
  // The wall uses the guest's facets while previewing; the album tree
  // keeps the curator's own, so closed albums can still be opened.
  const facetsQuery = useLibraryFacets(hasSnapshot, guestView);
  const curatorFacetsQuery = useLibraryFacets(hasSnapshot && guestView, false);
  const treeFacets = guestView ? curatorFacetsQuery.data : facetsQuery.data;
  const movePhoto = useMovePhoto();
  const photoEdit = usePhotoEdit();
  const [editingPhoto, setEditingPhoto] = useState<PhotoQueryRecord | null>(null);
  // "Auto straighten" opens the editor running Auto: General.
  const [editAuto, setEditAuto] = useState<'general' | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [toast, setToast] = useState<CurationToastState | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);
  const curatorControls = useCuratorControls({ isCurator, setControlsError, setToast });

  useEffect(() => {
    function syncViewport(): void {
      setCamera((prev) =>
        withViewport(prev, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      );
    }
    syncViewport();
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);

  const worldWidth = useMemo(
    () => computeWorldWidth(camera.viewport.width || WORLD_WIDTH_MAX),
    [camera.viewport.width],
  );

  // Keep camera world bounds in sync with the laid-out content so the
  // debug overlay (and future pan task) always reads accurate values.
  useEffect(() => {
    if (!wallStats) return;
    setCamera((prev) =>
      withWorldBounds(prev, {
        width: wallStats.worldWidth,
        height: wallStats.contentHeight,
      }),
    );
  }, [wallStats]);

  const queryClient = useQueryClient();
  const { photosQuery, pages, photos, firstPage, selectionKey, onLoadMore } = useWallPhotos({
    filters,
    unprocessedOnly: hideProcessed && canCurate && !guestView,
    enabled: hasSnapshot,
    guestView,
    statusSnapshotId: statusQuery.data?.snapshotId ?? null,
  });
  const reviewMark = useReviewMark();
  const photoView = useFocusedPhotoSession({
    photos,
    canSeeEverything: canCurate,
    reviewMark,
  });
  const {
    focusedPhoto,
    setFocusedPhoto,
    focusNavigatorRef,
    photosByIdRef,
    focusedPhotoIdRef,
    open: handlePhotoOpen,
    close: handlePhotoClose,
    step: handleFocusStep,
    stepPast,
    reviewQueue,
    reviewQueueRef,
    processInQueue,
  } = photoView;

  // Review covers the albums on the wall, or the whole library.
  const reviewFilters = reviewScope === 'wall' ? (firstPage?.appliedFilters ?? null) : null;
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
  const groupedFoundation = useMemo(() => {
    if (!firstPage) return null;
    return deriveGroupedWallFoundation({
      filters: firstPage.appliedFilters,
      facets: facetsQuery.data ?? null,
      photos,
      snapshotId: firstPage.snapshotId,
      worldWidth,
    });
  }, [firstPage, facetsQuery.data, photos, worldWidth]);

  // The wall's album areas, Favorites included, even when it lays out as
  // one stream.
  const albumAreas = useMemo(
    () =>
      firstPage
        ? deriveAlbumAreas({
            filters: firstPage.appliedFilters,
            facets: facetsQuery.data ?? null,
            photos,
            snapshotId: firstPage.snapshotId,
            worldWidth,
          }).albums
        : [],
    [firstPage, facetsQuery.data, photos, worldWidth],
  );

  const activeAlbumAreaCount = useMemo(
    () =>
      deriveActiveAlbumAreaCount({
        filters: firstPage?.appliedFilters ?? {
          years: filters.years,
          folders: filters.folders,
          excludeFolders: filters.excludeFolders,
          ...(filters.starred ? { starred: true } : {}),
        },
        facets: facetsQuery.data ?? null,
        photos,
        snapshotId: firstPage?.snapshotId ?? statusQuery.data?.snapshotId ?? null,
        worldWidth,
      }),
    [
      firstPage,
      filters.years,
      filters.folders,
      filters.excludeFolders,
      filters.starred,
      facetsQuery.data,
      photos,
      statusQuery.data?.snapshotId,
      worldWidth,
    ],
  );


  // Saved selections can name folders that have since disappeared from
  // the library; drop them once the scanned folder list is known.
  // The curator's own folders, so previewing as a guest never prunes
  // closed albums out of the curator's selection.
  const facetFolders = treeFacets?.folders;
  useEffect(() => {
    if (!facetFolders || facetFolders.length === 0) return;
    const paths = facetFolders.map((f) => f.path);
    setFilters((prev) => pruneMissingFolders(prev, paths));
  }, [facetFolders]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(
      ACTIVE_FILTERS_STORAGE_KEY,
      JSON.stringify(filters),
    );
  }, [filters]);

  const screenInput = useMemo(
    () => ({
      statusQuery: {
        isLoading: statusQuery.isLoading,
        error: statusQuery.error,
        data: statusQuery.data,
      },
      photoPageQuery: {
        isLoading: photosQuery.isLoading,
        error: photosQuery.error,
        data: derivePhotoPageData(pages),
      },
      filters,
      viewerOfCuratedWall: session?.enabled === true && (!isCurator || guestView),
    }),
    [
      session?.enabled,
      isCurator,
      guestView,
      statusQuery.isLoading,
      statusQuery.error,
      statusQuery.data,
      photosQuery.isLoading,
      photosQuery.error,
      pages,
      filters,
    ],
  );

  const screen = deriveWallScreenState(screenInput);

  useEffect(() => {
    document.body.dataset['appReady'] = 'true';
  }, []);

  const handleFiltersChange = useCallback((next: ActiveFilters) => {
    setControlsError(null);
    setFilters(next);
  }, []);

  const handleLibraryRootChange = useCallback(
    (nextRoot: string) => {
      const trimmed = nextRoot.trim();
      if (trimmed.length === 0) {
        setLibraryRootError('Library root is required.');
        return;
      }
      setControlsError(null);
      setLibraryRootError(null);
      updateLibraryRoot.mutate(
        { libraryRoot: trimmed },
        {
          onSuccess: () => {
            setMenuOpen(false);
            setFilters(EMPTY_FILTERS);
          },
          onError: (err) => {
            setLibraryRootError(`Could not open that root: ${err.message}`);
          },
        },
      );
    },
    [updateLibraryRoot],
  );


  const wallReady = screen.kind === 'ready' && Boolean(firstPage) && !photosQuery.hasNextPage;

  const share = useShareLink({
    shareId,
    appliedFilters: firstPage?.appliedFilters,
    filters,
    setFilters,
    wallReady,
    photos,
    photosByIdRef,
    focusNavigatorRef,
    setControlsError,
    setToast,
  });

  const { shownSpacing, veilRef } = useSpacingVeil(display.spacing, wallReady);
  useWallSpotPersistence({
    shareId,
    wallReady,
    photos,
    photosByIdRef,
    focusNavigatorRef,
    focusedPhotoIdRef,
    onPhotoOpen: handlePhotoOpen,
  });

  const runMove = useCallback(
    (photo: PhotoQueryRecord, action: 'hide' | 'restore', undoable: boolean) => {
      movePhoto.mutate(
        { photoId: photo.id, action },
        {
          onSuccess: (result) => {
            processInQueue(result.photo);
            // Step on to the next photo so curating can continue.
            stepPast(photo.id, 'next');
            const verb = action === 'hide' ? 'Hidden' : 'Restored';
            setToast({
              message: `${verb}: ${photo.filename}`,
              ...(undoable
                ? {
                    actionLabel: 'Undo',
                    onAction: () =>
                      runMove(result.photo, action === 'hide' ? 'restore' : 'hide', false),
                  }
                : {}),
            });
          },
          onError: (err) =>
            setToast({
              message: `Could not ${action === 'hide' ? 'hide' : 'restore'} ${photo.filename}: ${err.message}`,
              tone: 'error',
            }),
        },
      );
    },
    [stepPast, movePhoto, processInQueue],
  );

  const focusedPhotoRecord = focusedPhoto.photo;
  const curatorAction = useMemo(() => {
    if (!focusedPhotoRecord || !isCurator || !session?.libraryWrites) return undefined;
    const kind = isInHiddenFolder(focusedPhotoRecord.directoryPath) ? 'restore' : 'hide';
    return {
      kind,
      pending: movePhoto.isPending,
      onRun: () => runMove(focusedPhotoRecord, kind, true),
    } as const;
  }, [focusedPhotoRecord, isCurator, session?.libraryWrites, movePhoto.isPending, runMove]);

  const focusedFromBestOf =
    focusedPhotoRecord !== null && isShownFromBestOf(focusedPhotoRecord, albumAreas);

  const starPhoto = useStarPhoto();
  const runStar = useCallback(
    (photo: PhotoQueryRecord, starred: boolean, leavesWall: boolean) => {
      starPhoto.mutate(
        { photoId: photo.id, starred },
        {
          onSuccess: (result) => {
            if (!leavesWall) {
              // Show the new state right away; the wall refetches behind.
              setFocusedPhoto((prev) => updateFocusedPhoto(prev, result.photo));
              processInQueue(result.photo);
              return;
            }
            // Unstarred while showing in Favorites: it leaves the wall, so
            // step on to the next photo, as Hide does.
            stepPast(photo.id, 'next');
            setToast({
              message: `Taken out of Favorites: ${photo.filename}`,
              actionLabel: 'Undo',
              onAction: () => runStar(result.photo, true, false),
            });
          },
          onError: (err) =>
            setToast({
              message: `Could not change Favorites for ${photo.filename}: ${err.message}`,
              tone: 'error',
            }),
        },
      );
    },
    [stepPast, starPhoto, processInQueue],
  );
  const curatorStar = useMemo(() => {
    if (!focusedPhotoRecord || !isCurator) return undefined;
    const starred = focusedPhotoRecord.starred === true;
    return {
      starred,
      pending: starPhoto.isPending,
      onToggle: () => runStar(focusedPhotoRecord, !starred, starred && focusedFromBestOf),
    };
  }, [focusedPhotoRecord, isCurator, starPhoto.isPending, runStar, focusedFromBestOf]);

  const setPhotoFeatured = useSetPhotoFeatured();
  // The album's current featured photo, while the curator confirms
  // replacing it with the focused one.
  const [featuredConflict, setFeaturedConflict] = useState<{
    photoId: string;
    current: PhotoQueryRecord;
    frame: FrameChoice;
    mat: FrameMat;
  } | null>(null);
  const runFeatured = useCallback(
    (
      photo: PhotoQueryRecord,
      featured: boolean,
      replace: boolean,
      frame?: FrameChoice,
      mat?: FrameMat,
    ) => {
      setPhotoFeatured.mutate(
        { photoId: photo.id, featured, replace, ...(frame ? { frame } : {}), ...(mat ? { mat } : {}) },
        {
          onSuccess: (result) => {
            setFeaturedConflict(null);
            setFocusedPhoto((prev) => updateFocusedPhoto(prev, result.photo));
            processInQueue(result.photo);
          },
          onError: (err) => {
            const current = featuredConflictPhoto(err);
            if (current) {
              setFeaturedConflict({
                photoId: photo.id,
                current,
                frame: frame ?? 'random',
                mat: mat ?? 'frame',
              });
              return;
            }
            setFeaturedConflict(null);
            setToast({
              message: `Could not change the featured photo: ${err.message}`,
              tone: 'error',
            });
          },
        },
      );
    },
    [setPhotoFeatured, processInQueue],
  );
  const curatorFeatured = useMemo(() => {
    if (!focusedPhotoRecord || !isCurator) return undefined;
    if (isInHiddenFolder(focusedPhotoRecord.directoryPath)) return undefined;
    const featured = focusedPhotoRecord.featured === true;
    const replacing =
      featuredConflict?.photoId === focusedPhotoRecord.id ? featuredConflict.current : undefined;
    return {
      featured,
      frame: focusedPhotoRecord.frame ?? UNPICKED_FRAME,
      pending: setPhotoFeatured.isPending,
      onFeature: (frame: FrameChoice, mat: FrameMat) =>
        runFeatured(focusedPhotoRecord, true, false, frame, mat),
      onUnfeature: () => runFeatured(focusedPhotoRecord, false, false),
      replacing,
      onConfirmReplace: () =>
        runFeatured(focusedPhotoRecord, true, true, featuredConflict?.frame, featuredConflict?.mat),
      onCancelReplace: () => setFeaturedConflict(null),
    };
  }, [focusedPhotoRecord, isCurator, setPhotoFeatured.isPending, runFeatured, featuredConflict]);

  const setPhotoFrame = useSetPhotoFrame();
  const curatorFrame = useMemo(() => {
    if (!focusedPhotoRecord || !isCurator) return undefined;
    return {
      current: focusedPhotoRecord.frame ?? UNPICKED_FRAME,
      pending: setPhotoFrame.isPending,
      onSave: (frame: FrameChoice, mat: FrameMat) =>
        setPhotoFrame.mutate(
          { photoId: focusedPhotoRecord.id, frame, mat },
          {
            onSuccess: ({ photo }) => {
              setFocusedPhoto((prev) => updateFocusedPhoto(prev, photo));
              processInQueue(photo);
            },
            onError: (err) =>
              setToast({ message: `Could not change the frame: ${err.message}`, tone: 'error' }),
          },
        ),
    };
  }, [focusedPhotoRecord, isCurator, setPhotoFrame, processInQueue]);

  const setPhotoPrivate = useSetPhotoPrivate();
  const curatorPrivate = useMemo(() => {
    if (!focusedPhotoRecord || !isCurator) return undefined;
    const isPrivate = focusedPhotoRecord.private === true;
    return {
      private: isPrivate,
      pending: setPhotoPrivate.isPending,
      onToggle: () =>
        setPhotoPrivate.mutate(
          { photoId: focusedPhotoRecord.id, private: !isPrivate },
          {
            onSuccess: ({ photo }) => {
              setFocusedPhoto((prev) => updateFocusedPhoto(prev, photo));
              processInQueue(photo);
            },
            onError: (err) =>
              setToast({
                message: `Could not change ${focusedPhotoRecord.filename}: ${err.message}`,
                tone: 'error',
              }),
          },
        ),
    };
  }, [focusedPhotoRecord, isCurator, setPhotoPrivate, processInQueue]);

  const handleEditOpen = useMemo(() => {
    if (!focusedPhotoRecord || !isCurator) return undefined;
    return () => {
      setEditError(null);
      setEditAuto(null);
      setEditingPhoto(focusedPhotoRecord);
    };
  }, [focusedPhotoRecord, isCurator]);

  // Flag mode: a click on the wall flags the photo (or unflags it).
  const toggleFlag = useCallback(
    (photo: PhotoQueryRecord) => {
      const flagged = photo.review?.flags.includes('manual') === true;
      const mark = (on: boolean, undoable: boolean) =>
        reviewMark.mutate(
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
    [reviewMark.mutate],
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
  }, [canCurate]);
  useEffect(() => {
    if (!canCurate) setFlagMode(false);
  }, [canCurate]);

  const [reviewLoading, setReviewLoading] = useState(false);
  const handleStartReview = useCallback(() => {
    setReviewLoading(true);
    fetchReviewQueue(reviewFilters)
      .then(({ photos: queued }) => {
        const first = queued[0];
        if (!first) {
          setToast({ message: 'Nothing to review.' });
          return;
        }
        setCuratorMenuOpen(false);
        setFlagMode(false);
        photoView.startQueue(queued);
      })
      .catch((err: Error) =>
        setToast({ message: `Could not load the review queue: ${err.message}`, tone: 'error' }),
      )
      .finally(() => setReviewLoading(false));
  }, [reviewFilters, photoView.startQueue]);


  // Step on through the queue, or finish it.
  const advanceReview = useCallback(() => {
    const queue = reviewQueueRef.current;
    if (!queue) return;
    if (queue.index + 1 < queue.photos.length) {
      handleFocusStep('next');
      return;
    }
    handlePhotoClose();
    setToast({ message: `Review done: ${queue.photos.length} ${queue.photos.length === 1 ? 'photo' : 'photos'}` });
  }, [handleFocusStep, handlePhotoClose]);

  const curatorReview = useMemo(() => {
    if (!focusedPhotoRecord || !canCurate) return undefined;
    const photo = focusedPhotoRecord;
    const state = photo.review;
    const processed = state?.processed === true;
    const flagged = state?.flags.includes('manual') === true;
    const mark = (input: { processed: boolean } | { flagged: boolean }, then?: () => void) =>
      reviewMark.mutate(
        { photoId: photo.id, ...input },
        {
          onSuccess: (result) => {
            setFocusedPhoto((prev) => updateFocusedPhoto(prev, result.photo));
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
      onAutoStraighten: () => {
        setEditError(null);
        setEditAuto('general');
        setEditingPhoto(photo);
      },
    };
  }, [focusedPhotoRecord, canCurate, reviewMark.mutate, reviewMark.isPending, reviewQueue, advanceReview]);

  // Save (or, with null, revert) an edit; the toast can undo it.
  const runEdit = useCallback(
    (photo: PhotoQueryRecord, edit: PhotoEdit | null) => {
      const apply = (target: PhotoQueryRecord, next: PhotoEdit | null, undoable: boolean) => {
        const previous = target.edit ?? null;
        photoEdit.mutate(
          { photoId: target.id, edit: next },
          {
            onSuccess: (result) => {
              setEditingPhoto(null);
              setFocusedPhoto((prev) => updateFocusedPhoto(prev, result.photo));
              processInQueue(result.photo);
              setToast({
                message: `${next ? 'Edited' : 'Back to the original'}: ${target.filename}`,
                ...(undoable
                  ? { actionLabel: 'Undo', onAction: () => apply(result.photo, previous, false) }
                  : {}),
              });
            },
            onError: (err) => {
              setEditError(`Could not save: ${err.message}`);
              setToast({ message: `Could not save the edit: ${err.message}`, tone: 'error' });
            },
          },
        );
      };
      apply(photo, edit, true);
    },
    [photoEdit, processInQueue],
  );

  // Featured photos the wall draws as hero tiles: not those showing in
  // Favorites, which has no featured photo of its own.
  const featuredPhotoIds = useMemo(
    () =>
      new Set(
        photos
          .filter((photo) => photo.featured && !isShownFromBestOf(photo, albumAreas))
          .map((photo) => photo.id),
      ),
    [photos, albumAreas],
  );

  // Framed walls pick photos up off the wall, except under reduced motion
  // or while reviewing a queue.
  const pickUpEnabled = shownSpacing === 'framed' && !reviewQueue && !prefersReducedMotion();

  const sharedWallProps = {
    photos,
    featuredPhotoIds,
    spacing: shownSpacing,
    randomFrames: display.randomFrames,
    selectionKey,
    worldWidth,
    hasNextPage: photosQuery.hasNextPage,
    isFetchingNextPage: photosQuery.isFetchingNextPage,
    onLoadMore,
    onStatsChange: setWallStats,
    camera,
    onCameraChange: setCamera,
    onPhotoOpen: flagMode && canCurate ? toggleFlag : handlePhotoOpen,
    isModalOpen: focusedPhoto.photo !== null,
    keepHoverPop:
      focusedPhoto.photo !== null && !editingPhoto && pickUpEnabled && !photoView.pickUpTaken,
    liftedTileKeys:
      focusedPhoto.photo && !editingPhoto && pickUpEnabled
        ? photoView.liftedTileKeys
        : NO_LIFTED_TILES,
    focusNavigatorRef,
  };

  const activeLayoutMode = groupedFoundation?.mode ?? 'single';

  return (
    <main
      className="wall"
      data-testid="wall-shell"
      data-screen={screen.kind}
      data-modal-open={focusedPhoto.photo ? 'true' : 'false'}
      data-controls-open={menuOpen ? 'true' : 'false'}
      data-flag-mode={flagMode && canCurate ? 'true' : 'false'}
      data-layout-mode={activeLayoutMode}
      data-active-album-area-count={activeAlbumAreaCount}
    >
      {screen.kind === 'loading' && <LoadingState />}
      {screen.kind === 'config-error' && (
        <ConfigErrorState
          message={screen.message}
          status={screen.status}
          rootChangePending={updateLibraryRoot.isPending}
          rootChangeError={libraryRootError}
          onRootChange={handleLibraryRootChange}
        />
      )}
      {screen.kind === 'scanning' && <ScanningState status={screen.status} />}
      {screen.kind === 'empty-library' && (
        <EmptyLibraryState status={screen.status} />
      )}
      {screen.kind === 'nothing-on-display' && <NothingOnDisplayState />}
      {screen.kind === 'no-results' && (
        <NoResultsState status={screen.status} filters={screen.filters} />
      )}
      {screen.kind === 'snapshot-changed' && (
        <SnapshotChangedState status={screen.status} />
      )}
      {screen.kind === 'ready' && firstPage && photosQuery.hasNextPage && (
        <LoadingState />
      )}
      {screen.kind === 'ready' && firstPage && !photosQuery.hasNextPage && (
        <PhotoWallSurface
          {...sharedWallProps}
          groupedFoundation={groupedFoundation}
          activeAlbumAreaCount={activeAlbumAreaCount}
        />
      )}

      <div className="wall-veil" ref={veilRef} aria-hidden="true" data-testid="wall-veil" />
      <ControlsPanel
        open={menuOpen}
        onToggleOpen={() => {
          setMenuOpen((v) => !v);
          setCuratorMenuOpen(false);
        }}
        filters={filters}
        onFiltersChange={handleFiltersChange}
        facets={treeFacets ?? null}
        curation={{
          session,
          albums: curatorControls.albums,
          onLogin: curator.onLogin,
          onChoosePin: curator.onChoosePin,
          onLogout: curator.onLogout,
          onSetDisplay: curatorControls.onSetDisplay,
          onToggleDefault: curatorControls.onToggleDefault,
          onToggleDefaultStarred: curatorControls.onToggleDefaultStarred,
          pinEntry: curator.pinEntry,
          loginPending: curator.loginPending,
        }}
        share={share}
        wall={wallControls}
        errorMessage={controlsError}
      />

      {canCurate && session && (
        <CuratorPanel
          open={curatorMenuOpen}
          onToggleOpen={() => {
            setCuratorMenuOpen((v) => !v);
            setMenuOpen(false);
          }}
          session={session}
          onLogout={curator.onLogout}
          onSetVipPin={curator.onSetVipPin}
          vipPinPending={curator.vipPinPending}
          onRescan={curatorControls.onRescan}
          rescanPending={curatorControls.rescanPending}
          previewAsGuest={guestView}
          onPreviewAsGuestChange={curator.onGuestPreviewChange}
          onSetDisplayDefaults={curatorControls.onSetDisplayDefaults}
          review={{
            scope: reviewScope,
            onScopeChange: (scope) => {
              setReviewScope(scope);
              writeStored(REVIEW_SCOPE_STORAGE_KEY, scope);
            },
            status: reviewStatus.data ?? null,
            onScan: () =>
              reviewScan.mutate(
                { start: true, filters: reviewFilters },
                {
                  onError: (err) =>
                    setToast({ message: `Could not start the scan: ${err.message}`, tone: 'error' }),
                },
              ),
            onStopScan: () => reviewScan.mutate({ start: false }),
            scanPending: reviewScan.isPending,
            onStartReview: handleStartReview,
            reviewPending: reviewLoading,
            flagMode,
            onFlagModeChange: setFlagMode,
            hideProcessed,
            onHideProcessedChange: (on) => {
              setHideProcessed(on);
              writeStored(HIDE_PROCESSED_STORAGE_KEY, String(on));
            },
          }}
        />
      )}

      {flagMode && canCurate && (
        <button
          type="button"
          className="guest-preview-badge flag-mode-badge"
          data-testid="flag-mode-badge"
          onClick={() => setFlagMode(false)}
          title="Clicking a photo flags it for review. Click here or press F to stop."
        >
          Flag mode: click photos to flag them · Done
        </button>
      )}

      {focusedPhoto.photo && !editingPhoto && (
        <FocusedPhotoLightbox
          photo={focusedPhoto.photo}
          onClose={handlePhotoClose}
          onNext={photoView.next}
          onPrevious={photoView.previous}
          curatorAction={curatorAction}
          curatorStar={curatorStar}
          curatorFeatured={curatorFeatured}
          curatorFrame={curatorFrame}
          // A framed wall's photos are always framed in the photo view.
          frame={
            display.lightboxFrames || shownSpacing === 'framed'
              ? {
                  ...resolvePhotoFrame(focusedPhoto.photo, display.randomFrames),
                  // Drawn as the wall draws it: a featured photo's hero frame.
                  kind: featuredPhotoIds.has(focusedPhoto.photo.id) ? 'hero' : 'gallery',
                }
              : undefined
          }
          pickUp={
            pickUpEnabled ? photoView.pickUp : undefined
          }
          curatorPrivate={curatorPrivate}
          review={curatorReview}
          sourceAlbum={
            focusedFromBestOf || reviewQueue ? photoAlbumName(focusedPhoto.photo) : undefined
          }
          onEdit={handleEditOpen}
          onImageError={photoView.onImageError}
        />
      )}

      {editingPhoto && (
        <PhotoEditor
          photo={editingPhoto}
          saving={photoEdit.isPending}
          error={editError}
          autoOnOpen={editAuto ?? undefined}
          onCancel={() => setEditingPhoto(null)}
          onSave={(edit) => runEdit(editingPhoto, isNeutralEdit(edit) ? null : edit)}
          onRevert={() => runEdit(editingPhoto, null)}
        />
      )}

      {guestView && (
        <button
          type="button"
          className="guest-preview-badge"
          data-testid="guest-preview-badge"
          onClick={() => curator.onGuestPreviewChange(false)}
          title="The wall shows what guests see. Click to go back to your full view."
        >
          Previewing as guest · Exit
        </button>
      )}

      {toast && <CurationToast toast={toast} onDismiss={dismissToast} />}
    </main>
  );
}

const REVIEW_SCOPE_STORAGE_KEY = 'photo-wall.review-scope';
const HIDE_PROCESSED_STORAGE_KEY = 'photo-wall.hide-processed';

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

/** The album's current featured photo, when featuring failed because of it. */
function featuredConflictPhoto(err: unknown): PhotoQueryRecord | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const body = err.body as Partial<PhotoFeaturedConflictResponse> | null;
  return body?.error === 'featured_exists' && body.current ? body.current : null;
}

/** What an unpicked photo hangs in: a random frame with that frame's own mat. */
const UNPICKED_FRAME: PhotoFrame = { frame: 'random', mat: 'frame' };

const NO_LIFTED_TILES: readonly string[] = [];

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
