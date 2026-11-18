// Walking in the photo hall, on rails: the walker glides along a single
// track down the middle of the hall, eased so starts and stops feel
// weighty. Forward is whichever way down the hall the walker faces, so
// turning round and walking forward heads back. Looking is free; only
// the path is fixed. The hall loops: walking off either end comes back in
// at the other.

import { HALL_WIDTH } from './hallLayout.js';

export const WALK_SPEED = 4.2;
export const RUN_SPEED = 10;
/** How quickly velocity closes on the target, per second. */
export const WALK_RESPONSE = 9;
export const EYE_HEIGHT = 1.7;
/** The rail runs down the middle of the hall. */
export const RAIL_X = 0;

export interface WalkInput {
  forward: boolean;
  back: boolean;
  run: boolean;
}

/** Where the walker is on the rail, and how fast it's moving along it. */
export interface Walker {
  z: number;
  vz: number;
}

export const NO_WALK_INPUT: WalkInput = {
  forward: false,
  back: false,
  run: false,
};

/** The walker's starting spot: in the middle of the first bay, facing down the hall. */
export function startingWalker(): Walker {
  return { z: -4.75, vz: 0 };
}

/** Column centers on the floor plan, one per wall at each column position. */
export function hallColumnCenters(columns: readonly number[]): { x: number; z: number }[] {
  return columns.flatMap((along) => [
    { x: -HALL_WIDTH / 2, z: -along },
    { x: HALL_WIDTH / 2, z: -along },
  ]);
}

/**
 * Which way down the rail "forward" goes for a facing: -1 down the hall
 * (toward -z) when facing anywhere down it, +1 when facing back. `yaw` is
 * in radians: 0 faces down the hall and positive turns left.
 */
export function railHeading(yaw: number): -1 | 1 {
  return Math.cos(yaw) >= 0 ? -1 : 1;
}

/** Advance the walker by `dt` seconds. */
export function stepWalker(
  walker: Walker,
  input: WalkInput,
  yaw: number,
  dt: number,
  hallLength: number,
): Walker {
  const ahead = Number(input.forward) - Number(input.back);
  const target = ahead * railHeading(yaw) * (input.run ? RUN_SPEED : WALK_SPEED);
  const blend = 1 - Math.exp(-WALK_RESPONSE * dt);
  let vz = walker.vz + (target - walker.vz) * blend;
  if (Math.abs(vz) < 1e-4 && target === 0) vz = 0;
  return { z: wrapLap(walker.z + vz * dt, hallLength), vz };
}

/**
 * Glide the walker `distance` meters forward along the rail (negative
 * steps back), as a pinch does.
 */
export function dollyWalker(walker: Walker, distance: number, yaw: number, hallLength: number): Walker {
  return { ...walker, z: wrapLap(walker.z + railHeading(yaw) * distance, hallLength) };
}

/** Past either end of the lap, carry on from the other: z stays in (-length, 0]. */
export function wrapLap(z: number, length: number): number {
  const along = ((-z % length) + length) % length;
  return along === 0 ? 0 : -along;
}
