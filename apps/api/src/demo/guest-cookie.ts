// The guest session cookie (§9.6): the session's random id plus an HMAC of it, httpOnly.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const GUEST_COOKIE = 'qp_guest';
export const GUEST_COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // DECISIONS 45

const mac = (id: string, secret: string) =>
  createHmac('sha256', secret).update(`guest:${id}`).digest('base64url');

export const signGuestId = (id: string, secret: string): string => `${id}.${mac(id, secret)}`;

/** The session id from a `Cookie` header, or null if it is missing or its signature is wrong. */
export function readGuestId(cookieHeader: string | undefined, secret: string): string | null {
  const raw = cookieHeader
    ?.split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${GUEST_COOKIE}=`))
    ?.slice(GUEST_COOKIE.length + 1);
  if (!raw) return null;
  const dot = raw.lastIndexOf('.');
  const id = raw.slice(0, dot);
  const given = Buffer.from(raw.slice(dot + 1));
  const want = Buffer.from(mac(id, secret));
  if (dot < 1 || given.length !== want.length || !timingSafeEqual(given, want)) return null;
  // Signed ids are always uuids, but keep a malformed one away from the uuid column regardless.
  return /^[0-9a-f-]{36}$/.test(id) ? id : null;
}
