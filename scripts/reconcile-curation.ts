/**
 * Re-key every path-keyed curation file (stars, private, featured, reviewed,
 * flagged, edits, frames, review-scan results, album settings and share
 * links) after reorganizing the photo library on disk. See src/server/curation/reconcile.ts
 * for the matching rules.
 *
 *   npm run curation:reconcile                 # dry run: report only
 *   npm run curation:reconcile -- --apply      # back up, rewrite, record the index
 *
 * Options:
 *   --library <dir>    library root (default: PHOTO_WALL_HOST_LIBRARY_PATH, else the snapshot's libraryRoot)
 *   --curation <dir>   curation folder (default: <data>/curation)
 *   --snapshot <file>  extra pre-move snapshot to learn old file sizes from (repeatable)
 *
 * Run it with --apply once before reorganizing too: that records every
 * file's size in curation/library-index.json, which makes matching exact
 * even after the servers have rescanned.
 */
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { isHiddenName, isSupportedImageFilename } from '../src/server/scanner/supported.js';
import {
  PATH_RECORDS,
  PATH_SETS,
  planReconcile,
  type CurationState,
  type PathRecord,
  type PathSet,
  type FileFingerprint,
  type LibraryIndex,
} from '../src/server/curation/reconcile.js';

const INDEX_FILE = 'library-index.json';

interface Args {
  apply: boolean;
  library?: string;
  curation?: string;
  snapshots: string[];
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dataRoot = path.resolve(process.env.PHOTO_WALL_HOST_DATA_PATH ?? '.photo-wall-data');
  const curationRoot = path.resolve(args.curation ?? path.join(dataRoot, 'curation'));
  if (await fs.access(path.join(curationRoot, 'curation.db')).then(() => true, () => false)) {
    // The JSON files below are only a pre-database backup now.
    console.log(
      'This curation folder uses curation.db: every scan matches moved photos and folders on its own,\n' +
        'so there is nothing to reconcile. The JSON files here are a backup from before curation.db.',
    );
    return;
  }
  const dataSnapshot = path.join(dataRoot, 'snapshot.json');
  const libraryRoot = path.resolve(
    args.library ??
      process.env.PHOTO_WALL_HOST_LIBRARY_PATH ??
      ((await readJson(dataSnapshot)) as { libraryRoot?: string } | null)?.libraryRoot ??
      fail('library root unknown: pass --library <dir>'),
  );

  console.log(`library   ${libraryRoot}`);
  console.log(`curation  ${curationRoot}`);

  const current = await walkLibrary(libraryRoot);
  console.log(`indexed   ${current.size} photos`);

  // What the library looked like before: snapshots first, the recorded index wins.
  const previous = new Map<string, FileFingerprint>();
  for (const file of [dataSnapshot, ...args.snapshots]) {
    const snap = (await readJson(file)) as { photos?: { relativePath: string; fileSize: number; mtimeMs: number }[] } | null;
    for (const p of snap?.photos ?? []) previous.set(p.relativePath, { size: p.fileSize, mtimeMs: p.mtimeMs });
  }
  const recorded = (await readJson(path.join(curationRoot, INDEX_FILE))) as { photos?: Record<string, [number, number]> } | null;
  for (const [p, [size, mtimeMs]] of Object.entries(recorded?.photos ?? {})) previous.set(p, { size, mtimeMs });

  const setFiles: Record<PathSet, string> = {
    starred: path.join(curationRoot, 'starred.json'),
    private: path.join(curationRoot, 'private.json'),
    featured: path.join(curationRoot, 'featured.json'),
    reviewed: path.join(curationRoot, 'reviewed.json'),
    flagged: path.join(curationRoot, 'flagged.json'),
  };
  // [file, key holding the record, written compact like the server does]
  const recordFiles: Record<PathRecord, [string, string, boolean]> = {
    edits: [path.join(curationRoot, 'edits.json'), 'edits', false],
    frames: [path.join(curationRoot, 'frames.json'), 'frames', false],
    legacyFeaturedFrames: [path.join(curationRoot, 'featured-frames.json'), 'frames', false],
    reviewScan: [path.join(curationRoot, 'review-scan.json'), 'photos', true],
  };
  const albumsFile = path.join(curationRoot, 'albums.json');

  const setBodies = Object.fromEntries(
    await Promise.all(PATH_SETS.map(async (name) => [name, (await readJson(setFiles[name])) as { photos: string[] } | null])),
  ) as Record<PathSet, { photos: string[] } | null>;
  const recordBodies = Object.fromEntries(
    await Promise.all(
      PATH_RECORDS.map(async (name) => [name, (await readJson(recordFiles[name][0])) as Record<string, unknown> | null]),
    ),
  ) as Record<PathRecord, Record<string, unknown> | null>;
  const albumsBody = (await readJson(albumsFile)) as { onDisplay: string[]; defaultView: string[] } | null;
  const shareFiles = await listJson(path.join(curationRoot, 'shares'));
  const shareBodies = await Promise.all(shareFiles.map(async (f) => (await readJson(f)) as ShareBody));

  const sets = Object.fromEntries(PATH_SETS.map((name) => [name, new Set(setBodies[name]?.photos ?? [])])) as Record<
    PathSet,
    Set<string>
  >;
  const records = Object.fromEntries(
    PATH_RECORDS.map((name) => [name, (recordBodies[name]?.[recordFiles[name][1]] as Record<string, unknown>) ?? {}]),
  ) as Record<PathRecord, Record<string, unknown>>;
  const state: CurationState = {
    ...sets,
    ...records,
    onDisplay: albumsBody?.onDisplay ?? [],
    defaultView: albumsBody?.defaultView ?? [],
    shares: shareBodies,
  };

  const plan = await planReconcile({
    state,
    previous,
    current,
    sameContent: async (paths) => {
      const hashes = await Promise.all(paths.map((p) => sha1(path.join(libraryRoot, p))));
      return hashes.every((h) => h === hashes[0]);
    },
  });

  report(state, plan);

  if (!args.apply) {
    console.log('\nDry run: nothing written. Re-run with --apply to rewrite curation and record the library index.');
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(curationRoot, 'backups', `reconcile-${stamp}`);
  await fs.mkdir(path.join(backupDir, 'shares'), { recursive: true });
  const allFiles = [...Object.values(setFiles), ...Object.values(recordFiles).map(([f]) => f), albumsFile, ...shareFiles];
  for (const f of allFiles) {
    const rel = path.relative(curationRoot, f);
    await fs.copyFile(f, path.join(backupDir, rel)).catch(() => undefined);
  }

  const { next } = plan;
  for (const name of PATH_SETS) {
    const body = setBodies[name];
    if (body) await writeIfChanged(setFiles[name], body, { ...body, photos: [...next[name]].sort() });
  }
  for (const name of PATH_RECORDS) {
    const body = recordBodies[name];
    const [file, key, compact] = recordFiles[name];
    if (body) await writeIfChanged(file, body, { ...body, [key]: next[name] }, compact);
  }
  if (albumsBody) {
    await writeIfChanged(albumsFile, albumsBody, { ...albumsBody, onDisplay: next.onDisplay, defaultView: next.defaultView });
  }
  for (const [i, file] of shareFiles.entries()) {
    const before = shareBodies[i]!;
    const after = next.shares[i]!;
    await writeIfChanged(
      file,
      before,
      { ...before, folders: after.folders, excludeFolders: after.excludeFolders, anchorPhotoId: after.anchorPhotoId },
      'share',
    );
  }

  const index = {
    schemaVersion: 1,
    recordedAt: new Date().toISOString(),
    libraryRoot,
    photos: Object.fromEntries([...current].sort(([a], [b]) => a.localeCompare(b)).map(([p, f]) => [p, [f.size, f.mtimeMs]])),
  };
  await writeAtomically(path.join(curationRoot, INDEX_FILE), JSON.stringify(index));

  console.log(`\nApplied. Backup: ${backupDir}`);
  console.log(`Recorded ${current.size} photos in ${path.join(curationRoot, INDEX_FILE)}.`);
  console.log('Rescan the library in the app (or restart the server) so the wall shows the new folders.');
}

interface ShareBody {
  id: string;
  folders: string[];
  excludeFolders: string[];
  anchorPhotoId: string | null;
  [key: string]: unknown;
}

const TAGS: Record<PathSet | PathRecord, string> = {
  starred: 'star',
  private: 'private',
  featured: 'featured',
  reviewed: 'reviewed',
  flagged: 'flagged',
  edits: 'edit',
  frames: 'frame',
  legacyFeaturedFrames: 'old-frame',
  reviewScan: 'scan',
};

function report(state: CurationState, plan: Awaited<ReturnType<typeof planReconcile>>): void {
  const tagsOf = (p: string): string[] => [
    ...PATH_SETS.filter((name) => state[name].has(p)).map((name) => TAGS[name]),
    ...PATH_RECORDS.filter((name) => p in state[name]).map((name) => TAGS[name]),
  ];
  const tags = (p: string): string => tagsOf(p).join(',');
  // Scan results are rebuildable: count them, list only photos with other curation.
  const listed = (p: string): boolean => tagsOf(p).some((t) => t !== TAGS.reviewScan);

  const rows = [...plan.photos].filter(([p]) => tagsOf(p).length > 0);
  const shown = rows.filter(([p]) => listed(p));
  const scanOnly = rows.filter(([p]) => !listed(p));
  const count = (kind: string) => scanOnly.filter(([, r]) => r.kind === kind).length;

  console.log(`\nPhotos with curation at an old path: ${shown.length}`);
  for (const [p, r] of shown) if (r.kind === 'moved') console.log(`  moved     [${tags(p)}] ${p}\n         -> ${r.to.join('\n         -> ')}   (${r.how})`);
  for (const [p, r] of shown) if (r.kind === 'ambiguous') console.log(`  AMBIGUOUS [${tags(p)}] ${p}\n         ?? ${r.candidates.join('\n         ?? ')}`);
  for (const [p, r] of shown) if (r.kind === 'missing') console.log(`  MISSING   [${tags(p)}] ${p}  (kept as is)`);
  if (scanOnly.length > 0) {
    console.log(`Review-scan results only: ${count('moved')} moved, ${count('ambiguous')} ambiguous, ${count('missing')} missing (kept as is)`);
  }
  for (const c of plan.conflicts) {
    const what = c.file === 'featured' ? `${path.posix.dirname(c.to)} already has featured photo ${c.to}` : `${c.to} already has ${TAGS[c.file]} data`;
    console.log(`  KEPT      ${c.from}: ${what}; not overwritten`);
  }

  if (plan.folders.size > 0) {
    console.log(`\nFolders in album settings or share links that no longer exist: ${plan.folders.size}`);
    for (const [f, r] of plan.folders) {
      if (r.kind === 'moved') console.log(`  moved     ${f} -> ${r.to}`);
      else if (r.kind === 'ambiguous') console.log(`  AMBIGUOUS ${f} split across: ${r.candidates.join(', ')}  (kept as is)`);
      else console.log(`  MISSING   ${f}  (kept as is)`);
    }
  }
  if (rows.length === 0 && plan.folders.size === 0) console.log('Nothing to move: all curation points at existing files.');
}

async function walkLibrary(root: string): Promise<LibraryIndex> {
  const index = new Map<string, FileFingerprint>();
  async function visit(rel: string): Promise<void> {
    const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        if (isHiddenName(entry.name)) return;
        const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
        if (entry.isDirectory()) return visit(childRel);
        if (!entry.isFile() || !isSupportedImageFilename(entry.name)) return;
        const stat = await fs.stat(path.join(root, childRel));
        index.set(childRel, { size: stat.size, mtimeMs: stat.mtimeMs });
      }),
    );
  }
  await visit('');
  return index;
}

function sha1(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha1');
    createReadStream(file).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

async function listJson(dir: string): Promise<string[]> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  return names.filter((n) => n.endsWith('.json')).sort().map((n) => path.join(dir, n));
}

async function writeIfChanged(file: string, before: unknown, after: unknown, layout: boolean | 'share' = false): Promise<void> {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  // Same layout the server writes, so diffs stay readable.
  const text =
    layout === 'share' ? JSON.stringify(after) : layout ? `${JSON.stringify(after)}\n` : `${JSON.stringify(after, null, 2)}\n`;
  await writeAtomically(file, text);
  console.log(`wrote     ${file}`);
}

async function writeAtomically(file: string, contents: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, contents);
  await fs.rename(tmp, file);
}

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, snapshots: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--library') args.library = argv[++i];
    else if (a === '--curation') args.curation = argv[++i];
    else if (a === '--snapshot') args.snapshots.push(argv[++i]!);
    else fail(`unknown option: ${a}`);
  }
  return args;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
