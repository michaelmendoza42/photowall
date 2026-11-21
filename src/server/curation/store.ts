import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync as Database } from 'node:sqlite';
import { z } from 'zod';
import { FRAME_MATS, FrameChoiceSchema, type PhotoFrame } from '../../shared/api/curation.js';
import { PhotoEditSchema, type PhotoEdit } from '../../shared/api/edits.js';
import { photoIdFromPath } from '../scanner/walk.js';
import { readEdits } from './edits.js';
import {
  AlbumSettingsSchema,
  CurationRootError,
  EMPTY_ALBUM_SETTINGS,
  readAlbumSettings,
  readJsonFile,
  readPhotoFlag,
  readPhotoFrames,
  readReviewScan,
  type AlbumSettings,
  type CurationPaths,
  type PhotoFlag,
  type StoredReviewMeasures,
} from './storage.js';

// Loaded through require: Vite (and so Vitest) doesn't know the newer
// `node:sqlite` builtin and would strip its `node:` prefix.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
type DatabaseSync = Database;

export const PHOTO_FLAGS: readonly PhotoFlag[] = ['starred', 'private', 'featured', 'reviewed', 'flagged'];

/** Bumped when the tables change; `migrate` brings an older database up. */
const DB_SCHEMA_VERSION = 1;
const DB_FILE = 'curation.db';

/** A file the scanner found, as the photo registry needs it. */
export interface ScannedFile {
  relativePath: string;
  fileSize: number;
  mtimeMs: number;
}

/** A photo the registry knows: its permanent id and where it was last seen. */
interface PhotoRow {
  uid: string;
  path: string;
  size: number | null;
  mtime_ms: number | null;
  missing_since: string | null;
}

/** What one scan changed in the registry. */
export interface ScanResolution {
  /** Each scanned path's permanent id. */
  ids: Map<string, string>;
  /** Photos found at a new path, matched to where they were before. */
  moved: { uid: string; from: string; to: string }[];
  /** Folders that moved as a whole, old path to new. */
  folderMoves: Map<string, string>;
}

const ReviewMeasuresRowSchema = z.object({
  faces: z.array(z.object({ h: z.number(), score: z.number() })),
  tilt: z.object({ rotate: z.number(), vertical: z.number(), horizontal: z.number() }).nullable(),
  source: z.string(),
  detector: z.number().int(),
});
const PhotoFrameRowSchema = z.object({ frame: FrameChoiceSchema, mat: z.enum(FRAME_MATS) });

/**
 * Curation state in one SQLite database in the curation folder.
 *
 * Every per-photo record is keyed by the photo's permanent id (`uid`), not
 * its path. The `photos` table is the registry: a photo keeps its id when
 * the app moves it (hide, restore) and when a scan finds it at a new path
 * (see `resolveScan`), so stars, edits, frames and review state follow it.
 * Existing photos kept the id they had before the registry existed (a
 * hash of their path at that time), so every link and share still works.
 *
 * Writes run in transactions and the whole state is re-read after each
 * one, so memory always matches the database. `refresh` picks up commits
 * from another process (`PRAGMA data_version`). Secrets, logs and share
 * links stay as files beside the database.
 */
export class CurationStore {
  private dataVersion = -1;
  private flagSets: Record<PhotoFlag, Set<string>> = emptyFlags();
  private frameMap = new Map<string, PhotoFrame>();
  private editMap = new Map<string, PhotoEdit>();
  private measureMap = new Map<string, StoredReviewMeasures>();
  private albumSettings: AlbumSettings = EMPTY_ALBUM_SETTINGS;
  private pathByUid = new Map<string, string>();
  private uidByPath = new Map<string, string>();

  private constructor(private readonly db: DatabaseSync) {}

  /**
   * Open the database, importing the JSON curation files the first time
   * (they are backed up first and left in place). `known` is the library
   * as last scanned, if any, so the import can register every photo.
   */
  static async open(
    paths: CurationPaths,
    known: readonly ScannedFile[] = [],
    log: (message: string, detail?: Record<string, unknown>) => void = () => undefined,
  ): Promise<CurationStore> {
    const file = path.join(paths.root, DB_FILE);
    if (!(await exists(file))) {
      const summary = await importJsonCuration(paths, file, known);
      log('curation moved into curation.db', { ...summary });
    }
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
    migrate(db);
    const store = new CurationStore(db);
    store.load();
    return store;
  }

  close(): void {
    this.db.close();
  }

  /** Re-read everything if another process committed since the last read. */
  refresh(): boolean {
    const version = (this.db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version;
    if (version === this.dataVersion) return false;
    this.load();
    return true;
  }

  get settings(): AlbumSettings {
    return this.albumSettings;
  }

  flag(flag: PhotoFlag): ReadonlySet<string> {
    return this.flagSets[flag];
  }

  get frames(): ReadonlyMap<string, PhotoFrame> {
    return this.frameMap;
  }

  get edits(): ReadonlyMap<string, PhotoEdit> {
    return this.editMap;
  }

  get measures(): ReadonlyMap<string, StoredReviewMeasures> {
    return this.measureMap;
  }

  /** Where a registered photo was last seen. */
  pathOf(uid: string): string | undefined {
    return this.pathByUid.get(uid);
  }

  /** Run `change` in one transaction, then re-read the state. */
  write<T>(change: (tx: StoreWriter) => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    let result: T;
    try {
      result = change(new StoreWriter(this.db));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this.load();
    return result;
  }

  /**
   * Give every scanned file its permanent id. A path the registry knows
   * keeps its id. A new path is matched to a photo that went missing in
   * this scan, by the rules `curation:reconcile` used: same filename and
   * size, else one unique (size, modified time) pair. Anything else is a
   * new photo. Photos not found stay registered (with their curation) and
   * are marked missing, so they come back if the file does. Folders whose
   * photos all moved to one new folder carry their album settings along.
   */
  resolveScan(files: readonly ScannedFile[], now = new Date()): ScanResolution {
    return this.write((tx) => resolveScanIn(tx, files, now.toISOString()));
  }

  private load(): void {
    const db = this.db;
    this.dataVersion = (db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version;
    this.pathByUid = new Map();
    this.uidByPath = new Map();
    for (const row of db.prepare('SELECT uid, path FROM photos').all() as { uid: string; path: string }[]) {
      this.pathByUid.set(row.uid, row.path);
      this.uidByPath.set(row.path, row.uid);
    }
    this.flagSets = emptyFlags();
    for (const row of db.prepare('SELECT uid, flag FROM photo_flags').all() as { uid: string; flag: PhotoFlag }[]) {
      this.flagSets[row.flag]?.add(row.uid);
    }
    this.frameMap = new Map();
    for (const row of db.prepare('SELECT uid, frame, mat FROM photo_frames').all() as Record<string, string>[]) {
      const parsed = PhotoFrameRowSchema.safeParse({ frame: row.frame, mat: row.mat });
      if (parsed.success) this.frameMap.set(row.uid!, parsed.data);
    }
    this.editMap = new Map();
    for (const row of db.prepare('SELECT uid, recipe FROM photo_edits').all() as { uid: string; recipe: string }[]) {
      const parsed = PhotoEditSchema.safeParse(JSON.parse(row.recipe));
      if (!parsed.success) {
        // Never drop an edit silently.
        throw new CurationRootError(`edit for ${row.uid} is not valid: ${parsed.error.message}`, DB_FILE);
      }
      this.editMap.set(row.uid, parsed.data);
    }
    this.measureMap = new Map();
    for (const row of db.prepare('SELECT uid, data FROM review_measures').all() as { uid: string; data: string }[]) {
      // Rebuildable by scanning again, so an unreadable row is skipped.
      const parsed = ReviewMeasuresRowSchema.safeParse(JSON.parse(row.data));
      if (parsed.success) this.measureMap.set(row.uid, parsed.data);
    }
    const settingsRow = db.prepare('SELECT data FROM album_settings WHERE id = 1').get() as { data: string } | undefined;
    if (settingsRow) {
      const parsed = AlbumSettingsSchema.safeParse(JSON.parse(settingsRow.data));
      if (!parsed.success) {
        throw new CurationRootError(`album settings are not valid: ${parsed.error.message}`, DB_FILE);
      }
      this.albumSettings = parsed.data;
    } else {
      this.albumSettings = EMPTY_ALBUM_SETTINGS;
    }
  }
}

/** The writes one transaction may make. */
export class StoreWriter {
  constructor(private readonly db: DatabaseSync) {}

  /** Make sure the registry knows a photo, under its current id and path. */
  register(uid: string, file: ScannedFile): void {
    this.db
      .prepare(
        `INSERT INTO photos (uid, path, size, mtime_ms, first_seen) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(uid) DO NOTHING`,
      )
      .run(uid, file.relativePath, file.fileSize, file.mtimeMs, new Date().toISOString());
  }

  /** The app moved a photo: same id, new path. */
  movePhoto(uid: string, toPath: string): void {
    this.db.prepare('DELETE FROM photos WHERE path = ? AND uid <> ?').run(toPath, uid);
    this.db.prepare('UPDATE photos SET path = ?, missing_since = NULL WHERE uid = ?').run(toPath, uid);
  }

  setFlag(uid: string, flag: PhotoFlag, on: boolean): void {
    if (on) this.db.prepare('INSERT OR IGNORE INTO photo_flags (uid, flag) VALUES (?, ?)').run(uid, flag);
    else this.db.prepare('DELETE FROM photo_flags WHERE uid = ? AND flag = ?').run(uid, flag);
  }

  setFrame(uid: string, frame: PhotoFrame | null): void {
    if (frame === null) this.db.prepare('DELETE FROM photo_frames WHERE uid = ?').run(uid);
    else
      this.db
        .prepare('INSERT INTO photo_frames (uid, frame, mat) VALUES (?, ?, ?) ON CONFLICT(uid) DO UPDATE SET frame = excluded.frame, mat = excluded.mat')
        .run(uid, frame.frame, frame.mat);
  }

  setEdit(uid: string, edit: PhotoEdit | null): void {
    if (edit === null) this.db.prepare('DELETE FROM photo_edits WHERE uid = ?').run(uid);
    else
      this.db
        .prepare('INSERT INTO photo_edits (uid, recipe) VALUES (?, ?) ON CONFLICT(uid) DO UPDATE SET recipe = excluded.recipe')
        .run(uid, JSON.stringify(edit));
  }

  setMeasures(uid: string, measures: StoredReviewMeasures): void {
    this.db
      .prepare('INSERT INTO review_measures (uid, data) VALUES (?, ?) ON CONFLICT(uid) DO UPDATE SET data = excluded.data')
      .run(uid, JSON.stringify(measures));
  }

  setSettings(settings: AlbumSettings): void {
    this.db
      .prepare('INSERT INTO album_settings (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(JSON.stringify(AlbumSettingsSchema.parse(settings)));
  }

  /** Rows for the scan resolver. */
  photos(): PhotoRow[] {
    return this.db.prepare('SELECT uid, path, size, mtime_ms, missing_since FROM photos').all() as unknown as PhotoRow[];
  }

  settings(): AlbumSettings {
    const row = this.db.prepare('SELECT data FROM album_settings WHERE id = 1').get() as { data: string } | undefined;
    return row ? AlbumSettingsSchema.parse(JSON.parse(row.data)) : EMPTY_ALBUM_SETTINGS;
  }

  insertPhoto(row: PhotoRow, firstSeen: string): void {
    this.db
      .prepare('INSERT INTO photos (uid, path, size, mtime_ms, first_seen, missing_since) VALUES (?, ?, ?, ?, ?, ?)')
      .run(row.uid, row.path, row.size, row.mtime_ms, firstSeen, row.missing_since);
  }

  updatePhoto(uid: string, file: ScannedFile): void {
    this.db
      .prepare('UPDATE photos SET path = ?, size = ?, mtime_ms = ?, missing_since = NULL WHERE uid = ?')
      .run(file.relativePath, file.fileSize, file.mtimeMs, uid);
  }

  markMissing(uid: string, since: string): void {
    this.db.prepare('UPDATE photos SET missing_since = ? WHERE uid = ? AND missing_since IS NULL').run(since, uid);
  }
}

function resolveScanIn(tx: StoreWriter, files: readonly ScannedFile[], now: string): ScanResolution {
  const rows = tx.photos();
  const byPath = new Map(rows.map((row) => [row.path, row]));
  const usedUids = new Set(rows.map((row) => row.uid));
  const scannedPaths = new Set(files.map((file) => file.relativePath));
  const ids = new Map<string, string>();
  const unmatched: ScannedFile[] = [];

  for (const file of files) {
    const row = byPath.get(file.relativePath);
    if (!row) {
      unmatched.push(file);
      continue;
    }
    ids.set(file.relativePath, row.uid);
    if (row.size !== file.fileSize || row.mtime_ms !== file.mtimeMs || row.missing_since !== null) {
      tx.updatePhoto(row.uid, file);
    }
  }

  // Photos no longer at their path are candidates for the new paths.
  const orphans = rows.filter((row) => !scannedPaths.has(row.path));
  const claimed = new Set<string>();
  const moved: ScanResolution['moved'] = [];
  const byNameAndSize = groupBy(orphans, (row) => (row.size === null ? null : `${basename(row.path)}\0${row.size}`));
  const byNameOnly = groupBy(orphans, (row) => (row.size === null ? basename(row.path) : null));
  const bySizeAndTime = groupBy(orphans, (row) =>
    row.size === null || row.mtime_ms === null ? null : `${row.size}\0${row.mtime_ms}`,
  );
  const filesBySizeAndTime = groupBy(unmatched, (file) => `${file.fileSize}\0${file.mtimeMs}`);
  const filesByNameAndSize = groupBy(unmatched, (file) => `${basename(file.relativePath)}\0${file.fileSize}`);
  const filesByName = groupBy(unmatched, (file) => basename(file.relativePath));

  const remaining: ScannedFile[] = [];
  for (const file of unmatched) {
    const name = basename(file.relativePath);
    const nameKey = `${name}\0${file.fileSize}`;
    const timeKey = `${file.fileSize}\0${file.mtimeMs}`;
    const pick = (candidates: PhotoRow[] | undefined, competing: number): PhotoRow | null => {
      const open = (candidates ?? []).filter((row) => !claimed.has(row.uid));
      return open.length === 1 && competing === 1 ? open[0]! : null;
    };
    const match =
      pick(byNameAndSize.get(nameKey), filesByNameAndSize.get(nameKey)?.length ?? 0) ??
      pick(byNameOnly.get(name), filesByName.get(name)?.length ?? 0) ??
      pick(bySizeAndTime.get(timeKey), filesBySizeAndTime.get(timeKey)?.length ?? 0);
    if (!match) {
      remaining.push(file);
      continue;
    }
    claimed.add(match.uid);
    tx.updatePhoto(match.uid, file);
    ids.set(file.relativePath, match.uid);
    moved.push({ uid: match.uid, from: match.path, to: file.relativePath });
  }

  for (const file of remaining) {
    let uid = photoIdFromPath(file.relativePath);
    while (usedUids.has(uid)) uid = randomBytes(8).toString('hex');
    usedUids.add(uid);
    tx.insertPhoto(
      { uid, path: file.relativePath, size: file.fileSize, mtime_ms: file.mtimeMs, missing_since: null },
      now,
    );
    ids.set(file.relativePath, uid);
  }

  for (const row of orphans) if (!claimed.has(row.uid)) tx.markMissing(row.uid, now);

  const folderMoves = followFolders(moved, orphans, claimed);
  if (folderMoves.size > 0) {
    const settings = tx.settings();
    const follow = (folder: string) => folderMoves.get(folder) ?? folder;
    tx.setSettings({
      ...settings,
      onDisplay: [...new Set(settings.onDisplay.map(follow))].sort(),
      defaultView: [...new Set(settings.defaultView.map(follow))].sort(),
    });
  }
  return { ids, moved, folderMoves };
}

/**
 * A folder moves only when every one of its photos that was found again
 * landed in one and the same new folder.
 */
function followFolders(
  moved: readonly { from: string; to: string }[],
  orphans: readonly PhotoRow[],
  claimed: ReadonlySet<string>,
): Map<string, string> {
  const targets = new Map<string, Set<string>>();
  for (const move of moved) {
    const from = folderOf(move.from);
    const to = folderOf(move.to);
    if (from === to) continue;
    const set = targets.get(from) ?? new Set<string>();
    set.add(to);
    targets.set(from, set);
  }
  const stayed = new Set(orphans.filter((row) => !claimed.has(row.uid)).map((row) => folderOf(row.path)));
  const folderMoves = new Map<string, string>();
  for (const [from, to] of targets) {
    if (to.size === 1 && !stayed.has(from)) folderMoves.set(from, [...to][0]!);
  }
  return folderMoves;
}

function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS photos (
      uid TEXT PRIMARY KEY,
      path TEXT NOT NULL UNIQUE,
      size INTEGER,
      mtime_ms REAL,
      first_seen TEXT NOT NULL,
      missing_since TEXT
    );
    CREATE TABLE IF NOT EXISTS photo_flags (uid TEXT NOT NULL, flag TEXT NOT NULL, PRIMARY KEY (uid, flag));
    CREATE TABLE IF NOT EXISTS photo_frames (uid TEXT PRIMARY KEY, frame TEXT NOT NULL, mat TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS photo_edits (uid TEXT PRIMARY KEY, recipe TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS review_measures (uid TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS album_settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
  `);
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
  const version = row ? Number(row.value) : 0;
  if (version > DB_SCHEMA_VERSION) {
    throw new CurationRootError(
      `curation.db is from a newer version of photo-wall (schema ${version}); refusing to change it`,
      DB_FILE,
    );
  }
  if (version < DB_SCHEMA_VERSION) {
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
      String(DB_SCHEMA_VERSION),
    );
  }
}

/** Counts per store, for the import log and the dry-run report. */
export interface ImportSummary {
  photos: number;
  missingPhotos: number;
  flags: Record<PhotoFlag, number>;
  frames: number;
  edits: number;
  reviewMeasures: number;
  backup: string | null;
}

/** Everything the JSON curation files hold, keyed as the database will key it. */
export async function readJsonCuration(paths: CurationPaths, known: readonly ScannedFile[]) {
  const flags = {} as Record<PhotoFlag, Set<string>>;
  for (const flag of PHOTO_FLAGS) flags[flag] = await readPhotoFlag(paths, flag);
  const frames = await readPhotoFrames(paths);
  const edits = await readEdits(paths);
  const measures = await readReviewScan(paths);
  const settings = await readAlbumSettings(paths);

  // Fingerprints for photos no longer in the library, so a later scan can
  // still match them by size: the reconcile index, then the scan source.
  const fingerprints = new Map<string, { size: number | null; mtimeMs: number | null }>();
  const index = await readJsonFile(path.join(paths.root, 'library-index.json'));
  const indexed = z
    .object({ photos: z.record(z.string(), z.tuple([z.number(), z.number()])) })
    .safeParse(index);
  if (indexed.success) {
    for (const [p, [size, mtimeMs]] of Object.entries(indexed.data.photos)) fingerprints.set(p, { size, mtimeMs });
  }
  for (const [p, m] of measures) {
    const [mtime, size] = m.source.split(':').map(Number);
    if (!fingerprints.has(p) && Number.isFinite(size) && Number.isFinite(mtime)) {
      fingerprints.set(p, { size: size!, mtimeMs: mtime! });
    }
  }
  for (const file of known) fingerprints.set(file.relativePath, { size: file.fileSize, mtimeMs: file.mtimeMs });

  const referenced = new Set<string>([
    ...PHOTO_FLAGS.flatMap((flag) => [...flags[flag]]),
    ...frames.keys(),
    ...edits.keys(),
    ...measures.keys(),
  ]);
  const knownPaths = new Set(known.map((file) => file.relativePath));
  return { flags, frames, edits, measures, settings, fingerprints, referenced, knownPaths };
}

/**
 * First start with the database: back up the JSON files, then build the
 * database in a temporary file and rename it into place, so a crash
 * leaves either no database (the import runs again) or a complete one.
 */
async function importJsonCuration(
  paths: CurationPaths,
  file: string,
  known: readonly ScannedFile[],
): Promise<ImportSummary> {
  const data = await readJsonCuration(paths, known);
  const backup = await backupJsonFiles(paths);
  const temp = `${file}.importing`;
  await fs.rm(temp, { force: true });
  const db = new DatabaseSync(temp);
  try {
    migrate(db);
    db.exec('BEGIN');
    const tx = new StoreWriter(db);
    const now = new Date().toISOString();
    const assumeMissing = known.length > 0;
    const uids = new Map<string, string>();
    for (const p of new Set([...data.knownPaths, ...data.referenced])) {
      // Every photo keeps the id it already had: a hash of its path.
      const uid = photoIdFromPath(p);
      const print = data.fingerprints.get(p);
      tx.insertPhoto(
        {
          uid,
          path: p,
          size: print?.size ?? null,
          mtime_ms: print?.mtimeMs ?? null,
          missing_since: assumeMissing && !data.knownPaths.has(p) ? now : null,
        },
        now,
      );
      uids.set(p, uid);
    }
    for (const flag of PHOTO_FLAGS) for (const p of data.flags[flag]) tx.setFlag(uids.get(p)!, flag, true);
    for (const [p, frame] of data.frames) tx.setFrame(uids.get(p)!, frame);
    for (const [p, edit] of data.edits) tx.setEdit(uids.get(p)!, edit);
    for (const [p, measures] of data.measures) tx.setMeasures(uids.get(p)!, measures);
    tx.setSettings(data.settings);
    db.prepare("INSERT INTO meta (key, value) VALUES ('imported_from_json', ?)").run(now);
    db.exec('COMMIT');
  } catch (err) {
    db.close();
    await fs.rm(temp, { force: true });
    throw err;
  }
  db.close();
  await fs.rename(temp, file);
  return {
    photos: data.knownPaths.size,
    missingPhotos: [...data.referenced].filter((p) => known.length > 0 && !data.knownPaths.has(p)).length,
    flags: Object.fromEntries(PHOTO_FLAGS.map((flag) => [flag, data.flags[flag].size])) as Record<PhotoFlag, number>,
    frames: data.frames.size,
    edits: data.edits.size,
    reviewMeasures: data.measures.size,
    backup,
  };
}

const JSON_STORE_FILES = [
  'albums.json',
  'edits.json',
  'starred.json',
  'private.json',
  'featured.json',
  'frames.json',
  'featured-frames.json',
  'reviewed.json',
  'flagged.json',
  'review-scan.json',
  'library-index.json',
];

async function backupJsonFiles(paths: CurationPaths): Promise<string | null> {
  const present: string[] = [];
  for (const name of JSON_STORE_FILES) if (await exists(path.join(paths.root, name))) present.push(name);
  if (present.length === 0) return null;
  const dir = path.join(paths.root, 'backups', `pre-sqlite-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  await fs.mkdir(dir, { recursive: true });
  for (const name of present) await fs.copyFile(path.join(paths.root, name), path.join(dir, name));
  return dir;
}

function emptyFlags(): Record<PhotoFlag, Set<string>> {
  return Object.fromEntries(PHOTO_FLAGS.map((flag) => [flag, new Set<string>()])) as Record<PhotoFlag, Set<string>>;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k === null) continue;
    const list = groups.get(k) ?? [];
    list.push(item);
    groups.set(k, list);
  }
  return groups;
}

function basename(relativePath: string): string {
  return relativePath.slice(relativePath.lastIndexOf('/') + 1);
}

/** The folder of a root-relative photo path ('' at the library root). */
export function folderOf(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/');
  return slash < 0 ? '' : relativePath.slice(0, slash);
}

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(
    () => true,
    () => false,
  );
}
