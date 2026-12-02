// A stretch of wall as pictures of itself (impostors): its frames and
// photos are painted, once each, into a few large textures, and each
// texture hangs as one mesh. A walk between galleries hangs its walls this
// way, so thousands of frames cost a few dozen draw calls instead of
// several each.
//
// The wall is cut into cells, each with its own texture, made when
// something is first painted into it. A frame is painted by drawing its
// own meshes (the ones it would hang as) straight on, unlit, into the cells
// it touches; nothing is painted before its photo is in, so a frame never
// shows empty.

import * as THREE from 'three';

/** Something to paint: its meshes, in the wall's meters, and the rectangle they cover. */
export interface PaintJob {
  objects: THREE.Object3D[];
  left: number;
  right: number;
  bottom: number;
  top: number;
  /** Called once it's on the wall (its meshes can be let go). */
  done: () => void;
}

/** A cell's place on the wall, in meters. */
export interface CellRect {
  left: number;
  bottom: number;
  width: number;
  height: number;
}

interface Cell extends CellRect {
  target: THREE.WebGLRenderTarget;
  mesh: THREE.Mesh;
  /** Jobs to paint into it. */
  waiting: PaintJob[];
}

export interface WallPictureOptions {
  /** The wall's own group: cells hang in it. */
  group: THREE.Group;
  /** How sharp the picture is, in texels per meter of wall. */
  texelsPerMeter: number;
  /** A cell's size in texels. */
  cellTexels: { width: number; height: number };
  /** Where one cell's bottom left corner is, in the wall's meters (the rest tile out from it); the wall's origin by default. */
  origin?: { x: number; y: number };
  /** Sharper filtering when seen at an angle, as far as the GPU goes. */
  anisotropy: number;
  /** Where cells hang in the wall's draw order. */
  renderOrder: number;
  /** The material a cell hangs with, showing `texture` (premultiplied; see `PREMULTIPLIED`). */
  material: (texture: THREE.Texture) => THREE.Material;
  /**
   * What a cell hangs as, in the wall's meters, showing the cell's texture
   * across `cell` (u and v from 0 to 1): by default the cell itself, flat
   * on the wall.
   */
  shape?: (cell: CellRect) => THREE.BufferGeometry;
  /** A cell was hung: `mesh`, its middle `x` meters along the wall and `half` its width. */
  onCell: (mesh: THREE.Mesh, x: number, half: number) => void;
}

/**
 * How a cell's material blends: its texture holds colors already
 * multiplied by their alpha (painted over clear), so that smaller sizes of
 * it (mipmaps) don't darken at the frames' edges.
 */
export const PREMULTIPLIED = {
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
} as const;

/** A flat cell is cut into strips about this wide (meters), so it bends with the hall. */
const STRIP_METERS = 1.5;

export class WallPicture {
  private readonly cells = new Map<string, Cell>();
  private readonly dirty = new Set<Cell>();
  private readonly painted: PaintJob[] = [];
  /** Painting draws a job's meshes straight on, unlit, into a cell. */
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(0, 1, 1, 0, 0.1, 100);
  /** A cell's size in meters. */
  private readonly cell: { width: number; height: number };
  private readonly origin: { x: number; y: number };

  constructor(private readonly options: WallPictureOptions) {
    this.cell = {
      width: options.cellTexels.width / options.texelsPerMeter,
      height: options.cellTexels.height / options.texelsPerMeter,
    };
    this.origin = options.origin ?? { x: 0, y: 0 };
    this.camera.position.z = 50;
    // The same lights as the walk's scene, turned off, so painting uses the
    // shaders the walk has already compiled.
    this.scene.add(new THREE.DirectionalLight(0xffffff, 0), new THREE.AmbientLight(0xffffff, 0));
  }

  /** Whether anything is queued to paint. */
  get waiting(): boolean {
    return this.dirty.size > 0;
  }

  /** Queue a job: it's painted into every cell it touches on the next `flush`. */
  paint(job: PaintJob): void {
    const { origin, cell: size } = this;
    // A hair inside its edges, so a job ending on a cell's edge doesn't make the next cell.
    const inset = 0.5 / this.options.texelsPerMeter;
    const columns = [Math.floor((job.left + inset - origin.x) / size.width), Math.floor((job.right - inset - origin.x) / size.width)] as const;
    const rows = [Math.floor((job.bottom + inset - origin.y) / size.height), Math.floor((job.top - inset - origin.y) / size.height)] as const;
    for (let column = columns[0]; column <= columns[1]; column += 1) {
      for (let row = rows[0]; row <= rows[1]; row += 1) {
        const cell = this.cellAt(column, row);
        cell.waiting.push(job);
        this.dirty.add(cell);
      }
    }
    this.painted.push(job);
  }

  /**
   * Paint everything queued, each job onto what's painted already. The
   * caller turns the renderer's clearing off first, and sets it back up for
   * its own drawing after.
   */
  flush(renderer: THREE.WebGLRenderer): void {
    if (this.dirty.size === 0) return;
    for (const cell of this.dirty) {
      for (const job of cell.waiting) this.scene.add(...job.objects);
      this.camera.left = cell.left;
      this.camera.right = cell.left + cell.width;
      this.camera.bottom = cell.bottom;
      this.camera.top = cell.bottom + cell.height;
      this.camera.updateProjectionMatrix();
      renderer.setRenderTarget(cell.target);
      renderer.render(this.scene, this.camera);
      for (const job of cell.waiting) this.scene.remove(...job.objects);
      cell.waiting.length = 0;
    }
    this.dirty.clear();
    for (const job of this.painted.splice(0)) job.done();
  }

  /** What its cells hang as has changed: shape them again. */
  reshape(): void {
    const { shape } = this.options;
    if (!shape) return;
    for (const cell of this.cells.values()) {
      cell.mesh.geometry.dispose();
      cell.mesh.geometry = shape(cell);
    }
  }

  dispose(): void {
    for (const job of this.painted.splice(0)) job.done();
    for (const cell of this.cells.values()) {
      cell.target.dispose();
      cell.mesh.geometry.dispose();
    }
    this.cells.clear();
    this.dirty.clear();
  }

  private cellAt(column: number, row: number): Cell {
    const key = `${column}:${row}`;
    let cell = this.cells.get(key);
    if (cell) return cell;
    const { options } = this;
    const { width, height } = this.cell;
    const rect: CellRect = { left: this.origin.x + column * width, bottom: this.origin.y + row * height, width, height };
    const target = new THREE.WebGLRenderTarget(options.cellTexels.width, options.cellTexels.height, {
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      anisotropy: options.anisotropy,
      // As the walk's own canvas takes its colors, so painting uses the same shaders.
      colorSpace: THREE.LinearSRGBColorSpace,
    });
    const geometry =
      options.shape?.(rect) ?? new THREE.PlaneGeometry(width, height, Math.max(1, Math.ceil(width / STRIP_METERS)), 1);
    const mesh = new THREE.Mesh(geometry, options.material(target.texture));
    // A shape of its own is in the wall's meters already.
    if (!options.shape) mesh.position.set(rect.left + width / 2, rect.bottom + height / 2, 0);
    mesh.renderOrder = options.renderOrder;
    // Bent on the GPU, so its bounds don't say where it shows.
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    options.group.add(mesh);
    cell = { ...rect, target, mesh, waiting: [] };
    this.cells.set(key, cell);
    options.onCell(mesh, rect.left + width / 2, width / 2);
    return cell;
  }
}
