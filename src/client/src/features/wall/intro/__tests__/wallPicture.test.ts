import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { WallPicture, type CellRect, type PaintJob } from '../wallPicture.js';

/** A renderer that only notes what it's asked to draw into. */
function fakeRenderer() {
  const drawn: Array<{ target: THREE.WebGLRenderTarget | null; objects: number }> = [];
  let target: THREE.WebGLRenderTarget | null = null;
  const renderer = {
    setRenderTarget: (next: THREE.WebGLRenderTarget | null) => {
      target = next;
    },
    render: (scene: THREE.Scene) => {
      drawn.push({ target, objects: scene.children.filter((child) => child instanceof THREE.Mesh).length });
    },
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, drawn };
}

function picture(extra: Partial<ConstructorParameters<typeof WallPicture>[0]> = {}) {
  const group = new THREE.Group();
  const cells: Array<{ mesh: THREE.Mesh; x: number; half: number }> = [];
  const wall = new WallPicture({
    group,
    // Cells 10 meters square.
    texelsPerMeter: 100,
    cellTexels: { width: 1000, height: 1000 },
    anisotropy: 1,
    renderOrder: -1,
    material: () => new THREE.MeshBasicMaterial(),
    onCell: (mesh, x, half) => cells.push({ mesh, x, half }),
    ...extra,
  });
  return { wall, group, cells };
}

function job(left: number, right: number, bottom: number, top: number): PaintJob & { done: ReturnType<typeof vi.fn> } {
  return { objects: [new THREE.Mesh()], left, right, bottom, top, done: vi.fn() };
}

describe('WallPicture', () => {
  it('makes a cell only where something is painted, and hangs it there', () => {
    const { wall, group, cells } = picture();
    expect(group.children).toHaveLength(0);
    wall.paint(job(12, 14, 3, 5));
    expect(cells).toHaveLength(1);
    expect(cells[0]).toMatchObject({ x: 15, half: 5 });
    expect(cells[0]!.mesh.position.toArray()).toEqual([15, 5, 0]);
    expect(group.children).toEqual([cells[0]!.mesh]);
    // More in the same cell: no new cell.
    wall.paint(job(16, 19, 6, 9));
    expect(cells).toHaveLength(1);
  });

  it('paints a frame into every cell it touches, but not one it only ends on', () => {
    const { wall, cells } = picture();
    // Across the line between two cells, and across the wall's origin.
    wall.paint(job(8, 12, -1, 1));
    expect(cells.map((cell) => cell.x).sort((a, b) => a - b)).toEqual([5, 5, 15, 15]);
    const edge = picture();
    edge.wall.paint(job(0, 10, 0, 10));
    expect(edge.cells).toHaveLength(1);
  });

  it('tiles its cells out from the origin it is given', () => {
    const { wall, cells } = picture({ origin: { x: -5, y: -5 } });
    wall.paint(job(-1, 1, -1, 1));
    expect(cells).toHaveLength(1);
    expect(cells[0]).toMatchObject({ x: 0, half: 5 });
  });

  it('paints what is waiting once into each cell, then lets the frames go', () => {
    const { wall } = picture();
    const { renderer, drawn } = fakeRenderer();
    const inOne = job(1, 2, 1, 2);
    const acrossTwo = job(8, 12, 1, 2);
    wall.paint(inOne);
    wall.paint(acrossTwo);
    expect(wall.waiting).toBe(true);
    expect(inOne.done).not.toHaveBeenCalled();
    wall.flush(renderer);
    expect(drawn.map((draw) => draw.objects).sort()).toEqual([1, 2]);
    expect(new Set(drawn.map((draw) => draw.target)).size).toBe(2);
    expect(inOne.done).toHaveBeenCalledTimes(1);
    expect(acrossTwo.done).toHaveBeenCalledTimes(1);
    expect(wall.waiting).toBe(false);
    // Nothing new: nothing drawn.
    wall.flush(renderer);
    expect(drawn).toHaveLength(2);
  });

  it('cuts cells wider than high when asked', () => {
    const { wall, cells } = picture({ cellTexels: { width: 1000, height: 500 }, origin: { x: 0, y: -2 } });
    // Three rows of cells 5 meters high, from 2 meters below the wall's origin.
    wall.paint(job(1, 2, -1, 9));
    expect(cells).toHaveLength(3);
    expect(cells.map((cell) => cell.mesh.position.y).sort((a, b) => a - b)).toEqual([0.5, 5.5, 10.5]);
  });

  it('lets go of frames never painted when it is disposed', () => {
    const { wall } = picture();
    const waiting = job(1, 2, 1, 2);
    wall.paint(waiting);
    wall.dispose();
    expect(waiting.done).toHaveBeenCalledTimes(1);
  });

  it('hangs a cell as the shape it is given, and shapes it again when asked', () => {
    const shapes: CellRect[] = [];
    const { wall, cells } = picture({
      shape: (cell) => {
        shapes.push(cell);
        return new THREE.BufferGeometry();
      },
    });
    wall.paint(job(12, 14, 3, 5));
    expect(shapes).toEqual([{ left: 10, bottom: 0, width: 10, height: 10 }]);
    // A shape of its own is in the wall's meters: the mesh stays at the wall's origin.
    expect(cells[0]!.mesh.position.toArray()).toEqual([0, 0, 0]);
    wall.reshape();
    expect(shapes).toHaveLength(2);
  });
});
