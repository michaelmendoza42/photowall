import { useEffect, useMemo, useRef, useState } from 'react';
import type { LibraryFacetsResponse } from '../../../../shared/api/library.js';
import {
  WALL_SPACINGS,
  type AlbumCurationResponse,
  type CurationSessionResponse,
  type WallSpacing,
} from '../../../../shared/api/curation.js';
import {
  clearFilters,
  hasAnyFilter,
  isMultiAlbumSelection,
  pickSingleAlbum,
  setFolderSelection,
  type ActiveFilters,
} from '../../state/filters.js';
import {
  buildFolderTree,
  folderCheckStates,
  folderDisplayStates,
  toggleFolderInTree,
  type FolderCheckState,
  type FolderTreeNode,
} from '../../state/folderTree.js';

export interface CurationControls {
  session: CurationSessionResponse | null;
  /** Present once the curator is signed in. */
  albums: AlbumCurationResponse | null;
  onLogin: (pin: string) => void;
  /** First-time setup: choose the PIN, proving access with the setup code. */
  onChoosePin: (pin: string, code: string) => void;
  onLogout: () => void;
  onSetDisplay: (folder: string, onDisplay: boolean) => void;
  onToggleDefault: (folder: string) => void;
  /** Add the Starred album to the default view, or take it out. */
  onToggleDefaultStarred: () => void;
  /** Show a PIN form: the curator's on /curate, the VIP PIN on /vip. */
  pinEntry: 'curator' | 'vip' | null;
  loginPending?: boolean;
}

/** This viewer's wall spacing and simple photo view. */
export interface WallControls {
  spacing: WallSpacing;
  onSpacingChange: (spacing: WallSpacing) => void;
  simplePhotoView: boolean;
  onSimplePhotoViewChange: (on: boolean) => void;
  /** This viewer chose differently from the curator's defaults. */
  customized: boolean;
  /** Go back to the curator's defaults. */
  onReset: () => void;
}

const SPACING_LABELS: Record<WallSpacing, string> = {
  none: 'No spacing',
  spaced: 'Spacing',
  framed: 'Frames',
};

export function SpacingChoice(props: {
  value: WallSpacing;
  onChange: (spacing: WallSpacing) => void;
  testIdPrefix: string;
  label: string;
}): JSX.Element {
  return (
    <div className="controls__segmented" role="radiogroup" aria-label={props.label}>
      {WALL_SPACINGS.map((spacing) => (
        <button
          key={spacing}
          type="button"
          role="radio"
          aria-checked={props.value === spacing}
          className="controls__segment"
          data-testid={`${props.testIdPrefix}-${spacing}`}
          onClick={() => props.onChange(spacing)}
        >
          {SPACING_LABELS[spacing]}
        </button>
      ))}
    </div>
  );
}

export interface ShareControls {
  onShare: () => void;
  pending?: boolean;
  url: string | null;
}

export interface ControlsPanelProps {
  open: boolean;
  onToggleOpen: () => void;
  filters: ActiveFilters;
  onFiltersChange: (next: ActiveFilters) => void;
  facets: LibraryFacetsResponse | null;
  curation: CurationControls;
  share: ShareControls;
  wall: WallControls;
  errorMessage?: string | null;
  /** Arriving at the albums just picked: another pick waits until the walk there ends. */
  albumsLocked?: boolean;
  /**
   * The pointer is on an album that a click would pick (what the wall
   * would then show), or has left it (null): the wall may get ready for it.
   */
  onAlbumIntent?: (next: ActiveFilters | null) => void;
}

export function ControlsPanel(props: ControlsPanelProps): JSX.Element {
  const {
    open,
    onToggleOpen,
    filters,
    onFiltersChange,
    facets,
    curation,
    share,
    wall,
    errorMessage,
    albumsLocked = false,
  } = props;

  const [pin, setPin] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const vipEntry = curation.pinEntry === 'vip';
  const choosingPin = curation.session !== null && !curation.session.enabled && !vipEntry;
  const isCurator = curation.session?.curator === true;
  const isVip = curation.session?.vip === true;
  const albums = isCurator ? curation.albums : null;

  const folderTree = useMemo(
    () => (facets ? buildFolderTree(facets.folders) : []),
    [facets],
  );
  const checkStates = useMemo(
    () => folderCheckStates(folderTree, filters),
    [folderTree, filters],
  );
  const displayStates = useMemo(
    () => (albums ? folderDisplayStates(folderTree, new Set(albums.onDisplay)) : null),
    [albums, folderTree],
  );
  const defaultView = useMemo(
    () => new Set(albums?.defaultView ?? []),
    [albums],
  );
  // Folders the user opened or closed; the rest open when partially
  // selected so the deselected albums inside are visible.
  const [expandedOverrides, setExpandedOverrides] = useState<
    ReadonlyMap<string, boolean>
  >(() => new Map());

  // Off by default: one album at a time, no checkboxes. A mix restored
  // from a reload or share link turns it on, and it stays on until
  // switched off.
  const [multiSelect, setMultiSelect] = useState(() => isMultiAlbumSelection(filters));
  const multiSelectTouched = useRef(false);
  useEffect(() => {
    if (!multiSelectTouched.current && isMultiAlbumSelection(filters)) setMultiSelect(true);
  }, [filters]);

  const filtersActive = hasAnyFilter(filters);
  const starredCount = facets?.starredCount ?? 0;
  // Viewers see Starred once it has photos; the curator always does.
  const showStarred = starredCount > 0 || (isCurator && curation.session?.enabled === true);

  // Keep folders that are open only because they were partial from
  // snapping shut under the cursor once they become fully (de)selected.
  function pinPartialFoldersOpen(): void {
    setExpandedOverrides((prev) => {
      const next = new Map(prev);
      for (const [folder, state] of checkStates) {
        if (state === 'partial' && !next.has(folder)) next.set(folder, true);
      }
      return next;
    });
  }

  function handleToggleFolder(path: string): void {
    pinPartialFoldersOpen();
    onFiltersChange(
      setFolderSelection(filters, toggleFolderInTree(folderTree, filters, path)),
    );
  }

  function handlePickFolder(path: string): void {
    pinPartialFoldersOpen();
    onFiltersChange(pickSingleAlbum(filters, { folder: path }));
  }

  const { onAlbumIntent } = props;
  const handleIntent = onAlbumIntent
    ? (path: string | null) => onAlbumIntent(path === null ? null : pickSingleAlbum(filters, { folder: path }))
    : undefined;

  function handleToggleExpanded(path: string, isExpanded: boolean): void {
    setExpandedOverrides((prev) => new Map(prev).set(path, !isExpanded));
  }

  function handleResetAll(): void {
    onFiltersChange(clearFilters(filters));
  }

  function handleLogin(): void {
    const trimmed = pin.trim();
    if (!trimmed) return;
    if (choosingPin) {
      if (trimmed.length < 4 || !setupCode.trim()) return;
      curation.onChoosePin(trimmed, setupCode.trim());
    } else {
      curation.onLogin(trimmed);
    }
    setPin('');
  }

  const curatorTools: CuratorTreeTools | null = displayStates
    ? {
        displayStates,
        defaultView,
        onSetDisplay: curation.onSetDisplay,
        onToggleDefault: curation.onToggleDefault,
      }
    : null;

  return (
    <div className="controls" data-testid="controls" data-open={open ? 'true' : 'false'}>
      <button
        type="button"
        className="controls__trigger"
        data-testid="controls-trigger"
        onClick={onToggleOpen}
        aria-expanded={open}
        aria-controls="controls-panel"
        aria-label={open ? 'Close controls' : 'Open controls'}
        title={open ? 'Close controls' : 'Open controls'}
      >
        <span aria-hidden="true" className="controls__trigger-glyph">
          {open ? '×' : '•'}
        </span>
      </button>

      {open && (
        <section
          id="controls-panel"
          className="controls__panel"
          data-testid="controls-panel"
          data-curator={isCurator ? 'true' : 'false'}
          aria-label="Wall controls"
        >
          <header className="controls__header">
            <h2 className="controls__title">Controls</h2>
            {filtersActive && (
              <button
                type="button"
                className="controls__link"
                data-testid="controls-reset"
                onClick={handleResetAll}
              >
                Reset
              </button>
            )}
          </header>

          {errorMessage && (
            <p className="controls__error" role="alert">
              {errorMessage}
            </p>
          )}

          <section
            className="controls__section controls__albums"
            data-testid="controls-albums"
            data-locked={albumsLocked ? 'true' : undefined}
            aria-disabled={albumsLocked || undefined}
          >
            <header className="controls__section-header">
              <h3 className="controls__section-title">Albums</h3>
              <label className="controls__toggle">
                <input
                  type="checkbox"
                  data-testid="controls-multi-select"
                  checked={multiSelect}
                  onChange={(e) => {
                    multiSelectTouched.current = true;
                    setMultiSelect(e.target.checked);
                  }}
                />
                <span>Select multiple</span>
              </label>
            </header>
            {albumsLocked && (
              <p className="controls__hint" data-testid="controls-albums-locked">
                Walking to your pick…
              </p>
            )}
            {showStarred && (
              <ul className="album-tree" data-testid="controls-starred">
                <li className="album-tree__item">
                  <div className="album-tree__row">
                    <span className="album-tree__disclosure" aria-hidden="true" />
                    {multiSelect ? (
                      <label className="album-tree__label" title="The curator’s favourite photos">
                        <input
                          type="checkbox"
                          className="album-tree__checkbox"
                          data-testid="controls-folder-starred"
                          data-selected={filters.starred ? 'true' : 'false'}
                          checked={filters.starred === true}
                          onChange={() =>
                            onFiltersChange({ ...filters, starred: !filters.starred })
                          }
                        />
                        <span className="album-tree__name">★ Favorites</span>
                        <span className="album-tree__count">{starredCount}</span>
                      </label>
                    ) : (
                      <button
                        type="button"
                        className="album-tree__label album-tree__pick"
                        title="The curator’s favourite photos"
                        data-testid="controls-folder-starred"
                        data-selected={filters.starred ? 'true' : 'false'}
                        aria-pressed={filters.starred === true}
                        onClick={() => onFiltersChange(pickSingleAlbum(filters, 'starred'))}
                      >
                        <span className="album-tree__name">★ Favorites</span>
                        <span className="album-tree__count">{starredCount}</span>
                      </button>
                    )}
                    {albums && (
                      <button
                        type="button"
                        className="album-tree__curate"
                        data-testid="controls-folder-default-starred"
                        data-default={albums.defaultStarred ? 'true' : 'false'}
                        aria-pressed={albums.defaultStarred}
                        aria-label={`${albums.defaultStarred ? 'Stop opening the wall on' : 'Open the wall on'} Favorites`}
                        title={
                          albums.defaultStarred
                            ? 'The wall opens on this album. Click to stop.'
                            : 'Open the wall on this album when nothing is picked.'
                        }
                        onClick={curation.onToggleDefaultStarred}
                      >
                        <span aria-hidden="true">⌂</span>
                      </button>
                    )}
                  </div>
                </li>
              </ul>
            )}
            {folderTree.length === 0 ? (
              <p className="controls__hint">
                {curation.session?.enabled && !isCurator
                  ? 'No albums on display yet.'
                  : 'No albums discovered yet.'}
              </p>
            ) : (
              <>
                {filters.folders.length === 0 && !filters.starred && (
                  <p className="controls__hint">
                    {curation.session?.enabled
                      ? 'Nothing picked: the wall shows its default albums.'
                      : 'Nothing picked: the wall shows every album.'}
                  </p>
                )}
                {curatorTools && (
                  <p className="controls__hint">
                    👁 lets guests pick an album; ⌂ makes the wall open on it. In the photo
                    view: ★ puts a photo in Favorites, Make private shows it only to
                    guests with the VIP PIN, Hide moves a bad shot to _hidden.
                  </p>
                )}
                <ul className="album-tree" data-testid="controls-folders">
                  {folderTree.map((node) => (
                    <AlbumTreeItem
                      key={node.path}
                      node={node}
                      depth={0}
                      checkStates={checkStates}
                      expandedOverrides={expandedOverrides}
                      onToggle={multiSelect ? handleToggleFolder : handlePickFolder}
                      onIntent={multiSelect ? undefined : handleIntent}
                      onToggleExpanded={handleToggleExpanded}
                      multiSelect={multiSelect}
                      curator={curatorTools}
                    />
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="controls__section">
            <header className="controls__section-header">
              <h3 className="controls__section-title">Share</h3>
              <button
                type="button"
                className="controls__link"
                data-testid="controls-share"
                onClick={share.onShare}
                disabled={share.pending}
              >
                Copy link to this view
              </button>
            </header>
            {share.url && (
              <input
                className="controls__create-input controls__share-url"
                data-testid="controls-share-url"
                aria-label="Share link"
                readOnly
                value={share.url}
                onFocus={(e) => e.currentTarget.select()}
              />
            )}
          </section>

          <section className="controls__section" data-testid="controls-wall">
            <header className="controls__section-header">
              <h3 className="controls__section-title">Wall</h3>
              {wall.customized && (
                <button
                  type="button"
                  className="controls__link"
                  data-testid="controls-wall-reset"
                  onClick={wall.onReset}
                >
                  Use defaults
                </button>
              )}
            </header>
            <SpacingChoice
              value={wall.spacing}
              onChange={wall.onSpacingChange}
              testIdPrefix="controls-spacing"
              label="Wall spacing"
            />
            {/* Only walls that pick photos up have something to simplify. */}
            {wall.spacing !== 'none' && (
              <label className="controls__toggle">
                <input
                  type="checkbox"
                  data-testid="controls-simple-photo-view"
                  checked={wall.simplePhotoView}
                  onChange={(e) => wall.onSimplePhotoViewChange(e.target.checked)}
                />
                <span>Simple photo view</span>
              </label>
            )}
          </section>

          {isVip && !isCurator && (
            <section className="controls__section" data-testid="controls-vip">
              <header className="controls__section-header">
                <h3 className="controls__section-title">VIP</h3>
                <button
                  type="button"
                  className="controls__link"
                  data-testid="controls-vip-logout"
                  onClick={curation.onLogout}
                >
                  Sign out
                </button>
              </header>
              <p className="controls__hint">This browser also sees the private photos.</p>
            </section>
          )}

          {curation.session &&
            !isCurator &&
            curation.pinEntry !== null &&
            !(vipEntry && isVip) && (
            <section className="controls__section" data-testid="controls-curation">
              <header className="controls__section-header">
                <h3 className="controls__section-title">{vipEntry ? 'VIP' : 'Curator'}</h3>
              </header>
                <>
                {choosingPin && (
                  <>
                    <p className="controls__hint">
                      Choose a curator PIN (4 or more characters). To prove this is your server,
                      enter the setup code from the server log, also saved as{' '}
                      <code>setup-code</code> in the curation folder.
                    </p>
                    <input
                      className="controls__create-input controls__share-url"
                      data-testid="controls-curator-setup-code"
                      name="controls-curator-setup-code"
                      aria-label="Setup code"
                      placeholder="Setup code"
                      autoComplete="off"
                      value={setupCode}
                      onChange={(e) => setSetupCode(e.target.value)}
                    />
                  </>
                )}
                <div className="controls__create">
                  <input
                    type="password"
                    className="controls__create-input"
                    data-testid="controls-curator-pin"
                    name="controls-curator-pin"
                    aria-label={
                      vipEntry ? 'VIP PIN' : choosingPin ? 'New curator PIN' : 'Curator PIN'
                    }
                    placeholder={
                      vipEntry ? 'VIP PIN' : choosingPin ? 'New curator PIN' : 'Curator PIN'
                    }
                    autoComplete={choosingPin ? 'new-password' : 'current-password'}
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleLogin();
                    }}
                  />
                  <button
                    type="button"
                    className="controls__create-button"
                    data-testid="controls-curator-login"
                    onClick={handleLogin}
                    disabled={!pin.trim() || curation.loginPending}
                  >
                    {choosingPin ? 'Set PIN' : 'Unlock'}
                  </button>
                </div>
                </>
            </section>
          )}
        </section>
      )}
    </div>
  );
}

interface CuratorTreeTools {
  displayStates: ReadonlyMap<string, FolderCheckState>;
  defaultView: ReadonlySet<string>;
  onSetDisplay: (folder: string, onDisplay: boolean) => void;
  onToggleDefault: (folder: string) => void;
}

interface AlbumTreeItemProps {
  node: FolderTreeNode;
  depth: number;
  checkStates: ReadonlyMap<string, FolderCheckState>;
  expandedOverrides: ReadonlyMap<string, boolean>;
  onToggle: (path: string) => void;
  /** The pointer came onto a row that a click would pick, or left it (null). */
  onIntent?: ((path: string | null) => void) | undefined;
  onToggleExpanded: (path: string, isExpanded: boolean) => void;
  /** Checkboxes when on; otherwise each row picks just that album. */
  multiSelect: boolean;
  curator: CuratorTreeTools | null;
}

function AlbumTreeItem(props: AlbumTreeItemProps): JSX.Element {
  const {
    node,
    depth,
    checkStates,
    expandedOverrides,
    onToggle,
    onIntent,
    onToggleExpanded,
    multiSelect,
    curator,
  } = props;
  const displayState = curator?.displayStates.get(node.path);
  const state = checkStates.get(node.path) ?? 'none';
  const hasChildren = node.children.length > 0;
  const isExpanded =
    hasChildren && (expandedOverrides.get(node.path) ?? state === 'partial');
  const checkboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (checkboxRef.current) checkboxRef.current.indeterminate = state === 'partial';
  }, [state, multiSelect]);
  const selectedAttr = state === 'all' ? 'true' : state === 'partial' ? 'partial' : 'false';
  const name = (
    <>
      <span className="album-tree__name" data-hidden-folder={node.hidden ? 'true' : undefined}>
        {node.hidden ? 'Hidden' : node.name}
      </span>
      <span className="album-tree__count">{node.photoCount}</span>
    </>
  );

  return (
    <li className="album-tree__item">
      <div className="album-tree__row" style={{ paddingLeft: `${depth * 18}px` }}>
        {hasChildren ? (
          <button
            type="button"
            className="album-tree__disclosure"
            data-testid={`controls-folder-expand-${node.path}`}
            aria-expanded={isExpanded}
            aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${node.name}`}
            onClick={() => onToggleExpanded(node.path, isExpanded)}
          >
            <span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>
          </button>
        ) : (
          <span className="album-tree__disclosure" aria-hidden="true" />
        )}
        {multiSelect ? (
          <label className="album-tree__label" title={node.path}>
            <input
              ref={checkboxRef}
              type="checkbox"
              className="album-tree__checkbox"
              data-testid={`controls-folder-${node.path}`}
              data-selected={selectedAttr}
              checked={state === 'all'}
              onChange={() => onToggle(node.path)}
            />
            {name}
          </label>
        ) : (
          <button
            type="button"
            className="album-tree__label album-tree__pick"
            title={node.path}
            data-testid={`controls-folder-${node.path}`}
            data-selected={selectedAttr}
            aria-pressed={state === 'all'}
            onClick={() => onToggle(node.path)}
            onPointerEnter={onIntent ? () => onIntent(node.path) : undefined}
            onPointerLeave={onIntent ? () => onIntent(null) : undefined}
          >
            {name}
          </button>
        )}
        {curator && displayState && (
          <>
            <button
              type="button"
              className="album-tree__curate"
              data-testid={`controls-folder-display-${node.path}`}
              data-display={displayState}
              aria-pressed={displayState === 'all'}
              aria-label={
                displayState === 'all'
                  ? `Put ${node.name} in storage`
                  : `Put ${node.name} on display`
              }
              title={
                displayState === 'all'
                  ? 'On display. Click to put in storage.'
                  : displayState === 'partial'
                    ? 'Partly in storage. Click to put all on display.'
                    : 'In storage. Click to put on display.'
              }
              onClick={() => curator.onSetDisplay(node.path, displayState !== 'all')}
            >
              <EyeIcon state={displayState} />
            </button>
            <button
              type="button"
              className="album-tree__curate"
              data-testid={`controls-folder-default-${node.path}`}
              data-default={curator.defaultView.has(node.path) ? 'true' : 'false'}
              aria-pressed={curator.defaultView.has(node.path)}
              aria-label={`${curator.defaultView.has(node.path) ? 'Stop opening the wall on' : 'Open the wall on'} ${node.name}`}
              title={
                curator.defaultView.has(node.path)
                  ? 'The wall opens on this album. Click to stop.'
                  : 'Open the wall on this album when nothing is picked.'
              }
              onClick={() => curator.onToggleDefault(node.path)}
            >
              <span aria-hidden="true">⌂</span>
            </button>
          </>
        )}
      </div>
      {isExpanded && (
        <ul className="album-tree" role="group">
          {node.children.map((child) => (
            <AlbumTreeItem
              key={child.path}
              node={child}
              depth={depth + 1}
              checkStates={checkStates}
              expandedOverrides={expandedOverrides}
              onToggle={onToggle}
              onIntent={onIntent}
              onToggleExpanded={onToggleExpanded}
              multiSelect={multiSelect}
              curator={curator}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** Open eye: guests can pick it. Faded: partly. Slashed: only the curator sees it. */
function EyeIcon({ state }: { state: FolderCheckState }): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      opacity={state === 'partial' ? 0.6 : 1}
    >
      <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" />
      <circle cx="12" cy="12" r="2.8" />
      {state === 'none' && <path d="M4 20 20 4" />}
    </svg>
  );
}
