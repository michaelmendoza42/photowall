// Where framed photos hang on screen, read from the wall's DOM tiles and
// its hover pop: the photo view's pick-up starts and ends there. The
// physics of the lift itself is features/layout/frameLift.ts.

import {
	CORNER_GRIP,
	gripAt,
	type LiftGrip,
	type LiftRect,
} from "../features/layout/frameLift.js";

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
