// The walk-in intro plays on a browser's first visit, and switching albums
// walks to them in 3D; every Playwright context starts as a first visit.
// Specs about the wall start as returning visitors with the walk between
// albums turned off (it's on by default), so album switches fade instead
// and don't wait on 3D drawn in software; playwright/wall-intro.spec.ts and
// playwright/wall-walk.spec.ts turn it back on.

export const INTRO_SEEN_KEY = 'photo-wall.intro-seen.v1';
export const WALKTHROUGHS_KEY = 'photo-wall.walkthroughs.v1';

export function introSeenState(baseURL: string): {
  cookies: [];
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
} {
  return {
    cookies: [],
    origins: [
      {
        origin: new URL(baseURL).origin,
        localStorage: [
          { name: INTRO_SEEN_KEY, value: '1' },
          { name: WALKTHROUGHS_KEY, value: 'off' },
        ],
      },
    ],
  };
}
