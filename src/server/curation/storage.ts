import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  FRAME_CHOICES,
  RANDOM_FRAME_POOLS,
  FRAME_MATS,
  FOLDER_PATH_PATTERN,
  WALL_SPACINGS,
  type FrameChoice,
  type PhotoFrame,
} from '../../shared/api/curation.js';

/**
 * Curation state lives in its own folder, apart from the rebuildable
 * snapshot and thumbnail cache, so it can be backed up on its own:
 *
 *   curation.db      the photo registry (permanent photo ids) and every
 *                    per-photo record keyed by them: flags (starred,
 *                    private, featured, reviewed, flagged), frames, light
 *                    edits and review-scan measures; plus album settings.
 *                    See store.ts.
 *   moves.log        one JSON line per photo move the app made
 *   edits.log        one JSON line per edit saved or reverted
 *   shares/<id>.json share links
 *   session-secret   signs curator sessions
 *   curator-pin      the PIN chosen on /curate, hashed (delete it to choose again)
 *   vip-pin          the VIP PIN that authorizes guests to see private photos, hashed
 *   setup-code       one-time code for choosing that PIN; also printed in the log
 *   backups/         copies made before risky changes (pre-sqlite-*: the JSON files)
 *
 * Before curation.db, each store was a JSON file keyed by photo path
 * (albums.json, starred.json, private.json, featured.json, frames.json,
 * featured-frames.json, reviewed.json, flagged.json, edits.json,
 * review-scan.json). The readers and writers for them below are kept for
 * the one-time import into curation.db and its tests; the server never
 * writes them now, and they stay in the folder for a rollback.
 */

export const CURATION_SCHEMA_VERSION = 1;

const FolderPathSchema = z
  .string()
  .regex(FOLDER_PATH_PATTERN, 'folder must be forward-slash and root-relative');

export const AlbumSettingsSchema = z.object({
  schemaVersion: z.literal(CURATION_SCHEMA_VERSION),
  onDisplay: z.array(FolderPathSchema),
  defaultView: z.array(FolderPathSchema),
  defaultStarred: z.boolean().default(false),
  display: z
    .object({
      spacing: z.enum(WALL_SPACINGS).default('none'),
      simplePhotoView: z.boolean().default(false),
      randomFrames: z.enum(RANDOM_FRAME_POOLS).default('standard'),
      featuredFrames: z.boolean().default(true),
    })
    .default({ spacing: 'none', simplePhotoView: false, randomFrames: 'standard', featuredFrames: true }),
});

export type AlbumSettings = z.infer<typeof AlbumSettingsSchema>;

export const EMPTY_ALBUM_SETTINGS: AlbumSettings = {
  schemaVersion: CURATION_SCHEMA_VERSION,
  onDisplay: [],
  defaultView: [],
  defaultStarred: false,
  display: { spacing: 'none', simplePhotoView: false, randomFrames: 'standard', featuredFrames: true },
};

export interface CurationPaths {
  root: string;
  albumsFile: string;
  movesLog: string;
  editsFile: string;
  /** Paths of the photos the curator starred (Favorites). */
  starsFile: string;
  /** Paths of the photos guests never see. */
  privateFile: string;
  /** Paths of each album's featured photo, at most one per folder. */
  featuredFile: string;
  /** The frame and mat picked for a photo, by path. */
  framesFile: string;
  /** Paths of photos the curator marked processed. */
  reviewedFile: string;
  /** Paths of photos the curator flagged by hand for review. */
  flaggedFile: string;
  /** The review scan's measures, by path. */
  reviewScanFile: string;
  /** Featured photos' frames before frames.json; read once to carry them over. */
  legacyFeaturedFramesFile: string;
  editsLog: string;
  sharesDir: string;
  secretFile: string;
  /** The curator PIN chosen in the browser, stored hashed. */
  pinFile: string;
  /** The VIP PIN, stored hashed; absent when authorized guests are off. */
  vipPinFile: string;
  /** One-time code that proves you run the server, needed to choose the PIN. */
  setupCodeFile: string;
}

export class CurationRootError extends Error {
  constructor(message: string, public readonly path: string) {
    super(message);
    this.name = 'CurationRootError';
  }
}

export async function ensureCurationPaths(root: string): Promise<CurationPaths> {
  try {
    await fs.mkdir(path.join(root, 'shares'), { recursive: true });
    await fs.access(root, fs.constants.R_OK | fs.constants.W_OK);
  } catch (err) {
    throw new CurationRootError(
      `curation root is not a writable directory: ${root} (${errMessage(err)})`,
      root,
    );
  }
  const real = await fs.realpath(root);
  return {
    root: real,
    albumsFile: path.join(real, 'albums.json'),
    movesLog: path.join(real, 'moves.log'),
    editsFile: path.join(real, 'edits.json'),
    starsFile: path.join(real, 'starred.json'),
    privateFile: path.join(real, 'private.json'),
    featuredFile: path.join(real, 'featured.json'),
    framesFile: path.join(real, 'frames.json'),
    reviewedFile: path.join(real, 'reviewed.json'),
    flaggedFile: path.join(real, 'flagged.json'),
    reviewScanFile: path.join(real, 'review-scan.json'),
    legacyFeaturedFramesFile: path.join(real, 'featured-frames.json'),
    editsLog: path.join(real, 'edits.log'),
    sharesDir: path.join(real, 'shares'),
    secretFile: path.join(real, 'session-secret'),
    pinFile: path.join(real, 'curator-pin'),
    vipPinFile: path.join(real, 'vip-pin'),
    setupCodeFile: path.join(real, 'setup-code'),
  };
}

export async function readAlbumSettings(paths: CurationPaths): Promise<AlbumSettings> {
  const parsed = await readJsonFile(paths.albumsFile);
  if (parsed === null) return EMPTY_ALBUM_SETTINGS;
  const result = AlbumSettingsSchema.safeParse(parsed);
  if (!result.success) {
    // Never start over silently: an empty file would put every album
    // back in storage.
    throw new CurationRootError(
      `albums.json is not valid curation settings: ${result.error.message}`,
      paths.albumsFile,
    );
  }
  return result.data;
}

export async function writeAlbumSettings(
  paths: CurationPaths,
  settings: AlbumSettings,
): Promise<void> {
  AlbumSettingsSchema.parse(settings);
  await writeFileAtomically(paths.albumsFile, `${JSON.stringify(settings, null, 2)}\n`);
}

export interface MoveLogEntry {
  at: string;
  action: 'hide' | 'restore';
  /** Root-relative [from, to] path for each file moved together. */
  files: [string, string][];
}

export async function appendMoveLog(
  paths: CurationPaths,
  entry: MoveLogEntry,
): Promise<void> {
  await fs.appendFile(paths.movesLog, `${JSON.stringify(entry)}\n`, 'utf8');
}

/** The secret that signs curator sessions, created on first use. */
export async function readOrCreateSessionSecret(paths: CurationPaths): Promise<string> {
  try {
    const existing = (await fs.readFile(paths.secretFile, 'utf8')).trim();
    if (existing.length >= 32) return existing;
  } catch (err) {
    if (!isNodeNotFound(err)) throw err;
  }
  const secret = randomBytes(32).toString('hex');
  await writeFileAtomically(paths.secretFile, secret, 0o600);
  return secret;
}

export async function readJsonFile(file: string): Promise<unknown | null> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (isNodeNotFound(err)) return null;
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export async function writeFileAtomically(
  target: string,
  contents: string,
  mode?: number,
): Promise<void> {
  const tmp = `${target}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, contents, { flag: 'w', ...(mode ? { mode } : {}) });
  try {
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined);
    throw err;
  }
}

export function isNodeNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: string }).code === 'ENOENT'
  );
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

/** The stored PIN hash (`scrypt$salt$hash`), or null when none was chosen. */
export async function readPinHash(
  paths: CurationPaths,
  file: string = paths.pinFile,
): Promise<string | null> {
  try {
    const stored = (await fs.readFile(file, 'utf8')).trim();
    return stored.startsWith('scrypt$') ? stored : null;
  } catch (err) {
    if (isNodeNotFound(err)) return null;
    throw err;
  }
}

export async function writePinHash(
  paths: CurationPaths,
  pin: string,
  file: string = paths.pinFile,
): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const hash = (await scrypt(pin, salt, 32)).toString('hex');
  const stored = `scrypt$${salt}$${hash}`;
  await writeFileAtomically(file, stored, 0o600);
  return stored;
}

export async function removeVipPin(paths: CurationPaths): Promise<void> {
  await fs.unlink(paths.vipPinFile).catch((err) => {
    if (!isNodeNotFound(err)) throw err;
  });
}

export async function pinMatchesHash(pin: string, stored: string): Promise<boolean> {
  const [, salt, hash] = stored.split('$');
  if (!salt || !hash) return false;
  const actual = await scrypt(pin, salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A fresh one-time setup code like `4821-9930`, saved for the operator. */
export async function createSetupCode(paths: CurationPaths): Promise<string> {
  const digits = Array.from(randomBytes(8), (byte) => String(byte % 10)).join('');
  const code = `${digits.slice(0, 4)}-${digits.slice(4)}`;
  await writeFileAtomically(paths.setupCodeFile, `${code}\n`, 0o600);
  return code;
}

export async function removeSetupCode(paths: CurationPaths): Promise<void> {
  await fs.unlink(paths.setupCodeFile).catch(() => undefined);
}

const PathSetFileSchema = z.object({
  schemaVersion: z.literal(CURATION_SCHEMA_VERSION),
  photos: z.array(z.string()),
});

/**
 * A per-photo flag kept as a list of root-relative paths: `starred.json`
 * (Favorites), `private.json` (never shown to guests), `featured.json`
 * (the album's centerpiece, one per folder), `reviewed.json` (marked
 * processed) and `flagged.json` (flagged by hand for review).
 */
export type PhotoFlag = 'starred' | 'private' | 'featured' | 'reviewed' | 'flagged';

export function photoFlagFile(paths: CurationPaths, flag: PhotoFlag): string {
  switch (flag) {
    case 'starred':
      return paths.starsFile;
    case 'private':
      return paths.privateFile;
    case 'featured':
      return paths.featuredFile;
    case 'reviewed':
      return paths.reviewedFile;
    case 'flagged':
      return paths.flaggedFile;
  }
}

export async function readPhotoFlag(paths: CurationPaths, flag: PhotoFlag): Promise<Set<string>> {
  const file = photoFlagFile(paths, flag);
  const parsed = await readJsonFile(file);
  if (parsed === null) return new Set();
  const result = PathSetFileSchema.safeParse(parsed);
  if (!result.success) {
    // Never start over silently: that would clear the flag on every photo.
    throw new CurationRootError(`${path.basename(file)} is not valid: ${result.error.message}`, file);
  }
  return new Set(result.data.photos);
}

export async function writePhotoFlag(
  paths: CurationPaths,
  flag: PhotoFlag,
  photos: ReadonlySet<string>,
): Promise<void> {
  const body = { schemaVersion: CURATION_SCHEMA_VERSION, photos: [...photos].sort() };
  await writeFileAtomically(photoFlagFile(paths, flag), `${JSON.stringify(body, null, 2)}\n`);
}

const FrameChoiceSchema = z.enum(FRAME_CHOICES as [FrameChoice, ...FrameChoice[]]);
const FramesFileSchema = z.object({
  schemaVersion: z.literal(CURATION_SCHEMA_VERSION),
  frames: z.record(z.string(), z.object({ frame: FrameChoiceSchema, mat: z.enum(FRAME_MATS) })),
});
const LegacyFeaturedFramesSchema = z.object({
  schemaVersion: z.literal(CURATION_SCHEMA_VERSION),
  frames: z.record(z.string(), FrameChoiceSchema),
});

/**
 * The frame and mat picked for each photo, by root-relative path. Before
 * frames.json, only featured photos had a frame (featured-frames.json);
 * those carry over until frames.json is first written.
 */
export async function readPhotoFrames(paths: CurationPaths): Promise<Map<string, PhotoFrame>> {
  const parsed = await readJsonFile(paths.framesFile);
  if (parsed === null) {
    const legacy = await readJsonFile(paths.legacyFeaturedFramesFile);
    const result = legacy === null ? null : LegacyFeaturedFramesSchema.safeParse(legacy);
    if (!result?.success) return new Map();
    return new Map(
      Object.entries(result.data.frames).map(([key, frame]) => [key, { frame, mat: 'frame' as const }]),
    );
  }
  const result = FramesFileSchema.safeParse(parsed);
  if (!result.success) {
    throw new CurationRootError(`frames.json is not valid: ${result.error.message}`, paths.framesFile);
  }
  return new Map(Object.entries(result.data.frames));
}

export async function writePhotoFrames(
  paths: CurationPaths,
  frames: ReadonlyMap<string, PhotoFrame>,
): Promise<void> {
  const sorted = Object.fromEntries([...frames].sort(([a], [b]) => a.localeCompare(b)));
  const body = { schemaVersion: CURATION_SCHEMA_VERSION, frames: sorted };
  await writeFileAtomically(paths.framesFile, `${JSON.stringify(body, null, 2)}\n`);
}

const ReviewMeasuresSchema = z.object({
  faces: z.array(z.object({ h: z.number(), score: z.number() })),
  tilt: z.object({ rotate: z.number(), vertical: z.number(), horizontal: z.number() }).nullable(),
});
const ReviewScanFileSchema = z.object({
  schemaVersion: z.literal(CURATION_SCHEMA_VERSION),
  photos: z.record(
    z.string(),
    ReviewMeasuresSchema.extend({
      /** Source fingerprint (`mtimeMs:fileSize`), so a changed file is measured again. */
      source: z.string(),
      /** Bumped when the detectors change, so old measures are taken again. */
      detector: z.number().int(),
    }),
  ),
});

export type StoredReviewMeasures = z.infer<typeof ReviewScanFileSchema>['photos'][string];

/**
 * What the review scan measured, by root-relative path. Rebuildable by
 * scanning again, so an unreadable file starts over rather than failing.
 */
export async function readReviewScan(paths: CurationPaths): Promise<Map<string, StoredReviewMeasures>> {
  const parsed = await readJsonFile(paths.reviewScanFile);
  const result = parsed == null ? null : ReviewScanFileSchema.safeParse(parsed);
  return result?.success ? new Map(Object.entries(result.data.photos)) : new Map();
}

export async function writeReviewScan(
  paths: CurationPaths,
  measures: ReadonlyMap<string, StoredReviewMeasures>,
): Promise<void> {
  const sorted = Object.fromEntries([...measures].sort(([a], [b]) => a.localeCompare(b)));
  const body = { schemaVersion: CURATION_SCHEMA_VERSION, photos: sorted };
  await writeFileAtomically(paths.reviewScanFile, `${JSON.stringify(body)}\n`);
}
