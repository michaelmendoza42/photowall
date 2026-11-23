import { useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import { panTo, withWorldBounds, type CameraState } from '../../state/camera.js';
import {
  buildFocusNavigation,
  cameraCenteredOnTile,
  tileNearestViewportCenter,
} from './focusNavigation.js';
import type { GroupedWallFoundation } from '../layout/groupedWall.js';
import type { FrameMat, FrameStyle, RandomFramePool, WallSpacing } from '../../../../shared/api/curation.js';
import { FEATURED_VIEWPORT_SHARE } from '../layout/featuredGeometry.js';
import { resolvePhotoFrame } from '../layout/featuredFrames.js';
import type { RadialWallLayout } from '../layout/radialWall.js';
import { computeWorldWidth, REFERENCE_VIEWPORT, REFERENCE_WORLD_WIDTH } from '../layout/worldWidth.js';
import { buildWallLayout, type WallLayout } from '../layout/wallLayout.js';

/**
 * The box featured photos are laid out to fill: square, so a portrait
 * featured photo hangs as large as the same photo turned landscape, and
 * every other photo's size cap (relative to it) doesn't depend on which
 * way it faces. Its side is a 3:2 landscape's long side when it fills 90%
 * of the reference window's height; the window it's shown in only sets
 * the scale (see `fitScale`).
 */
const FEATURED_LONG_SIDE = REFERENCE_VIEWPORT.height * FEATURED_VIEWPORT_SHARE * 1.5;
export const REFERENCE_FEATURED_BOX = { width: FEATURED_LONG_SIDE, height: FEATURED_LONG_SIDE };
/** Scales are rounded to this, so a window resized by a pixel doesn't re-scale the wall. */
const SCALE_STEP = 0.001;

/**
 * The wall's radial layout. Grouped views keep their albums as groups;
 * otherwise photos group by folder.
 *
 * It's laid out for the reference window, never the real one, so photos
 * keep their sizes relative to each other on every screen; then it's
 * scaled to fit the real window (see `fitWallLayout`). Zoom is relative
 * to that fit, so its limits follow the window too.
 */
export function useRadialWallLayout(input: {
  photos: readonly PhotoQueryRecord[];
  groupedFoundation?: GroupedWallFoundation | null;
  /** Featured photos that may be drawn as their group's hero tile. */
  featuredPhotoIds?: ReadonlySet<string>;
  /** The wall's on-screen size; hero tiles fill 90% of it at the default zoom. */
  viewport?: { width: number; height: number };
  /** Edge to edge, spaced apart, or spaced apart in frames. */
  spacing?: WallSpacing;
  /** Featured photos hang framed on walls without frames too (default). */
  featuredFrames?: boolean;
}): WallLayout {
  const {
    photos,
    groupedFoundation = null,
    featuredPhotoIds,
    viewport,
    spacing = 'none',
    featuredFrames = true,
  } = input;
  const reference = useMemo(
    () =>
      buildWallLayout({
        photos,
        groupedFoundation,
        referenceWidth: REFERENCE_WORLD_WIDTH,
        featuredPhotoIds,
        featuredBox: REFERENCE_FEATURED_BOX,
        spacing,
        featuredFrames,
      }),
    [photos, groupedFoundation, featuredPhotoIds, spacing, featuredFrames],
  );
  const width = viewport?.width ?? REFERENCE_VIEWPORT.width;
  const height = viewport?.height ?? REFERENCE_VIEWPORT.height;
  // Until the wall knows its size, lay out nothing: a wall at the wrong
  // scale would open on the wrong center.
  const scale = width > 0 && height > 0 ? fitScale(reference, { width, height }) : 0;
  return useMemo(() => scaleWallLayout(reference, scale), [reference, scale]);
}

/**
 * How much a layout made for the reference window is scaled to fit a
 * window: the featured photo the wall opens on fills 90% of it; without
 * one, tiles scale with the window's width as they always have.
 */
export function fitScale(layout: RadialWallLayout, viewport: { width: number; height: number }): number {
  const hero = openingFeaturedTile(layout);
  const raw = hero
    ? Math.min(
        (viewport.width * FEATURED_VIEWPORT_SHARE) / hero.width,
        (viewport.height * FEATURED_VIEWPORT_SHARE) / hero.height,
      )
    : computeWorldWidth(viewport.width) / REFERENCE_WORLD_WIDTH;
  return Math.max(SCALE_STEP, Math.round(raw / SCALE_STEP) * SCALE_STEP);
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
}): void {
  const { layout, selectionKey, cameraRef, zoomRef, publishCamera, flushCamera } = input;
  const shownRef = useRef<{ layout: RadialWallLayout; selectionKey: string } | null>(null);
  useEffect(() => {
    if (layout.packedPhotoCount === 0) return;
    const shown = shownRef.current;
    shownRef.current = { layout, selectionKey };
    if (shown?.layout === layout) return;
    const next =
      shown && shown.selectionKey === selectionKey
        ? cameraHeldOnCenterPhoto(cameraRef.current, shown.layout, layout, zoomRef.current)
        : cameraOnWallCenter(cameraRef.current, layout, zoomRef.current);
    cameraRef.current = next;
    publishCamera(next);
    flushCamera();
  }, [layout, selectionKey, cameraRef, zoomRef, publishCamera, flushCamera]);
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
