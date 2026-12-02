import { useEffect, useRef, useState } from 'react';
import type { WallSpacing } from '../../../../../shared/api/curation.js';
import type { SwitchDirection } from './introPath.js';
import { introSprites, type IntroSprite, type IntroWallSource } from './introSprites.js';
import { INTRO_TUNING } from './introTuning.js';
import type { WallWalkScene, WalkWall } from './wallWalkScene.js';

/** A 3D walkthrough to play over the wall: the walk-in intro, or a walk to newly picked albums. */
export type WalkRequest =
  | { id: number; kind: 'intro' }
  | {
      id: number;
      kind: 'switch';
      direction: SwitchDirection;
      /** The albums showing as the walk starts: the new ones are whatever comes next. */
      fromKey: string;
    };

/** Has the wall laid out and measured its screen? */
function settled(source: IntroWallSource | null): source is IntroWallSource {
  return (
    source !== null &&
    source.packed.packedPhotoCount > 0 &&
    source.viewport.width > 0 &&
    source.viewport.height > 0
  );
}

/**
 * A gallery's view and the wall around it, as the 2D wall draws it (out
 * past the column between galleries, which stands a screen and a half
 * along). On a switch (`walk`), the frames in the view stand off the wall;
 * the rest of the wall (`far`) is painted flat.
 */
function wallOf(source: IntroWallSource, walk = false): WalkWall {
  const T = INTRO_TUNING;
  const region = {
    across: T.regionScreensAcross,
    // Up to the cornice, where the glass vault springs.
    above: T.wallAboveEyeMeters / T.endViewHeightMeters,
    below: T.regionScreensBelow,
  };
  if (!walk) return { sprites: introSprites(source, region), zoom: source.zoom };
  const halfX = (T.switchNearScreens.across / 2) * source.viewport.width;
  const halfY = (T.switchNearScreens.high / 2) * source.viewport.height;
  /** How far a sprite's middle is from the view's (screen px at its zoom), and its half size there. */
  const offset = (sprite: IntroSprite, zoom: number) => {
    const rect = sprite.frame ?? sprite;
    return {
      x: Math.abs((rect.x + rect.width / 2) * zoom - source.viewport.width / 2),
      y: Math.abs((rect.y + rect.height / 2) * zoom - source.viewport.height / 2),
      w: (rect.width * zoom) / 2,
      h: (rect.height * zoom) / 2,
    };
  };
  const own = introSprites(source, region);
  const inView = (sprite: IntroSprite) => {
    const at = offset(sprite, source.zoom);
    return at.x <= halfX && at.y <= halfY;
  };
  const near = own.filter(inView);
  // At its own size the rest of the wall carries straight on from the view.
  // Magnified (about the view's middle), only frames clear of the view hang:
  // the nearer ones are larger copies of the view's own.
  const farZoom = source.zoom * T.switchFarScale;
  const far =
    T.switchFarScale === 1
      ? own.filter((sprite) => !inView(sprite))
      : introSprites(source, region, T.switchFarScale).filter((sprite) => {
          const at = offset(sprite, farZoom);
          return at.x - at.w > halfX || at.y - at.h > halfY;
        });
  return { sprites: [...near, ...far.map((sprite) => ({ ...sprite, far: true }))], zoom: source.zoom };
}

/**
 * Run `then` once the wall's source passes `check` and has stayed put for
 * two frames, or `giveUp` if it hasn't within the tuning's give-up time.
 */
function whenSettled(
  getSource: () => IntroWallSource | null,
  check: (source: IntroWallSource) => boolean,
  then: (source: IntroWallSource) => void,
  giveUp: () => void,
): () => void {
  let frame = 0;
  let stable = 0;
  let last: { packed: unknown; x: number; y: number; zoom: number } | null = null;
  const timer = window.setTimeout(() => {
    cancelAnimationFrame(frame);
    giveUp();
  }, INTRO_TUNING.giveUpSeconds * 1000);
  const poll = () => {
    const source = getSource();
    // Held still for a few frames (same layout, same view), so the wall has
    // centered on where it opens: its featured photo, if it has one.
    const now = source ? { packed: source.packed, x: source.camera.x, y: source.camera.y, zoom: source.zoom } : null;
    const same =
      now !== null && last !== null && now.packed === last.packed && now.x === last.x && now.y === last.y && now.zoom === last.zoom;
    last = now;
    stable = settled(source) && check(source) && same ? stable + 1 : 0;
    if (stable >= 3 && source) {
      window.clearTimeout(timer);
      then(source);
    } else frame = requestAnimationFrame(poll);
  };
  frame = requestAnimationFrame(poll);
  return () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(timer);
  };
}

/**
 * Build a gallery switch's 3D scene once, out of sight, while the page is
 * idle: it compiles the 3D's shaders ahead of time, so the first walk
 * starts promptly.
 */
export function prewarmWalks(source: IntroWallSource): void {
  const wallElement = document.querySelector('[data-testid=wall-canvas]');
  const wallColor = wallElement ? getComputedStyle(wallElement).backgroundColor : '#14110f';
  void import('./wallWalkScene.js').then(({ WallWalkScene }) =>
    WallWalkScene.prewarm({
      from: wallOf(source, true),
      viewport: source.viewport,
      pixelRatio: source.pixelRatio,
      wallColor,
      tuning: INTRO_TUNING,
      script: { kind: 'switch', direction: 'right' },
    }),
  );
}

/**
 * The 3D walkthroughs over the 2D wall: the walk-in intro on a first visit,
 * and the walk to a new gallery when the visitor picks other albums. It
 * sits over the wall (which hides while it plays), with the window's light
 * over it as over the wall, and takes over in a cut at each end. Any
 * click, key or scroll skips to the end.
 */
export function WallWalkthrough({
  request,
  getSource,
  spacing,
  onReady,
  onLifted,
  onMoving,
  onCommitted,
  onDone,
}: {
  request: WalkRequest;
  /** The 2D wall as it stands now, or null while it isn't up. */
  getSource: () => IntroWallSource | null;
  spacing: WallSpacing;
  /** The walkthrough's first frame is up: the 2D wall hides. */
  onReady: () => void;
  /** Lifted off the wall: a switch's new albums can load underneath. */
  onLifted: () => void;
  /** A switch has everything it will show and starts to move. */
  onMoving?: () => void;
  /** A switch's new albums are placed: it walks to them now, whatever is picked next. */
  onCommitted?: () => void;
  onDone: () => void;
}): JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<WallWalkScene | null>(null);
  const callbacks = useRef({ getSource, onReady, onLifted, onMoving, onCommitted, onDone });
  callbacks.current = { getSource, onReady, onLifted, onMoving, onCommitted, onDone };
  const [phase, setPhase] = useState<'waiting' | 'loading' | 'walking'>('waiting');
  /** A switch has everything it will show and is moving (it stands still until then). */
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const cancels: Array<() => void> = [];
    const begin = (source: IntroWallSource) => {
      if (cancelled || !stageRef.current) return;
      setPhase('loading');
      const from = wallOf(source, request.kind === 'switch');
      const wallElement = document.querySelector('[data-testid=wall-canvas]');
      // The wall's own color under its CSS background's light and texture.
      const wallColor = wallElement ? getComputedStyle(wallElement).backgroundColor : '#14110f';
      // The 2D wall is out of sight under the 3D: a switch's new albums can
      // take its place. Once.
      let covered = false;
      const cover = () => {
        if (covered) return;
        covered = true;
        callbacks.current.onLifted();
        if (request.kind !== 'switch') return;
        // The new albums load and lay out underneath: hang them once they settle.
        cancels.push(
          whenSettled(
            () => callbacks.current.getSource(),
            (next) => next.selectionKey !== request.fromKey,
            (next) => {
              callbacks.current.onCommitted?.();
              sceneRef.current?.setDestination(wallOf(next, true));
            },
            // The new wall never laid out: cut to the 2D wall as it is.
            () => sceneRef.current?.finish(),
          ),
        );
      };
      void import('./wallWalkScene.js').then(({ WallWalkScene }) => {
        if (cancelled || !stageRef.current) return;
        sceneRef.current = new WallWalkScene({
          container: stageRef.current,
          from,
          viewport: source.viewport,
          pixelRatio: source.pixelRatio,
          wallColor,
          tuning: INTRO_TUNING,
          script: request.kind === 'intro' ? { kind: 'intro' } : { kind: 'switch', direction: request.direction },
          onReady: () => {
            // The 3D carries on from here; the 2D wall hides as it is.
            setPhase('walking');
            callbacks.current.onReady();
            if (request.kind !== 'switch') return;
            // The frame after the 2D wall is hidden, the new albums start
            // taking its place, while the walk stands still.
            const whenHidden = () => {
              if (cancelled || covered) return;
              const hidden = document.querySelector('[data-testid=wall-shell]')?.getAttribute('data-walkthrough') === 'playing';
              if (hidden) hiddenFrame = requestAnimationFrame(cover);
              else hiddenFrame = requestAnimationFrame(whenHidden);
            };
            let hiddenFrame = requestAnimationFrame(whenHidden);
            cancels.push(() => cancelAnimationFrame(hiddenFrame));
          },
          // Lifted (or skipped) without that: now.
          onLifted: cover,
          onMoving: () => {
            setMoving(true);
            callbacks.current.onMoving?.();
          },
          onDone: () => callbacks.current.onDone(),
        });
      });
    };
    if (request.kind === 'intro') {
      // No wall to walk up to: the intro doesn't play.
      cancels.push(whenSettled(() => callbacks.current.getSource(), () => true, begin, () => callbacks.current.onDone()));
    } else {
      const source = callbacks.current.getSource();
      if (settled(source)) begin(source);
      else {
        // No wall to walk away from: just switch.
        callbacks.current.onLifted();
        callbacks.current.onDone();
      }
    }
    return () => {
      cancelled = true;
      for (const cancel of cancels) cancel();
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
    // One walkthrough per request; callbacks are read through a ref.
  }, [request.id]);

  const skip = () => {
    if (sceneRef.current) sceneRef.current.finish();
    else {
      callbacks.current.onLifted();
      callbacks.current.onDone();
    }
  };
  const skipRef = useRef(skip);
  skipRef.current = skip;
  useEffect(() => {
    // A resized window would need a different end view: skip to the wall.
    const onKey = () => skipRef.current();
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onKey);
    };
  }, []);

  return (
    <>
      <div
        className="wall-walk__stage"
        ref={stageRef}
        data-testid="wall-intro"
        data-intro-phase={phase}
        data-walk-kind={request.kind}
        data-walk-direction={request.kind === 'switch' ? request.direction : undefined}
        data-walk-moving={request.kind === 'switch' ? String(moving) : undefined}
      />
      {spacing !== 'none' && (
        <div className="wall-sunlight wall-walk__light" aria-hidden="true">
          <div className="wall-sunlight__window">
            <div className="wall-sunlight__panes" />
          </div>
        </div>
      )}
      <button
        type="button"
        className="wall-walk__skip"
        aria-label="Skip to the wall"
        data-testid="wall-intro-skip"
        onPointerDown={(event) => {
          event.stopPropagation();
          skip();
        }}
        onWheel={skip}
      />
    </>
  );
}
