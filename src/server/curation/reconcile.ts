import path from 'node:path';
import { photoIdFromPath } from '../scanner/walk.js';

/**
 * Re-keys curation state after the library was reorganized outside the app.
 *
 * Every curation file names photos or folders by root-relative path (see
 * storage.ts), so moving or renaming folders on disk orphans them. Each orphaned photo path is matched to where the
 * same file lives now:
 *
 *  - same filename and, when the old size is known, same size;
 *  - otherwise, when the file was renamed, a unique (size, mtime) match;
 *  - several matches count only when they are byte-identical copies, and
 *    then every copy inherits the entry.
 *
 * Orphaned folders follow their photos: a folder maps to a new folder only
 * when every one of its photos that was found landed in that one folder.
 *
 * Nothing is dropped: entries that can't be resolved are kept and reported.
 */

export interface FileFingerprint {
  size: number;
  mtimeMs: number;
}

/** Root-relative photo path → fingerprint. */
export type LibraryIndex = ReadonlyMap<string, FileFingerprint>;

/** Curation kept as a list of photo paths. */
export const PATH_SETS = ['starred', 'private', 'featured', 'reviewed', 'flagged'] as const;
export type PathSet = (typeof PATH_SETS)[number];

/** Curation kept as a value per photo path. */
export const PATH_RECORDS = ['edits', 'frames', 'legacyFeaturedFrames', 'reviewScan'] as const;
export type PathRecord = (typeof PATH_RECORDS)[number];

export type CurationState = Record<PathSet, ReadonlySet<string>> &
  Record<PathRecord, Readonly<Record<string, unknown>>> & {
    onDisplay: readonly string[];
    defaultView: readonly string[];
    shares: readonly ShareRefs[];
  };

export interface ShareRefs {
  id: string;
  folders: readonly string[];
  excludeFolders: readonly string[];
  anchorPhotoId: string | null;
}

export type PhotoResolution =
  | { kind: 'moved'; to: string[]; how: 'name' | 'name+size' | 'size+mtime' }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'missing' };

export type FolderResolution =
  | { kind: 'moved'; to: string }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'missing' };

export interface ReconcilePlan {
  photos: Map<string, PhotoResolution>;
  folders: Map<string, FolderResolution>;
  /**
   * Entries left on their old path because the new location already has
   * one: an edit, frame or scan result for that photo, or a featured
   * photo for that folder.
   */
  conflicts: { file: PathRecord | 'featured'; from: string; to: string }[];
  next: CurationState;
}

/** True when every path holds the same bytes. */
export type SameContent = (paths: string[]) => Promise<boolean>;

export async function planReconcile(input: {
  state: CurationState;
  previous: LibraryIndex;
  current: LibraryIndex;
  sameContent: SameContent;
}): Promise<ReconcilePlan> {
  const { state, previous, current, sameContent } = input;
  const byName = indexByName(current);
  const bySizeMtime = indexBySizeMtime(current);

  const photoPaths = new Set([
    ...PATH_SETS.flatMap((name) => [...state[name]]),
    ...PATH_RECORDS.flatMap((name) => Object.keys(state[name])),
  ]);
  const idToPath = new Map([...previous.keys()].map((p) => [photoIdFromPath(p), p]));
  for (const share of state.shares) {
    const anchor = share.anchorPhotoId && idToPath.get(share.anchorPhotoId);
    if (anchor) photoPaths.add(anchor);
  }

  const currentFolders = foldersOf(current);
  const settingFolders = new Set([
    ...state.onDisplay,
    ...state.defaultView,
    ...state.shares.flatMap((s) => [...s.folders, ...s.excludeFolders]),
  ]);
  const orphanFolders = [...settingFolders].filter((f) => f !== '' && !currentFolders.has(f));
  // Folders follow their photos, so resolve those photos too.
  for (const old of previous.keys()) {
    if (orphanFolders.includes(posixDirname(old))) photoPaths.add(old);
  }

  const photos = new Map<string, PhotoResolution>();
  for (const old of [...photoPaths].sort()) {
    if (current.has(old)) continue;
    photos.set(old, await resolvePhoto(old, previous.get(old), current, byName, bySizeMtime, sameContent));
  }

  const folders = new Map<string, FolderResolution>();
  for (const folder of orphanFolders.sort()) {
    folders.set(folder, resolveFolder(folder, previous, photos));
  }

  const movedTo = (p: string): string[] => {
    const r = photos.get(p);
    return r?.kind === 'moved' ? r.to : [p];
  };
  const folderTo = (f: string): string => {
    const r = folders.get(f);
    return r?.kind === 'moved' ? r.to : f;
  };

  const conflicts: ReconcilePlan['conflicts'] = [];
  const records = Object.fromEntries(
    PATH_RECORDS.map((name) => [name, moveRecord(state[name], photos, (from, to) => conflicts.push({ file: name, from, to }))]),
  ) as Record<PathRecord, Record<string, unknown>>;
  const sets = Object.fromEntries(PATH_SETS.map((name) => [name, new Set([...state[name]].flatMap(movedTo))])) as Record<
    PathSet,
    Set<string>
  >;
  sets.featured = moveFeatured(state.featured, photos, (from, to) => conflicts.push({ file: 'featured', from, to }));

  const next: CurationState = {
    ...sets,
    ...records,
    onDisplay: unique(state.onDisplay.map(folderTo)),
    defaultView: unique(state.defaultView.map(folderTo)),
    shares: state.shares.map((share) => {
      const anchor = share.anchorPhotoId && idToPath.get(share.anchorPhotoId);
      const anchorTo = anchor ? movedTo(anchor)[0] : undefined;
      return {
        ...share,
        folders: unique(share.folders.map(folderTo)),
        excludeFolders: unique(share.excludeFolders.map(folderTo)),
        anchorPhotoId: anchorTo && anchorTo !== anchor ? photoIdFromPath(anchorTo) : share.anchorPhotoId,
      };
    }),
  };

  return { photos, folders, conflicts, next };
}

/**
 * Re-keys a per-photo record. A moved entry never overwrites one already
 * at its new path; when every new location has one, it stays where it was.
 */
function moveRecord(
  record: Readonly<Record<string, unknown>>,
  photos: Map<string, PhotoResolution>,
  onConflict: (from: string, to: string) => void,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const moved: [string, string[], unknown][] = [];
  for (const [p, value] of Object.entries(record)) {
    const r = photos.get(p);
    if (r?.kind === 'moved') moved.push([p, r.to, value]);
    else out[p] = value;
  }
  for (const [from, targets, value] of moved) {
    let placed = false;
    for (const to of targets) {
      if (to in out) {
        onConflict(from, to);
      } else {
        out[to] = value;
        placed = true;
      }
    }
    if (!placed) out[from] = value;
  }
  return sortKeys(out);
}

/**
 * Re-keys featured photos, keeping at most one per folder: a moved photo
 * whose new folder already has a featured photo stays where it was.
 */
function moveFeatured(
  featured: ReadonlySet<string>,
  photos: Map<string, PhotoResolution>,
  onConflict: (from: string, to: string) => void,
): Set<string> {
  const byFolder = new Map<string, string>();
  const out = new Set<string>();
  const moved: [string, string[]][] = [];
  for (const p of [...featured].sort()) {
    const r = photos.get(p);
    if (r?.kind === 'moved') moved.push([p, r.to]);
    else {
      out.add(p);
      byFolder.set(posixDirname(p), p);
    }
  }
  for (const [from, targets] of moved) {
    let placed = false;
    for (const to of targets) {
      const holder = byFolder.get(posixDirname(to));
      if (holder !== undefined) {
        onConflict(from, holder);
      } else {
        out.add(to);
        byFolder.set(posixDirname(to), to);
        placed = true;
      }
    }
    if (!placed) out.add(from);
  }
  return out;

}

async function resolvePhoto(
  old: string,
  fingerprint: FileFingerprint | undefined,
  current: LibraryIndex,
  byName: Map<string, string[]>,
  bySizeMtime: Map<string, string[]>,
  sameContent: SameContent,
): Promise<PhotoResolution> {
  const named = byName.get(path.posix.basename(old).toLowerCase()) ?? [];
  let candidates = named;
  let how: 'name' | 'name+size' | 'size+mtime' = 'name';
  if (fingerprint) {
    candidates = named.filter((p) => current.get(p)?.size === fingerprint.size);
    how = 'name+size';
    if (candidates.length === 0) {
      candidates = bySizeMtime.get(sizeMtimeKey(fingerprint)) ?? [];
      how = 'size+mtime';
    }
  }
  if (candidates.length === 0) return { kind: 'missing' };
  if (candidates.length === 1 || (await sameContent(candidates))) {
    return { kind: 'moved', to: [...candidates].sort(), how };
  }
  return { kind: 'ambiguous', candidates: [...candidates].sort() };
}

function resolveFolder(
  folder: string,
  previous: LibraryIndex,
  photos: Map<string, PhotoResolution>,
): FolderResolution {
  const targets = new Set<string>();
  for (const old of previous.keys()) {
    if (posixDirname(old) !== folder) continue;
    const r = photos.get(old);
    if (r?.kind === 'moved') for (const to of r.to) targets.add(posixDirname(to));
  }
  if (targets.size === 0) return { kind: 'missing' };
  if (targets.size === 1) return { kind: 'moved', to: [...targets][0]! };
  return { kind: 'ambiguous', candidates: [...targets].sort() };
}

function indexByName(current: LibraryIndex): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const p of current.keys()) push(map, path.posix.basename(p).toLowerCase(), p);
  return map;
}

function indexBySizeMtime(current: LibraryIndex): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const [p, f] of current) push(map, sizeMtimeKey(f), p);
  return map;
}

function sizeMtimeKey(f: FileFingerprint): string {
  return `${f.size}:${Math.trunc(f.mtimeMs)}`;
}

function foldersOf(index: LibraryIndex): Set<string> {
  const folders = new Set<string>();
  for (const p of index.keys()) {
    let dir = posixDirname(p);
    while (dir !== '' && !folders.has(dir)) {
      folders.add(dir);
      dir = posixDirname(dir);
    }
  }
  return folders;
}

function posixDirname(p: string): string {
  const dir = path.posix.dirname(p);
  return dir === '.' ? '' : dir;
}

function push(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}
