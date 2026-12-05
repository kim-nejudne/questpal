// Better Auth's endpoints through the `/api/*` rewrite (F36). Same origin, so the session cookie rides along.
import type { ApiReply } from './demo-api';

export type SignedIn = { email: string; role: 'admin' | 'parent' };

export async function authApi(path: string, body?: unknown): Promise<ApiReply> {
  const res = await fetch(`/api/auth/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** The signed-in user, or null (no session, or the API is unreachable). */
export async function currentUser(): Promise<SignedIn | null> {
  const r = await authApi('get-session').catch(() => null);
  const user = (r?.body as { user?: SignedIn } | null)?.user;
  return user ? { email: user.email, role: user.role } : null;
}

/** Better Auth's error code (`INVALID_TOKEN`, …) or our limiter's `too_many_tries`. */
export const errorCode = (r: ApiReply): string | undefined => {
  const b = r.body as { code?: unknown; error?: unknown } | null;
  return typeof b?.code === 'string' ? b.code : typeof b?.error === 'string' ? b.error : undefined;
};
