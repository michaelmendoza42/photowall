import type { ReactNode } from 'react';
import { PhotoInfoPanel } from './PhotoInfoPanel.js';

/**
 * The photo view's one menu: the photo's details pop up at the bottom right
 * and, for the curator, every action on it lines up along the bottom. Dismissed by its button, Escape, I
 * or a tap beside the photo (the lightbox handles the last three).
 */
export function PhotoMenu({
  open,
  onToggle,
  photoId,
  viewAsGuest,
  flags,
  actions,
}: {
  open: boolean;
  onToggle: () => void;
  photoId: string;
  viewAsGuest?: boolean;
  /** The photo's review flags, shown above its details. */
  flags: ReactNode;
  /** The curator's buttons; null for guests. */
  actions: ReactNode;
}) {
  return (
    <>
      {open && (
        <div className="photo-menu" id="photo-menu" data-testid="photo-menu">
          <PhotoInfoPanel photoId={photoId} viewAsGuest={viewAsGuest} />
        </div>
      )}
      {open && (flags || actions) && (
        <div
          className="photo-menu__bar"
          role="group"
          aria-label="Photo actions"
          data-testid="photo-menu-actions"
        >
          {flags && <div className="photo-menu__row">{flags}</div>}
          {actions && <div className="photo-menu__row">{actions}</div>}
        </div>
      )}
      <button
        type="button"
        className="focused-photo__menu"
        onClick={onToggle}
        aria-label={open ? 'Close photo menu' : 'Photo menu'}
        aria-expanded={open}
        aria-controls="photo-menu"
        data-testid="focused-photo-menu"
        title="Details and actions (I)"
      >
        ⋯
      </button>
    </>
  );
}
