import { expect, test, type Locator } from "@playwright/test";

// Contract: docs/product/photo-wall-experience.md, Photo hall. The hall
// hangs every photo the wall shows, favorites split between its walls;
// clicking in captures the mouse, W and S walk along a rail down the
// middle of the hall (no sideways moves), the hall loops, Esc gives the
// mouse back, and the Ring shape is remembered and walkable too.

async function walker(hall: Locator): Promise<{ x: number; z: number }> {
	return {
		x: Number.parseFloat((await hall.getAttribute("data-walker-x")) ?? "NaN"),
		z: Number.parseFloat((await hall.getAttribute("data-walker-z")) ?? "NaN"),
	};
}

test("walks down the photo hall with WASD after clicking in", async ({ page }) => {
	// Headless Chromium draws the 3D hall in software, a few frames a second.
	test.setTimeout(300_000);
	await page.goto("/hall");
	const hall = page.getByTestId("photo-hall");
	await expect(page.getByTestId("photo-hall-canvas")).toBeVisible({ timeout: 60_000 });
	await expect(hall).toHaveAttribute("data-photo-count", "160");
	const left = Number(await hall.getAttribute("data-left-favorites"));
	const right = Number(await hall.getAttribute("data-right-favorites"));
	expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
	await expect(hall).toHaveAttribute("data-walker-z", /.+/);
	const start = await walker(hall);

	// Keys do nothing until the walker has clicked in.
	await page.keyboard.down("KeyW");
	await page.waitForTimeout(600);
	await page.keyboard.up("KeyW");
	expect((await walker(hall)).z).toBeCloseTo(start.z, 2);

	await page.getByTestId("photo-hall-enter").click();
	await expect(hall).toHaveAttribute("data-locked", "true");
	await expect(page.getByTestId("photo-hall-overlay")).toHaveCount(0);

	await page.keyboard.down("KeyW");
	await expect
		.poll(async () => (await walker(hall)).z, { timeout: 100_000 })
		.toBeLessThan(start.z - 0.5);
	await page.keyboard.up("KeyW");
	expect(Math.abs((await walker(hall)).x)).toBeLessThan(0.05);

	// The hall loops: running back past the start comes in at the far end.
	const length = Number.parseFloat((await hall.getAttribute("data-hall-length")) ?? "NaN");
	await page.keyboard.down("Shift");
	await page.keyboard.down("KeyS");
	await expect
		.poll(async () => (await walker(hall)).z, { timeout: 100_000 })
		.toBeLessThan(-length / 2);
	await page.keyboard.up("KeyS");
	await page.keyboard.up("Shift");

	// On rails: A and D don't move the walker sideways; it stays mid-hall.
	// First let it come to rest from the run.
	await expect
		.poll(
			async () => {
				const before = (await walker(hall)).z;
				await page.waitForTimeout(1000);
				return Math.abs((await walker(hall)).z - before);
			},
			{ timeout: 60_000 },
		)
		.toBeLessThan(0.005);
	const onRail = (await walker(hall)).z;
	await page.keyboard.down("KeyD");
	await page.waitForTimeout(1500);
	await page.keyboard.up("KeyD");
	expect((await walker(hall)).x).toBe(0);
	expect((await walker(hall)).z).toBeCloseTo(onRail, 2);

	await page.keyboard.press("Escape");
	await expect(hall).toHaveAttribute("data-locked", "false");
	await expect(page.getByTestId("photo-hall-overlay")).toBeVisible();
});

test("bends into a ring, remembered across visits, and still walks", async ({ page }) => {
	test.setTimeout(300_000);
	await page.goto("/hall");
	const hall = page.getByTestId("photo-hall");
	await expect(page.getByTestId("photo-hall-canvas")).toBeVisible({ timeout: 60_000 });
	await expect(hall).toHaveAttribute("data-hall-shape", "straight");
	await page.getByTestId("photo-hall-shape-ring").click();
	await expect(hall).toHaveAttribute("data-hall-shape", "ring");
	await expect(page.getByTestId("photo-hall-shape-ring")).toHaveAttribute("aria-checked", "true");

	await page.reload();
	await expect(page.getByTestId("photo-hall-canvas")).toBeVisible({ timeout: 60_000 });
	await expect(hall).toHaveAttribute("data-hall-shape", "ring");
	await expect(hall).toHaveAttribute("data-walker-z", /.+/);
	const start = await walker(hall);
	await page.getByTestId("photo-hall-enter").click();
	await expect(hall).toHaveAttribute("data-locked", "true");
	await page.keyboard.down("KeyW");
	await expect
		.poll(async () => (await walker(hall)).z, { timeout: 100_000 })
		.toBeLessThan(start.z - 0.5);
	await page.keyboard.up("KeyW");
	// Walking straight ahead follows the curve, so the walker stays mid-hall.
	expect(Math.abs((await walker(hall)).x)).toBeLessThan(0.05);
});
