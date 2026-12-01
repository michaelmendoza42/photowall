import type { RandomFramePool, WallSpacing } from "../../../../shared/api/curation.js";
import {
	type MutableRefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { shouldLoadNextPage } from "./dynamicLoading.js";
import {
	collectFirstAppearancePhotoIds,
	rememberSeenPhotoIds,
} from "./appearanceTracking.js";
import {
	computeHoverPopRect,
	HOVER_RESUME_AFTER_WHEEL_MS,
} from "../layout/hoverPreview.js";
import { WallHoverPopLayer } from "./WallHoverPop.js";
import { FRAMED_HOVER_MIN_SCALE, gripAt, type LiftGrip } from "../layout/frameLift.js";
import { useHoverCursorPan } from "./useHoverCursorPan.js";
import { useWallFocusNavigator } from "./useWallFocusNavigator.js";
import { openingZoom, useCenterCameraOnLayout, useTileFrames, useRadialWallLayout } from "./useRadialWallLayout.js";
import { useOverviewPrefetch } from "./useOverviewPrefetch.js";
import { useCameraGlide } from "../../lib/useCameraGlide.js";
import type { WallFocusNavigator } from "./focusNavigation.js";
import { PixiWallSurface } from "./PixiWallSurface.js";
import { wallPixelRatio, wallUsesMiniThumbnails, type PixiSceneTileInput } from "./pixiScene.js";
import type { IntroWallSource } from "./intro/introSprites.js";
import { WallSunlight } from "./WallSunlight.js";
import { WallZoomControls } from "./WallZoomControls.js";
import { ZoomDebugReadout } from "./ZoomDebugReadout.js";
import { useTouchPinchZoom } from "./useTouchPinchZoom.js";
import {
	clampZoom,
	DEFAULT_WALL_ZOOM,
	MIN_WALL_ZOOM,
	zoomFloor,
	stepZoom,
	wheelZoom,
	zoomAnchorDelta,
	type ScreenPoint,
} from "../../lib/zoomInput.js";
import { useRafCameraPublisher } from "./useRafCameraPublisher.js";
import { usePanMomentum } from "./usePanMomentum.js";
import {
	createDragMomentumSample,
	dragMomentumAtRelease,
	sampleDragMomentum,
	type DragMomentumSample,
} from "./dragMomentum.js";
import {
	DRAG_THRESHOLD_PX,
	hasCrossedThreshold,
	type DragOrigin,
} from "./dragGesture.js";
import {
	projectSingleStreamSceneModel,
	type SingleStreamSceneRow,
	type SingleStreamSceneTile,
} from "./singleStreamSceneModel.js";
import type { PhotoQueryRecord } from "../../../../shared/api/photos.js";
import { DEFAULT_OVERSCAN, type LayoutOverscan } from "../../state/layout.js";
import {
	resolveWallMediaSource,
	type WallMediaSourceResolver,
} from "../../lib/mediaSourceResolver.js";
import {
	panBy,
	withViewport,
	withWorldBounds,
	type CameraState,
} from "../../state/camera.js";
import type { WallDragState, WallStats } from "./WallCanvas.js";

/** How close the bottom edge must get to the frontier before we fetch. */
const FRONTIER_THRESHOLD_PX = 800;

export interface SingleStreamWallViewProps {
	photos: readonly PhotoQueryRecord[];
	/**
	 * Where the wall publishes itself as it stands, for the 3D walkthroughs
	 * (see features/wall/intro): a getter that reads its latest layout, camera and
	 * tile decorations.
	 */
	walkSourceRef?: MutableRefObject<(() => IntroWallSource | null) | null>;
	/** Changes when the viewer picks different albums; the wall then reopens on its center. */
	selectionKey?: string;
	hasNextPage: boolean;
	isFetchingNextPage: boolean;
	onLoadMore: () => void;
	overscan?: LayoutOverscan;
	onStatsChange?: (stats: WallStats) => void;
	camera: CameraState;
	onCameraChange: (next: CameraState) => void;
	onDragStateChange?: (state: WallDragState) => void;
	activeAlbumAreaCount?: number;
	/** Returns true when it opened the photo view, which then decides when the hover pop goes. */
	onPhotoOpen?: (photo: PhotoQueryRecord) => boolean | void;
	isModalOpen?: boolean;
	/**
	 * True while the photo view is opening and hasn't yet taken the photo
	 * from its hover pop (it lifts a framed photo on from there): the pop
	 * stays up until then, so no frame ever shows neither.
	 */
	keepHoverPop?: boolean;
	/** Receives the focused view's next/previous handle for this wall. */
	focusNavigatorRef?: React.MutableRefObject<WallFocusNavigator | null>;
	/** Tiles picked up into the photo view: their spots on the wall show bare. */
	liftedTileKeys?: readonly string[];
	dragThresholdPx?: number;
	mediaSourceResolver?: WallMediaSourceResolver;
	/** Featured photos to draw as their album's hero tile. */
	featuredPhotoIds?: ReadonlySet<string>;
	/** Edge to edge, spaced apart, or spaced apart in frames. */
	spacing?: WallSpacing;
	/** Which frames photos without a picked frame hang in. */
	randomFrames?: RandomFramePool;
	/** Featured photos hang framed on walls without frames too. */
	featuredFrames?: boolean;
}

interface ActiveDrag {
	pointerId: number;
	pointerType: string;
	origin: DragOrigin;
	lastX: number;
	lastY: number;
	crossedThreshold: boolean;
	momentum: DragMomentumSample;
}

interface HoverPreviewState {
	photo: PhotoQueryRecord;
	left: number;
	top: number;
	width: number;
	height: number;
	/** The photo as drawn on the wall, which the pop grows from. */
	tile: { left: number; top: number; width: number; height: number };
	/** That rendered tile, whose spot a framed pop leaves bare as it lifts. */
	tileKey: string | null;
	/** Where the hand holds a framed pop: where the pointer came onto it. */
	grip: LiftGrip;
}

interface RenderedTileInstance extends SingleStreamSceneTile {
	shouldFadeOnMount: boolean;
}

interface RenderedRowInstance extends Omit<SingleStreamSceneRow, "tiles"> {
	tiles: RenderedTileInstance[];
}

export function SingleStreamWallView(
	props: SingleStreamWallViewProps,
): JSX.Element {
	const {
		photos,
		hasNextPage,
		isFetchingNextPage,
		onLoadMore,
		overscan = DEFAULT_OVERSCAN,
		onStatsChange,
		camera,
		onCameraChange,
		onDragStateChange,
		activeAlbumAreaCount = 1,
		onPhotoOpen,
		isModalOpen = false,
		keepHoverPop = false,
		liftedTileKeys = NO_LIFTED_TILES,
		focusNavigatorRef,
		selectionKey = "",
		dragThresholdPx = DRAG_THRESHOLD_PX,
		mediaSourceResolver,
		featuredPhotoIds,
		spacing = "none",
		randomFrames = "standard",
		walkSourceRef,
		featuredFrames = true,
	} = props;

	const containerRef = useRef<HTMLDivElement | null>(null);
	const dragRef = useRef<ActiveDrag | null>(null);
	const pressedPhotoIdRef = useRef<string | null>(null);
	const seenPhotoIdsRef = useRef<Set<string>>(new Set());


	const cameraRef = useRef(camera);
	const {
		publish: publishCamera,
		flush: flushCamera,
		isEcho: isPublishedCamera,
	} = useRafCameraPublisher(onCameraChange);
	const {
		startWheel: startWheelMomentum,
		startDrag: startDragMomentum,
		cancel: cancelPanMomentum,
		isActive: isPanMomentumActive,
	} = usePanMomentum({ cameraRef, publishCamera, flushCamera });
	const {
		glideTo: glideCameraTo,
		cancel: cancelFocusGlide,
		isActive: isFocusGlideActive,
	} = useCameraGlide({ cameraRef, publishCamera, flushCamera });

	const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
	const [dragActive, setDragActive] = useState(false);
	const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(
		null,
	);
	const [zoom, setZoom] = useState(DEFAULT_WALL_ZOOM);

	// The live zoom. Its writers (applyZoom, and a selection opening at its
	// own zoom) update it with the state, so handlers see each step at once.
	// Never copy the state back into it:
	// a render that lands after a newer step would restore an older zoom,
	// and the next step would apply its pivot a second time (the wall
	// jumped mid-zoom when wheel events came faster than renders).
	const zoomRef = useRef(zoom);
	/** The furthest out this wall zooms (see `zoomFloor`). */
	const minZoomRef = useRef(MIN_WALL_ZOOM);

	const hoverPreviewRef = useRef<HoverPreviewState | null>(null);
	hoverPreviewRef.current = hoverPreview;
	const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
	const lastWheelAtRef = useRef(Number.NEGATIVE_INFINITY);
	const {
		schedule: scheduleHoverPan,
		cancel: cancelHoverPan,
		release: releaseHoverPan,
		isActive: isHoverPanActive,
	} = useHoverCursorPan({
		cameraRef,
		zoomRef,
		publishCamera,
		flushCamera,
		// Whether to slide depends on the photo on the wall being fully in
		// view, not its (larger) pop.
		getHoverRect: () => hoverPreviewRef.current?.tile ?? null,
		getCursor: () => lastPointerRef.current,
		shiftHoverRect: (dx, dy) =>
			setHoverPreview((prev) =>
				prev
					? {
							...prev,
							left: prev.left + dx,
							top: prev.top + dy,
							tile: { ...prev.tile, left: prev.tile.left + dx, top: prev.tile.top + dy },
						}
					: prev,
			),
	});
	// Losing hover (leave, drag, wheel, pinch, modal) stops any hover slide.
	useEffect(() => {
		if (!hoverPreview) releaseHoverPan();
	}, [hoverPreview, releaseHoverPan]);
	useEffect(() => {
		// Our own publishes reach React a frame late; the live ref is already
		// ahead of them. While a drag or glide is moving the camera, outside
		// updates (resize, newly loaded rows) only bring new bounds; rebasing
		// the live position onto them avoids rewinding a frame.
		if (isPublishedCamera(camera)) return;
		const live = cameraRef.current;
		cameraRef.current =
			dragRef.current ||
			isPanMomentumActive() ||
			isHoverPanActive() ||
			isFocusGlideActive()
				? withWorldBounds(withViewport(live, camera.viewport), camera.world)
				: camera;
	}, [
		camera,
		isFocusGlideActive,
		isHoverPanActive,
		isPanMomentumActive,
		isPublishedCamera,
	]);
	const handlePinchStart = useCallback(() => {
		cancelPanMomentum();
		cancelFocusGlide();
		const drag = dragRef.current;
		if (!drag) return;
		drag.crossedThreshold = true;
		drag.momentum = createDragMomentumSample(performance.now());
		pressedPhotoIdRef.current = null;
		setHoverPreview(null);
	}, [cancelFocusGlide, cancelPanMomentum]);
	// The wall scales from its top-left, so every zoom also moves the camera
	// to keep the world point under the pinch, cursor or screen center fixed.
	const applyZoom = useCallback(
		(nextZoom: number, before: ScreenPoint, after: ScreenPoint = before) => {
			const fromZoom = zoomRef.current;
			if (nextZoom === fromZoom && before.x === after.x && before.y === after.y) {
				return;
			}
			const next = panBy(
				cameraRef.current,
				zoomAnchorDelta(fromZoom, nextZoom, before, after),
			);
			cameraRef.current = next;
			publishCamera(next);
			// Same React batch as the zoom, so no frame shows the unpivoted zoom.
			flushCamera();
			zoomRef.current = nextZoom;
			setZoom(nextZoom);
		},
		[flushCamera, publishCamera],
	);
	useTouchPinchZoom(
		containerRef,
		zoomRef,
		applyZoom,
		handlePinchStart,
		minZoomRef,
	);

	const dragStateChangeRef = useRef(onDragStateChange);
	useEffect(() => {
		dragStateChangeRef.current = onDragStateChange;
	}, [onDragStateChange]);

	const photoOpenRef = useRef(onPhotoOpen);
	useEffect(() => {
		photoOpenRef.current = onPhotoOpen;
	}, [onPhotoOpen]);

	const photosById = useMemo(() => {
		const map = new Map<string, PhotoQueryRecord>();
		for (const photo of photos) map.set(photo.id, photo);
		return map;
	}, [photos]);

	useLayoutEffect(() => {
		const el = containerRef.current;
		if (!el) return undefined;
		const apply = (): void => {
			const next = { width: el.clientWidth, height: el.clientHeight };
			setViewportSize((prev) =>
				prev.width === next.width && prev.height === next.height ? prev : next,
			);
		};
		apply();
		const observer = new ResizeObserver(apply);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const packedLayout = useRadialWallLayout({
		photos,
		featuredPhotoIds,
		viewport: viewportSize,
		spacing,
		selectionKey,
		featuredFrames,
	});
	const tileFrames = useTileFrames(packedLayout, photos, photosById, randomFrames, featuredFrames);
	useOverviewPrefetch({
		rows: packedLayout.rows,
		featuredPhotoIds: packedLayout.featuredPhotoIds,
		photosById,
		center: { x: packedLayout.worldWidth / 2, y: packedLayout.contentHeight / 2 },
		mediaSourceResolver,
	});
	/** Hung tiles cast a shadow about half a gap wide. */
	const shadowBlur = packedLayout.gap > 0 ? packedLayout.gap * 0.45 : undefined;
	/** What the wall adds to each tile it draws: shared with the walk-in intro so both draw alike. */
	const decorateTile = useCallback(
		(tile: PixiSceneTileInput): PixiSceneTileInput => ({
			...tile,
			sourceMtimeMs: photosById.get(tile.photoId)?.mtimeMs,
			sourceEditVersion: photosById.get(tile.photoId)?.editVersion,
			featured: packedLayout.featuredPhotoIds.has(tile.photoId),
			frame: tileFrames.get(tile.photoId),
			...(shadowBlur ? { shadow: shadowBlur } : {}),
		}),
		[photosById, packedLayout.featuredPhotoIds, tileFrames, shadowBlur],
	);
	// The world is sized to the photos; the viewport only sets tile size.
	const worldWidth = packedLayout.worldWidth;
	useCenterCameraOnLayout({
		layout: packedLayout,
		selectionKey,
		cameraRef,
		zoomRef,
		publishCamera,
		flushCamera,
		viewport: viewportSize,
		setZoom,
	});
	// A wall that opens further out than the usual floor (to show its
	// featured photo whole) zooms out as far as it opens.
	const minZoom = useMemo(
		() => zoomFloor(openingZoom(packedLayout, viewportSize)),
		[packedLayout, viewportSize],
	);
	minZoomRef.current = minZoom;

	const setZoomAtCenter = useCallback(
		(nextZoom: number) => {
			const rect = containerRef.current?.getBoundingClientRect();
			applyZoom(clampZoom(nextZoom, minZoomRef.current), {
				x: (rect?.width ?? 0) / 2,
				y: (rect?.height ?? 0) / 2,
			});
		},
		[applyZoom],
	);
	useWallFocusNavigator({
		navigatorRef: focusNavigatorRef,
		packed: packedLayout,
		cameraRef,
		zoomRef,
		glideTo: glideCameraTo,
		setZoom: setZoomAtCenter,
	});

	const sceneModel = useMemo(
		() =>
			projectSingleStreamSceneModel({
				packed: packedLayout,
				worldWidth,
				cameraX: camera.x,
				cameraY: camera.y,
				zoom,
				viewportWidth: viewportSize.width,
				viewportHeight: viewportSize.height,
				overscan,
			}),
		[
			packedLayout,
			worldWidth,
			camera.x,
			camera.y,
			zoom,
			viewportSize.width,
			viewportSize.height,
			overscan,
		],
	);

	// The wall as it stands, for the 3D walkthroughs.
	const walkSource: IntroWallSource = {
		selectionKey,
		packed: sceneModel.packed,
		worldWidth,
		camera,
		zoom,
		viewport: viewportSize,
		overscan,
		pixelRatio: wallPixelRatio(),
		decorate: decorateTile,
		miniThumbnails: wallUsesMiniThumbnails(),
		...(mediaSourceResolver ? { mediaSourceResolver } : {}),
		// Not clamped to the zoom range: it has to match the 3D step back exactly.
		zoomAtCenter: (nextZoom: number) => {
			const rect = containerRef.current?.getBoundingClientRect();
			applyZoom(nextZoom, { x: (rect?.width ?? 0) / 2, y: (rect?.height ?? 0) / 2 });
		},
		panBy: (dx: number) => {
			const next = panBy(cameraRef.current, { dx, dy: 0 });
			cameraRef.current = next;
			publishCamera(next);
			flushCamera();
		},
	};
	const latestWalkSource = useRef(walkSource);
	latestWalkSource.current = walkSource;
	useEffect(() => {
		if (!walkSourceRef) return undefined;
		const read = () => latestWalkSource.current;
		walkSourceRef.current = read;
		return () => {
			if (walkSourceRef.current === read) walkSourceRef.current = null;
		};
	}, [walkSourceRef]);

	const renderPlan = useMemo(() => {
		const visiblePhotoIds = sceneModel.renderedRows.flatMap((row) =>
			row.tiles.map((tile) => tile.photoId),
		);
		const firstAppearanceIds = collectFirstAppearancePhotoIds(
			visiblePhotoIds,
			seenPhotoIdsRef.current,
		);
		const firstAppearanceIdSet = new Set(firstAppearanceIds);

		const renderedRows: RenderedRowInstance[] = sceneModel.renderedRows.map(
			(row) => ({
				...row,
				tiles: row.tiles.map((tile) => ({
					...tile,
					shouldFadeOnMount: firstAppearanceIdSet.has(tile.photoId),
				})),
			}),
		);

		return {
			renderedRows,
			firstAppearanceIds,
		};
	}, [sceneModel.renderedRows]);

	useEffect(() => {
		rememberSeenPhotoIds(
			seenPhotoIdsRef.current,
			renderPlan.firstAppearanceIds,
		);
	}, [renderPlan.firstAppearanceIds]);

	// Before paint, so the pop goes in the very frame the photo view's lift
	// starts in.
	useLayoutEffect(() => {
		if (isModalOpen && !keepHoverPop) setHoverPreview(null);
	}, [isModalOpen, keepHoverPop]);

	useEffect(() => {
		if (isModalOpen) {
			cancelPanMomentum();
		}
	}, [isModalOpen, cancelPanMomentum]);

	useEffect(() => {
		if (
			shouldLoadNextPage({
				travelY: camera.y,
				viewportHeight: sceneModel.effectiveViewportHeight,
				contentHeight: sceneModel.packed.contentHeight,
				thresholdPx: FRONTIER_THRESHOLD_PX,
				isFetchingNext: isFetchingNextPage,
				hasNextPage,
			})
		) {
			onLoadMore();
		}
	}, [
		camera.y,
		sceneModel.effectiveViewportHeight,
		sceneModel.packed.contentHeight,
		isFetchingNextPage,
		hasNextPage,
		onLoadMore,
	]);

	useEffect(() => {
		if (!onStatsChange) return;
		onStatsChange({
			totalRows: sceneModel.packed.rows.length,
			mountedRows: sceneModel.mountedRowCount,
			visibleStart: sceneModel.visibleStart,
			visibleEnd: sceneModel.visibleEnd,
			scrollTop: camera.y,
			contentHeight: sceneModel.packed.contentHeight,
			worldWidth,
			packedPhotoCount: sceneModel.packed.packedPhotoCount,
		});
	}, [
		onStatsChange,
		sceneModel.packed.rows.length,
		sceneModel.mountedRowCount,
		sceneModel.visibleStart,
		sceneModel.visibleEnd,
		sceneModel.packed.contentHeight,
		sceneModel.packed.packedPhotoCount,
		camera.y,
		worldWidth,
	]);

	useEffect(() => {
		const el = containerRef.current;
		if (!el) return undefined;
		const onWheel = (event: WheelEvent): void => {
			lastWheelAtRef.current = performance.now();
			event.preventDefault();
			cancelPanMomentum();
			cancelFocusGlide();
			setHoverPreview(null);

			if (event.ctrlKey || event.metaKey) {
				const rect = el.getBoundingClientRect();
				applyZoom(wheelZoom(zoomRef.current, event.deltaY, minZoomRef.current), {
					x: event.clientX - rect.left,
					y: event.clientY - rect.top,
				});
				return;
			}

			const panDelta = {
				dx: event.deltaX / zoomRef.current,
				dy: event.deltaY / zoomRef.current,
			};
			const next = panBy(cameraRef.current, panDelta);
			if (next !== cameraRef.current) {
				cameraRef.current = next;
				publishCamera(next);
				startWheelMomentum(panDelta);
			}
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, [
		applyZoom,
		cancelFocusGlide,
		cancelPanMomentum,
		publishCamera,
		startWheelMomentum,
	]);

	const changeZoom = useCallback(
		(factor: number) => {
			const rect = containerRef.current?.getBoundingClientRect();
			applyZoom(stepZoom(zoomRef.current, factor, minZoomRef.current), {
				x: (rect?.width ?? 0) / 2,
				y: (rect?.height ?? 0) / 2,
			});
		},
		[applyZoom],
	);

	const handlePointerDown = useCallback(
		(event: React.PointerEvent<HTMLDivElement>) => {
			if (!event.isPrimary) return;
			if (event.button !== 0 && event.pointerType === "mouse") return;
			if (dragRef.current) return;

			cancelPanMomentum();
			cancelFocusGlide();
			cancelHoverPan();
			// The pop stays up through a press: a click lifts the frame on from
			// it, and only a press that turns into a drag drops it.

			const target = event.target as HTMLElement | null;
			pressedPhotoIdRef.current =
				target?.closest<HTMLElement>("[data-photo-id]")?.dataset["photoId"] ??
				null;

			dragRef.current = {
				pointerId: event.pointerId,
				pointerType: event.pointerType,
				origin: { startX: event.clientX, startY: event.clientY },
				lastX: event.clientX,
				lastY: event.clientY,
				crossedThreshold: false,
				momentum: createDragMomentumSample(event.timeStamp),
			};

			try {
				event.currentTarget.setPointerCapture(event.pointerId);
			} catch {
				/* ignore */
			}

			setDragActive(true);
			dragStateChangeRef.current?.({
				active: true,
				crossedThreshold: false,
			});
		},
		[cancelFocusGlide, cancelHoverPan, cancelPanMomentum],
	);

	const handlePointerMove = useCallback(
		(event: React.PointerEvent<HTMLDivElement>) => {
			const drag = dragRef.current;
			if (!drag || drag.pointerId !== event.pointerId) {
				return;
			}

			if (!drag.crossedThreshold) {
				if (
					!hasCrossedThreshold(
						drag.origin,
						{ x: event.clientX, y: event.clientY },
						dragThresholdPx,
					)
				) {
					return;
				}

				drag.crossedThreshold = true;
				setHoverPreview(null);
				dragStateChangeRef.current?.({
					active: true,
					crossedThreshold: true,
				});
			}

			const dx = event.clientX - drag.lastX;
			const dy = event.clientY - drag.lastY;
			drag.lastX = event.clientX;
			drag.lastY = event.clientY;

			const panDelta = {
				dx: -dx / zoomRef.current,
				dy: -dy / zoomRef.current,
			};
			drag.momentum = sampleDragMomentum(
				drag.momentum,
				panDelta,
				event.timeStamp,
			);
			const next = panBy(cameraRef.current, panDelta);
			if (next !== cameraRef.current) {
				cameraRef.current = next;
				publishCamera(next);
			}
		},
		[dragThresholdPx, publishCamera],
	);

	const endDrag = useCallback(
		(event: React.PointerEvent<HTMLDivElement>) => {
			const drag = dragRef.current;
			if (!drag || drag.pointerId !== event.pointerId) return;
			try {
				if (event.currentTarget.hasPointerCapture(event.pointerId)) {
					event.currentTarget.releasePointerCapture(event.pointerId);
				}
			} catch {
				/* ignore */
			}
			const shouldOpenPhoto =
				!drag.crossedThreshold && event.type === "pointerup"
					? pressedPhotoIdRef.current
					: null;
			const releaseMomentum =
				drag.pointerType === "touch" &&
				drag.crossedThreshold &&
				event.type === "pointerup"
					? dragMomentumAtRelease(drag.momentum, event.timeStamp)
					: null;

			flushCamera();
			dragRef.current = null;
			pressedPhotoIdRef.current = null;
			setDragActive(false);
			dragStateChangeRef.current?.({
				active: false,
				crossedThreshold: false,
			});
			if (releaseMomentum) {
				startDragMomentum(releaseMomentum, zoomRef.current);
			}

			if (!shouldOpenPhoto) return;
			const photo = photosById.get(shouldOpenPhoto);
			if (!photo) return;
			if (photoOpenRef.current?.(photo) !== true) setHoverPreview(null);
		},
		[flushCamera, photosById, startDragMomentum],
	);

	// No hover pop while the wall is panning (drag, fling, wheel scroll or its
	// tail): photos sliding under the cursor would pop one after another.
	const isPanningForHover = useCallback(
		(): boolean =>
			isPanMomentumActive() ||
			performance.now() - lastWheelAtRef.current < HOVER_RESUME_AFTER_WHEEL_MS,
		[isPanMomentumActive],
	);

	const updateHoverPreview = useCallback(
		(tileEl: HTMLDivElement, photoId: string, pointer: { x: number; y: number }) => {
			if (!supportsFinePointerHover()) return;
			if (
				dragRef.current ||
				isPanningForHover() ||
				isModalOpen ||
				viewportSize.width <= 0 ||
				viewportSize.height <= 0
			) {
				return;
			}
			const photo = photosById.get(photoId);
			if (!photo) return;

			const tileRect = tileEl.getBoundingClientRect();
			const previewRect = computeHoverPopRect({
				tile: {
					left: tileRect.left,
					top: tileRect.top,
					width: tileRect.width,
					height: tileRect.height,
				},
				viewport: { width: window.innerWidth, height: window.innerHeight },
				minScale: tileFrames.has(photoId) || spacing === "spaced" ? FRAMED_HOVER_MIN_SCALE : undefined,
			});

			if (previewRect.width <= 0 || previewRect.height <= 0) return;

			const tileBox = {
				left: tileRect.left,
				top: tileRect.top,
				width: tileRect.width,
				height: tileRect.height,
			};
			const held = hoverPreviewRef.current;
			setHoverPreview({
				photo,
				tileKey: tileEl.dataset["tileKey"] ?? null,
				// Taken hold of where the pointer came on; moving within keeps it.
				grip: held?.photo.id === photo.id ? held.grip : gripAt(tileBox, pointer),
				left: previewRect.left,
				top: previewRect.top,
				width: previewRect.width,
				height: previewRect.height,
				tile: {
					left: tileRect.left,
					top: tileRect.top,
					width: tileRect.width,
					height: tileRect.height,
				},
			});
			scheduleHoverPan(photo.id);
		},
		[scheduleHoverPan, isPanningForHover, isModalOpen, photosById, tileFrames, spacing, viewportSize.height, viewportSize.width],
	);

	// During a hover slide the wall moves under a still cursor. Boundary
	// events from that motion are ignored; real mouse movement stops the pan.
	const pointerHeldDuringHoverPan = useCallback(
		(event: { clientX: number; clientY: number }): boolean => {
			const last = lastPointerRef.current;
			lastPointerRef.current = { x: event.clientX, y: event.clientY };
			if (!isHoverPanActive()) return false;
			const moved =
				!last ||
				Math.abs(last.x - event.clientX) > 1 ||
				Math.abs(last.y - event.clientY) > 1;
			if (!moved) return true;
			cancelHoverPan();
			return false;
		},
		[cancelHoverPan, isHoverPanActive],
	);

	const handleTilePointerEnter = useCallback(
		(event: React.PointerEvent<HTMLDivElement>, photoId: string) => {
			if (pointerHeldDuringHoverPan(event)) return;
			updateHoverPreview(event.currentTarget, photoId, { x: event.clientX, y: event.clientY });
		},
		[pointerHeldDuringHoverPan, updateHoverPreview],
	);

	const handleTilePointerMove = useCallback(
		(event: React.PointerEvent<HTMLDivElement>, photoId: string) => {
			if (pointerHeldDuringHoverPan(event)) return;
			updateHoverPreview(event.currentTarget, photoId, { x: event.clientX, y: event.clientY });
		},
		[pointerHeldDuringHoverPan, updateHoverPreview],
	);

	const handleTilePointerLeave = useCallback(
		(photoId: string, event: React.PointerEvent<HTMLDivElement>) => {
			if (pointerHeldDuringHoverPan(event)) return;
			setHoverPreview((prev) => (prev?.photo.id === photoId ? null : prev));
		},
		[pointerHeldDuringHoverPan],
	);

	// A framed photo's hover pop lifts off its spot, which shows bare
	// behind it, as does a photo picked up into the photo view. So does a
	// spaced wall's canvas.
	const hoveredFramedTileKey =
		hoverPreview && (tileFrames.has(hoverPreview.photo.id) || spacing === "spaced")
			? hoverPreview.tileKey
			: null;
	const bareTileKeys = hoveredFramedTileKey
		? [...liftedTileKeys, hoveredFramedTileKey]
		: liftedTileKeys;

	return (
		<div
			className={spacing === "none" ? "wall-canvas" : "wall-canvas wall-canvas--hung"}
			data-spacing={spacing}
			data-lifted-tile={liftedTileKeys.join(" ") || undefined}
			data-bare-tiles={bareTileKeys.join(" ") || undefined}
			data-testid="wall-canvas"
			data-mounted-rows={sceneModel.mountedRowCount}
			data-total-rows={sceneModel.packed.rows.length}
			data-content-height={sceneModel.packed.contentHeight}
			data-world-width={worldWidth}
			data-packed-photo-count={packedLayout.packedPhotoCount}
			data-camera-x={Math.round(camera.x)}
			data-camera-y={Math.round(camera.y)}
			data-render-x={Math.round(sceneModel.wrappedCameraX)}
			data-render-y={Math.round(sceneModel.wrappedCameraY)}
			data-render-window-row-copies={sceneModel.renderedRows.length}
			data-render-window-segments={sceneModel.verticalSegmentCount}
			data-render-window-x-copies={sceneModel.horizontalCopyCount}
			data-rendered-tiles={sceneModel.renderedTileCount}
			data-dragging={dragActive ? "true" : "false"}
			data-layout-mode="single"
			data-active-album-area-count={activeAlbumAreaCount}
			data-zoom={zoom.toFixed(2)}
			ref={containerRef}
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={endDrag}
			onPointerCancel={endDrag}
		>
			{spacing !== "none" && (
				<WallSunlight
					cameraX={sceneModel.wrappedCameraX}
					cameraY={sceneModel.wrappedCameraY}
					worldWidth={worldWidth}
					worldHeight={sceneModel.packed.contentHeight}
					zoom={zoom}
				/>
			)}
			<PixiWallSurface
				tiles={sceneModel.pixiTiles.flatMap((tile) => bareTileKeys.includes(tile.key) ? [] : [decorateTile(tile)])}
				viewportWidth={viewportSize.width}
				viewportHeight={viewportSize.height}
				worldWidth={worldWidth}
				worldHeight={sceneModel.packed.contentHeight}
				zoom={zoom}
				mediaSourceResolver={mediaSourceResolver}
			/>

			<WallZoomControls
				onZoomOut={() => changeZoom(1 / 1.25)}
				onZoomIn={() => changeZoom(1.25)}
			/>
			<ZoomDebugReadout zoom={zoom} minZoom={minZoom} />

			<div
				className="wall-canvas__world wall-canvas__world--hit-targets"
				style={{
					height: sceneModel.packed.contentHeight,
					width: worldWidth,
					transform: `scale(${zoom})`,
					transformOrigin: "top left",
				}}
			>
				{renderPlan.renderedRows.map((row) => (
					<div
						key={row.key}
						className="wall-canvas__row"
						style={{
							transform: `translate3d(0, ${row.offsetTop}px, 0)`,
							height: row.height,
							width: worldWidth,
						}}
					>
						{row.tiles.map((tile) => (
							<V2WallTile
								key={tile.key}
								tile={tile}
								onPointerEnter={handleTilePointerEnter}
								onPointerMove={handleTilePointerMove}
								onPointerLeave={handleTilePointerLeave}
							/>
						))}
					</div>
				))}
			</div>

			<WallHoverPopLayer
				preview={hoverPreview}
				mediaSourceResolver={mediaSourceResolver}
				tileFrames={tileFrames}
				canvasWrap={spacing === "spaced"}
			/>
		</div>
	);
}

function V2WallTile(props: {
	tile: RenderedTileInstance;
	onPointerEnter?: (
		event: React.PointerEvent<HTMLDivElement>,
		photoId: string,
	) => void;
	onPointerMove?: (
		event: React.PointerEvent<HTMLDivElement>,
		photoId: string,
	) => void;
	onPointerLeave?: (
		photoId: string,
		event: React.PointerEvent<HTMLDivElement>,
	) => void;
}): JSX.Element {
	const { tile, onPointerEnter, onPointerMove, onPointerLeave } = props;
	const shouldFadeOnMountRef = useRef(tile.shouldFadeOnMount);

	return (
		<div
			className="wall-canvas__tile"
			data-testid="wall-photo-tile"
			data-photo-id={tile.photoId}
			data-tile-key={tile.key}
			data-appearance={shouldFadeOnMountRef.current ? "fresh" : "seen"}
			style={tileStyle(tile.x, tile.y, tile.width, tile.height, tile.layer)}
			onPointerEnter={(event) => onPointerEnter?.(event, tile.photoId)}
			onPointerMove={(event) => onPointerMove?.(event, tile.photoId)}
			onPointerLeave={(event) => onPointerLeave?.(tile.photoId, event)}
		/>
	);
}

function tileStyle(
	x: number,
	y: number,
	width: number,
	height: number,
	layer = 0,
): React.CSSProperties {
	return {
		width,
		height,
		...(layer > 0 ? { zIndex: layer } : {}),
		"--tile-x": `${x}px`,
		"--tile-y": `${y}px`,
	} as unknown as React.CSSProperties;
}


function supportsFinePointerHover(): boolean {
	if (
		typeof window === "undefined" ||
		typeof window.matchMedia !== "function"
	) {
		return false;
	}
	return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

const NO_LIFTED_TILES: readonly string[] = [];
