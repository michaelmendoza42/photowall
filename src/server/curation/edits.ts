import { promises as fs } from 'node:fs';
import { z } from 'zod';
import {
  editedSize,
  editVersion,
  normalizeEdit,
  PhotoEditSchema,
  type PhotoEdit,
} from '../../shared/api/edits.js';
import type { PhotoRecord } from '../scanner/types.js';
import {
  CURATION_SCHEMA_VERSION,
  CurationRootError,
  readJsonFile,
  writeFileAtomically,
  type CurationPaths,
} from './storage.js';

/**
 * edits.json: each edited photo's recipe, keyed by its root-relative
 * path (a photo's id is derived from that path).
 */
const EditsFileSchema = z.object({
  schemaVersion: z.literal(CURATION_SCHEMA_VERSION),
  edits: z.record(z.string(), PhotoEditSchema),
});

export type EditMap = ReadonlyMap<string, PhotoEdit>;

export async function readEdits(paths: CurationPaths): Promise<Map<string, PhotoEdit>> {
  const parsed = await readJsonFile(paths.editsFile);
  if (parsed === null) return new Map();
  const result = EditsFileSchema.safeParse(parsed);
  if (!result.success) {
    // Never start over silently: that would drop every edit.
    throw new CurationRootError(
      `edits.json is not valid: ${result.error.message}`,
      paths.editsFile,
    );
  }
  return new Map(
    Object.entries(result.data.edits).map(([relativePath, edit]) => [
      relativePath,
      normalizeEdit(edit),
    ]),
  );
}

export async function writeEdits(paths: CurationPaths, edits: EditMap): Promise<void> {
  const sorted = [...edits.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const body = { schemaVersion: CURATION_SCHEMA_VERSION, edits: Object.fromEntries(sorted) };
  await writeFileAtomically(paths.editsFile, `${JSON.stringify(body, null, 2)}\n`);
}

export interface EditLogEntry {
  at: string;
  action: 'edit' | 'revert';
  path: string;
  edit?: PhotoEdit;
}

export async function appendEditLog(paths: CurationPaths, entry: EditLogEntry): Promise<void> {
  await fs.appendFile(paths.editsLog, `${JSON.stringify(entry)}\n`, 'utf8');
}

/** A photo as visitors see it: edited size, plus the recipe when there is one. */
export type EditedPhotoRecord = PhotoRecord & { edit?: PhotoEdit; editVersion?: string };

export function withEdit(photo: PhotoRecord, edit: PhotoEdit | undefined): EditedPhotoRecord {
  if (!edit) return photo;
  const { width, height } = editedSize(photo.width, photo.height, edit);
  return {
    ...photo,
    width,
    height,
    aspectRatio: width / height,
    edit,
    editVersion: editVersion(edit),
  };
}
