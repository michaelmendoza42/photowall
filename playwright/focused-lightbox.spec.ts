import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

test.describe('focused-photo lightbox flow', () => {
  test.describe.configure({ timeout: 60_000 });
  let consoleErrors: string[];

  test.beforeEach(async ({ page }) => {
    consoleErrors = [];

    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });
    page.on('pageerror', (error) => {
      consoleErrors.push(error.message);
    });

    await openReadyWall(page);
  });

  test.afterEach(async () => {
    expect(consoleErrors).toEqual([]);
  });

  test('opens the focused-photo lightbox, closes explicitly, and returns to the same wall context', async ({
    page,
  }, testInfo: TestInfo) => {
    const shell = page.getByTestId('wall-shell');
    const wall = page.getByTestId('wall-canvas');

    await zoomWall(page, wall);

    const tile = await pickCenteredTile(page);
    const photoId = await requiredAttr(tile, 'data-photo-id');
    const cameraXBefore = await requiredAttr(wall, 'data-camera-x');
    const cameraYBefore = await requiredAttr(wall, 'data-camera-y');
    const zoomBefore = await requiredAttr(wall, 'data-zoom');

    await tile.click();

    const modal = page.getByTestId('focused-photo-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toHaveAttribute('data-photo-id', photoId);
    await expect(modal).toHaveAttribute('data-focused-view-kind', 'lightbox');
    await expect(page.getByTestId('focused-photo-image')).toHaveAttribute(
      'src',
      new RegExp(`${encodeURIComponent(photoId)}\\?variant=modal`),
    );

    const screenshotPath = testInfo.outputPath('focused-lightbox-open.png');
    await page.screenshot({ path: screenshotPath, fullPage: false });
    await testInfo.attach('focused-lightbox-open', {
      path: screenshotPath,
      contentType: 'image/png',
    });

    await page.getByTestId('focused-photo-close').click();
    await expect(modal).toHaveCount(0);
    await expect(shell).toHaveAttribute('data-modal-open', 'false');
    await expect(wall).toHaveAttribute('data-camera-x', cameraXBefore);
    await expect(wall).toHaveAttribute('data-camera-y', cameraYBefore);
    await expect(wall).toHaveAttribute('data-zoom', zoomBefore);

    const cameraYAfterClose = await requiredAttr(wall, 'data-camera-y');
    await page.mouse.wheel(0, 180);
    await expect
      .poll(async () => requiredAttr(wall, 'data-camera-y'))
      .not.toBe(cameraYAfterClose);
  });

  test('next and previous step to adjacent photos and center the wall on each', async ({
    page,
  }) => {
    const shell = page.getByTestId('wall-shell');
    const wall = page.getByTestId('wall-canvas');
    const modal = page.getByTestId('focused-photo-modal');

    await zoomWall(page, wall);
    const tile = await pickCenteredTile(page);
    const startId = await requiredAttr(tile, 'data-photo-id');
    await tile.click();
    await expect(modal).toHaveAttribute('data-photo-id', startId);

    // Press next and watch the wall: it glides there over several frames
    // rather than jumping.
    const cameraPath = await page.evaluate(async () => {
      const wallEl = document.querySelector<HTMLElement>('[data-testid="wall-canvas"]')!;
      const position = () => `${wallEl.dataset['cameraX']},${wallEl.dataset['cameraY']}`;
      const start = position();
      document.querySelector<HTMLElement>('[data-testid="focused-photo-next"]')!.click();
      const samples: string[] = [];
      for (let i = 0; i < 40; i += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        samples.push(position());
      }
      return { start, samples };
    });
    await expect(modal).not.toHaveAttribute('data-photo-id', startId);
    const nextId = await requiredAttr(modal, 'data-photo-id');
    const end = cameraPath.samples.at(-1);
    const inBetween = cameraPath.samples.filter((p) => p !== cameraPath.start && p !== end);
    expect(end).not.toBe(cameraPath.start);
    expect(inBetween.length).toBeGreaterThan(0);
    await expect(page.getByTestId('focused-photo-image')).toHaveAttribute(
      'src',
      new RegExp(`${encodeURIComponent(nextId)}\\?variant=modal`),
    );
    await expect.poll(() => distanceFromViewportCenter(page, nextId)).toBeLessThan(3);

    await page.getByTestId('focused-photo-previous').click();
    await expect(modal).toHaveAttribute('data-photo-id', startId);
    await expect.poll(() => distanceFromViewportCenter(page, startId)).toBeLessThan(3);

    // Arrow keys step too, and keep reaching new photos rather than
    // circling a small group. (That the order is one cycle through every
    // photo is covered by the focusNavigation unit tests.)
    const visited = [startId];
    for (let step = 0; step < 30; step += 1) {
      const before = await requiredAttr(modal, 'data-photo-id');
      await page.keyboard.press('ArrowRight');
      await expect(modal).not.toHaveAttribute('data-photo-id', before);
      const current = await requiredAttr(modal, 'data-photo-id');
      expect(visited).not.toContain(current);
      visited.push(current);
    }
    await page.keyboard.press('ArrowLeft');
    await expect(modal).toHaveAttribute('data-photo-id', visited.at(-2)!);

    const lastId = await requiredAttr(modal, 'data-photo-id');
    await page.getByTestId('focused-photo-close').click();
    await expect(shell).toHaveAttribute('data-modal-open', 'false');
    await expect.poll(() => distanceFromViewportCenter(page, lastId)).toBeLessThan(3);
  });

  test('the photo menu shows the photo details: a loose album name, never a folder path or location', async ({
    page,
  }) => {
    const wall = page.getByTestId('wall-canvas');
    await zoomWall(page, wall);
    const tile = await pickCenteredTile(page);
    const photoId = await requiredAttr(tile, 'data-photo-id');
    await tile.click();
    await expect(page.getByTestId('focused-photo-modal')).toBeVisible();

    // Closed at first, behind one button at the bottom right.
    const button = page.getByTestId('focused-photo-menu');
    const menu = page.getByTestId('photo-menu');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toHaveCount(0);
    const box = (await button.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(box.x + box.width).toBeGreaterThan(viewport.width - 60);
    expect(box.y + box.height).toBeGreaterThan(viewport.height - 60);
    await button.click();
    const panel = page.getByTestId('photo-info-panel');
    await expect(panel).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    // A guest gets details and no curator buttons.
    await expect(page.getByTestId('photo-menu-actions')).toHaveCount(0);

    const listed = (await (await page.request.get('/api/photos?limit=5000')).json()) as {
      photos: { id: string; directoryPath: string }[];
    };
    const folder = listed.photos.find((p) => p.id === photoId)!.directoryPath;
    await expect(page.getByTestId('photo-info-album')).toHaveText(
      `Album${folder.split('/').join(' - ')}`,
    );
    await expect(page.getByTestId('photo-info-size')).toContainText(' × ');
    await expect(panel).not.toContainText(folder);
    await expect(page.getByTestId('photo-info-location')).toHaveCount(0);

    // I toggles it too; it stays open while stepping to the next photo.
    await page.keyboard.press('i');
    await expect(panel).toHaveCount(0);
    await page.keyboard.press('I');
    await expect(panel).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('focused-photo-modal')).not.toHaveAttribute('data-photo-id', photoId);
    await expect(page.getByTestId('photo-info-panel')).toBeVisible();

    // Escape and a tap beside the photo dismiss the menu, not the photo.
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(page.getByTestId('focused-photo-modal')).toBeVisible();
    await button.click();
    await expect(menu).toBeVisible();
    await page.getByTestId('focused-photo-backdrop').click({ position: { x: 5, y: 5 } });
    await expect(menu).toHaveCount(0);
    await expect(page.getByTestId('focused-photo-modal')).toBeVisible();
  });
});

test('clicking outside the focused photo closes it, clicking the photo does not', async ({
  page,
}) => {
  const shell = page.getByTestId('wall-shell');
  const modal = page.getByTestId('focused-photo-modal');
  await openReadyWall(page);
  const tile = await pickCenteredTile(page);
  await tile.click();
  await expect(modal).toBeVisible();

  const box = (await page.getByTestId('focused-photo-image').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(300);
  await expect(shell).toHaveAttribute('data-modal-open', 'true');

  const viewport = page.viewportSize()!;
  const right = viewport.width - (box.x + box.width);
  const outside =
    right > 12
      ? { x: box.x + box.width + right / 2, y: viewport.height * 0.85 }
      : { x: viewport.width / 2, y: (box.y + box.height + viewport.height) / 2 };
  await page.mouse.click(outside.x, outside.y);
  await expect(shell).toHaveAttribute('data-modal-open', 'false');
});

test('a sideways trackpad swipe steps once per swipe; zoomed in, it pans instead', async ({
  page,
}) => {
  const modal = page.getByTestId('focused-photo-modal');
  await openReadyWall(page);
  await (await pickCenteredTile(page)).click();
  await expect(modal).toBeVisible();
  const box = (await page.getByTestId('focused-photo-image').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  // Fingers moving left (positive deltaX) step to the next photo, once,
  // even with a long momentum tail.
  const first = await requiredAttr(modal, 'data-photo-id');
  const seen = new Set<string>([first]);
  await trackpadSwipe(page, 1, (id) => seen.add(id));
  const second = await requiredAttr(modal, 'data-photo-id');
  expect(second).not.toBe(first);
  // Only one step for the whole swipe, tail included.
  expect([...seen]).toEqual([first, second]);

  // A new swipe while the last one's tail still runs steps right away
  // (fingers landing on the trackpad stop the tail), again only once.
  const quick = new Set<string>([second]);
  await trackpadSwipe(page, 1, (id) => quick.add(id), { tailFrames: 20, settle: false });
  await trackpadSwipe(page, 1, (id) => quick.add(id), { pauseMs: 80 });
  const fourth = await requiredAttr(modal, 'data-photo-id');
  expect(quick.size).toBe(3);
  expect([...quick].at(-1)).toBe(fourth);

  // Swiping the other way steps back, also mid-tail.
  await trackpadSwipe(page, -1, undefined, { tailFrames: 20, settle: false });
  await trackpadSwipe(page, -1, undefined, { pauseMs: 80 });
  await expect(modal).toHaveAttribute('data-photo-id', second);

  // Vertical scrolling never steps.
  for (let i = 0; i < 12; i += 1) await page.mouse.wheel(0, 30);
  await page.waitForTimeout(400);
  await expect(modal).toHaveAttribute('data-photo-id', second);

  // Zoomed in, a sideways swipe pans the photo and stays on it.
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  const frame = page.getByTestId('focused-photo-frame');
  await expect.poll(async () => Number(await frame.getAttribute('data-zoom'))).toBeGreaterThan(1);
  for (let i = 0; i < 12; i += 1) await page.mouse.wheel(30, 0);
  await page.waitForTimeout(400);
  await expect(modal).toHaveAttribute('data-photo-id', second);
});

test('a reload comes back to the same spot on the wall and the open photo', async ({
  page,
}) => {
  const shell = page.getByTestId('wall-shell');
  const wall = page.getByTestId('wall-canvas');
  const modal = page.getByTestId('focused-photo-modal');
  await openReadyWall(page);
  await zoomWall(page, wall);
  const zoom = Number(await requiredAttr(wall, 'data-zoom'));

  // Step a few photos away from where the wall opened, then reload.
  await (await pickCenteredTile(page)).click();
  for (let i = 0; i < 4; i += 1) {
    const before = await requiredAttr(modal, 'data-photo-id');
    await page.keyboard.press('ArrowRight');
    await expect(modal).not.toHaveAttribute('data-photo-id', before);
  }
  const openId = await requiredAttr(modal, 'data-photo-id');
  await expect.poll(() => distanceFromViewportCenter(page, openId)).toBeLessThan(3);
  await page.reload();
  await expect(shell).toHaveAttribute('data-screen', 'ready', { timeout: 60_000 });
  await expect(modal).toHaveAttribute('data-photo-id', openId);
  await expect.poll(() => distanceFromViewportCenter(page, openId)).toBeLessThan(3);
  expect(Number(await requiredAttr(wall, 'data-zoom'))).toBeCloseTo(zoom, 2);

  // With the photo closed, a reload keeps the wall spot and leaves it closed.
  // The cursor rests on the menu button so no hovered photo slides the wall.
  await page.getByTestId('focused-photo-close').click();
  await expect(shell).toHaveAttribute('data-modal-open', 'false');
  await page.getByTestId('controls-trigger').hover();
  await page.reload();
  await expect(shell).toHaveAttribute('data-screen', 'ready', { timeout: 60_000 });
  await expect.poll(() => distanceFromViewportCenter(page, openId)).toBeLessThan(3);
  await page.waitForTimeout(300);
  await expect(shell).toHaveAttribute('data-modal-open', 'false');
  // The drawn photos come back at the restored zoom too, not just the
  // hover and click targets (they once stayed at the default zoom).
  await expect
    .poll(async () => Number(await page.getByTestId('wall-pixi-surface').getAttribute('data-viewport-scale')))
    .toBeCloseTo(zoom, 2);
});

/**
 * A two-finger sideways trackpad swipe: a quick push, then a momentum
 * tail of decaying events at frame rate for about a second and a half.
 * `direction` 1 is fingers moving left. Reports each photo shown.
 * `tailFrames` cuts the tail short, `settle: false` skips waiting for the
 * wheel to go quiet, and `pauseMs` waits before the push (fingers landing
 * on the trackpad), so a swipe can land inside the last one's tail.
 */
async function trackpadSwipe(
  page: Page,
  direction: 1 | -1,
  onPhoto?: (photoId: string) => void,
  {
    tailFrames = 90,
    settle = true,
    pauseMs = 0,
  }: { tailFrames?: number; settle?: boolean; pauseMs?: number } = {},
): Promise<void> {
  const seen = await page.evaluate(async ({ sign, tailFrames, settle, pauseMs }) => {
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    const deltas = [
      ...[20, 40, 60, 60],
      ...Array.from({ length: tailFrames }, (_, i) => Math.max(1, Math.round(60 * 0.95 ** i))),
    ];
    const ids: string[] = [];
    const record = () => {
      const id = document
        .querySelector('[data-testid="focused-photo-modal"]')
        ?.getAttribute('data-photo-id');
      if (id) ids.push(id);
    };
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    for (const delta of deltas) {
      // Re-query each frame: the photo's element may be replaced on a step.
      const target = document.querySelector('[data-testid="focused-photo-image"]')!;
      target.dispatchEvent(
        new WheelEvent('wheel', { deltaX: sign * delta, bubbles: true, cancelable: true }),
      );
      record();
      await frame();
    }
    if (settle) await new Promise((resolve) => setTimeout(resolve, 400));
    record();
    return ids;
  }, { sign: direction, tailFrames, settle, pauseMs });
  seen.forEach((id) => onPhoto?.(id));
}

/** Pixels between the viewport center and the nearest copy of the photo's tile center. */
async function distanceFromViewportCenter(page: Page, photoId: string): Promise<number> {
  return page.evaluate((id) => {
    const nodes = document.querySelectorAll<HTMLElement>(
      `[data-testid="wall-photo-tile"][data-photo-id="${CSS.escape(id)}"]`,
    );
    let best = Number.POSITIVE_INFINITY;
    nodes.forEach((node) => {
      const rect = node.getBoundingClientRect();
      const dx = rect.left + rect.width / 2 - window.innerWidth / 2;
      const dy = rect.top + rect.height / 2 - window.innerHeight / 2;
      best = Math.min(best, Math.hypot(dx, dy));
    });
    return best;
  }, photoId);
}

async function openReadyWall(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByTestId('wall-shell')).toHaveAttribute('data-screen', 'ready', {
    timeout: 60_000,
  });
  await expect(page.getByTestId('wall-photo-tile').first()).toBeVisible();
}

async function zoomWall(page: Page, wall: Locator): Promise<void> {
  const zoomBefore = await requiredAttr(wall, 'data-zoom');
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -220);
  await page.keyboard.up('Control');
  await expect.poll(async () => requiredAttr(wall, 'data-zoom')).not.toBe(zoomBefore);
}

async function pickCenteredTile(page: Page): Promise<Locator> {
  const tiles = page.getByTestId('wall-photo-tile');
  const index = await tiles.evaluateAll((nodes) => {
    const viewportCenterX = window.innerWidth / 2;
    const viewportCenterY = window.innerHeight / 2;
    let bestIndex = 0;
    let bestScore = Number.POSITIVE_INFINITY;

    nodes.forEach((node, index) => {
      if (!(node instanceof HTMLElement)) return;
      const rect = node.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;

      const visibleWidth =
        Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0);
      const visibleHeight =
        Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
      if (visibleWidth < rect.width * 0.6 || visibleHeight < rect.height * 0.6) {
        return;
      }

      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const dx = centerX - viewportCenterX;
      const dy = centerY - viewportCenterY;
      const score = dx * dx + dy * dy;

      if (score < bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    });

    return bestIndex;
  });

  return tiles.nth(index);
}

async function requiredAttr(locator: Locator, name: string): Promise<string> {
  const value = await locator.getAttribute(name);
  if (!value) {
    throw new Error(`Expected ${name} on ${locator.toString()}`);
  }
  return value;
}
