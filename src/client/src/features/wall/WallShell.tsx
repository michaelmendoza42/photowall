// The wall's composition root: the hooks that own each concern go in, the
// wall, its menus, the photo view and the editor come out. State and
// effects live in the hooks under `shell/`.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLibraryFacets, useLibraryStatus } from '../../hooks/useLibrary.js';
import { useReviewMark } from '../../hooks/useCuration.js';
import type { PinEntry } from '../../app/routes.js';
import { EMPTY_FILTERS, type ActiveFilters } from '../../state/filters.js';
import { FocusedPhotoLightbox } from '../modal/FocusedPhotoLightbox.js';
import { PhotoEditor } from '../editor/PhotoEditor.js';
import { ControlsPanel } from '../controls/ControlsPanel.js';
import { CuratorPanel } from '../controls/CuratorPanel.js';
import { useCuratorSession } from './shell/useCuratorSession.js';
import { useCuratorControls } from './shell/useCuratorControls.js';
import { useWallDisplay } from './shell/useWallDisplay.js';
import { useWallViewport } from './shell/useWallViewport.js';
import { useWallFilters } from './shell/useWallFilters.js';
import { useWallPhotos } from './shell/useWallPhotos.js';
import { useWallAlbums } from './shell/useWallAlbums.js';
import { useWallScreen } from './shell/useWallScreen.js';
import { useLibraryRootChange } from './shell/useLibraryRootChange.js';
import { useFocusedPhotoSession } from './shell/useFocusedPhotoSession.js';
import { useEditorSession } from './shell/useEditorSession.js';
import { useReview, useReviewSettings } from './shell/useReview.js';
import { usePhotoCurationActions } from './shell/usePhotoCurationActions.js';
import { useShareLink } from './shell/useShareLink.js';
import { useSpacingVeil } from './shell/useSpacingVeil.js';
import { useWallSpotPersistence } from './shell/useWallSpotPersistence.js';
import { setWalkFlag, useWalkthroughs, walkFlagOn, walkthroughsEnabled } from './shell/useWalkthroughs.js';
import { useAlbumFade } from './shell/useAlbumFade.js';
import { LayoutAhead } from './shell/LayoutAhead.js';
import { WallWalkthrough } from './intro/WallWalkthrough.js';
import { resolvePhotoFrame } from '../layout/featuredFrames.js';
import { CurationToast, type CurationToastState } from './CurationToast.js';
import {
  ConfigErrorState,
  EmptyLibraryState,
  LoadingState,
  NoResultsState,
  NothingOnDisplayState,
  ScanningState,
  SnapshotChangedState,
} from './shell/WallScreens.js';
import { PhotoWallSurface } from './PhotoWallSurface.js';
import { isShownFromBestOf, photoAlbumName } from '../layout/albumAreas.js';

export interface WallShellProps {
  /** The PIN form the page opened on (the unlisted curator and VIP routes). */
  pinEntryRoute: PinEntry | null;
  /** The share link the page opened with, if any. */
  shareId: string | null;
}

export function WallShell({ pinEntryRoute, shareId }: WallShellProps): JSX.Element {
  // The PIN routes open the menu straight onto the PIN form.
  const [menuOpen, setMenuOpen] = useState(pinEntryRoute !== null);
  // The curator's own menu.
  const [curatorMenuOpen, setCuratorMenuOpen] = useState(false);
  const closeCuratorMenu = useCallback(() => setCuratorMenuOpen(false), []);
  const [controlsError, setControlsError] = useState<string | null>(null);
  const [toast, setToast] = useState<CurationToastState | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);
  const { camera, setCamera, setWallStats, worldWidth } = useWallViewport();

  const statusQuery = useLibraryStatus();
  // A saved snapshot is enough to show the wall; a background rescan
  // doesn't need to finish first.
  const hasSnapshot = Boolean(statusQuery.data?.snapshotId);
  const statusSnapshotId = statusQuery.data?.snapshotId ?? null;
  const curator = useCuratorSession({ pinEntryRoute, setControlsError });
  const { session, isCurator, canCurate, guestView } = curator;
  const { display, controls: wallControls } = useWallDisplay(session?.display);
  const reviewSettings = useReviewSettings();
  // The wall uses the guest's facets while previewing; the album tree
  // keeps the curator's own, so closed albums can still be opened.
  const facetsQuery = useLibraryFacets(hasSnapshot, guestView);
  const curatorFacetsQuery = useLibraryFacets(hasSnapshot && guestView, false);
  const treeFacets = guestView ? curatorFacetsQuery.data : facetsQuery.data;
  const [filters, setFilters] = useWallFilters(treeFacets?.folders);
  const curatorControls = useCuratorControls({ isCurator, setControlsError, setToast });
  // Picking albums walks to them (unless turned off in this browser, see
  // useWalkthroughs); then the wall stays up while the new albums load.
  const [walksOn] = useState(walkthroughsEnabled);

  const { photosQuery, pages, photos, firstPage, selectionKey, onLoadMore } = useWallPhotos({
    filters,
    unprocessedOnly: reviewSettings.hideProcessed && canCurate && !guestView,
    enabled: hasSnapshot,
    guestView,
    statusSnapshotId,
    keepPrevious: walksOn,
  });
  const { groupedFoundation, albumAreas, activeAlbumAreaCount, featuredPhotoIds } = useWallAlbums({
    firstPage,
    facets: facetsQuery.data ?? null,
    photos,
    filters,
    statusSnapshotId,
    worldWidth,
  });

  const reviewMark = useReviewMark();
  const photoView = useFocusedPhotoSession({ photos, canSeeEverything: canCurate, reviewMark });
  const { focusedPhoto, reviewQueue } = photoView;
  const editorSession = useEditorSession({ onSaved: photoView.applyChange, setToast });
  const { editingPhoto } = editorSession;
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

  const screen = useWallScreen({
    statusQuery,
    photosQuery,
    pages,
    filters,
    viewerOfCuratedWall: session?.enabled === true && (!isCurator || guestView),
  });

  useEffect(() => {
    document.body.dataset['appReady'] = 'true';
  }, []);

  const walkthroughs = useWalkthroughs({
    filters,
    setFilters,
    shareLink: shareId !== null,
    wallReady: screen.kind === 'ready',
  });
  const { onFiltersChange: walkToFilters } = walkthroughs;
  // Where albums walk: the album the pointer rests on in the list lays out
  // ahead (see LayoutAhead), in case it's picked.
  const [intendedFilters, setIntendedFilters] = useState<ActiveFilters | null>(null);
  const intentTimer = useRef<number | null>(null);
  const handleAlbumIntent = useCallback((next: ActiveFilters | null) => {
    if (intentTimer.current !== null) window.clearTimeout(intentTimer.current);
    // Passing over a row isn't resting on it.
    intentTimer.current = next === null ? null : window.setTimeout(() => setIntendedFilters(next), ALBUM_INTENT_MS);
  }, []);
  useEffect(() => () => {
    if (intentTimer.current !== null) window.clearTimeout(intentTimer.current);
  }, []);
  // Once albums are picked, the guess has done its work.
  const walking = walkthroughs.walk !== null;
  useEffect(() => {
    if (walking) setIntendedFilters(null);
  }, [walking]);

  const handleLibraryRootChanged = useCallback(() => {
    setMenuOpen(false);
    setFilters(EMPTY_FILTERS);
  }, [setFilters]);
  const libraryRoot = useLibraryRootChange({
    onChanged: handleLibraryRootChanged,
    setControlsError,
  });

  const wallReady = screen.kind === 'ready' && Boolean(firstPage) && !photosQuery.hasNextPage;

  const share = useShareLink({
    shareId,
    appliedFilters: firstPage?.appliedFilters,
    filters,
    setFilters,
    wallReady,
    photos,
    photosByIdRef: photoView.photosByIdRef,
    focusNavigatorRef: photoView.focusNavigatorRef,
    setControlsError,
    setToast,
  });
  const { shownSpacing, veilRef } = useSpacingVeil(display.spacing, wallReady);
  const fadeToFilters = useAlbumFade({ veilRef, setFilters, wallReady, selectionKey });
  // Picking albums walks to them; turned off in this browser, it fades.
  const handleFiltersChange = useCallback(
    (next: ActiveFilters) => {
      setControlsError(null);
      if (walksOn) walkToFilters(next);
      else fadeToFilters(next);
    },
    [walksOn, walkToFilters, fadeToFilters],
  );
  useWallSpotPersistence({
    shareId,
    wallReady,
    photos,
    photosByIdRef: photoView.photosByIdRef,
    focusNavigatorRef: photoView.focusNavigatorRef,
    focusedPhotoIdRef: photoView.focusedPhotoIdRef,
    onPhotoOpen: photoView.open,
  });

  const focusedPhotoRecord = focusedPhoto.photo;
  const focusedFromBestOf =
    focusedPhotoRecord !== null && isShownFromBestOf(focusedPhotoRecord, albumAreas);
  const curation = usePhotoCurationActions({
    focusedPhotoRecord,
    isCurator,
    libraryWrites: session?.libraryWrites,
    focusedFromBestOf,
    setFocusedPhoto: photoView.setFocusedPhoto,
    processInQueue: photoView.processInQueue,
    stepPast: photoView.stepPast,
    setToast,
    openEditor: editorSession.open,
  });

  // Framed walls pick photos up off the wall, as spaced walls pick up their
  // canvases, except in the simple photo view, under reduced motion or
  // while reviewing a queue.
  const simplePhotoView = display.simplePhotoView;
  const pickUpEnabled =
    shownSpacing !== 'none' && !simplePhotoView && !reviewQueue && !prefersReducedMotion();
  // A spaced wall's photo picked up is the canvas it hangs as, or the hero
  // frame a featured photo hangs in.
  const pickedUpCanvas = pickUpEnabled && shownSpacing === 'spaced';
  const pickedUpHero =
    pickedUpCanvas &&
    focusedPhoto.photo !== null &&
    featuredPhotoIds.has(focusedPhoto.photo.id) &&
    display.featuredFrames !== false;

  const sharedWallProps = {
    photos,
    featuredPhotoIds,
    spacing: shownSpacing,
    randomFrames: display.randomFrames,
    featuredFrames: display.featuredFrames,
    selectionKey,
    worldWidth,
    walkSourceRef: walkthroughs.walkSourceRef,
    hasNextPage: photosQuery.hasNextPage,
    isFetchingNextPage: photosQuery.isFetchingNextPage,
    onLoadMore,
    onStatsChange: setWallStats,
    camera,
    onCameraChange: setCamera,
    onPhotoOpen: flagMode && canCurate ? review.toggleFlag : photoView.open,
    isModalOpen: focusedPhoto.photo !== null,
    keepHoverPop:
      focusedPhoto.photo !== null && !editingPhoto && pickUpEnabled && !photoView.pickUpTaken,
    liftedTileKeys:
      focusedPhoto.photo && !editingPhoto && pickUpEnabled
        ? photoView.liftedTileKeys
        : NO_LIFTED_TILES,
    focusNavigatorRef: photoView.focusNavigatorRef,
  };

  const activeLayoutMode = groupedFoundation?.mode ?? 'single';

  return (
    <main
      className="wall"
      data-testid="wall-shell"
      data-screen={screen.kind}
      data-walkthrough={walkthroughs.walkHidesWall ? 'playing' : undefined}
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
          rootChangePending={libraryRoot.pending}
          rootChangeError={libraryRoot.error}
          onRootChange={libraryRoot.onRootChange}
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

      {(walkthroughs.pendingFilters ?? intendedFilters) && hasSnapshot && (
        <LayoutAhead
          filters={(walkthroughs.pendingFilters ?? intendedFilters)!}
          guess={walkthroughs.pendingFilters === null}
          unprocessedOnly={reviewSettings.hideProcessed && canCurate && !guestView}
          guestView={guestView}
          statusSnapshotId={statusSnapshotId}
          facets={facetsQuery.data ?? null}
          worldWidth={worldWidth}
          spacing={shownSpacing}
          featuredFrames={display.featuredFrames}
        />
      )}
      {walkthroughs.walkLoading && (
        <div className="wall-pick-loading" role="status" data-testid="wall-pick-loading">
          <span className="wall-pick-loading__note">
            <span className="wall-pick-loading__spinner" aria-hidden="true" />
            Loading…
          </span>
        </div>
      )}
      {walkthroughs.walk && (
        <WallWalkthrough
          key={walkthroughs.walk.id}
          request={walkthroughs.walk}
          getSource={() => walkthroughs.walkSourceRef.current?.() ?? null}
          spacing={shownSpacing}
          {...walkthroughs.walkHandlers}
        />
      )}
      <div className="wall-veil" ref={veilRef} aria-hidden="true" data-testid="wall-veil" />
      <ControlsPanel
        open={menuOpen}
        onToggleOpen={() => {
          setMenuOpen((v) => !v);
          setCuratorMenuOpen(false);
        }}
        filters={walkthroughs.pendingFilters ?? filters}
        onFiltersChange={handleFiltersChange}
        {...(walksOn ? { onAlbumIntent: handleAlbumIntent } : {})}
        albumsLocked={walkthroughs.walkLocked}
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
          onReplayIntro={() => {
            setCuratorMenuOpen(false);
            walkthroughs.replayIntro();
          }}
          walkBetweenAlbums={walkFlagOn()}
          onWalkBetweenAlbumsChange={(on) => {
            setWalkFlag(on);
            window.location.reload();
          }}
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
          onClose={photoView.close}
          onNext={review.queueNext ?? photoView.next}
          onPrevious={photoView.previous}
          curatorAction={curation.curatorAction}
          curatorStar={curation.curatorStar}
          curatorFeatured={curation.curatorFeatured}
          curatorFrame={curation.curatorFrame}
          // The photo view frames photos only as a framed wall hangs them;
          // the simple photo view shows the bare photo.
          frame={
            pickedUpCanvas
              ? pickedUpHero
                ? { ...resolvePhotoFrame(focusedPhoto.photo, display.randomFrames), kind: 'hero' }
                : undefined
              : shownSpacing === 'framed' && !simplePhotoView
              ? {
                  ...resolvePhotoFrame(focusedPhoto.photo, display.randomFrames),
                  // Drawn as the wall draws it: a featured photo's hero frame.
                  kind: featuredPhotoIds.has(focusedPhoto.photo.id) ? 'hero' : 'gallery',
                }
              : undefined
          }
          pickUp={pickUpEnabled ? photoView.pickUp : undefined}
          canvas={pickedUpCanvas && !pickedUpHero}
          curatorPrivate={curation.curatorPrivate}
          review={review.photoReview}
          sourceAlbum={
            focusedFromBestOf || reviewQueue ? photoAlbumName(focusedPhoto.photo) : undefined
          }
          onEdit={curation.onEdit}
          onImageError={photoView.onImageError}
          viewAsGuest={guestView}
        />
      )}

      {editingPhoto && <PhotoEditor photo={editingPhoto} {...editorSession.editor} />}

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
/** How long the pointer rests on an album in the list before the wall gets ready for it (ms). */
const ALBUM_INTENT_MS = 80;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
