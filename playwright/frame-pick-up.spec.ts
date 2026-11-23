import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';

// Contract: docs/product/photo-wall-experience.md, the hover and
// focused-photo rules for framed walls. Hovering a framed photo lifts it by
// where the mouse came onto it, the rest following until it's straightened,
// larger, then it leans toward the cursor; clicking picks the frame up off
// the wall (its spot left bare) into the photo view; next/previous (swipes,
// buttons, arrow keys) bring the next frame straight in as the last flies
// back to the wall; closing hangs it back. Reduced motion keeps
// the flat pop and the plain photo view, framed. A spaced wall's unframed
// photos are lifted and picked up the same way, but flat (no tilt or lean).

const FRAMED = JSON.stringify({ spacing: 'framed' });

async function openFramedWall(page: Page): Promise<void> {
  await page.addInitScript((value) => {
    window.localStorage.setItem('photo-wall.wall-display.v1', value);
  }, FRAMED);
  await page.goto('/');
  await expect(page.getByTestId('wall-shell')).toHaveAttribute('data-screen', 'ready', {
    timeout: 60_000,
  });
  await expect(page.getByTestId('wall-canvas')).toHaveAttribute('data-spacing', 'framed');
  await expect(page.getByTestId('wall-photo-tile').first()).toBeVisible();
}

/**
 * Holds the hover lift at its start the moment it begins: the checks after
 * a hover look at it and scrub through it by its own clock, and a fast page
 * could otherwise finish the short lift before they look (it did once the
 * sunlight was switched off). The tests finish it themselves.
 */
async function holdHoverLift(page: Page): Promise<void> {
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      if (typeof options === 'object' && options?.id === 'wall-hover-lift') animation.pause();
      return animation;
    };
  });
}

/** An ordinary-size tile fully on screen, nearest the middle. */
async function pickVisibleTile(page: Page): Promise<Locator> {
  const tiles = page.getByTestId('wall-photo-tile');
  const index = await tiles.evaluateAll((nodes) => {
    let best = -1;
    let bestScore = Number.POSITIVE_INFINITY;
    nodes.forEach((node, i) => {
      const r = (node as HTMLElement).getBoundingClientRect();
      if (r.width < 40 || r.height < 40) return;
      if (r.width > window.innerWidth / 3 || r.height > window.innerHeight / 2) return;
      if (r.left < 8 || r.top < 60 || r.right > window.innerWidth - 8 || r.bottom > window.innerHeight - 8) {
        return;
      }
      const score = Math.hypot(
        r.left + r.width / 2 - window.innerWidth / 2,
        r.top + r.height / 2 - window.innerHeight / 2,
      );
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    });
    return best;
  });
  expect(index).toBeGreaterThanOrEqual(0);
  return tiles.nth(index);
}

/** Records each lift phase and the photo it showed, as they happen. */
async function recordLiftPhases(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const record = window as unknown as { liftSteps: string[]; liftObserver: MutationObserver };
    record.liftSteps = [];
    record.liftObserver = new MutationObserver(() => {
      const modal = document.querySelector('[data-testid="focused-photo-modal"]');
      const step = modal
        ? `${modal.getAttribute('data-lift-phase')}:${modal.getAttribute('data-photo-id')}`
        : 'closed';
      if (record.liftSteps.at(-1) !== step) record.liftSteps.push(step);
    });
    record.liftObserver.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-lift-phase', 'data-photo-id'],
    });
  });
  return () => page.evaluate(() => (window as unknown as { liftSteps: string[] }).liftSteps);
}

const settled = (frame: Locator) =>
  frame.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

test('hovering lifts a framed photo by where the mouse came on, swinging back by its weight and forward into square, then it leans toward the cursor', async ({
  page,
}) => {
  await openFramedWall(page);
  const tile = await pickVisibleTile(page);
  const box = (await tile.boundingBox())!;
  await holdHoverLift(page);
  // Come onto the frame across its left edge, a little above the middle.
  await page.mouse.move(box.x - 30, box.y + box.height * 0.4);
  await page.mouse.move(box.x + 3, box.y + box.height * 0.4);
  const pop = page.getByTestId('wall-hover-preview');
  await expect(pop).toHaveAttribute('data-frame', /.+/);
  // Held where it came on: the left edge.
  await expect(pop).toHaveAttribute('data-grip-x', '-1');
  const grip = {
    x: Number(await pop.getAttribute('data-grip-x')),
    y: Number(await pop.getAttribute('data-grip-y')),
  };
  /** The held point and the point across from it, at a point in the lift (0-1). */
  const at = (progress: number) =>
    pop.evaluate(
      (el: HTMLElement, { t, g }) => {
        const lift = el.getAnimations().find((a) => a.id === 'wall-hover-lift');
        if (lift) {
          lift.pause();
          lift.currentTime = Number(lift.effect!.getComputedTiming().duration) * t;
        }
        const m = new DOMMatrix(getComputedStyle(el).transform);
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        // Points relative to the transform origin (the center).
        const point = (x: number, y: number) => {
          const p = m.transformPoint(new DOMPoint((x * w) / 2, (y * h) / 2));
          return { x: p.x / p.w, y: p.y / p.w, z: p.z };
        };
        return { held: point(g.x, g.y), across: point(-g.x, -g.y) };
      },
      { t: progress, g: grip },
    );
  const start = await at(0);
  const hanging = await at(0.3);
  // Just short of the end: a paused lift scrubbed to its very end stops
  // counting as running, and could no longer finish into the lean.
  const end = await at(0.999);
  // As the hand pulls the held point out, the rest of the frame swings
  // back by its weight: the held side comes forward of the far side.
  expect(hanging.held.z).toBeGreaterThan(start.held.z);
  expect(hanging.held.z - hanging.across.z).toBeGreaterThan(3);
  // A solid frame: it has sides, which show while it tilts.
  await expect(pop.getByTestId('frame-side')).toHaveCount(4);
  // Its spot on the wall shows bare behind it, never a second copy.
  await expect(page.getByTestId('wall-canvas')).toHaveAttribute(
    'data-bare-tiles',
    new RegExp(`(^| )${(await tile.getAttribute('data-tile-key'))!}( |$)`),
  );
  // Nothing goes back through the wall: the far side never goes behind
  // where it hung.
  for (const t of [0.05, 0.1, 0.2, 0.3, 0.45, 0.6, 0.75, 0.9, 0.999]) {
    const { across } = await at(t);
    expect(across.z).toBeGreaterThanOrEqual(start.across.z - 0.5);
  }
  // Straightened, it ends square to the viewer, larger than on the wall:
  // at least the bigger lift a framed photo gets.
  expect(Math.abs(end.held.z - end.across.z)).toBeLessThan(1);
  expect(Math.abs(end.held.x - end.across.x)).toBeGreaterThan(Math.abs(start.held.x - start.across.x) * 1.2);

  // Then it leans toward the cursor: move to its right edge, and the right
  // side comes forward.
  await pop.evaluate((el) => el.getAnimations().find((a) => a.id === 'wall-hover-lift')?.finish());
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2, { steps: 4 });
  await expect
    .poll(() =>
      pop.evaluate((el: HTMLElement) => {
        const m = new DOMMatrix(getComputedStyle(el).transform);
        const w = el.offsetWidth;
        const z = (x: number) => m.transformPoint(new DOMPoint(x, 0)).z;
        return z(w / 2) - z(-w / 2);
      }),
    )
    .toBeGreaterThan(10);
});

test('clicking a hovered frame lifts it on from its hover pop, not from the wall, with no frame missing between', async ({
  page,
}) => {
  await openFramedWall(page);
  const tile = await pickVisibleTile(page);
  const tileBox = (await tile.boundingBox())!;
  await tile.hover();
  const pop = page.getByTestId('wall-hover-preview');
  await expect(pop).toHaveAttribute('data-frame', /.+/);
  await pop.evaluate((el) => el.getAnimations().find((a) => a.id === 'wall-hover-lift')?.finish());
  const popBox = (await pop.boundingBox())!;
  expect(popBox.width).toBeGreaterThan(tileBox.width * 1.05);

  // Every frame from the press on shows the pop or the lifted frame, never
  // neither (a bare spot on the wall), and the lifted frame is never empty.
  await page.evaluate(() => {
    const record = window as unknown as { liftGaps: string[]; liftWatching: boolean };
    record.liftGaps = [];
    record.liftWatching = true;
    const watch = () => {
      const popEl = document.querySelector('[data-testid="wall-hover-preview"]');
      const frameEl = document.querySelector('[data-testid="focused-photo-frame"]');
      const image = frameEl?.querySelector<HTMLImageElement>('[data-testid="focused-photo-image"]');
      if (!popEl && !frameEl) record.liftGaps.push('neither');
      if (frameEl && image && !image.complete && getComputedStyle(image).backgroundImage === 'none') {
        record.liftGaps.push('empty frame');
      }
      if (record.liftWatching) requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
  // The press keeps the pop up, so the click has it to lift from.
  await page.mouse.down();
  await expect(pop).toHaveCount(1);
  await page.mouse.up();
  const frame = page.getByTestId('focused-photo-frame');
  await expect(frame).toBeVisible();
  const gaps = await page.evaluate(() => {
    const record = window as unknown as { liftGaps: string[]; liftWatching: boolean };
    record.liftWatching = false;
    return record.liftGaps;
  });
  expect(gaps).toEqual([]);
  // The way in, at its very start: where the pop was, at the pop's size.
  const start = await frame.evaluate((el) => {
    for (const a of el.getAnimations()) {
      a.pause();
      a.currentTime = 0;
    }
    const r = el.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, width: r.width };
  });
  expect(Math.abs(start.cx - (popBox.x + popBox.width / 2))).toBeLessThan(popBox.width * 0.1);
  expect(Math.abs(start.cy - (popBox.y + popBox.height / 2))).toBeLessThan(popBox.height * 0.1);
  expect(Math.abs(start.width - popBox.width)).toBeLessThan((popBox.width - tileBox.width) / 2);
});

test('clicking picks the frame up off the wall; next and arrows swap frames at once; closing hangs it back', async ({
  page,
}) => {
  await openFramedWall(page);
  const wall = page.getByTestId('wall-canvas');
  const tile = await pickVisibleTile(page);
  const photoId = (await tile.getAttribute('data-photo-id'))!;
  const tileKey = (await tile.getAttribute('data-tile-key'))!;
  const tileBox = (await tile.boundingBox())!;
  const steps = await recordLiftPhases(page);

  await tile.click();
  const modal = page.getByTestId('focused-photo-modal');
  const frame = page.getByTestId('focused-photo-frame');
  // It starts from the wall, small, and grows into the photo view.
  const startBox = (await frame.boundingBox())!;
  await expect(modal).toHaveAttribute('data-lift-phase', 'open');
  await settled(frame);
  const openBox = (await frame.boundingBox())!;
  expect(startBox.width).toBeLessThan(openBox.width * 0.9);
  expect(openBox.width).toBeGreaterThan(tileBox.width * 1.5);
  await expect(frame).toHaveAttribute('data-frame', /.+/);
  // It is the same frame as on the wall, the same shape, so it lands back
  // on its spot without changing.
  expect(openBox.width / openBox.height).toBeCloseTo(tileBox.width / tileBox.height, 1);
  // The wall behind it blurs, lit rather than dimmed.
  const backdrop = page.locator('.yarl__container');
  await expect
    .poll(() => backdrop.evaluate((el) => getComputedStyle(el).backdropFilter))
    .toBe('blur(10px)');
  expect(await backdrop.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    'rgba(20, 17, 15, 0)',
  );
  // Its spot on the wall is bare while it's off.
  await expect(wall).toHaveAttribute('data-lifted-tile', tileKey);
  expect((await steps())[0]).toBe(`lifting:${photoId}`);

  // Next brings the next frame straight in while the last flies back.
  await page.getByTestId('focused-photo-next').click();
  await expect(page.getByTestId('focused-photo-ghost')).toHaveCount(1);
  await expect(modal).not.toHaveAttribute('data-photo-id', photoId);
  const nextId = (await modal.getAttribute('data-photo-id'))!;
  expect((await steps()).slice(-1)).toEqual([`open:${nextId}`]);
  await expect(page.getByTestId('focused-photo-ghost')).toHaveCount(0);
  await expect(wall).toHaveAttribute('data-lifted-tile', /.+/);
  await expect(wall).not.toHaveAttribute('data-lifted-tile', tileKey);
  // The arrow keys step the same way.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('focused-photo-ghost')).toHaveCount(1);
  await expect(modal).not.toHaveAttribute('data-photo-id', nextId);
  const thirdId = (await modal.getAttribute('data-photo-id'))!;

  // Closing hangs it back on the wall, then the photo view is gone.
  await page.getByTestId('focused-photo-close').click();
  await expect(modal).toHaveCount(0);
  expect((await steps()).slice(-2)).toEqual([`closing:${thirdId}`, 'closed']);
  await expect(wall).not.toHaveAttribute('data-lifted-tile', /.*/);
});

test('on a spaced wall an unframed photo is lifted and picked up flat', async ({
  page,
}) => {
  await page.addInitScript((value) => {
    window.localStorage.setItem('photo-wall.wall-display.v1', value);
  }, JSON.stringify({ spacing: 'spaced' }));
  await page.goto('/');
  await expect(page.getByTestId('wall-shell')).toHaveAttribute('data-screen', 'ready', {
    timeout: 60_000,
  });
  await expect(page.getByTestId('wall-canvas')).toHaveAttribute('data-spacing', 'spaced');
  const tile = await pickVisibleTile(page);
  const tileBox = (await tile.boundingBox())!;
  await holdHoverLift(page);
  await tile.hover();
  const pop = page.getByTestId('wall-hover-preview');
  await expect(pop).toHaveAttribute('data-canvas', 'true');
  expect(await pop.evaluate((el) => el.getAnimations().some((a) => a.id === 'wall-hover-lift'))).toBe(true);
  await pop.evaluate((el) => el.getAnimations().find((a) => a.id === 'wall-hover-lift')?.finish());
  expect((await pop.boundingBox())!.width).toBeGreaterThan(tileBox.width * 1.05);
  // Flat: it never tilts or swings on the way out, and doesn't lean after.
  expect(
    await pop.evaluate(() =>
      document
        .querySelector('[data-testid="wall-hover-preview"]')!
        .getAnimations()
        .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes())
        .every((k) => / 0deg\)/.test(String(k.transform))),
    ),
  ).toBe(true);
  await page.mouse.move(tileBox.x + 2, tileBox.y + 2);
  await page.waitForTimeout(400);
  expect(await pop.getAttribute('data-lean-x')).toBeNull();

  await page.mouse.down();
  await page.mouse.up();
  const modal = page.getByTestId('focused-photo-modal');
  const frame = page.getByTestId('focused-photo-frame');
  await expect(modal).toHaveAttribute('data-lift-phase', /.+/);
  await expect(frame).toHaveAttribute('data-canvas', 'true');
  await expect(frame).toHaveAttribute('data-lifted', 'true');
  // The same photo all the way in: the shape it hangs in on the wall.
  const size = await frame.evaluate((el: HTMLElement) => ({ width: el.offsetWidth, height: el.offsetHeight }));
  expect(size.width / size.height).toBeCloseTo(tileBox.width / tileBox.height, 1);
});

test('reduced motion keeps the flat pop and the plain photo view, framed', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openFramedWall(page);
  const tile = await pickVisibleTile(page);
  await tile.hover();
  const pop = page.getByTestId('wall-hover-preview');
  await expect(pop).toHaveAttribute('data-frame', /.+/);
  const transform = await pop.evaluate((el) => getComputedStyle(el).transform);
  expect(transform.startsWith('matrix(')).toBe(true);
  await tile.click();
  const modal = page.getByTestId('focused-photo-modal');
  await expect(modal).toBeVisible();
  await expect(modal).not.toHaveAttribute('data-lift-phase', /.*/);
  await expect(page.getByTestId('focused-photo-frame')).toHaveAttribute('data-frame', /.+/);
  await expect(page.getByTestId('wall-canvas')).not.toHaveAttribute('data-lifted-tile', /.*/);
});

test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  async function swipe(page: Page, client: CDPSession, fromX: number, toX: number, y: number): Promise<void> {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fromX, y }] });
    for (let step = 1; step <= 8; step += 1) {
      const x = fromX + ((toX - fromX) * step) / 8;
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    }
    await page.evaluate(() => {
      (window as unknown as { swipeEndedAt: number }).swipeEndedAt = performance.now();
    });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  test('a tap picks the frame up; a swipe brings the next straight in while the last flies back', async ({
    page,
    context,
  }) => {
    await openFramedWall(page);
    const tile = await pickVisibleTile(page);
    const tileKey = (await tile.getAttribute('data-tile-key'))!;
    const steps = await recordLiftPhases(page);
    await tile.tap();
    const modal = page.getByTestId('focused-photo-modal');
    const wall = page.getByTestId('wall-canvas');
    await expect(modal).toHaveAttribute('data-lift-phase', 'open');
    await expect(wall).toHaveAttribute('data-lifted-tile', tileKey);
    const photoId = (await modal.getAttribute('data-photo-id'))!;

    // Watch for the next frame arriving in the middle, and the swiped-away
    // copy flying back, from the moment the finger lifts.
    const arrival = page.evaluate(
      (fromId) =>
        new Promise<{ arrivedMs: number; ghostSeen: boolean }>((resolve) => {
          let ghostSeen = false;
          const check = () => {
            const ended = (window as unknown as { swipeEndedAt?: number }).swipeEndedAt;
            const modalEl = document.querySelector('[data-testid="focused-photo-modal"]');
            const frame = document.querySelector<HTMLElement>('[data-testid="focused-photo-frame"]');
            if (document.querySelector('[data-testid="focused-photo-ghost"]')) ghostSeen = true;
            if (ended !== undefined && frame && modalEl?.getAttribute('data-photo-id') !== fromId) {
              const r = frame.getBoundingClientRect();
              if (Math.abs(r.left + r.width / 2 - window.innerWidth / 2) < 4) {
                resolve({ arrivedMs: performance.now() - ended, ghostSeen });
                return;
              }
            }
            requestAnimationFrame(check);
          };
          check();
        }),
      photoId,
    );
    const client = await context.newCDPSession(page);
    await swipe(page, client, 320, 80, 400);
    const { arrivedMs, ghostSeen } = await arrival;
    expect(arrivedMs).toBeLessThan(400);
    expect(ghostSeen).toBe(true);
    // The last frame flew back on its own: the photo view never cleared.
    expect((await steps()).some((step) => step.startsWith('away:'))).toBe(false);
    await expect(page.getByTestId('focused-photo-ghost')).toHaveCount(0);
    await expect(wall).toHaveAttribute('data-lifted-tile', /.+/);
    await expect(wall).not.toHaveAttribute('data-lifted-tile', new RegExp(`(^| )${tileKey}( |$)`));
  });
});
