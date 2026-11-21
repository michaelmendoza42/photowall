import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  REVIEW_QUEUE_PATH,
  REVIEW_SCAN_PATH,
  REVIEW_STATUS_PATH,
  type ReviewQueueResponse,
  type ReviewStatusResponse,
  ReviewFlagRequestSchema,
  ReviewProcessedRequestSchema,
  ReviewScopeQuerySchema,
  ReviewScopeRequestSchema,
} from '../../shared/api/review.js';
import { PhotoParamsSchema, type CurationErrorResponse } from '../../shared/api/curation.js';
import { ResolvedPhotoFiltersSchema, type ResolvedPhotoFilters } from '../../shared/api/photos.js';
import type { CatalogPhoto } from '../curation/catalog.js';
import type { CurationService } from '../curation/service.js';
import { toQueryRecord } from '../query/photos.js';
import { DETECTOR_VERSION } from '../review/detect.js';
import type { ReviewScanner } from '../review/scanner.js';
import { selectedPhotos } from './photos.js';
import { roleOf } from './curation-role.js';

/**
 * Review: the scan (started only by the curator), the queue it feeds,
 * and marking photos processed or flagged. Curator-only.
 */
export async function registerReviewRoutes(
  app: FastifyInstance,
  deps: { curation: CurationService; scanner: ReviewScanner },
): Promise<void> {
  const { curation, scanner } = deps;

  const requireCurator = (request: FastifyRequest, reply: FastifyReply): boolean => {
    if (!curation.enabled) {
      sendError(reply, 404, { error: 'curation_disabled' });
      return false;
    }
    if (roleOf(curation.auth, request) !== 'curator') {
      sendError(reply, 403, { error: 'curator_required' });
      return false;
    }
    return true;
  };

  /** The curator's photos in scope: those the filters select, or the whole library. */
  const scopePhotos = (filters: ResolvedPhotoFilters | undefined): CatalogPhoto[] | null => {
    const catalog = curation.catalogFor('curator');
    if (!catalog) return null;
    return filters ? selectedPhotos(catalog, filters) : [...catalog.photos];
  };

  const queryScope = (request: FastifyRequest): ResolvedPhotoFilters | undefined | 'invalid' => {
    const query = ReviewScopeQuerySchema.safeParse(request.query ?? {});
    if (!query.success) return 'invalid';
    if (query.data.filters === undefined) return undefined;
    try {
      const filters = ResolvedPhotoFiltersSchema.safeParse(JSON.parse(query.data.filters));
      return filters.success ? filters.data : 'invalid';
    } catch {
      return 'invalid';
    }
  };

  app.get(REVIEW_STATUS_PATH, async (request, reply) => {
    if (!requireCurator(request, reply)) return reply;
    const filters = queryScope(request);
    if (filters === 'invalid') return sendError(reply, 400, { error: 'review_scope_invalid' });
    const photos = scopePhotos(filters) ?? [];
    const counts = {
      photos: photos.length,
      measured: 0,
      unscanned: 0,
      processed: 0,
      queued: 0,
      faces: 0,
      tilt: 0,
      manual: 0,
    };
    for (const photo of photos) {
      const measured = curation.isMeasured(photo, DETECTOR_VERSION);
      if (measured) counts.measured += 1;
      else if (photo.review?.processed !== true) counts.unscanned += 1;
      const review = photo.review;
      if (!review) continue;
      if (review.processed) counts.processed += 1;
      if (!review.queued) continue;
      counts.queued += 1;
      if (review.flags.includes('faces')) counts.faces += 1;
      if (review.flags.includes('tilt')) counts.tilt += 1;
      if (review.flags.includes('manual')) counts.manual += 1;
    }
    return { scan: scanner.getProgress(), counts } satisfies ReviewStatusResponse;
  });

  // Scan the unprocessed photos in scope that haven't been measured yet.
  app.post(REVIEW_SCAN_PATH, async (request, reply) => {
    if (!requireCurator(request, reply)) return reply;
    const body = ReviewScopeRequestSchema.safeParse(request.body ?? {});
    if (!body.success) return sendError(reply, 400, { error: 'review_scope_invalid' });
    const photos = scopePhotos(body.data.filters);
    if (!photos) return sendError(reply, 409, { error: 'snapshot_unavailable' });
    const todo = photos.filter(
      (photo) => photo.review?.processed !== true && !curation.isMeasured(photo, DETECTOR_VERSION),
    );
    reply.code(202);
    return scanner.start(todo);
  });

  app.delete(REVIEW_SCAN_PATH, async (request, reply) => {
    if (!requireCurator(request, reply)) return reply;
    scanner.stop();
    return scanner.getProgress();
  });

  // The queue in scope, in library order.
  app.get(REVIEW_QUEUE_PATH, async (request, reply) => {
    if (!requireCurator(request, reply)) return reply;
    const filters = queryScope(request);
    if (filters === 'invalid') return sendError(reply, 400, { error: 'review_scope_invalid' });
    const photos = (scopePhotos(filters) ?? []).filter((photo) => photo.review?.queued);
    return { photos: photos.map(toQueryRecord) } satisfies ReviewQueueResponse;
  });

  for (const [route, schema] of [
    ['processed', ReviewProcessedRequestSchema],
    ['flag', ReviewFlagRequestSchema],
  ] as const) {
    app.post(`/api/curation/photos/:photoId/${route}`, async (request, reply) => {
      if (!requireCurator(request, reply)) return reply;
      const params = PhotoParamsSchema.safeParse(request.params);
      const body = schema.safeParse(request.body);
      if (!params.success) return sendError(reply, 404, { error: 'photo_not_found' });
      if (!body.success) return sendError(reply, 400, { error: 'photo_not_found' });
      try {
        if ('processed' in body.data) await curation.setProcessed(params.data.photoId, body.data.processed);
        else await curation.setPhotoFlag(params.data.photoId, 'flagged', body.data.flagged);
      } catch {
        return sendError(reply, 404, { error: 'photo_not_found' });
      }
      const photo = curation.catalogFor('curator')?.byId.get(params.data.photoId);
      if (!photo) return sendError(reply, 404, { error: 'photo_not_found' });
      return { photo: toQueryRecord(photo) };
    });
  }
}

function sendError(reply: FastifyReply, status: number, body: CurationErrorResponse): FastifyReply {
  return reply.code(status).header('Cache-Control', 'no-store').send(body);
}
