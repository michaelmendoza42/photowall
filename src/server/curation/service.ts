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
import {
  appendEditLog,
  readEdits,
  withEdit,
  writeEdits,
  type EditedPhotoRecord,
} from './edits.js';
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
  readAlbumSettings,
  readPhotoFlag,
  readPhotoFrames,
  writePhotoFrames,
  readReviewScan,
  writeReviewScan,
  type StoredReviewMeasures,
  photoFlagFile,
  writePhotoFlag,
  type PhotoFlag,
  writeAlbumSettings,
  type AlbumSettings,
  type CurationPaths,
} from './storage.js';

const PHOTO_FLAGS: readonly PhotoFlag[] = ['starred', 'private', 'featured', 'reviewed', 'flagged'];
/** How often, at most, a request checks albums.json for changes from another server. */
const SETTINGS_CHECK_MS = 1000;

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
}

/**
 * Owns curation settings and photo moves, and builds the catalog a role
 * may see. Who holds which role is `auth`'s business.
 */
export class CurationService {
  private paths: CurationPaths | null = null;
  private authority: CurationAuth | null = null;
  private settings: AlbumSettings | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private catalogCache = new Map<string, Catalog>();
  private settingsMtimeMs: number | null = null;
  private libraryWritable = false;
  private lastSettingsCheck = 0;
  private edits = new Map<string, PhotoEdit>();
  private editsMtimeMs: number | null = null;
  /**
   * Photo paths per flag: starred (Favorites), private (never for guests)
   * and featured (an album's centerpiece, at most one per folder).
   */
  private flags: Record<PhotoFlag, Set<string>> = {
    starred: new Set(),
    private: new Set(),
    featured: new Set(),
    reviewed: new Set(),
    flagged: new Set(),
  };
  private flagMtimes: Record<PhotoFlag, number | null> = {
    starred: null,
    private: null,
    featured: null,
    reviewed: null,
    flagged: null,
  };
  /** What the review scan measured, by path. */
  private reviewMeasures = new Map<string, StoredReviewMeasures>();
  private reviewMeasuresMtimeMs: number | null = null;
  /** The frame and mat the curator picked for a photo, by path. */
  private photoFrames = new Map<string, PhotoFrame>();
  private photoFramesMtimeMs: number | null = null;

  constructor(private readonly options: CurationServiceOptions) {}

  async initialize(): Promise<void> {
    this.paths = await ensureCurationPaths(this.options.curationRoot);
    await this.reloadSettings();
    await this.reloadEdits();
    for (const flag of PHOTO_FLAGS) await this.reloadFlag(flag);
    await this.reloadPhotoFrames();
    await this.reloadReviewMeasures();
    this.authority = new CurationAuth(this.paths, this.options.curatorPin, () => this.catalogCache.clear());
    await this.authority.initialize();
    this.libraryWritable = await fs
      .access(this.options.library.getLibraryRoot(), fs.constants.W_OK)
      .then(() => true, () => false);
  }

  /**
   * Pick up albums.json changes another server (dev or prod sharing this
   * curation folder) made since we last read it. Cheap: one stat, at
   * most once a second.
   */
  async refreshIfChanged(): Promise<void> {
    const now = Date.now();
    if (now - this.lastSettingsCheck < SETTINGS_CHECK_MS) return;
    this.lastSettingsCheck = now;
    if ((await this.statSettings()) !== this.settingsMtimeMs) await this.reloadSettings();
    if ((await statMtime(this.getPaths().editsFile)) !== this.editsMtimeMs) await this.reloadEdits();
    for (const flag of PHOTO_FLAGS) {
      if ((await statMtime(photoFlagFile(this.getPaths(), flag))) !== this.flagMtimes[flag]) {
        await this.reloadFlag(flag);
      }
    }
    if ((await statMtime(this.getPaths().framesFile)) !== this.photoFramesMtimeMs) {
      await this.reloadPhotoFrames();
    }
    await this.auth.refresh();
    if ((await statMtime(this.getPaths().reviewScanFile)) !== this.reviewMeasuresMtimeMs) {
      await this.reloadReviewMeasures();
    }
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

  /** Album settings while curation is on, else null. */
  getSettings(): AlbumSettings | null {
    return this.enabled ? this.settings : null;
  }

  catalogFor(role: CurationRole): Catalog | null {
    const snapshot = this.options.library.getActiveSnapshot();
    if (!snapshot) return null;
    const settings = this.getSettings();
    const key = `${snapshot.snapshotId}:${role}`;
    const cached = this.catalogCache.get(key);
    if (cached) return cached;
    const edited =
      this.edits.size === 0
        ? snapshot
        : {
            ...snapshot,
            photos: snapshot.photos.map((photo) =>
              withEdit(photo, this.edits.get(photo.relativePath)),
            ),
          };
    const catalog = buildCatalog({
      snapshot: edited,
      settings,
      role,
      starredPaths: this.flags.starred,
      privatePaths: this.flags.private,
      featuredPaths: this.flags.featured,
      photoFrames: this.photoFrames,
      reviewFor: (photo) => this.reviewOf(photo),
    });
    // One snapshot at a time; settings changes clear the cache.
    if (this.catalogCache.size > 4) this.catalogCache.clear();
    this.catalogCache.set(key, catalog);
    return catalog;
  }

  setDisplay(folder: string, onDisplay: boolean): Promise<AlbumSettings> {
    return this.serialize(async () => {
      await this.reloadSettings();
      const snapshot = this.requireSnapshot();
      const next = updateDisplay({
        settings: this.requireSettings(),
        folders: snapshot.folders,
        folder,
        onDisplay,
      });
      return this.saveSettings(next);
    });
  }

  setDefaultView(folders: readonly string[], starred?: boolean): Promise<AlbumSettings> {
    return this.serialize(async () => {
      await this.reloadSettings();
      const current = this.requireSettings();
      return this.saveSettings({
        ...current,
        defaultView: [...new Set(folders)].sort(),
        defaultStarred: starred ?? current.defaultStarred,
      });
    });
  }

  /**
   * Set a photo flag: `starred` puts it in Favorites, `private` keeps it
   * from guests. Only a list of paths changes; the file is untouched.
   */
  setPhotoFlag(photoId: string, flag: PhotoFlag, on: boolean): Promise<PhotoRecord> {
    return this.serialize(async () => {
      await this.reloadFlag(flag);
      const photo = this.requirePhoto(photoId);
      const set = this.flags[flag];
      if (set.has(photo.relativePath) !== on) {
        if (on) set.add(photo.relativePath);
        else set.delete(photo.relativePath);
        await this.saveFlag(flag);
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
      await this.reloadFlag('featured');
      const photo = this.requirePhoto(photoId);
      const set = this.flags.featured;
      if (featured && isInHiddenFolder(photo.directoryPath)) {
        throw new CurationActionError('photo_already_hidden', 'a hidden photo cannot be featured');
      }
      if (!featured) {
        if (set.delete(photo.relativePath)) await this.saveFlag('featured');
        return { photo };
      }
      if (set.has(photo.relativePath)) {
        if (frame) await this.storeFrame(photo, frame, mat);
        return { photo };
      }
      // Paths of photos no longer in the library still hold their folder's
      // place, so they count (and are replaced) like any other.
      const others = [...set].filter(
        (relativePath) => folderOf(relativePath) === photo.directoryPath,
      );
      if (others.length > 0 && !replace) {
        const current = this.requireSnapshot().photos.find(
          (candidate) => candidate.relativePath === others[0],
        );
        if (current) return { current };
      }
      for (const relativePath of others) set.delete(relativePath);
      set.add(photo.relativePath);
      await this.saveFlag('featured');
      if (frame) await this.storeFrame(photo, frame, mat);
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
      await this.storeFrame(photo, frame, mat);
      return photo;
    });
  }

  /** Inside `serialize`. A left-out mat keeps the photo's current one. */
  private async storeFrame(photo: PhotoRecord, frame: FrameChoice, mat?: FrameMat): Promise<void> {
    await this.reloadPhotoFrames();
    const next = { frame, mat: mat ?? this.photoFrames.get(photo.relativePath)?.mat ?? 'frame' };
    const current = this.photoFrames.get(photo.relativePath);
    if (current?.frame === next.frame && current.mat === next.mat) return;
    if (next.frame === 'random' && next.mat === 'frame') this.photoFrames.delete(photo.relativePath);
    else this.photoFrames.set(photo.relativePath, next);
    await this.savePhotoFrames();
  }

  /** The curator's defaults for wall spacing and photo-view frames. */
  setDisplayDefaults(display: Partial<WallDisplaySettings>): Promise<AlbumSettings> {
    return this.serialize(async () => {
      await this.reloadSettings();
      const current = this.requireSettings();
      return this.saveSettings({ ...current, display: { ...current.display, ...display } });
    });
  }

  private async savePhotoFrames(): Promise<void> {
    await writePhotoFrames(this.getPaths(), this.photoFrames);
    this.photoFramesMtimeMs = await statMtime(this.getPaths().framesFile);
    this.catalogCache.clear();
  }

  private async reloadPhotoFrames(): Promise<void> {
    const paths = this.getPaths();
    this.photoFramesMtimeMs = await statMtime(paths.framesFile);
    this.photoFrames = await readPhotoFrames(paths);
    this.catalogCache.clear();
  }

  private async saveFlag(flag: PhotoFlag): Promise<void> {
    await writePhotoFlag(this.getPaths(), flag, this.flags[flag]);
    this.flagMtimes[flag] = await statMtime(photoFlagFile(this.getPaths(), flag));
    this.catalogCache.clear();
  }

  private async reloadFlag(flag: PhotoFlag): Promise<void> {
    const paths = this.getPaths();
    this.flagMtimes[flag] = await statMtime(photoFlagFile(paths, flag));
    this.flags[flag] = await readPhotoFlag(paths, flag);
    this.catalogCache.clear();
  }

  /** The light edit for a photo path, if the curator made one. */
  editFor(relativePath: string): PhotoEdit | undefined {
    return this.edits.get(relativePath);
  }

  /**
   * Save the curator's edit for a photo. Only the recipe is stored; the
   * original file is never touched. A neutral edit reverts.
   */
  saveEdit(photoId: string, edit: PhotoEdit): Promise<EditedPhotoRecord> {
    return this.serialize(async () => {
      await this.reloadEdits();
      const photo = this.requirePhoto(photoId);
      const normalized = normalizeEdit(edit);
      if (isNeutralEdit(normalized)) return this.dropEdit(photo);
      this.edits.set(photo.relativePath, normalized);
      await this.saveEdits();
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
    return this.serialize(async () => {
      await this.reloadEdits();
      return this.dropEdit(this.requirePhoto(photoId));
    });
  }

  private async dropEdit(photo: PhotoRecord): Promise<EditedPhotoRecord> {
    if (this.edits.delete(photo.relativePath)) {
      await this.saveEdits();
      await appendEditLog(this.getPaths(), {
        at: new Date().toISOString(),
        action: 'revert',
        path: photo.relativePath,
      });
    }
    return photo;
  }

  private async saveEdits(): Promise<void> {
    await writeEdits(this.getPaths(), this.edits);
    this.editsMtimeMs = await statMtime(this.getPaths().editsFile);
    this.catalogCache.clear();
  }

  private async reloadEdits(): Promise<void> {
    const paths = this.getPaths();
    this.editsMtimeMs = await statMtime(paths.editsFile);
    this.edits = await readEdits(paths);
    this.catalogCache.clear();
  }

  /**
   * The curator has dealt with a photo: edited, made private, starred,
   * featured or hidden it, or marked it processed in review.
   */
  isProcessed(photo: PhotoRecord): boolean {
    const key = photo.relativePath;
    return (
      this.edits.has(key) ||
      this.flags.reviewed.has(key) ||
      this.flags.private.has(key) ||
      this.flags.starred.has(key) ||
      this.flags.featured.has(key) ||
      isInHiddenFolder(photo.directoryPath)
    );
  }

  /** Review flags and processed state, or undefined when there is nothing to say. */
  reviewOf(photo: PhotoRecord): PhotoReviewState | undefined {
    const stored = this.reviewMeasures.get(photo.relativePath);
    const state = reviewState({
      measures: stored?.source === sourceOf(photo) ? stored : undefined,
      manual: this.flags.flagged.has(photo.relativePath),
      processed: this.isProcessed(photo),
    });
    return state.processed || state.flags.length > 0 ? state : undefined;
  }

  /** Measured by the current detector, on the file as it is now. */
  isMeasured(photo: PhotoRecord, detector: number): boolean {
    const stored = this.reviewMeasures.get(photo.relativePath);
    return stored !== undefined && stored.source === sourceOf(photo) && stored.detector === detector;
  }

  /** Store what the review scan measured, merged into what is already saved. */
  saveReviewMeasures(entries: readonly [string, StoredReviewMeasures][]): Promise<void> {
    return this.serialize(async () => {
      await this.reloadReviewMeasures();
      for (const [key, measures] of entries) this.reviewMeasures.set(key, measures);
      await writeReviewScan(this.getPaths(), this.reviewMeasures);
      this.reviewMeasuresMtimeMs = await statMtime(this.getPaths().reviewScanFile);
      this.catalogCache.clear();
    });
  }

  /**
   * Mark a photo processed, or not. Marking it processed also clears a
   * hand flag: the curator has had the look they flagged it for.
   */
  setProcessed(photoId: string, processed: boolean): Promise<PhotoRecord> {
    return this.serialize(async () => {
      await this.reloadFlag('reviewed');
      await this.reloadFlag('flagged');
      const photo = this.requirePhoto(photoId);
      const key = photo.relativePath;
      if (processed) {
        if (!this.flags.reviewed.has(key)) {
          this.flags.reviewed.add(key);
          await this.saveFlag('reviewed');
        }
        if (this.flags.flagged.delete(key)) await this.saveFlag('flagged');
      } else if (this.flags.reviewed.delete(key)) {
        await this.saveFlag('reviewed');
      }
      return photo;
    });
  }

  /** Inside `serialize`: move a photo's measures to its new path. */
  private async saveReviewMeasuresUnserialized(
    from: string,
    to: string,
    measures: StoredReviewMeasures,
  ): Promise<void> {
    await this.reloadReviewMeasures();
    this.reviewMeasures.delete(from);
    this.reviewMeasures.set(to, measures);
    await writeReviewScan(this.getPaths(), this.reviewMeasures);
    this.reviewMeasuresMtimeMs = await statMtime(this.getPaths().reviewScanFile);
  }

  private async reloadReviewMeasures(): Promise<void> {
    const paths = this.getPaths();
    this.reviewMeasuresMtimeMs = await statMtime(paths.reviewScanFile);
    this.reviewMeasures = await readReviewScan(paths);
    this.catalogCache.clear();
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
    // The edit follows the photo to its new path.
    const movedPhoto = moved[0]!;
    await this.reloadEdits();
    const edit = this.edits.get(photo.relativePath);
    if (edit && movedPhoto.relativePath !== photo.relativePath) {
      this.edits.delete(photo.relativePath);
      this.edits.set(movedPhoto.relativePath, edit);
      await this.saveEdits();
    }
    // So do its star and privacy (a rejected photo stays out of Favorites
    // until restored). Hiding unfeatures it, and restoring doesn't feature
    // it again: its album may have a new featured photo by then.
    for (const flag of PHOTO_FLAGS) {
      await this.reloadFlag(flag);
      if (this.flags[flag].delete(photo.relativePath)) {
        if (flag !== 'featured') this.flags[flag].add(movedPhoto.relativePath);
        await this.saveFlag(flag);
      }
    }
    // So do its review measures (the file is the same).
    const measures = this.reviewMeasures.get(photo.relativePath);
    if (measures && movedPhoto.relativePath !== photo.relativePath) {
      await this.saveReviewMeasuresUnserialized(photo.relativePath, movedPhoto.relativePath, measures);
    }
    // Its frame follows it too.
    await this.reloadPhotoFrames();
    const frame = this.photoFrames.get(photo.relativePath);
    if (frame && movedPhoto.relativePath !== photo.relativePath) {
      this.photoFrames.delete(photo.relativePath);
      this.photoFrames.set(movedPhoto.relativePath, frame);
      await this.savePhotoFrames();
    }
    this.catalogCache.clear();
    return { snapshot, photo: withEdit(movedPhoto, this.edits.get(movedPhoto.relativePath)) };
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

  private requireSettings(): AlbumSettings {
    if (!this.settings) throw new Error('CurationService.initialize must be called first');
    return this.settings;
  }

  private async saveSettings(next: AlbumSettings): Promise<AlbumSettings> {
    await writeAlbumSettings(this.getPaths(), next);
    this.settings = next;
    this.settingsMtimeMs = await this.statSettings();
    this.catalogCache.clear();
    return next;
  }

  /** Read albums.json fresh, so a change starts from the other server's latest. */
  private async reloadSettings(): Promise<void> {
    const paths = this.getPaths();
    this.settingsMtimeMs = await this.statSettings();
    this.settings = await readAlbumSettings(paths);
    this.catalogCache.clear();
  }

  private statSettings(): Promise<number | null> {
    return statMtime(this.getPaths().albumsFile);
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

/** The folder of a root-relative photo path ('' at the library root). */
function folderOf(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/');
  return slash < 0 ? '' : relativePath.slice(0, slash);
}

async function statMtime(file: string): Promise<number | null> {
  try {
    return (await fs.stat(file)).mtimeMs;
  } catch {
    return null;
  }
}
