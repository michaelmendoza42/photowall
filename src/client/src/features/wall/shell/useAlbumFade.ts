import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { ActiveFilters } from '../../../state/filters.js';

const ALBUM_FADE_OUT_MS = 150;
const ALBUM_FADE_IN_MS = 200;
/** Fade back in after this long even if the new albums never come up. */
const ALBUM_FADE_GIVE_UP_MS = 10_000;

/**
 * Where walking between albums is turned off (see useWalkthroughs), picking
 * other albums fades the wall to black, swaps the albums underneath once
 * it's dark, and fades back once the new wall is up, as a new spacing does
 * (Michael, 2026-11-24). Before the wall is up, or with reduced motion, the
 * albums just switch.
 */
export function useAlbumFade({
  veilRef,
  setFilters,
  wallReady,
  selectionKey,
}: {
  veilRef: RefObject<HTMLDivElement>;
  setFilters: (next: ActiveFilters) => void;
  /** The wall is laid out and showing. */
  wallReady: boolean;
  /** Which albums the wall shows: it changes once the new ones are picked. */
  selectionKey: string;
}): (next: ActiveFilters) => void {
  // While faded out: the albums the wall showed before, and when it went dark.
  const pending = useRef<{ fromKey: string; at: number } | null>(null);
  const timer = useRef(0);
  const wallReadyRef = useRef(wallReady);
  wallReadyRef.current = wallReady;
  const selectionKeyRef = useRef(selectionKey);
  selectionKeyRef.current = selectionKey;

  const fadeIn = useCallback(() => {
    pending.current = null;
    const veil = veilRef.current;
    if (!veil) return;
    // Let the new wall paint before fading back in.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        veil.style.transition = `opacity ${ALBUM_FADE_IN_MS}ms ease-out`;
        veil.style.opacity = '0';
      }),
    );
  }, [veilRef]);

  const switchTo = useCallback(
    (next: ActiveFilters) => {
      const veil = veilRef.current;
      const reducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!wallReadyRef.current || !veil || reducedMotion) {
        setFilters(next);
        return;
      }
      window.clearTimeout(timer.current);
      if (!pending.current) pending.current = { fromKey: selectionKeyRef.current, at: performance.now() };
      veil.style.transition = `opacity ${ALBUM_FADE_OUT_MS}ms ease-in`;
      veil.style.opacity = '1';
      timer.current = window.setTimeout(() => setFilters(next), ALBUM_FADE_OUT_MS);
    },
    [veilRef, setFilters],
  );

  // The new albums are up: fade back in.
  useEffect(() => {
    const waiting = pending.current;
    if (!waiting || !wallReady || selectionKey === waiting.fromKey) return;
    fadeIn();
  }, [wallReady, selectionKey, fadeIn]);

  // Never left dark: give up waiting after a while.
  useEffect(() => {
    const check = window.setInterval(() => {
      const waiting = pending.current;
      if (waiting && performance.now() - waiting.at > ALBUM_FADE_GIVE_UP_MS) fadeIn();
    }, 1000);
    return () => {
      window.clearInterval(check);
      window.clearTimeout(timer.current);
    };
  }, [fadeIn]);

  return switchTo;
}
