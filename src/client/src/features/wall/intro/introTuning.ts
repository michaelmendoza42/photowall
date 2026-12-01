// Every knob of the walk-in intro in one place, for tweaking by eye.

export const INTRO_TUNING = {
  /** Looking up at the glass ceiling before tilting down, in seconds. */
  lookUpSeconds: 0.6,
  /** Tilting down from the ceiling to the wall, in seconds. */
  tiltSeconds: 1.8,
  /**
   * How far up the view starts, in degrees above level: low enough that
   * the wall still fills at least the bottom half of the screen, with the
   * glass ceiling above it (the cornice is about 34° up from the start).
   */
  lookUpDegrees: 30,
  /** The glide up to the wall after tilting down, in seconds (about 2 to 4 feels right). */
  walkSeconds: 3,
  /**
   * How much of the wall is on screen at the end, as meters of wall per
   * screen height: the smaller, the bigger the wall feels. The end view is
   * the 2D wall's opening view, so this sets the wall's physical scale.
   */
  endViewHeightMeters: 4,
  /** Vertical field of view, in degrees. */
  fovDegrees: 50,
  /** How much farther back the walk starts than it ends. */
  startDistanceFactor: 2.2,
  /** How far the wall rises above eye level to its cornice, where the glass vault springs, in meters. */
  wallAboveEyeMeters: 6.5,
  /** The glass vault's radius: it arches from the wall's top over the visitor, in meters. */
  vaultRadiusMeters: 6,
  /** Wall built around the opening view, in screens: across, and below eye level (up reaches the cornice). */
  regionScreensAcross: 3.4,
  regionScreensBelow: 1.4,
  /**
   * Over this last share of the walk, frame depth, light and the
   * 3D wall surface ease to nothing, so the last frame is the flat 2D wall.
   */
  flattenShare: 0.25,
  /**
   * The hall curves round toward the visitor as it goes, with about this
   * radius (meters), so looking down it the wall bends across the view and
   * the hall never seems to end. It straightens as the view flattens.
   */
  hallCurveRadiusMeters: 60,
  /** How far frames stand off the wall, per unit of the 2D frame depth, in meters. */
  frameDepthMeters: 0.03,
  /** How much the 3D light shades the wall and frames before flattening (0 none, 1 all). */
  lightStrength: 0.55,
  /**
   * Switching galleries: the view lifts into 3D and moves along one arc to
   * the new gallery's view: back from the wall and in again, deeper the
   * longer the new albums take to load. About 4.5 seconds when they're
   * ready straight away.
   */
  switchLiftSeconds: 0.35,
  /** Seconds a quick switch takes, from the old view to the new. */
  switchQuickSeconds: 4.5,
  /**
   * A switch hangs the 2D wall's own frames only around the views it starts
   * and ends on (this many screens across and high)...
   */
  switchNearScreens: { across: 1.1, high: 1.1 },
  /**
   * ...and the rest of the wall this much larger. At 1 it's the wall at its
   * own size, carrying straight on from the view. Larger means fewer frames
   * to load and a wall that fills more of the hall, but a magnified wall
   * can't meet the view: its frames next to the view are larger copies of
   * the view's own and are left off, which leaves bare wall round the view.
   */
  switchFarScale: 1,
  /** Walking pace along the wall, in view widths a second. */
  switchWalkScreensPerSecond: 1.7,
  /** Seconds to get up to walking pace from the start. */
  switchRampSeconds: 1.4,
  /** How deep the arc is, as a share of its length: for a quick switch... */
  switchArcShallow: 0.14,
  /** ...and for a walk `switchArcDeepAfter` times as long, or longer. */
  switchArcDeep: 0.36,
  switchArcDeepAfter: 2.5,
  /** The furthest back from the 2D view the arc goes, in meters (the hall is about 12 across). */
  switchArcMaxMeters: 7,
  /**
   * The 2D wall carries the start of the walk (zooming out and panning, which
   * on a flat wall looks the same) until the 3D is up, for at most this many
   * seconds; past that it holds still and the 3D carries on from there.
   */
  switchFlatLeadSeconds: 1,
  /**
   * How far the visitor turns to face down the hall at walking pace, in
   * degrees (90 is straight along it): they face the way they walk, turning
   * with their speed, and turn in to the new gallery's view as they arrive.
   */
  switchGlanceDegrees: 75,
  /**
   * Along the wall, the column between two galleries stands this many view
   * widths from the middle of the new gallery's view, and at least this far
   * ahead of the visitor when it goes up (so the old gallery runs a screen
   * past the view's edge before it ends, more the longer the walk).
   */
  switchColumnScreens: 1.5,
  /** The least distance between two galleries' views along the wall, in meters, so the walk isn't a shuffle. */
  switchMinSideMeters: 5,
  /**
   * A switch stands still on its first frame (which is the 2D wall) until
   * everything it will show is in: the old gallery's photos, the new albums
   * hung past the column, and theirs. Then nothing arrives while it walks.
   * For at most this many seconds; after that it walks anyway.
   */
  switchHoldSeconds: 6,
  /** Longest to wait for the photos in view to load before starting anyway, in seconds. */
  maxWaitSeconds: 1.5,
  /**
   * Longest to wait for a wall to lay out (the one the intro walks up to,
   * or a switch's new albums) before giving up on the walk and cutting
   * straight to the 2D wall, in seconds.
   */
  giveUpSeconds: 8,
} as const;

export type IntroTuning = typeof INTRO_TUNING;
