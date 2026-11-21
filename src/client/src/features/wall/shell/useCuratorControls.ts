import { useCallback } from 'react';
import {
  useAlbumCuration,
  useRescanLibrary,
  useSetAlbumDisplay,
  useSetDefaultView,
  useSetDisplayDefaults,
} from '../../../hooks/useCuration.js';
import type {
  AlbumCurationResponse,
  WallDisplaySettings,
} from '../../../../../shared/api/curation.js';
import type { CurationToastState } from '../CurationToast.js';

export interface CuratorControls {
  albums: AlbumCurationResponse | null;
  onSetDisplay: (folder: string, onDisplay: boolean) => void;
  onToggleDefault: (folder: string) => void;
  onToggleDefaultStarred: () => void;
  onRescan: () => void;
  rescanPending: boolean;
  onSetDisplayDefaults: (next: Partial<WallDisplaySettings>) => void;
}

/**
 * The curator's album and library settings: which albums are on display,
 * the default view, rescanning, and the wall's display defaults.
 */
export function useCuratorControls({
  isCurator,
  setControlsError,
  setToast,
}: {
  isCurator: boolean;
  setControlsError: (message: string | null) => void;
  setToast: (toast: CurationToastState) => void;
}): CuratorControls {
  const albumsQuery = useAlbumCuration(isCurator);
  const setDisplayDefaults = useSetDisplayDefaults();
  const setAlbumDisplay = useSetAlbumDisplay();
  const setDefaultView = useSetDefaultView();
  const rescanLibrary = useRescanLibrary();

  const handleSetDisplay = useCallback(
    (folder: string, onDisplay: boolean) => {
      setControlsError(null);
      setAlbumDisplay.mutate(
        { folder, onDisplay },
        { onError: (err) => setControlsError(`Could not update the album: ${err.message}`) },
      );
    },
    [setAlbumDisplay, setControlsError],
  );

  const defaultViewFolders = albumsQuery.data?.defaultView;
  const handleToggleDefault = useCallback(
    (folder: string) => {
      const current = defaultViewFolders ?? [];
      const next = current.includes(folder)
        ? current.filter((f) => f !== folder)
        : [...current, folder];
      setControlsError(null);
      setDefaultView.mutate(
        { folders: next },
        { onError: (err) => setControlsError(`Could not update the default view: ${err.message}`) },
      );
    },
    [defaultViewFolders, setDefaultView, setControlsError],
  );

  const defaultStarred = albumsQuery.data?.defaultStarred ?? false;
  const handleToggleDefaultStarred = useCallback(() => {
    setControlsError(null);
    setDefaultView.mutate(
      { folders: defaultViewFolders ?? [], starred: !defaultStarred },
      { onError: (err) => setControlsError(`Could not update the default view: ${err.message}`) },
    );
  }, [defaultStarred, defaultViewFolders, setDefaultView, setControlsError]);

  const handleRescan = useCallback(() => {
    rescanLibrary.mutate(undefined, {
      onSuccess: () => setToast({ message: 'Rescanning the library…' }),
      onError: (err) => setToast({ message: `Rescan failed: ${err.message}`, tone: 'error' }),
    });
  }, [rescanLibrary, setToast]);

  const setDisplayDefaultsMutate = setDisplayDefaults.mutate;
  const handleSetDisplayDefaults = useCallback(
    (next: Partial<WallDisplaySettings>) =>
      setDisplayDefaultsMutate(next, {
        onError: (err) =>
          setToast({ message: `Could not save the defaults: ${err.message}`, tone: 'error' }),
      }),
    [setDisplayDefaultsMutate, setToast],
  );

  return {
    albums: albumsQuery.data ?? null,
    onSetDisplay: handleSetDisplay,
    onToggleDefault: handleToggleDefault,
    onToggleDefaultStarred: handleToggleDefaultStarred,
    onRescan: handleRescan,
    rescanPending: rescanLibrary.isPending,
    onSetDisplayDefaults: handleSetDisplayDefaults,
  };
}
