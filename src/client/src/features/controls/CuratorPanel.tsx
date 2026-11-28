import { useEffect, useState } from 'react';
import {
  RANDOM_FRAME_POOLS,
  type CurationSessionResponse,
  type RandomFramePool,
  type WallDisplaySettings,
} from '../../../../shared/api/curation.js';
import type { ReviewStatusResponse } from '../../../../shared/api/review.js';
import { SpacingChoice } from './ControlsPanel.js';

/** Review the photos on the wall, or every photo in the library. */
export type ReviewScope = 'wall' | 'library';

export interface ReviewControls {
  scope: ReviewScope;
  onScopeChange: (scope: ReviewScope) => void;
  status: ReviewStatusResponse | null;
  onScan: () => void;
  onStopScan: () => void;
  scanPending?: boolean;
  /** Open the queue in the photo view. */
  onStartReview: () => void;
  reviewPending?: boolean;
  /** Clicking a photo on the wall flags it instead of opening it. */
  flagMode: boolean;
  onFlagModeChange: (on: boolean) => void;
  /** Leave processed photos off the wall. */
  hideProcessed: boolean;
  onHideProcessedChange: (on: boolean) => void;
}

export interface CuratorPanelProps {
  open: boolean;
  onToggleOpen: () => void;
  session: CurationSessionResponse;
  onLogout: () => void;
  /** Set or change the VIP PIN; null turns authorized guests off. */
  onSetVipPin: (pin: string | null) => void;
  vipPinPending?: boolean;
  onRescan: () => void;
  rescanPending?: boolean;
  /** Play the walk-in intro again, ending on the current view (for tuning it). */
  onReplayIntro: () => void;
  /** The experimental walk between albums is on in this browser (a feature flag). */
  walkBetweenAlbums: boolean;
  onWalkBetweenAlbumsChange: (on: boolean) => void;
  /** The wall shows what guests see; curator tools keep working. */
  previewAsGuest: boolean;
  onPreviewAsGuestChange: (on: boolean) => void;
  /** Save the defaults every visitor's wall and photo view start from. */
  onSetDisplayDefaults: (display: Partial<WallDisplaySettings>) => void;
  review: ReviewControls;
}

const RANDOM_FRAME_LABELS: Record<RandomFramePool, string> = {
  standard: 'Standard',
  fancy: 'Fancy',
  both: 'Both',
};

const SCOPE_LABELS: Record<ReviewScope, string> = {
  wall: 'This wall',
  library: 'Whole library',
};

/**
 * The curator's own menu, apart from the viewer's controls: review
 * (scan, queue, flag mode), display defaults, guest preview, the VIP
 * PIN, rescanning, and replaying the walk-in intro.
 */
export function CuratorPanel(props: CuratorPanelProps): JSX.Element {
  const { open, onToggleOpen, session, review } = props;
  const [vipPin, setVipPin] = useState('');
  // The default's checkbox answers at once; the saved value catches up.
  const savedDefaultSimple = session.display.simplePhotoView;
  const [defaultSimple, setDefaultSimple] = useState(savedDefaultSimple);
  useEffect(() => setDefaultSimple(savedDefaultSimple), [savedDefaultSimple]);
  const savedFeaturedFrames = session.display.featuredFrames;
  const [featuredFrames, setFeaturedFrames] = useState(savedFeaturedFrames);
  useEffect(() => setFeaturedFrames(savedFeaturedFrames), [savedFeaturedFrames]);

  function handleSetVipPin(): void {
    const trimmed = vipPin.trim();
    if (trimmed.length < 4) return;
    props.onSetVipPin(trimmed);
    setVipPin('');
  }

  const scan = review.status?.scan ?? null;
  const counts = review.status?.counts ?? null;
  const unscanned = counts?.unscanned ?? 0;

  return (
    <div className="curator-menu" data-testid="curator-menu" data-open={open ? 'true' : 'false'}>
      <button
        type="button"
        className="controls__trigger curator-menu__trigger"
        data-testid="curator-menu-trigger"
        onClick={onToggleOpen}
        aria-expanded={open}
        aria-controls="curator-menu-panel"
        aria-label={open ? 'Close curator menu' : 'Open curator menu'}
        title={open ? 'Close curator menu' : 'Curator menu'}
      >
        <span aria-hidden="true" className="controls__trigger-glyph">
          {open ? '×' : '✦'}
        </span>
      </button>

      {open && (
        <section
          id="curator-menu-panel"
          className="controls__panel curator-menu__panel"
          data-testid="curator-menu-panel"
          aria-label="Curator menu"
        >
          <header className="controls__header">
            <h2 className="controls__title">Curator</h2>
            <button
              type="button"
              className="controls__link"
              data-testid="controls-curator-logout"
              onClick={props.onLogout}
            >
              Lock
            </button>
          </header>

          <section className="controls__section" data-testid="curator-review">
            <header className="controls__section-header">
              <h3 className="controls__section-title">Review</h3>
            </header>
            <div className="controls__segmented" role="radiogroup" aria-label="Review scope">
              {(['wall', 'library'] as const).map((scope) => (
                <button
                  key={scope}
                  type="button"
                  role="radio"
                  aria-checked={review.scope === scope}
                  className="controls__segment"
                  data-testid={`review-scope-${scope}`}
                  onClick={() => review.onScopeChange(scope)}
                >
                  {SCOPE_LABELS[scope]}
                </button>
              ))}
            </div>
            {counts && (
              <p className="controls__hint" data-testid="review-counts">
                {counts.queued === 0
                  ? 'Nothing to review.'
                  : `${counts.queued} to review: ${[
                      counts.faces > 0 ? `${counts.faces} with faces` : null,
                      counts.tilt > 0 ? `${counts.tilt} crooked` : null,
                      counts.manual > 0 ? `${counts.manual} flagged by you` : null,
                    ]
                      .filter(Boolean)
                      .join(', ')}.`}{' '}
                {counts.processed} of {counts.photos} processed.
              </p>
            )}
            {scan?.running ? (
              <p className="controls__hint" data-testid="review-scan-progress">
                Scanning {scan.done} of {scan.total}…{' '}
                <button type="button" className="controls__link" onClick={review.onStopScan} data-testid="review-scan-stop">
                  Stop
                </button>
              </p>
            ) : (
              <>
                <button
                  type="button"
                  className="controls__create-button curator-menu__wide"
                  data-testid="review-scan"
                  onClick={review.onScan}
                  disabled={review.scanPending || unscanned === 0}
                  title="Look for clearly visible faces and crooked photos. Processed photos and photos already scanned are skipped."
                >
                  {unscanned > 0 ? `Scan ${unscanned} photos for faces and tilt` : 'All photos scanned'}
                </button>
                {scan?.error && <p className="controls__error">Scan stopped: {scan.error}</p>}
              </>
            )}
            <button
              type="button"
              className="controls__create-button curator-menu__wide"
              data-testid="review-start"
              onClick={review.onStartReview}
              disabled={review.reviewPending || !counts || counts.queued === 0}
            >
              Review {counts?.queued ?? 0} photos
            </button>
            <label className="controls__toggle">
              <input
                type="checkbox"
                data-testid="review-flag-mode"
                checked={review.flagMode}
                onChange={(e) => review.onFlagModeChange(e.target.checked)}
              />
              <span>Flag mode: click photos on the wall to flag them (F)</span>
            </label>
            <label className="controls__toggle">
              <input
                type="checkbox"
                data-testid="review-hide-processed"
                checked={review.hideProcessed}
                onChange={(e) => review.onHideProcessedChange(e.target.checked)}
              />
              <span>Hide processed photos</span>
            </label>
          </section>

          <section className="controls__section">
            <header className="controls__section-header">
              <h3 className="controls__section-title">Defaults</h3>
            </header>
            <p className="controls__hint">
              {session.libraryWrites
                ? 'Hidden photos move into a _hidden folder inside their album; nothing is deleted.'
                : 'Hiding photos is off here: the library folder isn’t writable.'}
            </p>
            <p className="controls__hint">Everyone’s wall starts like this:</p>
            <SpacingChoice
              value={session.display.spacing}
              onChange={(spacing) => props.onSetDisplayDefaults({ spacing })}
              testIdPrefix="controls-default-spacing"
              label="Default wall spacing"
            />
            <label className="controls__toggle">
              <input
                type="checkbox"
                data-testid="controls-default-simple-photo-view"
                checked={defaultSimple}
                onChange={(e) => {
                  setDefaultSimple(e.target.checked);
                  props.onSetDisplayDefaults({ simplePhotoView: e.target.checked });
                }}
              />
              <span>Simple photo view by default (no pick-up off the wall)</span>
            </label>
            <label className="controls__toggle">
              <input
                type="checkbox"
                data-testid="controls-featured-frames"
                checked={featuredFrames}
                onChange={(e) => {
                  setFeaturedFrames(e.target.checked);
                  props.onSetDisplayDefaults({ featuredFrames: e.target.checked });
                }}
              />
              <span>Frame featured photos on walls without frames</span>
            </label>
            <p className="controls__hint">Random frames come from:</p>
            <div className="controls__segmented" role="radiogroup" aria-label="Random frames">
              {RANDOM_FRAME_POOLS.map((pool) => (
                <button
                  key={pool}
                  type="button"
                  role="radio"
                  aria-checked={session.display.randomFrames === pool}
                  className="controls__segment"
                  data-testid={`controls-random-frames-${pool}`}
                  onClick={() => props.onSetDisplayDefaults({ randomFrames: pool })}
                >
                  {RANDOM_FRAME_LABELS[pool]}
                </button>
              ))}
            </div>
          </section>

          <section className="controls__section">
            <header className="controls__section-header">
              <h3 className="controls__section-title">Guests</h3>
            </header>
            <label className="controls__toggle">
              <input
                type="checkbox"
                data-testid="controls-preview-guest"
                checked={props.previewAsGuest}
                onChange={(e) => props.onPreviewAsGuestChange(e.target.checked)}
              />
              <span>Preview as guest</span>
            </label>
            <p className="controls__hint" data-testid="controls-vip-pin-status">
              {session.vipPinSet
                ? 'VIP PIN is on: guests who enter it at /vip see private photos. Changing it signs them all out.'
                : 'Set a VIP PIN to let guests who enter it at /vip see private photos.'}
            </p>
            <div className="controls__create">
              <input
                type="password"
                className="controls__create-input"
                data-testid="controls-vip-pin"
                name="controls-vip-pin"
                aria-label={session.vipPinSet ? 'New VIP PIN' : 'VIP PIN'}
                placeholder={session.vipPinSet ? 'New VIP PIN' : 'VIP PIN'}
                autoComplete="new-password"
                value={vipPin}
                onChange={(e) => setVipPin(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSetVipPin();
                }}
              />
              <button
                type="button"
                className="controls__create-button"
                data-testid="controls-vip-pin-set"
                onClick={handleSetVipPin}
                disabled={vipPin.trim().length < 4 || props.vipPinPending}
              >
                {session.vipPinSet ? 'Change' : 'Set'}
              </button>
            </div>
            {session.vipPinSet && (
              <button
                type="button"
                className="controls__link"
                data-testid="controls-vip-pin-off"
                onClick={() => props.onSetVipPin(null)}
                disabled={props.vipPinPending}
              >
                Turn off VIP PIN
              </button>
            )}
          </section>

          <section className="controls__section">
            <button
              type="button"
              className="controls__link"
              data-testid="controls-rescan"
              onClick={props.onRescan}
              disabled={props.rescanPending}
            >
              Rescan library
            </button>
          </section>

          <section className="controls__section">
            <p className="controls__hint">Debug</p>
            <button
              type="button"
              className="controls__link"
              data-testid="controls-replay-intro"
              onClick={props.onReplayIntro}
            >
              Replay intro
            </button>
            <label className="controls__toggle">
              <input
                type="checkbox"
                data-testid="controls-walk-between-albums"
                checked={props.walkBetweenAlbums}
                onChange={(e) => props.onWalkBetweenAlbumsChange(e.target.checked)}
              />
              <span>Experimental: walk between albums (this browser, reloads)</span>
            </label>
          </section>
        </section>
      )}
    </div>
  );
}
