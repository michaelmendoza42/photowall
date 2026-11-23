import { useCallback, useState } from 'react';
import { useUpdateLibraryRoot } from '../../../hooks/useLibrary.js';

/** Pointing the server at another library root, from the config-error screen. */
export function useLibraryRootChange({
  onChanged,
  setControlsError,
}: {
  onChanged: () => void;
  setControlsError: (message: string | null) => void;
}): { onRootChange: (nextRoot: string) => void; pending: boolean; error: string | null } {
  const updateLibraryRoot = useUpdateLibraryRoot();
  const [libraryRootError, setLibraryRootError] = useState<string | null>(null);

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
          onSuccess: onChanged,
          onError: (err) => {
            setLibraryRootError(`Could not open that root: ${err.message}`);
          },
        },
      );
    },
    [updateLibraryRoot, onChanged, setControlsError],
  );

  return {
    onRootChange: handleLibraryRootChange,
    pending: updateLibraryRoot.isPending,
    error: libraryRootError,
  };
}
