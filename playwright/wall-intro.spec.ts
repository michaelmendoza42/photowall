import { expect, test, type Page } from "@playwright/test";
import { INTRO_SEEN_KEY } from "./introSeen.js";

// Contract: docs/product/photo-wall-experience.md, the walk-in intro. On a
// browser's first visit the wall opens in 3D: the visitor walks up to a
// huge copy of their wall, which hands over to the 2D wall in a cut. A
// click skips it; it never plays again in that browser, over a share link,
// or with reduced motion.

// First visits: nothing remembered.
test.use({ storageState: { cookies: [], origins: [] } });

async function wallReady(page: Page): Promise<void> {
	await expect(page.getByTestId("wall-shell")).toHaveAttribute("data-screen", "ready", { timeout: 60_000 });
	await expect(page.getByTestId("wall-canvas")).toBeVisible({ timeout: 60_000 });
}

test("the first visit walks up to the wall in 3D, then hands over to the 2D wall", async ({ page }) => {
	// Headless Chromium draws 3D in software, a few frames a second.
	test.setTimeout(240_000);
	await page.goto("/");
	await wallReady(page);
	const intro = page.getByTestId("wall-intro");
	await expect(intro).toBeAttached({ timeout: 30_000 });
	await expect(page.getByTestId("wall-shell")).toHaveAttribute("data-walkthrough", "playing");
	await expect(page.getByTestId("wall-intro-canvas")).toBeAttached({ timeout: 60_000 });
	await expect(intro).toHaveAttribute("data-intro-phase", "walking", { timeout: 60_000 });

	// It ends by itself and steps aside: the 2D wall is showing and usable.
	await expect(intro).toHaveCount(0, { timeout: 120_000 });
	await expect(page.getByTestId("wall-shell")).not.toHaveAttribute("data-walkthrough", /.+/);
	expect(await page.evaluate((key) => localStorage.getItem(key), INTRO_SEEN_KEY)).toBe("1");

	// Never again in this browser.
	await page.reload();
	await wallReady(page);
	await page.waitForTimeout(1500);
	await expect(page.getByTestId("wall-intro")).toHaveCount(0);
});

test("a click skips straight to the wall", async ({ page }) => {
	test.setTimeout(120_000);
	await page.goto("/");
	await wallReady(page);
	await expect(page.getByTestId("wall-intro")).toBeAttached({ timeout: 30_000 });
	await page.getByTestId("wall-intro-skip").click();
	await expect(page.getByTestId("wall-intro")).toHaveCount(0, { timeout: 10_000 });
	await expect(page.getByTestId("wall-shell")).not.toHaveAttribute("data-walkthrough", /.+/);
	expect(await page.evaluate((key) => localStorage.getItem(key), INTRO_SEEN_KEY)).toBe("1");
});

test("it doesn't play with reduced motion, or over a share link", async ({ page }) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/");
	await wallReady(page);
	await page.waitForTimeout(1500);
	await expect(page.getByTestId("wall-intro")).toHaveCount(0);

	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?s=not-a-real-share");
	await wallReady(page);
	await page.waitForTimeout(1500);
	await expect(page.getByTestId("wall-intro")).toHaveCount(0);
});
