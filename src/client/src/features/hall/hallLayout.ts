// Photo hall layout.
//
// The hall is a looping gallery: two facing walls hung with framed photos
// under a glass vault, with marble columns set half into the walls at a
// steady pitch. Walking past the last column brings you back to the
// first, so the hall is one lap long, a whole number of bays.
//
// Each bay (the wall between two columns) is hung by the framed wall's own
// packer (spiralWall.ts) within the bay's size, turned on its side so the
// wall's height runs across the packer and the hall along it: a featured
// photo first and the frames spiralling out from it, favorites nearest
// the middle and larger, frames on a quarter-column grid whose edges
// stagger, bare wall avoided before seams, and repeats closing whatever
// the photos leave, so each bay's frames meet its columns. Each bay is
// offered a little more than it holds and hangs what fits; the rest carry
// on to the next bay.
//
// Albums keep their order along each wall, each album's photos laid out
// from its middle, so its featured photo and favorites land in its
// central bays. A wall that runs out of photos before the lap ends tops
// its last bays up with repeats, as the main wall does at its edges.
//
// Units are meters, with +y up. The hall starts at z = 0 and runs toward
// -z; `along` is the distance down the hall, so z = -along.

import type { FrameMat, FrameStyle } from '../../../../shared/api/curation.js';
import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import { tileFrameGeometry } from '../wall/featuredFrames.js';
import type { Rect } from '../wall/featuredGeometry.js';
import { groupPhotosByDirectory, type RadialWallGroup } from '../wall/radialWall.js';
import { buildSpiralWallWithin } from '../wall/spiralWall.js';
import {
  largeFramedPhotos,
  montageTileCap,
  withFeatured,
} from '../wall/useRadialWallLayout.js';
import { framedCellAspect, WALL_GAP_RATIO } from '../wall/wallSpacing.js';

export const HALL_WIDTH = 6;
/** Where the vault springs from the walls. */
export const HALL_WALL_HEIGHT = 13.5;
export const HALL_VAULT_RADIUS = HALL_WIDTH / 2;
/** Bottom of the photo mosaic, above the dado. */
export const HALL_MOSAIC_BOTTOM = 0.75;
/** Height of the photo mosaic on each wall. */
export const HALL_MOSAIC_HEIGHT = 8.4;
/** Columns stand with their centers in the wall's face, so half is buried. */
export const COLUMN_RADIUS = 0.42;
/** Distance between neighbouring columns along a wall. */
export const COLUMN_PITCH = 9.5;
/** Bare wall kept between a column and the nearest frame. */
export const COLUMN_CLEARANCE = 0.3;
export const HALL_BAY_LENGTH = COLUMN_PITCH - 2 * (COLUMN_RADIUS + COLUMN_CLEARANCE);
/** The shortest lap, so even a small library makes a hall worth walking. */
export const HALL_MIN_BAYS = 5;
// The packer's tuning is in screen pixels; packing in centimeters keeps
// frame sizes in the same range as on the wall.
const CM = 100;
const WALL_CM = HALL_MOSAIC_HEIGHT * CM;
const BAY_CM = HALL_BAY_LENGTH * CM;
/** A usual frame's size across: six to the wall's height, as on a wall six columns wide. */
const COLUMN_CM = WALL_CM / 6;
/** Gap between frames, as on a framed wall. */
const GAP_CM = COLUMN_CM * WALL_GAP_RATIO.framed;
/** A featured photo's frame: up to about two thirds of the wall's height, and of the bay. */
const HERO_BOX = { width: WALL_CM * 0.62 + GAP_CM, height: BAY_CM * 0.62 + GAP_CM };
/**
 * Photos offered to each bay, as a share of its area at their usual
 * framed size: a little more than fits, so it fills up without leaving
 * room for repeats.
 */
const BAY_OFFER = 1.7;

export type HallSide = 'left' | 'right';

/** A tile is a photo's frame: its cell less half the gap on each side. */
export interface HallTile {
  /** Unique per tile: repeats show a photo more than once. */
  key: string;
  photoId: string;
  side: HallSide;
  /** A favorite (repeats don't count). */
  starred: boolean;
  /** Its album's featured photo, in a hero frame. */
  featured: boolean;
  /** A repeat, topping up a wall that ran out of photos. */
  duplicate: boolean;
  /** Distance down the hall to the tile's near edge. */
  along: number;
  /** The tile's extent along the hall. */
  length: number;
  /** Height of the tile's bottom edge above the floor. */
  bottom: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
}

export interface HallLayout {
  tiles: HallTile[];
  /** Distance down the hall to each pair of facing columns. */
  columns: number[];
  /** One lap: walking this far comes back to the start. */
  length: number;
}

/**
 * Deal photos between the two walls in their order, alternating sides.
 * Favorites alternate among themselves, so each wall gets half of them
 * (the left wall takes the odd one out).
 */
export function splitPhotosBetweenWalls<T extends Pick<PhotoQueryRecord, 'starred'>>(
  photos: readonly T[],
): { left: T[]; right: T[] } {
  const left: T[] = [];
  const right: T[] = [];
  let favorites = 0;
  let others = 0;
  for (const photo of photos) {
    const index = photo.starred ? favorites++ : others++;
    (index % 2 === 0 ? left : right).push(photo);
  }
  return { left, right };
}

/** Where bay `index` starts, down the hall. */
export function hallBayStart(index: number): number {
  return index * COLUMN_PITCH + COLUMN_RADIUS + COLUMN_CLEARANCE;
}

/** The shortest signed distance from `from` to `to` around a loop. */
export function loopDelta(to: number, from: number, length: number): number {
  const delta = (((to - from) % length) + length) % length;
  return delta > length / 2 ? delta - length : delta;
}

/** A photo turned on its side, the way the packer lays the hall's walls out. */
function turned(photo: PhotoQueryRecord): PhotoQueryRecord {
  return { ...photo, width: photo.height, height: photo.width, aspectRatio: photo.height / photo.width };
}

/** About how much of a bay a photo takes, framed, for choosing how many fill one. */
function framedArea(photo: PhotoQueryRecord, large: boolean): number {
  const width = large ? 2 * COLUMN_CM : COLUMN_CM;
  return (width * width) / framedCellAspect(photo, width, GAP_CM);
}

/**
 * An album's photos in the order they fill the wall: its featured photo
 * and favorites in the middle, the rest outward either side, so they hang
 * in the album's central bays.
 */
function middleOut(group: WallGroup): PhotoQueryRecord[] {
  const priority = [
    ...(group.featured ? [group.featured] : []),
    ...group.photos.filter((photo) => photo !== group.featured && photo.starred),
    ...group.photos.filter((photo) => photo !== group.featured && !photo.starred),
  ];
  const before: PhotoQueryRecord[] = [];
  const after: PhotoQueryRecord[] = [];
  priority.forEach((photo, index) => (index % 2 === 0 ? after : before).push(photo));
  return [...before.reverse(), ...after];
}

interface WallGroup {
  key: string;
  photos: PhotoQueryRecord[];
  featured?: PhotoQueryRecord;
}

interface PackedWall {
  tiles: HallTile[];
  bays: number;
}

/** A photo in a bay: its record (turned for packing) and its album. */
interface BayPhoto {
  photo: PhotoQueryRecord;
  group: number;
  /** A repeat topping up the wall after its photos ran out. */
  repeat: boolean;
}

/**
 * Hang one bay with the framed wall's packer, as many of `photos` as fit,
 * its frames in centimeters and turned.
 */
function hangBay(photos: readonly BayPhoto[], groups: readonly WallGroup[]) {
  const byGroup = new Map<number, PhotoQueryRecord[]>();
  for (const { photo, group } of photos) {
    const list = byGroup.get(group) ?? [];
    list.push(photo);
    byGroup.set(group, list);
  }
  const bayGroups: RadialWallGroup[] = [...byGroup].map(([group, list]) => {
    const featured = groups[group]!.featured;
    const hero = featured && list.find((photo) => photo.id === featured.id);
    return { key: `${groups[group]!.key}#${group}`, photos: list, ...(hero ? { featured: hero } : {}) };
  });
  const cap = montageTileCap(bayGroups, HERO_BOX, GAP_CM);
  return buildSpiralWallWithin(
    {
      groups: bayGroups,
      large: largeFramedPhotos(bayGroups),
      columnWidth: COLUMN_CM,
      gap: GAP_CM,
      maxRowHeight: BAY_CM * 2,
      heroBox: HERO_BOX,
      ...(cap ? { maxTileHeight: cap } : {}),
    },
    { width: WALL_CM, height: BAY_CM },
  );
}

/** Hang one wall's albums into `minBays` bays or more, as many as its photos need. */
function packHallWall(groups: readonly WallGroup[], side: HallSide, minBays: number): PackedWall {
  const originals = new Map<string, PhotoQueryRecord>();
  for (const group of groups) for (const photo of group.photos) originals.set(photo.id, photo);
  const sequence: BayPhoto[] = groups.flatMap((group, index) =>
    middleOut(group).map((photo) => ({ photo: turned(photo), group: index, repeat: false })),
  );
  // Photos that hang larger, as on a framed wall (turned, as they're packed).
  const large = largeFramedPhotos(groups.map((group) => ({ key: group.key, photos: group.photos.map(turned) })));
  for (const group of groups) if (group.featured) large.delete(group.featured.id);
  /** A bay past the wall's last photo shows repeats from its start. */
  const fillerBay = (bay: number): BayPhoto[] =>
    sequence.map((source) => ({
      photo: { ...source.photo, id: `${source.photo.id}#repeat${bay}` },
      group: source.group,
      repeat: true,
    }));

  const tiles: HallTile[] = [];
  let pending = sequence.slice();
  let bay = 0;
  for (; pending.length > 0 || bay < minBays; bay += 1) {
    // About a bay's worth and a little more, by area; past the wall's last
    // photo, repeats from its start.
    const offer = (from: readonly BayPhoto[]) => {
      const items: BayPhoto[] = [];
      for (let area = 0; area < WALL_CM * BAY_CM * BAY_OFFER && items.length < from.length; ) {
        const item = from[items.length]!;
        area += framedArea(item.photo, large.has(item.photo.id));
        items.push(item);
      }
      return items;
    };
    const items = offer(pending.length > 0 ? pending : fillerBay(bay));
    let result = hangBay(items, groups);
    let hungItems = items.filter((item) => !result.left.has(item.photo.id));
    if (hungItems.length === 0 && items.length > 0) {
      // Never stall on a photo no bay seems to fit: it hangs on its own.
      result = hangBay(items.slice(0, 1), groups);
      hungItems = items.slice(0, 1);
    }
    if (pending.length > 0) {
      const placed = new Set(hungItems.map((item) => item.photo.id));
      pending = pending.filter((item) => !placed.has(item.photo.id));
    }
    const { layout } = result;
    const scale = BAY_CM / Math.max(1, layout.contentHeight);
    const repeatIds = new Set(hungItems.filter((item) => item.repeat).map((item) => item.photo.id));
    for (const row of layout.rows) {
      for (const tile of row.tiles) {
        const photo = originals.get(tile.photoId.split('#repeat')[0]!);
        if (!photo) continue;
        const duplicate = tile.duplicate === true || repeatIds.has(tile.photoId);
        // Cells are turned: x runs up the wall, y along the hall.
        tiles.push({
          key: `${side}:${bay}:${tiles.length}`,
          photoId: photo.id,
          side,
          starred: photo.starred === true && !duplicate,
          featured: !duplicate && layout.featuredPhotoIds.has(tile.photoId),
          duplicate,
          along: hallBayStart(bay) + (tile.y * scale + GAP_CM / 2) / CM,
          length: Math.max(1, tile.height * scale - GAP_CM) / CM,
          bottom: HALL_MOSAIC_BOTTOM + (tile.x + GAP_CM / 2) / CM,
          height: Math.max(1, tile.width - GAP_CM) / CM,
          sourceWidth: photo.width,
          sourceHeight: photo.height,
        });
      }
    }
  }
  return { tiles, bays: bay };
}

/**
 * Split the photos between the walls and group each wall's share into
 * albums, as the main wall groups them (by folder, in order). Each
 * album's featured photo hangs on alternate walls, album by album.
 */
function wallGroups(photos: readonly PhotoQueryRecord[]): Record<HallSide, WallGroup[]> {
  const groups = withFeatured(
    groupPhotosByDirectory(photos),
    new Set(photos.filter((photo) => photo.featured).map((photo) => photo.id)),
  );
  const featured = new Set(groups.flatMap((group) => (group.featured ? [group.featured] : [])));
  const ordered = groups.flatMap((group) => group.photos.filter((photo) => !featured.has(photo)));
  const { left, right } = splitPhotosBetweenWalls(ordered);
  const bySide = { left: new Set(left), right: new Set(right) };
  const sides: Record<HallSide, WallGroup[]> = { left: [], right: [] };
  let featuredCount = 0;
  for (const group of groups) {
    const heroSide: HallSide = featuredCount % 2 === 0 ? 'left' : 'right';
    if (group.featured) featuredCount += 1;
    for (const side of ['left', 'right'] as const) {
      const photos = group.photos.filter((photo) => bySide[side].has(photo));
      const hero = side === heroSide ? group.featured : undefined;
      if (hero) photos.unshift(hero);
      if (photos.length > 0) sides[side].push({ key: group.key, photos, ...(hero ? { featured: hero } : {}) });
    }
  }
  return sides;
}

export function buildHallLayout(photos: readonly PhotoQueryRecord[]): HallLayout {
  const sides = wallGroups(photos);
  let left = packHallWall(sides.left, 'left', HALL_MIN_BAYS);
  let right = packHallWall(sides.right, 'right', HALL_MIN_BAYS);
  // Both walls run the same number of bays, so the columns pair up.
  if (left.bays < right.bays) left = packHallWall(sides.left, 'left', right.bays);
  if (right.bays < left.bays) right = packHallWall(sides.right, 'right', left.bays);
  const bays = left.bays;
  return {
    tiles: [...left.tiles, ...right.tiles],
    columns: Array.from({ length: bays }, (_, index) => index * COLUMN_PITCH),
    length: bays * COLUMN_PITCH,
  };
}

/**
 * The same hall `times` over, end to end: a ring needs a long enough lap
 * that its curve stays gentle, so a small library goes round more than once.
 */
export function repeatHallLayout(layout: HallLayout, times: number): HallLayout {
  if (times <= 1) return layout;
  const copies = Array.from({ length: times }, (_, copy) => copy);
  return {
    tiles: copies.flatMap((copy) =>
      layout.tiles.map((tile) => ({
        ...tile,
        key: `${tile.key}:${copy}`,
        along: tile.along + copy * layout.length,
        starred: tile.starred && copy === 0,
        duplicate: tile.duplicate || copy > 0,
      })),
    ),
    columns: copies.flatMap((copy) => layout.columns.map((along) => along + copy * layout.length)),
    length: layout.length * times,
  };
}

/** Center of a tile in hall coordinates. */
export function hallTileCenter(tile: HallTile): { x: number; y: number; z: number } {
  return {
    x: (tile.side === 'left' ? -1 : 1) * HALL_WIDTH / 2,
    y: tile.bottom + tile.height / 2,
    z: -(tile.along + tile.length / 2),
  };
}

/**
 * Where the photo sits in its frame, uncropped and centered, and how wide
 * the moulding is, as the framed wall draws it (a hero frame for a
 * featured photo). `x` runs along the hall from the frame's near edge and
 * `y` up from its bottom.
 */
export function hallFrameGeometry(
  tile: HallTile,
  style: FrameStyle,
  mat: FrameMat,
): { photo: Rect; moulding: number } {
  return tileFrameGeometry(
    { x: 0, y: 0, width: tile.length, height: tile.height },
    { width: tile.sourceWidth, height: tile.sourceHeight },
    { style, mat, kind: tile.featured ? 'hero' : 'gallery' },
  );
}
