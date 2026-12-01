// The wall's layout for a spacing: groups the photos (by album or folder),
// gives each group its featured photo, caps the montage around featured
// photos, and runs the packer the spacing calls for (the column packer,
// or a framed wall's gallery packer).

import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import type { WallSpacing } from '../../../../shared/api/curation.js';
import type { GroupedWallFoundation } from './groupedWall.js';
import { featuredCellSize } from './featuredGeometry.js';
import { insetByGap, WALL_GAP_RATIO } from './wallSpacing.js';
import { buildGalleryWallLayout, type GalleryTraceEvent } from './galleryWall.js';
import { buildSpiralWallLayout, FAVORITE_COLUMNS } from './spiralWall.js';
import {
  buildRadialWallLayout,
  groupPhotosByDirectory,
  radialMeanColumnWidth,
  type RadialWallGroup,
  type RadialWallLayout,
} from './radialWall.js';
import { DEFAULT_MAX_ROW_HEIGHT, DEFAULT_MOSAIC_COLUMN_FACTORS, WALL_TILE_SCALE } from './worldWidth.js';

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
  /**
   * Featured photos hang in a frame (the default). A framed wall always
   * frames them; on the other spacings, unframed ones fill the box bare.
   */
  featuredFrames?: boolean;
  /** Watches the framed wall's packer step by step (the packer visualizer). */
  trace?: (event: GalleryTraceEvent) => void;
  /** Which framed-wall packer to use: the spiral, or the older two-sweep one (for comparing them). */
  framedPacker?: 'gallery' | 'spiral';
}): WallLayout {
  const { photos, groupedFoundation = null, featuredPhotoIds, featuredBox, spacing } = input;
  const heroFramed = spacing === 'framed' || input.featuredFrames !== false;
  const boxWidth = featuredBox?.width ?? 0;
  const boxHeight = featuredBox?.height ?? 0;
  if (featuredBox === null) {
    return {
      ...buildRadialWallLayout({ groups: [], referenceWidth: 0, maxRowHeight: 0, columnWidthFactors: [] }),
      gap: 0,
      spacing,
      tileScale: WALL_TILE_SCALE,
    };
  }
  const groups: RadialWallGroup[] =
    groupedFoundation?.mode === 'grouped'
      ? groupedFoundation.albums.map((album) => ({
          key: album.area.albumKey,
          photos: album.photos,
        }))
      : groupPhotosByDirectory(photos);
  const featured = featuredPhotoIds ? withFeatured(groups, featuredPhotoIds) : groups;
  // The montage always hangs at its usual size, with or without a
  // featured photo: nothing shrinks to make room for one (Michael,
  // 2026-11-30: "featured photos should be ~3x larger. but all that does is
  // shrink the rest of the wall. we need absolute min setting the scale").
  // The cap holds any photo that would be over its share of the featured
  // photo's area, one at a time.
  const options = {
    referenceWidth: input.referenceWidth,
    maxRowHeight: DEFAULT_MAX_ROW_HEIGHT,
    columnWidthFactors: DEFAULT_MOSAIC_COLUMN_FACTORS,
    tileScale: WALL_TILE_SCALE,
  };
  const gap = radialMeanColumnWidth(options) * WALL_GAP_RATIO[spacing];
  // On a framed wall the featured frame itself fills the box: its cell is
  // a gap larger, since every frame sits half a gap in from its cell.
  const heroBox =
    spacing === 'framed' ? { width: boxWidth + gap, height: boxHeight + gap } : { width: boxWidth, height: boxHeight };
  const maxTileHeight = montageTileCap(featured, heroBox, gap, heroFramed);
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
        featuredFramed: heroFramed,
        featuredGap: gap,
      });
  if (gap <= 0) return { ...layout, gap, spacing, tileScale: options.tileScale };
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
    tileScale: options.tileScale,
  };
}

/** Photos at least this wide hang larger on a framed wall. */
const FRAMED_WIDE_ASPECT = 1.9;

/**
 * How many times bigger, by area (frames included), a featured photo is
 * than every other photo on the wall, against the smallest featured photo
 * there. The one knob: the featured photo's own size and the montage's
 * size cap both follow from it.
 */
export const FEATURED_AREA_MULTIPLE = 3;

/**
 * The side of the square box a featured photo is laid out to fill (so a
 * portrait one hangs as large as the same photo turned landscape), for
 * walls of `referenceWidth`: a 3:2 featured photo is FEATURED_AREA_MULTIPLE
 * times the area of a favorite of that shape at its widest. The montage
 * keeps its own size whatever this is; favorites that would hang larger
 * than their share of the featured photo are held to it.
 */
export function featuredBoxSide(referenceWidth: number): number {
  const column = radialMeanColumnWidth({
    referenceWidth,
    columnWidthFactors: DEFAULT_MOSAIC_COLUMN_FACTORS,
    tileScale: WALL_TILE_SCALE,
  });
  return column * FAVORITE_COLUMNS * Math.sqrt(FEATURED_AREA_MULTIPLE);
}

/** The largest any other photo may hang, as a share of the featured photo's area. */
export const MONTAGE_MAX_AREA_SHARE = 1 / FEATURED_AREA_MULTIPLE;

/** How far under the cap the column packer (no spacing, spacing) aims, leaving room for its stretching. */
const COLUMN_CAP_MARGIN = 0.97;

/**
 * The tallest a cell `width` wide may be so its tile (drawn a gap smaller)
 * stays within the montage's share of the smallest featured photo, or
 * null without featured photos on the wall. `heroBox` is the box hero
 * cells fit in; they are drawn a gap smaller too, framed unless
 * `heroFramed` is false.
 */
export function montageTileCap(
  groups: readonly RadialWallGroup[],
  heroBox: { width: number; height: number },
  gap: number,
  heroFramed = true,
): ((width: number) => number) | null {
  let smallest = Number.POSITIVE_INFINITY;
  for (const group of groups) {
    if (!group.featured || group.photos.length < 2) continue;
    const size = featuredCellSize(group.featured, heroBox, heroFramed, gap);
    smallest = Math.min(smallest, Math.max(0, size.width - gap) * Math.max(0, size.height - gap));
  }
  if (!Number.isFinite(smallest)) return null;
  const area = smallest * MONTAGE_MAX_AREA_SHARE;
  return (width) => area / Math.max(1, width - gap) + gap;
}

/** A wall layout, with the gap its tiles were drawn in from their cells. */
export type WallLayout = RadialWallLayout & {
  gap: number;
  spacing: WallSpacing;
  /** The tile scale the wall was hung at (smaller where the featured photo's cap shrank it). */
  tileScale: number;
};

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
