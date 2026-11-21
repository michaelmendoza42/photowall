/**
 * Dry run of the one-time move from the JSON curation files into
 * curation.db. The server does the import itself on its first start with
 * a folder that has no curation.db (backing the files up first); this
 * only reports what it would carry over. It never writes.
 *
 *   npm run curation:migrate -- [--curation <dir>] [--snapshot <snapshot.json>]
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ensureCurationPaths } from '../src/server/curation/storage.js';
import { PHOTO_FLAGS, readJsonCuration, type ScannedFile } from '../src/server/curation/store.js';

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

const dataRoot = path.resolve(process.env.PHOTO_WALL_DATA_ROOT ?? '.photo-wall-data');
const curationRoot = path.resolve(arg('curation') ?? process.env.PHOTO_WALL_CURATION_ROOT ?? path.join(dataRoot, 'curation'));
const snapshotFile = path.resolve(arg('snapshot') ?? path.join(dataRoot, 'snapshot.json'));

const hasDb = await fs.access(path.join(curationRoot, 'curation.db')).then(() => true, () => false);
const known: ScannedFile[] = await fs
  .readFile(snapshotFile, 'utf8')
  .then((raw) => (JSON.parse(raw) as { photos: ScannedFile[] }).photos)
  .catch(() => []);
const data = await readJsonCuration(await ensureCurationPaths(curationRoot), known);
const missing = [...data.referenced].filter((p) => known.length > 0 && !data.knownPaths.has(p));

console.log(`curation  ${curationRoot}${hasDb ? '  (already uses curation.db; the server will not import again)' : ''}`);
console.log(`snapshot  ${known.length > 0 ? `${snapshotFile} (${known.length} photos)` : 'none: photos register on the first scan'}`);
for (const flag of PHOTO_FLAGS) console.log(`${flag.padEnd(9)} ${data.flags[flag].size}`);
console.log(`frames    ${data.frames.size}`);
console.log(`edits     ${data.edits.size}`);
console.log(`measures  ${data.measures.size}`);
console.log(`albums    ${data.settings.onDisplay.length} on display, ${data.settings.defaultView.length} in the default view`);
console.log(`missing   ${missing.length} curated photos are not in the snapshot; they stay registered and come back if found`);
for (const p of missing.slice(0, 20)) console.log(`  ${p}`);
