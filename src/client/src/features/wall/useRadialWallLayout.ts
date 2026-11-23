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
import { WORLD_WIDTH_MIN } from '../layout/worldWidth.js';
import { buildWallLayout, type WallLayout } from '../layout/wallLayout.js';

/**
 * Tile size follows the viewport-based reference width; rounding it up to
 * a step keeps small window resizes from re-laying out the whole wall
 * (and never makes tiles smaller than the viewport calls for).
 */
const REFERENCE_WIDTH_STEP_PX = 50;
/** Step the hero tile's viewport box is rounded down to. */
const FEATURED_BOX_STEP_PX = 25;

/**
 * The wall's radial layout. Grouped views keep their albums as groups;
 * otherwise photos group by folder.
 */
export function useRadialWallLayout(input: {
  photos: readonly PhotoQueryRecord[];
  groupedFoundation?: GroupedWallFoundation | null;
  referenceWidth: number;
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
    referenceWidth,
    featuredPhotoIds,
    viewport,
    spacing = 'none',
    featuredFrames = true,
  } = input;
  // Rounded so small window resizes don't re-lay out the whole wall.
  const boxWidth = roundBox((viewport?.width ?? 0) * FEATURED_VIEWPORT_SHARE);
  const boxHeight = roundBox((viewport?.height ?? 0) * FEATURED_VIEWPORT_SHARE);
  const roundedWidth = Math.max(
    WORLD_WIDTH_MIN,
    Math.ceil(referenceWidth / REFERENCE_WIDTH_STEP_PX) * REFERENCE_WIDTH_STEP_PX,
  );
  // Until the wall knows its size, lay out nothing: a layout without its
  // hero tiles would open the wall on the wrong center.
  const sizeUnknown = viewport !== undefined && (viewport.width <= 0 || viewport.height <= 0);
  return useMemo(
    () =>
      buildWallLayout({
        photos,
        groupedFoundation,
        referenceWidth: roundedWidth,
        featuredPhotoIds,
        featuredBox: sizeUnknown ? null : { width: boxWidth, height: boxHeight },
        spacing,
        featuredFrames,
      }),
    [photos, groupedFoundation, roundedWidth, featuredPhotoIds, boxWidth, boxHeight, sizeUnknown, spacing, featuredFrames],
  );
}

function roundBox(size: number): number {
  return Math.floor(size / FEATURED_BOX_STEP_PX) * FEATURED_BOX_STEP_PX;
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
