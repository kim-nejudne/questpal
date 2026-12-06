// HTTP smoke check against any deployment: `pnpm smoke <base-url> [--api-only]`.
// Checks /api/health, /api/health/db (one `select 1`), the demo's status and the /lab data, and,
// unless --api-only (the API container alone, scripts/docker-smoke.sh), the landing, /demo and /lab
// pages. Exits non-zero on the first failure.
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

/** A 200 whose JSON body passes `test`. */
const json =
  (test: (body: Record<string, unknown>) => boolean) => (res: Response, body: string) => {
    try {
      return res.ok && test(JSON.parse(body) as Record<string, unknown>);
    } catch {
      return false;
    }
  };

/** A 200 HTML page whose title starts with `title`. */
const page = (title: string) => (res: Response, body: string) =>
  res.ok &&
  /text\/html/.test(res.headers.get('content-type') ?? '') &&
  body.includes(`<title>${title}`);

try {
  await check(
    '/api/health answers {ok: true}',
    '/api/health',
    json((b) => b.ok === true),
  );
  await check('/api/health/db answers {ok: true, db: true}', '/api/health/db', json((b) => b.db === true)); // prettier-ignore
  // Open or paused are both healthy: production starts with the demo switched off.
  await check('/api/demo/status answers {open}', '/api/demo/status', json((b) => typeof b.open === 'boolean')); // prettier-ignore
  await check('/api/lab answers its data', '/api/lab', json((b) => Array.isArray(b.suites) && Array.isArray(b.measurements))); // prettier-ignore
  if (flag !== '--api-only') {
    await check('landing page is QuestPal HTML', '/', page('QuestPal'));
    await check('/demo is the theme pick', '/demo', page('Pick an adventure · QuestPal'));
    await check('/lab is the lab page', '/lab', page('Lab · QuestPal'));
  }
} catch (err) {
  console.error(`FAIL ${(err as Error).message}`);
  process.exit(1);
}
