// What the 3D walkthroughs hang: the 2D wall's own sprites (photos, crops,
// frames, shadows) for its view and the wall around it, from the same
// layout and render window the 2D wall draws from.

import type { LayoutOverscan } from '../../../state/layout.js';
import { resolveWallMediaSource, type WallMediaSourceResolver } from '../../../lib/mediaSourceResolver.js';
import type { PackerResult } from '../../layout/packer.js';
import {
  buildPixiSceneSprites,
  overviewVariant,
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
  /** The 2D wall shows zoomed-out photos at the mini tier (see wallUsesMiniThumbnails). */
  miniThumbnails?: boolean;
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
 * One of the 2D wall's sprites, with the image it shows zoomed out (its
 * overview tier): the one the 2D wall has already loaded, or prefetched,
 * so the 3D shows it at once.
 */
export type IntroSprite = PixiSceneSprite & {
  preview: string;
  /** The zoom it's drawn at when not the wall's own (a walk's larger frames away from its views). */
  zoom?: number;
  /** One of a walk's frames away from its views: painted flat into the wall's picture. */
  far?: boolean;
};

/**
 * The 2D wall's sprites over `region` around its view, in its world units
 * relative to the view (so the ones in view are exactly the sprites the 2D
 * wall draws).
 */
export function introSprites(source: IntroWallSource, region: IntroRegion, scale = 1): IntroSprite[] {
  const { packed, worldWidth, camera, viewport } = source;
  // Larger than the wall draws them: the same wall magnified about its view.
  const zoom = source.zoom * scale;
  const screenWidth = viewport.width / zoom;
  const screenHeight = viewport.height / zoom;
  const marginX = ((region.across - 1) / 2 - (region.shift ?? 0)) * screenWidth;
  const marginTop = (region.above - 0.5) * screenHeight;
  // The camera is the view's top left: magnified about the view's middle,
  // the top left moves in toward it.
  const left = camera.x + (viewport.width / 2) * (1 / source.zoom - 1 / zoom);
  const top = camera.y + (viewport.height / 2) * (1 / source.zoom - 1 / zoom);
  const model = projectSingleStreamSceneModel({
    packed,
    worldWidth,
    cameraX: left - marginX,
    cameraY: top - marginTop,
    zoom,
    viewportWidth: viewport.width * region.across,
    viewportHeight: viewport.height * (region.above + region.below),
    overscan: source.overscan,
  });
  const tiles = model.pixiTiles.map((tile) =>
    source.decorate({ ...tile, x: tile.x - marginX, rowOffsetTop: tile.rowOffsetTop - marginTop }),
  );
  const miniThumbnails = source.miniThumbnails === true;
  const previews = new Map(
    tiles.map((tile) => [
      tile.key,
      resolveWallMediaSource(
        {
          id: tile.photoId,
          width: tile.sourceWidth ?? 0,
          height: tile.sourceHeight ?? 0,
          mtimeMs: tile.sourceMtimeMs,
          editVersion: tile.sourceEditVersion,
        },
        overviewVariant(Math.max(tile.width, tile.height), source.pixelRatio, miniThumbnails),
        source.mediaSourceResolver,
      ),
    ]),
  );
  return buildPixiSceneSprites(
    tiles,
    zoom,
    { width: viewport.width, height: viewport.height, pixelRatio: source.pixelRatio, miniThumbnails },
    source.mediaSourceResolver,
  ).map((sprite) => ({
    ...sprite,
    preview: previews.get(sprite.key) ?? sprite.src,
    ...(scale !== 1 ? { zoom } : {}),
  }));
}
