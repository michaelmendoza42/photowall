// How each picture frame looks: the moulding's profile and finish, its
// ornament, and its mat. Pure data, read by the frame geometry
// (featuredFrames.ts) and by the canvas that draws the frames
// (lib/frameCanvas.ts).

import type { FrameMat, FrameStyle } from '../../../../shared/api/curation.js';

export type Side = 'top' | 'right' | 'bottom' | 'left';

export interface FrameLook {
  /** Share of the frame band the moulding takes; the mat or liner takes the rest. */
  moulding: number;
  /** Colors across the moulding from its outer edge to its inner edge. */
  profile: string[];
  /** How strongly the light changes each face. */
  shading: number;
  grain?: { color: string; light: string; density: number };
  brushed?: boolean;
  /** Beads along the moulding's inner edge. */
  beads?: { color: string; light: string };
  /** Carved leaf ornament along the moulding and rosettes at the corners. */
  carving?: { dark: string; light: string };
  /** The corner rosettes' metal, light to dark; gold when left out. */
  rosette?: [string, string, string];
  /** A second row of beads along the moulding's outer edge. */
  outerBeads?: boolean;
  /** A lacquered panel along the middle of the moulding, framed by gilt. */
  panel?: string;
  /** A second, inner mat showing a thin reveal around the photo. */
  innerMat?: string;
  /** A thin gilt slip (fillet) right around the photo. */
  fillet?: { color: string; light: string };
  mat: { color: string; texture: 'paper' | 'linen' | 'velvet' | 'none'; bevel?: string };
  /** A deep box: the photo floats above a dark backing, casting a shadow. */
  floating?: boolean;
}

export const FRAME_LOOKS: Record<FrameStyle, FrameLook> = {
  'gallery-black': {
    moulding: 0.34,
    profile: ['#2b2b2b', '#151515', '#111111', '#1c1c1c', '#3a3a3a'],
    shading: 0.22,
    mat: { color: '#f4f1ea', texture: 'paper', bevel: '#fffdf8' },
  },
  'white-gallery': {
    moulding: 0.32,
    profile: ['#d9d8d4', '#f6f5f2', '#fbfaf8', '#ecebe7', '#cfcdc8'],
    shading: 0.12,
    mat: { color: '#efede7', texture: 'paper', bevel: '#ffffff' },
  },
  'natural-oak': {
    moulding: 0.5,
    profile: ['#a98058', '#c9a274', '#d4b083', '#c49b6c', '#9c7449'],
    shading: 0.2,
    grain: { color: 'rgba(110, 74, 40, 0.28)', light: 'rgba(255, 236, 205, 0.18)', density: 1 },
    mat: { color: '#f2ede2', texture: 'paper', bevel: '#fbf8f1' },
  },
  walnut: {
    moulding: 0.62,
    profile: ['#3b2416', '#5e3c25', '#6b4630', '#553521', '#2f1c11'],
    shading: 0.24,
    grain: { color: 'rgba(25, 13, 6, 0.4)', light: 'rgba(196, 140, 92, 0.16)', density: 1.3 },
    mat: { color: '#ebe3d2', texture: 'paper', bevel: '#f7f1e4' },
  },
  'shadow-box': {
    moulding: 0.3,
    profile: ['#202020', '#0d0d0d', '#0a0a0a', '#151515', '#262626'],
    shading: 0.2,
    mat: { color: '#2a2a2a', texture: 'none' },
    floating: true,
  },
  'brushed-silver': {
    moulding: 0.42,
    profile: ['#7d8287', '#c9cdd1', '#eef0f2', '#b4b8bc', '#80858a'],
    shading: 0.18,
    brushed: true,
    mat: { color: '#e6e6e3', texture: 'paper', bevel: '#f7f7f5' },
  },
  gilded: {
    moulding: 0.66,
    profile: ['#5c3d0c', '#a87b25', '#e9c96a', '#f7e3a0', '#c19434', '#7c5814', '#d6b25a', '#8c6418'],
    shading: 0.22,
    beads: { color: '#b98a2b', light: '#fbe7a6' },
    mat: { color: '#d8ccb1', texture: 'linen' },
  },
  baroque: {
    moulding: 0.8,
    profile: ['#4a300a', '#8f6519', '#d8b257', '#f3d98d', '#b58a2c', '#6e4c10', '#c9a043', '#f0d27e', '#7a5513'],
    shading: 0.26,
    beads: { color: '#a97b22', light: '#f6dc8f' },
    carving: { dark: 'rgba(60, 36, 4, 0.75)', light: 'rgba(255, 240, 180, 0.8)' },
    mat: { color: '#4b1717', texture: 'velvet' },
  },
  'museum-gilt': {
    moulding: 0.62,
    profile: ['#3f2906', '#9a6e1c', '#e2bd5c', '#fbe9a8', '#c99a36', '#6b4a0f', '#e8c76e', '#fff0bb', '#a67a24', '#5a3c09'],
    shading: 0.24,
    beads: { color: '#b48526', light: '#fff0b8' },
    outerBeads: true,
    carving: { dark: 'rgba(66, 40, 4, 0.7)', light: 'rgba(255, 244, 196, 0.85)' },
    mat: { color: '#efe7d4', texture: 'linen' },
    innerMat: '#2c2418',
    fillet: { color: '#b88a2c', light: '#fbe7a6' },
  },
  'silver-leaf': {
    moulding: 0.58,
    profile: ['#4c5156', '#9aa0a6', '#dfe3e7', '#f8fafb', '#b9bec3', '#6c7277', '#d4d8dc', '#878d92'],
    shading: 0.22,
    beads: { color: '#9ca2a8', light: '#ffffff' },
    carving: { dark: 'rgba(40, 46, 52, 0.6)', light: 'rgba(255, 255, 255, 0.85)' },
    rosette: ['#ffffff', '#b8bec4', '#555b61'],
    mat: { color: '#e9e8e4', texture: 'linen' },
    innerMat: '#7d8288',
    fillet: { color: '#a9afb5', light: '#ffffff' },
  },
  'carved-mahogany': {
    moulding: 0.6,
    profile: ['#1c0a05', '#3a170c', '#4e2112', '#421c0e', '#260e07', '#45200f', '#1c0a05'],
    shading: 0.24,
    grain: { color: 'rgba(10, 3, 1, 0.45)', light: 'rgba(160, 84, 50, 0.1)', density: 1.1 },
    carving: { dark: 'rgba(8, 2, 0, 0.7)', light: 'rgba(150, 82, 48, 0.32)' },
    beads: { color: '#a97b22', light: '#f6dc8f' },
    mat: { color: '#efe6d2', texture: 'paper', bevel: '#fbf6ea' },
    innerMat: '#1d1d1d',
    fillet: { color: '#b48526', light: '#fbe7a6' },
  },
  florentine: {
    moulding: 0.6,
    profile: ['#4a300a', '#a67a24', '#f0d27e', '#c99a36', '#6e4c10', '#e5c46b', '#8c6418'],
    shading: 0.24,
    panel: '#141210',
    beads: { color: '#b48526', light: '#fbe7a6' },
    outerBeads: true,
    mat: { color: '#e4d8bf', texture: 'linen' },
    innerMat: '#5a1a1a',
    fillet: { color: '#c19434', light: '#fbe7a6' },
  },
};

export const MAT_LOOKS: Record<Exclude<FrameMat, 'frame'>, FrameLook['mat']> = {
  none: { color: '#111111', texture: 'none' },
  white: { color: '#f5f2eb', texture: 'paper', bevel: '#fffdf8' },
  cream: { color: '#ece3cf', texture: 'paper', bevel: '#f8f2e4' },
  grey: { color: '#bebbb5', texture: 'paper', bevel: '#dcd9d3' },
  black: { color: '#1e1e1e', texture: 'paper', bevel: '#f2f2f2' },
  linen: { color: '#d8ccb1', texture: 'linen' },
  velvet: { color: '#4b1717', texture: 'velvet' },
};

/** A stable hash of `text`, for seeding a frame's random details. */
export function frameHash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}
