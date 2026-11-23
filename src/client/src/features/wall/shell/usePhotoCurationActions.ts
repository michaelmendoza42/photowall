import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import {
  featuredConflictPhoto,
  useMovePhoto,
  useSetPhotoFeatured,
  useSetPhotoFrame,
  useSetPhotoPrivate,
  useStarPhoto,
} from '../../../hooks/useCuration.js';
import { updateFocusedPhoto, type FocusedPhotoState } from '../../../state/focusedPhoto.js';
import {
  isInHiddenFolder,
  type FrameChoice,
  type FrameMat,
  type PhotoFrame,
} from '../../../../../shared/api/curation.js';
import type { PhotoQueryRecord } from '../../../../../shared/api/photos.js';
import type { FocusedPhotoLightboxProps } from '../../modal/FocusedPhotoLightbox.js';
import type { CurationToastState } from '../CurationToast.js';
import type { FocusStepDirection } from '../focusNavigation.js';

/** What an unpicked photo hangs in: a random frame with that frame's own mat. */
const UNPICKED_FRAME: PhotoFrame = { frame: 'random', mat: 'frame' };

export interface PhotoCurationActions {
  curatorAction: FocusedPhotoLightboxProps['curatorAction'];
  curatorStar: FocusedPhotoLightboxProps['curatorStar'];
  curatorFeatured: FocusedPhotoLightboxProps['curatorFeatured'];
  curatorFrame: FocusedPhotoLightboxProps['curatorFrame'];
  curatorPrivate: FocusedPhotoLightboxProps['curatorPrivate'];
  onEdit: (() => void) | undefined;
}

/**
 * The curator's tools in the photo view, for the focused photo: hide or
 * restore, Favorites, featured, frame, private, and opening the editor.
 */
export function usePhotoCurationActions({
  focusedPhotoRecord,
  isCurator,
  libraryWrites,
  focusedFromBestOf,
  setFocusedPhoto,
  processInQueue,
  stepPast,
  setToast,
  openEditor,
}: {
  focusedPhotoRecord: PhotoQueryRecord | null;
  isCurator: boolean;
  /** The server may move files in the library (hide and restore). */
  libraryWrites: boolean | undefined;
  /** The focused photo is showing in Favorites. */
  focusedFromBestOf: boolean;
  setFocusedPhoto: Dispatch<SetStateAction<FocusedPhotoState>>;
  processInQueue: (photo: PhotoQueryRecord) => void;
  stepPast: (photoId: string, direction: FocusStepDirection) => void;
  setToast: (toast: CurationToastState) => void;
  openEditor: (photo: PhotoQueryRecord) => void;
}): PhotoCurationActions {
  const movePhoto = useMovePhoto();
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

  const curatorAction = useMemo(() => {
    if (!focusedPhotoRecord || !isCurator || !libraryWrites) return undefined;
    const kind = isInHiddenFolder(focusedPhotoRecord.directoryPath) ? 'restore' : 'hide';
    return {
      kind,
      pending: movePhoto.isPending,
      onRun: () => runMove(focusedPhotoRecord, kind, true),
    } as const;
  }, [focusedPhotoRecord, isCurator, libraryWrites, movePhoto.isPending, runMove]);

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
    return () => openEditor(focusedPhotoRecord);
  }, [focusedPhotoRecord, isCurator, openEditor]);

  return {
    curatorAction,
    curatorStar,
    curatorFeatured,
    curatorFrame,
    curatorPrivate,
    onEdit: handleEditOpen,
  };
}
