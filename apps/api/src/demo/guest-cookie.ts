// The guest session cookie (§9.6): the session's random id plus an HMAC of it, httpOnly.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const GUEST_COOKIE = 'qp_guest';
export const GUEST_COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // DECISIONS 45

const mac = (id: string, secret: string) =>
  createHmac('sha256', secret).update(`guest:${id}`).digest('base64url');

export const signGuestId = (id: string, secret: string): string => `${id}.${mac(id, secret)}`;

/** The session id from a `Cookie` header, or null if it is missing or its signature is wrong. */
export function readGuestId(cookieHeader: string | undefined, secret: string): string | null {
  const id = readSigned(cookieHeader, GUEST_COOKIE, (v) => mac(v, secret));
  // Signed ids are always uuids, but keep a malformed one away from the uuid column regardless.
  return id && /^[0-9a-f-]{36}$/.test(id) ? id : null;
}

/**
 * Sessions started today, counted in a second signed cookie (§4.2's 3 a day). shortcut: clearing
 * cookies resets it; F32 adds the per-IP-hash count beside it.
 */
export const PLAYS_COOKIE = 'qp_plays';
const playsMac = (v: string, secret: string) =>
  createHmac('sha256', secret).update(`plays:${v}`).digest('base64url');

/** `day` is the UTC date, `YYYY-MM-DD`. */
export const signPlays = (day: string, n: number, secret: string): string =>
  `${day}_${n}.${playsMac(`${day}_${n}`, secret)}`;

/** Sessions this visitor started on `day`: 0 for a missing, forged or older cookie. */
export function readPlays(cookieHeader: string | undefined, secret: string, day: string): number {
  const v = readSigned(cookieHeader, PLAYS_COOKIE, (x) => playsMac(x, secret));
  const [d, n] = v?.split('_') ?? [];
  return d === day && /^\d+$/.test(n ?? '') ? Number(n) : 0;
}

/** The value before the last `.` of cookie `name`, if the part after it is its MAC. */
function readSigned(
  cookieHeader: string | undefined,
  name: string,
  macOf: (value: string) => string,
): string | null {
  const raw = cookieHeader
    ?.split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  if (!raw) return null;
  const dot = raw.lastIndexOf('.');
  const value = raw.slice(0, dot);
  const given = Buffer.from(raw.slice(dot + 1));
  const want = Buffer.from(macOf(value));
  if (dot < 1 || given.length !== want.length || !timingSafeEqual(given, want)) return null;
  return value;
}
