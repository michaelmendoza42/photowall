import { describe, expect, it } from "vitest";
import {
	CORNER_GRIP,
	FRAME_SWING,
	LEAN_MAX_DEG,
	centeredBox,
	depthForScale,
	flatFlightTransform,
	flightPose,
	gripAt,
	leanPose,
	liftPose,
	simulateLift,
} from "../frameLift.js";

/** The transform functions' names, in order. */
const functionNames = (transform: string) =>
	[...transform.matchAll(/([a-zA-Z0-9]+)\(/g)].map((m) => m[1]);
/** The tilt a transform holds, in degrees, and the axis it tilts about. */
const rotation = (transform: string) => {
	const m = /rotate3d\(([-\d.e]+), ([-\d.e]+), 0, ([-\d.e]+)deg\)/.exec(transform)!;
	return { x: Number(m[1]), y: Number(m[2]), deg: Number(m[3]) };
};
const toDeg = (rad: number) => (rad * 180) / Math.PI;

describe("the lift's physics", () => {
	// A 300 × 235 frame held at its bottom-right corner, brought ~1.75 widths out.
	const lift = simulateLift(300, 235, CORNER_GRIP, 520);
	const swings = lift.frames.map((f) => toDeg(f.swing));

	it("starts flat on the wall and rests square, all the way out", () => {
		expect(lift.frames[0]).toMatchObject({ offset: 0, depth: 0, swing: 0 });
		expect(lift.frames.at(-1)).toEqual({ offset: 1, depth: 520, rise: 0, swing: 0 });
		expect(lift.durationMs).toBeGreaterThan(FRAME_SWING.pullMs);
		expect(lift.durationMs).toBeLessThan(1500);
	});

	it("swings back as the hand pulls, and forward into square without passing it by much", () => {
		expect(Math.max(...swings)).toBeGreaterThan(12);
		expect(Math.max(...swings)).toBeLessThanOrEqual(FRAME_SWING.maxSwingDeg);
		expect(-Math.min(...swings)).toBeLessThan(2);
	});

	it("never puts the far side behind the wall", () => {
		const across = (Math.SQRT1_2 * 300 + Math.SQRT1_2 * 235);
		for (const f of lift.frames) {
			expect(Math.sin(f.swing) * across).toBeLessThanOrEqual(f.depth + 1e-6);
		}
	});

	it("lifts it off the nail early in the pull and settles it back to its height", () => {
		const rises = lift.frames.map((f) => f.rise);
		const highest = Math.min(...rises);
		expect(highest).toBeCloseTo(-FRAME_SWING.nail * 235, 0);
		const peakAt = lift.frames[rises.indexOf(highest)]!.offset * lift.durationMs;
		expect(peakAt).toBeLessThan(FRAME_SWING.pullMs * 0.5);
		expect(lift.frames.at(-1)!.rise).toBe(0);
	});

	it("swings no harder when brought much further, so opening it into the photo view doesn't overshoot", () => {
		// From a 375-wide pop to a 900-wide photo view, held mid-edge: far further than a hover.
		const far = simulateLift(900, 700, { x: 1, y: 0 }, 2000);
		const swungDeg = far.frames.map((f) => toDeg(f.swing));
		expect(Math.max(...swungDeg)).toBeLessThan(25);
		expect(-Math.min(...swungDeg)).toBeLessThan(2);
	});

	it("follows the physics: a heavier frame swings back further; a slower hand, less", () => {
		const peak = (l: ReturnType<typeof simulateLift>) => Math.max(...l.frames.map((f) => f.swing));
		const heavy = simulateLift(300, 235, CORNER_GRIP, 520, { ...FRAME_SWING, mass: 4 });
		const slow = simulateLift(300, 235, CORNER_GRIP, 520, { ...FRAME_SWING, pullMs: 900 });
		expect(peak(heavy)).toBeGreaterThan(peak(lift));
		expect(peak(slow)).toBeLessThan(peak(lift));
	});
});

describe("poses", () => {
	it("swings about the line through the held point, at right angles to the center", () => {
		const pose = liftPose(1500, 400, 300, CORNER_GRIP, 0, 0.2);
		expect(pose).toContain("translate3d(200px, 150px, 0px)");
		expect(pose.endsWith("translate3d(-200px, -150px, 0px)")).toBe(true);
		const { x, y, deg } = rotation(pose);
		expect(deg).toBeCloseTo(toDeg(0.2), 5);
		expect(x * 200 + y * 150).toBeCloseTo(0, 5);
		// Held mid-edge on the left: it tips about the vertical axis only.
		const edge = rotation(liftPose(1500, 400, 300, { x: -1, y: 0 }, 0, 0.2));
		expect(edge.x).toBeCloseTo(0, 5);
		expect(Math.abs(edge.y)).toBeCloseTo(1, 5);
	});

	it("rises off the nail and comes out in depth as one rigid move", () => {
		expect(liftPose(1500, 400, 300, CORNER_GRIP, 80, 0, -12)).toContain("translate3d(200px, 138px, 80px)");
	});

	it("lifts, leans and settles in the same functions, so it only ever moves rigidly", () => {
		const names = functionNames(liftPose(1500, 400, 300, CORNER_GRIP, 0));
		expect(functionNames(leanPose(1500, 0, { x: 0.4, y: -0.2 }))).toEqual(names);
		expect(functionNames(liftPose(1500, 400, 300, { x: -1, y: 0.3 }, -200, 0.1, -5))).toEqual(names);
	});

	it("leans toward the cursor, more toward the border, square in the middle", () => {
		expect(rotation(leanPose(1500, 0, { x: 0, y: 0 })).deg).toBe(0);
		expect(rotation(leanPose(1500, 0, { x: 1, y: 0 })).deg).toBe(LEAN_MAX_DEG);
		expect(rotation(leanPose(1500, 0, { x: 0.5, y: 0 })).deg).toBeCloseTo(LEAN_MAX_DEG / 2, 5);
		// The same direction as a lift held there, so the point under the cursor comes forward.
		const lean = rotation(leanPose(1500, 0, { x: 1, y: 0 }));
		const lift = rotation(liftPose(1500, 400, 300, { x: 1, y: 0 }, 0, 0.2));
		expect(Math.sign(lean.y)).toBe(Math.sign(lift.y));
	});

	it("makes a frame look a given size by its depth alone", () => {
		expect(depthForScale(1000, 0.5)).toBe(-1000);
		expect(depthForScale(1000, 1)).toBe(0);
		expect(depthForScale(1000, 2)).toBe(500);
	});
});

describe("grip", () => {
	const tile = { left: 100, top: 100, width: 200, height: 100 };

	it("takes hold where the pointer came on, out at the border", () => {
		expect(gripAt(tile, { x: 100, y: 150 })).toEqual({ x: -1, y: 0 });
		expect(gripAt(tile, { x: 300, y: 100 })).toEqual({ x: 1, y: -1 });
		const inside = gripAt(tile, { x: 250, y: 140 });
		expect(Math.max(Math.abs(inside.x), Math.abs(inside.y))).toBe(1);
		expect(inside.x).toBe(1);
		expect(gripAt({ ...tile, width: 0 }, { x: 0, y: 0 })).toEqual(CORNER_GRIP);
	});
});

describe("flights", () => {
	const box = centeredBox({ x: 720, y: 480 }, { width: 1000, height: 800 });

	it("centers a box on a point", () => {
		expect(box).toEqual({ left: 220, top: 80, width: 1000, height: 800 });
	});

	it("draws the photo view's frame flat over a wall spot", () => {
		const spot = { left: 100, top: 200, width: 250, height: 200 };
		// Centers: spot (225, 300), box (720, 480).
		expect(flatFlightTransform(box, spot)).toBe("translate(-495px, -180px) scale(0.25, 0.25)");
	});

	it("flies the lifted frame across the screen ahead of its pose, with any lean last", () => {
		const pose = flightPose(1500, box, CORNER_GRIP, { x: -40, y: 10 }, -300, 0.1, -4, { x: 1, y: 0 });
		expect(pose.startsWith("translate(-40px, 10px) perspective(1500px)")).toBe(true);
		expect(pose.endsWith(`rotate3d(0, -1, 0, ${LEAN_MAX_DEG}deg)`)).toBe(true);
	});
});
