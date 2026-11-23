import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  PHOTOS_QUERY_PATH,
  PhotosQuerySchema,
  type PhotosQueryResponse,
  type ResolvedPhotoFilters,
  type SnapshotChangedReason,
} from '../../shared/api/photos.js';
import { SNAPSHOT_SCHEMA_VERSION } from '../../shared/api/library.js';
import type { LibraryService } from '../snapshots/library-service.js';
import type { CurationService } from '../curation/service.js';
import {
  defaultViewFolders,
  type Catalog,
  type CatalogPhoto,
} from '../curation/catalog.js';
import { decodeCursor, encodeCursor } from '../query/cursor.js';
import { matchesFilters, slicePhotoPage } from '../query/photos.js';
import { viewRoleOf } from './curation-role.js';
import { albumLabel, type PhotoInfoResponse } from '../../shared/api/photoInfo.js';
import { NO_CAMERA_DETAILS, readCameraDetails } from '../media/camera-info.js';
import { resolveSafeSourcePath } from '../media/source-resolver.js';

export async function registerPhotoRoutes(
  app: FastifyInstance,
  deps: { library: LibraryService; curation: CurationService },
): Promise<void> {
  app.get(
    PHOTOS_QUERY_PATH,
    async (
      request: FastifyRequest,
      reply: FastifyReply,
    ): Promise<PhotosQueryResponse> => {
      const startedAt = performance.now();
      const parsed = PhotosQuerySchema.safeParse(request.query ?? {});
      if (!parsed.success) {
        reply.code(400);
        return {
          error: 'snapshot_changed',
          reason: 'cursor_invalid',
          activeSnapshotId:
            deps.library.getActiveSnapshot()?.snapshotId ?? null,
        };
      }
      const params = parsed.data;

      const snapshot = deps.library.getActiveSnapshot();
      const catalog = deps.curation.catalogFor(viewRoleOf(deps.curation.auth, request));
      if (!snapshot || !catalog) {
        // No snapshot means there's nothing for a cursor to resume
        // against either, so failing fast is correct.
        return snapshotChanged(reply, 'snapshot_missing', null);
      }

      let afterRelativePath: string | null = null;
      let afterId: string | null = null;
      if (params.cursor !== undefined) {
        const decoded = decodeCursor(params.cursor);
        if (!decoded.ok) {
          return snapshotChanged(reply, 'cursor_invalid', snapshot.snapshotId);
        }
        if (decoded.cursor.s !== snapshot.snapshotId) {
          return snapshotChanged(
            reply,
            'snapshot_replaced',
            snapshot.snapshotId,
          );
        }
        afterRelativePath = decoded.cursor.p;
        afterId = decoded.cursor.i;
      }

      const resolved = resolveFilters({
        years: params.year ?? [],
        folders: params.folder ?? [],
        excludeFolders: params.exclude ?? [],
        defaultFolders: defaultViewFolders(deps.curation.getSettings(), catalog),
        starred: params.starred !== undefined,
        hasFavorites: catalog.starred.length > 0,
        defaultStarred:
          (deps.curation.getSettings()?.defaultStarred ?? false) && catalog.starred.length > 0,
      });

      // Only the curator's own catalog carries review state to filter on.
      const unprocessedOnly =
        params.unprocessed !== undefined && viewRoleOf(deps.curation.auth, request) === 'curator';
      const selection = resolved.starred
        ? { photos: withStarred(catalog, resolved), filters: NO_FILTERS }
        : { photos: catalog.photos, filters: resolved };
      const slice = slicePhotoPage({
        ...selection,
        ...(unprocessedOnly
          ? { photos: selection.photos.filter((photo) => photo.review?.processed !== true) }
          : {}),
        afterRelativePath,
        afterId,
        limit: params.limit,
      });
      reply.header(
        'Server-Timing',
        `photos;dur=${(performance.now() - startedAt).toFixed(1)}`,
      );

      const nextCursor =
        slice.exhausted || slice.lastTuple === null
          ? null
          : encodeCursor({
              s: snapshot.snapshotId,
              p: slice.lastTuple.relativePath,
              i: slice.lastTuple.id,
            });

      return {
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        snapshotId: snapshot.snapshotId,
        photos: slice.photos,
        nextCursor,
        totalMatching: slice.totalMatching,
        appliedFilters: resolved,
      };
    },
  );

  // The photo view's details panel. Only photos this visitor can see have
  // details, and only the curator gets the location.
  app.get(`${PHOTOS_QUERY_PATH}/:photoId/info`, async (request, reply) => {
    const { photoId } = request.params as { photoId: string };
    const role = viewRoleOf(deps.curation.auth, request);
    const photo = deps.curation.catalogFor(role)?.byId.get(photoId);
    const snapshot = deps.library.getActiveSnapshot();
    if (!photo || !snapshot) return reply.code(404).send({ error: 'photo_not_found' });
    const source = await resolveSafeSourcePath(snapshot, photoId);
    const { location, ...camera } = source.ok
      ? await readCameraDetails(source.absolutePath).catch(() => NO_CAMERA_DETAILS)
      : NO_CAMERA_DETAILS;
    return {
      album: albumLabel(photo.directoryPath),
      width: photo.width,
      height: photo.height,
      fileSize: photo.fileSize,
      ...camera,
      ...(role === 'curator' ? { location } : {}),
    } satisfies PhotoInfoResponse;
  });
}

function snapshotChanged(
  reply: FastifyReply,
  reason: SnapshotChangedReason,
  activeSnapshotId: string | null,
): PhotosQueryResponse {
  reply.code(409);
  return {
    error: 'snapshot_changed',
    reason,
    activeSnapshotId,
  };
}

/**
 * With nothing picked, the wall shows Favorites; without any favorites,
 * the curator's default view (when there is one) rather than the whole
 * library.
 */
export function resolveFilters(input: {
  years: number[];
  folders: string[];
  excludeFolders: string[];
  defaultFolders: string[];
  starred: boolean;
  /** The visitor can see at least one favorite. */
  hasFavorites: boolean;
  defaultStarred: boolean;
}): ResolvedPhotoFilters {
  const nothingPicked =
    input.years.length === 0 && input.folders.length === 0 && !input.starred;
  if (nothingPicked && input.hasFavorites) {
    return { years: [], folders: [], excludeFolders: [], starred: true };
  }
  if (nothingPicked && (input.defaultFolders.length > 0 || input.defaultStarred)) {
    return {
      years: [],
      folders: dedupe(input.defaultFolders),
      excludeFolders: [],
      ...(input.defaultStarred ? { starred: true } : {}),
    };
  }
  return {
    years: dedupe(input.years),
    folders: dedupe(input.folders),
    excludeFolders: dedupe(input.excludeFolders),
    ...(input.starred ? { starred: true } : {}),
  };
}

const NO_FILTERS: ResolvedPhotoFilters = { years: [], folders: [], excludeFolders: [] };

/**
 * The Starred album plus whatever folders are picked, each photo once,
 * in library order. With only Starred picked, just the starred photos.
 */
export function withStarred(catalog: Catalog, filters: ResolvedPhotoFilters): CatalogPhoto[] {
  const anyFolderRule = filters.years.length > 0 || filters.folders.length > 0;
  const picked = anyFolderRule
    ? catalog.photos.filter((photo) => matchesFilters(photo, filters))
    : [];
  const byPath = new Map<string, CatalogPhoto>();
  for (const photo of [...picked, ...catalog.starred]) byPath.set(photo.relativePath, photo);
  return [...byPath.values()].sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
  );
}

function dedupe<T>(values: T[]): T[] {
  return [...new Set(values)];
}

/** Every photo a resolved filter set selects from the catalog, in library order. */
export function selectedPhotos(catalog: Catalog, filters: ResolvedPhotoFilters): CatalogPhoto[] {
  return filters.starred
    ? withStarred(catalog, filters)
    : catalog.photos.filter((photo) => matchesFilters(photo, filters));
}
