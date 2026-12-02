import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { toQueryFilters, type ActiveFilters } from '../../../state/filters.js';
import {
  INTRO_SEEN_STORAGE_KEY,
  SWITCH_DIRECTIONS,
  shouldPlayIntro,
} from '../intro/introPath.js';
import type { IntroWallSource } from '../intro/introSprites.js';
import { prewarmWalks, type WalkRequest } from '../intro/WallWalkthrough.js';

/**
 * This browser's switch for walking between albums in 3D: on unless set to
 * 'off' (the curator menu's Debug section flips it); off, picking an album
 * fades instead. On by default since 2026-12-01 (Michael: "merge branch and
 * set as default"); off by default from 2026-11-24 while it was worked on.
 */
export const WALKTHROUGHS_STORAGE_KEY = 'photo-wall.walkthroughs.v1';

/** The visitor asked for less motion. */
function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** Whether switching albums walks to them in 3D: only where the flag is on, never with reduced motion. */
export function walkthroughsEnabled(): boolean {
  if (prefersReducedMotion()) return false;
  return walkFlagOn();
}

/** The walk-between-albums switch as this browser has it. */
export function walkFlagOn(): boolean {
  try {
    return window.localStorage.getItem(WALKTHROUGHS_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Turn walking between albums on or off in this browser; it takes effect on the next page load. */
export function setWalkFlag(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(WALKTHROUGHS_STORAGE_KEY);
    else window.localStorage.setItem(WALKTHROUGHS_STORAGE_KEY, 'off');
  } catch {
    // Not remembered: stays as it was.
  }
}

/**
 * The 3D walkthroughs (features/wall/intro): the walk-in intro on a browser's
 * first visit (never over a share link or for reduced motion; seen once
 * it ends or is skipped), and the walk to newly picked albums. Picking
 * albums goes through `onFiltersChange`, which starts a walk when the
 * wall is up and applies the pick once the walk has lifted off it.
 */
export function useWalkthroughs(input: {
  filters: ActiveFilters;
  setFilters: (next: ActiveFilters) => void;
  /** The page opened on a share link: no intro. */
  shareLink: boolean;
  /** The wall is up, so the 3D can warm up while the page is idle. */
  wallReady: boolean;
}): {
  /** Where the wall publishes itself for the walkthroughs. */
  walkSourceRef: MutableRefObject<(() => IntroWallSource | null) | null>;
  walk: WalkRequest | null;
  /** The 2D wall is hidden under a walkthrough. */
  walkHidesWall: boolean;
  /** Albums picked while a switch lifts off: the picker shows them straight away. */
  pendingFilters: ActiveFilters | null;
  /** A switch is walking to its albums: the picker waits until it arrives. */
  walkLocked: boolean;
  /**
   * A switch is standing on its first frame while the albums picked lay
   * out and both walls' photos come in: a small "Loading…" shows over it.
   */
  walkLoading: boolean;
  onFiltersChange: (next: ActiveFilters) => void;
  replayIntro: () => void;
  walkHandlers: {
    onReady: () => void;
    onLifted: () => void;
    onMoving: () => void;
    onCommitted: () => void;
    onDone: () => void;
  };
} {
  const { filters, setFilters, shareLink, wallReady } = input;
  const walkSourceRef = useRef<(() => IntroWallSource | null) | null>(null);
  const walkIdRef = useRef(0);
  const [walk, setWalk] = useState<WalkRequest | null>(() => {
    if (typeof window === 'undefined') return null;
    let seen = false;
    try {
      seen = window.localStorage.getItem(INTRO_SEEN_STORAGE_KEY) !== null;
    } catch {
      seen = false;
    }
    const play = shouldPlayIntro({ seen, shareLink, reducedMotion: prefersReducedMotion() });
    return play ? { id: ++walkIdRef.current, kind: 'intro' } : null;
  });
  // Hidden from the intro's start, and from a switch's first frame (which
  // matches the wall exactly).
  const [walkHidesWall, setWalkHidesWall] = useState(walk !== null);
  const pendingFiltersRef = useRef<ActiveFilters | null>(null);
  const [pendingFilters, setPendingFilters] = useState<ActiveFilters | null>(null);
  const [walkLocked, setWalkLocked] = useState(false);
  // The walk in hand has started to move (a switch stands still until its photos are in).
  const [walkMoving, setWalkMoving] = useState(false);

  const finishWalk = useCallback(() => {
    if (walk?.kind === 'intro') {
      try {
        window.localStorage.setItem(INTRO_SEEN_STORAGE_KEY, '1');
      } catch {
        // Not remembered: it plays again next visit.
      }
    }
    setWalk(null);
    setWalkHidesWall(false);
    setWalkLocked(false);
  }, [walk]);

  // Once the wall is up, ready the 3D for walking between galleries while
  // the page is idle, so the first walk starts promptly.
  useEffect(() => {
    if (!wallReady || !walkthroughsEnabled()) return undefined;
    const warm = () => {
      const source = walkSourceRef.current?.();
      if (source && source.packed.packedPhotoCount > 0) prewarmWalks(source);
    };
    if ('requestIdleCallback' in window) {
      const handle = window.requestIdleCallback(warm, { timeout: 4000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = setTimeout(warm, 2000);
    return () => clearTimeout(timer);
  }, [wallReady]);

  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const onFiltersChange = useCallback(
    (next: ActiveFilters) => {
      const changed =
        JSON.stringify(toQueryFilters(next)) !== JSON.stringify(toQueryFilters(filtersRef.current));
      const showing = walkSourceRef.current?.() ?? null;
      if (walk !== null) {
        // Arriving at the last pick: nothing changes until the walk ends.
        if (walkLocked) return;
        // Still on the old wall: the walk heads for the new pick instead.
        if (walk.kind === 'switch' && pendingFiltersRef.current) {
          pendingFiltersRef.current = next;
          setPendingFilters(next);
          return;
        }
        // Walking on while the albums load: these load instead, and the
        // walk goes on until they're there.
      }
      // Other albums, with the wall up: walk to them, loading them on the way.
      if (changed && showing && walk === null && walkthroughsEnabled()) {
        pendingFiltersRef.current = next;
        setPendingFilters(next);
        setWalkMoving(false);
        setWalk({
          id: ++walkIdRef.current,
          kind: 'switch',
          direction: SWITCH_DIRECTIONS[Math.floor(Math.random() * SWITCH_DIRECTIONS.length)]!,
          fromKey: showing.selectionKey,
        });
        return;
      }
      setFilters(next);
    },
    [walk, walkLocked, setFilters],
  );

  const applyPendingFilters = useCallback(() => {
    const next = pendingFiltersRef.current;
    pendingFiltersRef.current = null;
    setPendingFilters(null);
    if (next) setFilters(next);
  }, [setFilters]);

  const replayIntro = useCallback(() => {
    setWalk({ id: ++walkIdRef.current, kind: 'intro' });
    setWalkHidesWall(true);
  }, []);

  return {
    walkSourceRef,
    walk,
    walkHidesWall,
    pendingFilters,
    walkLocked,
    walkLoading: walk?.kind === 'switch' && !walkMoving,
    onFiltersChange,
    replayIntro,
    walkHandlers: {
      onReady: () => setWalkHidesWall(true),
      onLifted: applyPendingFilters,
      onMoving: () => setWalkMoving(true),
      onCommitted: () => setWalkLocked(true),
      onDone: finishWalk,
    },
  };
}
