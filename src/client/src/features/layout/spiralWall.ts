// Layout for framed walls: a gallery wall that spirals out from its middle.
//
// One album is the main one, hung at the middle (the album whose featured
// photo the wall opens on). A loose guess of the room each album needs
// gives a square for the wall, shared out as a power diagram with the main
// album's seed at its middle and the others' around it. Each album's
// featured photo hangs first, at its starting point, then all the albums
// grow together, ring by ring, each from its own start: every step fills
// the open spot that is (relative to its album's size) nearest an album's
// start. Where two albums meet, their edges interlock like any other
// frames, and an album that runs out of photos leaves its open spots to
// its neighbours.
//
// Every frame hung offers spots touching it on all four sides, and a frame
// hung at one may slide back into the corner it meets, so edges stagger.
// Of the next few photos and sizes that fit a spot, the one that leaves
// the least bare wall wins: bare wall reads worse than a seam, so a frame
// that would leave a gap too narrow for any frame (to a neighbour or the
// wall's edge) pays for every bit of it, and one that sits loose pays
// too. After that, gaps running straight for long cost, and so does a
// frame that's far off its photo's shape. A frame's mat takes up any gap
// too small for another frame. Favorites are first in line, so they hang
// nearest their album's middle.
//
// Growing past the square costs extra, so the albums fill it out square
// before spilling over. The wall is as big as they grew, its edges set
// where the fewest frames end too close to them for a frame to fit. A
// cleanup pass then fills it out: repeats fill the open spots within it,
// any pocket the spots never reached takes a repeat sized to it, and the
// frames around what's left grow their mats across it.
//
// Positions are in a square grid a quarter of a usual column across, so
// frame edges either line up or sit at least a quarter column apart: no
// sliver too thin for a mat or a frame to take up.

import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import { featuredTileSize } from './featuredGeometry.js';
import type { DecisionOption, GalleryTraceEvent, GalleryWallOptions } from './galleryWall.js';
import { buildPackedRows, type PackedTile } from './packer.js';
import { buildRegions, type RadialWallLayout } from './radialWall.js';
import { stableUnitInterval } from './seeded.js';
import { stableShufflePhotos } from './shuffle.js';
import { framedCellAspect } from './wallSpacing.js';

/** Grid cells per usual column width. */
const CELLS_PER_COLUMN = 4;
/** Widths (cells) an ordinary frame takes: 0.75 to 1.5 columns. */
const WIDTHS = [3, 4, 5, 6];
/** Widths a favorite takes: 1.5 to 2 columns. */
const FAVORITE_WIDTHS = [8, 7, 6];
/** Widths a larger frame tries: 2 to 2.5 columns. */
const LARGE_WIDTHS = [10, 9, 8];
/**
 * The widest a favorite usually hangs, in usual columns. Where the
 * featured photo's size cap would squash it, the whole wall's columns
 * narrow until it fits (wallLayout).
 */
export const FAVORITE_COLUMNS = Math.max(...FAVORITE_WIDTHS) / CELLS_PER_COLUMN;
/** The widths tried, for: ordinary, favorite, large, large favorite. */
const WIDTH_CHOICES = [WIDTHS, [...FAVORITE_WIDTHS, ...WIDTHS], [...LARGE_WIDTHS, ...WIDTHS], [...LARGE_WIDTHS, ...FAVORITE_WIDTHS, ...WIDTHS]];
/**
 * The usual width each ordinary photo is given (its own, the same every
 * load) and the share of photos given it: most one column, the rest
 * spread smaller and larger, so the wall's sizes vary (Michael,
 * 2026-11-22: "there should be a wider variance in photo sizes").
 */
const USUAL_WIDTHS: ReadonlyArray<readonly [width: number, share: number]> = [
  [3, 0.25],
  [4, 0.4],
  [5, 0.25],
  [6, 0.1],
];
/** What a frame a column off its photo's usual width costs. */
const OFF_USUAL = 150;
/** A loop join may run straight (no frame across it) at most this far (cells)... */
const JOIN_MAX_STRAIGHT = 2 * CELLS_PER_COLUMN;
/** ...or a repeat is hung across it there, in up to this many rounds. */
const JOIN_BREAK_ROUNDS = 3;
/** What an original hung again by a loop join pays per cell it moves from where it was... */
const JOIN_MOVE_COST = 6;
/** ...for not hanging across the join (the line it breaks)... */
const JOIN_NOT_ACROSS = 300;
/** ...and for a size other than the one it had. */
const JOIN_RESIZE_COST = 40;
/** How far (cells) either side of a loop join its repeats are taken down and hung again. */
const JOIN_BAND = Math.round(CELLS_PER_COLUMN * 1.5);
/** No frame shorter than this (cells): half a column. */
const MIN_HEIGHT = 2;
/** A gap narrower than this beside a frame can't take another frame: the mat closes it. */
const SNAP = Math.min(...WIDTHS);
/** How far a frame may grow (share of its photo's own size) to close a gap. */
const SNAP_MAX_GROW = 0.3;
/** How far (cells) a frame may slide back from its spot into a corner. */
const SLIDE_REACH = CELLS_PER_COLUMN * 2;
/** Buckets (cells) of the spatial index, and of the record of where frames last hung. */
const BUCKET = CELLS_PER_COLUMN;
/**
 * The spatial index's table of buckets: this many a side, starting this
 * many before the wall's origin (a wall grows a little past it both ways).
 * A wall of some thousands of photos is a few dozen buckets a side.
 */
const BUCKET_TABLE = 512;
const BUCKET_TABLE_START = 128;
const CHANGE_BUCKET = 4 * CELLS_PER_COLUMN;
/** Open spots looked at each step, nearest the middle first. */
const SPOTS = 12;
/** Photos looked ahead through, per spot. */
const LOOKAHEAD = 5;
/** How far (cells) from a spot a new frame can change how frames would hang there. */
const INFLUENCE = Math.ceil(CELLS_PER_COLUMN * 6.5);
/** What a favorite hung a column smaller than usual costs (a quarter of it a grid step smaller). */
const FAVORITE_SMALLER = 80;
/** What leaving a square column of wall bare in a gap too narrow for a frame costs. */
const HOLE_COST = 1000;
/** A favorite pays this share of it: better near the middle with a sliver beside it (closed up later) than far out. */
const FAVORITE_HOLE_SHARE = 0.3;
/** What a frame with none of its outline against a neighbour costs (less, the snugger it sits). */
const LOOSE_COST = 120;
/** What a favorite that could hang two columns wide near the middle costs hung any smaller. */
const NOT_HUNG_LARGER = 100;
/** What a frame whose height on the grid is a whole height off its photo's shape costs. */
const ROUNDING_COST = 400;
/** What hanging a photo ahead of each favorite waiting in line costs. */
const FAVORITE_WAIT = 60;
/** Pockets up to this deep (cells) that no frame filled get taken up by the mats around them... */
const POCKET = 2 * Math.min(...WIDTHS);
/** ...each frame growing by up to this share of its size. */
const POCKET_GROW = 0.5;
/**
 * No frame is ever more than this far off its photo's shape (its height
 * against the photo's own at that width, either way): its mat takes up a
 * little, never a lot (Michael, 2026-11-20: "i don't think this should be
 * possible", of a landscape photo in a tall frame of mat).
 */
const MAX_OFF_SHAPE = 1.3;
/** In the photo hall's bays (no shape limit), a pocket's repeat may be this much off its photo's shape... */
const HALL_POCKET_MAT = 1.5;
/** Nodes the backtracking may try per window before it gives up on it: moving repeats only... */
const RETILE_BUDGET = 1200;
/** ...and, where that fails, moving the originals too (a wider search, so a tighter budget). */
const RETILE_ORIGINALS_BUDGET = 400;
/** Nodes the originals' search may try over the whole wall (biggest bare patches first), so a big wall stays quick. */
const RETILE_ORIGINALS_TOTAL = 15000;
/** Windows (cells across) the backtracking works along bare wall in, smallest first. */
const RETILE_WINDOWS = [10, 14];
/** ...looking this far through its album for the best fit. */
const POCKET_LOOKAHEAD = 24;
/** ...or, for a repeat, this share (both always within MAX_OFF_SHAPE of its photo's shape). */
const REPEAT_POCKET_GROW = 1.5;
/** Rounds of repeats making way for holes they box in. */
const REFILL_ROUNDS = 3;
/** Bare patches at least this many cells across each way count as holes. */
const HOLE_MIN = 1;
/** A frame growing across a hole may shorten this many cells at an end to get past a neighbour poking in (none: on the quarter-column grid frames never poke in by less than a cell). */
const TRIM = 0;
/** The smallest repeat (cells) that may fill a hole no usual-size frame fits: half a column each way. */
const FILLER_WIDTH = 2;
const FILLER_HEIGHT = 2;
/** No photo hangs more than this many times on a wall (once, and one repeat). */
const MAX_USES = 2;
/** Photos the cleanup looks through for a repeat that fits a gap. */
const REPEAT_LOOKAHEAD = 24;
/** Within fixed edges, a spot is tried this many times before it's dropped (every photo has to fit). */
const FIXED_PATIENCE = 6;
/** A spot that fits nothing this many times is dropped. */
const SPOT_PATIENCE = 2;
/** Edges this close sideways (cells) read as one continuing gap (on the grid, only those exactly in line). */
const LINE_REACH = 0;
/** A gap may run straight this far (cells) for free... */
const SEAM_FREE = CELLS_PER_COLUMN * 2.2;
/** ...and costs this much per column beyond. */
const SEAM_COST = 120;
/** The middle zone around each album's center where favorites hang larger, as a share of the zone their area needs. */
const MIDDLE_ZONE_SPARE = 1.6;
/**
 * The wall's square, as a share of its photos' area at one column wide:
 * kept small, since frames hang smaller on average and the growth pulls in
 * to fill it before spilling past it.
 */
const ALBUM_SPARE = 0.6;
/** How much more growing outside the wall's square costs than inside it. */
const SQUARE_PULL = 16;
const SHUFFLE_SEED = 'spiral-wall';
/** A wall whose repeats are more than this share of its photos is hung again within straight edges... */
const REFIT_ABOVE = 0.06;
/** ...first with its originals' frames this many times its area (a little tight)... */
const REFIT_FILL = 1.03;
/** ...growing by this much each time they don't all fit (only walls up to REFIT_MAX_PHOTOS: hanging a big wall again costs too long). */
const REFIT_GROWTH = 1.03;
const REFIT_ATTEMPTS = 6;
const REFIT_MAX_PHOTOS = 1500;
/** Then halving the step back toward the tightest size that holds every photo this many times. */
const REFIT_HALVINGS = 2;
/** Options kept per step in the trace. */
const DECISION_OPTIONS_SHOWN = 24;

const EMPTY: RadialWallLayout = {
  rows: [],
  contentHeight: 0,
  packedPhotoCount: 0,
  worldWidth: 0,
  groupCenters: new Map(),
  featuredPhotoIds: new Set(),
};

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Frame extends Rect {
  id: number;
  group: number;
  photo: PhotoQueryRecord;
  repeat: boolean;
  large: boolean;
  hero: boolean;
  /** Taken down in the cleanup (a repeat making way for a better fit). */
  gone?: boolean;
  /**
   * Stands in, while a loop join is hung, for the part of a frame that
   * crosses the wall's edge and shows on the far side: nothing hangs
   * there, and the cleanup never moves, grows or takes it down.
   */
  pinned?: boolean;
  /** The featured tile's own size (px), for a hero. */
  size?: { width: number; height: number };
}

/** Which way a frame extends from its spot: right/left and down/up. */
type Quadrant = 'se' | 'sw' | 'ne' | 'nw';

interface Placement {
  grown: Rect;
  slid: string;
  parts: Record<string, number>;
  cost: number;
}

interface Spot {
  x: number;
  y: number;
  q: Quadrant;
  distance: number;
  misses: number;
  /** How each frame size would hang here, as of `cachedAt`. */
  cache?: Map<number, Placement[] | string>;
  /** The album it belongs to, as of when it was last taken from the heap. */
  owner?: number;
  cachedAt?: number;
}

export function buildSpiralWallLayout(options: GalleryWallOptions): RadialWallLayout {
  const { trace, ...quiet } = options;
  // Trial hangings compare sizes; only the one kept has its loop joins hung.
  const first = hangSpiral(quiet, null, null, false, false);
  if (!first) return EMPTY;
  let chosen: { fixed: Rect | null; hung: Hung } = { fixed: null, hung: first };
  // Repeats filling out a ragged edge: hang it again within straight
  // edges, a little inside what it grew to, as tight as the photos allow.
  if (first.repeats > first.originals * REFIT_ABOVE && first.originals <= REFIT_MAX_PHOTOS) {
    const { wall } = first;
    const boundsAt = (scale: number): Rect => {
      const w = Math.round(wall.w * scale);
      const h = Math.round(wall.h * scale);
      let x0 = Math.round(wall.x + (wall.w - w) / 2);
      let y0 = Math.round(wall.y + (wall.h - h) / 2);
      let x1 = x0 + w;
      let y1 = y0 + h;
      for (const hero of first.heroes) {
        x0 = Math.min(x0, hero.x);
        y0 = Math.min(y0, hero.y);
        x1 = Math.max(x1, hero.x + hero.w);
        y1 = Math.max(y1, hero.y + hero.h);
      }
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    };
    const tryScale = (scale: number) => {
      const fixed = boundsAt(scale);
      const hung = hangSpiral(quiet, fixed, null, false, false);
      if (hung && hung.repeats < chosen.hung.repeats) chosen = { fixed, hung };
      return hung !== null;
    };
    // Up a step at a time from tight until every photo fits, then halve
    // the step back toward the tightest that fits.
    let low = Math.min(1, Math.sqrt(first.used / REFIT_FILL / (wall.w * wall.h)));
    let high: number | null = null;
    for (let scale = low, attempt = 0; attempt < REFIT_ATTEMPTS && scale <= 1; attempt += 1, scale *= REFIT_GROWTH) {
      if (tryScale(scale)) {
        high = scale;
        break;
      }
      low = scale;
    }
    for (let step = 0; high !== null && step < REFIT_HALVINGS; step += 1) {
      const middle = (low + high) / 2;
      if (tryScale(middle)) high = middle;
      else low = middle;
    }
  }
  if (trace) return hangSpiral(options, chosen.fixed)?.layout ?? chosen.hung.layout;
  return chosen.hung.finish?.() ?? chosen.hung.layout;
}

/**
 * A wall hung within a set size (px) instead of as big as it grows,
 * hanging as many of its photos as fit: the photo hall hangs each bay of
 * its walls this way, carrying `left` (the photos that didn't fit, by id)
 * on to the next. `repeats` counts the frames filling it out.
 */
export function buildSpiralWallWithin(
  options: GalleryWallOptions,
  size: { width: number; height: number },
): { layout: RadialWallLayout; repeats: number; left: Set<string> } {
  const cell = options.columnWidth / CELLS_PER_COLUMN;
  const hung = hangSpiral(options, null, { w: Math.round(size.width / cell), h: Math.round(size.height / cell) }, true);
  return hung
    ? { layout: hung.layout, repeats: hung.repeats, left: hung.left }
    : { layout: EMPTY, repeats: 0, left: new Set(options.groups.flatMap((group) => group.photos.map((photo) => photo.id))) };
}

interface Hung {
  layout: RadialWallLayout;
  /** A trial hanging's layout with its loop joins hung (see hangSpiral's `joins`). */
  finish?: () => RadialWallLayout;
  /** The wall's bounds (cells). */
  wall: Rect;
  heroes: Rect[];
  originals: number;
  repeats: number;
  /** The area (cells) the originals' frames take up. */
  used: number;
  /** Photos that didn't fit set bounds, by id (only when hanging what fits). */
  left: Set<string>;
}

/**
 * The wall hung as a spiral: within `fixed` bounds (cells), within a
 * `within` size (cells) centered on its middle, or as big as it grows.
 * Null if set bounds couldn't hold every photo, unless `whatFits`, which
 * hangs as many as fit and reports the rest.
 */
function hangSpiral(
  options: GalleryWallOptions,
  fixed: Rect | null,
  within: { w: number; h: number } | null = null,
  whatFits = false,
  /** Hang the loop's joins too (see tessellateJoin); trial hangings skip it. */
  joins = true,
): Hung | null {
  const groups = options.groups.filter((group) => group.photos.length > 0);
  const photos = groups.flatMap((group) => group.photos);
  if (photos.length === 0 || !(options.columnWidth > 0)) return null;
  const cell = options.columnWidth / CELLS_PER_COLUMN;
  const { gap } = options;

  const heroPhotos = groups.map((group) =>
    options.heroBox && group.featured && group.photos.length > 1 && group.photos.includes(group.featured)
      ? group.featured
      : null,
  );
  const heroSizes = heroPhotos.map((photo) => (photo ? featuredTileSize(photo, options.heroBox!) : null));
  const heroCells = heroSizes.map((size) =>
    size ? { w: Math.ceil(size.width / cell), h: Math.ceil(size.height / cell) } : null,
  );
  /** Cells tall a photo's frame is at `w` cells wide. */
  const heights = new Map<PhotoQueryRecord, number[]>();
  const heightFor = (photo: PhotoQueryRecord, w: number) => {
    let byWidth = heights.get(photo);
    if (!byWidth) heights.set(photo, (byWidth = []));
    return (byWidth[w] ??= Math.max(MIN_HEIGHT, Math.round(w / framedCellAspect(photo, w * cell, gap))));
  };
  // The photo hall's bays (hung within set bounds) fill flush to their
  // columns as they always have; the framed wall keeps every frame close
  // to its photo's shape.
  const maxOffShape = within ? Number.POSITIVE_INFINITY : MAX_OFF_SHAPE;
  /**
   * How far a `w` × `h` frame is off its photo's shape (1 is exact), against
   * the photo's true height at that width, not the floor frames are held
   * to: a panorama in a small frame is off its shape however short it is.
   */
  const offShape = (photo: PhotoQueryRecord, w: number, h: number) => {
    const natural = w / framedCellAspect(photo, w * cell, gap);
    return Math.max(h / natural, natural / h);
  };
  /** offShape for a frame's cells measured in wall px rather than grid cells. */
  const offShapePx = (photo: PhotoQueryRecord, width: number, height: number) => {
    const natural = width / framedCellAspect(photo, width, gap);
    return Math.max(height / natural, natural / height);
  };
  /** Whether a `w` × `h` frame is close enough to its photo's shape. */
  const fitsShape = (photo: PhotoQueryRecord, w: number, h: number) =>
    offShape(photo, w, h) <= maxOffShape + 1e-9;
  /** Whether a photo fits within the shape limit at any of `widths` (worked out once per photo and set of widths). */
  const fitsAnywhere = new Map<PhotoQueryRecord, Map<readonly number[], boolean>>();
  const fitsSomeWidth = (photo: PhotoQueryRecord, widths: readonly number[]) => {
    let byWidths = fitsAnywhere.get(photo);
    if (!byWidths) fitsAnywhere.set(photo, (byWidths = new Map()));
    let fits = byWidths.get(widths);
    if (fits === undefined) {
      fits = widths.some((w) => fitsShape(photo, w, Math.min(heightFor(photo, w), capFor(w))));
      byWidths.set(widths, fits);
    }
    return fits;
  };
  /** The most cells tall a frame `w` cells wide may be. */
  const caps: number[] = [];
  const capFor = (w: number) =>
    (caps[w] ??= options.maxTileHeight ? Math.floor(options.maxTileHeight(w * cell) / cell) : Number.POSITIVE_INFINITY);
  /** The size a favorite usually hangs at: the largest favorite size the size cap allows. */
  const favoriteUsuals = new Map<PhotoQueryRecord, number>();
  const favoriteUsual = (photo: PhotoQueryRecord) => {
    let usual = favoriteUsuals.get(photo);
    if (usual === undefined) {
      usual =
        [...FAVORITE_WIDTHS, ...[...WIDTHS].reverse()].find((w) => capFor(w) >= heightFor(photo, w)) ?? CELLS_PER_COLUMN;
      favoriteUsuals.set(photo, usual);
    }
    return usual;
  };
  /** An ordinary photo's own usual width: its pick from USUAL_WIDTHS, narrower where the size cap needs. */
  const ordinaryUsuals = new Map<PhotoQueryRecord, number>();
  const ordinaryUsual = (photo: PhotoQueryRecord) => {
    let usual = ordinaryUsuals.get(photo);
    if (usual === undefined) {
      let pick = stableUnitInterval('spiral-usual-width', photo.id);
      usual = USUAL_WIDTHS[USUAL_WIDTHS.length - 1]![0];
      for (const [width, share] of USUAL_WIDTHS) {
        if ((pick -= share) < 0) {
          usual = width;
          break;
        }
      }
      while (usual > Math.min(...WIDTHS) && capFor(usual) < heightFor(photo, usual)) usual -= 1;
      ordinaryUsuals.set(photo, usual);
    }
    return usual;
  };
  /**
   * The widths a photo tries: its usual ones, and when the size cap would
   * squash it at every one of those, the widest narrower one where its
   * whole frame fits the cap, so it hangs smaller in its own shape.
   */
  const shrunkWidths = new Map<PhotoQueryRecord, Map<readonly number[], readonly number[]>>();
  const widthsFor = (photo: PhotoQueryRecord, choices: readonly number[]): readonly number[] => {
    let byChoices = shrunkWidths.get(photo);
    if (!byChoices) shrunkWidths.set(photo, (byChoices = new Map()));
    let widths = byChoices.get(choices);
    if (widths === undefined) {
      widths = choices;
      if (choices.every((w) => capFor(w) < heightFor(photo, w) * 0.75)) {
        for (let w = Math.min(...choices) - 1; w >= 1; w -= 1) {
          if (capFor(w) >= heightFor(photo, w)) {
            widths = [...choices, w];
            break;
          }
        }
      }
      byChoices.set(choices, widths);
    }
    return widths;
  };
  /**
   * Whether a photo has a width (an ordinary one, or the narrower one
   * `widthsFor` gives it) its frame keeps most of its height
   * at under the size cap. One that hasn't (a very tall portrait under a low
   * cap) hangs capped instead, rather than fit nowhere and empty the wall.
   */
  const fitsUnderCap = new Map<PhotoQueryRecord, boolean>();
  const fitsCap = (photo: PhotoQueryRecord) => {
    let fits = fitsUnderCap.get(photo);
    if (fits === undefined) {
      fits = widthsFor(photo, WIDTHS).some((w) => capFor(w) >= heightFor(photo, w) * 0.75);
      fitsUnderCap.set(photo, fits);
    }
    return fits;
  };
  const hangsLarge = new Set(
    photos
      .filter((photo) => options.large.has(photo.id))
      .filter((photo) => LARGE_WIDTHS.some((w) => capFor(w) >= heightFor(photo, w) * 0.75))
      .map((photo) => photo.id),
  );

  // A loose guess at each album's room (cells), and a square holding them
  // all: each album's share of it is a power diagram around a seed, the
  // main album's at the middle.
  const areas = groups.map((group, index) =>
    group.photos.reduce(
      (sum, photo) =>
        sum +
        (heroPhotos[index] === photo
          ? heroCells[index]!.w * heroCells[index]!.h
          : CELLS_PER_COLUMN * heightFor(photo, CELLS_PER_COLUMN)),
      0,
    ),
  );
  const radii = areas.map((area) => Math.max(CELLS_PER_COLUMN, Math.sqrt((area * ALBUM_SPARE) / Math.PI)));
  const side = Math.sqrt(areas.reduce((sum, area) => sum + area, 0) * ALBUM_SPARE);
  const main = mainAlbum(groups.map((group) => group.key), heroPhotos);
  const order = [main, ...groups.map((_, i) => i).filter((i) => i !== main)];
  const regions = buildRegions(order.map((i) => areas[i]!), side, side, 0);
  const seeds = groups.map(() => ({ x: side / 2, y: side / 2 }));
  order.forEach((group, at) => {
    seeds[group] = { ...regions.seeds[at]! };
  });

  // Photos hang nearest the middle first: favorites lead.
  const queues = groups.map((group, index) => {
    const shuffled = stableShufflePhotos(
      group.photos.filter((photo) => photo !== heroPhotos[index]),
      `${SHUFFLE_SEED}:${index}`,
    );
    return [...shuffled.filter((photo) => photo.starred), ...shuffled.filter((photo) => !photo.starred)];
  });
  // Each album's middle zone: room for its featured photo and favorites.
  const middleZones = groups.map((group, index) => {
    const area = group.photos
      .filter((photo) => photo !== heroPhotos[index] && (photo.starred || hangsLarge.has(photo.id)))
      .reduce((sum, photo) => {
        const w = hangsLarge.has(photo.id) ? LARGE_WIDTHS[0]! : FAVORITE_WIDTHS[0]!;
        return sum + w * heightFor(photo, w);
      }, 0);
    const hero = heroCells[index];
    return Math.sqrt(((area + (hero ? hero.w * hero.h : 0)) * MIDDLE_ZONE_SPARE) / Math.PI);
  });

  // Trace events wait until the wall's bounds are known (positions shift
  // so the wall starts at 0, 0).
  const traced: GalleryTraceEvent[] = [];
  const trace = options.trace ? (event: GalleryTraceEvent) => traced.push(event) : undefined;

  const heads = queues.map(() => 0);
  // How many times each photo hangs: every photo once before any repeats,
  // and none more than twice (Michael, 2026-11-16).
  const uses = new Map<PhotoQueryRecord, number>();
  // Repeats come from the favorites first.
  const repeatOrders = queues.map((queue) => [...queue.filter((p) => p.starred), ...queue.filter((p) => !p.starred)]);
  /**
   * The next `count` photos a repeat may show for an album: its own first,
   * favorites first, then other albums', any not yet hung twice; only when
   * every photo has, a third time.
   */
  const repeatChoices = (group: number, count: number): PhotoQueryRecord[] => {
    const out: PhotoQueryRecord[] = [];
    const fresh = (photo: PhotoQueryRecord) => (uses.get(photo) ?? 0) < MAX_USES;
    for (const photo of repeatOrders[group]!) {
      if (out.length >= count) return out;
      if (fresh(photo)) out.push(photo);
    }
    for (let other = 0; other < repeatOrders.length && out.length < count; other += 1) {
      if (other === group) continue;
      for (const photo of repeatOrders[other]!) {
        if (out.length >= count) break;
        if (fresh(photo)) out.push(photo);
      }
    }
    if (out.length === 0) out.push(...repeatOrders[group]!.slice(0, count));
    return out;
  };
  let photosLeft = queues.reduce((sum, queue) => sum + queue.length, 0);
  let frames: Frame[] = [];
  // The wall's bounds: open until the albums have grown, then fixed.
  const edges: Rect | null =
    fixed ??
    (within
      ? { x: Math.round(side / 2 - within.w / 2), y: Math.round(side / 2 - within.h / 2), w: within.w, h: within.h }
      : null);
  let bounds: Rect | null = edges;
  let cleaning = false;

  // Spatial index: frames by column-sized bucket. It's asked about a
  // million times a wall, so the buckets sit in a flat table (no hashing);
  // a wall that outgrows the table keeps the rest in a map.
  const table: Array<number[] | undefined> = new Array(BUCKET_TABLE * BUCKET_TABLE);
  const tabled: number[] = [];
  const beyond = new Map<number, number[]>();
  const bucketKey = (bx: number, by: number) => bx * 65536 + by;
  /** A bucket's place in the table, or -1 beyond it. */
  const slotOf = (bx: number, by: number) => {
    const tx = bx + BUCKET_TABLE_START;
    const ty = by + BUCKET_TABLE_START;
    return tx >= 0 && tx < BUCKET_TABLE && ty >= 0 && ty < BUCKET_TABLE ? tx * BUCKET_TABLE + ty : -1;
  };
  const bucketAt = (bx: number, by: number) => {
    const slot = slotOf(bx, by);
    return slot >= 0 ? table[slot] : beyond.get(bucketKey(bx, by));
  };
  const clearBuckets = () => {
    for (const slot of tabled) table[slot] = undefined;
    tabled.length = 0;
    beyond.clear();
  };
  const index = (frame: Frame, at: number) => {
    for (let bx = Math.floor(frame.x / BUCKET); bx <= Math.floor((frame.x + frame.w - 1) / BUCKET); bx += 1) {
      for (let by = Math.floor(frame.y / BUCKET); by <= Math.floor((frame.y + frame.h - 1) / BUCKET); by += 1) {
        const list = bucketAt(bx, by);
        if (list) {
          if (list[list.length - 1] !== at) list.push(at);
          continue;
        }
        const slot = slotOf(bx, by);
        if (slot >= 0) {
          table[slot] = [at];
          tabled.push(slot);
        } else beyond.set(bucketKey(bx, by), [at]);
      }
    }
  };
  /** Frames that overlap (or, with `margin`, come within it of) a rect. */
  const stamps: number[] = [];
  let stamp = 0;
  const near = (rect: Rect, margin = 0): Frame[] => {
    const found: Frame[] = [];
    stamp += 1;
    const x0 = rect.x - margin;
    const y0 = rect.y - margin;
    const x1 = rect.x + rect.w + margin;
    const y1 = rect.y + rect.h + margin;
    const bx1 = Math.floor((x1 - 1) / BUCKET);
    const by0 = Math.floor(y0 / BUCKET);
    const by1 = Math.floor((y1 - 1) / BUCKET);
    for (let bx = Math.floor(x0 / BUCKET); bx <= bx1; bx += 1) {
      for (let by = by0; by <= by1; by += 1) {
        const list = bucketAt(bx, by);
        if (!list) continue;
        for (let at = 0; at < list.length; at += 1) {
          const i = list[at]!;
          if (stamps[i] === stamp) continue;
          stamps[i] = stamp;
          const f = frames[i]!;
          if (f.gone) continue;
          if (f.x < x1 && f.x + f.w > x0 && f.y < y1 && f.y + f.h > y0) found.push(f);
        }
      }
    }
    return found;
  };
  /** Whether any frame overlaps a rect (`near(rect).length > 0`, without the list). */
  const taken = (rect: Rect): boolean => {
    const x1 = rect.x + rect.w;
    const y1 = rect.y + rect.h;
    const bx1 = Math.floor((x1 - 1) / BUCKET);
    const by0 = Math.floor(rect.y / BUCKET);
    const by1 = Math.floor((y1 - 1) / BUCKET);
    for (let bx = Math.floor(rect.x / BUCKET); bx <= bx1; bx += 1) {
      for (let by = by0; by <= by1; by += 1) {
        const list = bucketAt(bx, by);
        if (!list) continue;
        for (let at = 0; at < list.length; at += 1) {
          const f = frames[list[at]!]!;
          if (!f.gone && f.x < x1 && f.x + f.w > rect.x && f.y < y1 && f.y + f.h > rect.y) return true;
        }
      }
    }
    return false;
  };
  const inside = (rect: Rect) =>
    !bounds ||
    (rect.x >= bounds.x && rect.y >= bounds.y && rect.x + rect.w <= bounds.x + bounds.w && rect.y + rect.h <= bounds.y + bounds.h);
  const free = (rect: Rect) => inside(rect) && !taken(rect);

  // Gap lines between frames, for seams: vertical by x, horizontal by y,
  // each kept as sorted runs (frame edges that touch end to end merge).
  type Runs = Array<[number, number]>;
  const verticalLines = new Map<number, Runs>();
  const horizontalLines = new Map<number, Runs>();
  /** The first run that ends at or after `at`. */
  const firstEndingFrom = (runs: Runs, at: number) => {
    let lo = 0;
    let hi = runs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (runs[mid]![1] < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const addLine = (lines: Map<number, Runs>, at: number, from: number, to: number) => {
    let runs = lines.get(at);
    if (!runs) lines.set(at, (runs = []));
    const i = firstEndingFrom(runs, from);
    let lo = from;
    let hi = to;
    let end = i;
    while (end < runs.length && runs[end]![0] <= hi) {
      lo = Math.min(lo, runs[end]![0]);
      hi = Math.max(hi, runs[end]![1]);
      end += 1;
    }
    runs.splice(i, end - i, [lo, hi]);
  };
  /** How long the gap along `at` would run straight with a frame edge from `from` to `to` on it. */
  const lineLength = (lines: Map<number, Runs>, at: number, from: number, to: number) => {
    let lo = from;
    let hi = to;
    for (let grew = true; grew; ) {
      grew = false;
      for (let k = at - LINE_REACH; k <= at + LINE_REACH; k += 1) {
        const runs = lines.get(k);
        if (!runs) continue;
        for (let i = firstEndingFrom(runs, lo); i < runs.length && runs[i]![0] <= hi; i += 1) {
          if (runs[i]![0] < lo) {
            lo = runs[i]![0];
            grew = true;
          }
          if (runs[i]![1] > hi) {
            hi = runs[i]![1];
            grew = true;
          }
        }
      }
    }
    return hi - lo;
  };

  const hasOriginals = (group: number) => heads[group]! < queues[group]!.length;
  const anyPhotos = (group: number) => queues[group]!.length > 0;
  const hasPhotos = (group: number) => (photosLeft > 0 ? hasOriginals(group) : anyPhotos(group));
  /**
   * How far a point is from an album's start, relative to the album's
   * room, and more so outside the square (so the wall fills out square).
   */
  const reach = (x: number, y: number, group: number) => {
    const seed = seeds[group]!;
    const ox = Math.max(0, -x, x - side);
    const oy = Math.max(0, -y, y - side);
    const dx = x - seed.x;
    const dy = y - seed.y;
    return (Math.sqrt(dx * dx + dy * dy) + Math.sqrt(ox * ox + oy * oy) * SQUARE_PULL) / radii[group]!;
  };
  /** The album an open spot belongs to: the nearest (relative to its room) with photos left. */
  const ownerOf = (x: number, y: number) => {
    let group = -1;
    let best = Number.POSITIVE_INFINITY;
    for (let g = 0; g < groups.length; g += 1) {
      if (!hasPhotos(g)) continue;
      const r = reach(x, y, g);
      if (r < best) {
        best = r;
        group = g;
      }
    }
    return { group, reach: best };
  };

  // Open spots, nearest an album's start first (a binary heap).
  let heap: Spot[] = [];
  let seen = new Set<string>();
  const push = (spot: Spot) => {
    heap.push(spot);
    for (let i = heap.length - 1; i > 0; ) {
      const parent = (i - 1) >> 1;
      if (heap[parent]!.distance <= heap[i]!.distance) break;
      [heap[parent], heap[i]] = [heap[i]!, heap[parent]!];
      i = parent;
    }
  };
  const pop = (): Spot | undefined => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0 && last) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]!.distance < heap[m]!.distance) m = l;
        if (r < heap.length && heap[r]!.distance < heap[m]!.distance) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };
  const offer = (x: number, y: number, q: Quadrant) => {
    if (bounds && (x < bounds.x || y < bounds.y || x > bounds.x + bounds.w || y > bounds.y + bounds.h)) return;
    const key = `${x},${y},${q}`;
    if (seen.has(key)) return;
    seen.add(key);
    push({ x, y, q, distance: ownerOf(x, y).reach, misses: 0 });
  };
  /** The spots touching a frame on every side: lined up with its edges, and halfway along. */
  const offerAround = (f: Rect) => {
    const midY = f.y + Math.floor(f.h / 2);
    const midX = f.x + Math.floor(f.w / 2);
    const right = f.x + f.w;
    const bottom = f.y + f.h;
    offer(right, f.y, 'se');
    offer(right, bottom, 'ne');
    offer(right, midY, 'se');
    offer(right, midY, 'ne');
    offer(f.x, f.y, 'sw');
    offer(f.x, bottom, 'nw');
    offer(f.x, midY, 'sw');
    offer(f.x, midY, 'nw');
    offer(f.x, f.y, 'ne');
    offer(right, f.y, 'nw');
    offer(midX, f.y, 'ne');
    offer(midX, f.y, 'nw');
    offer(f.x, bottom, 'se');
    offer(right, bottom, 'sw');
    offer(midX, bottom, 'se');
    offer(midX, bottom, 'sw');
  };
  const rectAt = (spot: Spot, w: number, h: number): Rect => ({
    x: spot.q === 'se' || spot.q === 'ne' ? spot.x : spot.x - w,
    y: spot.q === 'se' || spot.q === 'sw' ? spot.y : spot.y - h,
    w,
    h,
  });

  // When frames last hung near each part of the wall (squares four columns across,
  // marked out to everything a frame there could affect).
  let clock = 0;
  const changes = new Map<number, number>();
  const markChange = (rect: Rect) => {
    clock += 1;
    for (let bx = Math.floor((rect.x - INFLUENCE) / CHANGE_BUCKET); bx <= Math.floor((rect.x + rect.w + INFLUENCE) / CHANGE_BUCKET); bx += 1) {
      for (let by = Math.floor((rect.y - INFLUENCE) / CHANGE_BUCKET); by <= Math.floor((rect.y + rect.h + INFLUENCE) / CHANGE_BUCKET); by += 1) {
        changes.set(bucketKey(bx, by), clock);
      }
    }
  };
  const lastChangeNear = (spot: Spot) => changes.get(bucketKey(Math.floor(spot.x / CHANGE_BUCKET), Math.floor(spot.y / CHANGE_BUCKET))) ?? 0;

  const hang = (frame: Omit<Frame, 'id'>, via: string) => {
    const hung: Frame = { ...frame, id: frames.length };
    uses.set(hung.photo, (uses.get(hung.photo) ?? 0) + 1);
    markChange(hung);
    frames.push(hung);
    index(hung, hung.id);
    addLine(verticalLines, hung.x, hung.y, hung.y + hung.h);
    addLine(verticalLines, hung.x + hung.w, hung.y, hung.y + hung.h);
    addLine(horizontalLines, hung.y, hung.x, hung.x + hung.w);
    addLine(horizontalLines, hung.y + hung.h, hung.x, hung.x + hung.w);
    offerAround(hung);
    if (!hung.hero) {
      trace?.({
        type: 'hang',
        id: hung.id,
        sweep: 'down',
        x: hung.x * cell,
        y: hung.y * cell,
        width: hung.w * cell,
        height: hung.h * cell,
        natural: heightFor(hung.photo, hung.w) * cell,
        photoId: hung.photo.id,
        starred: hung.photo.starred === true,
        large: hung.large,
        repeat: hung.repeat,
        via,
      });
    }
  };

  // Featured photos first, at their album's start (nudged outward if the
  // guess put two too close). Within set edges the main album starts in
  // their middle, so its featured photo always has room.
  heroPhotos.forEach((photo, group) => {
    const size = heroCells[group];
    if (!photo || !size) return;
    const seed = edges && group === main ? { x: edges.x + edges.w / 2, y: edges.y + edges.h / 2 } : seeds[group]!;
    const away = Math.hypot(seed.x - side / 2, seed.y - side / 2);
    const ux = away > 0 ? (seed.x - side / 2) / away : 1;
    const uy = away > 0 ? (seed.y - side / 2) / away : 0;
    for (let push = 0; push < 400; push += 1) {
      const cx = seed.x + ux * push * 4;
      const cy = seed.y + uy * push * 4;
      const rect = { x: Math.round(cx - size.w / 2), y: Math.round(cy - size.h / 2), w: size.w, h: size.h };
      if (!free(rect)) continue;
      seeds[group] = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
      hang({ ...rect, group, photo, repeat: false, large: false, hero: true, size: heroSizes[group]! }, 'featured');
      return;
    }
    // No room for it as featured within the edges: it hangs like any other photo.
    queues[group]!.unshift(photo);
    photosLeft += 1;
  });
  // Albums without a featured photo start from their seed.
  groups.forEach((_, group) => {
    if (heroPhotos[group]) return;
    const seed = seeds[group]!;
    for (const q of ['se', 'sw', 'ne', 'nw'] as const) offer(Math.round(seed.x), Math.round(seed.y), q);
  });

  for (let guard = 0; guard < 1_000_000; guard += 1) {
    if (photosLeft === 0 && !cleaning) startCleanup();
    if (heap.length === 0) break;
    // The nearest few open spots.
    const spots: Spot[] = [];
    while (spots.length < SPOTS && heap.length > 0) {
      const spot = pop()!;
      // A spot whose first cell is already taken is closed for good.
      if (!free(rectAt(spot, 1, 1))) continue;
      // Its album may have run out since: it then belongs further away.
      const owner = ownerOf(spot.x, spot.y);
      if (owner.reach > spot.distance + 1e-9 && heap.length > 0 && owner.reach > heap[0]!.distance) {
        spot.distance = owner.reach;
        push(spot);
        continue;
      }
      spot.owner = owner.group;
      spots.push(spot);
    }
    if (spots.length === 0) continue;
    const repeat = photosLeft === 0;
    let best: {
      spot: Spot;
      rect: Rect;
      photo: PhotoQueryRecord;
      group: number;
      index: number;
      large: boolean;
      score: number;
      option?: DecisionOption;
    } | null = null;
    const optionsSeen: DecisionOption[] = [];
    const rejected: Record<string, number> = {};
    const reject = (reason: string) => {
      if (trace) rejected[reason] = (rejected[reason] ?? 0) + 1;
    };
    for (const spot of spots) {
      // What's worked out for a spot holds until a frame hangs near it.
      if (!spot.cache || spot.cachedAt! < lastChangeNear(spot)) {
        spot.cache = new Map();
        spot.cachedAt = clock;
      }
      const geometry = spot.cache;
      const group = spot.owner!;
      if (group < 0) continue;
      const seed = seeds[group]!;
      const queue = queues[group]!;
      const fromMiddle = Math.hypot(spot.x - seed.x, spot.y - seed.y);
      let fitted = false;
      let favoritesAhead = 0;
      const repeats = repeat ? repeatChoices(group, REPEAT_LOOKAHEAD) : [];
      for (let offset = 0; offset < (repeat ? repeats.length : LOOKAHEAD); offset += 1) {
        const at = repeat ? -1 : heads[group]! + offset;
        if (!repeat && at >= queue.length) break;
        const photo = repeat ? repeats[offset]! : queue[at]!;
        if (offset > 0 && !repeat && queue[at - 1]!.starred) favoritesAhead += 1;
        const large = hangsLarge.has(photo.id) && (!photo.starred || fromMiddle <= middleZones[group]!);
        const widths = widthsFor(photo, WIDTH_CHOICES[(large ? 2 : 0) + (photo.starred ? 1 : 0)]!);
        for (const w of widths) {
          const natural = heightFor(photo, w);
          const h = Math.min(natural, capFor(w));
          if (h < natural * 0.75 && (fitsCap(photo) || !WIDTHS.includes(w))) {
            reject('too big for the size cap');
            continue;
          }
          // Where a frame this size goes at this spot, and what it costs
          // there, is the same for every photo it suits: worked out once.
          // A favorite pays less for leaving a gap no frame fits (closed up
          // later) rather than wait, far from the middle, for a spot.
          const strict = !photo.starred;
          const key = ((w * 1024 + h) * 1024 + natural) * 2 + (strict ? 1 : 0);
          let placements = geometry.get(key);
          if (placements === undefined) {
            placements = place(spot, w, h, natural, seed, strict);
            geometry.set(key, placements);
          }
          if (typeof placements === 'string') {
            reject(placements);
            continue;
          }
          const usual = photo.starred ? favoriteUsual(photo) : ordinaryUsual(photo);
          const fixedParts = {
            'out of order': repeat ? offset : offset * 6 + (photo.starred ? 0 : favoritesAhead * FAVORITE_WAIT),
            'size off the usual': LARGE_WIDTHS.includes(w)
              ? 0
              : (Math.abs(w - usual) / CELLS_PER_COLUMN) * (photo.starred && w < usual ? FAVORITE_SMALLER : OFF_USUAL),
            'not hung larger': large && !LARGE_WIDTHS.includes(w) ? NOT_HUNG_LARGER : 0,
            // How far rounding its height to the grid takes the frame off
            // its photo's shape (uneven mats).
            'off its shape on the grid': (Math.abs(h - w / framedCellAspect(photo, w * cell, gap)) / h) * ROUNDING_COST,
          };
          const fixed =
            fixedParts['out of order'] +
            fixedParts['size off the usual'] +
            fixedParts['not hung larger'] +
            fixedParts['off its shape on the grid'];
          for (const placement of placements) {
            const { grown, slid } = placement;
            // Within the shape limit. A repeat that can't be passes; an
            // original that can't be at any size still hangs (it has to,
            // once), at the size closest to its shape.
            if (!fitsShape(photo, grown.w, grown.h) && (repeat || fitsSomeWidth(photo, widths))) {
              continue;
            }
            fitted = true;
            if (!trace && best && placement.cost + fixed >= best.score) continue;
            const parts = { ...placement.parts, ...fixedParts };
            const score = placement.cost + fixed;
            let option: DecisionOption | undefined;
            if (trace) {
              option = {
                photoId: photo.id,
                from: repeat ? 'repeat' : 'queue',
                offset,
                x: grown.x * cell,
                y: grown.y * cell,
                width: grown.w * cell,
                height: grown.h * cell,
                natural: natural * cell,
                tried: `${spot.q} of a frame${slid ? `, slid ${slid}` : ''}${grown.w !== w || grown.h !== h ? ', grown to close a gap' : ''}`,
                mode: repeat ? 'cleanup' : 'spiral',
                score,
                parts,
              };
              optionsSeen.push(option);
            }
            if (!best || score < best.score) {
              best = { spot, rect: grown, photo, group, index: at, large: LARGE_WIDTHS.includes(w), score, option };
            }
          }
        }
      }
      if (!fitted) spot.misses += 1;
    }
    // Spots that fit nothing (too often) are dropped; the rest stay open.
    for (const spot of spots) if (spot !== best?.spot && spot.misses < (edges && !cleaning ? FIXED_PATIENCE : SPOT_PATIENCE)) push(spot);
    if (!best) continue;
    if (trace) {
      if (best.option) best.option.chosen = true;
      const sorted = optionsSeen.sort((a, b) => a.score - b.score);
      const shown = sorted.slice(0, DECISION_OPTIONS_SHOWN);
      if (best.option && !shown.includes(best.option)) shown.push(best.option);
      trace({
        type: 'decision',
        sweep: 'down',
        stretch: { x: best.spot.x * cell, y: best.spot.y * cell, width: cell },
        outcome: repeat
          ? `cleanup: a repeat at the open spot nearest the middle that fit best (${spots.length} spots looked at)`
          : `hung at the open spot nearest an album’s middle that fit best (${spots.length} spots looked at)`,
        options: shown,
        optionCount: optionsSeen.length,
        rejected,
      });
    }
    const queue = queues[best.group]!;
    if (!repeat) {
      const head = heads[best.group]!;
      queue[best.index] = queue[head]!;
      queue[head] = best.photo;
      heads[best.group] = head + 1;
      photosLeft -= 1;
    }
    hang(
      { ...best.rect, group: best.group, photo: best.photo, repeat, large: best.large, hero: false },
      repeat ? 'repeat' : best.large ? 'room-large' : 'choice-strict',
    );
    // The spot may take another frame on its other side later.
    push(best.spot);
  }
  if (photosLeft > 0 && !whatFits) return null;
  const left = new Set(queues.flatMap((queue, group) => queue.slice(heads[group]!).map((photo) => photo.id)));
  if (!cleaning) startCleanup();
  fillBareWall();
  // The loop's joins, top/bottom then left/right, hung like the rest of
  // the wall instead of meeting along a straight gap.
  if (!within && joins) {
    tessellateJoin('y');
    tessellateJoin('x');
  }

  /** The cleanup: every bit of bare wall within the bounds filled, as tight as the photos allow. */
  /**
   * With `around`, only the bare wall touching it is worked on with the
   * slow steps (a loop join being hung again: elsewhere the wall is as
   * finished as it can be, and trying the same holes again finds nothing).
   */
  function fillBareWall(around?: Rect): void {
    const touches = (rect: Rect) =>
      !around ||
      (rect.x < around.x + around.w && rect.x + rect.w > around.x && rect.y < around.y + around.h && rect.y + rect.h > around.y);
    const holesHere = () => bareHoles().filter(touches);
    const windowsHere = (span: number) => bareWindows(span).filter(touches);
    fillPockets();
    closeLeftoverGaps(around);
    // Holes still boxed in by frames none of which can grow into them: a
    // repeat beside one makes way, and the hole and its place are filled
    // again together.
    for (let round = 0; round < REFILL_ROUNDS; round += 1) {
      for (const hole of holesHere()) closeHole(hole);
      let tookDown = 0;
      for (const hole of holesHere()) {
        for (const f of near(hole, 1)) {
          if (!f.repeat || f.gone || f.pinned) continue;
          // Its use is free again, for a repeat to take.
          uses.set(f.photo, (uses.get(f.photo) ?? 1) - 1);
          f.gone = true;
          f.w = 0;
          f.h = 0;
          tookDown += 1;
        }
      }
      if (tookDown === 0) break;
      fillPockets();
      closeLeftoverGaps(around);
    }
    // Bare wall the shape limit leaves: backtrack, a window at a time along
    // it, taking down the repeats in the window and tiling it again exactly;
    // where that can't be done, the originals in the window too (in the
    // smallest windows only: a larger one's search runs too long); a window
    // that can't be tiled is tried again larger.
    let originalsNodes = 0;
    for (const span of within ? [] : RETILE_WINDOWS) {
      let changed = false;
      for (const window of windowsHere(span)) changed = retileHole(window, false) || changed;
      if (span === RETILE_WINDOWS[0] && !around) {
        // Then the originals too, where it's still bare: the biggest bare
        // patches first, while the wall's budget for it lasts (not along a
        // join: its originals have just been hung again there).
        const still = windowsHere(span)
          .map((window) => ({ window, bare: bareCellsIn(window) }))
          .filter(({ bare }) => bare >= FILLER_WIDTH * FILLER_HEIGHT)
          .sort((a, b) => b.bare - a.bare);
        for (const { window } of still) {
          if (originalsNodes >= RETILE_ORIGINALS_TOTAL) break;
          changed = retileHole(window, true, (spent) => (originalsNodes += spent)) || changed;
        }
      }
      if (holesHere().length === 0) break;
      if (!changed && span === RETILE_WINDOWS[RETILE_WINDOWS.length - 1]) break;
    }
    // Last, holes too small for any frame the usual size take a small repeat.
    if (FILLER_WIDTH < SNAP) {
      fillPockets(FILLER_WIDTH, FILLER_HEIGHT);
      closeLeftoverGaps(around);
    }
  }

  /**
   * Hangs the wall's join along `axis` (y: where its bottom meets its top
   * on the loop) like any other part of it (Michael, 2026-11-23: "on the
   * edge it's pure seam. the genned wall should be tesselated ish"). The
   * wall is turned over by half its size, so the join runs across its
   * middle; the repeats along it are taken down and the bare band filled
   * like any other, frames staggered across it with the usual gap; then
   * the wall is turned back. A frame crossing the join hangs over the
   * edge, and shows on the far side through the loop.
   */
  function tessellateJoin(axis: 'x' | 'y'): void {
    const wall = bounds!;
    const origin = axis === 'x' ? wall.x : wall.y;
    const size = axis === 'x' ? wall.w : wall.h;
    if (size < 4 * JOIN_BAND) return;
    const half = Math.floor(size / 2);
    const turn = (by: number) => {
      for (const f of frames) {
        if (f.gone) continue;
        const at = axis === 'x' ? f.x : f.y;
        const moved = ((((at - origin + by) % size) + size) % size) + origin;
        if (axis === 'x') f.x = moved;
        else f.y = moved;
      }
    };
    turn(half);
    const pins = pinWraps();
    const join = origin + half;
    // The repeats near the join come down, and so do the originals along
    // it, to hang again near where they were.
    const again: Frame[] = [];
    const before = frames.length;
    const takenDown: Array<{ frame: Frame; rect: Rect }> = [];
    for (const f of frames) {
      if (f.gone || f.hero || f.pinned) continue;
      const at = axis === 'x' ? f.x : f.y;
      const length = axis === 'x' ? f.w : f.h;
      const near = f.repeat ? at < join + JOIN_BAND && at + length > join - JOIN_BAND : at <= join && at + length >= join;
      if (!near) continue;
      if (!f.repeat) again.push({ ...f });
      takenDown.push({ frame: f, rect: { x: f.x, y: f.y, w: f.w, h: f.h } });
      uses.set(f.photo, (uses.get(f.photo) ?? 1) - 1);
      f.gone = true;
      f.w = 0;
      f.h = 0;
    }
    reindex();
    again.sort((a, b) => b.w * b.h - a.w * a.h);
    const placedAll = again.every((original) => hangNearJoin(original, axis, join));
    // The band the join is hung in, with room for frames reaching out of it.
    const reach = JOIN_BAND + 2 * CELLS_PER_COLUMN;
    const band: Rect =
      axis === 'y'
        ? { x: wall.x, y: join - reach, w: wall.w, h: 2 * reach }
        : { x: join - reach, y: wall.y, w: 2 * reach, h: wall.h };
    if (placedAll) {
      fillBareWall(band);
      let broke = false;
      for (let round = 0; round < JOIN_BREAK_ROUNDS && breakJoinLine(axis, join); round += 1) broke = true;
      if (broke) fillBareWall(band);
    } else {
      // An original found nowhere to hang: every photo hangs, so the join
      // stays as it was.
      for (let at = before; at < frames.length; at += 1) {
        const f = frames[at]!;
        if (f.pinned || f.gone) continue;
        uses.set(f.photo, (uses.get(f.photo) ?? 1) - 1);
        f.gone = true;
        f.w = 0;
        f.h = 0;
      }
      for (const { frame, rect } of takenDown) {
        Object.assign(frame, rect);
        frame.gone = false;
        uses.set(frame.photo, (uses.get(frame.photo) ?? 0) + 1);
      }
      reindex();
    }
    for (const pin of pins.parts) {
      pin.gone = true;
      pin.w = 0;
      pin.h = 0;
    }
    for (const owner of pins.owners) owner.pinned = false;
    turn(-half);
    reindex();
  }

  /**
   * Where the join still runs straight for long (no frame across it), the
   * repeats beside it there come down and one repeat hangs across it,
   * at the middle of each such stretch. Whether any did.
   */
  function breakJoinLine(axis: 'x' | 'y', join: number): boolean {
    const wall = bounds!;
    const from = axis === 'y' ? wall.x : wall.y;
    const to = from + (axis === 'y' ? wall.w : wall.h);
    // Cells along the join some frame hangs across.
    const crossed = new Uint8Array(to - from);
    for (const f of frames) {
      if (f.gone) continue;
      const [a0, a1, b0, b1] = axis === 'y' ? [f.y, f.y + f.h, f.x, f.x + f.w] : [f.x, f.x + f.w, f.y, f.y + f.h];
      if (a0 < join && a1 > join) crossed.fill(1, Math.max(0, b0 - from), Math.min(to - from, b1 - from));
    }
    let changed = false;
    for (let at = 0; at < crossed.length; ) {
      if (crossed[at]) {
        at += 1;
        continue;
      }
      let end = at;
      while (end < crossed.length && !crossed[end]) end += 1;
      if (end - at > JOIN_MAX_STRAIGHT) {
        const middle = from + Math.floor((at + end) / 2);
        changed = hangAcrossJoin(axis, join, middle) || changed;
      }
      at = end;
    }
    return changed;
  }

  /** A repeat hung across the join at `middle` (along it), the frames around it there taken down first. */
  function hangAcrossJoin(axis: 'x' | 'y', join: number, middle: number): boolean {
    const reach = CELLS_PER_COLUMN;
    const area: Rect =
      axis === 'y'
        ? { x: middle - reach, y: join - JOIN_BAND, w: 2 * reach, h: 2 * JOIN_BAND }
        : { x: join - JOIN_BAND, y: middle - reach, w: 2 * JOIN_BAND, h: 2 * reach };
    const down: Array<{ frame: Frame; rect: Rect }> = [];
    const before = frames.length;
    for (const f of near(area)) {
      if (f.pinned || f.hero || f.gone) continue;
      down.push({ frame: f, rect: { x: f.x, y: f.y, w: f.w, h: f.h } });
      uses.set(f.photo, (uses.get(f.photo) ?? 1) - 1);
      f.gone = true;
      f.w = 0;
      f.h = 0;
    }
    if (down.length === 0) return false;
    reindex();
    const { group } = ownerOf(axis === 'y' ? middle : join, axis === 'y' ? join : middle);
    let best: { rect: Rect; photo: PhotoQueryRecord; score: number } | null = null;
    for (const photo of repeatChoices(Math.max(0, group), POCKET_LOOKAHEAD)) {
      for (const w of WIDTHS) {
        const natural = w / framedCellAspect(photo, w * cell, gap);
        for (let h = Math.max(MIN_HEIGHT, Math.ceil(natural / maxOffShape)); h <= Math.min(capFor(w), Math.floor(natural * maxOffShape)); h += 1) {
          if (!fitsShape(photo, w, h)) continue;
          const [along, across] = axis === 'y' ? [w, h] : [h, w];
          for (let a = middle - along + 1; a <= middle; a += 1) {
            for (let b = join - across + 1; b < join; b += 1) {
              const rect = axis === 'y' ? { x: a, y: b, w, h } : { x: b, y: a, w, h };
              if (!free(rect) || overhangsFeatured(rect)) continue;
              const score = holePenalty(rect) + offShape(photo, w, h) * 100 + Math.abs(b + across / 2 - join) * 4;
              if (!best || score < best.score) best = { rect, photo, score };
            }
          }
        }
      }
    }
    const found = best as { rect: Rect; photo: PhotoQueryRecord } | null;
    if (found) {
      const owner = ownerOf(found.rect.x + found.rect.w / 2, found.rect.y + found.rect.h / 2).group;
      hang({ ...found.rect, group: owner >= 0 ? owner : Math.max(0, group), photo: found.photo, repeat: true, large: false, hero: false }, 'join');
      // The originals that came down hang again near where they were.
      const originals = down.filter(({ frame }) => !frame.repeat).map(({ frame, rect }) => ({ ...frame, ...rect }));
      originals.sort((a, b) => b.w * b.h - a.w * a.h);
      if (originals.every((original) => hangNearJoin(original, axis, join))) return true;
    }
    // Nothing fits across it here (or an original found nowhere to go):
    // the join stays as it was here.
    for (let at = before; at < frames.length; at += 1) {
      const f = frames[at]!;
      if (f.gone) continue;
      uses.set(f.photo, (uses.get(f.photo) ?? 1) - 1);
      f.gone = true;
      f.w = 0;
      f.h = 0;
    }
    for (const { frame, rect } of down) {
      Object.assign(frame, rect);
      frame.gone = false;
      uses.set(frame.photo, (uses.get(frame.photo) ?? 0) + 1);
    }
    reindex();
    return false;
  }

  /**
   * An original taken down along a join hung again close to where it was,
   * at one of its usual sizes: preferably across the join, so the line
   * breaks, and where it leaves no gap a frame can't fill and runs on no
   * gap between frames for long.
   */
  function hangNearJoin(original: Frame, axis: 'x' | 'y', join: number): boolean {
    const choices = widthsFor(original.photo, WIDTH_CHOICES[(hangsLarge.has(original.photo.id) ? 2 : 0) + (original.photo.starred ? 1 : 0)]!);
    const sizes: Array<{ w: number; h: number }> = [{ w: original.w, h: original.h }];
    for (const w of choices) {
      const natural = w / framedCellAspect(original.photo, w * cell, gap);
      for (let h = Math.max(MIN_HEIGHT, Math.ceil(natural / maxOffShape - 1e-9)); h <= Math.min(capFor(w), Math.floor(natural * maxOffShape + 1e-9)); h += 1) {
        if (fitsShape(original.photo, w, h) && !(w === original.w && h === original.h)) sizes.push({ w, h });
      }
    }
    const cx = original.x + original.w / 2;
    const cy = original.y + original.h / 2;
    let best: { rect: Rect; score: number } | null = null;
    const wall = bounds!;
    // Nearby first; the whole wall only if nothing near is free.
    for (const reach of [JOIN_BAND, 3 * JOIN_BAND, Math.max(wall.w, wall.h)]) {
      for (const { w, h } of sizes) {
        const yFrom = Math.max(wall.y, Math.round(cy - h / 2) - reach);
        const xFrom = Math.max(wall.x, Math.round(cx - w / 2) - reach);
        for (let y = yFrom; y <= Math.min(wall.y + wall.h - h, Math.round(cy - h / 2) + reach); y += 1) {
          for (let x = xFrom; x <= Math.min(wall.x + wall.w - w, Math.round(cx - w / 2) + reach); x += 1) {
            const rect = { x, y, w, h };
            if (!free(rect) || overhangsFeatured(rect)) continue;
            const across = axis === 'y' ? y < join && y + h > join : x < join && x + w > join;
            const seam = seamPenalty(rect);
            const score =
              holePenalty(rect) +
              seam.vertical +
              seam.horizontal +
              Math.hypot(x + w / 2 - cx, y + h / 2 - cy) * JOIN_MOVE_COST +
              (across ? 0 : JOIN_NOT_ACROSS) +
              (w === original.w && h === original.h ? 0 : JOIN_RESIZE_COST);
            if (!best || score < best.score) best = { rect, score };
          }
        }
      }
      if (best) break;
    }
    const found = (best as { rect: Rect } | null)?.rect;
    if (!found) return false;
    hang({ ...found, group: original.group, photo: original.photo, repeat: false, large: LARGE_WIDTHS.includes(found.w), hero: false }, 'join');
    return true;
  }

  /**
   * Pins (see Frame) where frames cross the wall's right or bottom edge, on
   * the far side. The frames crossing are pinned too, so neither they nor
   * the parts standing in for them change while the join is hung.
   */
  function pinWraps(): { parts: Frame[]; owners: Frame[] } {
    const wall = bounds!;
    const right = wall.x + wall.w;
    const bottom = wall.y + wall.h;
    const pins: Frame[] = [];
    const owners: Frame[] = [];
    for (const f of [...frames]) {
      if (f.gone || f.pinned) continue;
      const overX = f.x + f.w - right;
      const overY = f.y + f.h - bottom;
      if (overX > 0 || overY > 0) owners.push(f);
      const parts: Rect[] = [];
      if (overX > 0) parts.push({ x: wall.x, y: f.y, w: overX, h: f.h });
      if (overY > 0) parts.push({ x: f.x, y: wall.y, w: f.w, h: overY });
      if (overX > 0 && overY > 0) parts.push({ x: wall.x, y: wall.y, w: overX, h: overY });
      for (const part of parts) {
        const pin: Frame = { ...part, id: frames.length, group: f.group, photo: f.photo, repeat: false, large: false, hero: false, pinned: true };
        frames.push(pin);
        pins.push(pin);
      }
    }
    for (const owner of owners) owner.pinned = true;
    return { parts: pins, owners };
  }

  /** The spatial index and gap lines built again from the frames as they stand. */
  function reindex(): void {
    clearBuckets();
    verticalLines.clear();
    horizontalLines.clear();
    frames.forEach((f, at) => {
      if (f.gone) return;
      index(f, at);
      addLine(verticalLines, f.x, f.y, f.y + f.h);
      addLine(verticalLines, f.x + f.w, f.y, f.y + f.h);
      addLine(horizontalLines, f.y, f.x, f.x + f.w);
      addLine(horizontalLines, f.y + f.h, f.x, f.x + f.w);
    });
  }
  if (joins || within) return result();
  // A trial hanging: the loop's joins are hung later, if it's the one kept.
  return {
    ...result(),
    finish: () => {
      tessellateJoin('y');
      tessellateJoin('x');
      return result().layout;
    },
  };

  /** The wall as hung so far, in wall px. */
  function result(): Hung {
    const hanging = frames.length;
    frames = frames.filter((frame) => !frame.gone);
    // A frame's id is its place in `frames`, and the index holds those
    // places: a trial's `finish` hangs more after this, so both have to
    // match the shorter list.
    if (frames.length !== hanging) {
      frames.forEach((frame, at) => (frame.id = at));
      reindex();
    }

    const wall = bounds!;
    const worldWidth = wall.w * cell;
    const contentHeight = wall.h * cell;
    const featuredPhotoIds = new Set<string>();
    /**
     * A featured tile within its cells (wall px): exactly its size the way
     * the screen limits it (centered), and the cells' full size the other
     * way (its mat takes up the difference).
     */
    function heroTileIn(cells: Rect, size: { width: number; height: number }, hero: Frame): Rect {
      const heightLimited = options.heroBox !== undefined && size.height >= options.heroBox.height - 0.5;
      const w = heightLimited ? cells.w : size.width;
      const h = heightLimited ? size.height : cells.h;
      // Flush against the side where frames run past its corners (they can't
      // reach across to it); frames on the other side reach across instead.
      const runsPast = (side: 'left' | 'right' | 'top' | 'bottom') =>
        frames.reduce((sum, f) => {
          if (f.hero || f.gone) return sum;
          const touches =
            side === 'top'
              ? f.y + f.h === hero.y
              : side === 'bottom'
                ? f.y === hero.y + hero.h
                : side === 'left'
                  ? f.x + f.w === hero.x
                  : f.x === hero.x + hero.w;
          const [a0, a1, b0, b1] =
            side === 'top' || side === 'bottom' ? [f.x, f.x + f.w, hero.x, hero.x + hero.w] : [f.y, f.y + f.h, hero.y, hero.y + hero.h];
          const overlap = Math.min(a1, b1) - Math.max(a0, b0);
          return touches && overlap > 0 && (a0 < b0 || a1 > b1) ? sum + overlap : sum;
        }, 0);
      const x = runsPast('left') >= runsPast('right') ? cells.x : cells.x + cells.w - w;
      const y = runsPast('top') >= runsPast('bottom') ? cells.y : cells.y + cells.h - h;
      return { x, y, w, h };
    }
    // Each featured photo's cells and its exact tile within them (wall px).
    const heroTiles = frames
      .filter((frame) => frame.hero)
      .map((frame) => {
        const cellRect = { x: (frame.x - wall.x) * cell, y: (frame.y - wall.y) * cell, w: frame.w * cell, h: frame.h * cell };
        return { frame, cell: cellRect, tile: heroTileIn(cellRect, frame.size!, frame) };
      });
    const tiles: PackedTile[] = frames.map((frame) => {
      let { x, y, w: width, h: height } = { x: frame.x - wall.x, y: frame.y - wall.y, w: frame.w, h: frame.h };
      x *= cell;
      y *= cell;
      width *= cell;
      height *= cell;
      if (frame.hero) {
        featuredPhotoIds.add(frame.photo.id);
        ({ x, y, w: width, h: height } = heroTiles.find((hero) => hero.frame === frame)!.tile);
      } else {
        // Frames against a featured photo reach across the margin its exact
        // size leaves in its cells (under a cell), to meet it, but only an
        // edge the featured photo covers end to end: anything else along it
        // would come closer than the gap. A frame that reaching would take
        // past the shape limit (a narrow one) slides across instead.
        const keepsShape = (w: number, h: number) =>
          offShapePx(frame.photo, w, h) <= maxOffShape + 1e-9;
        for (const hero of heroTiles) {
          const within = (a0: number, a1: number, b0: number, b1: number) => a0 >= b0 && a1 <= b1;
          if (within(y, y + height, hero.cell.y, hero.cell.y + hero.cell.h)) {
            if (x === hero.cell.x + hero.cell.w) {
              const reach = x - (hero.tile.x + hero.tile.w);
              if (keepsShape(width + reach, height)) width += reach;
              x -= reach;
            } else if (x + width === hero.cell.x) {
              const reach = hero.tile.x - x - width;
              if (keepsShape(width + reach, height)) width += reach;
              else x += reach;
            }
          }
          if (within(x, x + width, hero.cell.x, hero.cell.x + hero.cell.w)) {
            if (y === hero.cell.y + hero.cell.h) {
              const reach = y - (hero.tile.y + hero.tile.h);
              if (keepsShape(width, height + reach)) height += reach;
              y -= reach;
            } else if (y + height === hero.cell.y) {
              const reach = hero.tile.y - y - height;
              if (keepsShape(width, height + reach)) height += reach;
              else y += reach;
            }
          }
        }
      }
      return {
        photoId: frame.photo.id,
        x,
        y,
        width,
        height,
        sourceWidth: frame.photo.width,
        sourceHeight: frame.photo.height,
        lane: Math.floor(x / options.columnWidth),
        mosaic: 0,
        ...(frame.repeat ? { duplicate: true } : {}),
      };
    });
    // A hard rule: no two frames closer than the gap (their cells never
    // overlap). A frame that reached toward a featured photo and would
    // breaks it goes back to its own cells.
    const column = options.columnWidth;
    const byColumn = new Map<number, number[]>();
    tiles.forEach((tile, i) => {
      for (let c = Math.floor(tile.x / column); c <= Math.floor((tile.x + tile.width) / column); c += 1) {
        const list = byColumn.get(c);
        if (list) list.push(i);
        else byColumn.set(c, [i]);
      }
    });
    frames.forEach((frame, i) => {
      const tile = tiles[i]!;
      const own = { x: (frame.x - wall.x) * cell, y: (frame.y - wall.y) * cell, width: frame.w * cell, height: frame.h * cell };
      if (frame.hero || (tile.x === own.x && tile.y === own.y && tile.width === own.width && tile.height === own.height)) return;
      let clash = false;
      for (let c = Math.floor(tile.x / column); c <= Math.floor((tile.x + tile.width) / column) && !clash; c += 1) {
        for (const j of byColumn.get(c) ?? []) {
          if (j === i) continue;
          const t = tiles[j]!;
          if (t.x < tile.x + tile.width - 0.01 && t.x + t.width > tile.x + 0.01 && t.y < tile.y + tile.height - 0.01 && t.y + t.height > tile.y + 0.01) {
            clash = true;
            break;
          }
        }
      }
      if (clash) Object.assign(tile, own);
    });

    // A frame beside a gap too small to fill moves to the middle of its
    // space, up and down and side to side, so one gap becomes two half the
    // size. It only moves into empty wall, so frames stay at least the gap
    // apart.
    centerInGaps(tiles, frames, worldWidth, contentHeight, options.columnWidth);

    // Each album's center: its featured photo, else the middle of its frames.
    const groupCenters = new Map<string, { x: number; y: number }>();
    groups.forEach((group, g) => {
      const own = frames.filter((frame) => frame.group === g && !frame.repeat);
      const hero = own.find((frame) => frame.hero);
      const of = hero ? [hero] : own;
      if (of.length === 0) return;
      groupCenters.set(group.key, {
        x: (of.reduce((sum, f) => sum + f.x + f.w / 2, 0) / of.length - wall.x) * cell,
        y: (of.reduce((sum, f) => sum + f.y + f.h / 2, 0) / of.length - wall.y) * cell,
      });
    });

    if (options.trace) {
      const dx = -wall.x * cell;
      const dy = -wall.y * cell;
      options.trace({ type: 'wall', width: worldWidth, height: contentHeight, columnWidth: options.columnWidth, gap });
      for (const event of traced) {
        if (event.type === 'hang') options.trace({ ...event, x: event.x + dx, y: event.y + dy });
        else if (event.type === 'decision') {
          options.trace({
            ...event,
            stretch: { ...event.stretch, x: event.stretch.x + dx, y: event.stretch.y + dy },
            options: event.options.map((option) => ({ ...option, x: option.x + dx, y: option.y + dy })),
          });
        } else options.trace(event);
      }
      for (const frame of frames) {
        if (!frame.hero) continue;
        options.trace({
          type: 'featured',
          x: (frame.x - wall.x) * cell,
          y: (frame.y - wall.y) * cell,
          width: frame.w * cell,
          height: frame.h * cell,
          photoId: frame.photo.id,
        });
      }
    }

    return {
      layout: {
        rows: buildPackedRows(tiles, contentHeight, options.maxRowHeight),
        contentHeight,
        packedPhotoCount: photos.length,
        worldWidth,
        groupCenters,
        featuredPhotoIds,
      },
      wall,
      heroes: frames.filter((frame) => frame.hero),
      originals: frames.filter((frame) => !frame.repeat).length,
      left,
      repeats: frames.filter((frame) => frame.repeat).length,
      used: frames.reduce((sum, frame) => sum + (frame.repeat ? 0 : frame.w * frame.h), 0),
    };
  }

  /**
   * Every photo has hung: fix the wall's bounds to what the albums grew
   * to (unless they were fixed), and open every spot within them for repeats.
   */
  function startCleanup(): void {
    cleaning = true;
    heap = [];
    seen = new Set();
    if (bounds) {
      for (const f of frames) offerAround(f);
      return;
    }
    let x0 = Number.POSITIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    let x1 = Number.NEGATIVE_INFINITY;
    let y1 = Number.NEGATIVE_INFINITY;
    for (const f of frames) {
      x0 = Math.min(x0, f.x);
      y0 = Math.min(y0, f.y);
      x1 = Math.max(x1, f.x + f.w);
      y1 = Math.max(y1, f.y + f.h);
    }
    if (frames.length === 0) {
      x0 = y0 = 0;
      x1 = y1 = CELLS_PER_COLUMN;
    }
    bounds = settleEdges({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    heap = [];
    seen = new Set();
    for (const f of frames) offerAround(f);
  }

  /**
   * The wall's edges, moved out from the outermost frames where that
   * leaves fewer strips too narrow for a frame between frames and the edge
   * (wider strips take repeats).
   */
  function settleEdges(box: Rect): Rect {
    const cols = box.w;
    const rows = box.h;
    // How far in from each edge the first frame is, along it.
    const fromLeft = new Array<number>(rows).fill(cols);
    const fromRight = new Array<number>(rows).fill(cols);
    const fromTop = new Array<number>(cols).fill(rows);
    const fromBottom = new Array<number>(cols).fill(rows);
    for (const f of frames) {
      for (let y = f.y - box.y; y < f.y + f.h - box.y; y += 1) {
        fromLeft[y] = Math.min(fromLeft[y]!, f.x - box.x);
        fromRight[y] = Math.min(fromRight[y]!, box.x + box.w - (f.x + f.w));
      }
      for (let x = f.x - box.x; x < f.x + f.w - box.x; x += 1) {
        fromTop[x] = Math.min(fromTop[x]!, f.y - box.y);
        fromBottom[x] = Math.min(fromBottom[x]!, box.y + box.h - (f.y + f.h));
      }
    }
    const outBy = (gaps: number[], narrow: number) => {
      let best = 0;
      let bestCost = Number.POSITIVE_INFINITY;
      for (let out = 0; out <= 2 * narrow; out += 1) {
        // Each cell along the edge left in a strip no frame fits, plus a
        // little for the repeats moving out brings.
        let cost = out * gaps.length * 0.02;
        for (const gap of gaps) if (gap + out > 0 && gap + out < narrow) cost += 1;
        if (cost < bestCost) {
          bestCost = cost;
          best = out;
        }
      }
      return best;
    };
    const left = outBy(fromLeft, SNAP);
    const right = outBy(fromRight, SNAP);
    const top = outBy(fromTop, MIN_HEIGHT);
    const bottom = outBy(fromBottom, MIN_HEIGHT);
    return { x: box.x - left, y: box.y - top, w: box.w + left + right, h: box.h + top + bottom };
  }

  /**
   * Bare pockets the spots never reached: each takes a repeat sized to the
   * largest rectangle that fits in it, of the photo whose shape suits it
   * best (its mat taking up the rest), while one fits.
   */
  function fillPockets(minW = SNAP, minH = MIN_HEIGHT): void {
    const wall = bounds!;
    const cols = wall.w;
    const rows = wall.h;
    const covered = new Uint8Array(cols * rows);
    const mark = (f: Rect) => {
      const x0 = Math.max(0, f.x - wall.x);
      const x1 = Math.min(cols, f.x + f.w - wall.x);
      for (let y = Math.max(0, f.y - wall.y); y < Math.min(rows, f.y + f.h - wall.y); y += 1) {
        covered.fill(1, y * cols + x0, y * cols + x1);
      }
    };
    frames.forEach(mark);
    const seenCell = new Uint8Array(cols * rows);
    const stack: number[] = [];
    for (let start = 0; start < covered.length; start += 1) {
      if (covered[start] || seenCell[start]) continue;
      // The pocket's extent.
      let x0 = cols;
      let y0 = rows;
      let x1 = 0;
      let y1 = 0;
      seenCell[start] = 1;
      stack.push(start);
      while (stack.length > 0) {
        const at = stack.pop()!;
        const x = at % cols;
        const y = (at - x) / cols;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + 1);
        y1 = Math.max(y1, y + 1);
        if (x > 0 && !covered[at - 1] && !seenCell[at - 1]) (seenCell[at - 1] = 1), stack.push(at - 1);
        if (x < cols - 1 && !covered[at + 1] && !seenCell[at + 1]) (seenCell[at + 1] = 1), stack.push(at + 1);
        if (y > 0 && !covered[at - cols] && !seenCell[at - cols]) (seenCell[at - cols] = 1), stack.push(at - cols);
        if (y < rows - 1 && !covered[at + cols] && !seenCell[at + cols]) (seenCell[at + cols] = 1), stack.push(at + cols);
      }
      if (x1 - x0 < minW || y1 - y0 < minH) continue;
      for (let tries = 0; tries < 24; tries += 1) {
        const room = largestEmpty(covered, cols, x0, y0, x1, y1, minW, minH);
        if (!room) break;
        const rect = { x: room.x + wall.x, y: room.y + wall.y, w: Math.min(room.w, LARGE_WIDTHS[0]!), h: room.h };
        const { group } = ownerOf(rect.x + rect.w / 2, rect.y + rect.h / 2);
        if (group < 0) break;
        let best: { photo: PhotoQueryRecord; frame: Rect; off: number } | null = null;
        for (const photo of repeatChoices(group, POCKET_LOOKAHEAD)) {
          // Only favorites and very wide photos hang two columns wide.
          for (let w = Math.min(rect.w, hangsLarge.has(photo.id) ? rect.w : Math.max(...WIDTHS)); w >= minW; w -= 1) {
            const natural = heightFor(photo, w);
            for (let h = Math.min(rect.h, capFor(w)); h >= minH; h -= 1) {
              // How far the frame is from its photo's shape, and what of
              // the pocket it leaves too narrow for another frame.
              const restW = rect.w - w;
              const restH = rect.h - h;
              const shape = within ? Math.max(h / natural, natural / h) : offShape(photo, w, h);
              if (shape > maxOffShape) continue;
              const off =
                shape - 1 +
                (restW > 0 && restW < SNAP ? 0.6 : 0) +
                (restH > 0 && restH < MIN_HEIGHT ? 0.6 : 0);
              if (best && off >= best.off) continue;
              // In whichever corner of the pocket it fits: one end may run
              // past a featured photo's corner where the other doesn't.
              for (const x of restW > 0 ? [rect.x, rect.x + restW] : [rect.x]) {
                for (const y of restH > 0 ? [rect.y, rect.y + restH] : [rect.y]) {
                  const frame = { x, y, w, h };
                  if (overhangsFeatured(frame)) continue;
                  best = { photo, frame, off };
                  break;
                }
                if (best?.off === off) break;
              }
            }
          }
        }
        if (!best || (within && best.off > HALL_POCKET_MAT)) break;
        const frame = best.frame;
        hang({ ...frame, group, photo: best.photo, repeat: true, large: false, hero: false }, 'repeat');
        mark(frame);
      }
    }
  }

  /**
   * Backtracking: the frames wholly inside a window over bare wall come
   * down (originals and repeats; never a featured photo), and the cells
   * that frees (their places and the bare wall) are tiled again exactly.
   * Every original that came down hangs again, once, at one of its usual
   * sizes; repeats fill the rest. The search takes the first open cell,
   * tries the originals still to hang there, then repeats, each at the
   * sizes that fit (closest to the photo's shape first), and backs up from
   * any choice that leaves cells nothing can fill or too little room for
   * the originals still waiting. Every frame stays within MAX_OFF_SHAPE of
   * its photo's shape. Nothing changes unless the whole window is tiled;
   * true if it was.
   */
  function retileHole(hole: Rect, moveOriginals: boolean, spend?: (nodes: number) => void): boolean {
    const wall = bounds!;
    const x0 = Math.max(wall.x, hole.x);
    const y0 = Math.max(wall.y, hole.y);
    const x1 = Math.min(wall.x + wall.w, hole.x + hole.w);
    const y1 = Math.min(wall.y + wall.h, hole.y + hole.h);
    // The frames wholly inside the window come down; frames reaching out of
    // it, and featured photos, stay.
    const everything = near({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    const inWindow = everything.filter(
      (f) => !f.hero && !f.gone && f.x >= x0 && f.y >= y0 && f.x + f.w <= x1 && f.y + f.h <= y1,
    );
    // Originals move only where they border the bare wall: the rest of the
    // window's originals stay put, which keeps the search small.
    const winCols = x1 - x0;
    const bare = new Uint8Array(Math.max(0, winCols * (y1 - y0))).fill(1);
    for (const f of everything) {
      for (let y = Math.max(y0, f.y); y < Math.min(y1, f.y + f.h); y += 1) {
        bare.fill(0, (y - y0) * winCols + Math.max(0, f.x - x0), (y - y0) * winCols + Math.min(winCols, f.x + f.w - x0));
      }
    }
    const bordersBare = (f: Frame) => {
      for (let y = Math.max(y0, f.y - 1); y < Math.min(y1, f.y + f.h + 1); y += 1) {
        for (let x = Math.max(x0, f.x - 1); x < Math.min(x1, f.x + f.w + 1); x += 1) {
          const onRing = x < f.x || x >= f.x + f.w || y < f.y || y >= f.y + f.h;
          if (onRing && bare[(y - y0) * winCols + (x - x0)]) return true;
        }
      }
      return false;
    };
    const around = inWindow.filter((f) => !f.pinned && (f.repeat || (moveOriginals && bordersBare(f))));
    if (moveOriginals && !around.some((f) => !f.repeat)) return false;
    const budget = moveOriginals ? RETILE_ORIGINALS_BUDGET : RETILE_BUDGET;
    const cols = x1 - x0;
    const rows = y1 - y0;
    if (cols <= 0 || rows <= 0) return false;
    // Open cells: not under any frame that stays.
    const open = new Uint8Array(cols * rows).fill(1);
    const leaving = new Set(around);
    for (const f of near({ x: x0, y: y0, w: cols, h: rows })) {
      if (leaving.has(f)) continue;
      for (let y = Math.max(y0, f.y); y < Math.min(y1, f.y + f.h); y += 1) {
        for (let x = Math.max(x0, f.x); x < Math.min(x1, f.x + f.w); x += 1) open[(y - y0) * cols + (x - x0)] = 0;
      }
    }
    // Every open cell has to be part of some frame, and the smallest is
    // FILLER_WIDTH × FILLER_HEIGHT: a cell no open block that size covers
    // can't be, so there's no tiling to look for.
    const minW = Math.min(FILLER_WIDTH, SNAP);
    const minH = Math.min(FILLER_HEIGHT, MIN_HEIGHT);
    const coverable = new Uint8Array(cols * rows);
    for (let y = 0; y + minH <= rows; y += 1) {
      for (let x = 0; x + minW <= cols; x += 1) {
        let clear = true;
        for (let dy = 0; dy < minH && clear; dy += 1) {
          for (let dx = 0; dx < minW; dx += 1) {
            if (!open[(y + dy) * cols + x + dx]) {
              clear = false;
              break;
            }
          }
        }
        if (!clear) continue;
        for (let dy = 0; dy < minH; dy += 1) coverable.fill(1, (y + dy) * cols + x, (y + dy) * cols + x + minW);
      }
    }
    for (let at = 0; at < open.length; at += 1) if (open[at] && !coverable[at]) return false;
    // The photos a new frame may show: any not yet hung twice, counting the
    // repeats coming down as gone.
    // Only the repeats free a use: every original that came down hangs again.
    const freed = new Map<PhotoQueryRecord, number>();
    for (const f of around) if (f.repeat) freed.set(f.photo, (freed.get(f.photo) ?? 0) + 1);
    const usesNow = (photo: PhotoQueryRecord) => (uses.get(photo) ?? 0) - (freed.get(photo) ?? 0);
    const { group } = ownerOf(hole.x + hole.w / 2, hole.y + hole.h / 2);
    // Its own album's photos first (nearest in its repeat order), then others'.
    const pool = repeatChoices(Math.max(0, group), 400).concat(around.map((f) => f.photo));
    const shapeOf = (photo: PhotoQueryRecord) => framedCellAspect(photo, CELLS_PER_COLUMN * cell, gap);
    const byShape = pool.map((photo, rank) => ({ photo, rank, shape: shapeOf(photo) })).sort((a, b) => a.shape - b.shape);
    const taken = new Map<PhotoQueryRecord, number>();
    const canShow = (photo: PhotoQueryRecord) => usesNow(photo) + (taken.get(photo) ?? 0) < MAX_USES;
    /**
     * The photo whose shape best fits a `w` × `h` frame, or null if none is
     * close enough: looking only at photos near that shape, and among those
     * about as close, the one earliest in the album's repeat order.
     */
    // The photos close enough to each frame size's shape, best fit first:
    // worked out once per size, since only which may still show changes.
    const ranked = new Map<number, PhotoQueryRecord[]>();
    const rankedFor = (w: number, h: number): PhotoQueryRecord[] => {
      const key = w * 4096 + h;
      let list = ranked.get(key);
      if (list) return list;
      const target = w / h;
      let lo = 0;
      let hi = byShape.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (byShape[mid]!.shape < target) lo = mid + 1;
        else hi = mid;
      }
      const fits: Array<{ photo: PhotoQueryRecord; score: number }> = [];
      const consider = (i: number) => {
        const entry = byShape[i]!;
        const off = offShape(entry.photo, w, h);
        if (off > maxOffShape + 1e-9) return;
        fits.push({ photo: entry.photo, score: off + entry.rank * 0.0005 });
      };
      for (let i = lo; i < byShape.length && byShape[i]!.shape <= target * maxOffShape * 1.05; i += 1) consider(i);
      for (let i = lo - 1; i >= 0 && byShape[i]!.shape >= target / (maxOffShape * 1.05); i -= 1) consider(i);
      list = fits.sort((a, b) => a.score - b.score).map((fit) => fit.photo);
      ranked.set(key, list);
      return list;
    };
    const photoFor = (w: number, h: number): PhotoQueryRecord | null => {
      if (h > capFor(w)) return null;
      for (const photo of rankedFor(w, h)) if (canShow(photo)) return photo;
      return null;
    };
    const widths = [...WIDTHS].reverse().concat(FILLER_WIDTH < SNAP ? [FILLER_WIDTH] : []);
    // The originals that came down, each to hang again once at one of its
    // usual sizes (closest to its photo's shape first).
    const required = around
      .filter((f) => !f.repeat)
      .map((f) => {
        const choices = widthsFor(f.photo, WIDTH_CHOICES[(hangsLarge.has(f.photo.id) ? 2 : 0) + (f.photo.starred ? 1 : 0)]!);
        const sizes: Array<{ w: number; h: number }> = [];
        for (const w of choices) {
          const natural = w / framedCellAspect(f.photo, w * cell, gap);
          const lo = Math.max(MIN_HEIGHT, Math.ceil(natural / maxOffShape - 1e-9));
          const hi = Math.min(capFor(w), Math.floor(natural * maxOffShape + 1e-9));
          const hs: number[] = [];
          for (let h = lo; h <= hi; h += 1) hs.push(h);
          for (const h of hs) if (fitsShape(f.photo, w, h)) sizes.push({ w, h });
        }
        // Largest first: an original taking more of the room leaves less for repeats.
        sizes.sort((a, b) => b.w * b.h - a.w * a.h);
        // An original with no size within the limit keeps the one it had.
        if (sizes.length === 0) sizes.push({ w: f.w, h: f.h });
        return { frame: f, sizes, least: Math.min(...sizes.map((size) => size.w * size.h)) };
      });
    const hung = new Uint8Array(required.length);
    let waitingArea = required.reduce((sum, r) => sum + r.least, 0);
    let openCells = open.reduce((sum, v) => sum + v, 0);
    const placed: Array<{ rect: Rect; photo: PhotoQueryRecord; original?: Frame }> = [];
    let nodes = 0;
    const isClear = (cx: number, cy: number, w: number, h: number) => {
      if (cx + w > cols || cy + h > rows) return false;
      for (let y = cy; y < cy + h; y += 1) {
        for (let x = cx; x < cx + w; x += 1) if (!open[y * cols + x]) return false;
      }
      return true;
    };
    const fill = (cx: number, cy: number, w: number, h: number, v: 0 | 1) => {
      for (let y = cy; y < cy + h; y += 1) open.fill(v, y * cols + cx, y * cols + cx + w);
      openCells += v ? w * h : -w * h;
    };
    const solve = (): boolean => {
      if ((nodes += 1) > budget) return false;
      const at = open.indexOf(1);
      if (at < 0) return hung.every(Boolean);
      // Not enough room left for the originals still to hang.
      if (openCells < waitingArea) return false;
      const cx = at % cols;
      const cy = (at - cx) / cols;
      // The originals still to hang, first.
      for (let i = 0; i < required.length; i += 1) {
        if (hung[i]) continue;
        const r = required[i]!;
        for (const { w, h } of r.sizes) {
          if (!isClear(cx, cy, w, h)) continue;
          const rect = { x: x0 + cx, y: y0 + cy, w, h };
          if (overhangsFeatured(rect)) continue;
          fill(cx, cy, w, h, 0);
          hung[i] = 1;
          waitingArea -= r.least;
          placed.push({ rect, photo: r.frame.photo, original: r.frame });
          if (solve()) return true;
          placed.pop();
          waitingArea += r.least;
          hung[i] = 0;
          fill(cx, cy, w, h, 1);
          if (nodes > budget) return false;
        }
      }
      // How far open cells run right from here.
      let run = 0;
      while (cx + run < cols && open[cy * cols + cx + run]) run += 1;
      for (const w of widths) {
        if (w > run) continue;
        for (let h = Math.min(rows - cy, capFor(w)); h >= (w < SNAP ? FILLER_HEIGHT : MIN_HEIGHT); h -= 1) {
          let clear = true;
          for (let y = cy; y < cy + h && clear; y += 1) {
            for (let x = cx; x < cx + w; x += 1) {
              if (!open[y * cols + x]) {
                clear = false;
                break;
              }
            }
          }
          if (!clear) continue;
          const rect = { x: x0 + cx, y: y0 + cy, w, h };
          if (overhangsFeatured(rect)) continue;
          const photo = photoFor(w, h);
          if (!photo) continue;
          fill(cx, cy, w, h, 0);
          taken.set(photo, (taken.get(photo) ?? 0) + 1);
          placed.push({ rect, photo });
          if (solve()) return true;
          placed.pop();
          taken.set(photo, taken.get(photo)! - 1);
          fill(cx, cy, w, h, 1);
          if (nodes > budget) return false;
        }
      }
      return false;
    };
    const solved = solve();
    spend?.(nodes);
    if (!solved) return false;
    for (const f of around) {
      uses.set(f.photo, (uses.get(f.photo) ?? 1) - 1);
      f.gone = true;
      f.w = 0;
      f.h = 0;
    }
    for (const { rect, photo, original } of placed) {
      if (original) {
        hang({ ...rect, group: original.group, photo, repeat: false, large: LARGE_WIDTHS.includes(rect.w), hero: false }, 'retile');
        continue;
      }
      const owner = ownerOf(rect.x + rect.w / 2, rect.y + rect.h / 2).group;
      hang({ ...rect, group: owner >= 0 ? owner : Math.max(0, group), photo, repeat: true, large: false, hero: false }, 'retile');
    }
    return true;
  }

  /**
   * A hole boxed in by frames (a pinwheel, each blocking the next): the
   * frame around it that covers the most of it grows across it, first
   * shortening by up to TRIM cells at an end where a neighbour pokes into
   * its way (a gap that thin reads as the usual one).
   */
  function closeHole(hole: Rect): void {
    let best: { frame: Frame; to: Rect; gain: number } | null = null;
    for (const frame of near(hole, 1)) {
      if (frame.hero || frame.gone || frame.pinned) continue;
      for (const side of ['right', 'left', 'bottom', 'top'] as const) {
        const across = side === 'left' || side === 'right';
        // Only a side that faces the hole.
        const facing =
          side === 'right'
            ? (frame.x + frame.w - hole.x) === 0
            : side === 'left'
              ? (frame.x - (hole.x + hole.w)) === 0
              : side === 'bottom'
                ? (frame.y + frame.h - hole.y) === 0
                : (frame.y - (hole.y + hole.h)) === 0;
        if (!facing) continue;
        const trim = trimFor(frame, side);
        const path = trim ? { ...frame, ...trim } : frame;
        if (trim) {
          const natural = heightFor(frame.photo, frame.w);
          if (across ? path.h < Math.max(MIN_HEIGHT, natural * 0.75) : path.w < SNAP) continue;
        }
        const d = gapBeside(path, side, POCKET);
        if (!(d > 0) || !Number.isFinite(d)) continue;
        const most = Math.floor((across ? frame.w : frame.h) * (frame.repeat ? REPEAT_POCKET_GROW : POCKET_GROW));
        if (d > most) continue;
        const to = {
          x: side === 'left' ? path.x - d : path.x,
          y: side === 'top' ? path.y - d : path.y,
          w: across ? path.w + d : path.w,
          h: across ? path.h : path.h + d,
        };
        if (to.h > capFor(to.w) || !fitsShape(frame.photo, to.w, to.h)) continue;
        // Bare wall it covers, less what trimming leaves bare.
        const gain = d * (across ? path.h : path.w) - (frame.w * frame.h - path.w * path.h);
        if (gain > 0 && (!best || gain > best.gain)) best = { frame, to, gain };
      }
    }
    if (!best) return;
    Object.assign(best.frame, best.to);
    index(best.frame, best.frame.id);
  }

  /**
   * The frame shortened (along the side it would grow from) to clear any
   * frames poking at most TRIM cells into the ends of its path, or null if
   * none do.
   */
  function trimFor(frame: Rect, side: 'left' | 'right' | 'top' | 'bottom'): Partial<Rect> | null {
    const across = side === 'left' || side === 'right';
    const from = across ? frame.y : frame.x;
    const to = across ? frame.y + frame.h : frame.x + frame.w;
    const band =
      side === 'right'
        ? { x: frame.x + frame.w, y: frame.y, w: POCKET, h: frame.h }
        : side === 'left'
          ? { x: frame.x - POCKET, y: frame.y, w: POCKET, h: frame.h }
          : side === 'bottom'
            ? { x: frame.x, y: frame.y + frame.h, w: frame.w, h: POCKET }
            : { x: frame.x, y: frame.y - POCKET, w: frame.w, h: POCKET };
    let start = from;
    let end = to;
    for (const f of near(band)) {
      const a = across ? f.y : f.x;
      const b = across ? f.y + f.h : f.x + f.w;
      if (b - from <= TRIM && b - from > 0 && a <= from) start = Math.max(start, b);
      else if (to - a <= TRIM && to - a > 0 && b >= to) end = Math.min(end, a);
    }
    if (start === from && end === to) return null;
    return across ? { y: start, h: end - start } : { x: start, w: end - start };
  }

  /** How many cells of a window no frame covers. */
  function bareCellsIn(window: Rect): number {
    let bare = window.w * window.h;
    for (const f of near(window)) {
      const w = Math.min(window.x + window.w, f.x + f.w) - Math.max(window.x, f.x);
      const h = Math.min(window.y + window.h, f.y + f.h) - Math.max(window.y, f.y);
      if (w > 0 && h > 0) bare -= w * h;
    }
    return bare;
  }

  /**
   * Windows `span` cells across over bare wall: one centered on each bare
   * cell not already inside a window, so a long strip (along the wall's
   * edge, say) is worked along a piece at a time.
   */
  function bareWindows(span: number): Rect[] {
    const wall = bounds!;
    const cols = wall.w;
    const rows = wall.h;
    const covered = new Uint8Array(cols * rows);
    for (const f of frames) {
      if (f.gone) continue;
      const fx0 = Math.max(0, f.x - wall.x);
      const fx1 = Math.min(cols, f.x + f.w - wall.x);
      for (let y = Math.max(0, f.y - wall.y); y < Math.min(rows, f.y + f.h - wall.y); y += 1) {
        covered.fill(1, y * cols + fx0, y * cols + fx1);
      }
    }
    const windows: Rect[] = [];
    for (let at = 0; at < covered.length; at += 1) {
      if (covered[at]) continue;
      const x = at % cols;
      const y = (at - x) / cols;
      const wx = Math.max(0, Math.min(cols - span, x - Math.floor(span / 2)));
      const wy = Math.max(0, Math.min(rows - span, y - Math.floor(span / 2)));
      const w = Math.min(span, cols);
      const h = Math.min(span, rows);
      windows.push({ x: wx + wall.x, y: wy + wall.y, w, h });
      // Count the window's cells as seen.
      for (let yy = wy; yy < wy + h; yy += 1) covered.fill(1, yy * cols + wx, yy * cols + wx + w);
    }
    return windows;
  }

  /**
   * Bare patches of the wall at least a few cells across each way (finer
   * slivers read as the usual gap), as bounding boxes in wall cells.
   */
  function bareHoles(): Rect[] {
    const wall = bounds!;
    const cols = wall.w;
    const rows = wall.h;
    const covered = new Uint8Array(cols * rows);
    for (const f of frames) {
      if (f.gone) continue;
      const x0 = Math.max(0, f.x - wall.x);
      const x1 = Math.min(cols, f.x + f.w - wall.x);
      for (let y = Math.max(0, f.y - wall.y); y < Math.min(rows, f.y + f.h - wall.y); y += 1) {
        covered.fill(1, y * cols + x0, y * cols + x1);
      }
    }
    const holes: Rect[] = [];
    const stack: number[] = [];
    for (let start = 0; start < covered.length; start += 1) {
      if (covered[start]) continue;
      covered[start] = 2;
      stack.push(start);
      let x0 = cols;
      let y0 = rows;
      let x1 = 0;
      let y1 = 0;
      let size = 0;
      while (stack.length > 0) {
        const at = stack.pop()!;
        const x = at % cols;
        const y = (at - x) / cols;
        size += 1;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + 1);
        y1 = Math.max(y1, y + 1);
        for (const next of [x > 0 ? at - 1 : -1, x < cols - 1 ? at + 1 : -1, at - cols, at + cols]) {
          if (next < 0 || next >= covered.length || covered[next]) continue;
          covered[next] = 2;
          stack.push(next);
        }
      }
      if (x1 - x0 >= HOLE_MIN && y1 - y0 >= HOLE_MIN && size >= HOLE_MIN * HOLE_MIN) {
        holes.push({ x: x0 + wall.x, y: y0 + wall.y, w: x1 - x0, h: y1 - y0 });
      }
    }
    return holes;
  }

  /** The largest empty rectangle (raster cells) a frame fits, within x0..x1, y0..y1. */
  function largestEmpty(
    covered: Uint8Array,
    cols: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    minW: number,
    minH: number,
  ): Rect | null {
    let best: Rect | null = null;
    const heights = new Array<number>(x1 - x0).fill(0);
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) heights[x - x0] = covered[y * cols + x] ? 0 : heights[x - x0]! + 1;
      // Largest rectangle under the histogram of empty runs ending on this row.
      const stack: number[] = [];
      for (let i = 0; i <= heights.length; i += 1) {
        const hgt = i < heights.length ? heights[i]! : 0;
        while (stack.length > 0 && heights[stack[stack.length - 1]!]! >= hgt) {
          const top = stack.pop()!;
          const height = heights[top]!;
          const left = stack.length > 0 ? stack[stack.length - 1]! + 1 : 0;
          const width = i - left;
          if (width >= minW && height >= minH && (!best || width * height > best.w * best.h)) {
            best = { x: x0 + left, y: y - height + 1, w: width, h: height };
          }
        }
        stack.push(i);
      }
    }
    return best;
  }

  /** Frames grow their mats across any gap beside them still too narrow for a frame. */
  /** With `around`, only frames touching it (see fillBareWall). */
  function closeLeftoverGaps(around?: Rect): void {
    const away = (frame: Rect) =>
      around !== undefined &&
      !(frame.x < around.x + around.w && frame.x + frame.w > around.x && frame.y < around.y + around.h && frame.y + frame.h > around.y);
    frames.forEach((frame, at) => {
      if (frame.hero || frame.gone || frame.pinned || away(frame)) return;
      const natural = heightFor(frame.photo, frame.w);
      const grown = closeGaps(frame, frame.w, Math.max(natural, frame.h));
      if (grown.x === frame.x && grown.y === frame.y && grown.w === frame.w && grown.h === frame.h) return;
      // A frame that sits neatly against a featured photo stays neat.
      if (overhangsFeatured(grown) && !overhangsFeatured(frame)) return;
      if (!fitsShape(frame.photo, grown.w, grown.h)) return;
      Object.assign(frame, grown);
      index(frame, at);
    });
    // Pockets no photo's frame fits: the frames around take them up in
    // their mats, all of a pocket if one can, else half each side.
    for (let pass = 0; pass < 3; pass += 1) {
      frames.forEach((frame, at) => {
        if (frame.hero || frame.gone || frame.pinned || away(frame)) return;
        for (const side of ['right', 'left', 'bottom', 'top'] as const) {
          const across = side === 'left' || side === 'right';
          const d = gapBeside(frame, side, POCKET);
          if (!(d > 0) || !Number.isFinite(d)) continue;
          const most = Math.floor((across ? frame.w : frame.h) * (frame.repeat ? REPEAT_POCKET_GROW : POCKET_GROW));
          const grow = d <= most ? d : Math.ceil(d / 2) <= most ? Math.ceil(d / 2) : 0;
          if (grow === 0) continue;
          if (across ? frame.h > capFor(frame.w + grow) : frame.h + grow > capFor(frame.w)) continue;
          const to = {
            x: side === 'left' ? frame.x - grow : frame.x,
            y: side === 'top' ? frame.y - grow : frame.y,
            w: across ? frame.w + grow : frame.w,
            h: across ? frame.h : frame.h + grow,
          };
          if (overhangsFeatured(to) && !overhangsFeatured(frame)) continue;
          if (!fitsShape(frame.photo, to.w, to.h)) continue;
          if (side === 'left') frame.x -= grow;
          if (side === 'top') frame.y -= grow;
          if (across) frame.w += grow;
          else frame.h += grow;
          index(frame, at);
        }
      });
    }
  }

  /** How far a frame's side is from the nearest frame or wall edge, looking `depth` out; Infinity if nothing's that near. */
  function gapBeside(rect: Rect, side: 'left' | 'right' | 'top' | 'bottom', depth: number): number {
    const band =
      side === 'right'
        ? { x: rect.x + rect.w, y: rect.y, w: depth, h: rect.h }
        : side === 'left'
          ? { x: rect.x - depth, y: rect.y, w: depth, h: rect.h }
          : side === 'bottom'
            ? { x: rect.x, y: rect.y + rect.h, w: rect.w, h: depth }
            : { x: rect.x, y: rect.y - depth, w: rect.w, h: depth };
    let d = Number.POSITIVE_INFINITY;
    if (bounds) {
      const edge =
        side === 'right'
          ? bounds.x + bounds.w - (rect.x + rect.w)
          : side === 'left'
            ? rect.x - bounds.x
            : side === 'bottom'
              ? bounds.y + bounds.h - (rect.y + rect.h)
              : rect.y - bounds.y;
      if (edge < depth) d = edge;
    }
    for (const f of near(band)) {
      d = Math.min(
        d,
        side === 'right'
          ? f.x - (rect.x + rect.w)
          : side === 'left'
            ? rect.x - (f.x + f.w)
            : side === 'bottom'
              ? f.y - (rect.y + rect.h)
              : rect.y - (f.y + f.h),
      );
    }
    return d;
  }

  /**
   * Each way a frame `w` by `h` can hang at a spot, with what its place
   * costs (everything but the photo's own parts); or why it can't hang there.
   */
  function place(
    spot: Spot,
    w: number,
    h: number,
    natural: number,
    seed: { x: number; y: number },
    strict: boolean,
  ): Placement[] | string {
    const placed = rectAt(spot, w, h);
    if (!inside(placed)) return 'past the wall’s edge';
    if (near(placed).length > 0) return 'overlaps a frame';
    const placements: Placement[] = [];
    for (const [rect, slid] of slides(placed, spot.q)) {
      const center = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
      // Close gaps too small for another frame by growing this one (more mat).
      const grown = closeGaps(rect, w, natural);
      // A gap left beside it that no frame fits and no mat closed would
      // stay bare: it costs, and a repeat (filling out the wall, so there
      // is always another way) may never leave one.
      // Against a featured photo, a frame stays within that side (ending at
      // its corner, not past it), so it can meet the featured photo's exact
      // edge without coming near anything else.
      if (overhangsFeatured(grown)) continue;
      const hole = holePenalty(grown) * (strict ? 1 : FAVORITE_HOLE_SHARE);
      if (hole > 0 && strict && cleaning) continue;
      const seam = seamPenalty(grown);
      const parts = {
        'away from the middle': (Math.hypot(center.x - seed.x, center.y - seed.y) / CELLS_PER_COLUMN) * 6,
        'loose against neighbours': (1 - contactShare(grown)) * LOOSE_COST,
        'vertical seam': seam.vertical,
        'horizontal seam': seam.horizontal,
        'leaves a hole': hole,
        'mat (photo fit)': (Math.abs(grown.h - natural) / natural + Math.abs(grown.w - w) / w) * 40,
      };
      let cost = 0;
      for (const value of Object.values(parts)) cost += value;
      placements.push({ grown, slid, parts, cost });
    }
    return placements.length > 0 ? placements : 'would leave a gap no frame fits';
  }

  /**
   * Where a frame may hang from its spot: there, and slid back toward the
   * spot's frame until it meets a neighbour (into a corner, so its edges
   * don't line up with the frame it hangs from).
   */
  function slides(rect: Rect, q: Quadrant): Array<[Rect, string]> {
    const out: Array<[Rect, string]> = [[rect, '']];
    const dx = q === 'se' || q === 'ne' ? -1 : 1;
    const dy = q === 'se' || q === 'sw' ? -1 : 1;
    const slideX = (r: Rect): Rect | null => {
      const band = dx < 0 ? { x: r.x - SLIDE_REACH, y: r.y, w: SLIDE_REACH, h: r.h } : { x: r.x + r.w, y: r.y, w: SLIDE_REACH, h: r.h };
      let stop: number | null = null;
      if (bounds) {
        if (dx < 0 && r.x - SLIDE_REACH <= bounds.x) stop = bounds.x;
        if (dx > 0 && r.x + r.w + SLIDE_REACH >= bounds.x + bounds.w) stop = bounds.x + bounds.w;
      }
      for (const f of near(band)) {
        const edge = dx < 0 ? f.x + f.w : f.x;
        stop = stop === null ? edge : dx < 0 ? Math.max(stop, edge) : Math.min(stop, edge);
      }
      if (stop === null) return null;
      const x = dx < 0 ? stop : stop - r.w;
      return x === r.x ? null : { ...r, x };
    };
    const slideY = (r: Rect): Rect | null => {
      const band = dy < 0 ? { x: r.x, y: r.y - SLIDE_REACH, w: r.w, h: SLIDE_REACH } : { x: r.x, y: r.y + r.h, w: r.w, h: SLIDE_REACH };
      let stop: number | null = null;
      if (bounds) {
        if (dy < 0 && r.y - SLIDE_REACH <= bounds.y) stop = bounds.y;
        if (dy > 0 && r.y + r.h + SLIDE_REACH >= bounds.y + bounds.h) stop = bounds.y + bounds.h;
      }
      for (const f of near(band)) {
        const edge = dy < 0 ? f.y + f.h : f.y;
        stop = stop === null ? edge : dy < 0 ? Math.max(stop, edge) : Math.min(stop, edge);
      }
      if (stop === null) return null;
      const y = dy < 0 ? stop : stop - r.h;
      return y === r.y ? null : { ...r, y };
    };
    const sx = slideX(rect);
    const sy = slideY(rect);
    if (sx) out.push([sx, 'sideways']);
    if (sy) out.push([sy, dy < 0 ? 'up' : 'down']);
    const both = sx && slideY(sx);
    if (both) out.push([both, 'into the corner']);
    // Each also stretched (wider mats) to meet the neighbour on its open side.
    for (const [r, how] of [...out]) {
      const far = stretchTo(r, dx < 0 ? 'right' : 'left');
      if (far) out.push([far, `${how ? `${how}, ` : ''}stretched to its neighbour`]);
      const down = stretchTo(r, dy < 0 ? 'bottom' : 'top');
      if (down) out.push([down, `${how ? `${how}, ` : ''}stretched to its neighbour`]);
    }
    return out;
  }

  /**
   * A frame grown on one side to meet the nearest neighbour (or the wall's
   * edge), if that's within how far a mat may grow; null otherwise.
   */
  function stretchTo(rect: Rect, side: 'left' | 'right' | 'top' | 'bottom'): Rect | null {
    const horizontal = side === 'left' || side === 'right';
    const most = Math.floor((horizontal ? rect.w : rect.h) * SNAP_MAX_GROW);
    if (most < 1) return null;
    const band =
      side === 'right'
        ? { x: rect.x + rect.w, y: rect.y, w: most, h: rect.h }
        : side === 'left'
          ? { x: rect.x - most, y: rect.y, w: most, h: rect.h }
          : side === 'bottom'
            ? { x: rect.x, y: rect.y + rect.h, w: rect.w, h: most }
            : { x: rect.x, y: rect.y - most, w: rect.w, h: most };
    let d: number | null = null;
    if (bounds) {
      const edge =
        side === 'right'
          ? bounds.x + bounds.w - (rect.x + rect.w)
          : side === 'left'
            ? rect.x - bounds.x
            : side === 'bottom'
              ? bounds.y + bounds.h - (rect.y + rect.h)
              : rect.y - bounds.y;
      if (edge <= most) d = edge;
    }
    for (const f of near(band)) {
      const gapTo =
        side === 'right'
          ? f.x - (rect.x + rect.w)
          : side === 'left'
            ? rect.x - (f.x + f.w)
            : side === 'bottom'
              ? f.y - (rect.y + rect.h)
              : rect.y - (f.y + f.h);
      d = d === null ? gapTo : Math.min(d, gapTo);
    }
    if (d === null || d <= 0) return null;
    if (horizontal ? rect.h > capFor(rect.w + d) : rect.h + d > capFor(rect.w)) return null;
    if (side === 'right') return { ...rect, w: rect.w + d };
    if (side === 'left') return { ...rect, x: rect.x - d, w: rect.w + d };
    if (side === 'bottom') return { ...rect, h: rect.h + d };
    return { ...rect, y: rect.y - d, h: rect.h + d };
  }

  /**
   * Grow a frame across any gap beside it too narrow for another frame,
   * within limits (its mat takes up the difference).
   */
  function closeGaps(rect: Rect, w: number, natural: number): Rect {
    const out = { ...rect };
    const gapTo = (side: 'left' | 'right' | 'top' | 'bottom'): number => {
      const band =
        side === 'right'
          ? { x: out.x + out.w, y: out.y, w: SNAP, h: out.h }
          : side === 'left'
            ? { x: out.x - SNAP, y: out.y, w: SNAP, h: out.h }
            : side === 'bottom'
              ? { x: out.x, y: out.y + out.h, w: out.w, h: SNAP }
              : { x: out.x, y: out.y - SNAP, w: out.w, h: SNAP };
      let distance = Number.POSITIVE_INFINITY;
      if (bounds) {
        distance =
          side === 'right'
            ? bounds.x + bounds.w - (out.x + out.w)
            : side === 'left'
              ? out.x - bounds.x
              : side === 'bottom'
                ? bounds.y + bounds.h - (out.y + out.h)
                : out.y - bounds.y;
      }
      for (const f of near(band)) {
        const d =
          side === 'right'
            ? f.x - (out.x + out.w)
            : side === 'left'
              ? out.x - (f.x + f.w)
              : side === 'bottom'
                ? f.y - (out.y + out.h)
                : out.y - (f.y + f.h);
        distance = Math.min(distance, d);
      }
      return distance;
    };
    for (const side of ['right', 'left', 'bottom', 'top'] as const) {
      const d = gapTo(side);
      if (d <= 0 || d >= SNAP) continue;
      if (side === 'left' || side === 'right') {
        if (out.w + d > w * (1 + SNAP_MAX_GROW) || out.h > capFor(out.w + d)) continue;
        if (side === 'left') out.x -= d;
        out.w += d;
      } else {
        if (out.h + d > natural * (1 + SNAP_MAX_GROW) || out.h + d > capFor(out.w)) continue;
        if (side === 'top') out.y -= d;
        out.h += d;
      }
    }
    return out;
  }

  /** How much of a frame's outline touches neighbours or the wall's edge. */
  function contactShare(rect: Rect): number {
    let touching = 0;
    const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
    if (bounds) {
      if (rect.x === bounds.x) touching += rect.h;
      if (rect.x + rect.w === bounds.x + bounds.w) touching += rect.h;
      if (rect.y === bounds.y) touching += rect.w;
      if (rect.y + rect.h === bounds.y + bounds.h) touching += rect.w;
    }
    for (const f of near(rect, 1)) {
      if (f.x + f.w === rect.x || f.x === rect.x + rect.w) touching += overlap(rect.y, rect.y + rect.h, f.y, f.y + f.h);
      if (f.y + f.h === rect.y || f.y === rect.y + rect.h) touching += overlap(rect.x, rect.x + rect.w, f.x, f.x + f.w);
    }
    return Math.min(1, touching / (2 * (rect.w + rect.h)));
  }

  /** Penalties for gaps a frame's edges would carry on straight past it. */
  function seamPenalty(rect: Rect): { vertical: number; horizontal: number } {
    let vertical = 0;
    let horizontal = 0;
    for (const x of [rect.x, rect.x + rect.w]) {
      if (bounds && (x === bounds.x || x === bounds.x + bounds.w)) continue;
      const excess = lineLength(verticalLines, x, rect.y, rect.y + rect.h) - SEAM_FREE - featuredAlong('x', x);
      if (excess > 0) vertical += (excess / CELLS_PER_COLUMN) * SEAM_COST;
    }
    for (const y of [rect.y, rect.y + rect.h]) {
      if (bounds && (y === bounds.y || y === bounds.y + bounds.h)) continue;
      const excess = lineLength(horizontalLines, y, rect.x, rect.x + rect.w) - SEAM_FREE - featuredAlong('y', y);
      if (excess > 0) horizontal += (excess / CELLS_PER_COLUMN) * SEAM_COST;
    }
    return { vertical, horizontal };
  }

  /** Whether a frame touches a featured photo's side but runs past its corner, or stops a sliver short of it. */
  function overhangsFeatured(rect: Rect): boolean {
    for (const f of frames) {
      if (!f.hero) break;
      const besideX = rect.x + rect.w === f.x || rect.x === f.x + f.w;
      const besideY = rect.y + rect.h === f.y || rect.y === f.y + f.h;
      const overlapY = rect.y < f.y + f.h && rect.y + rect.h > f.y;
      const overlapX = rect.x < f.x + f.w && rect.x + rect.w > f.x;
      if (besideX && overlapY && (rect.y < f.y || rect.y + rect.h > f.y + f.h)) return true;
      if (besideY && overlapX && (rect.x < f.x || rect.x + rect.w > f.x + f.w)) return true;
      // Nor a sliver short of it: too thin for a frame, and growing across
      // it would run past the corner.
      const dx = Math.max(f.x - (rect.x + rect.w), rect.x - (f.x + f.w));
      const dy = Math.max(f.y - (rect.y + rect.h), rect.y - (f.y + f.h));
      if (overlapY && dx > 0 && dx < SNAP) return true;
      if (overlapX && dy > 0 && dy < MIN_HEIGHT) return true;
    }
    return false;
  }

  /**
   * How much of a gap line runs along a featured photo's side: frames
   * lining a featured photo continue its side, which isn't a seam.
   */
  function featuredAlong(axis: 'x' | 'y', at: number): number {
    let along = 0;
    for (const f of frames) {
      if (!f.hero) break;
      const sides = axis === 'x' ? [f.x, f.x + f.w] : [f.y, f.y + f.h];
      if (sides.some((side) => Math.abs(side - at) <= LINE_REACH)) along += axis === 'x' ? f.h : f.w;
    }
    return along;
  }

  /**
   * A penalty for the bare wall a frame would leave beside it in gaps too
   * narrow for any frame (to a neighbour or the wall's edge), by area:
   * bare wall reads worse than a seam.
   */
  function holePenalty(rect: Rect): number {
    let area = 0;
    for (const side of ['left', 'right', 'top', 'bottom'] as const) {
      const across = side === 'left' || side === 'right';
      // Narrower than the narrowest frame across, or the shortest one up and down.
      const narrow = across ? SNAP : MIN_HEIGHT;
      const band =
        side === 'right'
          ? { x: rect.x + rect.w, y: rect.y, w: narrow, h: rect.h }
          : side === 'left'
            ? { x: rect.x - narrow, y: rect.y, w: narrow, h: rect.h }
            : side === 'bottom'
              ? { x: rect.x, y: rect.y + rect.h, w: rect.w, h: narrow }
              : { x: rect.x, y: rect.y - narrow, w: rect.w, h: narrow };
      const length = across ? rect.h : rect.w;
      let alongFrames = 0;
      for (const f of near(band)) {
        const d =
          side === 'right'
            ? f.x - (rect.x + rect.w)
            : side === 'left'
              ? rect.x - (f.x + f.w)
              : side === 'bottom'
                ? f.y - (rect.y + rect.h)
                : rect.y - (f.y + f.h);
        if (d <= 0) continue;
        const overlap = across
          ? Math.min(rect.y + rect.h, f.y + f.h) - Math.max(rect.y, f.y)
          : Math.min(rect.x + rect.w, f.x + f.w) - Math.max(rect.x, f.x);
        if (overlap <= 0) continue;
        area += d * overlap;
        alongFrames += overlap;
      }
      if (bounds) {
        const edge =
          side === 'right'
            ? bounds.x + bounds.w - (rect.x + rect.w)
            : side === 'left'
              ? rect.x - bounds.x
              : side === 'bottom'
                ? bounds.y + bounds.h - (rect.y + rect.h)
                : rect.y - bounds.y;
        if (edge > 0 && edge < narrow) area += edge * Math.max(0, length - alongFrames);
      }
    }
    return (area / (CELLS_PER_COLUMN * CELLS_PER_COLUMN)) * HOLE_COST;
  }
}

/**
 * The album hung at the middle: one picked at random (but the same each
 * time for the same albums) among those with a featured photo, or among
 * all if none has one.
 */
function mainAlbum(keys: readonly string[], heroes: readonly (PhotoQueryRecord | null)[]): number {
  const withHero = keys.map((_, i) => i).filter((i) => heroes[i]);
  const pool = withHero.length > 0 ? withHero : keys.map((_, i) => i);
  return pool[hashString(`${SHUFFLE_SEED}:${pool.map((i) => keys[i]).join('|')}`) % pool.length]!;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Move each frame to the middle of the free space beside it, across and
 * then up and down: wall px, tiles before their gap.
 */
function centerInGaps(
  tiles: PackedTile[],
  frames: ReadonlyArray<{ hero: boolean }>,
  worldWidth: number,
  worldHeight: number,
  bucketSize: number,
): void {
  const buckets = new Map<number, number[]>();
  const keyOf = (bx: number, by: number) => bx * 65536 + by;
  const cover = (tile: PackedTile, i: number, add: boolean) => {
    for (let bx = Math.floor(tile.x / bucketSize); bx <= Math.floor((tile.x + tile.width) / bucketSize); bx += 1) {
      for (let by = Math.floor(tile.y / bucketSize); by <= Math.floor((tile.y + tile.height) / bucketSize); by += 1) {
        const key = keyOf(bx, by);
        const list = buckets.get(key) ?? [];
        if (add) {
          list.push(i);
          buckets.set(key, list);
        } else {
          const at = list.indexOf(i);
          if (at >= 0) list.splice(at, 1);
        }
      }
    }
  };
  tiles.forEach((tile, i) => cover(tile, i, true));
  // The parts of frames that cross the wall's right or bottom edge show on
  // the far side through the loop: stand-ins there (never moved, since a
  // frame at the edge stays put) so frames near them keep their gap.
  const all: PackedTile[] = [...tiles];
  for (const tile of tiles) {
    const overX = tile.x + tile.width > worldWidth;
    const overY = tile.y + tile.height > worldHeight;
    const copies: Array<[number, number]> = [];
    if (overX) copies.push([-worldWidth, 0]);
    if (overY) copies.push([0, -worldHeight]);
    if (overX && overY) copies.push([-worldWidth, -worldHeight]);
    for (const [dx, dy] of copies) {
      const ghost = { ...tile, x: tile.x + dx, y: tile.y + dy };
      cover(ghost, all.length, true);
      all.push(ghost);
    }
  }
  const EPS = 0.01;
  /** How far `tile` can move toward `side` before meeting a frame or the wall's edge (looking a column out). */
  const room = (i: number, side: 'left' | 'right' | 'up' | 'down'): number => {
    const t = tiles[i]!;
    const reach = bucketSize;
    const band =
      side === 'left'
        ? { x: t.x - reach, y: t.y, w: reach, h: t.height }
        : side === 'right'
          ? { x: t.x + t.width, y: t.y, w: reach, h: t.height }
          : side === 'up'
            ? { x: t.x, y: t.y - reach, w: t.width, h: reach }
            : { x: t.x, y: t.y + t.height, w: t.width, h: reach };
    let free =
      side === 'left' ? t.x : side === 'right' ? worldWidth - (t.x + t.width) : side === 'up' ? t.y : worldHeight - (t.y + t.height);
    free = Math.min(free, reach);
    const seen = new Set<number>();
    for (let bx = Math.floor(band.x / bucketSize); bx <= Math.floor((band.x + band.w) / bucketSize); bx += 1) {
      for (let by = Math.floor(band.y / bucketSize); by <= Math.floor((band.y + band.h) / bucketSize); by += 1) {
        for (const j of buckets.get(keyOf(bx, by)) ?? []) {
          if (j === i || seen.has(j)) continue;
          seen.add(j);
          const o = all[j]!;
          const overlapsAcross = o.y < t.y + t.height - EPS && o.y + o.height > t.y + EPS;
          const overlapsDown = o.x < t.x + t.width - EPS && o.x + o.width > t.x + EPS;
          if ((side === 'left' || side === 'right') && overlapsAcross) {
            const d = side === 'left' ? t.x - (o.x + o.width) : o.x - (t.x + t.width);
            if (d > -EPS) free = Math.min(free, Math.max(0, d));
          }
          if ((side === 'up' || side === 'down') && overlapsDown) {
            const d = side === 'up' ? t.y - (o.y + o.height) : o.y - (t.y + t.height);
            if (d > -EPS) free = Math.min(free, Math.max(0, d));
          }
        }
      }
    }
    return free;
  };
  // Featured photos first (the margin their exact size leaves in their
  // cells is split evenly), then the rest.
  const order = tiles.map((_, i) => i).sort((a, b) => Number(frames[b]?.hero ?? false) - Number(frames[a]?.hero ?? false));
  for (const i of order) {
    const tile = tiles[i]!;
    // Near the wall's edge some of the frame's neighbours are across the
    // loop's join, out of sight here: it stays where the grid put it, a
    // gap from them all.
    const nearEdge =
      tile.x < bucketSize ||
      tile.x + tile.width > worldWidth - bucketSize ||
      tile.y < bucketSize ||
      tile.y + tile.height > worldHeight - bucketSize;
    if (nearEdge) continue;
    for (const axis of ['across', 'down'] as const) {
      const before = room(i, axis === 'across' ? 'left' : 'up');
      const after = room(i, axis === 'across' ? 'right' : 'down');
      // Centered between what's on either side, so long as there is
      // something on both (open wall a column off isn't a gap).
      if (Math.abs(before - after) < EPS || Math.max(before, after) >= bucketSize - EPS) continue;
      const shift = (after - before) / 2;
      cover(tile, i, false);
      if (axis === 'across') tile.x += shift;
      else tile.y += shift;
      cover(tile, i, true);
    }
  }
}
