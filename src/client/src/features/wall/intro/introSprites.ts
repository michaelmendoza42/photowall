// What the 3D walkthroughs hang: the 2D wall's own sprites (photos, crops,
// frames, shadows) for its view and the wall around it, from the same
// layout and render window the 2D wall draws from.

import type { LayoutOverscan } from '../../../state/layout.js';
import type { WallMediaSourceResolver } from '../../../lib/mediaSourceResolver.js';
import type { PackerResult } from '../../layout/packer.js';
import {
  buildPixiSceneSprites,
  type PixiSceneSprite,
  type PixiSceneTileInput,
} from '../pixiScene.js';
import { projectSingleStreamSceneModel } from '../singleStreamSceneModel.js';

export interface IntroWallSource {
  /** Which albums the wall shows (changes when the visitor picks others). */
  selectionKey: string;
  packed: PackerResult;
  worldWidth: number;
  /** The 2D wall's camera at its opening view. */
  camera: { x: number; y: number };
  zoom: number;
  viewport: { width: number; height: number };
  overscan: LayoutOverscan;
  pixelRatio: number;
  /** Adds what the 2D wall adds to each tile (frames, shadows, versions, featured). */
  decorate: (tile: PixiSceneTileInput) => PixiSceneTileInput;
  mediaSourceResolver?: WallMediaSourceResolver;
  /** Zoom the 2D wall about the middle of the screen (a switch starts its walk this way, before the 3D is up). */
  zoomAtCenter?: (zoom: number) => void;
  /** Pan the 2D wall sideways by this many world units. */
  panBy?: (dx: number) => void;
}

/** How much wall around the view to take, in screens: across (centered), and above and below its middle. */
export interface IntroRegion {
  across: number;
  above: number;
  below: number;
  /** Screens the region's middle sits right of the view's (left if negative); 0 by default. */
  shift?: number;
}

/**
 * The 2D wall's sprites over `region` around its view, in its world units
 * relative to the view (so the ones in view are exactly the sprites the 2D
 * wall draws).
 */
export function introSprites(source: IntroWallSource, region: IntroRegion): PixiSceneSprite[] {
  const { packed, worldWidth, camera, zoom, viewport } = source;
  const screenWidth = viewport.width / zoom;
  const screenHeight = viewport.height / zoom;
  const marginX = ((region.across - 1) / 2 - (region.shift ?? 0)) * screenWidth;
  const marginTop = (region.above - 0.5) * screenHeight;
  const model = projectSingleStreamSceneModel({
    packed,
    worldWidth,
    cameraX: camera.x - marginX,
    cameraY: camera.y - marginTop,
    zoom,
    viewportWidth: viewport.width * region.across,
    viewportHeight: viewport.height * (region.above + region.below),
    overscan: source.overscan,
  });
  const tiles = model.pixiTiles.map((tile) =>
    source.decorate({ ...tile, x: tile.x - marginX, rowOffsetTop: tile.rowOffsetTop - marginTop }),
  );
  return buildPixiSceneSprites(
    tiles,
    zoom,
    { width: viewport.width, height: viewport.height, pixelRatio: source.pixelRatio },
    source.mediaSourceResolver,
  );
}
