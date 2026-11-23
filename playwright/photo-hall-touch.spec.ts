import { expect, test, type CDPSession, type Locator } from "@playwright/test";

// Contract: docs/product/photo-wall-experience.md, Photo hall. On a touch
// screen, tapping in starts walking without capturing the pointer: one
// finger dragged looks around, two fingers spread walk forward and pinched
// step back, and the exit button stops walking.

type Point = { x: number; y: number };

async function touch(
	client: CDPSession,
	type: "touchStart" | "touchMove" | "touchEnd",
	points: Point[],
): Promise<void> {
	await client.send("Input.dispatchTouchEvent", {
		type,
		touchPoints: points.map((point, id) => ({ x: point.x, y: point.y, id })),
	});
}

/** Move fingers from `from` to `to` in small steps, as a hand would. */
async function gesture(client: CDPSession, from: Point[], to: Point[], steps = 12): Promise<void> {
	await touch(client, "touchStart", from);
	for (let step = 1; step <= steps; step += 1) {
		const t = step / steps;
		await touch(
			client,
			"touchMove",
			from.map((point, index) => ({
				x: point.x + (to[index]!.x - point.x) * t,
				y: point.y + (to[index]!.y - point.y) * t,
			})),
		);
	}
	await touch(client, "touchEnd", []);
}

async function reading(hall: Locator, name: string): Promise<number> {
	return Number.parseFloat((await hall.getAttribute(name)) ?? "NaN");
}

test("drag looks around and pinch walks forward and back on a touch screen", async ({ page, isMobile }) => {
	test.skip(!isMobile, "touch controls are for touch screens");
	// Headless Chromium draws the 3D hall in software, a few frames a second.
	test.setTimeout(300_000);
	await page.goto("/hall");
	const hall = page.getByTestId("photo-hall");
	await expect(page.getByTestId("photo-hall-canvas")).toBeVisible({ timeout: 60_000 });
	await expect(hall).toHaveAttribute("data-touch", "true");
	await expect(page.getByTestId("photo-hall-enter")).toHaveText("Tap to walk in");
	await page.getByTestId("photo-hall-enter").tap();
	await expect(hall).toHaveAttribute("data-locked", "true");
	await expect(page.getByTestId("photo-hall-exit")).toBeVisible();

	const client = await page.context().newCDPSession(page);
	const size = page.viewportSize()!;
	const center = { x: size.width / 2, y: size.height / 2 };
	await expect(hall).toHaveAttribute("data-walker-yaw", /.+/);
	const yaw = await reading(hall, "data-walker-yaw");

	// Dragging right turns the view left (yaw grows).
	await gesture(client, [{ x: center.x - 100, y: center.y }], [{ x: center.x + 100, y: center.y }]);
	await expect.poll(() => reading(hall, "data-walker-yaw"), { timeout: 60_000 }).toBeGreaterThan(yaw + 0.3);

	// Face back down the hall, then spread two fingers to walk forward.
	const turned = await reading(hall, "data-walker-yaw");
	const back = turned / (((70 * Math.PI) / 180) / size.height);
	await gesture(client, [{ x: center.x + back / 2, y: center.y }], [{ x: center.x - back / 2, y: center.y }]);
	await expect.poll(() => reading(hall, "data-walker-yaw"), { timeout: 60_000 }).toBeLessThan(0.1);
	const startZ = await reading(hall, "data-walker-z");
	await gesture(
		client,
		[{ x: center.x - 30, y: center.y }, { x: center.x + 30, y: center.y }],
		[{ x: center.x - 150, y: center.y }, { x: center.x + 150, y: center.y }],
	);
	await expect.poll(() => reading(hall, "data-walker-z"), { timeout: 100_000 }).toBeLessThan(startZ - 4);

	// Pinching steps back toward the entrance.
	const forwardZ = await reading(hall, "data-walker-z");
	await gesture(
		client,
		[{ x: center.x - 150, y: center.y }, { x: center.x + 150, y: center.y }],
		[{ x: center.x - 50, y: center.y }, { x: center.x + 50, y: center.y }],
	);
	await expect.poll(() => reading(hall, "data-walker-z"), { timeout: 100_000 }).toBeGreaterThan(forwardZ + 2);

	await page.getByTestId("photo-hall-exit").tap();
	await expect(hall).toHaveAttribute("data-locked", "false");
	await expect(page.getByTestId("photo-hall-overlay")).toBeVisible();
});
