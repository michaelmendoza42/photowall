// The app's routes, read from the address bar, and the only place that
// writes it. No router library: there are four paths and one parameter.
//
//   /        the wall
//   /hall    the walkable photo hall
//   /curate  the wall, opened on the curator PIN form (unlisted)
//   /vip     the wall, opened on the VIP PIN form (unlisted)
//   ?s=<id>  on the wall: open a share link

import { SHARE_URL_PARAM } from '../../../shared/api/curation.js';

/** Unlisted path that shows the curator PIN form: `/curate`. */
export const CURATOR_ROUTE = '/curate';
/** Unlisted path where a guest enters the VIP PIN: `/vip`. */
export const VIP_ROUTE = '/vip';
/** The walkable photo hall: `/hall`. */
export const HALL_ROUTE = '/hall';

export type PinEntry = 'curator' | 'vip';

export type AppRoute =
  | { view: 'hall' }
  | {
      view: 'wall';
      /** The PIN form the route opens straight onto, if any. */
      pinEntry: PinEntry | null;
      /**
       * The share parameter, if the address carries one (it may be empty,
       * which opens nothing but still stands in for a saved wall spot).
       */
      shareId: string | null;
    };

interface LocationLike {
  pathname: string;
  search: string;
}

export function parseRoute(location: LocationLike): AppRoute {
  const path = location.pathname.replace(/\/+$/, '');
  if (path === HALL_ROUTE) return { view: 'hall' };
  const shareId = new URLSearchParams(location.search).get(SHARE_URL_PARAM);
  return {
    view: 'wall',
    pinEntry: path === CURATOR_ROUTE ? 'curator' : path === VIP_ROUTE ? 'vip' : null,
    shareId,
  };
}

/** The route of the page as it loaded (or as it is now). */
export function currentRoute(): AppRoute {
  if (typeof window === 'undefined') return { view: 'wall', pinEntry: null, shareId: null };
  return parseRoute(window.location);
}

function replaceUrl(change: (url: URL) => void): void {
  const url = new URL(window.location.href);
  change(url);
  window.history.replaceState(window.history.state, '', url.toString());
}

/** Once unlocked, leave the PIN route so a reload is the plain wall. */
export function leavePinRoute(): void {
  replaceUrl((url) => {
    url.pathname = '/';
  });
}

/** Drop an opened share link from the address bar. */
export function clearShareParam(): void {
  replaceUrl((url) => {
    url.searchParams.delete(SHARE_URL_PARAM);
  });
}

/** The link that opens share `id`: this page, with nothing but the share. */
export function shareLinkUrl(id: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set(SHARE_URL_PARAM, id);
  return url.toString();
}
