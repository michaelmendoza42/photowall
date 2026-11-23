import { frameDepth, frameSideColor } from "../features/layout/featuredFrames.js";
import type { FrameStyle } from "../../../shared/api/curation.js";

/**
 * A frame's four sides, standing back from its face toward the wall, so a
 * lifted frame is a solid object rather than a flat picture. They are
 * hidden behind its face while it is square to the viewer; the ones by the
 * held edge come into view as it hangs back from wherever it's held. The
 * parent must keep 3D (preserve-3d).
 */
export function FrameSides(props: {
	style: FrameStyle;
	/** The moulding's width, in CSS px, which the depth follows. */
	moulding: number;
	/** The frame's shorter side, in CSS px, which caps the depth. */
	shortSide: number;
}): JSX.Element {
	// Gallery frames run deeper than their moulding is wide.
	const depth = Math.min(
		props.shortSide * 0.14,
		Math.max(8, props.moulding * 3 * frameDepth(props.style)),
	);
	const color = frameSideColor(props.style);
	return (
		<>
			{(["top", "bottom"] as const).map((side) => (
				<div
					key={side}
					className={`frame-side frame-side--${side}`}
					data-testid="frame-side"
					style={{ height: depth, backgroundColor: color }}
				/>
			))}
			{(["left", "right"] as const).map((side) => (
				<div
					key={side}
					className={`frame-side frame-side--${side}`}
					data-testid="frame-side"
					style={{ width: depth, backgroundColor: color }}
				/>
			))}
		</>
	);
}
