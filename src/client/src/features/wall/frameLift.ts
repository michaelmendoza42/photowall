/**
 * A framed photo picked up off the wall. The frame is a rigid body held at
 * one point on its border, where the pointer came onto it (or the tap
 * landed), and its motion is the physics of that: the hand pulls that point
 * out toward the viewer, rising a little early on to unhook the frame from
 * the nail it hangs on; as the hand speeds up the rest of the frame lags by
 * its inertia and swings back, then as the hand slows it swings forward,
 * and the wrist's damping slows it into square. It stays rigid, only tips
 * toward the viewer and back, and never goes behind the wall. The hover
 * does it once (up to the pop's size) and then leans toward the cursor;
 * opening does it again (up to the photo view's).
 *
 * FINAL: Michael signed this motion off on 2026-11-20 ("it's finally perfect
 * after all that fine tuning ... DO NOT CHANGE"). Don't change it, its
 * timing or its feel unless he asks; see the "Final, do not change" rule in
 * docs/product/photo-wall-experience.md.
 */

/** A framed photo's hover pop is at least this much larger than its tile, so the lift has room to read. */
export const FRAMED_HOVER_MIN_SCALE = 1.25;

/**
 * Where the hand holds the frame, across it from its center: -1..1 each
 * way, on its border. The bottom-right corner is { x: 1, y: 1 }.
 */
export interface LiftGrip {
	x: number;
	y: number;
}

export const CORNER_GRIP: LiftGrip = { x: 1, y: 1 };

/**
 * The grip for a pointer that came onto (or tapped) a frame at `point`:
 * right there, pushed out to the frame's border.
 */
export function gripAt(
	frame: { left: number; top: number; width: number; height: number },
	point: { x: number; y: number },
): LiftGrip {
	if (frame.width <= 0 || frame.height <= 0) return CORNER_GRIP;
	const x = Math.max(-1, Math.min(1, ((point.x - frame.left) / frame.width) * 2 - 1));
	const y = Math.max(-1, Math.min(1, ((point.y - frame.top) / frame.height) * 2 - 1));
	const out = Math.max(Math.abs(x), Math.abs(y));
	return out > 0 ? { x: x / out, y: y / out } : CORNER_GRIP;
}
/**
 * How the frame is lifted, tuned in the frame-lift physics playground
 * (Michael, 2026-11-20: "i think heavy frame is it! speed it up by 15%").
 */
export const FRAME_SWING = {
	/** How long the hand takes to bring the held point out, in ms. */
	pullMs: 340,
	/** How quickly the wrist squares it up once the hand arrives, in ms. */
	straightenMs: 360,
	/** The frame's weight against the wrist's strength: heavier hangs back longer. */
	mass: 2.2,
	/** How firmly the wrist holds it square while pulling (0-1). */
	hold: 0.1,
	/** The wrist's damping: about 1 slows into square without passing it. */
	damp: 1.25,
	/** How far the corner rises to unhook it from the nail, as a share of its height. */
	nail: 0.04,
	/** How early in the pull it rises off the nail, as a share of the pull. */
	liftShare: 0.3,
	/** The most it can swing, in degrees. */
	maxSwingDeg: 40,
	/**
	 * The pull swings it as hard as one this far out (as a share of the frame
	 * across) at most: the tuned hover. A frame brought further, such as a
	 * small one popping larger or one opened into the photo view, swings
	 * like that rather than ever harder.
	 */
	maxDrive: 0.65,
};

/** Viewing distance for the lift, in widths of the frame as it hangs on the wall. */
export const LIFT_PERSPECTIVE_WIDTHS = 5;

/** One drawn frame of a lift. */
export interface LiftFrame {
	/** Where in the lift, 0-1 (played at a steady rate: the frames carry the timing). */
	offset: number;
	/** How far the held point has come out from where it started, in px of depth. */
	depth: number;
	/** How far it's raised off the nail, in px (negative is up). */
	rise: number;
	/** How far it's swung, in radians: positive is the held side forward, the far side back. */
	swing: number;
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const smooth01 = (t: number) => {
	const x = Math.min(1, Math.max(0, t));
	return x * x * (3 - 2 * x);
};
/** How often a lift is drawn, in ms. */
const LIFT_FRAME_MS = 1000 / 60;

/**
 * One lift of a `width` × `height` frame held at `grip`, its held point
 * brought `travel` px out toward the viewer. The frame is hinged at the held
 * point: the hand's acceleration swings it through its inertia about the
 * hinge, the wrist pulls it square (more firmly once the hand arrives) and
 * damps it (matched to its weight, so a heavier frame comes up more slowly
 * rather than swinging through square), and the wall stops the far side
 * going behind where it started. Pure: the same lift every time.
 */
export function simulateLift(
	width: number,
	height: number,
	grip: LiftGrip,
	travel: number,
	swing = FRAME_SWING,
): { durationMs: number; frames: LiftFrame[] } {
	const px = (grip.x * width) / 2;
	const py = (grip.y * height) / 2;
	const reach = Math.hypot(px, py) || 1;
	// From the held side to the far side, at right angles to the hinge.
	const across = Math.max(1, (Math.abs(px) / reach) * width + (Math.abs(py) / reach) * height);
	const r = across / 2; // the hinge to the frame's middle
	const inertia = (swing.mass * across * across) / 3; // a slab swinging about one edge
	const wrist = (across * across) / 3; // as strong for every frame
	const wn = ((2 * Math.PI) / (swing.straightenMs / 1000)) * 0.6;
	const maxSwing = (swing.maxSwingDeg * Math.PI) / 180;
	const out = (ms: number) => Math.min(1, Math.max(0, ms / swing.pullMs));
	const depthAt = (ms: number) => travel * ease(out(ms));
	const drive = travel > 0 ? Math.min(1, (swing.maxDrive * across) / travel) : 1;
	const rise = swing.nail * height;
	const riseAt = (ms: number) => {
		if (rise <= 0) return 0;
		const t = out(ms);
		const up = 1 - (1 - Math.min(1, t / swing.liftShare)) ** 3;
		const down = smooth01((t - swing.liftShare) / (1 - swing.liftShare));
		return -rise * up * (1 - down);
	};
	const dt = 0.5; // ms
	let angle = 0;
	let spin = 0; // rad/s
	let settledAt: number | null = null;
	const frames: Omit<LiftFrame, "offset">[] = [];
	const samples: number[] = [];
	for (let ms = 0; ms <= 2500; ms += dt) {
		const accel = (depthAt(ms + 1) - 2 * depthAt(ms) + depthAt(Math.max(0, ms - 1))) * 1e6; // px/s²
		const strength = swing.hold + (1 - swing.hold) * smooth01((ms - 0.6 * swing.pullMs) / swing.straightenMs);
		const torque =
			swing.mass * drive * accel * r * Math.cos(angle) -
			wrist * wn * wn * strength * angle -
			2 * swing.damp * wn * Math.sqrt(wrist * inertia) * spin;
		spin += (torque / inertia) * (dt / 1000);
		angle += spin * (dt / 1000);
		// The wall: the far side stays in front of where it started.
		const wall = Math.min(maxSwing, Math.asin(Math.min(1, Math.max(0, depthAt(ms)) / across)));
		if (angle > wall) {
			angle = wall;
			spin = Math.min(spin, 0);
		}
		if (angle < -maxSwing) {
			angle = -maxSwing;
			spin = Math.max(spin, 0);
		}
		if (ms === 0 || Math.floor(ms / LIFT_FRAME_MS) !== Math.floor((ms - dt) / LIFT_FRAME_MS)) {
			frames.push({ depth: depthAt(ms), rise: riseAt(ms), swing: angle });
			samples.push(ms);
		}
		// Within half a degree of square, slowing: the last of it isn't visible.
		const still = ms > swing.pullMs && Math.abs(angle) < 0.009 && Math.abs(spin) < 0.3;
		if (still && settledAt === null) settledAt = ms;
		if (!still) settledAt = null;
		if (settledAt !== null && ms > settledAt + 30) break;
	}
	// It rests exactly square, out where it ends up.
	frames.push({ depth: travel, rise: 0, swing: 0 });
	samples.push(samples.at(-1)! + LIFT_FRAME_MS);
	const durationMs = samples.at(-1)!;
	return {
		durationMs,
		frames: frames.map((f, i) => ({ ...f, offset: samples[i]! / durationMs })),
	};
}

/**
 * A frame (`width` × `height`, transform origin at its center) held at
 * `grip`, its held point `z` px out toward the viewer and `rise` px up, and
 * swung `swing` radians about the line through the held point at right
 * angles to the center. Every pose of the lift, the lean and the settle uses
 * these same functions, so the frame only ever moves rigidly.
 */
export function liftPose(
	perspectivePx: number,
	width: number,
	height: number,
	grip: LiftGrip,
	z: number,
	swing = 0,
	rise = 0,
): string {
	const px = (grip.x * width) / 2;
	const py = (grip.y * height) / 2;
	const reach = Math.hypot(px, py) || 1;
	return (
		`perspective(${perspectivePx}px) translate3d(${px}px, ${py + rise}px, ${z}px) ` +
		`rotate3d(${py / reach}, ${-px / reach}, 0, ${(swing * 180) / Math.PI}deg) ` +
		`translate3d(${-px}px, ${-py}px, 0px)`
	);
}

/** How far a lifted frame leans toward the cursor at its border, in degrees. */
export const LEAN_MAX_DEG = 7;

/**
 * A lifted frame (`z` px out) leaning toward a cursor at `toward` (-1..1
 * across it from its center): the point under the cursor comes forward,
 * more the further it is from the middle. The same functions as `liftPose`.
 */
export function leanPose(perspectivePx: number, z: number, toward: { x: number; y: number }): string {
	const amount = Math.min(1, Math.hypot(toward.x, toward.y));
	const reach = Math.hypot(toward.x, toward.y) || 1;
	return (
		`perspective(${perspectivePx}px) translate3d(0px, 0px, ${z}px) ` +
		`rotate3d(${toward.y / reach}, ${-toward.x / reach}, 0, ${LEAN_MAX_DEG * amount}deg) ` +
		`translate3d(0px, 0px, 0px)`
	);
}

/**
 * The depth, in px, that makes a frame drawn at its full size look `scale`
 * times that size: through the perspective, z grows it by P / (P - z).
 */
export function depthForScale(perspectivePx: number, scale: number): number {
	return scale > 0 ? perspectivePx * (1 - 1 / scale) : 0;
}

/**
 * A pose of the photo view's frame (laid out at `box`), shifted `shift` px
 * across the screen: `liftPose` behind a plain translate, so the frame can
 * fly from where it hung to the middle as it's lifted. A lean toward the
 * cursor it still had (as `leanPose` takes) is added last, about its middle.
 */
export function flightPose(
	perspectivePx: number,
	box: LiftRect,
	grip: LiftGrip,
	shift: { x: number; y: number },
	z: number,
	swing = 0,
	rise = 0,
	lean: { x: number; y: number } = { x: 0, y: 0 },
): string {
	const amount = Math.min(1, Math.hypot(lean.x, lean.y));
	const reach = Math.hypot(lean.x, lean.y) || 1;
	return (
		`translate(${shift.x}px, ${shift.y}px) ` +
		liftPose(perspectivePx, box.width, box.height, grip, z, swing, rise) +
		` rotate3d(${lean.y / reach}, ${-lean.x / reach}, 0, ${LEAN_MAX_DEG * amount}deg)`
	);
}

/**
 * The transform that draws a box laid out at `box` (center origin) flat
 * over `rect` instead: where the photo view's frame hangs back on the wall,
 * or a swapped-away copy flies to.
 */
export function flatFlightTransform(box: LiftRect, rect: LiftRect): string {
	const sx = box.width > 0 ? rect.width / box.width : 1;
	const sy = box.height > 0 ? rect.height / box.height : 1;
	const dx = rect.left + rect.width / 2 - (box.left + box.width / 2);
	const dy = rect.top + rect.height / 2 - (box.top + box.height / 2);
	return `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
}

/** Hanging it back on the wall. */
export const FRAME_PUT_BACK_MS = 280;

export interface LiftRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** A box `width` × `height` centered on `center`. */
export function centeredBox(
	center: { x: number; y: number },
	size: { width: number; height: number },
): LiftRect {
	return {
		left: center.x - size.width / 2,
		top: center.y - size.height / 2,
		width: size.width,
		height: size.height,
	};
}

/** The rect `t` of the way from `a` to `b`. */
export function lerpLiftRect(a: LiftRect, b: LiftRect, t: number): LiftRect {
	return {
		left: a.left + (b.left - a.left) * t,
		top: a.top + (b.top - a.top) * t,
		width: a.width + (b.width - a.width) * t,
		height: a.height + (b.height - a.height) * t,
	};
}

export interface WallTileSpot {
	/** The rendered tile's key, which the wall leaves bare while it is lifted. */
	key: string | null;
	rect: LiftRect;
}

/**
 * Where a photo hangs on screen: its wall tile (one copy of it, the
 * nearest `near` when it hangs more than once), or null when no copy is
 * on screen.
 */
export function findWallTile(
	photoId: string,
	near: { x: number; y: number } = {
		x: window.innerWidth / 2,
		y: window.innerHeight / 2,
	},
): WallTileSpot | null {
	const tiles = document.querySelectorAll<HTMLElement>(
		`[data-testid="wall-photo-tile"][data-photo-id="${CSS.escape(photoId)}"]`,
	);
	let best: WallTileSpot | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const tile of tiles) {
		const r = tile.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) continue;
		if (r.right < 0 || r.bottom < 0 || r.left > window.innerWidth || r.top > window.innerHeight) {
			continue;
		}
		const distance = Math.hypot(
			r.left + r.width / 2 - near.x,
			r.top + r.height / 2 - near.y,
		);
		if (distance < bestDistance) {
			bestDistance = distance;
			best = {
				key: tile.dataset["tileKey"] ?? null,
				rect: { left: r.left, top: r.top, width: r.width, height: r.height },
			};
		}
	}
	return best;
}

/**
 * Width / height of the frame a photo hangs in on the wall (its copy
 * nearest the middle of the screen), which can differ a little from the
 * photo's own where the mat takes up the difference; null when no copy
 * is rendered.
 */
export function wallTileAspect(photoId: string): number | null {
	const tiles = document.querySelectorAll<HTMLElement>(
		`[data-testid="wall-photo-tile"][data-photo-id="${CSS.escape(photoId)}"]`,
	);
	let best: number | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const tile of tiles) {
		const r = tile.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) continue;
		const distance = Math.hypot(
			r.left + r.width / 2 - window.innerWidth / 2,
			r.top + r.height / 2 - window.innerHeight / 2,
		);
		if (distance < bestDistance) {
			bestDistance = distance;
			best = r.width / r.height;
		}
	}
	return best;
}

/** Where the rendered tile `key` is on screen now, or null when it isn't rendered. */
export function wallTileRect(key: string): LiftRect | null {
	const tile = document.querySelector<HTMLElement>(
		`[data-testid="wall-photo-tile"][data-tile-key="${CSS.escape(key)}"]`,
	);
	if (!tile) return null;
	const r = tile.getBoundingClientRect();
	return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/**
 * Where a just-clicked photo is lifted from, and where the hand holds it:
 * its hover pop, held where the hover took hold, when there is one;
 * otherwise its tile nearest `near` (the tap), held where it was tapped.
 */
export function pickUpOrigin(
	photoId: string,
	near: { x: number; y: number } | null,
): {
	rect: LiftRect;
	tileKey: string | null;
	grip: LiftGrip;
	/** How it was leaning toward the cursor, as `leanTransform` takes. */
	lean?: { x: number; y: number };
} | null {
	const pop = document.querySelector<HTMLElement>(
		`[data-testid="wall-hover-preview"][data-photo-id="${CSS.escape(photoId)}"]`,
	);
	if (pop) {
		const lean = {
			x: Number(pop.dataset["leanX"] ?? 0),
			y: Number(pop.dataset["leanY"] ?? 0),
		};
		const rect = {
			left: Number.parseFloat(pop.style.getPropertyValue("--hover-preview-left")) || 0,
			top: Number.parseFloat(pop.style.getPropertyValue("--hover-preview-top")) || 0,
			width: pop.offsetWidth,
			height: pop.offsetHeight,
		};
		const tile = findWallTile(photoId, {
			x: rect.left + rect.width / 2,
			y: rect.top + rect.height / 2,
		});
		const grip = {
			x: Number(pop.dataset["gripX"] ?? CORNER_GRIP.x),
			y: Number(pop.dataset["gripY"] ?? CORNER_GRIP.y),
		};
		return { rect, tileKey: tile?.key ?? null, grip, lean };
	}
	const tile = findWallTile(photoId, near ?? undefined);
	return tile
		? { rect: tile.rect, tileKey: tile.key, grip: near ? gripAt(tile.rect, near) : CORNER_GRIP }
		: null;
}
