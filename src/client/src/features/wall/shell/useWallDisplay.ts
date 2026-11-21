import { useCallback, useState } from 'react';
import {
  effectiveWallDisplay,
  readWallDisplayPreference,
  writeWallDisplayPreference,
  type WallDisplayPreference,
} from '../../../state/wallDisplay.js';
import {
  DEFAULT_WALL_DISPLAY,
  type WallDisplaySettings,
} from '../../../../../shared/api/curation.js';
import type { WallControls } from '../../controls/ControlsPanel.js';

/**
 * Wall spacing and photo-view frames: the curator's defaults, unless this
 * viewer chose otherwise (remembered on this browser).
 */
export function useWallDisplay(curatorDefaults: WallDisplaySettings | undefined): {
  display: WallDisplaySettings;
  controls: WallControls;
} {
  const [displayPreference, setDisplayPreference] = useState(() => readWallDisplayPreference());
  const display = effectiveWallDisplay(curatorDefaults ?? DEFAULT_WALL_DISPLAY, displayPreference);
  const updateDisplayPreference = useCallback((next: WallDisplayPreference) => {
    setDisplayPreference(next);
    writeWallDisplayPreference(next);
  }, []);
  return {
    display,
    controls: {
      spacing: display.spacing,
      onSpacingChange: (spacing) => updateDisplayPreference({ ...displayPreference, spacing }),
      lightboxFrames: display.lightboxFrames,
      onLightboxFramesChange: (lightboxFrames) =>
        updateDisplayPreference({ ...displayPreference, lightboxFrames }),
      customized: Object.keys(displayPreference).length > 0,
      onReset: () => updateDisplayPreference({}),
    },
  };
}
