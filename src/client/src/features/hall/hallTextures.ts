// Which photo textures the hall keeps on the GPU. Photos near the walker
// get the wall-sized derivative, the few right in front get the large
// one, distant photos get thumbnails, and photos far behind or ahead are
// let go so a long hall's memory use stays bounded.

import type { MediaVariant } from '../../../../shared/api/media.js';
import { hallTileCenter, loopDelta, type HallTile } from './hallLayout.js';

export type HallTier = Extract<MediaVariant, 'thumb' | 'wall' | 'modal'>;

export const TIER_RANK: Record<HallTier, number> = { thumb: 0, wall: 1, modal: 2 };

/** Photos closer than this load at all. */
export const LOAD_RADIUS = 60;
/** Loaded photos are kept until they're this far, so walking to and fro doesn't thrash. */
export const RELEASE_RADIUS = 75;
export const WALL_TIER_RADIUS = 14;
export const MODAL_TIER_RADIUS = 5;
export const MODAL_TIER_BUDGET = 12;

export interface HallTierPlan {
  /** Desired tier per tile (by key); tiles absent from the map should be released. */
  tiers: Map<string, HallTier>;
  /** Tiles to load or upgrade, nearest first. */
  queue: string[];
}

export function planHallTextures(
  tiles: readonly HallTile[],
  eye: { x: number; y: number; z: number },
  loaded: ReadonlyMap<string, HallTier>,
  /** The hall's lap: distances are measured the short way round. */
  loopLength: number,
): HallTierPlan {
  const near: { id: string; distance: number }[] = [];
  for (const tile of tiles) {
    const center = hallTileCenter(tile);
    // Distance to the tile's nearest point along the hall, so a long
    // panorama counts as near when any of it is.
    const alongGap = Math.max(0, Math.abs(loopDelta(center.z, eye.z, loopLength)) - tile.length / 2);
    const distance = Math.hypot(center.x - eye.x, center.y - eye.y, alongGap);
    const radius = loaded.has(tile.key) ? RELEASE_RADIUS : LOAD_RADIUS;
    if (distance <= radius) near.push({ id: tile.key, distance });
  }
  near.sort((a, b) => a.distance - b.distance);

  const tiers = new Map<string, HallTier>();
  const queue: string[] = [];
  let modal = 0;
  for (const { id, distance } of near) {
    let tier: HallTier = distance <= WALL_TIER_RADIUS ? 'wall' : 'thumb';
    if (distance <= MODAL_TIER_RADIUS && modal < MODAL_TIER_BUDGET) {
      tier = 'modal';
      modal += 1;
    }
    const current = loaded.get(id);
    // A large texture steps down once it's well behind, since those add up
    // fast; otherwise a loaded photo keeps its tier until it's released.
    if (current === 'modal' && tier !== 'modal' && distance > WALL_TIER_RADIUS) {
      tiers.set(id, 'wall');
      queue.push(id);
      continue;
    }
    if (current !== undefined && TIER_RANK[current] >= TIER_RANK[tier]) {
      tiers.set(id, current);
      continue;
    }
    tiers.set(id, tier);
    queue.push(id);
  }
  return { tiers, queue };
}
