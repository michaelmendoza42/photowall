import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  SHARE_ID_PATTERN,
  ShareRecordSchema,
  type ShareCreateRequest,
  type ShareRecord,
} from '../../shared/api/curation.js';
import { readJsonFile, writeFileAtomically } from './storage.js';

/**
 * Share links: a short id for an album selection plus the photo the
 * wall centers on. The id is a hash of the content, so sharing the same
 * view twice gives the same link.
 */
export class ShareService {
  constructor(private readonly sharesDir: string) {}

  async create(input: ShareCreateRequest): Promise<ShareRecord> {
    const content: ShareCreateRequest = {
      folders: [...new Set(input.folders)].sort(),
      excludeFolders: [...new Set(input.excludeFolders)].sort(),
      anchorPhotoId: input.anchorPhotoId,
      zoom: input.zoom === null ? null : Math.round(input.zoom * 1000) / 1000,
      // Only views with Starred carry the field, so older links keep their ids.
      ...(input.starred ? { starred: true } : {}),
    };
    const id = createHash('sha256')
      .update(JSON.stringify(content))
      .digest('base64url')
      .slice(0, 10);
    const existing = await this.get(id);
    if (existing) return existing;
    const record: ShareRecord = { id, createdAt: new Date().toISOString(), ...content };
    await writeFileAtomically(this.fileFor(id), JSON.stringify(record));
    return record;
  }

  async get(id: string): Promise<ShareRecord | null> {
    if (!SHARE_ID_PATTERN.test(id)) return null;
    const parsed = ShareRecordSchema.safeParse(await readJsonFile(this.fileFor(id)));
    return parsed.success ? parsed.data : null;
  }

  /**
   * Point share links at folders that moved as a whole (old path to new).
   * A link keeps its id, so it still opens; only the folders inside change.
   * Returns how many links changed.
   */
  async followFolders(moves: ReadonlyMap<string, string>): Promise<number> {
    if (moves.size === 0) return 0;
    const follow = (folders: readonly string[]) => [...new Set(folders.map((f) => moves.get(f) ?? f))].sort();
    const names = await fs.readdir(this.sharesDir).catch(() => [] as string[]);
    let changed = 0;
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const record = await this.get(name.slice(0, -'.json'.length));
      if (!record) continue;
      const folders = follow(record.folders);
      const excludeFolders = follow(record.excludeFolders);
      if (
        folders.join('\0') === record.folders.join('\0') &&
        excludeFolders.join('\0') === record.excludeFolders.join('\0')
      ) {
        continue;
      }
      await writeFileAtomically(this.fileFor(record.id), JSON.stringify({ ...record, folders, excludeFolders }));
      changed++;
    }
    return changed;
  }

  private fileFor(id: string): string {
    return path.join(this.sharesDir, `${id}.json`);
  }
}
