import { promises as fs } from 'node:fs';
import {
  isInHiddenFolder,
  type FrameChoice,
  type FrameMat,
  type PhotoFrame,
  type WallDisplaySettings,
} from '../../shared/api/curation.js';
import type { LibraryService } from '../snapshots/library-service.js';
import type { PhotoRecord } from '../scanner/types.js';
import type { PersistedSnapshot } from '../snapshots/schema.js';
import { isNeutralEdit, normalizeEdit, type PhotoEdit } from '../../shared/api/edits.js';
import { reviewState, type PhotoReviewState } from '../../shared/api/review.js';
import { appendEditLog, withEdit, type EditedPhotoRecord } from './edits.js';
import { CurationAuth } from './auth.js';
import { buildCatalog, updateDisplay, type Catalog, type CurationRole } from './catalog.js';
import {
  hiddenDestinationDir,
  movePhoto,
  PhotoMoveError,
  restoreDestinationDir,
} from './mover.js';
import {
  appendMoveLog,
  ensureCurationPaths,
  type AlbumSettings,
  type CurationPaths,
  type PhotoFlag,
  type StoredReviewMeasures,
} from './storage.js';
import { ShareService } from './shares.js';
import { CurationStore, folderOf, type ScannedFile } from './store.js';

/** How often, at most, a request checks for changes another process made. */
const REFRESH_CHECK_MS = 1000;

export class CurationActionError extends Error {
  constructor(
    public readonly code:
      | 'library_writes_disabled'
      | 'photo_not_found'
      | 'photo_not_hidden'
      | 'photo_already_hidden',
    message: string,
  ) {
    super(message);
    this.name = 'CurationActionError';
  }
}

export interface CurationServiceOptions {
  library: LibraryService;
  curationRoot: string;
  /**
   * A PIN from the environment. Without one, the curator chooses a PIN on
   * /curate; until then curation is off and everything outside `_hidden`
   * is visible.
   */
  curatorPin: string | null;
  /** Allow moving photos; still off when the library isn't writable. */
  libraryWrites: boolean;
  /** Where to report the one-time import of the JSON curation files. */
  log?: (message: string, detail?: Record<string, unknown>) => void;
}

/**
 * The curator's actions on the library: album settings, per-photo flags,
 * frames, edits and review, and moving photos into and out of `_hidden`.
 * Builds the catalog a role may see. State lives in `CurationStore`, keyed
 * by each photo's permanent id; who holds which role is `auth`'s business.
 */
export class CurationService {
  private paths: CurationPaths | null = null;
  private authority: CurationAuth | null = null;
  private storage: CurationStore | null = null;
  private shares: ShareService | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private catalogCache = new Map<string, Catalog>();
  private libraryWritable = false;
  private lastRefreshCheck = 0;

  constructor(private readonly options: CurationServiceOptions) {}

  async initialize(): Promise<void> {
    this.paths = await ensureCurationPaths(this.options.curationRoot);
    const known: ScannedFile[] = this.options.library.getActiveSnapshot()?.photos ?? [];
    this.storage = await CurationStore.open(this.paths, known, this.options.log);
    this.shares = new ShareService(this.paths.sharesDir);
    // From here on, every scan takes its photo ids from the registry.
    this.options.library.setPhotoIdResolver((files) => this.resolvePhotoIds(files));
    this.authority = new CurationAuth(this.paths, this.options.curatorPin, () => this.catalogCache.clear());
    await this.authority.initialize();
    this.libraryWritable = await fs
      .access(this.options.library.getLibraryRoot(), fs.constants.W_OK)
      .then(() => true, () => false);
  }

  /**
   * Pick up changes another process made to this curation folder since we
   * last looked. Cheap (one pragma and one stat), at most once a second.
   */
  async refreshIfChanged(): Promise<void> {
    const now = Date.now();
    if (now - this.lastRefreshCheck < REFRESH_CHECK_MS) return;
    this.lastRefreshCheck = now;
    if (this.store.refresh()) this.catalogCache.clear();
    await this.auth.refresh();
  }

  /** Curator PIN, VIP PIN and session tokens. */
  get auth(): CurationAuth {
    if (!this.authority) throw new Error('CurationService.initialize must be called first');
    return this.authority;
  }

  get enabled(): boolean {
    return this.auth.enabled;
  }

  get libraryWrites(): boolean {
    return this.enabled && this.options.libraryWrites && this.libraryWritable;
  }

  getPaths(): CurationPaths {
    if (!this.paths) throw new Error('CurationService.initialize must be called first');
    return this.paths;
  }

  /**
   * Give each scanned file its permanent photo id (see
   * `CurationStore.resolveScan`). The library calls this on every scan
   * once `initialize` has registered it. Share links naming a folder that
   * moved as a whole follow it, like the album settings do.
   */
  async resolvePhotoIds(files: readonly ScannedFile[]): Promise<Map<string, string>> {
    const resolution = this.store.resolveScan(files);
    this.catalogCache.clear();
    const changed = await this.shares!.followFolders(resolution.folderMoves);
    if (resolution.folderMoves.size > 0) {
      this.options.log?.('curation followed folders moved on disk', {
        folders: Object.fromEntries(resolution.folderMoves),
        shareLinks: changed,
      });
    }
    return resolution.ids;
  }

  /** Album settings while curation is on, else null. */
  getSettings(): AlbumSettings | null {
    return this.enabled ? this.store.settings : null;
  }

  catalogFor(role: CurationRole): Catalog | null {
    const snapshot = this.options.library.getActiveSnapshot();
    if (!snapshot) return null;
    const key = `${snapshot.snapshotId}:${role}`;
    const cached = this.catalogCache.get(key);
    if (cached) return cached;
    const store = this.store;
    const edited =
      store.edits.size === 0
        ? snapshot
        : { ...snapshot, photos: snapshot.photos.map((photo) => withEdit(photo, store.edits.get(photo.id))) };
    const catalog = buildCatalog({
      snapshot: edited,
      settings: this.getSettings(),
      role,
      starredIds: store.flag('starred'),
      privateIds: store.flag('private'),
      featuredIds: store.flag('featured'),
      photoFrames: store.frames,
      reviewFor: (photo) => this.reviewOf(photo),
    });
    // One snapshot at a time; every write clears the cache.
    if (this.catalogCache.size > 4) this.catalogCache.clear();
    this.catalogCache.set(key, catalog);
    return catalog;
  }

  setDisplay(folder: string, onDisplay: boolean): Promise<AlbumSettings> {
    return this.saveSettings((settings) =>
      updateDisplay({ settings, folders: this.requireSnapshot().folders, folder, onDisplay }),
    );
  }

  setDefaultView(folders: readonly string[], starred?: boolean): Promise<AlbumSettings> {
    return this.saveSettings((settings) => ({
      ...settings,
      defaultView: [...new Set(folders)].sort(),
      defaultStarred: starred ?? settings.defaultStarred,
    }));
  }

  /** The curator's defaults for wall spacing and photo-view frames. */
  setDisplayDefaults(display: Partial<WallDisplaySettings>): Promise<AlbumSettings> {
    return this.saveSettings((settings) => ({ ...settings, display: { ...settings.display, ...display } }));
  }

  /**
   * Set a photo flag: `starred` puts it in Favorites, `private` keeps it
   * from guests. Only curation changes; the file is untouched.
   */
  setPhotoFlag(photoId: string, flag: PhotoFlag, on: boolean): Promise<PhotoRecord> {
    return this.serialize(async () => {
      const photo = this.requirePhoto(photoId);
      if (this.store.flag(flag).has(photo.id) !== on) {
        this.write(photo, (tx) => tx.setFlag(photo.id, flag, on));
      }
      return photo;
    });
  }

  /**
   * Feature a photo, making it its album's centerpiece, or stop featuring
   * it. An album (one folder) has at most one featured photo: featuring
   * another replaces the current one only with `replace`; otherwise
   * nothing changes and the current one comes back as `current`. `frame`
   * and `mat` set the frame it hangs in (a left-out mat is kept); left
   * out, the photo keeps whatever frame it has.
   */
  setFeatured(
    photoId: string,
    featured: boolean,
    replace: boolean,
    frame?: FrameChoice,
    mat?: FrameMat,
  ): Promise<{ photo: PhotoRecord } | { current: PhotoRecord }> {
    return this.serialize(async () => {
      const photo = this.requirePhoto(photoId);
      const set = this.store.flag('featured');
      if (featured && isInHiddenFolder(photo.directoryPath)) {
        throw new CurationActionError('photo_already_hidden', 'a hidden photo cannot be featured');
      }
      if (!featured) {
        if (set.has(photo.id)) this.write(photo, (tx) => tx.setFlag(photo.id, 'featured', false));
        return { photo };
      }
      if (set.has(photo.id)) {
        if (frame) this.storeFrame(photo, frame, mat);
        return { photo };
      }
      // Photos no longer in the library still hold their folder's place,
      // so they count (and are replaced) like any other.
      const others = [...set].filter((uid) => {
        const where = this.store.pathOf(uid);
        return where !== undefined && folderOf(where) === photo.directoryPath;
      });
      if (others.length > 0 && !replace) {
        const current = this.requireSnapshot().photos.find((candidate) => candidate.id === others[0]);
        if (current) return { current };
      }
      this.write(photo, (tx) => {
        for (const uid of others) tx.setFlag(uid, 'featured', false);
        tx.setFlag(photo.id, 'featured', true);
      });
      if (frame) this.storeFrame(photo, frame, mat);
      return { photo };
    });
  }

  /**
   * Pick the frame and mat a photo hangs in. `random` with the frame's own
   * mat is what an unpicked photo gets, so it clears the pick.
   */
  setPhotoFrame(photoId: string, frame: FrameChoice, mat: FrameMat): Promise<PhotoRecord> {
    return this.serialize(async () => {
      const photo = this.requirePhoto(photoId);
      this.storeFrame(photo, frame, mat);
      return photo;
    });
  }

  /** Inside `serialize`. A left-out mat keeps the photo's current one. */
  private storeFrame(photo: PhotoRecord, frame: FrameChoice, mat?: FrameMat): void {
    const current = this.store.frames.get(photo.id);
    const next: PhotoFrame = { frame, mat: mat ?? current?.mat ?? 'frame' };
    if (current?.frame === next.frame && current.mat === next.mat) return;
    const cleared = next.frame === 'random' && next.mat === 'frame';
    this.write(photo, (tx) => tx.setFrame(photo.id, cleared ? null : next));
  }

  /** The light edit for a photo, if the curator made one. */
  editFor(photoId: string): PhotoEdit | undefined {
    return this.store.edits.get(photoId);
  }

  /**
   * Save the curator's edit for a photo. Only the recipe is stored; the
   * original file is never touched. A neutral edit reverts.
   */
  saveEdit(photoId: string, edit: PhotoEdit): Promise<EditedPhotoRecord> {
    return this.serialize(async () => {
      const photo = this.requirePhoto(photoId);
      const normalized = normalizeEdit(edit);
      if (isNeutralEdit(normalized)) return this.dropEdit(photo);
      this.write(photo, (tx) => tx.setEdit(photo.id, normalized));
      await appendEditLog(this.getPaths(), {
        at: new Date().toISOString(),
        action: 'edit',
        path: photo.relativePath,
        edit: normalized,
      });
      return withEdit(photo, normalized);
    });
  }

  /** Forget a photo's edit, so it shows as the original again. */
  revertEdit(photoId: string): Promise<EditedPhotoRecord> {
    return this.serialize(async () => this.dropEdit(this.requirePhoto(photoId)));
  }

  private async dropEdit(photo: PhotoRecord): Promise<EditedPhotoRecord> {
    if (this.store.edits.has(photo.id)) {
      this.write(photo, (tx) => tx.setEdit(photo.id, null));
      await appendEditLog(this.getPaths(), {
        at: new Date().toISOString(),
        action: 'revert',
        path: photo.relativePath,
      });
    }
    return photo;
  }

  /**
   * The curator has dealt with a photo: edited, made private, starred,
   * featured or hidden it, or marked it processed in review.
   */
  isProcessed(photo: PhotoRecord): boolean {
    const store = this.store;
    return (
      store.edits.has(photo.id) ||
      store.flag('reviewed').has(photo.id) ||
      store.flag('private').has(photo.id) ||
      store.flag('starred').has(photo.id) ||
      store.flag('featured').has(photo.id) ||
      isInHiddenFolder(photo.directoryPath)
    );
  }

  /** Review flags and processed state, or undefined when there is nothing to say. */
  reviewOf(photo: PhotoRecord): PhotoReviewState | undefined {
    const stored = this.store.measures.get(photo.id);
    const state = reviewState({
      measures: stored?.source === sourceOf(photo) ? stored : undefined,
      manual: this.store.flag('flagged').has(photo.id),
      processed: this.isProcessed(photo),
    });
    return state.processed || state.flags.length > 0 ? state : undefined;
  }

  /** Measured by the current detector, on the file as it is now. */
  isMeasured(photo: PhotoRecord, detector: number): boolean {
    const stored = this.store.measures.get(photo.id);
    return stored !== undefined && stored.source === sourceOf(photo) && stored.detector === detector;
  }

  /** Store what the review scan measured, by photo, merged into what is already saved. */
  saveReviewMeasures(entries: readonly [PhotoRecord, StoredReviewMeasures][]): Promise<void> {
    return this.serialize(async () => {
      this.store.write((tx) => {
        for (const [photo, measures] of entries) {
          tx.register(photo.id, photo);
          tx.setMeasures(photo.id, measures);
        }
      });
      this.catalogCache.clear();
    });
  }

  /**
   * Mark a photo processed, or not. Marking it processed also clears a
   * hand flag: the curator has had the look they flagged it for.
   */
  setProcessed(photoId: string, processed: boolean): Promise<PhotoRecord> {
    return this.serialize(async () => {
      const photo = this.requirePhoto(photoId);
      this.write(photo, (tx) => {
        tx.setFlag(photo.id, 'reviewed', processed);
        if (processed) tx.setFlag(photo.id, 'flagged', false);
      });
      return photo;
    });
  }

  hidePhoto(photoId: string): Promise<{ snapshot: PersistedSnapshot; photo: EditedPhotoRecord }> {
    return this.serialize(async () => {
      const photo = this.requireWritablePhoto(photoId);
      if (restoreDestinationDir(photo.directoryPath) !== null) {
        throw new CurationActionError('photo_already_hidden', 'photo is already hidden');
      }
      return this.move(photo, hiddenDestinationDir(photo.directoryPath), 'hide');
    });
  }

  restorePhoto(photoId: string): Promise<{ snapshot: PersistedSnapshot; photo: EditedPhotoRecord }> {
    return this.serialize(async () => {
      const photo = this.requireWritablePhoto(photoId);
      const destination = restoreDestinationDir(photo.directoryPath);
      if (destination === null) {
        throw new CurationActionError('photo_not_hidden', 'photo is not in a _hidden folder');
      }
      return this.move(photo, destination, 'restore');
    });
  }

  /**
   * Move a photo's files, then record it. The photo keeps its id, so its
   * star, privacy, edit, frame and review state follow it. Moving it
   * unfeatures it: a hidden photo can't be featured, and restoring doesn't
   * feature it again because its album may have a new featured photo.
   */
  private async move(
    photo: PhotoRecord,
    toDirectory: string,
    action: 'hide' | 'restore',
  ): Promise<{ snapshot: PersistedSnapshot; photo: EditedPhotoRecord }> {
    const planned = await movePhoto({
      libraryRoot: this.options.library.getLibraryRoot(),
      relativePath: photo.relativePath,
      toDirectory,
    });
    // The files have moved; record that before anything else can fail.
    await appendMoveLog(this.getPaths(), {
      at: new Date().toISOString(),
      action,
      files: planned.files,
    });
    const { snapshot, moved } = await this.options.library.applyPhotoMoves([
      { photoId: photo.id, relativePath: planned.photoPath },
    ]);
    const movedPhoto = moved[0]!;
    this.write(photo, (tx) => {
      tx.movePhoto(photo.id, movedPhoto.relativePath);
      tx.setFlag(photo.id, 'featured', false);
    });
    return { snapshot, photo: withEdit(movedPhoto, this.store.edits.get(movedPhoto.id)) };
  }

  /** One transaction about `photo`, which the registry learns first if it is new. */
  private write(photo: PhotoRecord, change: Parameters<CurationStore['write']>[0]): void {
    this.store.write((tx) => {
      tx.register(photo.id, photo);
      change(tx);
    });
    this.catalogCache.clear();
  }

  private saveSettings(next: (current: AlbumSettings) => AlbumSettings): Promise<AlbumSettings> {
    return this.serialize(async () => {
      this.store.write((tx) => tx.setSettings(next(tx.settings())));
      this.catalogCache.clear();
      return this.store.settings;
    });
  }

  private get store(): CurationStore {
    if (!this.storage) throw new Error('CurationService.initialize must be called first');
    return this.storage;
  }

  private requireWritablePhoto(photoId: string): PhotoRecord {
    if (!this.libraryWrites) {
      throw new CurationActionError(
        'library_writes_disabled',
        'this server is not allowed to move photos (PHOTO_WALL_LIBRARY_WRITES)',
      );
    }
    return this.requirePhoto(photoId);
  }

  private requirePhoto(photoId: string): PhotoRecord {
    const photo = this.requireSnapshot().photos.find((p) => p.id === photoId);
    if (!photo) throw new CurationActionError('photo_not_found', 'photo not found');
    return photo;
  }

  private requireSnapshot(): PersistedSnapshot {
    const snapshot = this.options.library.getActiveSnapshot();
    if (!snapshot) throw new Error('library snapshot not yet available');
    return snapshot;
  }

  /** Curation writes run one at a time. */
  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

export { PhotoMoveError };

/** A photo file's fingerprint: measures taken on another version don't count. */
function sourceOf(photo: PhotoRecord): string {
  return `${photo.mtimeMs}:${photo.fileSize}`;
}
