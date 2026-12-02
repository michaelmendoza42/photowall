import { expect, test, type Page } from "@playwright/test";
import { INTRO_SEEN_KEY, WALKTHROUGHS_KEY } from "./introSeen.js";

// Contract: docs/product/photo-wall-experience.md, walking between
// galleries. Picking other albums stands still on the view in 3D, with a
// small "Loading…", until the new albums are laid out and every photo of both
// walls is in; then it lifts off the wall, walks left or right along it past a
// marble column and up to the new albums, with nothing loading in on the way,
// and the new 2D wall takes over. Picking again before the new albums are
// placed heads for that pick instead; after, the picker waits until the walk
// arrives. Reduced motion switches straight away. The walk is on by default
// (2026-12-01) and can be turned off per browser, when picking another album
// fades to black and back instead. Specs start with it off (introSeen.ts):
// these turn it on.

test.beforeEach(async ({ page }) => {
	// A returning visitor (no intro), with the walk between albums turned on.
	await page.addInitScript(
		({ seen, walks }) => {
			localStorage.setItem(seen, "1");
			localStorage.setItem(walks, "on");
		},
		{ seen: INTRO_SEEN_KEY, walks: WALKTHROUGHS_KEY },
	);
});

async function openReadyWall(page: Page): Promise<void> {
	await page.goto("/");
	await expect(page.getByTestId("wall-shell")).toHaveAttribute("data-screen", "ready", { timeout: 60_000 });
	await expect(page.getByTestId("wall-photo-tile").first()).toBeVisible({ timeout: 60_000 });
}

async function pickAlbum(page: Page, folder: string): Promise<void> {
	await page.getByTestId("controls-trigger").click();
	await expect(page.getByTestId("controls-panel")).toBeVisible();
	await page.getByTestId("controls-folder-expand-2024").click();
	await page.getByTestId(`controls-folder-${folder}`).click();
	// The picker shows the pick straight away, even while the walk loads it.
	await expect(page.getByTestId(`controls-folder-${folder}`)).toHaveAttribute("data-selected", "true");
	await page.getByTestId("controls-trigger").click();
}

async function shownDirectories(page: Page): Promise<string[]> {
	const ids = await page
		.getByTestId("wall-photo-tile")
		.evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset["photoId"] ?? ""));
	const body = (await (await page.request.get("/api/photos?limit=500&folder=2024")).json()) as {
		photos: Array<{ id: string; directoryPath: string }>;
	};
	const byId = new Map(body.photos.map((photo) => [photo.id, photo.directoryPath]));
	return [...new Set(ids.map((id) => byId.get(id)).filter((dir): dir is string => !!dir))].sort();
}

test("picking another album walks to it in 3D, then the new wall takes over", async ({ page }) => {
	// Headless Chromium draws 3D in software, a few frames a second.
	test.setTimeout(240_000);
	await openReadyWall(page);
	await pickAlbum(page, "2024/wedding-anna");

	const walk = page.getByTestId("wall-intro");
	await expect(walk).toHaveAttribute("data-walk-kind", "switch");
	await expect(walk).toHaveAttribute("data-walk-direction", /^(left|right)$/);
	await expect(page.getByTestId("wall-shell")).toHaveAttribute("data-walkthrough", "playing", { timeout: 60_000 });

	// It arrives by itself, and the new albums' wall is showing and usable.
	await expect(walk).toHaveCount(0, { timeout: 180_000 });
	await expect(page.getByTestId("wall-shell")).not.toHaveAttribute("data-walkthrough", /.+/);
	await expect.poll(() => shownDirectories(page), { timeout: 30_000 }).toEqual(["2024/wedding-anna"]);
});

test("with nothing saved in this browser, picking another album walks (it's the default)", async ({ page }) => {
	test.setTimeout(240_000);
	await page.addInitScript((walks) => localStorage.removeItem(walks), WALKTHROUGHS_KEY);
	await openReadyWall(page);
	await pickAlbum(page, "2024/wedding-anna");
	await expect(page.getByTestId("wall-intro")).toHaveAttribute("data-walk-kind", "switch", { timeout: 60_000 });
	// Skipped, it lands on the new albums.
	await page.getByTestId("wall-intro-skip").click();
	await expect(page.getByTestId("wall-intro")).toHaveCount(0, { timeout: 30_000 });
	await expect.poll(() => shownDirectories(page), { timeout: 60_000 }).toEqual(["2024/wedding-anna"]);
});

test("the walk stands still with a small Loading… until its photos are in, then walks", async ({ page }) => {
	// Headless Chromium draws 3D in software, a few frames a second.
	test.setTimeout(240_000);
	await openReadyWall(page);
	await pickAlbum(page, "2024/wedding-anna");

	const walk = page.getByTestId("wall-intro");
	const loading = page.getByTestId("wall-pick-loading");
	// Standing still on the view: the note says it's loading.
	await expect(walk).toHaveAttribute("data-walk-moving", "false", { timeout: 60_000 });
	await expect(loading).toBeAttached();
	await expect(loading).toHaveText("Loading…");
	// Moving: the note is gone, and stays gone for the rest of the walk.
	await expect(walk).toHaveAttribute("data-walk-moving", "true", { timeout: 120_000 });
	await expect(loading).toHaveCount(0);
	await expect(walk).toHaveCount(0, { timeout: 180_000 });
	await expect(loading).toHaveCount(0);
	await expect.poll(() => shownDirectories(page), { timeout: 60_000 }).toEqual(["2024/wedding-anna"]);
});

test("picking again before the new albums are placed walks to the latest pick instead", async ({ page }) => {
	test.setTimeout(240_000);
	await openReadyWall(page);
	await pickAlbum(page, "2024/wedding-anna");
	await expect(page.getByTestId("wall-intro")).toBeAttached();
	// Straight away, while still on the old wall: the walk heads for this one.
	await page.getByTestId("controls-trigger").click();
	await page.getByTestId("controls-folder-2024/travel-iceland").click();
	await expect(page.getByTestId("controls-folder-2024/travel-iceland")).toHaveAttribute("data-selected", "true");
	await page.getByTestId("controls-trigger").click();
	await expect(page.getByTestId("wall-intro")).toHaveCount(0, { timeout: 180_000 });
	await expect.poll(() => shownDirectories(page), { timeout: 30_000 }).toEqual(["2024/travel-iceland"]);
});

test("once the new albums are placed, the picker waits until the walk arrives", async ({ page }) => {
	test.setTimeout(240_000);
	await openReadyWall(page);
	await pickAlbum(page, "2024/wedding-anna");
	await page.getByTestId("controls-trigger").click();
	const albums = page.getByTestId("controls-albums");
	await expect(albums).toHaveAttribute("data-locked", "true", { timeout: 120_000 });
	await expect(page.getByTestId("controls-albums-locked")).toBeVisible();
	// A pick now changes nothing: the walk arrives at the albums already placed.
	await page.getByTestId("controls-folder-2024/travel-iceland").click({ force: true });
	await expect(page.getByTestId("controls-folder-2024/wedding-anna")).toHaveAttribute("data-selected", "true");
	await page.getByTestId("controls-trigger").click();
	await expect(page.getByTestId("wall-intro")).toHaveCount(0, { timeout: 180_000 });
	await expect.poll(() => shownDirectories(page), { timeout: 30_000 }).toEqual(["2024/wedding-anna"]);
	// Then picking works again.
	await page.getByTestId("controls-trigger").click();
	await expect(albums).not.toHaveAttribute("data-locked", /.+/);
});

test("a click during the walk skips straight to the new wall", async ({ page }) => {
	test.setTimeout(180_000);
	await openReadyWall(page);
	await pickAlbum(page, "2024/travel-iceland");
	await expect(page.getByTestId("wall-intro")).toBeAttached();
	await page.getByTestId("wall-intro-skip").click();
	await expect(page.getByTestId("wall-intro")).toHaveCount(0, { timeout: 10_000 });
	await expect.poll(() => shownDirectories(page), { timeout: 60_000 }).toEqual(["2024/travel-iceland"]);
});

test("with reduced motion, picking another album switches straight away", async ({ page }) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await openReadyWall(page);
	await pickAlbum(page, "2024/wedding-anna");
	await expect(page.getByTestId("wall-intro")).toHaveCount(0);
	await expect.poll(() => shownDirectories(page), { timeout: 60_000 }).toEqual(["2024/wedding-anna"]);
});

test.describe("with the walk turned off in this browser", () => {
	test.beforeEach(async ({ page }) => {
		await page.addInitScript((walks) => localStorage.setItem(walks, "off"), WALKTHROUGHS_KEY);
	});

	test("picking another album fades to black and back, with no walk", async ({ page }) => {
		test.setTimeout(120_000);
		await openReadyWall(page);
		const veil = page.getByTestId("wall-veil");
		await page.getByTestId("controls-trigger").click();
		await page.getByTestId("controls-folder-expand-2024").click();
		// The wall can be dark for only a moment on a small library: note the
		// veil's darkest every frame from the pick, so a poll can't miss it.
		await veil.evaluate((el) => {
			const w = window as unknown as { __darkest: number };
			w.__darkest = 0;
			const sample = () => {
				w.__darkest = Math.max(w.__darkest, Number(getComputedStyle(el).opacity));
				requestAnimationFrame(sample);
			};
			requestAnimationFrame(sample);
		});
		await page.getByTestId("controls-folder-2024/wedding-anna").click();
		// Dark while the albums switch, never a walk.
		await expect.poll(() => page.evaluate(() => (window as unknown as { __darkest: number }).__darkest), { timeout: 5_000 }).toBeGreaterThan(0.9);
		await expect(page.getByTestId("wall-intro")).toHaveCount(0);
		await page.getByTestId("controls-trigger").click();
		// Back up on the new albums.
		await expect.poll(() => shownDirectories(page), { timeout: 60_000 }).toEqual(["2024/wedding-anna"]);
		await expect.poll(async () => Number(await veil.evaluate((el) => getComputedStyle(el).opacity)), { timeout: 15_000 }).toBeLessThan(0.05);
		await expect(page.getByTestId("wall-intro")).toHaveCount(0);
	});
});
