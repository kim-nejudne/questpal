// The demo's JSON calls through the `/api/*` rewrite (spec §4.2). A 503 `{paused: true}` means the
// demo is off or capped, and every demo screen then sends the visitor to `/demo/paused`.

export const PAUSED_PATH = '/demo/paused';

export type ApiReply = { status: number; body: unknown };

export async function demoApi(path: string, init?: RequestInit): Promise<ApiReply> {
  const res = await fetch(`/api/demo/${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

export const isPaused = (r: ApiReply) =>
  r.status === 503 && (r.body as { paused?: unknown } | null)?.paused === true;

/** Whether a 400 `{error: 'invalid_body', fields}` names this field. */
export const fieldRejected = (r: ApiReply, field: string) =>
  r.status === 400 &&
  ((r.body as { fields?: unknown } | null)?.fields as unknown[])?.includes(field);
