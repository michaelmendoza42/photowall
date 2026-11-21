import { useCallback, useState } from 'react';
import { usePhotoEdit } from '../../../hooks/useCuration.js';
import { isNeutralEdit, type PhotoEdit } from '../../../../../shared/api/edits.js';
import type { PhotoQueryRecord } from '../../../../../shared/api/photos.js';
import type { CurationToastState } from '../CurationToast.js';

export interface EditorSession {
  /** The photo open in the editor, or null when it is closed. */
  editingPhoto: PhotoQueryRecord | null;
  /** Open the editor on a photo. */
  open: (photo: PhotoQueryRecord) => void;
  /** "Auto straighten": open the editor running Auto: General. */
  openAuto: (photo: PhotoQueryRecord) => void;
  /** Props for the editor while it is open. */
  editor: {
    saving: boolean;
    error: string | null;
    autoOnOpen: 'general' | undefined;
    onCancel: () => void;
    onSave: (edit: PhotoEdit) => void;
    onRevert: () => void;
  };
}

/** The photo editor: opening it, and saving or reverting an edit (the toast can undo it). */
export function useEditorSession({
  onSaved,
  setToast,
}: {
  /** The edit is saved: show the changed photo. */
  onSaved: (photo: PhotoQueryRecord) => void;
  setToast: (toast: CurationToastState) => void;
}): EditorSession {
  const photoEdit = usePhotoEdit();
  const [editingPhoto, setEditingPhoto] = useState<PhotoQueryRecord | null>(null);
  // "Auto straighten" opens the editor running Auto: General.
  const [editAuto, setEditAuto] = useState<'general' | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const open = useCallback((photo: PhotoQueryRecord) => {
    setEditError(null);
    setEditAuto(null);
    setEditingPhoto(photo);
  }, []);
  const openAuto = useCallback((photo: PhotoQueryRecord) => {
    setEditError(null);
    setEditAuto('general');
    setEditingPhoto(photo);
  }, []);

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
              onSaved(result.photo);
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
    [photoEdit, onSaved, setToast],
  );

  return {
    editingPhoto,
    open,
    openAuto,
    editor: {
      saving: photoEdit.isPending,
      error: editError,
      autoOnOpen: editAuto ?? undefined,
      onCancel: () => setEditingPhoto(null),
      onSave: (edit) => {
        if (editingPhoto) runEdit(editingPhoto, isNeutralEdit(edit) ? null : edit);
      },
      onRevert: () => {
        if (editingPhoto) runEdit(editingPhoto, null);
      },
    },
  };
}
