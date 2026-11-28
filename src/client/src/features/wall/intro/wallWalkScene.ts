// The 3D walkthroughs' three.js scene: the walk-in intro and the walk
// between galleries.
//
// Each wall is a gallery's 2D view and the wall around it, built from the
// very sprites the 2D wall draws (same photos, crops, frames and shadows),
// hung huge on a lit wall under a faceted glass vault on a diamond lattice,
// with the sky beyond. The intro starts back from the wall looking up at
// the ceiling, tilts down and glides
// up to it. A switch starts exactly on the current 2D view, lifts it into
// 3D, steps back and walks along the wall, the old gallery hung on ahead,
// for as long as the new gallery takes to load; then a marble column goes
// up ahead, and the walk slows to a stop past it at the new gallery and
// walks up to it. Each ends with depth,
// light and the wall's 3D surface easing away, so the last frame is
// the flat 2D wall and the 2D wall takes over in a cut.
//
// To match the 2D wall pixel for pixel at both ends, walls paint like Pixi
// does: in the 2D wall's draw order (no depth testing), with colors passed
// through as they are (no color management, no tone mapping, so shadows
// blend the same), linear filtering without mipmaps, onto a transparent
// canvas over the wall's own CSS background.

import * as THREE from 'three';
import { frameDepth } from '../../layout/featuredFrames.js';
import {
  galleryFrameCanvas,
  gallerySliceCanvas,
  SHADOW_SLICE_BLUR_PX,
  SHADOW_SLICE_BORDER_PX,
  shadowSliceCanvas,
} from '../../../lib/frameCanvas.js';
import { coverCropFrame, type PixiSceneSprite } from '../pixiScene.js';
import {
  introPose,
  introSeconds,
  SwitchWalk,
  switchSideOffset,
  type SwitchDirection,
  type WalkPose,
} from './introPath.js';
import { SKY_FRAGMENT, SKY_VERTEX } from './introSky.js';
import type { IntroTuning } from './introTuning.js';
import type { IntroSprite } from './introSprites.js';
import type { PhotoLoadReply, PhotoLoadRequest } from './photoLoader.worker.js';

// Colors and textures are taken as they are, like Pixi takes them.
THREE.ColorManagement.enabled = false;

/** The 2D wall's shadow tint (see PixiWallSurface). */
const SHADOW_TINT = 0x1c2030;
const MAX_CONCURRENT_LOADS = 48;
/** At most this long (ms) between putting the photos waiting to load back in order of where the visitor looks. */
const RESORT_MS = 250;
/** Photos put on the wall per frame once the walk is going: uploading many at once stalls a frame. */
const UPLOADS_PER_FRAME = 16;
/** Direction toward the sun: high, from the upper left and in front, like the 2D wall's window light. */
const SUN_DIRECTION = new THREE.Vector3(-0.45, 0.8, 0.4).normalize();
/** The vault: flat glass planes (half a decagon) and diamond panes across each. */
const VAULT_FACETS = 5;
const DIAMONDS_PER_FACET = 1;
const BAR_RADIUS = 0.035;
/** How far the walls and vault run to either side, and down below the view, in meters. */
const WALL_HALF_WIDTH = 200;
const WALL_DEPTH_BELOW = 30;
/** The column between galleries along a wall, standing half in it. */
const COLUMN_RADIUS = 0.42;
/** Painted first: the sky, then the walls' surfaces, then everything on them; the column and vault glass last. */
const SKY_ORDER = -3e15;
const WALL_ORDER = -2e15;
const OVER_ORDER = 1e15;

/** What a walkthrough does: the intro, or a switch to a new gallery one way or another. */
export type WalkScript = { kind: 'intro' } | { kind: 'switch'; direction: SwitchDirection };

/** A gallery's view as the 2D wall draws it. */
export interface WalkWall {
  /** Its sprites around its view, in its world units relative to the view. */
  sprites: readonly IntroSprite[];
  zoom: number;
}

export interface WallWalkSceneOptions {
  container: HTMLElement;
  /** The gallery showing now: walked up to by the intro, walked away from by a switch. */
  from: WalkWall;
  viewport: { width: number; height: number };
  pixelRatio: number;
  /** The wall's own color (its CSS background color), for its 3D surface. */
  wallColor: string;
  tuning: IntroTuning;
  script: WalkScript;
  /**
   * How far into a switch the 2D wall has already stepped back (by zooming
   * out) when the 3D takes over, in seconds: read when the first frame is
   * drawn, so the 3D carries on from exactly there.
   */
  handoffSeconds?: () => number;
  /** The first frame is drawn (a switch's matches the 2D wall exactly): the 2D wall can hide. */
  onReady?: () => void;
  /** Lifted off the 2D wall: a switch can start loading the new gallery underneath. */
  onLifted?: () => void;
  /** The last, flat frame is on screen: the 2D wall can take over. */
  onDone: () => void;
  /** Only build it, to compile it ahead of time (see `prewarm`). */
  prewarm?: boolean;
}

/** How many pieces the hall's long surfaces (wall, vault, cornice) are cut into along it, so they can bend. */
const HALL_SEGMENTS = 240;

/**
 * The hall's bend: everything is moved toward the visitor by the square of
 * how far along the hall it is from them (`uBendX`), a curve of radius
 * 1 / (2 uBend) around where they stand. Shared by every bent material.
 */
const bend = { uBend: { value: 0 }, uBendX: { value: 0 } };

/** A material that bends with the hall (see `bend`), done as it's drawn. */
function bent<T extends THREE.Material>(material: T): T {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uBend'] = bend.uBend;
    shader.uniforms['uBendX'] = bend.uBendX;
    // Three's own vertex projection, bent in world space before the view.
    const project = THREE.ShaderChunk.project_vertex.replace(
      'mvPosition = modelViewMatrix * mvPosition;',
      `vec4 bentWorld = modelMatrix * mvPosition;
      float bentAlong = bentWorld.x - uBendX;
      bentWorld.z += uBend * bentAlong * bentAlong;
      mvPosition = viewMatrix * bentWorld;`,
    );
    shader.vertexShader = `uniform float uBend;\nuniform float uBendX;\n${shader.vertexShader}`.replace(
      '#include <project_vertex>',
      project,
    );
  };
  material.customProgramCacheKey = () => 'bent-hall';
  return material;
}

/** A photo to load: an image for it, and the sharper one to load after (if any). */
interface LoadJob {
  mesh: THREE.Mesh;
  src: string;
  then: string | null;
  /** Ahead of the rest whatever the visitor is looking at (the new gallery's view, which the walk waits for). */
  urgent: boolean;
}


let photoLoader: { worker: Worker; waiting: Map<number, (bitmap: ImageBitmap | null) => void>; next: number } | null | undefined;
/**
 * A photo's image, fetched and decoded on a worker (shared by every walk
 * on the page); in the page itself where there are no workers.
 */
async function decodedPhoto(src: string, signal: AbortSignal): Promise<ImageBitmap | null> {
  if (photoLoader === undefined) {
    photoLoader = null;
    if (typeof Worker !== 'undefined') {
      const worker = new Worker(new URL('./photoLoader.worker.ts', import.meta.url), { type: 'module' });
      const loader = { worker, waiting: new Map<number, (bitmap: ImageBitmap | null) => void>(), next: 0 };
      worker.addEventListener('message', (event: MessageEvent<PhotoLoadReply>) => {
        loader.waiting.get(event.data.id)?.(event.data.bitmap);
        loader.waiting.delete(event.data.id);
      });
      photoLoader = loader;
    }
  }
  if (!photoLoader) {
    const response = await fetch(src, { signal });
    if (!response.ok) return null;
    return createImageBitmap(await response.blob(), { imageOrientation: 'flipY' });
  }
  const loader = photoLoader;
  const id = (loader.next += 1);
  const request: PhotoLoadRequest = { id, src: new URL(src, window.location.href).href };
  return new Promise((resolve) => {
    loader.waiting.set(id, resolve);
    loader.worker.postMessage(request);
  });
}

/** Kept across walks on the page: the renderer, with its compiled shaders. */
const shared: { renderer?: THREE.WebGLRenderer; warmed?: boolean; warmScene?: WallWalkScene } = {};

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A wall's things that change as it lifts into 3D and settles flat again. */
interface WallParts {
  group: THREE.Group;
  surface: THREE.MeshLambertMaterial;
  mask: THREE.MeshBasicMaterial;
  raised: Array<{ object: THREE.Object3D; depth: number; scale: boolean }>;
  /** The lift `raised` was last set for, and how many of them were then hung. */
  raisedDepth: number | null;
  raisedDone: number;
  photos: THREE.Mesh[];
  /** Each hung sprite's things, with where it hangs along the wall (meters, from the wall's middle) and its half width. */
  tiles: Array<{ group: THREE.Group; x: number; half: number }>;
  /** What its frames are drawn with, so more can be hung as the walk goes on. */
  zoom: number;
  cornice: number;
  shadowCanvas: HTMLCanvasElement;
  shadowTexture: THREE.Texture;
  textureOf: (canvas: HTMLCanvasElement) => THREE.Texture;
}

/** How far along the hall (meters) one of a sprite's things hangs: its wall's place plus its own. */
function alongHall(object: THREE.Object3D): number {
  return object.parent!.parent!.position.x + object.position.x;
}

function setClipping(wall: WallParts, planes: THREE.Plane[]): void {
  for (const material of [wall.surface, wall.mask]) {
    material.clippingPlanes = planes;
    material.needsUpdate = true;
  }
}

/** Furthest down the hall (from facing the wall) the old gallery is hung for: beyond it, frames are too far to see. */
const MAX_SEEN_ANGLE = (80 * Math.PI) / 180;
/**
 * Frames further down the hall than this (from facing the wall) aren't
 * drawn: that far along, the wall is so foreshortened that thousands of
 * frames crowd into a sliver of the screen, and drawing them stalls the walk.
 */
const MAX_DRAWN_ANGLE = (80 * Math.PI) / 180;
/** How far past the edge of the view the old gallery is hung, in view widths. */
const SEEN_MARGIN_SCREENS = 0.5;

/** Seconds the column takes to fade in when it goes up. */
const COLUMN_FADE_SECONDS = 0.4;

/** The least space between the column's middle and the nearest frame, in meters (its base is about 0.5 across). */
const COLUMN_CLEARANCE = COLUMN_RADIUS + 0.35;

function nineSlice(width: number, height: number, border: number, borderUv: number): THREE.BufferGeometry {
  const b = Math.min(border, width / 2, height / 2);
  const xs = [-width / 2, -width / 2 + b, width / 2 - b, width / 2];
  const ys = [height / 2, height / 2 - b, -height / 2 + b, -height / 2];
  // Texture rows run top to bottom (flipY), so v = 1 is the canvas's top.
  const us = [0, borderUv, 1 - borderUv, 1];
  const vs = [1, 1 - borderUv, borderUv, 0];
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      positions.push(xs[column]!, ys[row]!, 0);
      uvs.push(us[column]!, vs[row]!);
    }
  }
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      const a = row * 4 + column;
      indices.push(a, a + 4, a + 5, a, a + 5, a + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}
function frameSides(width: number, height: number): THREE.BufferGeometry {
  const w = width / 2;
  const h = height / 2;
  const quads: Array<[number[], number[]]> = [
    [[-w, h, 1, w, h, 1, w, h, 0, -w, h, 0], [0, 1, 0]],
    [[w, -h, 1, -w, -h, 1, -w, -h, 0, w, -h, 0], [0, -1, 0]],
    [[w, h, 1, w, -h, 1, w, -h, 0, w, h, 0], [1, 0, 0]],
    [[-w, -h, 1, -w, h, 1, -w, h, 0, -w, -h, 0], [-1, 0, 0]],
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const [corners, normal] of quads) {
    const base = positions.length / 3;
    positions.push(...corners);
    for (let i = 0; i < 4; i += 1) normals.push(...normal);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  // The sides take the moulding's outer color: sample the texture's edge.
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(16 * 2).fill(0.002), 2));
  geometry.setIndex(indices);
  return geometry;
}
function canvasTexture(canvas: HTMLCanvasElement): THREE.Texture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

/** A marble column, standing on its base at the origin, as tall as the wall up to the cornice. */
function columnGeometry(height: number, below: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const shaft = new THREE.CylinderGeometry(COLUMN_RADIUS - 0.05, COLUMN_RADIUS - 0.01, height + below - 1.2, 32, 1, true);
  shaft.translate(0, (height - below) / 2 - 0.25, 0);
  parts.push(shaft);
  // A capital and abacus under the cornice.
  parts.push(new THREE.CylinderGeometry(COLUMN_RADIUS + 0.1, COLUMN_RADIUS - 0.04, 0.35, 32).translate(0, height - 0.95, 0));
  parts.push(new THREE.BoxGeometry(2 * COLUMN_RADIUS + 0.3, 0.4, 2 * COLUMN_RADIUS + 0.3).translate(0, height - 0.6, 0));
  const merged = new THREE.BufferGeometry();
  const positions: number[] = [];
  const normals: number[] = [];
  for (const part of parts) {
    const flat = part.index ? part.toNonIndexed() : part;
    positions.push(...(flat.getAttribute('position').array as Float32Array));
    normals.push(...(flat.getAttribute('normal').array as Float32Array));
    part.dispose();
    if (flat !== part) flat.dispose();
  }
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return merged;
}

export class WallWalkScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly sun: THREE.DirectionalLight;
  private readonly ambient: THREE.AmbientLight;
  private readonly sky: THREE.Mesh;
  private readonly skyMaterial: THREE.ShaderMaterial;
  /** Materials that blend from lit to the 2D wall's exact colors. */
  private readonly lit: THREE.MeshLambertMaterial[] = [];
  /** Things that fade in as the view lifts and out as it settles (the column between galleries). */
  private readonly fading: THREE.Material[] = [];
  private readonly walls: WallParts[] = [];
  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly bitmaps: ImageBitmap[] = [];
  private readonly metersPerPx: number;
  private readonly abort = new AbortController();
  /** A switch's walk along the wall, paced by how long the new gallery takes. */
  private readonly walk: SwitchWalk | null = null;
  /** A switch's direction along the wall: +1 right, -1 left. */
  private readonly sign: 1 | -1 = 1;
  /** The view's width at the wall, in meters. */
  private readonly viewWidth: number;
  /**
   * How far along the wall (meters) the old gallery is hung so far: it's
   * hung ahead of the visitor as they walk, and the column goes up here
   * once the new gallery is ready.
   */
  private frontier = 0;
  /** The old gallery's frames not hung yet, nearest first: hung once they're behind the frontier. */
  private pending: Array<{ sprite: IntroSprite; index: number; far: number }> = [];
  private destination: WallParts | null = null;
  /** The planes the old and new galleries' plaster stop at: moved to the column once it goes up. */
  private readonly sourcePlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
  private readonly destinationPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
  /** Where the new gallery was hung for before the column went up (meters along). */
  private provisionalColumn = 0;
  private columnUp = false;
  /** When the column went up (seconds in), so it fades in. */
  private columnAt: number | null = null;
  /** Photos waiting to load, most important first (thumbnails, then sharp sizes), and how many are loading. */
  private readonly loadQueue: LoadJob[] = [];
  private readonly sharpQueue: LoadJob[] = [];
  private loading = 0;
  /** Where the visitor was looking when the queue was last put in order, and when; null once more were queued. */
  private sortedFor: { queue: LoadJob[]; looking: number; at: number } | null = null;
  /** Decoded photos waiting their turn to go on the wall (a few a frame). */
  private readonly uploadTurns: Array<() => void> = [];
  private clipping: THREE.Plane[] = [];
  /**
   * Where the gallery being hung stops along the wall: at a column `at`
   * meters along, keeping the frames on the `keep` side of it (+1 beyond,
   * -1 before). Frames that would reach the column are left off, so none
   * is cut by it.
   */
  private edge: { at: number; keep: 1 | -1 } | null = null;
  private sourceClipping: THREE.Plane[] = [];
  private scriptSeconds = 0;
  private lastFrame: number | null = null;
  private lifted = false;
  private done = false;
  private disposed = false;

  constructor(private readonly options: WallWalkSceneOptions) {
    const { container, viewport, pixelRatio, tuning, script } = options;
    this.metersPerPx = tuning.endViewHeightMeters / viewport.height;
    this.viewWidth = viewport.width * this.metersPerPx;
    if (script.kind === 'switch') {
      this.walk = new SwitchWalk(script.direction, this.viewWidth, tuning);
      this.sign = script.direction === 'right' ? 1 : -1;
      // Ready straight away, the column would stand a screen and a half along.
      this.frontier = switchSideOffset(this.viewWidth, tuning) / 2;
    }

    // One renderer for every walk on the page: its compiled shaders are
    // kept, so a walk starts without compiling them again.
    this.renderer = shared.renderer ??= new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(viewport.width, viewport.height);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.localClippingEnabled = true;
    // Reading back every shader's log as it compiles stalls the walk; only
    // worth it while developing.
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    this.renderer.domElement.dataset['testid'] = 'wall-intro-canvas';
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(tuning.fovDegrees, viewport.width / viewport.height, 0.05, 500);
    this.camera.rotation.order = 'YXZ';
    this.sun = new THREE.DirectionalLight(0xffffff, 0);
    this.sun.position.copy(SUN_DIRECTION);
    this.ambient = new THREE.AmbientLight(0xffffff, 0);
    this.scene.add(this.sun, this.ambient);

    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      uniforms: { uSunDirection: { value: SUN_DIRECTION.clone() }, uTime: { value: 0 } },
      side: THREE.BackSide,
      depthWrite: false,
    });
    const skyGeometry = new THREE.SphereGeometry(300, 48, 24);
    this.sky = new THREE.Mesh(skyGeometry, this.skyMaterial);
    this.sky.renderOrder = SKY_ORDER;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);
    this.disposables.push(skyGeometry, this.skyMaterial);

    this.scene.add(this.buildVault());

    // The gallery showing now. A switch hangs it as far along the wall as
    // the walk has got, plus a screen and a half, as the walk goes on.
    let first: Promise<void>;
    if (this.walk) {
      const source = this.startWall(options.from, new THREE.Group());
      this.walls.push(source);
      this.pending = options.from.sprites
        .map((sprite, index) => {
          const outline = this.place(sprite.frame ?? sprite, sprite.zoom ?? options.from.zoom);
          return { sprite, index, far: this.sign * outline.x + outline.width / 2 };
        })
        .sort((a, b) => a.far - b.far);
      const hung = this.hangAhead();
      const view = this.inView(hung, 0);
      void this.loadPhotos(hung, false, 0, new Set(view));
      first = this.whenLoaded(view);
    } else {
      const wall = this.buildWall(options.from, new THREE.Group());
      this.walls.push(wall);
      void this.loadPhotos(wall.photos);
      first = this.whenLoaded(this.inView(wall.photos, 0));
    }

    this.applyPose(this.poseAt(0));
    if (options.prewarm) return;
    void first.then(() => this.start());
    window.setTimeout(() => this.start(), tuning.maxWaitSeconds * 1000);
  }

  /**
   * Build a walk's scene without showing it, compiling its shaders and the
   * so the first real walk on the page starts promptly.
   */
  static prewarm(options: Omit<WallWalkSceneOptions, 'container' | 'onDone'>): void {
    if (shared.warmed) return;
    shared.warmed = true;
    const scene = new WallWalkScene({ ...options, container: document.createElement('div'), onDone: () => undefined, prewarm: true });
    scene.scene.traverse((object) => {
      object.visible = true;
    });
    scene.addShaderVariants();
    scene.renderer.compile(scene.scene, scene.camera);
    // Clipped versions are only built when drawn (compile leaves clipping
    // out): one frame, never shown, builds them too.
    scene.renderer.render(scene.scene, scene.camera);
    // Kept (out of sight), so its compiled shaders stay in use for the next walk.
    shared.warmScene = scene;
  }

  /**
   * The versions of the scene's materials a walk draws later but a fresh
   * scene doesn't have yet: with a photo loaded into them, and cut off at
   * the column (the new gallery), each on a mesh of its own in the scene
   * so they're compiled with it. Kept with the warm scene, so their
   * shaders stay compiled (three.js drops a shader nothing uses).
   */
  private addShaderVariants(): void {
    const pixel = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    pixel.needsUpdate = true;
    const plane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
    const geometry = new THREE.PlaneGeometry(0.01, 0.01);
    const seen = new Set<string>();
    const variants: THREE.Mesh[] = [];
    this.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || Array.isArray(object.material)) return;
      const material = object.material as THREE.Material & { map?: THREE.Texture | null; emissiveMap?: THREE.Texture | null };
      if (!(material instanceof THREE.MeshLambertMaterial || material instanceof THREE.MeshBasicMaterial)) return;
      for (const withMap of material.map ? [true] : [false, true]) {
        for (const clipped of [false, true]) {
          const key = [material.type, withMap, clipped, material.transparent, material.side, material.depthTest, material.colorWrite].join('|');
          if (seen.has(key)) continue;
          seen.add(key);
          const variant = bent(material.clone()) as typeof material;
          if (withMap && !material.map) {
            variant.map = pixel;
            if ('emissiveMap' in variant) variant.emissiveMap = pixel;
          }
          variant.clippingPlanes = clipped ? [plane] : [];
          variants.push(new THREE.Mesh(geometry, variant));
        }
      }
    });
    for (const mesh of variants) {
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
  }

  /**
   * A switch's new gallery has laid out: hang it (out of sight) and load the
   * photos in its view while the walk goes on; then put up the column where
   * the old gallery is hung to, with the new one past it, and slow to a stop
   * there. Nothing is walked up to before its photos are in.
   */
  setDestination(wall: WalkWall): void {
    const { tuning } = this.options;
    if (!this.walk || this.destination || this.disposed) return;
    const { sign } = this;
    this.provisionalColumn = this.frontier;
    const group = new THREE.Group();
    group.position.x = sign * (this.frontier + this.columnToView);
    group.visible = false;
    this.clipping = [this.destinationPlane];
    this.edge = { at: sign * this.frontier, keep: sign };
    this.destination = this.buildWall(wall, group);
    this.clipping = [];
    this.edge = null;
    this.walls.push(this.destination);
    // The photos in its view first, ahead of everything (the walk waits for
    // them); the rest load as the visitor looks their way.
    const view = this.inView(this.destination.photos, group.position.x);
    const inView = new Set(view);
    void this.loadPhotos(view, true, group.position.x);
    void this.loadPhotos(this.destination.photos.filter((mesh) => !inView.has(mesh)), false, group.position.x);
    let up = false;
    const putUp = () => {
      if (up || this.disposed) return;
      up = true;
      this.putUpColumn();
    };
    void this.whenLoaded(view).then(putUp);
    window.setTimeout(putUp, tuning.maxWaitSeconds * 1000);
  }

  /** How far the new gallery's view is past the column (meters). */
  private get columnToView(): number {
    return switchSideOffset(this.viewWidth, this.options.tuning) / 2;
  }

  /** The column goes up where the old gallery is hung to; the new gallery moves in past it, and the walk slows to a stop there. */
  private putUpColumn(): void {
    const destination = this.destination!;
    const { sign } = this;
    const column = this.frontier;
    this.columnUp = true;
    this.addColumn(sign * column);
    this.columnAt = this.scriptSeconds;
    // The old gallery's plaster stops at the column; the new one's starts there.
    this.sourcePlane.normal.set(-sign, 0, 0);
    this.sourcePlane.constant = column;
    setClipping(this.walls[0]!, [this.sourcePlane]);
    this.destinationPlane.normal.set(sign, 0, 0);
    this.destinationPlane.constant = -column;
    destination.group.position.x += sign * (column - this.provisionalColumn);
    destination.group.visible = true;
    this.walk!.arrive(this.scriptSeconds, column + this.columnToView);
    this.applyPose(this.poseAt(this.scriptSeconds));
  }

  /** The photos (of a wall whose view's middle is `centerX` meters along) on screen at the start or end of the walk. */
  private inView(photos: readonly THREE.Mesh[], centerX: number): THREE.Mesh[] {
    const { viewport } = this.options;
    const halfWidth = (viewport.width * this.metersPerPx) / 2;
    const halfHeight = (viewport.height * this.metersPerPx) / 2;
    return photos.filter((mesh) => {
      const geometry = mesh.geometry as THREE.PlaneGeometry;
      const { width, height } = geometry.parameters;
      return (
        Math.abs(alongHall(mesh) - centerX) < halfWidth + width / 2 &&
        Math.abs(mesh.position.y) < halfHeight + height / 2
      );
    });
  }

  /**
   * How far along the wall (meters) the visitor can see `seconds` in, and
   * a little more: from where they stand, out to the edge of the view on
   * the side they're walking toward.
   */
  private seenAlong(seconds: number): number {
    const pose = this.walk!.pose(seconds);
    const halfWidth = Math.atan(Math.tan((this.options.tuning.fovDegrees * Math.PI) / 360) * this.camera.aspect);
    const toward = Math.min(MAX_SEEN_ANGLE, Math.max(0, -this.sign * pose.yaw) + halfWidth);
    return this.sign * pose.x + pose.z * Math.tan(toward) + SEEN_MARGIN_SCREENS * this.viewWidth;
  }

  /** Hang the old gallery's frames that are now behind the frontier, short of where a column could go. */
  private hangAhead(): THREE.Mesh[] {
    const source = this.walls[0]!;
    const hung: THREE.Mesh[] = [];
    while (this.pending.length > 0 && this.pending[0]!.far <= this.frontier - COLUMN_CLEARANCE) {
      const { sprite, index } = this.pending.shift()!;
      const mesh = this.hangSprite(source, sprite, index);
      if (mesh) hung.push(mesh);
    }
    return hung;
  }

  /** Cut to the end now (the visitor skipped). */
  finish(): void {
    if (this.done) return;
    this.done = true;
    this.renderer.setAnimationLoop(null);
    if (!this.lifted) {
      this.lifted = true;
      this.options.onLifted?.();
    }
    this.options.onDone();
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    // Photos still waiting their turn find the walk gone and let go.
    for (const turn of this.uploadTurns.splice(0)) turn();
    this.renderer.setAnimationLoop(null);
    for (const item of this.disposables) item.dispose();
    for (const bitmap of this.bitmaps) bitmap.close();
    // The renderer stays for the next walk.
    this.renderer.domElement.remove();
  }

  private get totalSeconds(): number {
    return this.walk ? this.walk.endsAt : introSeconds(this.options.tuning);
  }

  private poseAt(seconds: number): WalkPose {
    const { tuning } = this.options;
    if (this.walk) return this.walk.pose(seconds);
    const pose = introPose(seconds, tuning);
    return { x: 0, z: pose.distance, yaw: 0, pitch: pose.pitch, depth: pose.depth };
  }

  /** The 2D wall's rect (world units, relative to the view) in meters on a 3D wall. */
  private place(rect: Rect, zoom: number): { x: number; y: number; width: number; height: number } {
    const { viewport } = this.options;
    const m = this.metersPerPx;
    return {
      x: ((rect.x + rect.width / 2) * zoom - viewport.width / 2) * m,
      y: -((rect.y + rect.height / 2) * zoom - viewport.height / 2) * m,
      width: rect.width * zoom * m,
      height: rect.height * zoom * m,
    };
  }

  private litMaterial(map: THREE.Texture | null, extra: THREE.MeshLambertMaterialParameters = {}): THREE.MeshLambertMaterial {
    const material = bent(new THREE.MeshLambertMaterial({
      ...(map ? { map, emissiveMap: map } : {}),
      color: 0xffffff,
      emissive: 0xffffff,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      clippingPlanes: this.clipping,
      ...extra,
    }));
    this.lit.push(material);
    this.disposables.push(material);
    return material;
  }

  /** The marble column between two galleries along the wall, standing half in it. */
  private addColumn(x: number): void {
    const { tuning } = this.options;
    const geometry = columnGeometry(tuning.wallAboveEyeMeters, WALL_DEPTH_BELOW);
    const material = bent(new THREE.MeshLambertMaterial({ color: 0xeeebe5, transparent: true, opacity: 0 }));
    const column = new THREE.Mesh(geometry, material);
    column.frustumCulled = false;
    column.position.set(x, 0, 0);
    column.renderOrder = OVER_ORDER;
    this.scene.add(column);
    this.fading.push(material);
    this.disposables.push(geometry, material);
  }

  private buildVault(): THREE.Group {
    const { tuning } = this.options;
    const radius = tuning.vaultRadiusMeters;
    const length = 2 * WALL_HALF_WIDTH;
    const group = new THREE.Group();
    const iron = bent(new THREE.MeshLambertMaterial({ color: 0x2a2e33 }));
    const glass = bent(new THREE.MeshPhysicalMaterial({
      color: 0xe6f3ff,
      roughness: 0.04,
      metalness: 0,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    }));
    const stone = bent(new THREE.MeshLambertMaterial({ color: 0xd9cfbd }));
    this.disposables.push(iron, glass, stone);

    // Built along z, as in the hall, then turned to run along the wall.
    const vault = new THREE.CylinderGeometry(radius, radius, length, VAULT_FACETS, HALL_SEGMENTS, true, -Math.PI / 2, Math.PI)
      .rotateX(-Math.PI / 2)
      .toNonIndexed();
    vault.computeVertexNormals();
    const vaultMesh = new THREE.Mesh(vault, glass);
    // Over everything else, so the lattice and the sky show through it.
    vaultMesh.renderOrder = OVER_ORDER;
    group.add(vaultMesh);
    this.disposables.push(vault);

    const inner = radius - BAR_RADIUS * 1.5;
    const corners = Array.from({ length: VAULT_FACETS + 1 }, (_, index) => {
      const angle = Math.PI - (index * Math.PI) / VAULT_FACETS;
      return { x: inner * Math.cos(angle), y: inner * Math.sin(angle) };
    });
    const facetWidth = Math.hypot(corners[1]!.x - corners[0]!.x, corners[1]!.y - corners[0]!.y);
    const pitch = facetWidth / DIAMONDS_PER_FACET;
    const lines = Math.round(length / pitch);
    const at = (facet: number, across: number, z: number) => {
      const from = corners[facet]!;
      const to = corners[facet + 1]!;
      const share = across / facetWidth;
      return new THREE.Vector3(from.x + (to.x - from.x) * share, from.y + (to.y - from.y) * share, z);
    };
    const bars: Array<[THREE.Vector3, THREE.Vector3]> = [];
    for (let facet = 0; facet < VAULT_FACETS; facet += 1) {
      for (let line = 0; line <= lines; line += 1) {
        const z = -length / 2 + line * pitch;
        bars.push([at(facet, 0, z), at(facet, facetWidth, z - facetWidth)]);
        bars.push([at(facet, 0, z), at(facet, facetWidth, z + facetWidth)]);
      }
    }
    const barShape = new THREE.CylinderGeometry(BAR_RADIUS, BAR_RADIUS, 1, 6, 1);
    const lattice = new THREE.InstancedMesh(barShape, iron, bars.length);
    const up = new THREE.Vector3(0, 1, 0);
    bars.forEach(([from, to], index) => {
      const direction = to.clone().sub(from);
      lattice.setMatrixAt(
        index,
        new THREE.Matrix4().compose(
          from.clone().add(to).multiplyScalar(0.5),
          new THREE.Quaternion().setFromUnitVectors(up, direction.clone().normalize()),
          new THREE.Vector3(1, direction.length(), 1),
        ),
      );
    });
    group.add(lattice);
    this.disposables.push(barShape, lattice);
    for (let index = 1; index < VAULT_FACETS; index += 1) {
      const corner = corners[index]!;
      const fold = new THREE.CylinderGeometry(BAR_RADIUS * 1.6, BAR_RADIUS * 1.6, length, 6, HALL_SEGMENTS)
        .rotateX(Math.PI / 2)
        .translate(corner.x, corner.y, 0);
      group.add(new THREE.Mesh(fold, iron));
      this.disposables.push(fold);
    }
    // The cornice along the wall's top, where the vault springs (+x here
    // becomes the wall's side once turned).
    const cornice = new THREE.BoxGeometry(0.7, 0.45, length, 1, 1, HALL_SEGMENTS).translate(radius - 0.15, -0.22, 0);
    group.add(new THREE.Mesh(cornice, stone));
    this.disposables.push(cornice);

    // Turned to run along the wall, springing from its top and arching
    // toward (and over) the visitor.
    group.rotation.y = Math.PI / 2;
    group.position.set(0, tuning.wallAboveEyeMeters, radius);
    // Bent on the GPU, so its bounds don't say where it shows.
    group.traverse((object) => {
      object.frustumCulled = false;
    });
    return group;
  }

  /** Hang a gallery's view on a wall in `group`: its surface, shadows, frames and photos. */
  private buildWall(wall: WalkWall, group: THREE.Group): WallParts {
    const parts = this.startWall(wall, group);
    wall.sprites.forEach((sprite, index) => this.hangSprite(parts, sprite, index));
    return parts;
  }

  /** A gallery's wall in `group`, its surface up but nothing hung on it yet. */
  private startWall(wall: WalkWall, group: THREE.Group): WallParts {
    const { tuning } = this.options;
    const parts = { group, raised: [], raisedDepth: null, raisedDone: 0, photos: [], tiles: [], zoom: wall.zoom } as unknown as WallParts;
    this.scene.add(group);

    // The wall's lit surface up to the cornice; it fades away as the view
    // settles flat, so the 2D wall's own CSS background shows at both ends.
    parts.surface = this.litMaterial(null, { color: this.options.wallColor, emissive: this.options.wallColor, opacity: 0 });
    const top = tuning.wallAboveEyeMeters;
    const surfaceGeometry = new THREE.PlaneGeometry(2 * WALL_HALF_WIDTH, top + WALL_DEPTH_BELOW, HALL_SEGMENTS, 1);
    const surface = new THREE.Mesh(surfaceGeometry, parts.surface);
    surface.frustumCulled = false;
    surface.position.set(0, (top - WALL_DEPTH_BELOW) / 2, 0);
    surface.renderOrder = WALL_ORDER;
    group.add(surface);
    // The wall hides the sky behind it even when its surface has faded (so
    // the CSS background shows there, not sky): an invisible stand-in fills
    // the depth buffer before the sky is drawn.
    const maskMaterial = bent(new THREE.MeshBasicMaterial({ colorWrite: false, clippingPlanes: this.clipping }));
    const mask = new THREE.Mesh(surfaceGeometry, maskMaterial);
    mask.frustumCulled = false;
    mask.position.copy(surface.position);
    mask.renderOrder = SKY_ORDER - 1;
    group.add(mask);
    parts.mask = maskMaterial;
    this.disposables.push(surfaceGeometry, maskMaterial);

    parts.cornice = top - 0.3;
    parts.shadowCanvas = shadowSliceCanvas();
    parts.shadowTexture = canvasTexture(parts.shadowCanvas);
    this.disposables.push(parts.shadowTexture);
    const sliceTextures = new Map<HTMLCanvasElement, THREE.Texture>();
    parts.textureOf = (canvas: HTMLCanvasElement) => {
      let texture = sliceTextures.get(canvas);
      if (!texture) {
        texture = canvasTexture(canvas);
        sliceTextures.set(canvas, texture);
        this.disposables.push(texture);
      }
      return texture;
    };
    return parts;
  }

  /** Hang one of the 2D wall's sprites (its shadows, frame and photo) on a wall; its photo loads later. */
  private hangSprite(parts: WallParts, sprite: IntroSprite, index: number): THREE.Mesh | null {
    const { tuning } = this.options;
    const { shadowCanvas, shadowTexture, textureOf } = parts;
    // Away from the views it starts and ends on, a walk hangs the wall's
    // frames larger (see `introSprites`).
    const zoom = sprite.zoom ?? parts.zoom;
    // Its things go together, so frames out of sight can be skipped as one
    // (three.js can't cull them itself: the hall's bend moves them).
    const tile = new THREE.Group();
    tile.matrixAutoUpdate = false;
    // Nothing of it shows until its photo has loaded.
    const hidden: THREE.Object3D[] = [];
    const hide = (into: THREE.Group, object: THREE.Object3D) => {
      object.visible = false;
      object.frustumCulled = false;
      // Placed once; only the lift moves it (see applyPose).
      object.matrixAutoUpdate = false;
      object.updateMatrix();
      hidden.push(object);
      into.add(object);
    };
    // Nothing hangs above the cornice.
    const outline = this.place(sprite.frame ?? sprite, zoom);
    if (outline.y + outline.height / 2 > parts.cornice) return null;
    // Nothing reaches the column: the gallery ends short of it, as a
    // gallery wall would against a pillar, instead of being cut off.
    if (this.edge) {
      const x = parts.group.position.x + outline.x;
      const near = this.edge.keep === 1 ? x - outline.width / 2 : x + outline.width / 2;
      if (this.edge.keep * (near - this.edge.at) < COLUMN_CLEARANCE) return null;
    }
    parts.group.add(tile);
    parts.tiles.push({ group: tile, x: outline.x, half: outline.width / 2 });
    // The 2D wall's draw order: each tile's shadows, then its frame, then its photo.
    const zIndex = sprite.zOrder ?? index;
    // Larger frames away from the views are seen from further off: no
    // shadows, which halves what's drawn for them.
    for (const [layerIndex, layer] of (sprite.zoom ? [] : (sprite.shadows ?? [])).entries()) {
      const scale = layer.blur / SHADOW_SLICE_BLUR_PX;
      const rect = this.place(
        { x: layer.x - layer.blur, y: layer.y - layer.blur, width: layer.width + 2 * layer.blur, height: layer.height + 2 * layer.blur },
        zoom,
      );
      const border = SHADOW_SLICE_BORDER_PX * scale * zoom * this.metersPerPx;
      const geometry = nineSlice(rect.width, rect.height, border, SHADOW_SLICE_BORDER_PX / shadowCanvas.width);
      const material = bent(new THREE.MeshBasicMaterial({
        map: shadowTexture,
        color: SHADOW_TINT,
        transparent: true,
        opacity: layer.alpha,
        depthTest: false,
        depthWrite: false,
        clippingPlanes: this.clipping,
      }));
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(rect.x, rect.y, 0);
      mesh.renderOrder = zIndex - 0.9 + layerIndex * 0.1;
      hide(tile, mesh);
      this.disposables.push(geometry, material);
    }

    const frame = sprite.frame;
    const depth = frame ? frameDepth(frame.style) * tuning.frameDepthMeters : 0;
    if (frame) {
      const rect = this.place(frame, zoom);
      let face: THREE.BufferGeometry;
      let texture: THREE.Texture;
      if (frame.kind === 'hero') {
        const photo = { x: sprite.x - frame.x, y: sprite.y - frame.y, width: sprite.width, height: sprite.height };
        texture = textureOf(galleryFrameCanvas(frame.style, frame.mat, frame.width, frame.height, frame.moulding, photo, 2400));
        face = new THREE.PlaneGeometry(rect.width, rect.height);
      } else {
        const slice = gallerySliceCanvas(frame.style, frame.mat);
        texture = textureOf(slice.canvas);
        const border = slice.border * (frame.moulding / slice.moulding) * zoom * this.metersPerPx;
        face = nineSlice(rect.width, rect.height, border, slice.border / slice.canvas.width);
      }
      // Larger frames away from the views are seen from further off: no sides.
      if (!sprite.zoom) {
        const sides = frameSides(rect.width, rect.height);
        const sideMesh = new THREE.Mesh(sides, this.litMaterial(texture));
        sideMesh.position.set(rect.x, rect.y, 0);
        sideMesh.renderOrder = zIndex - 0.6;
        hide(tile, sideMesh);
        parts.raised.push({ object: sideMesh, depth, scale: true });
        this.disposables.push(sides);
      }
      const faceMesh = new THREE.Mesh(face, this.litMaterial(texture));
      faceMesh.position.set(rect.x, rect.y, 0);
      faceMesh.renderOrder = zIndex - 0.5;
      hide(tile, faceMesh);
      parts.raised.push({ object: faceMesh, depth, scale: false });
      this.disposables.push(face);
    }

    const rect = this.place(sprite, zoom);
    const geometry = new THREE.PlaneGeometry(rect.width, rect.height);
    // Nothing shows until the photo loads, as on the 2D wall.
    const material = this.litMaterial(null, { opacity: 0 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(rect.x, rect.y, 0);
    mesh.renderOrder = zIndex;
    mesh.userData['sprite'] = sprite;
    hide(tile, mesh);
    parts.raised.push({ object: mesh, depth: depth * 0.6, scale: false });
    parts.photos.push(mesh);
    this.disposables.push(geometry);
    mesh.userData['hidden'] = hidden;
    return mesh;
  }

  /**
   * Load photos, nearest the middle of the view they're seen from (`centerX`
   * meters along: where the visitor is, by default) first, a few at a time;
   * `first` puts them ahead of any still waiting; the rest load nearest
   * where the visitor is looking first (see `nextJob`). Like the 2D wall, each
   * shows its thumbnail first and its sharp size once that's in, except
   * those in `sharpNow` (on screen as the 3D takes over from the 2D wall,
   * which already shows them sharp). Resolves once each shows something.
   */
  private loadPhotos(
    meshes: readonly THREE.Mesh[],
    first = false,
    centerX = this.camera.position.x,
    sharpNow: ReadonlySet<THREE.Mesh> = new Set(),
  ): Promise<void> {
    if (this.options.prewarm) return Promise.resolve();
    const away = (mesh: THREE.Mesh) => Math.hypot(alongHall(mesh) - centerX, mesh.position.y);
    const sorted = meshes.slice().sort((a, b) => away(a) - away(b));
    const jobs = sorted.map((mesh): LoadJob => {
      mesh.userData['done'] = new Promise<void>((resolve) => {
        mesh.userData['loaded'] = resolve;
      });
      const sprite = mesh.userData['sprite'] as IntroSprite;
      const sharp = sprite.src;
      // What the 2D wall shows zoomed out, already in the browser's cache.
      const preview = sprite.preview;
      return sharpNow.has(mesh) || preview === sharp
        ? { mesh, src: sharp, then: null, urgent: first }
        : { mesh, src: preview, then: sharp, urgent: first };
    });
    this.loadQueue.push(...jobs);
    this.sortedFor = null;
    this.pumpLoads();
    return this.whenLoaded(sorted);
  }

  /** Once these photos (already queued) each show something, or failed to. */
  private whenLoaded(meshes: readonly THREE.Mesh[]): Promise<void> {
    return Promise.all(meshes.map((mesh) => mesh.userData['done'] as Promise<void> | undefined)).then(() => undefined);
  }

  /** Loads a few at a time: thumbnails first, then the sharp sizes. */
  private pumpLoads(): void {
    while (this.loading < MAX_CONCURRENT_LOADS && !this.disposed) {
      const job = this.nextJob();
      if (!job) return;
      this.loading += 1;
      void this.loadPhoto(job.mesh, job.src)
        .catch(() => false)
        .then((shown) => {
          this.loading -= 1;
          if (!shown && job.then) {
            // No thumbnail: wait for the sharp size instead.
            this.loadQueue.unshift({ mesh: job.mesh, src: job.then, then: null, urgent: job.urgent });
          } else {
            (job.mesh.userData['loaded'] as (() => void) | undefined)?.();
            if (job.then) this.sharpQueue.push({ mesh: job.mesh, src: job.then, then: null, urgent: false });
          }
          this.pumpLoads();
        });
    }
  }

  /**
   * The next photo to load: an urgent one, in the order they came; else
   * the one nearest where the visitor is looking along the wall, so the
   * wall they walk into fills first rather than the one they passed.
   * Sharp sizes wait until every photo shows something.
   */
  private nextJob(): LoadJob | undefined {
    const queue = this.loadQueue.length > 0 ? this.loadQueue : this.sharpQueue;
    if (queue.length === 0) return undefined;
    const { position, rotation } = this.camera;
    const looking = position.x - position.z * Math.tan(rotation.y);
    const now = performance.now();
    const sorted = this.sortedFor;
    // Put in order again when more were queued, or the view has moved on.
    if (!sorted || sorted.queue !== queue || Math.abs(looking - sorted.looking) > this.viewWidth / 4 || now - sorted.at > RESORT_MS) {
      const away = new Map(queue.map((job) => [job, Math.hypot(alongHall(job.mesh) - looking, job.mesh.position.y)]));
      queue.sort((a, b) => Number(b.urgent) - Number(a.urgent) || away.get(a)! - away.get(b)!);
      this.sortedFor = { queue, looking, at: now };
    }
    return queue.shift();
  }

  /** Load one image onto a photo (replacing what it showed). True once it shows. */
  private async loadPhoto(mesh: THREE.Mesh, src: string): Promise<boolean> {
    const sprite = mesh.userData['sprite'] as PixiSceneSprite;
    const bitmap = await decodedPhoto(src, this.abort.signal);
    if (!bitmap) return false;
    // Once walking, a few a frame (see tick); before, straight on.
    if (this.lastFrame !== null && !this.done) await new Promise<void>((resolve) => this.uploadTurns.push(resolve));
    if (this.disposed) {
      bitmap.close();
      return false;
    }
    this.bitmaps.push(bitmap);
    // The same crop the 2D wall takes: object-fit cover, centered.
    const crop = coverCropFrame({ width: bitmap.width, height: bitmap.height }, { width: sprite.width, height: sprite.height });
    const texture = new THREE.Texture(bitmap);
    texture.flipY = false;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.repeat.set(crop.width / bitmap.width, crop.height / bitmap.height);
    texture.offset.set(crop.x / bitmap.width, 1 - (crop.y + crop.height) / bitmap.height);
    texture.needsUpdate = true;
    this.disposables.push(texture);
    const material = mesh.material as THREE.MeshLambertMaterial;
    material.map?.dispose();
    material.map = texture;
    material.emissiveMap = texture;
    material.opacity = 1;
    material.needsUpdate = true;
    // Its frame and shadows show with it: no empty frames.
    for (const object of (mesh.userData['hidden'] as THREE.Object3D[] | undefined) ?? []) object.visible = true;
    return true;
  }

  private start(): void {
    if (this.lastFrame !== null || this.done || this.disposed) return;
    this.lastFrame = performance.now();
    // A switch carries on from as far as the 2D wall has stepped back.
    if (this.walk) {
      this.scriptSeconds = Math.min(this.options.handoffSeconds?.() ?? 0, this.options.tuning.switchFlatLeadSeconds);
      this.walk.liftFrom(this.scriptSeconds);
      this.applyPose(this.poseAt(this.scriptSeconds));
    }
    this.renderer.render(this.scene, this.camera);
    this.options.onReady?.();
    this.renderer.setAnimationLoop(this.tick);
  }

  private readonly tick = (): void => {
    if (this.lastFrame === null || this.done) return;
    const now = performance.now();
    // Capped, so a stall (a busy main thread while the new gallery lays
    // out) slows the walk rather than jumping it.
    const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const { script, tuning } = this.options;
    const seconds = this.scriptSeconds + dt;
    this.scriptSeconds = seconds;
    for (let turn = 0; turn < UPLOADS_PER_FRAME && this.uploadTurns.length > 0; turn += 1) this.uploadTurns.shift()!();
    // Until the new gallery is there, the old one goes on ahead of the
    // walk, past as far down the hall as the visitor can see.
    if (this.walk && !this.columnUp) {
      this.frontier = Math.max(this.frontier, this.seenAlong(seconds));
      const hung = this.hangAhead();
      if (hung.length > 0) {
        this.applyPose(this.poseAt(seconds));
        void this.loadPhotos(hung);
      }
    }
    if (this.walk && !this.lifted && seconds >= this.walk.liftedAt) {
      this.lifted = true;
      this.options.onLifted?.();
    }
    if (seconds >= this.totalSeconds) {
      this.applyPose(this.poseAt(this.totalSeconds));
      this.renderer.render(this.scene, this.camera);
      this.finish();
      return;
    }
    this.applyPose(this.poseAt(seconds));
    this.renderer.render(this.scene, this.camera);
  };

  /**
   * On a switch, only frames within sight along the hall are drawn: as far
   * as the visitor can see either way (as `seenAlong` reckons the way they
   * walk), and a little more.
   */
  private cullOutOfSight(pose: WalkPose): void {
    if (!this.walk) return;
    const halfWidth = Math.atan(Math.tan((this.options.tuning.fovDegrees * Math.PI) / 360) * this.camera.aspect);
    const reach = (angle: number) =>
      pose.z * Math.tan(Math.min(MAX_DRAWN_ANGLE, Math.max(0, angle) + halfWidth)) + (SEEN_MARGIN_SCREENS + 1) * this.viewWidth;
    const ahead = reach(-this.sign * pose.yaw);
    const behind = reach(this.sign * pose.yaw);
    const low = pose.x - (this.sign > 0 ? behind : ahead);
    const high = pose.x + (this.sign > 0 ? ahead : behind);
    for (const wall of this.walls) {
      const offset = wall.group.position.x;
      for (const tile of wall.tiles) {
        const x = offset + tile.x;
        tile.group.visible = x + tile.half >= low && x - tile.half <= high;
      }
    }
  }

  private applyPose(pose: WalkPose): void {
    const { tuning } = this.options;
    this.camera.position.set(pose.x, 0, pose.z);
    this.camera.rotation.set(pose.pitch, pose.yaw, 0);
    // The hall curves round toward the visitor the further along it is, so
    // it never seems to end; flat where they stand, and flat at both ends.
    bend.uBend.value = pose.depth / (2 * this.options.tuning.hallCurveRadiusMeters);
    bend.uBendX.value = pose.x;
    this.sky.position.copy(this.camera.position);
    this.skyMaterial.uniforms['uTime']!.value = this.scriptSeconds;
    this.cullOutOfSight(pose);
    // Frames stand off the wall, then settle flat onto it.
    for (const wall of this.walls) {
      // Only when the lift changes, or for frames hung since.
      const from = wall.raisedDepth === pose.depth ? wall.raisedDone : 0;
      for (let index = from; index < wall.raised.length; index += 1) {
        const { object, depth, scale } = wall.raised[index]!;
        if (scale) object.scale.z = Math.max(1e-4, depth * pose.depth);
        else object.position.z = depth * pose.depth;
        object.updateMatrix();
      }
      wall.raisedDepth = pose.depth;
      wall.raisedDone = wall.raised.length;
      wall.surface.opacity = pose.depth;
    }
    // 3D light while walking; flat, exactly the 2D wall's colors. Balanced
    // so a surface facing the visitor keeps its 2D brightness (ambient plus
    // the sun's share on it make 1), while sides and the ceiling's steel
    // shade; three divides diffuse light by π.
    const light = tuning.lightStrength * pose.depth;
    this.sun.intensity = light * Math.PI * 1.2;
    this.ambient.intensity = light * Math.PI * (1 - 1.2 * SUN_DIRECTION.z);
    for (const material of this.lit) material.emissiveIntensity = 1 - light;
    // The column fades in when it goes up, and out as the view flattens.
    const columnIn = this.columnAt === null ? 1 : Math.min(1, (this.scriptSeconds - this.columnAt) / COLUMN_FADE_SECONDS);
    for (const material of this.fading) material.opacity = pose.depth * columnIn;
  }
}
