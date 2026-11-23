// The hall's shape: straight, or bent into a ring whose lap is the hall's
// length. Everything is laid out in the straight hall's coordinates (x
// across, z down the hall) and, for a ring, bent onto the circle at the
// end, so walking, collisions and texture planning stay straight-hall
// math either way. The ring curves gently to the right: the right wall is
// on the inside.

import * as THREE from 'three';

export type HallShape = 'straight' | 'ring';

export const HALL_SHAPES: readonly HallShape[] = ['straight', 'ring'];
export const HALL_SHAPE_STORAGE_KEY = 'photo-wall.hall-shape.v1';

/** A ring tighter than this would stop feeling like a subtle curve. */
export const RING_MIN_RADIUS = 40;

/** How many laps of the hall a ring holds, so its radius stays gentle. */
export function ringRepeats(lapLength: number): number {
  return Math.max(1, Math.ceil((2 * Math.PI * RING_MIN_RADIUS) / lapLength));
}

/** The ring's radius for a lap, measured to the hall's center line. */
export function ringRadius(lapLength: number): number {
  return lapLength / (2 * Math.PI);
}

/** How far the hall has turned at `z`, in radians; 0 for a straight hall. */
export function bendAngle(z: number, radius: number | null): number {
  return radius === null ? 0 : -z / radius;
}

/**
 * A point of the straight hall bent onto the ring: its distance down the
 * hall becomes an arc around the ring's center, and its offset across the
 * hall a change of radius. Straight halls pass through unchanged.
 */
export function bendPoint(
  x: number,
  y: number,
  z: number,
  radius: number | null,
): { x: number; y: number; z: number } {
  if (radius === null) return { x, y, z };
  const angle = -z / radius;
  const r = radius - x;
  return { x: radius - r * Math.cos(angle), y, z: -r * Math.sin(angle) };
}

/** Bend a geometry built in straight-hall coordinates onto the ring, in place. */
export function bendGeometry(geometry: THREE.BufferGeometry, radius: number | null): void {
  if (radius === null) return;
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const normal = geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
  for (let index = 0; index < position.count; index += 1) {
    const z = position.getZ(index);
    const bent = bendPoint(position.getX(index), position.getY(index), z, radius);
    position.setXYZ(index, bent.x, bent.y, bent.z);
    if (normal) {
      // Normals turn with the hall: by the bend angle, the other way round.
      const angle = -bendAngle(z, radius);
      const nx = normal.getX(index);
      const nz = normal.getZ(index);
      normal.setXYZ(
        index,
        nx * Math.cos(angle) + nz * Math.sin(angle),
        normal.getY(index),
        -nx * Math.sin(angle) + nz * Math.cos(angle),
      );
    }
  }
  position.needsUpdate = true;
  if (normal) normal.needsUpdate = true;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}

/**
 * Where an object placed at a straight-hall point ends up on the ring,
 * turned with it: `turn` is the object's own rotation about y.
 */
export function bentMatrix(
  x: number,
  y: number,
  z: number,
  turn: number,
  radius: number | null,
  scale = new THREE.Vector3(1, 1, 1),
): THREE.Matrix4 {
  const bent = bendPoint(x, y, z, radius);
  return new THREE.Matrix4().compose(
    new THREE.Vector3(bent.x, bent.y, bent.z),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), turn - bendAngle(z, radius)),
    scale,
  );
}
