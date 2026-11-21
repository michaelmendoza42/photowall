// The photo hall's three.js scene: a looping gallery with framed photos on
// both walls, a faceted glass vault on a diamond lattice of iron bars, a
// blue sky with drifting
// clouds, and a sun whose light comes through the glass so the ribs throw
// a grid of shadows over the floor and the sunlit wall.
//
// A straight hall loops with a twin of itself, a lap ahead or behind,
// placed past whichever end the walker is nearer, so the join never shows.
// A ring hall is built bent onto its circle (see hallShape.ts) and simply
// closes on itself.

import * as THREE from 'three';
import { PointerLockControls } from 'three/examples/jsm/controls/PointerLockControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { FrameMat, FrameStyle } from '../../../../shared/api/curation.js';
import { mediaResourcePath, mediaVersion } from '../../../../shared/api/media.js';
import type { PhotoQueryRecord } from '../../../../shared/api/photos.js';
import {
  COLUMN_RADIUS,
  HALL_MOSAIC_BOTTOM,
  HALL_MOSAIC_HEIGHT,
  HALL_VAULT_RADIUS,
  HALL_WALL_HEIGHT,
  HALL_WIDTH,
  hallFrameGeometry,
  repeatHallLayout,
  type HallLayout,
  type HallTile,
} from './hallLayout.js';
import {
  EYE_HEIGHT,
  NO_WALK_INPUT,
  RAIL_X,
  dollyWalker,
  hallColumnCenters,
  startingWalker,
  stepWalker,
  type WalkInput,
  type Walker,
} from './hallMotion.js';
import { planHallTextures, type HallTier } from './hallTextures.js';
import { easeDolly, pinchDolly, radiansPerPixel, touchLook } from './hallTouch.js';
import {
  bendAngle,
  bendGeometry,
  bendPoint,
  bentMatrix,
  ringRadius,
  ringRepeats,
  type HallShape,
} from './hallShape.js';
import { frameDepth, resolvePhotoFrame } from '../layout/featuredFrames.js';
import { gallerySliceCanvas } from '../../lib/frameCanvas.js';

/**
 * Direction toward the sun: high, from the left wall's side and behind.
 * It clears the tall left wall to light the upper right wall, where the
 * vault's bars throw crisp shadows, and still reaches part of the floor.
 */
const SUN_DIRECTION = new THREE.Vector3(-0.26, 0.88, 0.38).normalize();
/** Shadows are full strength above the photos and fade across them. */
const SHADOW_FADE_HEIGHT = HALL_MOSAIC_BOTTOM + HALL_MOSAIC_HEIGHT;
/** How much of a shadow still shows on the photos and their frames. */
const PHOTO_SHADOW_STRENGTH = 0.15;
/** Flat glass planes the vault is made of: half a decagon. */
const VAULT_FACETS = 5;
/** Iron bars sit just under the glass. */
const BAR_RADIUS = 0.035;
/** Diamond panes across each facet (each diamond is square, set at 45°). */
const DIAMONDS_PER_FACET = 1;
/** How far a plain frame stands off the wall; deeper styles scale this. */
const FRAME_DEPTH_M = 0.035;
/** The photo sits just proud of its frame's face. */
const PHOTO_LIFT_M = 0.003;
const MAX_CONCURRENT_LOADS = 6;
const PLAN_INTERVAL_MS = 250;
const STATS_INTERVAL_MS = 200;
/** Long pieces are cut into segments this long, so a ring bends them smoothly. */
const BEND_SEGMENT_M = 2;
/** Past this distance the fog hides everything, so the twin only shows within it. */
const FOG_FAR = 260;
/** Nothing past the fog is drawn; the sky dome sits just inside that. */
const DRAW_DISTANCE = FOG_FAR + 30;
const SKY_RADIUS = FOG_FAR + 10;
/**
 * Frames are merged a few bays at a time, so the chunks out of view or
 * past the fog aren't drawn.
 */
const FRAME_CHUNK_M = 38;
const MAX_FRAME_SECONDS = 0.1;

export interface HallStats {
  x: number;
  z: number;
  yaw: number;
  loadedTextures: number;
}

export interface HallSceneOptions {
  container: HTMLElement;
  layout: HallLayout;
  /** Straight, or bent into a ring. */
  shape: HallShape;
  photos: ReadonlyMap<string, PhotoQueryRecord>;
  /**
   * A touch screen: walking starts without capturing the pointer, drag
   * looks and pinch glides. Phones also get lighter shadows and resolution.
   */
  touch: boolean;
  /** Walking started or stopped (the mouse captured or released on desktop). */
  onLockChange: (locked: boolean) => void;
  onStats?: (stats: HallStats) => void;
}

interface LoadedTexture {
  tier: HallTier;
  texture: THREE.Texture;
  material: THREE.MeshStandardMaterial;
}

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDirection;
  void main() {
    vDirection = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 uSunDirection;
  uniform float uTime;
  varying vec3 vDirection;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float value = 0.0;
    float amplitude = 0.5;
    for (int i = 0; i < 6; i++) {
      value += amplitude * noise(p);
      p = p * 2.03 + vec2(1.7, 9.2);
      amplitude *= 0.5;
    }
    return value;
  }

  void main() {
    vec3 d = normalize(vDirection);
    float up = max(d.y, 0.0);
    vec3 color = mix(vec3(0.55, 0.74, 0.93), vec3(0.09, 0.3, 0.72), pow(up, 0.5));
    float toSun = max(dot(d, uSunDirection), 0.0);
    color += vec3(1.0, 0.94, 0.82) * (pow(toSun, 900.0) * 12.0 + pow(toSun, 10.0) * 0.22);
    if (d.y > 0.0) {
      vec2 uv = d.xz / (d.y + 0.12) * 1.3 + vec2(uTime * 0.006, uTime * 0.0025);
      float cover = smoothstep(0.55, 0.8, fbm(uv));
      float shade = fbm(uv * 2.1 + 4.3);
      vec3 cloud = mix(vec3(0.78, 0.83, 0.9), vec3(1.05), shade);
      cover *= smoothstep(0.0, 0.2, d.y);
      color = mix(color, cloud, cover * 0.92);
    } else {
      color = mix(color, vec3(0.62, 0.66, 0.7), smoothstep(0.0, -0.2, d.y));
    }
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** A tiny seeded random source, so the generated textures look the same every visit. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

/**
 * Carpet: dark neutral blue pile with a woven white trellis: thin diamond
 * lines with a small four-petal flower where they cross and a dot in each
 * diamond. The pile is drawn over the pattern too, so the white reads as
 * yarn rather than paint. One repeat is a 2 m square.
 */
function carpetTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d')!;
  const random = seededRandom(11);
  context.fillStyle = '#2c3a50';
  context.fillRect(0, 0, size, size);
  // Soft mottling, wrapped at the edges so the repeat doesn't show.
  for (let blob = 0; blob < 90; blob += 1) {
    const x = random() * size;
    const y = random() * size;
    const radius = 40 + random() * 120;
    const light = random() > 0.5;
    for (const [dx, dy] of [[0, 0], [-size, 0], [size, 0], [0, -size], [0, size]] as const) {
      const gradient = context.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, radius);
      gradient.addColorStop(0, light ? 'rgba(90,108,136,0.10)' : 'rgba(10,16,28,0.14)');
      gradient.addColorStop(1, 'rgba(0,0,0,0)');
      context.fillStyle = gradient;
      context.fillRect(x + dx - radius, y + dy - radius, radius * 2, radius * 2);
    }
  }

  const step = size / 2;
  const white = 'rgba(232,236,242,0.55)';
  context.strokeStyle = white;
  context.lineWidth = 1.6;
  context.beginPath();
  for (let offset = -size; offset <= size; offset += step) {
    context.moveTo(offset, 0);
    context.lineTo(offset + size, size);
    context.moveTo(offset + size, 0);
    context.lineTo(offset, size);
  }
  context.stroke();
  const flower = (cx: number, cy: number, radius: number): void => {
    for (let petal = 0; petal < 4; petal += 1) {
      const angle = (petal * Math.PI) / 2;
      context.beginPath();
      context.ellipse(
        cx + Math.cos(angle) * radius,
        cy + Math.sin(angle) * radius,
        radius * 0.9,
        radius * 0.42,
        angle,
        0,
        Math.PI * 2,
      );
      context.fill();
    }
  };
  context.fillStyle = 'rgba(236,239,244,0.7)';
  for (let row = 0; row <= 2; row += 1) {
    for (let column = 0; column <= 2; column += 1) {
      // Crossings sit on the repeat's corners and edge midpoints.
      flower(column * step, row * step, 9);
      if (row < 2 && column < 2) {
        context.beginPath();
        context.arc(column * step + step / 2, row * step + step / 2, 4, 0, Math.PI * 2);
        context.fill();
      }
    }
  }
  // Pile over everything.
  for (let fleck = 0; fleck < 90000; fleck += 1) {
    const light = random() > 0.55;
    context.fillStyle = light ? 'rgba(130,146,172,0.13)' : 'rgba(8,12,22,0.2)';
    context.fillRect(random() * size, random() * size, 1 + random() * 2, 1 + random());
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/** White marble with soft grey veins, for the columns. */
function marbleTexture(): THREE.CanvasTexture {
  const width = 512;
  const height = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  const random = seededRandom(23);
  context.fillStyle = '#efece6';
  context.fillRect(0, 0, width, height);
  for (let cloud = 0; cloud < 50; cloud += 1) {
    context.fillStyle = `rgba(196,192,184,${0.04 + random() * 0.06})`;
    context.beginPath();
    context.ellipse(random() * width, random() * height, 30 + random() * 90, 60 + random() * 160, random() * Math.PI, 0, Math.PI * 2);
    context.fill();
  }
  // Veins: smooth drifting curves, blurred so they sit in the stone.
  context.lineCap = 'round';
  context.filter = 'blur(1.2px)';
  for (let vein = 0; vein < 9; vein += 1) {
    context.strokeStyle = `rgba(120,116,110,${0.12 + random() * 0.18})`;
    context.lineWidth = 0.6 + random() * 1.6;
    context.beginPath();
    let x = random() * width;
    let y = -40;
    let drift = (random() - 0.5) * 0.8;
    context.moveTo(x, y);
    while (y < height + 40) {
      drift += (random() - 0.5) * 0.35;
      drift = Math.max(-0.9, Math.min(0.9, drift));
      const nextY = y + 60 + random() * 80;
      const nextX = x + drift * (nextY - y);
      context.quadraticCurveTo(x + (random() - 0.5) * 30, (y + nextY) / 2, nextX, nextY);
      x = nextX;
      y = nextY;
    }
    context.stroke();
  }
  context.filter = 'none';
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/**
 * One column, standing on the floor at the origin: a square plinth and a
 * torus base, a gently tapering shaft, and a simple capital whose abacus
 * meets the cornice. It's whole, but hangs with its center in the wall's
 * face, so the back half is buried.
 */
function columnGeometry(): THREE.BufferGeometry {
  const top = HALL_WALL_HEIGHT - 0.45;
  const shaftBottom = 0.5;
  const shaftTop = top - 0.75;
  const parts: THREE.BufferGeometry[] = [];
  const place = (geometry: THREE.BufferGeometry, y: number, flat = false): void => {
    if (flat) geometry.rotateX(Math.PI / 2);
    geometry.translate(0, y, 0);
    parts.push(geometry);
  };
  place(new THREE.BoxGeometry(2 * COLUMN_RADIUS + 0.2, 0.35, 2 * COLUMN_RADIUS + 0.2), 0.175);
  place(new THREE.TorusGeometry(COLUMN_RADIUS + 0.02, 0.07, 12, 40), 0.43, true);
  const shaft = new THREE.CylinderGeometry(COLUMN_RADIUS - 0.05, COLUMN_RADIUS - 0.01, shaftTop - shaftBottom, 40, 1, true);
  // Let the marble's veins run the shaft's height a few times over.
  const uv = shaft.getAttribute('uv') as THREE.BufferAttribute;
  for (let index = 0; index < uv.count; index += 1) uv.setY(index, uv.getY(index) * 4);
  place(shaft, (shaftBottom + shaftTop) / 2);
  place(new THREE.TorusGeometry(COLUMN_RADIUS - 0.03, 0.05, 10, 40), shaftTop, true);
  place(new THREE.CylinderGeometry(COLUMN_RADIUS + 0.1, COLUMN_RADIUS - 0.04, 0.35, 40), shaftTop + 0.175);
  place(new THREE.BoxGeometry(2 * COLUMN_RADIUS + 0.3, 0.4, 2 * COLUMN_RADIUS + 0.3), top - 0.2);
  const merged = mergeGeometries(parts)!;
  for (const part of parts) part.dispose();
  return merged;
}

/**
 * A frame as a box standing off the wall: its face is the nine-slice frame
 * art (corners kept, edges and the mat stretched), and its sides take the
 * moulding's outer color. Centered on the origin, facing +z, back at z = 0.
 */
function nineSliceFrame(
  width: number,
  height: number,
  border: number,
  borderUv: number,
  depth: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const xs = [-width / 2, -width / 2 + border, width / 2 - border, width / 2];
  const ys = [-height / 2, -height / 2 + border, height / 2 - border, height / 2];
  const ts = [0, borderUv, 1 - borderUv, 1];
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      positions.push(xs[column]!, ys[row]!, depth);
      normals.push(0, 0, 1);
      uvs.push(ts[column]!, ts[row]!);
    }
  }
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      const a = row * 4 + column;
      indices.push(a, a + 1, a + 5, a, a + 5, a + 4);
    }
  }
  const w = width / 2;
  const h = height / 2;
  const sides: [number, number, number][][] = [
    [[-w, h, depth], [w, h, depth], [w, h, 0], [-w, h, 0]],
    [[w, -h, depth], [-w, -h, depth], [-w, -h, 0], [w, -h, 0]],
    [[w, h, depth], [w, -h, depth], [w, -h, 0], [w, h, 0]],
    [[-w, -h, depth], [-w, h, depth], [-w, h, 0], [-w, -h, 0]],
  ];
  const sideNormals: [number, number, number][] = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0]];
  sides.forEach((corners, index) => {
    const base = positions.length / 3;
    for (const corner of corners) {
      positions.push(...corner);
      normals.push(...sideNormals[index]!);
      // The outermost strip of the moulding.
      uvs.push(borderUv * 0.05, 0.5);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

/**
 * Make a wall-side material take shadows at full strength above the
 * photos but only faintly across them, so the vault's crisp shadows play
 * on the upper wall without striping the pictures. Shared by every such
 * material, so they compile to one program.
 */
function fadeShadowsOnPhotos<M extends THREE.Material>(material: M): M {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHallHeight;')
      .replace(
        '#include <worldpos_vertex>',
        '#include <worldpos_vertex>\nvHallHeight = ( modelMatrix * vec4( transformed, 1.0 ) ).y;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vHallHeight;')
      .replace(
        '#include <lights_fragment_begin>',
        `float hallShadowStrength = mix( ${PHOTO_SHADOW_STRENGTH.toFixed(3)}, 1.0, smoothstep( ${(SHADOW_FADE_HEIGHT - 0.2).toFixed(3)}, ${(SHADOW_FADE_HEIGHT + 0.35).toFixed(3)}, vHallHeight ) );\n` +
          THREE.ShaderChunk.lights_fragment_begin.replace(
            'directionalLightShadow.shadowIntensity',
            'directionalLightShadow.shadowIntensity * hallShadowStrength',
          ),
      );
  };
  material.customProgramCacheKey = () => 'hall-fade-shadows-on-photos';
  return material;
}

function readWalkKey(code: string): keyof WalkInput | null {
  switch (code) {
    case 'KeyW':
    case 'ArrowUp':
      return 'forward';
    case 'KeyS':
    case 'ArrowDown':
      return 'back';
    case 'ShiftLeft':
    case 'ShiftRight':
      return 'run';
    default:
      return null;
  }
}

export class HallScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: PointerLockControls;
  private readonly sun: THREE.DirectionalLight;
  private readonly sky: THREE.Mesh;
  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly clock = new THREE.Clock();
  private readonly disposables: { dispose(): void }[] = [];
  private readonly placeholder: THREE.MeshStandardMaterial;
  /** Everything that makes up the hall, so a straight hall can have a twin. */
  private readonly hall = new THREE.Group();
  /** A straight hall's twin, a lap away (see the file comment). */
  private twin: THREE.Group | null = null;
  /** Each tile's photo mesh, and its twin's. */
  private readonly meshes = new Map<string, THREE.Mesh[]>();
  private readonly loaded = new Map<string, LoadedTexture>();
  private readonly inflight = new Map<string, { tier: HallTier; abort: AbortController }>();
  private readonly resizeObserver: ResizeObserver;
  private readonly maxAnisotropy: number;
  private input: WalkInput = { ...NO_WALK_INPUT };
  private walker: Walker = startingWalker();
  /** The hall as built: a short lap repeats (see the constructor). */
  private readonly layout: HallLayout;
  private readonly tilesByKey = new Map<string, HallTile>();
  /** The ring's radius, or null for a straight hall. */
  private readonly radius: number | null;
  private lastPlan = 0;
  private lastStats = 0;
  private disposed = false;
  private touchWalking = false;
  private readonly touches = new Map<number, { x: number; y: number }>();
  private lastSpread: number | null = null;
  private pendingDolly = 0;

  constructor(private readonly options: HallSceneOptions) {
    // A short lap is built several times over: a ring to keep its curve
    // gentle, a straight hall so a single copy past the end fills the fog
    // distance (drawing many copies every frame would be slow).
    const lap = options.layout.length;
    this.layout = repeatHallLayout(
      options.layout,
      options.shape === 'ring' ? ringRepeats(lap) : Math.ceil((2 * FOG_FAR) / lap),
    );
    this.radius = options.shape === 'ring' ? ringRadius(this.layout.length) : null;
    for (const tile of this.layout.tiles) this.tilesByKey.set(tile.key, tile);
    const { container } = options;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, options.touch ? 1.5 : 1.75));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    // Plain filtering keeps shadow edges crisp.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.dataset['testid'] = 'photo-hall-canvas';
    container.appendChild(this.renderer.domElement);
    this.maxAnisotropy = this.renderer.capabilities.getMaxAnisotropy();

    this.camera = new THREE.PerspectiveCamera(
      70,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.05,
      DRAW_DISTANCE,
    );
    this.camera.rotation.order = 'YXZ';
    this.placeCamera(0);

    this.controls = new PointerLockControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('lock', this.handleLock);
    this.controls.addEventListener('unlock', this.handleUnlock);

    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      uniforms: {
        uSunDirection: { value: SUN_DIRECTION.clone() },
        uTime: { value: 0 },
      },
      side: THREE.BackSide,
      depthWrite: false,
    });
    const skyGeometry = new THREE.SphereGeometry(SKY_RADIUS, 48, 24);
    this.sky = new THREE.Mesh(skyGeometry, this.skyMaterial);
    this.sky.renderOrder = -1;
    this.sky.frustumCulled = false;
    this.disposables.push(skyGeometry, this.skyMaterial);

    // The sky also lights the hall: reflections and soft fill from above.
    const environmentScene = new THREE.Scene();
    environmentScene.add(new THREE.Mesh(skyGeometry, this.skyMaterial));
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const environment = pmrem.fromScene(environmentScene, 0.03).texture;
    pmrem.dispose();
    this.disposables.push(environment);
    this.scene.environment = environment;
    this.scene.environmentIntensity = 0.7;
    this.scene.add(this.sky);
    this.scene.fog = new THREE.Fog(0xd6e2ee, 50, FOG_FAR);

    this.sun = new THREE.DirectionalLight(0xfff1da, 3.4);
    this.sun.castShadow = true;
    const shadowSize = options.touch ? 2048 : 4096;
    this.sun.shadow.mapSize.set(shadowSize, shadowSize);
    const shadowCamera = this.sun.shadow.camera;
    shadowCamera.left = -32;
    shadowCamera.right = 32;
    shadowCamera.top = 32;
    shadowCamera.bottom = -32;
    shadowCamera.near = 1;
    shadowCamera.far = 140;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.radius = 1;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(new THREE.HemisphereLight(0xcfe3ff, 0xc9b59a, 1.05));

    this.placeholder = fadeShadowsOnPhotos(new THREE.MeshStandardMaterial({ color: 0x8a8278, roughness: 0.8 }));
    this.disposables.push(this.placeholder);

    this.buildHall(this.layout.length);
    this.hangPhotos(this.layout.tiles);
    this.scene.add(this.hall);
    if (this.radius === null) {
      // Shares geometry and materials; photo materials are set on both.
      this.twin = this.hall.clone(true);
      this.twin.traverse((object) => {
        const key = object.userData['key'] as string | undefined;
        if (key && object instanceof THREE.Mesh) this.meshes.get(key)?.push(object);
      });
      this.scene.add(this.twin);
    }

    this.resizeObserver = new ResizeObserver(this.handleResize);
    this.resizeObserver.observe(container);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.clearInput);
    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerUp);
    this.renderer.setAnimationLoop(this.tick);
  }

  /** Start walking: capture the mouse, or on a touch screen just begin. */
  lock(): void {
    if (!this.options.touch) {
      this.controls.lock();
      return;
    }
    this.touchWalking = true;
    this.options.onLockChange(true);
  }

  /** Stop walking and show the instructions again. */
  unlock(): void {
    if (!this.touchWalking) {
      this.controls.unlock();
      return;
    }
    this.touchWalking = false;
    this.touches.clear();
    this.lastSpread = null;
    this.pendingDolly = 0;
    this.clearInput();
    this.options.onLockChange(false);
  }

  private get walking(): boolean {
    return this.controls.isLocked || this.touchWalking;
  }

  dispose(): void {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.clearInput);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.handlePointerDown);
    canvas.removeEventListener('pointermove', this.handlePointerMove);
    canvas.removeEventListener('pointerup', this.handlePointerUp);
    canvas.removeEventListener('pointercancel', this.handlePointerUp);
    this.controls.removeEventListener('lock', this.handleLock);
    this.controls.removeEventListener('unlock', this.handleUnlock);
    this.controls.unlock();
    this.controls.dispose();
    for (const { abort } of this.inflight.values()) abort.abort();
    this.inflight.clear();
    for (const entry of this.loaded.values()) this.releaseTexture(entry);
    this.loaded.clear();
    for (const item of this.disposables) item.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private buildHall(length: number): void {
    const half = HALL_WIDTH / 2;
    const segments = Math.max(1, Math.ceil(length / BEND_SEGMENT_M));
    // Every long piece is built in place in straight-hall coordinates, then
    // bent onto the ring when the hall is one.
    const add = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      { castShadow = true, receiveShadow = true } = {},
    ): void => {
      bendGeometry(geometry, this.radius);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      this.hall.add(mesh);
      this.disposables.push(geometry);
    };
    /** A box running the hall's full length, centered at (x, y). */
    const runningBox = (width: number, height: number, x: number, y: number): THREE.BufferGeometry =>
      new THREE.BoxGeometry(width, height, length, 1, 1, segments).translate(x, y, -length / 2);

    const floorTexture = carpetTexture();
    floorTexture.anisotropy = this.maxAnisotropy;
    // Whole repeats over the lap, so the pattern meets itself at the join.
    floorTexture.repeat.set((HALL_WIDTH + 1) / 2, Math.max(1, Math.round(length / 2)));
    const floor = new THREE.MeshStandardMaterial({
      map: floorTexture,
      roughness: 1,
      metalness: 0,
    });
    const carpetBorder = new THREE.MeshStandardMaterial({ color: 0xeceff3, roughness: 1 });
    const marbleMap = marbleTexture();
    marbleMap.anisotropy = this.maxAnisotropy;
    const marble = new THREE.MeshStandardMaterial({ map: marbleMap, roughness: 0.3, metalness: 0 });
    const plaster = fadeShadowsOnPhotos(new THREE.MeshStandardMaterial({ color: 0xefe5d3, roughness: 0.92 }));
    const wood = fadeShadowsOnPhotos(new THREE.MeshStandardMaterial({ color: 0x5c3f2b, roughness: 0.55 }));
    const stone = new THREE.MeshStandardMaterial({ color: 0xd9cfbd, roughness: 0.7 });
    const iron = new THREE.MeshStandardMaterial({ color: 0x2a2e33, roughness: 0.45, metalness: 0.65 });
    const glass = new THREE.MeshPhysicalMaterial({
      color: 0xe6f3ff,
      roughness: 0.04,
      metalness: 0,
      transparent: true,
      opacity: 0.1,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.disposables.push(floorTexture, floor, carpetBorder, marbleMap, marble, plaster, wood, stone, iron, glass);

    add(
      new THREE.PlaneGeometry(HALL_WIDTH + 1, length, 1, segments)
        .rotateX(-Math.PI / 2)
        .translate(0, 0, -length / 2),
      floor,
      { castShadow: false },
    );

    // A white border line down each side of the carpet, inside the columns.
    for (const sideSign of [-1, 1]) {
      add(
        new THREE.PlaneGeometry(0.07, length, 1, segments)
          .rotateX(-Math.PI / 2)
          .translate(sideSign * (half - COLUMN_RADIUS - 0.25), 0.003, -length / 2),
        carpetBorder,
        { castShadow: false },
      );
    }

    const columnShape = columnGeometry();
    const columnCenters = hallColumnCenters(this.layout.columns);
    const columns = new THREE.InstancedMesh(columnShape, marble, columnCenters.length);
    columnCenters.forEach((center, index) => {
      columns.setMatrixAt(index, bentMatrix(center.x, 0, center.z, 0, this.radius));
    });
    columns.castShadow = true;
    columns.receiveShadow = true;
    this.hall.add(columns);
    this.disposables.push(columnShape, columns);

    for (const sideSign of [-1, 1]) {
      add(runningBox(0.4, HALL_WALL_HEIGHT, sideSign * (half + 0.2), HALL_WALL_HEIGHT / 2), plaster);
      // Dado panelling below the photos.
      add(
        runningBox(0.06, HALL_MOSAIC_BOTTOM - 0.08, sideSign * (half - 0.03), (HALL_MOSAIC_BOTTOM - 0.08) / 2),
        wood,
      );
      // Picture rail above the photos.
      add(runningBox(0.08, 0.08, sideSign * (half - 0.04), HALL_MOSAIC_BOTTOM + HALL_MOSAIC_HEIGHT + 0.12), wood);
      // Cornice where the vault springs.
      add(runningBox(0.5, 0.45, sideSign * (half - 0.05), HALL_WALL_HEIGHT - 0.22), stone);
    }

    // Glass vault: flat planes along the hall, half a polygon in profile.
    // Flat normals, so each facet catches the light as one plane.
    const vault = new THREE.CylinderGeometry(
      HALL_VAULT_RADIUS,
      HALL_VAULT_RADIUS,
      length,
      VAULT_FACETS,
      segments,
      true,
      -Math.PI / 2,
      Math.PI,
    )
      .rotateX(-Math.PI / 2)
      .translate(0, HALL_WALL_HEIGHT, -length / 2)
      .toNonIndexed();
    vault.computeVertexNormals();
    add(vault, glass, { castShadow: false, receiveShadow: false });

    this.buildVaultBars(length, segments, iron);
  }

  /**
   * The vault's iron: a diagrid of bars at 45° on each facet, so the panes
   * are square diamonds; a bar along each fold between facets; and a
   * polygonal frame across the hall at every pair of columns. The diamond
   * spacing divides the lap evenly, so the lattice meets itself at the join.
   */
  private buildVaultBars(length: number, segments: number, iron: THREE.Material): void {
    const radius = HALL_VAULT_RADIUS - BAR_RADIUS * 1.5;
    const corners = Array.from({ length: VAULT_FACETS + 1 }, (_, index) => {
      const angle = Math.PI - (index * Math.PI) / VAULT_FACETS;
      return { x: radius * Math.cos(angle), y: HALL_WALL_HEIGHT + radius * Math.sin(angle) };
    });
    const facetWidth = Math.hypot(corners[1]!.x - corners[0]!.x, corners[1]!.y - corners[0]!.y);
    const lines = Math.max(1, Math.round(length / (facetWidth / DIAMONDS_PER_FACET)));
    const pitch = length / lines;

    const bars: Array<[THREE.Vector3, THREE.Vector3]> = [];
    const at = (facet: number, across: number, z: number): THREE.Vector3 => {
      const from = corners[facet]!;
      const to = corners[facet + 1]!;
      const share = across / facetWidth;
      const bent = bendPoint(from.x + (to.x - from.x) * share, from.y + (to.y - from.y) * share, z, this.radius);
      return new THREE.Vector3(bent.x, bent.y, bent.z);
    };
    for (let facet = 0; facet < VAULT_FACETS; facet += 1) {
      for (let line = 0; line < lines; line += 1) {
        const z = -line * pitch;
        // One bar each way across the facet, rising 45° down the hall and back.
        bars.push([at(facet, 0, z), at(facet, facetWidth, z - facetWidth)]);
        bars.push([at(facet, 0, z), at(facet, facetWidth, z + facetWidth)]);
      }
    }
    for (const along of this.layout.columns) {
      for (let facet = 0; facet < VAULT_FACETS; facet += 1) {
        bars.push([at(facet, 0, -along), at(facet, facetWidth, -along)]);
      }
    }

    const barShape = new THREE.CylinderGeometry(BAR_RADIUS, BAR_RADIUS, 1, 6, 1);
    const lattice = new THREE.InstancedMesh(barShape, iron, bars.length);
    const up = new THREE.Vector3(0, 1, 0);
    bars.forEach(([from, to], index) => {
      const direction = to.clone().sub(from);
      const matrix = new THREE.Matrix4().compose(
        from.clone().add(to).multiplyScalar(0.5),
        new THREE.Quaternion().setFromUnitVectors(up, direction.clone().normalize()),
        new THREE.Vector3(1, direction.length(), 1),
      );
      lattice.setMatrixAt(index, matrix);
    });
    lattice.castShadow = true;
    lattice.receiveShadow = true;
    this.hall.add(lattice);
    this.disposables.push(barShape, lattice);

    // Folds between facets: bars running the length of the hall.
    for (let index = 1; index < VAULT_FACETS; index += 1) {
      const corner = corners[index]!;
      const fold = new THREE.CylinderGeometry(BAR_RADIUS * 1.6, BAR_RADIUS * 1.6, length, 6, segments)
        .rotateX(Math.PI / 2)
        .translate(corner.x, corner.y, -length / 2);
      bendGeometry(fold, this.radius);
      const mesh = new THREE.Mesh(fold, iron);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.hall.add(mesh);
      this.disposables.push(fold);
    }
  }

  /**
   * Hang each photo in its frame: the curator's pick or a random one, as
   * on the framed wall. Frames sharing a style and mat are merged into one
   * mesh per stretch of hall, so thousands of frames cost a few dozen draws
   * and the stretches out of sight are skipped.
   */
  private hangPhotos(tiles: readonly HallTile[]): void {
    const plane = new THREE.PlaneGeometry(1, 1);
    this.disposables.push(plane);
    const groups = new Map<string, { style: FrameStyle; mat: FrameMat; parts: THREE.BufferGeometry[] }>();
    const up = new THREE.Vector3(0, 1, 0);
    const unit = new THREE.Vector3(1, 1, 1);
    for (const tile of tiles) {
      const { style, mat } = resolvePhotoFrame(this.options.photos.get(tile.photoId) ?? { id: tile.photoId });
      const key = `${style}:${mat}:${Math.floor(tile.along / FRAME_CHUNK_M)}`;
      let group = groups.get(key);
      if (!group) {
        group = { style, mat, parts: [] };
        groups.set(key, group);
      }
      const slice = gallerySliceCanvas(style, mat);
      const { photo, moulding } = hallFrameGeometry(tile, style, mat);
      const depth = FRAME_DEPTH_M * frameDepth(style);
      const border = Math.min(
        (moulding * slice.border) / slice.moulding,
        0.45 * Math.min(tile.length, tile.height),
      );
      const inward = tile.side === 'left' ? 1 : -1;
      const wallX = -inward * (HALL_WIDTH / 2);
      const facing = new THREE.Quaternion().setFromAxisAngle(up, inward * (Math.PI / 2));
      const photoZ = -(tile.along + photo.x + photo.width / 2);
      const photoX = wallX + inward * (depth + PHOTO_LIFT_M);

      const frame = nineSliceFrame(tile.length, tile.height, border, slice.border / slice.canvas.width, depth);
      frame.applyMatrix4(
        new THREE.Matrix4().compose(
          new THREE.Vector3(wallX, tile.bottom + tile.height / 2, -(tile.along + tile.length / 2)),
          facing,
          unit,
        ),
      );
      group.parts.push(frame);

      const mesh = new THREE.Mesh(plane, this.placeholder);
      // On a ring the inner wall is a little shorter than the center line
      // and the outer one longer; photos shrink or grow with their frames.
      const along = this.radius === null ? 1 : (this.radius - photoX) / this.radius;
      bentMatrix(
        photoX,
        tile.bottom + photo.y + photo.height / 2,
        photoZ,
        inward * (Math.PI / 2),
        this.radius,
        new THREE.Vector3(photo.width * along, photo.height, 1),
      ).decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.receiveShadow = true;
      mesh.userData['key'] = tile.key;
      this.meshes.set(tile.key, [mesh]);
      this.hall.add(mesh);
    }

    for (const { style, mat, parts } of groups.values()) {
      const geometry = mergeGeometries(parts);
      for (const part of parts) part.dispose();
      if (!geometry) continue;
      bendGeometry(geometry, this.radius);
      const texture = new THREE.CanvasTexture(gallerySliceCanvas(style, mat).canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = this.maxAnisotropy;
      const material = fadeShadowsOnPhotos(
        new THREE.MeshStandardMaterial({ map: texture, roughness: 0.5, metalness: 0 }),
      );
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.hall.add(mesh);
      this.disposables.push(geometry, texture, material);
    }
  }

  /**
   * Put the camera where the walker stands, turned with the hall: `yaw`
   * is the walker's facing relative to the hall, which on a ring turns as
   * it goes round.
   */
  private placeCamera(yaw: number): void {
    const eye = bendPoint(RAIL_X, EYE_HEIGHT, this.walker.z, this.radius);
    this.camera.position.set(eye.x, eye.y, eye.z);
    this.camera.rotation.y = yaw - bendAngle(this.walker.z, this.radius);
  }

  /** Center the sun's shadow box a little ahead of a point down the hall. */
  private aimSun(z: number, yaw: number): void {
    const ahead = z - Math.cos(yaw) * 10;
    const target = bendPoint(0, 0, Math.round(ahead / 0.25) * 0.25, this.radius);
    this.sun.target.position.set(target.x, target.y, target.z);
    this.sun.position.copy(this.sun.target.position).addScaledVector(SUN_DIRECTION, 70);
  }

  private readonly tick = (): void => {
    // Capped so a stall (a tab switch, a big texture upload) doesn't jump
    // the walker; slow devices still walk at nearly full speed.
    const dt = Math.min(this.clock.getDelta(), MAX_FRAME_SECONDS);
    const now = performance.now();
    this.skyMaterial.uniforms['uTime']!.value = this.clock.elapsedTime;

    // Facing relative to the hall, from the camera as the mouse or a
    // finger left it.
    const yaw = this.camera.rotation.y + bendAngle(this.walker.z, this.radius);
    const { length } = this.layout;
    this.walker = stepWalker(this.walker, this.input, yaw, dt, length);
    if (this.pendingDolly !== 0) {
      const { step, pending } = easeDolly(this.pendingDolly, dt);
      this.pendingDolly = pending;
      this.walker = dollyWalker(this.walker, step, yaw, length);
    }
    this.placeCamera(yaw);
    this.sky.position.copy(this.camera.position);
    this.aimSun(this.walker.z, yaw);

    if (now - this.lastPlan > PLAN_INTERVAL_MS) {
      this.lastPlan = now;
      this.updateTextures();
    }
    if (this.options.onStats && now - this.lastStats > STATS_INTERVAL_MS) {
      this.lastStats = now;
      this.options.onStats({
        x: RAIL_X,
        z: this.walker.z,
        yaw,
        loadedTextures: this.loaded.size,
      });
    }

    if (this.twin) {
      // Past whichever end is nearer, while that end is within sight.
      const { z } = this.walker;
      const behind = z > -length / 2;
      this.twin.position.z = behind ? length : -length;
      this.twin.visible = (behind ? -z : length + z) < FOG_FAR;
    }
    this.renderer.render(this.scene, this.camera);
  };

  private updateTextures(): void {
    const tiers = new Map<string, HallTier>();
    for (const [id, entry] of this.loaded) tiers.set(id, entry.tier);
    const plan = planHallTextures(
      this.layout.tiles,
      { x: RAIL_X, y: EYE_HEIGHT, z: this.walker.z },
      tiers,
      this.layout.length,
    );

    for (const [id, entry] of this.loaded) {
      if (plan.tiers.has(id)) continue;
      for (const mesh of this.meshes.get(id)!) mesh.material = this.placeholder;
      this.releaseTexture(entry);
      this.loaded.delete(id);
    }
    for (const [id, request] of this.inflight) {
      if (plan.tiers.get(id) === request.tier) continue;
      request.abort.abort();
      this.inflight.delete(id);
    }
    for (const id of plan.queue) {
      if (this.inflight.size >= MAX_CONCURRENT_LOADS) break;
      if (this.inflight.has(id)) continue;
      void this.loadTexture(id, plan.tiers.get(id)!);
    }
  }

  private async loadTexture(id: string, tier: HallTier): Promise<void> {
    const tile = this.tilesByKey.get(id);
    const photo = tile && this.options.photos.get(tile.photoId);
    const meshes = this.meshes.get(id);
    if (!photo || !meshes) return;
    const abort = new AbortController();
    this.inflight.set(id, { tier, abort });
    try {
      const url = mediaResourcePath(photo.id, tier, undefined, mediaVersion(photo.mtimeMs, photo.editVersion));
      const response = await fetch(url, { signal: abort.signal });
      if (!response.ok) throw new Error(`media ${response.status}`);
      const bitmap = await createImageBitmap(await response.blob(), { imageOrientation: 'flipY' });
      if (abort.signal.aborted || this.disposed) {
        bitmap.close();
        return;
      }
      const texture = new THREE.Texture(bitmap);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.flipY = false;
      texture.anisotropy = this.maxAnisotropy;
      texture.needsUpdate = true;
      const material = fadeShadowsOnPhotos(
        new THREE.MeshStandardMaterial({ map: texture, roughness: 0.6, metalness: 0 }),
      );
      const previous = this.loaded.get(id);
      if (previous) this.releaseTexture(previous);
      this.loaded.set(id, { tier, texture, material });
      for (const mesh of meshes) mesh.material = material;
    } catch {
      // Aborted or failed: the placeholder stays, and the next plan retries.
    } finally {
      if (this.inflight.get(id)?.abort === abort) this.inflight.delete(id);
    }
  }

  private releaseTexture(entry: LoadedTexture): void {
    const image = entry.texture.image as ImageBitmap | undefined;
    entry.material.dispose();
    entry.texture.dispose();
    image?.close();
  }

  private readonly handleLock = (): void => {
    this.options.onLockChange(true);
  };

  private readonly handleUnlock = (): void => {
    this.clearInput();
    this.options.onLockChange(false);
  };

  private readonly clearInput = (): void => {
    this.input = { ...NO_WALK_INPUT };
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch' || !this.touchWalking) return;
    this.renderer.domElement.setPointerCapture(event.pointerId);
    this.touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.lastSpread = null;
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const previous = this.touches.get(event.pointerId);
    if (!previous) return;
    const current = { x: event.clientX, y: event.clientY };
    this.touches.set(event.pointerId, current);
    if (this.touches.size === 1) {
      const view = touchLook(
        { yaw: this.camera.rotation.y, pitch: this.camera.rotation.x },
        current.x - previous.x,
        current.y - previous.y,
        radiansPerPixel(this.camera.fov, this.options.container.clientHeight),
      );
      this.camera.rotation.set(view.pitch, view.yaw, 0, 'YXZ');
      return;
    }
    const [first, second] = [...this.touches.values()];
    const spread = Math.hypot(first!.x - second!.x, first!.y - second!.y);
    if (this.lastSpread !== null) this.pendingDolly += pinchDolly(this.lastSpread, spread);
    this.lastSpread = spread;
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (!this.touches.delete(event.pointerId)) return;
    // The remaining finger starts a fresh look or pinch from here.
    this.lastSpread = null;
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.walking) return;
    // Browsers release the mouse on Esc themselves; this covers any that
    // pass the key through instead.
    if (event.code === 'Escape') {
      this.unlock();
      return;
    }
    const key = readWalkKey(event.code);
    if (!key) return;
    event.preventDefault();
    this.input = { ...this.input, [key]: true };
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    const key = readWalkKey(event.code);
    if (!key) return;
    this.input = { ...this.input, [key]: false };
  };

  private readonly handleResize = (): void => {
    const { clientWidth, clientHeight } = this.options.container;
    if (clientWidth === 0 || clientHeight === 0) return;
    this.renderer.setSize(clientWidth, clientHeight);
    this.camera.aspect = clientWidth / clientHeight;
    this.camera.updateProjectionMatrix();
  };
}
