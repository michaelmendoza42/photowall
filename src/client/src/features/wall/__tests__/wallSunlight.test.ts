import { describe, expect, it } from "vitest";
import { sunlightTile } from "../wallSunlight.js";

const world = { worldWidth: 4800, worldHeight: 2800 };

function slopeOf(skewDeg: number): number {
	return Math.tan((-skewDeg * Math.PI) / 180);
}

describe("sunlightTile", () => {
	it("moves the rays with the wall as the camera pans sideways", () => {
		const a = sunlightTile({ ...world, cameraX: 100, cameraY: 0, zoom: 1 });
		const b = sunlightTile({ ...world, cameraX: 160, cameraY: 0, zoom: 1 });
		expect(b.offsetX - a.offsetX).toBeCloseTo(-60);
	});

	it("slides the rays along their slant as the camera scrolls up or down", () => {
		const a = sunlightTile({ ...world, cameraX: 0, cameraY: 100, zoom: 1 });
		const b = sunlightTile({ ...world, cameraX: 0, cameraY: 200, zoom: 1 });
		expect(b.offsetX - a.offsetX).toBeCloseTo(-100 * slopeOf(a.skewDeg));
	});

	it("leans the rays down and to the left at about 26 degrees", () => {
		const tile = sunlightTile({ ...world, cameraX: 0, cameraY: 0, zoom: 1 });
		expect(tile.skewDeg).toBeLessThan(-20);
		expect(tile.skewDeg).toBeGreaterThan(-32);
	});

	it("scales the rays with zoom", () => {
		const tile = sunlightTile({ ...world, cameraX: 300, cameraY: 0, zoom: 2 });
		expect(tile.width).toBe(2400);
		expect(tile.offsetX).toBeCloseTo(-600);
	});

	it("rejoins the rays across both loops", () => {
		const input = { worldWidth: 5000, worldHeight: 3000, zoom: 1 };
		const origin = sunlightTile({ ...input, cameraX: 0, cameraY: 0 });
		expect(5000 / origin.width).toBe(Math.round(5000 / origin.width));
		const acrossX = sunlightTile({ ...input, cameraX: 5000, cameraY: 0 });
		const acrossY = sunlightTile({ ...input, cameraX: 0, cameraY: 3000 });
		const near = (value: number) => Math.min(Math.abs(value), Math.abs(value + origin.width));
		expect(near(acrossX.offsetX - origin.offsetX)).toBeLessThan(1e-6);
		expect(near(acrossY.offsetX - origin.offsetX)).toBeLessThan(1e-6);
	});

	it("uses one tile for a world narrower than a tile", () => {
		const tile = sunlightTile({ worldWidth: 500, worldHeight: 4000, cameraX: 0, cameraY: 0, zoom: 1 });
		expect(tile.width).toBe(500);
	});
});
