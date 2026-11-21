import { useEffect, useRef, useState, type RefObject } from 'react';
import type { WallSpacing } from '../../../../../shared/api/curation.js';

const SPACING_FADE_OUT_MS = 150;
const SPACING_FADE_IN_MS = 200;

/**
 * A new spacing re-lays out the whole wall: fade to black, switch
 * underneath, fade back, so the photos jumping about never shows. Before
 * the wall is up there's nothing to hide. Returns the spacing the wall
 * shows now, and the veil to fade.
 */
export function useSpacingVeil(
  spacing: WallSpacing,
  wallReady: boolean,
): { shownSpacing: WallSpacing; veilRef: RefObject<HTMLDivElement> } {
  const [shownSpacing, setShownSpacing] = useState<WallSpacing>(spacing);
  const veilRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (spacing === shownSpacing) return undefined;
    const veil = veilRef.current;
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!wallReady || !veil || reducedMotion) {
      setShownSpacing(spacing);
      return undefined;
    }
    let cancelled = false;
    veil.style.transition = `opacity ${SPACING_FADE_OUT_MS}ms ease-in`;
    veil.style.opacity = '1';
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      setShownSpacing(spacing);
      // Let the new wall paint before fading back in.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          veil.style.transition = `opacity ${SPACING_FADE_IN_MS}ms ease-out`;
          veil.style.opacity = '0';
        }),
      );
    }, SPACING_FADE_OUT_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [spacing, shownSpacing, wallReady]);
  return { shownSpacing, veilRef };
}
