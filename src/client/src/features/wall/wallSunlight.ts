/**
 * Where the window's rays of sunlight sit on screen. The rays are painted
 * on the wall itself, so they pan and zoom with the photos: one ray per
 * tile of wall, repeated across the loop. Each ray is endless along its
 * slant, so scrolling up or down follows it (it slides sideways) rather
 * than running off its end. Tile widths divide the world evenly, and the
 * slant is tuned so a ray rejoins itself across the vertical loop too.
 */

/** About how far apart, in world units, neighbouring rays fall. */
export const SUNLIGHT_TILE_WIDTH = 1200;
/** Sideways run per unit down: rays lean down and to the left, about 26°. */
const SUNLIGHT_SLOPE = Math.tan((26 * Math.PI) / 180);

export interface SunlightTileInput {
	/** Camera position in world units (wrapped or not). */
	cameraX: number;
	cameraY: number;
	worldWidth: number;
	worldHeight: number;
	zoom: number;
}

export interface SunlightTile {
	/** CSS pixel width of one ray's tile. */
	width: number;
	/** Background offset across the rays, in CSS pixels. */
	offsetX: number;
	/** Skew of the ray layer, in degrees (negative leans down-left). */
	skewDeg: number;
}

function tileSpan(period: number, target: number): number {
	if (!(period > 0)) return target;
	return period / Math.max(1, Math.round(period / target));
}

/** A slope near 26° whose sideways run over one vertical loop is whole tiles. */
function loopSlope(worldHeight: number, span: number): number {
	if (!(worldHeight > 0)) return SUNLIGHT_SLOPE;
	const tiles = Math.max(1, Math.round((worldHeight * SUNLIGHT_SLOPE) / span));
	const slope = (tiles * span) / worldHeight;
	// A very short wall can't rejoin at a sensible angle; accept the seam.
	return slope > 1.2 ? SUNLIGHT_SLOPE : slope;
}

function wrapInto(value: number, span: number): number {
	return ((value % span) + span) % span;
}

export function sunlightTile(input: SunlightTileInput): SunlightTile {
	const zoom = input.zoom > 0 ? input.zoom : 1;
	const span = tileSpan(input.worldWidth, SUNLIGHT_TILE_WIDTH);
	const slope = loopSlope(input.worldHeight, span);
	// A ray is a line X + slope·Y = constant on the wall; the layer is skewed
	// by the same slope, so offsetting it by the camera's position along that
	// coordinate keeps every ray fixed to the wall.
	const along = input.cameraX + input.cameraY * slope;
	return {
		width: span * zoom,
		offsetX: -wrapInto(along, span) * zoom,
		skewDeg: -(Math.atan(slope) * 180) / Math.PI,
	};
}
