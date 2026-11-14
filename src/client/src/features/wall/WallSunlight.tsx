import type { CSSProperties } from "react";
import { sunlightTile, type SunlightTileInput } from "./wallSunlight.js";

/**
 * Sunlight over a hung wall. The warm wash and the room's shade stay with
 * the screen; the window's rays are on the wall and move with it.
 */
export function WallSunlight(props: SunlightTileInput) {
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
