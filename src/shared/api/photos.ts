// Paginated photo query contract.
//
// The wall consumes this endpoint to lazily fetch the next page of
// photos as the camera approaches the loaded frontier. Cursors are
// opaque to the client: the server alone is responsible for encoding
// and decoding them. A cursor whose snapshot version no longer matches
// the active snapshot is rejected with an explicit reset signal rather
// than silently returning unrelated rows.

import { z } from 'zod';
import { hiddenFolderDepth, type PhotoFrame } from './curation.js';
import type { PhotoEdit } from './edits.js';
import type { YearSource } from './library.js';
import type { PhotoReviewState } from './review.js';

/** Server-defined hard cap on a single page request. */
export const PHOTOS_PAGE_MAX_LIMIT = 5000;

/** Server-defined default page size when the client omits `limit`. */
export const PHOTOS_PAGE_DEFAULT_LIMIT = 60;

export const PHOTOS_QUERY_PATH = '/api/photos';

/**
 * Photo record returned by the paginated query. This is the wire
 * subset of the persisted `PhotoRecord` — we deliberately keep all
 * scan-time fields here because the wall layout uses width/height
 * directly for justified-row packing.
 */
export interface PhotoQueryRecord {
  id: string;
  relativePath: string;
  directoryPath: string;
  filename: string;
  width: number;
  height: number;
  aspectRatio: number;
  fileSize: number;
  mtimeMs: number;
  year: number | null;
  yearSource: YearSource;
  /**
   * The curator's light edit, when there is one. `width`, `height` and
   * `aspectRatio` above already describe the edited photo.
   */
  edit?: PhotoEdit;
  /** Fingerprint of `edit`; part of the media URL so edits bust caches. */
  editVersion?: string;
  /** The curator starred it, so it's in Favorites. */
  starred?: boolean;
  /** Guests never see it; only the curator gets this flag. */
  private?: boolean;
  /**
   * Its album's featured photo (at most one per folder): the wall draws it
   * as a large hero tile at the album's center.
   */
  featured?: boolean;
  /** The frame and mat the curator picked for it; without one it gets a random frame. */
  frame?: PhotoFrame;
  /** Curator-only: review flags and whether it has been processed. */
  review?: PhotoReviewState;
}

/** Reason a snapshot-bound cursor is no longer usable. */
export type SnapshotChangedReason =
  | 'snapshot_replaced'
  | 'snapshot_missing'
  | 'cursor_invalid';

export interface SnapshotChangedResponse {
  error: 'snapshot_changed';
  reason: SnapshotChangedReason;
  /** Current active snapshot id, or null when no snapshot is live yet. */
  activeSnapshotId: string | null;
}

export interface PhotosQuerySuccessResponse {
  schemaVersion: number;
  snapshotId: string;
  /** Photos for this page, in deterministic order. */
  photos: PhotoQueryRecord[];
  /** Opaque cursor for the next page, or null when no more pages. */
  nextCursor: string | null;
  /**
   * Total photos matching the filter set within the active snapshot.
   * Useful for empty-state and progress UX without forcing the client
   * to drain every page.
   */
  totalMatching: number;
  /**
   * Filter set echoed back after the server resolved it. With nothing
   * picked, `folders` holds the curator's default view.
   */
  appliedFilters: ResolvedPhotoFilters;
}

export type PhotosQueryResponse =
  | PhotosQuerySuccessResponse
  | SnapshotChangedResponse;

/**
 * Filter inputs accepted by the query endpoint. All filters combine
 * with AND semantics.
 */
export interface PhotosQueryFilters {
  years?: number[];
  folders?: string[];
  /** Folders carved back out of `folders`; see `folderSelectionIncludes`. */
  excludeFolders?: string[];
  /** Include the Starred album (alongside any folders). */
  starred?: boolean;
  /** Curator-only: leave out photos the curator has processed. */
  unprocessed?: boolean;
}

/** One page request: the filters, where to resume, and how many to return. */
export interface PhotoPageQueryInput {
  filters: PhotosQueryFilters;
  cursor: string | null;
  limit?: number;
}

/**
 * Query-string contract for the paginated photo endpoint, as the server
 * parses it. Lists arrive as repeated keys (`?year=2023&year=2024`); one
 * value or several both normalize to an array. Unknown keys (such as the
 * retired `playlist`) are dropped. `encodePhotosQuery` builds the same
 * shape on the client.
 */
export const PhotosQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(PHOTOS_PAGE_MAX_LIMIT).default(PHOTOS_PAGE_DEFAULT_LIMIT),
  year: z.preprocess(toArray, z.array(z.coerce.number().int())).optional(),
  folder: z.preprocess(toArray, z.array(z.string())).optional(),
  exclude: z.preprocess(toArray, z.array(z.string())).optional(),
  starred: z.enum(['1', 'true']).optional(),
  /** Curator-only: leave out photos the curator has processed. */
  unprocessed: z.enum(['1', 'true']).optional(),
});

function toArray(value: unknown): unknown {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** The query string `PhotosQuerySchema` parses, for one page request. */
export function encodePhotosQuery(input: PhotoPageQueryInput): URLSearchParams {
  const params = new URLSearchParams();
  if (input.cursor !== null) params.set('cursor', input.cursor);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  for (const year of input.filters.years ?? []) params.append('year', String(year));
  for (const folder of input.filters.folders ?? []) params.append('folder', folder);
  for (const folder of input.filters.excludeFolders ?? []) params.append('exclude', folder);
  if (input.filters.starred) params.set('starred', '1');
  if (input.filters.unprocessed) params.set('unprocessed', '1');
  return params;
}

/** Filters as the server applied them. */
export const ResolvedPhotoFiltersSchema = z.object({
  years: z.array(z.number().int()).max(256),
  folders: z.array(z.string().max(1024)).max(256),
  excludeFolders: z.array(z.string().max(1024)).max(256),
  /** The Starred album is part of the view. */
  starred: z.boolean().optional(),
});
export type ResolvedPhotoFilters = z.output<typeof ResolvedPhotoFiltersSchema>;

/**
 * Whether a folder's own photos are inside a folder selection.
 *
 * `include` and `exclude` are folder rules that each cover a folder and
 * everything beneath it. The deepest rule covering `directoryPath` wins,
 * so a nested folder can be excluded from a selected parent and a
 * deeper folder re-included under that exclusion. With no include
 * rules the selection starts from the whole library.
 *
 * A `_hidden` folder never comes along with a selected parent: its
 * photos are included only by a rule on the `_hidden` folder itself or
 * deeper.
 */
export function folderSelectionIncludes(
  directoryPath: string,
  include: readonly string[],
  exclude: readonly string[],
): boolean {
  let included = include.length === 0;
  let depth = -1;
  for (const rule of include) {
    const ruleDepth = coveringRuleDepth(directoryPath, rule);
    if (ruleDepth > depth) {
      depth = ruleDepth;
      included = true;
    }
  }
  for (const rule of exclude) {
    const ruleDepth = coveringRuleDepth(directoryPath, rule);
    if (ruleDepth >= depth && ruleDepth >= 0) {
      depth = ruleDepth;
      included = false;
    }
  }
  if (included && depth < hiddenFolderDepth(directoryPath)) return false;
  return included;
}

/** Segment depth of `rule` when it covers `directoryPath`, else -1. */
function coveringRuleDepth(directoryPath: string, rule: string): number {
  if (rule === '') return 0;
  if (directoryPath !== rule && !directoryPath.startsWith(`${rule}/`)) return -1;
  return rule.split('/').length;
}
