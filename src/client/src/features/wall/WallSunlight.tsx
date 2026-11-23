import type { CSSProperties } from "react";
import { sunlightTile, type SunlightTileInput } from "./wallSunlight.js";

/**
 * Off for now: repainting its masked, blended layers on every pan frame
 * made panning lag (Michael, 2026-11-22, with it off: "seems better", then
 * 2026-11-23: "don't need the sunlight back for now"). To bring it back,
 * move it by transform instead of repainting it each frame.
 */
const SUNLIGHT_ON = false;

/**
 * Sunlight over a hung wall. The warm wash and the room's shade stay with
 * the screen; the window's rays are on the wall and move with it.
 */
export function WallSunlight(props: SunlightTileInput) {
	if (!SUNLIGHT_ON) return null;
	const tile = sunlightTile(props);
	const style = {
		"--sun-tile-w": `${tile.width}px`,
		"--sun-tile-x": `${tile.offsetX}px`,
		"--sun-skew": `${tile.skewDeg}deg`,
	} as CSSProperties;
	return (
		<div className="wall-sunlight" aria-hidden="true" data-testid="wall-sunlight" style={style}>
			<div className="wall-sunlight__window">
				<div className="wall-sunlight__panes" />
			</div>
		</div>
	);
}
