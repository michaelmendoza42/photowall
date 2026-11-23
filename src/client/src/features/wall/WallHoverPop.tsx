import { useLayoutEffect, useRef, useState } from "react";
import type { PhotoQueryRecord } from "../../../../shared/api/photos.js";
import type { PreviewRect } from "../layout/hoverPreview.js";
import {
	resolveWallMediaSource,
	type WallMediaSourceResolver,
} from "../../lib/mediaSourceResolver.js";
import { variantForDrawnSize, wallPixelRatio } from "./pixiScene.js";
import { galleryFrameDataUrl } from "../../lib/frameCanvas.js";
import { tileFrameGeometry } from "../layout/featuredFrames.js";
import type { TileFrame } from "./useRadialWallLayout.js";
import { CORNER_GRIP, LIFT_PERSPECTIVE_WIDTHS, depthForScale, leanPose, liftPose, simulateLift, type LiftGrip } from "../layout/frameLift.js";
import { FrameSides } from "../../lib/FrameSides.js";

export interface WallHoverPopState extends PreviewRect {
	photo: PhotoQueryRecord;
	/** The photo as drawn on the wall, which a framed pop lifts from. */
	tile?: PreviewRect;
	/** Where the hand holds a framed pop: where the pointer came onto it. */
	grip?: LiftGrip;
}

/**
 * Each framed pop's last pose while it leaned toward the cursor, so its
 * settling copy sinks back to the wall from there rather than from square.
 */
const lastLean = new Map<string, string>();
/** How quickly a lifted frame's lean catches up with the cursor, in ms. */
const LEAN_EASE_MS = 90;
const POP_POSITION = "translate3d(var(--hover-preview-left, 0px), var(--hover-preview-top, 0px), 0)";

/**
 * The hovered photo lifted slightly above the wall with a drop shadow. The
 * thumbnail (already in the browser cache from the wall) shows at once; a
 * tier sharp enough for the popped size loads over it.
 */
/** Matches the `wall-hover-settle` keyframe duration in global.css. */
export const HOVER_SETTLE_MS = 140;
/** A clear followed this quickly by a new hover is a move to a neighbour. */
const HANDOFF_WINDOW_MS = 50;

/**
 * The live hover pop plus any photo settling back after the pointer moved
 * on to a neighbour. Each photo gets its own element so the pop-in plays
 * for every photo, not just the first. A pop cleared for any other reason
 * (wheel, drag, modal) vanishes at once: the wall is about to move and a
 * lingering pop would come loose from its tile. A photo already settling
 * finishes its short settle.
 */
export function WallHoverPopLayer(props: {
	preview: WallHoverPopState | null;
	mediaSourceResolver?: WallMediaSourceResolver;
	/** Framed tiles' frames, which they keep, scaled up, when popped. */
	tileFrames?: ReadonlyMap<string, TileFrame>;
	/** A spaced wall: its unframed photos are canvases, lifted as frames are. */
	canvasWrap?: boolean;
}): JSX.Element {
	const { preview, mediaSourceResolver, tileFrames, canvasWrap = false } = props;
	const [settling, setSettling] = useState<WallHoverPopState[]>([]);
	const lastRef = useRef<WallHoverPopState | null>(null);
	// Moving straight onto a neighbour clears the hover (leave) and sets it
	// again (enter) in back-to-back events, so remember a just-cleared pop
	// briefly to recognise that hand-off.
	const clearedRef = useRef<{ pop: WallHoverPopState; at: number } | null>(
		null,
	);

	useLayoutEffect(() => {
		const last = lastRef.current;
		lastRef.current = preview;
		if (!preview) {
			clearedRef.current = last ? { pop: last, at: performance.now() } : null;
			return;
		}
		const cleared = clearedRef.current;
		clearedRef.current = null;
		const previous =
			last ??
			(cleared && performance.now() - cleared.at <= HANDOFF_WINDOW_MS
				? cleared.pop
				: null);
		if (!previous || previous.photo.id === preview.photo.id) return;
		if (prefersReducedMotion()) return;
		setSettling((prev) => [
			...prev.filter(
				(p) =>
					p.photo.id !== previous.photo.id && p.photo.id !== preview.photo.id,
			),
			previous,
		]);
		window.setTimeout(
			() => setSettling((prev) => prev.filter((p) => p !== previous)),
			HOVER_SETTLE_MS,
		);
	}, [preview]);

	return (
		<>
			{settling.map((p) => (
				<WallHoverPop
					key={`settle:${p.photo.id}`}
					preview={p}
					settling
					frame={tileFrames?.get(p.photo.id)}
					canvas={canvasWrap}
					mediaSourceResolver={mediaSourceResolver}
				/>
			))}
			{preview && (
				<WallHoverPop
					key={preview.photo.id}
					preview={preview}
					frame={tileFrames?.get(preview.photo.id)}
					canvas={canvasWrap}
					mediaSourceResolver={mediaSourceResolver}
				/>
			)}
		</>
	);
}

export function WallHoverPop(props: {
	preview: WallHoverPopState;
	settling?: boolean;
	/** A framed tile's frame: the pop shows the photo uncropped in it. */
	frame?: TileFrame;
	/** An unframed photo hung as a gallery-wrapped canvas: lifted like a frame. */
	canvas?: boolean;
	mediaSourceResolver?: WallMediaSourceResolver;
}): JSX.Element {
	const { preview, settling = false, frame, mediaSourceResolver } = props;
	const canvas = !frame && props.canvas === true;
	const lifted = frame !== undefined || canvas;
	const { photo } = preview;
	const popRef = useRef<HTMLDivElement | null>(null);
	const latest = useRef(preview);
	latest.current = preview;
	// A framed photo grows by being picked up off the wall (simulateLift):
	// held where the pointer came onto it, that point is pulled out, rising
	// off the nail, the rest of the frame swinging back by its weight and
	// then forward into square, flat at the pop's size. Then it leans toward
	// the cursor while hovered, a glare sliding across its glass. A spaced
	// wall's unframed photo comes out the same way but flat: no swing, rise
	// or lean, just the pull in to the pop's size.
	useLayoutEffect(() => {
		const el = popRef.current;
		if (!el || !lifted || prefersReducedMotion()) return undefined;
		if (settling) {
			const from = canvas
				? `${POP_POSITION} ${hoverPoses(preview).full}`
				: lastLean.get(photo.id);
			lastLean.delete(photo.id);
			if (!from) return undefined;
			const drop = el.animate(
				[
					{ transform: from },
					{
						transform: `${POP_POSITION} ${hoverPoses(preview).flat}`,
						boxShadow: "0 0 0 rgba(0, 0, 0, 0), 0 0 0 rgba(0, 0, 0, 0)",
					},
				],
				{ duration: HOVER_SETTLE_MS, easing: "ease-in", fill: "forwards" },
			);
			return () => drop.cancel();
		}
		const { keyframes, durationMs } = hoverLiftKeyframes(preview, canvas);
		const lift = el.animate(keyframes, { duration: durationMs, id: "wall-hover-lift" });
		if (canvas) return () => lift.cancel();
		const { perspectivePx } = hoverPoses(preview);
		let toward = { x: 0, y: 0 };
		const now = { x: 0, y: 0 };
		let frameId = 0;
		const onPointerMove = (event: PointerEvent) => {
			const rest = latest.current;
			if (rest.width <= 0 || rest.height <= 0) return;
			const clamp = (v: number) => Math.max(-1, Math.min(1, v));
			toward = {
				x: clamp(((event.clientX - rest.left) / rest.width) * 2 - 1),
				y: clamp(((event.clientY - rest.top) / rest.height) * 2 - 1),
			};
		};
		window.addEventListener("pointermove", onPointerMove);
		const glare = el.querySelector<HTMLElement>(".wall-hover-preview__glare");
		lift.onfinish = () => {
			let last = performance.now();
			const follow = (time: number) => {
				const k = 1 - Math.exp(-(time - last) / LEAN_EASE_MS);
				last = time;
				now.x += (toward.x - now.x) * k;
				now.y += (toward.y - now.y) * k;
				const pose = `${POP_POSITION} ${leanPose(perspectivePx, 0, now)}`;
				el.style.transform = pose;
				el.dataset["leanX"] = now.x.toFixed(4);
				el.dataset["leanY"] = now.y.toFixed(4);
				lastLean.set(photo.id, pose);
				if (glare) {
					glare.style.opacity = String(0.25 + 0.55 * Math.min(1, Math.hypot(now.x, now.y)));
					glare.style.setProperty("--glare-x", `${50 - now.x * 45}%`);
					glare.style.setProperty("--glare-y", `${50 - now.y * 45}%`);
				}
				frameId = requestAnimationFrame(follow);
			};
			frameId = requestAnimationFrame(follow);
		};
		return () => {
			lift.cancel();
			cancelAnimationFrame(frameId);
			window.removeEventListener("pointermove", onPointerMove);
		};
		// Played once as the pop appears; later moves (the hover slide) keep it.
	}, []);
	const geometry = frame
		? tileFrameGeometry({ x: 0, y: 0, width: preview.width, height: preview.height }, photo, frame)
		: null;
	const inner = geometry?.photo ?? null;
	const variant = variantForDrawnSize(
		Math.max(inner?.width ?? preview.width, inner?.height ?? preview.height) *
			wallPixelRatio(),
		Math.max(photo.width, photo.height) || null,
	);
	const thumbSrc = resolveWallMediaSource(photo, "thumb", mediaSourceResolver);
	// Curator only (only the curator's records carry review state).
	const reviewMark = photo.review?.flags.includes("manual")
		? "flagged"
		: photo.review?.processed
			? "processed"
			: null;
	const className = [
		"wall-hover-preview",
		settling ? "wall-hover-preview--settling" : "",
		lifted ? "wall-hover-preview--framed" : "",
		canvas ? "wall-hover-preview--canvas" : "",
	]
		.filter(Boolean)
		.join(" ");
	const image = (
		<img
			className="wall-hover-preview__img"
			data-testid="wall-hover-preview-image"
			data-media-variant={variant}
			src={resolveWallMediaSource(photo, variant, mediaSourceResolver)}
			alt=""
			draggable={false}
		/>
	);

	return (
		<div
			className={className}
			ref={popRef}
			data-testid={settling ? "wall-hover-preview-settling" : "wall-hover-preview"}
			data-photo-id={photo.id}
			data-frame={frame?.style}
			data-mat={frame?.mat}
			data-canvas={canvas ? "true" : undefined}
			data-grip-x={lifted ? (preview.grip ?? CORNER_GRIP).x : undefined}
			data-grip-y={lifted ? (preview.grip ?? CORNER_GRIP).y : undefined}
			style={
				{
					width: preview.width,
					height: preview.height,
					"--hover-preview-left": `${preview.left}px`,
					"--hover-preview-top": `${preview.top}px`,
					...(lifted ? hoverLiftStyle(preview) : {}),
					backgroundImage:
						frame && geometry
							? `url("${galleryFrameDataUrl(frame, preview.width, preview.height, geometry)}")`
							: `url("${thumbSrc}")`,
				} as unknown as React.CSSProperties
			}
		>
			{frame && geometry && <FrameSides
					style={frame.style}
					moulding={geometry.moulding}
					shortSide={Math.min(preview.width, preview.height)}
				/>}
			{inner ? (
				<div
					className="wall-hover-preview__framed-photo"
					style={{
						left: inner.x,
						top: inner.y,
						width: inner.width,
						height: inner.height,
						backgroundImage: `url("${thumbSrc}")`,
					}}
				>
					{image}
				</div>
			) : (
				image
			)}
			{frame && <div className="wall-hover-preview__glare" />}
			{reviewMark && (
				<span
					className="wall-hover-preview__review"
					data-testid="wall-hover-review"
					data-mark={reviewMark}
					title={reviewMark === "flagged" ? "Flagged for review" : "Processed"}
				>
					{reviewMark === "flagged" ? "⚑" : "✓"}
				</span>
			)}
		</div>
	);
}

/** The pop's size on the wall, as a share of its full size. */
function onWallScale(preview: WallHoverPopState): number {
	return preview.tile && preview.width > 0 ? preview.tile.width / preview.width : 1;
}

/**
 * The framed pop's viewing distance (a few widths of the frame as it hangs
 * on the wall, so every frame swings alike), and its poses at rest
 * (`--hover-lift-full`) and flat at its size on the wall
 * (`--hover-lift-flat`, which it settles back to).
 */
function hoverPoses(preview: WallHoverPopState) {
	const { width, height } = preview;
	const grip = preview.grip ?? CORNER_GRIP;
	const onWall = onWallScale(preview);
	const perspectivePx = LIFT_PERSPECTIVE_WIDTHS * width * onWall;
	const wallDepth = depthForScale(perspectivePx, onWall);
	return {
		perspectivePx,
		wallDepth,
		full: liftPose(perspectivePx, width, height, grip, 0),
		flat: liftPose(perspectivePx, width, height, grip, wallDepth),
	};
}

function hoverLiftStyle(preview: WallHoverPopState): Record<string, string> {
	const { full, flat } = hoverPoses(preview);
	return { "--hover-lift-full": full, "--hover-lift-flat": flat };
}

/**
 * The hover lift as keyframes: from flat on the wall, held where the
 * pointer came on, out to flat at full size, as the physics plays it.
 */
function hoverLiftKeyframes(
	preview: WallHoverPopState,
	flat = false,
): { keyframes: Keyframe[]; durationMs: number } {
	const { width, height } = preview;
	const grip = preview.grip ?? CORNER_GRIP;
	const { perspectivePx, wallDepth } = hoverPoses(preview);
	const lift = simulateLift(width, height, grip, -wallDepth);
	return {
		durationMs: lift.durationMs,
		keyframes: lift.frames.map(({ offset, depth, rise, swing }, i) => ({
			offset,
			transform: `${POP_POSITION} ${flat
				? liftPose(perspectivePx, width, height, grip, wallDepth + depth)
				: liftPose(perspectivePx, width, height, grip, wallDepth + depth, swing, rise)}`,
			...(i === 0 ? { boxShadow: "0 0 0 rgba(0, 0, 0, 0), 0 0 0 rgba(0, 0, 0, 0)" } : {}),
		})),
	};
}

function prefersReducedMotion(): boolean {
	return (
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}
