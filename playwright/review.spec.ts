import { spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

// Review contract: the curator has a menu of their own (a second round
// button); its Review section scans for faces and tilt only when asked,
// flag mode makes a click on the wall flag a photo, the queue opens in
// the photo view where each photo can be fixed, made private or marked
// processed, and processed photos can be left off the wall.
//
// Runs its own server against a throwaway copy of the wall fixtures,
// reusing the build the main web server already made.

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 5206;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const PIN = '8642';

let server: ChildProcess | null = null;
let libraryRoot = '';
let dataRoot = '';

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.use({ baseURL: BASE_URL });

test.beforeAll(async () => {
  libraryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-wall-review-lib-'));
  dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-wall-review-data-'));
  await fs.cp(path.join(repoRoot, 'fixtures', 'library-wall'), libraryRoot, { recursive: true });
  server = spawn('node', ['dist/server/index.js'], {
    cwd: repoRoot,
    stdio: 'ignore',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PHOTO_WALL_BIND_HOST: '127.0.0.1',
      PHOTO_WALL_PORT: String(PORT),
      PHOTO_WALL_LIBRARY_ROOT: libraryRoot,
      PHOTO_WALL_DATA_ROOT: dataRoot,
      PHOTO_WALL_LOG_LEVEL: 'warn',
      PHOTO_WALL_PREWARM_DERIVATIVES: 'false',
      PHOTO_WALL_CURATOR_PIN: PIN,
      PHOTO_WALL_LIBRARY_WRITES: 'false',
    },
  });
  await expect
    .poll(
      async () => {
        const res = await fetch(`${BASE_URL}/api/library/status`).catch(() => null);
        if (!res?.ok) return 'down';
        return ((await res.json()) as { scanState: string }).scanState;
      },
      { timeout: 60_000 },
    )
    .toBe('ready');
});

test.afterAll(async () => {
  server?.kill();
  await fs.rm(libraryRoot, { recursive: true, force: true });
  await fs.rm(dataRoot, { recursive: true, force: true });
});

test('only the curator gets the curator menu, and the scan waits for its button', async ({ page, browser }) => {
  const guest = await browser.newPage({ baseURL: BASE_URL });
  await guest.goto('/');
  await expect(guest.getByTestId('wall-shell')).toHaveAttribute('data-screen', /ready|nothing-on-display/, {
    timeout: 60_000,
  });
  await expect(guest.getByTestId('curator-menu-trigger')).toHaveCount(0);
  await guest.close();

  await curatorWall(page);
  await openCuratorMenu(page);
  // Nothing has been measured until the curator asks.
  const before = await reviewStatus(page.request);
  expect(before.counts.measured).toBe(0);
  expect(before.scan.startedAt).toBeNull();
  await expect(page.getByTestId('review-scan')).toContainText(`Scan ${before.counts.unscanned} photos`);

  await page.getByTestId('review-scan').click();
  await expect
    .poll(async () => (await reviewStatus(page.request)).scan.running, { timeout: 90_000 })
    .toBe(false);
  const after = await reviewStatus(page.request);
  expect(after.scan.done).toBe(before.counts.unscanned);
  expect(after.counts.unscanned).toBe(0);
  await expect(page.getByTestId('review-scan')).toContainText('All photos scanned');
});

test('flag mode flags photos with a click, and the queue reviews them in the photo view', async ({ page }) => {
  await curatorWall(page);

  // Flag mode: F turns it on; a click flags instead of opening.
  await page.keyboard.press('f');
  await expect(page.getByTestId('flag-mode-badge')).toBeVisible();
  const first = await pickCenteredTile(page);
  const firstId = (await first.getAttribute('data-photo-id'))!;
  await first.click();
  await expect(page.getByTestId('curation-toast')).toContainText('Flagged:');
  await expect(page.getByTestId('focused-photo-modal')).toHaveCount(0);
  await expect.poll(async () => (await queueIds(page.request)).includes(firstId)).toBe(true);
  await page.getByTestId('flag-mode-badge').click();
  await expect(page.getByTestId('flag-mode-badge')).toHaveCount(0);

  // Flag a second photo through the API so the queue has two.
  const other = (await queueCandidates(page.request)).find((id) => id !== firstId)!;
  await page.request.post(`/api/curation/photos/${other}/flag`, { data: { flagged: true } });
  const queue = await queueIds(page.request);
  expect(queue).toHaveLength(2);

  await openCuratorMenu(page);
  await expect(page.getByTestId('review-counts')).toContainText('2 to review');
  await page.getByTestId('review-start').click();
  const modal = page.getByTestId('focused-photo-modal');
  await expect(modal).toBeVisible();
  await expect(modal).toHaveAttribute('data-photo-id', queue[0]!);
  await expect(page.getByTestId('review-position')).toHaveText('1 / 2');
  await expect(page.getByTestId('focused-photo-review')).toContainText('Flagged by you');
  // In the queue every curator button sits in the bar at the bottom, with one next button.
  const bar = page.getByTestId('focused-photo-review');
  await expect(bar.getByTestId('focused-photo-edit')).toBeVisible();
  await expect(bar.getByTestId('review-auto-straighten')).toBeVisible();
  await expect(page.getByTestId('focused-photo-edit')).toHaveCount(1);
  await expect(bar.getByTestId('review-processed')).toHaveCount(0);
  await expect(bar.getByTestId('review-done-next')).toHaveText('Processed · next ›');

  // D: mark processed and step on.
  await page.keyboard.press('d');
  await expect(modal).toHaveAttribute('data-photo-id', queue[1]!);
  await expect(page.getByTestId('review-position')).toHaveText('2 / 2');
  expect((await photo(page.request, queue[0]!)).review).toMatchObject({ processed: true, queued: false });

  // Dealing with a photo marks it processed but stays on it.
  await bar.getByTestId('focused-photo-private').click();
  await expect(bar.getByTestId('review-processed-mark')).toBeVisible();
  await expect(modal).toHaveAttribute('data-photo-id', queue[1]!);
  await expect(bar.getByTestId('review-done-next')).toHaveText('Finish');
  expect((await photo(page.request, queue[1]!)).review).toMatchObject({ processed: true });

  // The last one: Finish ends the review.
  await page.getByTestId('review-done-next').click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByTestId('curation-toast')).toContainText('Review done: 2 photos');
  expect(await queueIds(page.request)).toEqual([]);
});

test('in the queue, next by button, key or swipe marks the photo processed; going back doesn\'t', async ({ page }) => {
  await curatorWall(page);
  for (const id of (await queueCandidates(page.request)).slice(0, 4)) {
    await page.request.post(`/api/curation/photos/${id}/flag`, { data: { flagged: true } });
  }
  const queue = await queueIds(page.request);
  expect(queue).toHaveLength(4);
  const processed = async (id: string) => (await photo(page.request, id)).review?.processed === true;

  await openCuratorMenu(page);
  await page.getByTestId('review-start').click();
  const modal = page.getByTestId('focused-photo-modal');
  await expect(modal).toHaveAttribute('data-photo-id', queue[0]!);

  // The photo view's next button.
  await page.getByTestId('focused-photo-next').click();
  await expect(modal).toHaveAttribute('data-photo-id', queue[1]!);
  await expect(page.getByTestId('review-position')).toHaveText('2 / 4');
  await expect.poll(() => processed(queue[0]!)).toBe(true);

  // The arrow key.
  await page.keyboard.press('ArrowRight');
  await expect(modal).toHaveAttribute('data-photo-id', queue[2]!);
  await expect.poll(() => processed(queue[1]!)).toBe(true);

  // A sideways trackpad swipe.
  await trackpadPush(page);
  await expect(modal).toHaveAttribute('data-photo-id', queue[3]!);
  await expect.poll(() => processed(queue[2]!)).toBe(true);

  // Back doesn't mark the photo left, and the one returned to shows processed.
  await page.keyboard.press('ArrowLeft');
  await expect(modal).toHaveAttribute('data-photo-id', queue[2]!);
  await expect(page.getByTestId('review-processed-mark')).toBeVisible();
  expect(await processed(queue[3]!)).toBe(false);

  // Next on the last photo marks it and ends the review.
  await page.keyboard.press('ArrowRight');
  await expect(modal).toHaveAttribute('data-photo-id', queue[3]!);
  await page.getByTestId('focused-photo-next').click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByTestId('curation-toast')).toContainText('Review done: 4 photos');
  await expect.poll(() => processed(queue[3]!)).toBe(true);
  expect(await queueIds(page.request)).toEqual([]);
});

/** A quick two-finger sideways push on the trackpad, fingers moving left. */
async function trackpadPush(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    for (const deltaX of [20, 40, 60, 60, 40, 20, 10, 5]) {
      document
        .querySelector('[data-testid="focused-photo-image"]')!
        .dispatchEvent(new WheelEvent('wheel', { deltaX, bubbles: true, cancelable: true }));
      await frame();
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
}

test('processed photos can be left off the curator\'s wall', async ({ page }) => {
  await curatorWall(page);
  const processed = (await allPhotos(page.request)).filter((p) => p.review?.processed).map((p) => p.id);
  expect(processed.length).toBeGreaterThan(0);

  await openCuratorMenu(page);
  const filtered = wallPhotosResponse(page, true);
  await page.getByTestId('review-hide-processed').check();
  const shown = await filtered;
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.filter((id) => processed.includes(id))).toEqual([]);

  // Remembered on this browser.
  const again = wallPhotosResponse(page, true);
  await page.reload();
  expect((await again).filter((id) => processed.includes(id))).toEqual([]);

  await expect(page.getByTestId('wall-shell')).toHaveAttribute('data-screen', 'ready', { timeout: 60_000 });
  await openCuratorMenu(page);
  const everything = wallPhotosResponse(page, false);
  await page.getByTestId('review-hide-processed').uncheck();
  expect(await everything).toEqual(expect.arrayContaining(processed));
});

/** The photo ids in the wall's next photo request, with or without `unprocessed`. */
async function wallPhotosResponse(page: Page, unprocessed: boolean): Promise<string[]> {
  const res = await page.waitForResponse(
    (r) =>
      r.url().includes('/api/photos?') &&
      new URL(r.url()).searchParams.has('unprocessed') === unprocessed &&
      r.request().method() === 'GET',
  );
  return ((await res.json()) as { photos: { id: string }[] }).photos.map((p) => p.id);
}

interface ReviewPhoto {
  id: string;
  review?: { processed: boolean; queued: boolean; flags: string[] };
}

async function curatorWall(page: Page): Promise<void> {
  await page.request.post('/api/curation/session', { data: { pin: PIN } });
  await page.request.put('/api/curation/albums/display', { data: { folder: '', onDisplay: true } });
  await page.goto('/');
  await expect(page.getByTestId('wall-shell')).toHaveAttribute('data-screen', 'ready', { timeout: 60_000 });
  await expect(page.getByTestId('curator-menu-trigger')).toBeVisible();
}

async function openCuratorMenu(page: Page): Promise<void> {
  await page.getByTestId('curator-menu-trigger').click();
  await expect(page.getByTestId('curator-menu-panel')).toBeVisible();
}

async function reviewStatus(api: APIRequestContext) {
  const res = await api.get('/api/curation/review');
  expect(res.ok()).toBe(true);
  return (await res.json()) as {
    scan: { running: boolean; done: number; startedAt: string | null };
    counts: { measured: number; unscanned: number; queued: number };
  };
}

async function queueIds(api: APIRequestContext): Promise<string[]> {
  const res = await api.get('/api/curation/review/queue');
  return ((await res.json()) as { photos: { id: string }[] }).photos.map((p) => p.id);
}

/** Photos not processed and not queued yet. */
async function queueCandidates(api: APIRequestContext): Promise<string[]> {
  return (await allPhotos(api)).filter((p) => !p.review).map((p) => p.id);
}

async function allPhotos(api: APIRequestContext): Promise<ReviewPhoto[]> {
  const res = await api.get('/api/photos?limit=5000');
  return ((await res.json()) as { photos: ReviewPhoto[] }).photos;
}

async function photo(api: APIRequestContext, id: string): Promise<ReviewPhoto> {
  return (await allPhotos(api)).find((p) => p.id === id)!;
}

async function pickCenteredTile(page: Page): Promise<Locator> {
  const tiles = page.getByTestId('wall-photo-tile');
  await expect(tiles.first()).toBeVisible();
  const index = await tiles.evaluateAll((nodes) => {
    let best = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    nodes.forEach((node, i) => {
      const rect = (node as HTMLElement).getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      const dx = rect.left + rect.width / 2 - window.innerWidth / 2;
      const dy = rect.top + rect.height / 2 - window.innerHeight / 2;
      const score = dx * dx + dy * dy;
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    });
    return best;
  });
  return tiles.nth(index);
}
