import { expect, test, type Page } from '@playwright/test';

test('supports two-finger pinch zoom and touch zoom controls', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'touch zoom controls are intentionally mobile-only');
  await page.goto('/');
  const wall = page.getByTestId('wall-canvas');
  await expect(wall).toHaveAttribute('data-zoom', '0.60', { timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Zoom in' })).toBeVisible();

  await page.getByRole('button', { name: 'Zoom in' }).evaluate((button) => (button as HTMLElement).click());
  await expect.poll(() => wall.getAttribute('data-zoom')).not.toBe('0.60');
  const afterButton = Number.parseFloat((await wall.getAttribute('data-zoom'))!);

  await wall.evaluate((element) => {
    const touch = (identifier: number, x: number, y: number) =>
      new Touch({ identifier, target: element, clientX: x, clientY: y });
    element.dispatchEvent(new TouchEvent('touchmove', {
      touches: [touch(1, 40, 120), touch(2, 140, 120)], bubbles: true, cancelable: true,
    }));
    element.dispatchEvent(new TouchEvent('touchmove', {
      touches: [touch(1, 40, 120), touch(2, 260, 120)], bubbles: true, cancelable: true,
    }));
  });

  await expect.poll(async () => Number.parseFloat((await wall.getAttribute('data-zoom'))!)).toBeGreaterThan(afterButton);
});

/**
 * An exposed tile point (not under the debug overlay or controls) nearest the
 * screen center, away from the top-left so a corner pivot would visibly drift.
 */
async function exposedTilePointNearCenter(page: Page): Promise<{ x: number; y: number }> {
  const point = await page.evaluate(() => {
    let best: { x: number; y: number; score: number } | null = null;
    for (let x = 80; x < window.innerWidth - 20; x += 10) {
      for (let y = 80; y < window.innerHeight - 20; y += 10) {
        const top = document.elementFromPoint(x, y);
        if (!(top instanceof HTMLElement) || top.dataset['testid'] !== 'wall-photo-tile') continue;
        const score = (x - innerWidth / 2) ** 2 + (y - innerHeight / 2) ** 2;
        if (!best || score < best.score) best = { x, y, score };
      }
    }
    return best;
  });
  if (!point) throw new Error('No exposed wall photo tile');
  return { x: point.x, y: point.y };
}

/** Which photo is under a screen point, and where inside it (0–1 fractions). */
async function photoPointAt(page: Page, x: number, y: number) {
  return page.evaluate(([px, py]) => {
    const tile = document
      .elementsFromPoint(px, py)
      .find((node) => node instanceof HTMLElement && node.dataset['testid'] === 'wall-photo-tile');
    if (!(tile instanceof HTMLElement)) return null;
    const rect = tile.getBoundingClientRect();
    return {
      photoId: tile.dataset['photoId'],
      fx: (px - rect.left) / rect.width,
      fy: (py - rect.top) / rect.height,
    };
  }, [x, y] as const);
}

test('two-finger pinch zooms around the pinch point, not the screen corner', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'touch pinch is mobile-only');
  await page.goto('/');
  const wall = page.getByTestId('wall-canvas');
  await expect(wall).toHaveAttribute('data-zoom', '0.60', { timeout: 60_000 });
  await expect(page.getByTestId('wall-photo-tile').first()).toBeVisible();

  const mid = await exposedTilePointNearCenter(page);
  const before = await photoPointAt(page, mid.x, mid.y);
  expect(before).not.toBeNull();

  await wall.evaluate((element, center) => {
    const touch = (identifier: number, x: number, y: number) =>
      new Touch({ identifier, target: element, clientX: x, clientY: y });
    for (const half of [40, 70, 100]) {
      element.dispatchEvent(new TouchEvent('touchmove', {
        touches: [touch(1, center.x - half, center.y), touch(2, center.x + half, center.y)],
        bubbles: true,
        cancelable: true,
      }));
    }
    element.dispatchEvent(new TouchEvent('touchend', { touches: [], bubbles: true }));
  }, mid);

  await expect.poll(async () => Number.parseFloat((await wall.getAttribute('data-zoom'))!)).toBeGreaterThan(0.9);
  await expect.poll(() => photoPointAt(page, mid.x, mid.y)).toMatchObject({ photoId: before!.photoId });
  const after = await photoPointAt(page, mid.x, mid.y);
  expect(Math.abs(after!.fx - before!.fx)).toBeLessThan(0.05);
  expect(Math.abs(after!.fy - before!.fy)).toBeLessThan(0.05);
});

test('ctrl/⌘ wheel (trackpad pinch) zooms around the cursor', async ({ page, isMobile }) => {
  test.skip(isMobile, 'trackpad pinch is desktop-only');
  await page.goto('/');
  const wall = page.getByTestId('wall-canvas');
  await expect(wall).toHaveAttribute('data-zoom', '0.60', { timeout: 60_000 });
  await expect(page.getByTestId('wall-photo-tile').first()).toBeVisible();

  const cursor = await exposedTilePointNearCenter(page);
  const before = await photoPointAt(page, cursor.x, cursor.y);
  expect(before).not.toBeNull();

  await page.mouse.move(cursor.x, cursor.y);
  await page.keyboard.down('Control');
  for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, -8);
  await page.keyboard.up('Control');

  await expect.poll(async () => Number.parseFloat((await wall.getAttribute('data-zoom'))!)).toBeGreaterThan(0.9);
  await expect.poll(() => photoPointAt(page, cursor.x, cursor.y)).toMatchObject({ photoId: before!.photoId });
  const after = await photoPointAt(page, cursor.x, cursor.y);
  expect(Math.abs(after!.fx - before!.fx)).toBeLessThan(0.05);
  expect(Math.abs(after!.fy - before!.fy)).toBeLessThan(0.05);
});

test('zoom steps faster than the wall redraws keep the cursor\'s photo put, even at the zoom limit', async ({ page, isMobile }) => {
  test.skip(isMobile, 'trackpad pinch is desktop-only');
  await page.goto('/');
  const wall = page.getByTestId('wall-canvas');
  await expect(wall).toHaveAttribute('data-zoom', '0.60', { timeout: 60_000 });
  await expect(page.getByTestId('wall-photo-tile').first()).toBeVisible();

  const cursor = await exposedTilePointNearCenter(page);
  const before = await photoPointAt(page, cursor.x, cursor.y);
  expect(before).not.toBeNull();
  await page.mouse.move(cursor.x, cursor.y);
  // A slow CPU, so the wall redraws slower than the events come, as a big
  // wall does on a real machine.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 12 });

  // A real trackpad pinch: ⌘-wheel events every few milliseconds, past
  // the zoom limit, without waiting for the wall to redraw (Michael,
  // 2026-11-22: the zoom point jumped in Chrome; a redraw landing after a
  // newer step put an older zoom back, so the next step pivoted twice).
  const cameraAtLimit = await wall.evaluate(async (element, point) => {
    const fire = (deltaY: number) =>
      element.dispatchEvent(new WheelEvent('wheel', {
        deltaY, metaKey: true, clientX: point.x, clientY: point.y, bubbles: true, cancelable: true,
      }));
    for (let step = 0; step < 40; step += 1) {
      fire(-6);
      await new Promise((resolve) => setTimeout(resolve, 6));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    const atLimit = `${element.dataset['cameraX']},${element.dataset['cameraY']},${element.dataset['zoom']}`;
    for (let step = 0; step < 20; step += 1) {
      fire(-6);
      await new Promise((resolve) => setTimeout(resolve, 6));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { atLimit, after: `${element.dataset['cameraX']},${element.dataset['cameraY']},${element.dataset['zoom']}` };
  }, cursor);

  expect(cameraAtLimit.atLimit.endsWith(',1.00')).toBe(true);
  // Zooming further in at the limit moves nothing.
  expect(cameraAtLimit.after).toBe(cameraAtLimit.atLimit);
  const after = await photoPointAt(page, cursor.x, cursor.y);
  expect(after?.photoId).toBe(before!.photoId);
  expect(Math.abs(after!.fx - before!.fx)).toBeLessThan(0.05);
  expect(Math.abs(after!.fy - before!.fy)).toBeLessThan(0.05);
});
