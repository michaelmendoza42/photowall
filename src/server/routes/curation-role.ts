import type { FastifyRequest } from 'fastify';
import { VIEW_AS_GUEST, VIEW_AS_HEADER } from '../../shared/api/curation.js';
import type { CurationAuth, PresentedTokens } from '../curation/auth.js';
import type { CurationRole } from '../curation/catalog.js';

/**
 * Curator and VIP sessions as cookies. The only place the server reads or
 * writes them; `CurationAuth` works on the tokens inside.
 */
export const CURATOR_COOKIE = 'photo_wall_curator';
/** Marks an authorized guest's browser; valid until the VIP PIN changes. */
export const VIP_COOKIE = 'photo_wall_vip';
const SESSION_MAX_AGE_S = 60 * 60 * 24 * 365;

/** What a request may do. */
export function roleOf(auth: CurationAuth, request: FastifyRequest): CurationRole {
  return auth.roleOf(presentedTokens(request));
}

/**
 * Whose view of the library a request gets: a curator previewing as a
 * guest sees the guest catalog, with curator permissions unchanged.
 */
export function viewRoleOf(auth: CurationAuth, request: FastifyRequest): CurationRole {
  const role = roleOf(auth, request);
  return role === 'curator' && request.headers[VIEW_AS_HEADER] === VIEW_AS_GUEST ? 'viewer' : role;
}

/** The Set-Cookie value that keeps a session. */
export function sessionCookie(role: 'curator' | 'vip', token: string): string {
  return serializeCookie(role === 'curator' ? CURATOR_COOKIE : VIP_COOKIE, token, SESSION_MAX_AGE_S);
}

/** Clears both sessions: Lock and Sign out end whichever this browser has. */
export function logoutCookies(): string[] {
  return [serializeCookie(CURATOR_COOKIE, '', 0), serializeCookie(VIP_COOKIE, '', 0)];
}

function presentedTokens(request: FastifyRequest): PresentedTokens {
  const header = request.headers.cookie;
  return { curator: readCookie(header, CURATOR_COOKIE), vip: readCookie(header, VIP_COOKIE) };
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function serializeCookie(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}
