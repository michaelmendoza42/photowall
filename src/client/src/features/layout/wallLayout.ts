// The wall's layout for a spacing: groups the photos (by album or folder),
// gives each group its featured photo, caps the montage around featured
// photos, and runs the packer the spacing calls for (the column packer,
// or a framed wall's gallery packer).

import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import type { WallSpacing } from '../../../../shared/api/curation.js';
import type { GroupedWallFoundation } from './groupedWall.js';
import { featuredTileSize } from './featuredGeometry.js';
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
import { DEFAULT_MAX_ROW_HEIGHT, DEFAULT_MOSAIC_COLUMN_FACTORS } from './worldWidth.js';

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
export function montageTileCap(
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
export function largeFramedPhotos(groups: readonly RadialWallGroup[]): Set<string> {
  const large = new Set<string>();
  for (const group of groups) {
    for (const photo of group.photos) {
      if (photo === group.featured) continue;
      if (photo.starred || photo.width / Math.max(1, photo.height) >= FRAMED_WIDE_ASPECT) large.add(photo.id);
    }
  }
  return large;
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
