import { MAX_WALL_ZOOM, MIN_WALL_ZOOM } from "../../lib/zoomInput.js";

// Temporary: shows the live wall zoom while Michael picks the zoom limits.
export function ZoomDebugReadout(props: { zoom: number; minZoom?: number }): JSX.Element {
	return (
		<div
			aria-hidden="true"
			style={{
				position: "fixed",
				left: "1rem",
				bottom: "1rem",
				zIndex: 30,
				padding: "0.4rem 0.6rem",
				borderRadius: "0.4rem",
				background: "rgba(20, 17, 15, 0.82)",
				color: "#ece6dc",
				font: "13px/1.3 ui-monospace, monospace",
				pointerEvents: "none",
			}}
		>
			zoom {props.zoom.toFixed(2)}×
			<br />
			range {Number((props.minZoom ?? MIN_WALL_ZOOM).toFixed(2))}–{MAX_WALL_ZOOM}
		</div>
	);
}
