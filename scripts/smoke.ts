// HTTP smoke check against any deployment: `pnpm smoke <base-url> [--api-only]`.
// Checks /api/health, /api/health/db (one `select 1`) and, unless --api-only (the API container alone, scripts/docker-smoke.sh),
// the landing page. Exits non-zero on the first failure.
const [base, flag] = process.argv.slice(2);
if (!base || !/^https?:\/\//.test(base) || (flag && flag !== '--api-only')) {
  console.error('usage: pnpm smoke <base-url> [--api-only]');
  process.exit(2);
}
const url = (path: string) => new URL(path, base).href;

async function check(name: string, path: string, ok: (res: Response, body: string) => boolean) {
  const res = await fetch(url(path), { redirect: 'follow', signal: AbortSignal.timeout(10_000) });
  const body = await res.text();
  if (!ok(res, body)) {
    // Status and type only: an error page from a real deployment could echo request data.
    throw new Error(`${name}: ${res.status} ${res.headers.get('content-type')}`);
  }
  console.log(`ok   ${name}`);
}

try {
  await check('/api/health answers {ok: true}', '/api/health', (res, body) => {
    try {
      return res.ok && JSON.parse(body).ok === true;
    } catch {
      return false;
    }
  });
  await check('/api/health/db answers {ok: true, db: true}', '/api/health/db', (res, body) => {
    try {
      return res.ok && JSON.parse(body).db === true;
    } catch {
      return false;
    }
  });
  if (flag !== '--api-only') {
    await check(
      'landing page is QuestPal HTML',
      '/',
      (res, body) =>
        res.ok &&
        /text\/html/.test(res.headers.get('content-type') ?? '') &&
        body.includes('<title>QuestPal'),
    );
  }
} catch (err) {
  console.error(`FAIL ${(err as Error).message}`);
  process.exit(1);
}
