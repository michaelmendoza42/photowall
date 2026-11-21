import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import {
  INITIAL_CAMERA,
  withViewport,
  withWorldBounds,
  type CameraState,
} from '../../../state/camera.js';
import type { WallStats } from '../WallCanvas.js';
import { computeWorldWidth, WORLD_WIDTH_MAX } from '../../layout/worldWidth.js';

/** The wall camera, kept to the window's size and the laid-out wall's bounds. */
export function useWallViewport(): {
  camera: CameraState;
  setCamera: Dispatch<SetStateAction<CameraState>>;
  setWallStats: Dispatch<SetStateAction<WallStats | null>>;
  worldWidth: number;
} {
  const [camera, setCamera] = useState(INITIAL_CAMERA);
  const [wallStats, setWallStats] = useState<WallStats | null>(null);

  useEffect(() => {
    function syncViewport(): void {
      setCamera((prev) =>
        withViewport(prev, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      );
    }
    syncViewport();
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);

  const worldWidth = useMemo(
    () => computeWorldWidth(camera.viewport.width || WORLD_WIDTH_MAX),
    [camera.viewport.width],
  );

  // Keep camera world bounds in sync with the laid-out content.
  useEffect(() => {
    if (!wallStats) return;
    setCamera((prev) =>
      withWorldBounds(prev, {
        width: wallStats.worldWidth,
        height: wallStats.contentHeight,
      }),
    );
  }, [wallStats]);

  return { camera, setCamera, setWallStats, worldWidth };
}
