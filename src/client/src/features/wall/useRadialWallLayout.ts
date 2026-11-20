import { useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import { panTo, withWorldBounds, type CameraState } from '../../state/camera.js';
import {
  buildFocusNavigation,
  cameraCenteredOnTile,
  tileNearestViewportCenter,
} from './focusNavigation.js';
import type { GroupedWallFoundation } from './groupedWall.js';
import type { FrameMat, FrameStyle, RandomFramePool, WallSpacing } from '../../../../shared/api/curation.js';
import { FEATURED_VIEWPORT_SHARE, featuredTileSize } from './featuredGeometry.js';
import { resolvePhotoFrame } from './featuredFrames.js';
import { insetByGap, WALL_GAP_RATIO } from './wallSpacing.js';
import { buildGalleryWallLayout, type GalleryTraceEvent } from './galleryWall.js';
import { buildSpiralWallLayout } from './spiralWall.js';
import {
  buildRadialWallLayout,
  groupPhotosByDirectory,
  radialMeanColumnWidth,
  type RadialWallGroup,
  type RadialWallLayout,
} from './radialWall.js';
import {
  computeWorldWidth,
  DEFAULT_MAX_ROW_HEIGHT,
  DEFAULT_MOSAIC_COLUMN_FACTORS,
  REFERENCE_VIEWPORT,
  REFERENCE_WORLD_WIDTH,
} from './worldWidth.js';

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
}): WallLayout {
  const { photos, groupedFoundation = null, featuredPhotoIds, viewport, spacing = 'none' } = input;
  const reference = useMemo(
    () =>
      buildWallLayout({
        photos,
        groupedFoundation,
        referenceWidth: REFERENCE_WORLD_WIDTH,
        featuredPhotoIds,
        featuredBox: REFERENCE_FEATURED_BOX,
        spacing,
      }),
    [photos, groupedFoundation, featuredPhotoIds, spacing],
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

/**
 * The wall's layout for a spacing (see useRadialWallLayout). A null
 * `featuredBox` means the wall's size isn't known yet: nothing is laid out.
 */
export function buildWallLayout(input: {
  photos: readonly PhotoQueryRecord[];
  groupedFoundation?: GroupedWallFoundation | null;
  referenceWidth: number;
  featuredPhotoIds?: ReadonlySet<string>;
  featuredBox: { width: number; height: number } | null;
  spacing: WallSpacing;
  /** Watches the framed wall's packer step by step (the packer visualizer). */
  trace?: (event: GalleryTraceEvent) => void;
  /** Which framed-wall packer to use: the spiral, or the older two-sweep one (for comparing them). */
  framedPacker?: 'gallery' | 'spiral';
}): WallLayout {
  const { photos, groupedFoundation = null, featuredPhotoIds, featuredBox, spacing } = input;
  const boxWidth = featuredBox?.width ?? 0;
  const boxHeight = featuredBox?.height ?? 0;
  if (featuredBox === null) {
    return {
      ...buildRadialWallLayout({ groups: [], referenceWidth: 0, maxRowHeight: 0, columnWidthFactors: [] }),
      gap: 0,
      spacing,
    };
  }
  const groups: RadialWallGroup[] =
    groupedFoundation?.mode === 'grouped'
      ? groupedFoundation.albums.map((album) => ({
          key: album.area.albumKey,
          photos: album.photos,
        }))
      : groupPhotosByDirectory(photos);
  const options = {
    referenceWidth: input.referenceWidth,
    maxRowHeight: DEFAULT_MAX_ROW_HEIGHT,
    columnWidthFactors: DEFAULT_MOSAIC_COLUMN_FACTORS,
  };
  const gap = radialMeanColumnWidth(options) * WALL_GAP_RATIO[spacing];
  const featured = featuredPhotoIds ? withFeatured(groups, featuredPhotoIds) : groups;
  // On a framed wall the featured frame itself fills the box: its cell is
  // a gap larger, since every frame sits half a gap in from its cell.
  const heroBox =
    spacing === 'framed' ? { width: boxWidth + gap, height: boxHeight + gap } : { width: boxWidth, height: boxHeight };
  const maxTileHeight = montageTileCap(featured, heroBox, gap);
  const layout = spacing === 'framed'
    ? (input.framedPacker === 'gallery' ? buildGalleryWallLayout : buildSpiralWallLayout)({
        groups: featured,
        large: largeFramedPhotos(featured),
        columnWidth: radialMeanColumnWidth(options),
        gap,
        maxRowHeight: options.maxRowHeight,
        ...(boxWidth > 0 && boxHeight > 0 ? { heroBox } : {}),
        ...(maxTileHeight ? { maxTileHeight } : {}),
        ...(input.trace ? { trace: input.trace } : {}),
      })
    : buildRadialWallLayout({
        ...options,
        groups: featured,
        // The column packer stretches tiles a little to close its columns:
        // it aims a few percent under the cap so that stays within it.
        ...(maxTileHeight ? { maxTileHeight: (width: number) => maxTileHeight(width) * COLUMN_CAP_MARGIN } : {}),
        raggedEdge: spacing === 'none',
        ...(boxWidth > 0 && boxHeight > 0 ? { featuredBox: heroBox } : {}),
      });
  if (gap <= 0) return { ...layout, gap, spacing };
  // Each tile sits half a gap in from its cell, with its photo's real size.
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  return {
    ...layout,
    rows: layout.rows.map((row) => ({
      ...row,
      tiles: row.tiles.map((tile) => {
        const photo = byId.get(tile.photoId);
        return insetByGap(
          photo ? { ...tile, sourceWidth: photo.width, sourceHeight: photo.height } : tile,
          gap,
        );
      }),
    })),
    gap,
    spacing,
  };
}

/** Photos at least this wide hang larger on a framed wall. */
const FRAMED_WIDE_ASPECT = 1.9;

/**
 * The largest any other photo may hang, as a share of the smallest
 * featured photo's area on the wall (frames included): a featured photo
 * is always at least three times the size of everything around it.
 */
export const MONTAGE_MAX_AREA_SHARE = 1 / 3;

/** How far under the cap the column packer (no spacing, spacing) aims, leaving room for its stretching. */
const COLUMN_CAP_MARGIN = 0.97;

/**
 * The tallest a cell `width` wide may be so its tile (drawn a gap smaller)
 * stays within the montage's share of the smallest featured photo, or
 * null without featured photos on the wall. `heroBox` is the box hero
 * cells fit in; they are drawn a gap smaller too.
 */
function montageTileCap(
  groups: readonly RadialWallGroup[],
  heroBox: { width: number; height: number },
  gap: number,
): ((width: number) => number) | null {
  let smallest = Number.POSITIVE_INFINITY;
  for (const group of groups) {
    if (!group.featured || group.photos.length < 2) continue;
    const size = featuredTileSize(group.featured, heroBox);
    smallest = Math.min(smallest, Math.max(0, size.width - gap) * Math.max(0, size.height - gap));
  }
  if (!Number.isFinite(smallest)) return null;
  const area = smallest * MONTAGE_MAX_AREA_SHARE;
  return (width) => area / Math.max(1, width - gap) + gap;
}

/** A wall layout, with the gap its tiles were drawn in from their cells. */
export type WallLayout = RadialWallLayout & { gap: number; spacing: WallSpacing };

/**
 * Photos that hang larger on a framed wall: favorites, and photos too
 * wide to be anything but tiny at the usual width. Featured photos have
 * their own size.
 */
function largeFramedPhotos(groups: readonly RadialWallGroup[]): Set<string> {
  const large = new Set<string>();
  for (const group of groups) {
    for (const photo of group.photos) {
      if (photo === group.featured) continue;
      if (photo.starred || photo.width / Math.max(1, photo.height) >= FRAMED_WIDE_ASPECT) large.add(photo.id);
    }
  }
  return large;
}

/** How a tile is framed: a featured photo's hero frame, or a framed wall's. */
export interface TileFrame {
  style: FrameStyle;
  mat: FrameMat;
  kind: 'hero' | 'gallery';
}

/**
 * The frame each framed tile hangs in, by photo id: featured photos'
 * hero tiles always, and on a framed wall every other photo too. Unpicked
 * frames are random, picked once per page load.
 */
export function useTileFrames(
  layout: WallLayout,
  photos: readonly PhotoQueryRecord[],
  photosById: ReadonlyMap<string, PhotoQueryRecord>,
  randomFrames: RandomFramePool = 'standard',
): ReadonlyMap<string, TileFrame> {
  return useMemo(() => {
    const frames = new Map<string, TileFrame>();
    if (layout.spacing === 'framed') {
      for (const photo of photos) frames.set(photo.id, { ...resolvePhotoFrame(photo, randomFrames), kind: 'gallery' });
    }
    for (const id of layout.featuredPhotoIds) {
      const photo = photosById.get(id);
      if (photo) frames.set(id, { ...resolvePhotoFrame(photo, randomFrames), kind: 'hero' });
    }
    return frames;
  }, [layout.spacing, layout.featuredPhotoIds, photos, photosById, randomFrames]);
}

/**
 * Give each group its featured photo. A group spanning several folders
 * can hold several; the one from the shallowest folder wins.
 */
export function withFeatured(
  groups: readonly RadialWallGroup[],
  featuredPhotoIds: ReadonlySet<string>,
): RadialWallGroup[] {
  return groups.map((group) => {
    let featured: PhotoQueryRecord | undefined;
    for (const photo of group.photos) {
      if (!featuredPhotoIds.has(photo.id)) continue;
      if (!featured || folderDepth(photo) < folderDepth(featured)) featured = photo;
    }
    return featured ? { ...group, featured } : group;
  });
}

function folderDepth(photo: PhotoQueryRecord): number {
  return photo.directoryPath === '' ? 0 : photo.directoryPath.split('/').length;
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
