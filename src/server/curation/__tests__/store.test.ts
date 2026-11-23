import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NEUTRAL_EDIT } from '../../../shared/api/edits.js';
import { photoIdFromPath } from '../../scanner/walk.js';
import { LibraryService } from '../../snapshots/library-service.js';
import { CurationService } from '../service.js';
import { ensureCurationPaths, writeAlbumSettings, writePhotoFlag, writePhotoFrames, type CurationPaths } from '../storage.js';
import { writeEdits } from '../edits.js';
import { CurationStore, type ScannedFile } from '../store.js';
import { ShareService } from '../shares.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const smokeRoot = path.resolve(here, '..', '..', '..', '..', 'fixtures', 'library-smoke');
const WEDDING = '2024/wedding-anna';

let libraryRoot: string;
let dataRoot: string;
let curationRoot: string;

beforeEach(async () => {
  libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-wall-store-lib-'));
  dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-wall-store-data-'));
  curationRoot = path.join(dataRoot, 'curation');
  await fs.cp(smokeRoot, libraryRoot, { recursive: true });
});

afterEach(async () => {
  await fs.rm(libraryRoot, { recursive: true, force: true });
  await fs.rm(dataRoot, { recursive: true, force: true });
});

async function services(): Promise<{ library: LibraryService; curation: CurationService }> {
  const library = new LibraryService({ libraryRoot, dataRoot });
  await library.initialize();
  await library.rescan();
  const curation = new CurationService({ library, curationRoot, curatorPin: '2468', libraryWrites: true });
  await curation.initialize();
  return { library, curation };
}

function file(relativePath: string, fileSize = 100, mtimeMs = 1000): ScannedFile {
  return { relativePath, fileSize, mtimeMs };
}

async function openStore(): Promise<{ store: CurationStore; paths: CurationPaths }> {
  const paths = await ensureCurationPaths(curationRoot);
  return { store: await CurationStore.open(paths), paths };
}

describe('photo registry', () => {
  it('keeps every kind of curation when an album folder is renamed on disk', async () => {
    const { library, curation } = await services();
    await curation.setDisplay(WEDDING, true);
    await curation.setDefaultView([WEDDING]);
    const [first, second, third] = library.getActiveSnapshot()!.photos.filter((p) => p.directoryPath === WEDDING);
    await curation.setPhotoFlag(first!.id, 'starred', true);
    await curation.setPhotoFlag(second!.id, 'private', true);
    await curation.setFeatured(third!.id, true, false, 'walnut', 'cream');
    await curation.setProcessed(first!.id, true);
    await curation.setPhotoFlag(second!.id, 'flagged', true);
    await curation.saveEdit(first!.id, { ...NEUTRAL_EDIT, rotation: 90 });
    await curation.saveReviewMeasures([
      [second!, { faces: [{ h: 0.2, score: 0.9 }], tilt: null, source: `${second!.mtimeMs}:${second!.fileSize}`, detector: 1 }],
    ]);

    const shares = new ShareService(curation.getPaths().sharesDir);
    const share = await shares.create({ folders: [WEDDING, '2023'], excludeFolders: [], anchorPhotoId: third!.id, zoom: 1 });

    await fs.rename(path.join(libraryRoot, WEDDING), path.join(libraryRoot, '2024/anna-and-sam'));
    const snapshot = await library.rescan();

    const moved = (id: string) => snapshot.photos.find((p) => p.id === id);
    expect(moved(first!.id)?.relativePath).toBe(`2024/anna-and-sam/${first!.filename}`);
    expect(moved(second!.id)?.relativePath).toBe(`2024/anna-and-sam/${second!.filename}`);
    expect(moved(third!.id)?.relativePath).toBe(`2024/anna-and-sam/${third!.filename}`);
    const catalog = curation.catalogFor('curator')!;
    expect(catalog.byId.get(first!.id)).toMatchObject({ starred: true, edit: { rotation: 90 }, review: { processed: true } });
    expect(catalog.byId.get(second!.id)).toMatchObject({ private: true, review: { flags: expect.arrayContaining(['faces', 'manual']) } });
    expect(catalog.byId.get(third!.id)).toMatchObject({ featured: true, frame: { frame: 'walnut', mat: 'cream' } });
    // The album's settings followed the folder.
    expect(curation.getSettings()).toMatchObject({ onDisplay: ['2024/anna-and-sam'], defaultView: ['2024/anna-and-sam'] });
    expect(curation.editFor(first!.id)).toMatchObject({ rotation: 90 });
    // So did the share link, under the same id.
    expect(await shares.get(share.id)).toMatchObject({
      folders: ['2023', '2024/anna-and-sam'],
      anchorPhotoId: third!.id,
    });
  });

  it('keeps a photo id and its curation when the app hides and restores it', async () => {
    const { curation, library } = await services();
    const target = library.getActiveSnapshot()!.photos.find((p) => p.directoryPath === WEDDING)!;
    await curation.setPhotoFlag(target.id, 'starred', true);
    const hidden = await curation.hidePhoto(target.id);
    expect(hidden.photo.id).toBe(target.id);
    expect(hidden.photo.relativePath).toBe(`${WEDDING}/_hidden/${target.filename}`);
    const restored = await curation.restorePhoto(target.id);
    expect(restored.photo.id).toBe(target.id);
    expect(curation.catalogFor('curator')!.byId.get(target.id)).toMatchObject({ starred: true });
    // A later full scan agrees with the moves the app recorded.
    expect((await library.rescan()).photos.find((p) => p.id === target.id)?.relativePath).toBe(target.relativePath);
  });

  it('remembers a missing photo, and gives its id back when the file returns', async () => {
    const { store } = await openStore();
    const first = store.resolveScan([file('a/one.jpg'), file('a/two.jpg', 200)]);
    const one = first.ids.get('a/one.jpg')!;
    store.write((tx) => tx.setFlag(one, 'starred', true));
    store.resolveScan([file('a/two.jpg', 200)]);
    expect(store.flag('starred').has(one)).toBe(true);
    expect(store.resolveScan([file('a/one.jpg'), file('a/two.jpg', 200)]).ids.get('a/one.jpg')).toBe(one);
    store.close();
  });

  it('matches a renamed file by size and time, but never guesses between look-alikes', async () => {
    const { store } = await openStore();
    const ids = store.resolveScan([file('a/one.jpg', 100, 1), file('a/twin1.jpg', 300, 5), file('a/twin2.jpg', 300, 5)]).ids;
    // Renamed in place: a unique size and time.
    const renamed = store.resolveScan([file('a/renamed.jpg', 100, 1), file('a/twin1.jpg', 300, 5), file('a/twin2.jpg', 300, 5)]);
    expect(renamed.ids.get('a/renamed.jpg')).toBe(ids.get('a/one.jpg'));
    expect(renamed.moved).toEqual([{ uid: ids.get('a/one.jpg'), from: 'a/one.jpg', to: 'a/renamed.jpg' }]);
    // Two identical files both renamed: neither inherits a twin's id.
    const twins = store.resolveScan([file('a/renamed.jpg', 100, 1), file('b/x.jpg', 300, 5), file('b/y.jpg', 300, 5)]);
    expect([twins.ids.get('b/x.jpg'), twins.ids.get('b/y.jpg')]).not.toContain(ids.get('a/twin1.jpg'));
    expect([twins.ids.get('b/x.jpg'), twins.ids.get('b/y.jpg')]).not.toContain(ids.get('a/twin2.jpg'));
    store.close();
  });

  it('gives a new file at a known photo id\'s old path a different id', async () => {
    const { store } = await openStore();
    const before = store.resolveScan([file('a/one.jpg', 100, 1)]).ids.get('a/one.jpg')!;
    expect(before).toBe(photoIdFromPath('a/one.jpg'));
    store.write((tx) => tx.movePhoto(before, 'a/_hidden/one.jpg'));
    const after = store.resolveScan([file('a/_hidden/one.jpg', 100, 1), file('a/one.jpg', 999, 2)]).ids;
    expect(after.get('a/_hidden/one.jpg')).toBe(before);
    expect(after.get('a/one.jpg')).not.toBe(before);
    store.close();
  });
});

describe('import from the JSON curation files', () => {
  it('keeps every photo id and every store, and backs the files up', async () => {
    const paths = await ensureCurationPaths(curationRoot);
    const gone = '2019/old-album/DSC0001.JPG';
    await writePhotoFlag(paths, 'starred', new Set([`${WEDDING}/img_001.jpg`, gone]));
    await writePhotoFlag(paths, 'private', new Set([`${WEDDING}/img_002.jpg`]));
    await writePhotoFlag(paths, 'featured', new Set([`${WEDDING}/img_003.jpg`]));
    await writePhotoFrames(paths, new Map([[`${WEDDING}/img_003.jpg`, { frame: 'walnut', mat: 'cream' }]]));
    await writeEdits(paths, new Map([[`${WEDDING}/img_001.jpg`, { ...NEUTRAL_EDIT, rotation: 180 }]]));
    await writeAlbumSettings(paths, {
      schemaVersion: 1,
      onDisplay: [WEDDING],
      defaultView: [],
      defaultStarred: true,
      display: { spacing: 'framed', simplePhotoView: false, randomFrames: 'standard', featuredFrames: true },
    });
    const known = [file(`${WEDDING}/img_001.jpg`), file(`${WEDDING}/img_002.jpg`), file(`${WEDDING}/img_003.jpg`)];

    const store = await CurationStore.open(paths, known);
    const id = (p: string) => photoIdFromPath(p);
    expect(store.pathOf(id(gone))).toBe(gone);
    expect([...store.flag('starred')].sort()).toEqual([id(`${WEDDING}/img_001.jpg`), id(gone)].sort());
    expect([...store.flag('private')]).toEqual([id(`${WEDDING}/img_002.jpg`)]);
    expect([...store.flag('featured')]).toEqual([id(`${WEDDING}/img_003.jpg`)]);
    expect(store.frames.get(id(`${WEDDING}/img_003.jpg`))).toEqual({ frame: 'walnut', mat: 'cream' });
    expect(store.edits.get(id(`${WEDDING}/img_001.jpg`))).toMatchObject({ rotation: 180 });
    expect(store.settings).toMatchObject({ onDisplay: [WEDDING], defaultStarred: true, display: { spacing: 'framed' } });
    store.close();

    const backups = await fs.readdir(path.join(curationRoot, 'backups'));
    expect(backups).toHaveLength(1);
    expect(await fs.readdir(path.join(curationRoot, 'backups', backups[0]!))).toEqual(
      expect.arrayContaining(['starred.json', 'edits.json', 'albums.json']),
    );
    // The JSON files stay where they were, for a rollback.
    expect(await fs.readFile(paths.starsFile, 'utf8')).toContain(gone);

    // Opening again doesn't import again.
    await writePhotoFlag(paths, 'starred', new Set());
    const reopened = await CurationStore.open(paths, known);
    expect(reopened.flag('starred').size).toBe(2);
    reopened.close();
  });
});

describe('two writers on one curation folder', () => {
  // Each writer works from its own, stale view of the other's changes:
  // whole-file JSON rewrites lost updates this way; row writes don't.
  it('loses no writes when their transactions interleave', async () => {
    const paths = await ensureCurationPaths(curationRoot);
    const a = await CurationStore.open(paths);
    const b = await CurationStore.open(paths);
    const files = Array.from({ length: 40 }, (_, i) => file(`a/${i}.jpg`, i + 1, i + 1));
    const ids = [...a.resolveScan(files).ids.values()];
    ids.forEach((uid, i) => (i % 2 === 0 ? a : b).write((tx) => tx.setFlag(uid, 'starred', true)));
    a.refresh();
    b.refresh();
    expect(a.flag('starred').size).toBe(40);
    expect(b.flag('starred').size).toBe(40);
    a.close();
    b.close();
  });
});
