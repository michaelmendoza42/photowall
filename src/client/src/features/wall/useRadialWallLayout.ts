import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import { panTo, withWorldBounds, type CameraState } from '../../state/camera.js';
import {
  buildFocusNavigation,
  cameraCenteredOnTile,
  tileNearestViewportCenter,
} from './focusNavigation.js';
import type { GroupedWallFoundation } from '../layout/groupedWall.js';
import type { FrameMat, FrameStyle, RandomFramePool, WallSpacing } from '../../../../shared/api/curation.js';
import { featuredOpeningZoom } from '../layout/featuredGeometry.js';
import { resolvePhotoFrame } from '../layout/featuredFrames.js';
import type { RadialWallLayout } from '../layout/radialWall.js';
import { computeWorldWidth, REFERENCE_VIEWPORT, REFERENCE_WORLD_WIDTH } from '../layout/worldWidth.js';
import { buildWallLayout, featuredBoxSide, type WallLayout } from '../layout/wallLayout.js';
import { DEFAULT_WALL_ZOOM, MAX_WALL_ZOOM } from '../../lib/zoomInput.js';
import type { WallLayoutReply, WallLayoutRequest } from './wallLayout.worker.js';
import { walkthroughsEnabled } from './shell/useWalkthroughs.js';

/**
 * The box featured photos are laid out to fill: square, so a portrait
 * featured photo hangs as large as the same photo turned landscape. Its
 * size is set against the montage's (see `featuredBoxSide`), never by a
 * window: the window a wall is shown in sets its scale (`fitScale`) and
 * the zoom it opens at (`openingZoom`).
 */
const FEATURED_BOX_SIDE = featuredBoxSide(REFERENCE_WORLD_WIDTH);
export const REFERENCE_FEATURED_BOX = { width: FEATURED_BOX_SIDE, height: FEATURED_BOX_SIDE };
/** Scales are rounded to this, so a window resized by a pixel doesn't re-scale the wall. */
const SCALE_STEP = 0.001;

/**
 * The wall's radial layout. Grouped views keep their albums as groups;
 * otherwise photos group by folder.
 *
 * It's laid out for the reference window, never the real one, so photos
 * keep their sizes relative to each other on every screen; then it's
 * scaled to the real window (see `fitScale`), the same with or without a
 * featured photo. A featured photo only sets the zoom the wall opens at
 * (see `openingZoom`).
 */
export function useRadialWallLayout(input: {
  photos: readonly PhotoQueryRecord[];
  groupedFoundation?: GroupedWallFoundation | null;
  /** Featured photos that may be drawn as their group's hero tile. */
  featuredPhotoIds?: ReadonlySet<string>;
  /** The wall's on-screen size: it sets the wall's scale. */
  viewport?: { width: number; height: number };
  /** Edge to edge, spaced apart, or spaced apart in frames. */
  spacing?: WallSpacing;
  /** Featured photos hang framed on walls without frames too (default). */
  featuredFrames?: boolean;
  /** Which albums the photos are of: other albums lay out in the background (see below). */
  selectionKey?: string;
}): WallLayout {
  const {
    photos,
    groupedFoundation = null,
    featuredPhotoIds,
    viewport,
    spacing = 'none',
    featuredFrames = true,
    selectionKey = '',
  } = input;
  const reference = useBackgroundLayout({ photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames }, selectionKey);
  const width = viewport?.width ?? REFERENCE_VIEWPORT.width;
  const height = viewport?.height ?? REFERENCE_VIEWPORT.height;
  // Until the wall knows its size, lay out nothing: a wall at the wrong
  // scale would open on the wrong center.
  const scale = width > 0 && height > 0 && reference.packedPhotoCount > 0 ? fitScale({ width, height }) : 0;
  return useMemo(() => scaleWallLayout(reference, scale), [reference, scale]);
}

type LayoutInputs = {
  photos: readonly PhotoQueryRecord[];
  groupedFoundation: GroupedWallFoundation | null;
  featuredPhotoIds: ReadonlySet<string> | undefined;
  spacing: WallSpacing;
  featuredFrames: boolean;
};

const EMPTY_LAYOUT = buildWallLayout({ photos: [], referenceWidth: 0, featuredBox: null, spacing: 'none' });

function layoutOf(inputs: LayoutInputs): WallLayout {
  return buildWallLayout({
    ...inputs,
    referenceWidth: REFERENCE_WORLD_WIDTH,
    featuredBox: REFERENCE_FEATURED_BOX,
  });
}

/**
 * Layouts made for a walk between albums, kept by what they were made from
 * (the same photos, albums, featured photos and spacing give the same
 * layout): either made, or being made on the worker. The albums a walk
 * heads for lay out from the moment they're picked (`layWallOutAhead`),
 * not once the walk has lifted off the wall, and walking back to albums
 * seen before doesn't lay them out again.
 */
const layouts = new Map<string, WallLayout | Promise<WallLayout>>();
const LAYOUTS_KEPT = 8;

function layoutKey(inputs: LayoutInputs): string {
  return JSON.stringify([
    inputs.photos,
    inputs.groupedFoundation,
    inputs.featuredPhotoIds ? [...inputs.featuredPhotoIds].sort() : null,
    inputs.spacing,
    inputs.featuredFrames,
  ]);
}

function keepLayout(key: string, layout: WallLayout): void {
  // Newest last; the oldest make way.
  layouts.delete(key);
  layouts.set(key, layout);
  for (const old of layouts.keys()) {
    if (layouts.size <= LAYOUTS_KEPT) break;
    if (old !== key) layouts.delete(old);
  }
}

/** A wall's layout from the worker: the one kept, the one already on its way, or a new one. */
function layOutOnWorker(inputs: LayoutInputs, key: string, worker: Worker): Promise<WallLayout> {
  const kept = layouts.get(key);
  if (kept) return Promise.resolve(kept);
  const { photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames } = inputs;
  const id = (nextRequest += 1);
  const made = new Promise<WallLayout>((resolve) => {
    const onReply = (event: MessageEvent<WallLayoutReply>) => {
      if (event.data.id !== id) return;
      worker.removeEventListener('message', onReply);
      keepLayout(key, event.data.layout);
      resolve(event.data.layout);
    };
    worker.addEventListener('message', onReply);
  });
  layouts.set(key, made);
  const request: WallLayoutRequest = {
    id,
    input: {
      photos: [...photos],
      groupedFoundation,
      ...(featuredPhotoIds ? { featuredPhotoIds } : {}),
      spacing,
      featuredFrames,
      referenceWidth: REFERENCE_WORLD_WIDTH,
      featuredBox: REFERENCE_FEATURED_BOX,
    },
  };
  worker.postMessage(request);
  return made;
}

/**
 * Start laying a wall out on a worker before it's shown, from what
 * `useRadialWallLayout` will be given for it: the albums a walk is heading
 * for, or (`guess`) albums that may be picked next. A guess lays out on a
 * worker of its own, one at a time, so it never holds up albums that were
 * picked. Nothing happens where albums don't walk, or there are no workers.
 */
export function layWallOutAhead(
  input: {
    photos: readonly PhotoQueryRecord[];
    groupedFoundation?: GroupedWallFoundation | null;
    featuredPhotoIds?: ReadonlySet<string>;
    spacing?: WallSpacing;
    featuredFrames?: boolean;
  },
  guess = false,
): void {
  if (!walkthroughsEnabled() || input.photos.length === 0) return;
  const worker = guess ? guessWorker() : sharedWorker();
  if (!worker) return;
  const inputs: LayoutInputs = {
    photos: input.photos,
    groupedFoundation: input.groupedFoundation ?? null,
    featuredPhotoIds: input.featuredPhotoIds,
    spacing: input.spacing ?? 'none',
    featuredFrames: input.featuredFrames ?? true,
  };
  const key = layoutKey(inputs);
  if (guess) {
    if (guessing || layouts.has(key)) return;
    guessing = true;
    void layOutOnWorker(inputs, key, worker).then(() => {
      guessing = false;
    });
    return;
  }
  void layOutOnWorker(inputs, key, worker);
}

let layoutWorker: Worker | null | undefined;
let spareWorker: Worker | null | undefined;
/** Whether a guess is laying out. */
let guessing = false;
let nextRequest = 0;
function newWorker(): Worker | null {
  return typeof Worker === 'undefined'
    ? null
    : new Worker(new URL('./wallLayout.worker.ts', import.meta.url), { type: 'module' });
}
/** The one layout worker, or null where there are no workers (tests). */
function sharedWorker(): Worker | null {
  if (layoutWorker === undefined) layoutWorker = newWorker();
  return layoutWorker;
}
/** A second worker, for layouts that are only guesses (made when the first guess is). */
function guessWorker(): Worker | null {
  if (spareWorker === undefined) spareWorker = newWorker();
  return spareWorker;
}

/**
 * The wall's layout for the reference window. A big album takes a second
 * or more to lay out; where picking other albums walks to them in 3D, the
 * new albums lay out on a worker so the walk keeps moving, and show
 * nothing until theirs is ready (the walk mustn't take the old wall for
 * the new one); a layout kept from before, or started when the albums
 * were picked, is taken as it is. Everything else lays out at once, as it
 * always has: the first wall, the same albums' refreshed photos, a new
 * spacing.
 */
function useBackgroundLayout(inputs: LayoutInputs, selectionKey: string): WallLayout {
  const { photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames } = inputs;
  const [done, setDone] = useState<{ inputs: LayoutInputs; layout: WallLayout } | null>(null);
  const shown = useRef<{ key: string; layout: WallLayout } | null>(null);
  const worker = sharedWorker();
  const same = (a: LayoutInputs | undefined) =>
    a !== undefined &&
    a.photos === photos &&
    a.groupedFoundation === groupedFoundation &&
    a.featuredPhotoIds === featuredPhotoIds &&
    a.spacing === spacing &&
    a.featuredFrames === featuredFrames;
  const [walksOn] = useState(walkthroughsEnabled);
  // Where albums walk, a layout made before for the same wall is kept (see `layouts`).
  const key = useMemo(
    () => (walksOn ? layoutKey({ photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames }) : ''),
    [walksOn, photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames],
  );
  const kept = walksOn ? layouts.get(key) : undefined;
  const made = kept && !(kept instanceof Promise) ? kept : null;
  const ready = made !== null || same(done?.inputs);
  // Other albums than the wall showed, with a walk to cover the wait.
  const background = worker !== null && walksOn && shown.current !== null && shown.current.key !== selectionKey;
  const now = !ready && !background;
  const immediate = useMemo(
    () => (now ? layoutOf({ photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames }) : null),
    [now, photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames],
  );
  useEffect(() => {
    if (!immediate) return;
    setDone({ inputs: { photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames }, layout: immediate });
    if (walksOn) keepLayout(key, immediate);
  }, [immediate]);
  useEffect(() => {
    if (ready || now || !worker) return undefined;
    const sent = { photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames };
    let wanted = true;
    void layOutOnWorker(sent, key, worker).then((layout) => {
      if (wanted) setDone({ inputs: sent, layout });
    });
    return () => {
      wanted = false;
    };
  }, [ready, now, worker, key, photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames]);
  const layout =
    made ??
    (ready
      ? done!.layout
      : (immediate ?? (shown.current && shown.current.key === selectionKey ? shown.current.layout : EMPTY_LAYOUT)));
  shown.current = layout === EMPTY_LAYOUT ? shown.current : { key: selectionKey, layout };
  return layout;
}

/**
 * How much a layout made for the reference window is scaled for a window:
 * tiles scale with the window's width, the same for every wall.
 */
export function fitScale(viewport: { width: number; height: number }): number {
  const raw = computeWorldWidth(viewport.width) / REFERENCE_WORLD_WIDTH;
  return Math.max(SCALE_STEP, Math.round(raw / SCALE_STEP) * SCALE_STEP);
}

/**
 * The zoom a wall opens at in a window: the one that shows its featured
 * photo (the one nearest the middle, where it opens) at its share of the
 * window, never closer than the wall zooms in; the usual opening zoom
 * without a featured photo.
 */
export function openingZoom(layout: RadialWallLayout, viewport: { width: number; height: number }): number {
  const hero = openingFeaturedTile(layout);
  if (!hero || !(viewport.width > 0) || !(viewport.height > 0)) return DEFAULT_WALL_ZOOM;
  return Math.min(MAX_WALL_ZOOM, featuredOpeningZoom(hero, viewport));
}

/** The featured photo's tile nearest the middle of the wall, where it opens. */
function openingFeaturedTile(layout: RadialWallLayout): { width: number; height: number } | null {
  if (layout.featuredPhotoIds.size === 0) return null;
  const middle = { x: layout.worldWidth / 2, y: layout.contentHeight / 2 };
  let nearest: { width: number; height: number; distance: number } | null = null;
  for (const row of layout.rows) {
    for (const tile of row.tiles) {
      if (tile.duplicate || !layout.featuredPhotoIds.has(tile.photoId)) continue;
      const distance = Math.hypot(tile.x + tile.width / 2 - middle.x, tile.y + tile.height / 2 - middle.y);
      if (!nearest || distance < nearest.distance) nearest = { width: tile.width, height: tile.height, distance };
    }
  }
  return nearest;
}

const EMPTY_SCALED = new WeakMap<WallLayout, WallLayout>();

/** A layout scaled uniformly: every position and size, the gap and the row bands. A scale of 0 lays out nothing. */
export function scaleWallLayout(layout: WallLayout, scale: number): WallLayout {
  if (scale <= 0) {
    let empty = EMPTY_SCALED.get(layout);
    if (!empty) {
      empty = {
        ...layout,
        rows: [],
        contentHeight: 0,
        packedPhotoCount: 0,
        worldWidth: 0,
        groupCenters: new Map(),
        featuredPhotoIds: new Set(),
      };
      EMPTY_SCALED.set(layout, empty);
    }
    return empty;
  }
  if (scale === 1) return layout;
  const groupCenters = new Map<string, { x: number; y: number }>();
  for (const [key, center] of layout.groupCenters) groupCenters.set(key, { x: center.x * scale, y: center.y * scale });
  return {
    ...layout,
    worldWidth: layout.worldWidth * scale,
    contentHeight: layout.contentHeight * scale,
    gap: layout.gap * scale,
    groupCenters,
    rows: layout.rows.map((row) => ({
      ...row,
      offsetTop: row.offsetTop * scale,
      height: row.height * scale,
      targetHeight: row.targetHeight * scale,
      tiles: row.tiles.map((tile) => ({
        ...tile,
        x: tile.x * scale,
        y: tile.y * scale,
        width: tile.width * scale,
        height: tile.height * scale,
      })),
    })),
  };
}


/** How a tile is framed: a featured photo's hero frame, or a framed wall's. */
export interface TileFrame {
  style: FrameStyle;
  mat: FrameMat;
  kind: 'hero' | 'gallery';
}

/**
 * The frame each framed tile hangs in, by photo id: featured photos'
 * hero tiles (on walls without frames only while `featuredFrames` is on),
 * and on a framed wall every other photo too. Unpicked frames are random,
 * picked once per page load.
 */
export function useTileFrames(
  layout: WallLayout,
  photos: readonly PhotoQueryRecord[],
  photosById: ReadonlyMap<string, PhotoQueryRecord>,
  randomFrames: RandomFramePool = 'standard',
  featuredFrames = true,
): ReadonlyMap<string, TileFrame> {
  return useMemo(() => {
    const frames = new Map<string, TileFrame>();
    if (layout.spacing === 'framed') {
      for (const photo of photos) frames.set(photo.id, { ...resolvePhotoFrame(photo, randomFrames), kind: 'gallery' });
    }
    if (layout.spacing !== 'framed' && !featuredFrames) return frames;
    for (const id of layout.featuredPhotoIds) {
      const photo = photosById.get(id);
      if (photo) frames.set(id, { ...resolvePhotoFrame(photo, randomFrames), kind: 'hero' });
    }
    return frames;
  }, [layout.spacing, layout.featuredPhotoIds, photos, photosById, randomFrames, featuredFrames]);
}

/**
 * Open each new selection on the center of the wall, where the first
 * photos are. When the same selection lays out again (a photo made
 * private, starred or edited, a window resize), the photo in the middle
 * of the screen stays there instead.
 */
export function useCenterCameraOnLayout(input: {
  layout: RadialWallLayout;
  /** Changes when the viewer picks a different set of albums. */
  selectionKey: string;
  cameraRef: MutableRefObject<CameraState>;
  zoomRef: MutableRefObject<number>;
  publishCamera: (next: CameraState) => void;
  flushCamera: () => void;
  /** The wall's on-screen size. */
  viewport: { width: number; height: number };
  /** Sets the wall's zoom as a selection opens (see `openingZoom`). */
  setZoom: (zoom: number) => void;
}): void {
  const { layout, selectionKey, cameraRef, zoomRef, publishCamera, flushCamera, viewport, setZoom } = input;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const shownRef = useRef<{ layout: RadialWallLayout; selectionKey: string } | null>(null);
  useEffect(() => {
    if (layout.packedPhotoCount === 0) return;
    const shown = shownRef.current;
    shownRef.current = { layout, selectionKey };
    if (shown?.layout === layout) return;
    const sameAlbums = shown !== null && shown.selectionKey === selectionKey;
    if (!sameAlbums) {
      // A selection opens at its own zoom: on its featured photo, if it has one.
      const opening = openingZoom(layout, viewportRef.current);
      zoomRef.current = opening;
      setZoom(opening);
    }
    const next =
      sameAlbums
        ? cameraHeldOnCenterPhoto(cameraRef.current, shown.layout, layout, zoomRef.current)
        : cameraOnWallCenter(cameraRef.current, layout, zoomRef.current);
    cameraRef.current = next;
    publishCamera(next);
    flushCamera();
  }, [layout, selectionKey, cameraRef, zoomRef, publishCamera, flushCamera, setZoom]);
}

function worldOf(layout: RadialWallLayout): { width: number; height: number } {
  return { width: layout.worldWidth, height: layout.contentHeight };
}

/**
 * Where a selection opens: front and center on its featured photo (the
 * one nearest the middle of the wall, if several albums have one), or on
 * the middle of the wall without one.
 */
export function cameraOnWallCenter(
  camera: CameraState,
  layout: RadialWallLayout,
  zoom: number,
): CameraState {
  const bounded = withWorldBounds(camera, worldOf(layout));
  const middle = { x: layout.worldWidth / 2, y: layout.contentHeight / 2 };
  let target = middle;
  let nearest = Number.POSITIVE_INFINITY;
  for (const row of layout.rows) {
    for (const tile of row.tiles) {
      if (tile.duplicate || !layout.featuredPhotoIds.has(tile.photoId)) continue;
      const center = { x: tile.x + tile.width / 2, y: tile.y + tile.height / 2 };
      const distance = Math.hypot(center.x - middle.x, center.y - middle.y);
      if (distance < nearest) {
        nearest = distance;
        target = center;
      }
    }
  }
  return panTo(bounded, {
    x: target.x - bounded.viewport.width / (2 * zoom),
    y: target.y - bounded.viewport.height / (2 * zoom),
  });
}

/**
 * Move the camera onto `next` so the photo nearest the middle of the
 * screen in `previous`, among those still on the wall, keeps its place
 * on screen.
 */
export function cameraHeldOnCenterPhoto(
  camera: CameraState,
  previous: RadialWallLayout,
  next: RadialWallLayout,
  zoom: number,
): CameraState {
  const nextTiles = buildFocusNavigation(next.rows).tilesById;
  const stillShown = [...buildFocusNavigation(previous.rows).tilesById.values()].filter(
    (tile) => nextTiles.has(tile.photoId),
  );
  const anchor = tileNearestViewportCenter(camera, stillShown, zoom);
  const bounded = withWorldBounds(camera, worldOf(next));
  const moved = anchor ? nextTiles.get(anchor.photoId) : undefined;
  if (!anchor || !moved) return bounded;
  // How far the camera sat from centering the photo, kept as is.
  const before = cameraCenteredOnTile(camera, anchor, zoom);
  const after = cameraCenteredOnTile(bounded, moved, zoom);
  return panTo(bounded, {
    x: after.x + (camera.x - before.x),
    y: after.y + (camera.y - before.y),
  });
}
