import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CURATION_ALBUM_DISPLAY_PATH,
  CURATION_SESSION_PATH,
  curationPhotoStarPath,
} from '../../../shared/api/curation.js';
import { NEUTRAL_EDIT, curationPhotoEditPath } from '../../../shared/api/edits.js';
import { PHOTOS_QUERY_PATH, type PhotosQuerySuccessResponse } from '../../../shared/api/photos.js';
import {
  REVIEW_QUEUE_PATH,
  REVIEW_SCAN_PATH,
  REVIEW_STATUS_PATH,
  reviewFlagPath,
  reviewProcessedPath,
  type ReviewQueueResponse,
  type ReviewStatusResponse,
} from '../../../shared/api/review.js';
import { CurationService } from '../../curation/service.js';
import { ShareService } from '../../curation/shares.js';
import { DerivativeService } from '../../media/derivative-service.js';
import { registerCurationRoutes } from '../../routes/curation.js';
import { registerPhotoRoutes } from '../../routes/photos.js';
import { registerReviewRoutes } from '../../routes/review.js';
import { LibraryService } from '../../snapshots/library-service.js';
import { ReviewScanner } from '../scanner.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const smokeRoot = path.resolve(here, '..', '..', '..', '..', 'fixtures', 'library-smoke');
const PIN = '2468';
const WEDDING = '2024/wedding-anna';

let libraryRoot: string;
let dataRoot: string;
let app: FastifyInstance;
let cookie: string;

beforeEach(async () => {
  libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-wall-review-lib-'));
  dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-wall-review-data-'));
  await fs.cp(smokeRoot, libraryRoot, { recursive: true });
  const library = new LibraryService({ libraryRoot, dataRoot });
  await library.initialize();
  await library.rescan();
  const curation = new CurationService({
    library,
    curationRoot: path.join(dataRoot, 'curation'),
    curatorPin: PIN,
    libraryWrites: false,
  });
  await curation.initialize();
  const derivatives = new DerivativeService({ cacheRoot: library.getCacheDir() });
  app = Fastify({ logger: false });
  await registerCurationRoutes(app, { curation, library, shares: new ShareService(curation.getPaths().sharesDir) });
  await registerPhotoRoutes(app, { library, curation });
  await registerReviewRoutes(app, {
    curation,
    scanner: new ReviewScanner({ library, curation, derivatives, workers: 1 }),
  });
  const login = await app.inject({ method: 'POST', url: CURATION_SESSION_PATH, payload: { pin: PIN } });
  cookie = String(login.headers['set-cookie']).split(';')[0]!;
  await app.inject({
    method: 'PUT',
    url: CURATION_ALBUM_DISPLAY_PATH,
    payload: { folder: '', onDisplay: true },
    headers: { cookie },
  });
});

afterEach(async () => {
  await app?.close();
  await fs.rm(libraryRoot, { recursive: true, force: true });
  await fs.rm(dataRoot, { recursive: true, force: true });
});

async function photos(query: string, withCookie: string | null = cookie): Promise<PhotosQuerySuccessResponse> {
  const res = await app.inject({
    method: 'GET',
    url: `${PHOTOS_QUERY_PATH}?${query}`,
    headers: withCookie ? { cookie: withCookie } : {},
  });
  return res.json() as PhotosQuerySuccessResponse;
}

const post = (url: string, payload: object, withCookie: string | null = cookie) =>
  app.inject({ method: 'POST', url, payload, headers: withCookie ? { cookie: withCookie } : {} });

async function status(): Promise<ReviewStatusResponse> {
  return (await app.inject({ method: 'GET', url: REVIEW_STATUS_PATH, headers: { cookie } })).json();
}

async function queue(): Promise<string[]> {
  const res = await app.inject({ method: 'GET', url: REVIEW_QUEUE_PATH, headers: { cookie } });
  return (res.json() as ReviewQueueResponse).photos.map((p) => p.id);
}

describe('review', () => {
  it('queues hand-flagged photos until they are marked processed', async () => {
    const [first, second] = (await photos(`folder=${WEDDING}`)).photos;
    expect((await post(reviewFlagPath(first!.id), { flagged: true }, null)).statusCode).toBe(403);
    const flagged = await post(reviewFlagPath(first!.id), { flagged: true });
    expect(flagged.json()).toMatchObject({ photo: { review: { flags: ['manual'], queued: true } } });
    await post(reviewFlagPath(second!.id), { flagged: true });
    expect(await queue()).toEqual([first!.id, second!.id]);

    // Marking it processed clears the hand flag and takes it out of the queue.
    const done = await post(reviewProcessedPath(first!.id), { processed: true });
    expect(done.json()).toMatchObject({ photo: { review: { processed: true, flags: [], queued: false } } });
    expect(await queue()).toEqual([second!.id]);
    expect((await status()).counts).toMatchObject({ processed: 1, queued: 1, manual: 1 });
  });

  it('counts edited and starred photos as processed, and can leave processed photos off the wall', async () => {
    const wall = (await photos(`folder=${WEDDING}`)).photos;
    const [edited, starred, untouched] = wall;
    await app.inject({
      method: 'PUT',
      url: curationPhotoEditPath(edited!.id),
      payload: { edit: { ...NEUTRAL_EDIT, exposure: 0.5 } },
      headers: { cookie },
    });
    await post(curationPhotoStarPath(starred!.id), { starred: true });

    const mine = await photos(`folder=${WEDDING}`);
    expect(mine.photos.find((p) => p.id === edited!.id)?.review).toMatchObject({ processed: true });
    expect(mine.photos.find((p) => p.id === starred!.id)?.review).toMatchObject({ processed: true });
    expect(mine.photos.find((p) => p.id === untouched!.id)?.review).toBeUndefined();

    // The curator can leave processed photos out; guests never get review state or the filter.
    expect((await photos(`folder=${WEDDING}&unprocessed=1`)).photos.map((p) => p.id)).toEqual([untouched!.id]);
    const guest = await photos(`folder=${WEDDING}&unprocessed=1`, null);
    expect(guest.photos).toHaveLength(wall.length);
    expect(guest.photos.every((p) => p.review === undefined)).toBe(true);
  });

  it('measures photos only when the curator starts a scan, and only once', async () => {
    expect((await status()).counts).toMatchObject({ photos: 5, measured: 0, unscanned: 5 });
    const started = await app.inject({ method: 'POST', url: REVIEW_SCAN_PATH, payload: {}, headers: { cookie } });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ running: true, total: 5 });
    let current = await status();
    for (let i = 0; i < 300 && current.scan.running; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      current = await status();
    }
    expect(current.scan).toMatchObject({ running: false, done: 5, failed: 0, error: null });
    expect(current.counts).toMatchObject({ photos: 5, measured: 5, unscanned: 0 });

    // Nothing left to measure: the next scan has nothing to do.
    const again = await app.inject({ method: 'POST', url: REVIEW_SCAN_PATH, payload: {}, headers: { cookie } });
    expect(again.json()).toMatchObject({ total: 0 });
  }, 60_000);

  it('scans only the photos in scope', async () => {
    const filters = { years: [], folders: [WEDDING], excludeFolders: [] };
    const started = await app.inject({ method: 'POST', url: REVIEW_SCAN_PATH, payload: { filters }, headers: { cookie } });
    expect(started.json()).toMatchObject({ total: 3 });
    await app.inject({ method: 'DELETE', url: REVIEW_SCAN_PATH, headers: { cookie } });
  });
});
