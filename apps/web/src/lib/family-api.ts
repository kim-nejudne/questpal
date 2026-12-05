// The family dashboard's calls through the `/api/*` rewrite (F54). Same origin: the parent's
// session cookie rides along, and the API takes the family from it.
import type { ApiReply } from './demo-api';

export async function familyApi(
  path: string,
  body?: unknown,
  method?: 'PATCH' | 'DELETE',
): Promise<ApiReply> {
  const res = await fetch(`/api/family${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** The `error` code of a refused call (`wrong_pin`, `pin_locked`, `voice_notice`, …). */
export const errorOf = (r: ApiReply | null): string | undefined =>
  (r?.body as { error?: string } | null)?.error;
