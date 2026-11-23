import { expect, test, type Locator, type Page } from "@playwright/test";

// Contract: docs/product/photo-wall-experience.md, spaced walls lit by a
// sunny window. The window's rays are on the wall: they move with it as it
// pans, and scrolling up or down runs along a ray (it slides sideways along
// its slant) instead of carrying it off the screen.
//
// The sunlight is switched off for now (SUNLIGHT_ON in WallSunlight.tsx;
// Michael, 2026-11-23: "don't need the sunlight back for now"), so these
// tests are skipped until it comes back. Turn them on with it.
test.skip(true, "sunlight switched off for now (2026-11-23); see WallSunlight.tsx");

async function openSpacedWall(page: Page): Promise<Locator> {
	await page.goto("/");
	await expect(page.getByTestId("wall-shell")).toHaveAttribute("data-screen", "ready", {
		timeout: 60_000,
	});
	await page.getByTestId("controls-trigger").click();
	await page.getByTestId("controls-spacing-spaced").click();
	await page.getByTestId("controls-trigger").click();
	const wall = page.getByTestId("wall-canvas");
	await expect(wall).toHaveAttribute("data-spacing", "spaced");
	await expect(page.getByTestId("wall-sunlight")).toBeVisible();
	return wall;
}

async function rays(page: Page): Promise<{ x: number; width: number; slope: number }> {
	return page.getByTestId("wall-sunlight").evaluate((element) => {
		const style = (element as HTMLElement).style;
		const skew = Number.parseFloat(style.getPropertyValue("--sun-skew"));
		return {
			x: Number.parseFloat(style.getPropertyValue("--sun-tile-x")),
			width: Number.parseFloat(style.getPropertyValue("--sun-tile-w")),
			slope: Math.tan((-skew * Math.PI) / 180),
		};
	});
}

async function camera(wall: Locator): Promise<{ x: number; y: number; zoom: number }> {
	return {
		x: Number.parseFloat((await wall.getAttribute("data-render-x")) ?? "0"),
		y: Number.parseFloat((await wall.getAttribute("data-render-y")) ?? "0"),
		zoom: Number.parseFloat((await wall.getAttribute("data-zoom")) ?? "1"),
	};
}

async function settledAfterDrag(page: Page, wall: Locator, dx: number, dy: number) {
	const box = (await wall.boundingBox())!;
	const startX = box.x + box.width / 2;
	const startY = box.y + box.height / 2;
	await page.mouse.move(startX, startY);
	await page.mouse.down();
	for (let step = 1; step <= 10; step += 1) {
		await page.mouse.move(startX + (dx * step) / 10, startY + (dy * step) / 10);
	}
	// Hold still so the release carries no momentum.
	await page.waitForTimeout(250);
	await page.mouse.up();
	await page.waitForTimeout(300);
}

/** Distance between two ray offsets, allowing for the pattern repeating. */
function wrappedDelta(a: number, b: number, period: number): number {
	const raw = (((b - a) % period) + period) % period;
	return raw > period / 2 ? raw - period : raw;
}

test.describe("wall sunlight", () => {
	test("the window's rays move with the wall as it pans either way", async ({ page }) => {
		const wall = await openSpacedWall(page);

		const before = await rays(page);
		const cameraBefore = await camera(wall);
		await settledAfterDrag(page, wall, -180, 0);
		const after = await rays(page);
		const cameraAfter = await camera(wall);
		const panX = (cameraAfter.x - cameraBefore.x) * cameraAfter.zoom;
		expect(Math.abs(panX)).toBeGreaterThan(50);
		// The rays shift on screen exactly as far as the photos do.
		expect(wrappedDelta(before.x, after.x, after.width)).toBeCloseTo(-panX, 0);

		const top = await rays(page);
		const cameraTop = await camera(wall);
		await settledAfterDrag(page, wall, 0, -200);
		const lower = await rays(page);
		const cameraLower = await camera(wall);
		const panY = (cameraLower.y - cameraTop.y) * cameraLower.zoom;
		expect(Math.abs(panY)).toBeGreaterThan(50);
		// Scrolling down runs along the ray: it slides sideways along its slant.
		expect(wrappedDelta(top.x, lower.x, lower.width)).toBeCloseTo(-panY * lower.slope, 0);
	});
});
