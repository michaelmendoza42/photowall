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
  useReviewMark,
} from '../../hooks/useCuration.js';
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
import { useEditorSession } from './shell/useEditorSession.js';
import { useReview, useReviewSettings } from './shell/useReview.js';
import { usePhotoCurationActions } from './shell/usePhotoCurationActions.js';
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
  const reviewSettings = useReviewSettings();
  // The wall uses the guest's facets while previewing; the album tree
  // keeps the curator's own, so closed albums can still be opened.
  const facetsQuery = useLibraryFacets(hasSnapshot, guestView);
  const curatorFacetsQuery = useLibraryFacets(hasSnapshot && guestView, false);
  const treeFacets = guestView ? curatorFacetsQuery.data : facetsQuery.data;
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
    unprocessedOnly: reviewSettings.hideProcessed && canCurate && !guestView,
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
  const editorSession = useEditorSession({ onSaved: photoView.applyChange, setToast });
  const { editingPhoto } = editorSession;
  const closeCuratorMenu = useCallback(() => setCuratorMenuOpen(false), []);
  const review = useReview({
    canCurate,
    appliedFilters: firstPage?.appliedFilters ?? null,
    settings: reviewSettings,
    curatorMenuOpen,
    closeCuratorMenu,
    photoView,
    reviewMark,
    setToast,
    onAutoStraighten: editorSession.openAuto,
  });
  const { flagMode, setFlagMode } = review;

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

  const focusedPhotoRecord = focusedPhoto.photo;
  const focusedFromBestOf =
    focusedPhotoRecord !== null && isShownFromBestOf(focusedPhotoRecord, albumAreas);
  const curation = usePhotoCurationActions({
    focusedPhotoRecord,
    isCurator,
    libraryWrites: session?.libraryWrites,
    focusedFromBestOf,
    setFocusedPhoto,
    processInQueue,
    stepPast,
    setToast,
    openEditor: editorSession.open,
  });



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
    onPhotoOpen: flagMode && canCurate ? review.toggleFlag : handlePhotoOpen,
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
          review={review.controls}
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
          curatorAction={curation.curatorAction}
          curatorStar={curation.curatorStar}
          curatorFeatured={curation.curatorFeatured}
          curatorFrame={curation.curatorFrame}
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
          curatorPrivate={curation.curatorPrivate}
          review={review.photoReview}
          sourceAlbum={
            focusedFromBestOf || reviewQueue ? photoAlbumName(focusedPhoto.photo) : undefined
          }
          onEdit={curation.onEdit}
          onImageError={photoView.onImageError}
        />
      )}

      {editingPhoto && (
        <PhotoEditor
          photo={editingPhoto}
          {...editorSession.editor}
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





const NO_LIFTED_TILES: readonly string[] = [];

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
