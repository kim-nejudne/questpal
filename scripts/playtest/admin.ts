// F37: /admin at 390×844 (F78: trace search, generation runs, sent invites and revoke, cache rate; B17: overview down). Signed out against the real dev API (401). The admin states are
// route-mocked: the dev API's in-memory database has no account (admin.test.ts covers the API, and
// that a switch pauses the demo at once). /api/health/db is the real dev API's.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

async function layout(page: Page, what: string): Promise<void> {
  const l = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    smallTargets: [...document.querySelectorAll('main a, main button')]
      .map((el) => [el.textContent?.trim(), el.getBoundingClientRect()] as const)
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([name]) => name),
  }));
  assert.ok(l.scrollWidth <= 390, `${what}: no horizontal scroll (${l.scrollWidth})`);
  assert.deepEqual(l.smallTargets, [], `${what}: every target is at least 48×48`);
}

export default async function admin(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/admin');
  const page = phone.page;

  // Signed out, through the real API: a way to the login page, no numbers.
  await page.getByText('Log in to see this page.').waitFor();
  assert.equal(
    await page.getByRole('link', { name: 'Go to login' }).getAttribute('href'),
    '/login',
  );
  await layout(page, '/admin signed out');

  // A parent's session (mocked 403).
  await page.route('**/api/admin/overview', (r) => r.fulfill({ status: 403, json: {} }));
  await page.reload();
  await page.getByText('This page is for the QuestPal admin.').waitFor();
  await page.unrouteAll();

  // Signed in as the admin (mocked).
  const flags = { demo_enabled: false, family_enabled: false, generation_enabled: false };
  const sent: unknown[] = [];
  await page.route('**/api/admin/overview', (r) =>
    r.fulfill({
      json: {
        spend: [
          {
            category: 'demo',
            caps: [
              { period: 'lifetime', spentUsd: 4.2, capUsd: 45 },
              { period: 'monthly', spentUsd: 6.1, capUsd: 7.5 },
              { period: 'daily', spentUsd: 0.4, capUsd: 1.5 },
            ],
          },
          { category: 'family', caps: [{ period: 'lifetime', spentUsd: 0, capUsd: 25 }] },
          { category: 'testing', caps: [{ period: 'lifetime', spentUsd: 2.5, capUsd: 19 }] },
          { category: 'reserve', caps: [{ period: 'lifetime', spentUsd: 0, capUsd: 3 }] },
        ],
        demoToday: { sessions: 5, completions: 3, flags: 1 },
        flags,
        cache: [
          { window: '1h', calls: 3, rate: 0.47 },
          { window: '24h', calls: 40, rate: 0.62 },
        ],
      },
    }),
  );
  // F78's lists: two runs, and one waiting and one used invite (revoke drops the waiting one).
  await page.route('**/api/admin/generation-runs', (r) =>
    r.fulfill({
      json: [
        { id: 'run-2', category: 'family', status: 'failed', costUsd: 0.02, createdAt: '2026-12-06T12:00:00Z', finishedAt: null, steps: 1, error: 'api_529' }, // prettier-ignore
        { id: 'run-1', category: 'reserve', status: 'stored', costUsd: 0.5, createdAt: '2026-12-05T12:00:00Z', finishedAt: '2026-12-05T12:05:00Z', steps: 8, error: null }, // prettier-ignore
      ],
    }),
  );
  let invites = [
    { id: '00000000-0000-4000-8000-0000000000a2', family: { id: 'f1', members: ['ann@example.test'] }, createdAt: '2026-12-05T12:00:00Z', expiresAt: '2099-12-12T12:00:00Z', usedAt: null, status: 'pending' }, // prettier-ignore
    { id: '00000000-0000-4000-8000-0000000000a1', family: null, createdAt: '2026-11-01T12:00:00Z', expiresAt: '2026-11-08T12:00:00Z', usedAt: '2026-11-02T12:00:00Z', status: 'used' }, // prettier-ignore
  ];
  const revoked: string[] = [];
  await page.route('**/api/admin/invites', (r) => r.fulfill({ json: invites }));
  await page.route('**/api/admin/invites/*', (r) => {
    const id = r.request().url().split('/').pop()!;
    revoked.push(`${r.request().method()} ${id}`);
    invites = invites.filter((i) => i.id !== id);
    return r.fulfill({ status: 204 });
  });
  await page.route('**/api/admin/families', (r) =>
    r.fulfill({ json: [{ id: 'f1', name: 'ann', members: ['ann@example.test'] }] }),
  );
  const searches: string[] = [];
  await page.route(
    (u) => u.pathname === '/api/admin/traces',
    (r) => {
      const q = new URL(r.request().url()).searchParams;
      searches.push(q.toString());
      if (q.get('turn') === 'nope') return r.fulfill({ status: 400, json: { error: 'invalid_query' } }); // prettier-ignore
      return r.fulfill({
        json: [
          { id: 'call-1', createdAt: '2026-12-06T12:00:00Z', category: 'demo', purpose: 'dm', model: 'claude-sonnet-5-5', turnId: 'turn-1', generationRunId: null, evalRunId: null, inputTokens: 600, cacheWriteTokens: 100, cacheReadTokens: 300, outputTokens: 80, costUsd: 0.0042, ttftMs: 900, totalMs: 2100, stopReason: null, error: 'api_529', tools: ['roll_check'], rejections: [], verdicts: [{ stage: 'output', verdict: 'pass' }], retrievedFacts: 0 }, // prettier-ignore
        ],
      });
    },
  );
  await page.route('**/api/admin/flags', (r) => {
    const body = r.request().postDataJSON() as { key: keyof typeof flags; value: boolean };
    sent.push(body);
    flags[body.key] = body.value;
    return r.fulfill({ json: body });
  });
  await page.reload();

  const demo = page.getByRole('button', { name: 'Demo' });
  await demo.waitFor();
  assert.equal(await demo.getAttribute('aria-pressed'), 'false');
  assert.match((await demo.textContent()) ?? '', /Demo.*OFF/);
  await page.getByText('$6.100 / $7.500 · 81%').waitFor();
  assert.equal(await page.locator('.admin-bar [data-high]').count(), 1, 'one cap at 80% or more');
  await page.getByText('OK', { exact: true }).waitFor(); // the real /api/health/db
  for (const [label, n] of [
    ['Sessions', '5'],
    ['Completions', '3'],
    ['Flags', '1'],
  ])
    assert.equal(await page.locator(`dt:text-is("${label}") + dd`).textContent(), n);
  // The live cache hit rate.
  assert.equal(await page.locator('dt:text-is("Last hour") + dd').textContent(), '47%');
  assert.equal(await page.locator('dt:text-is("Last 24 hours") + dd').textContent(), '62%');
  await layout(page, '/admin');
  await h.screenshot('admin-off');

  // F78: trace search by category and error; a bad id says what to fix.
  await page.getByLabel('Category').selectOption('demo');
  await page.getByLabel('Error (any, or a code)').fill('any');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByText('error api_529').waitFor();
  await page.getByText('in 600 · cache write 100 · cache read 300 · out 80', { exact: false }).waitFor(); // prettier-ignore
  await page.getByText('tools roll_check').waitFor();
  assert.equal(searches.at(-1), 'category=demo&error=any');
  await page.getByLabel('Turn id').fill('nope');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('status').filter({ hasText: 'Check the filters' }).waitFor();
  await page.getByLabel('Turn id').fill('');
  await layout(page, '/admin traces');
  await page.getByRole('heading', { name: 'Trace search' }).scrollIntoViewIfNeeded();
  await h.screenshot('admin-traces');

  // Generation runs, newest first, the failed one with its code.
  await page.getByText('Family · failed').waitFor();
  await page.getByText('1 step · error api_529 · not finished').waitFor();
  await page.getByText('Library · stored').waitFor();

  // Sent invites: revoke the waiting one; the used one has no button.
  await page.getByText(/Second parent for ann@example\.test · Waiting/).waitFor();
  await page.getByText(/New family · Used/).waitFor();
  assert.equal(await page.getByRole('button', { name: /^Revoke/ }).count(), 1);
  // Revoke asks first (focus moves to the warning); Cancel gives focus back, then confirm.
  const revoke = page.getByRole('button', { name: /^Revoke the invite sent .*ann@example\.test/ });
  await revoke.click();
  await page.getByText('Revoke this link? Whoever has it can no longer join.', { exact: false }).waitFor(); // prettier-ignore
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.startsWith('Revoke this link?')), true); // prettier-ignore
  await layout(page, '/admin revoke confirm');
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Revoke the invite')), true); // prettier-ignore
  assert.deepEqual(revoked, [], 'Cancel revokes nothing');
  await revoke.click();
  await h.screenshot('admin-revoke-confirm');
  await page.getByRole('button', { name: 'Yes, revoke' }).click();
  await page.getByRole('status').filter({ hasText: 'Invite revoked. Its link no longer works.' }).waitFor(); // prettier-ignore
  assert.deepEqual(revoked, ['DELETE 00000000-0000-4000-8000-0000000000a2']);
  assert.equal(await page.getByRole('button', { name: /^Revoke/ }).count(), 0);
  await page.getByRole('heading', { name: 'Sent invites' }).scrollIntoViewIfNeeded();
  await h.screenshot('admin-invites-sent');

  // The demo switch: on, with the state in words, then off again.
  await demo.click();
  await page.getByRole('status').filter({ hasText: 'Demo is now ON.' }).waitFor();
  assert.equal(await demo.getAttribute('aria-pressed'), 'true');
  assert.match((await demo.textContent()) ?? '', /Demo.*ON/);
  await h.screenshot('admin-on');
  await demo.click();
  await page.getByRole('status').filter({ hasText: 'Demo is now OFF.' }).waitFor();
  assert.equal(await demo.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(sent, [
    { key: 'demo_enabled', value: true },
    { key: 'demo_enabled', value: false },
  ]);

  // A failed change says so and keeps the switch as the server has it.
  await page.route('**/api/admin/flags', (r) => r.fulfill({ status: 500, json: {} }));
  await page.getByRole('button', { name: 'Family play' }).click();
  await page.getByRole('status').filter({ hasText: 'Couldn’t change Family play.' }).waitFor();
  assert.equal(
    await page.getByRole('button', { name: 'Family play' }).getAttribute('aria-pressed'),
    'false',
  );

  // F38: export a finished demo session as the replay file (built in the browser from the API's
  // view and trace; replay.test.ts covers the mapping).
  const replayFile = JSON.parse(readFileSync('apps/web/public/replays/demo.json', 'utf8')) as { trace: unknown }; // prettier-ignore
  const id = '00000000-0000-4000-8000-000000000001';
  await page.route(
    '**/api/admin/demo-sessions',
    (r) =>
    r.fulfill({ json: [{ id, oneShotId: 'test-oneshot', endedAt: '2027-03-10T12:00:00Z', turns: 1 }] }), // prettier-ignore
  );
  await page.route(`**/api/admin/demo-sessions/${id}`, (r) =>
    r.fulfill({
      json: {
        view: {
          heroId: 'wren',
          companionId: 'pip',
          ageGroup: '9-10',
          turnInFlight: false,
          ended: true,
          state: { heroes: [{ id: 'wren', name: 'Wren' }, { id: 'pip', name: 'Pip' }], campaign: { meta: { title: 'Test', themeId: 'fantasy' }, items: [], archetypes: [], monsters: [], locations: [], npcs: [] } }, // prettier-ignore
          transcript: [{ turnId: 'fixture-1', round: 1, actions: [], narration: 'The end.', choices: [] }], // prettier-ignore
        },
        trace: replayFile.trace,
      },
    }),
  );
  await page.reload();
  const exportButton = page.getByRole('button', { name: /^Export the test-oneshot session/ });
  await exportButton.waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
  assert.equal(download.suggestedFilename(), 'demo.json');
  const file = JSON.parse(readFileSync((await download.path())!, 'utf8')) as { version: number; frames: unknown[] }; // prettier-ignore
  assert.equal(file.version, 1);
  assert.deepEqual(file.frames[0], { at: 0, turnId: 'fixture-1', narration: 'The end.' });
  await page.getByRole('status').filter({ hasText: 'Saved demo.json.' }).waitFor();
  await layout(page, '/admin with replays');
  await h.screenshot('admin-replays');

  // B17: a failed overview says so, and the cards that load their own lists still show.
  await page.route('**/api/admin/overview', (r) => r.fulfill({ status: 500, json: {} }));
  await page.reload();
  await page.getByRole('alert').filter({ hasText: 'Couldn’t load the admin numbers.' }).waitFor();
  await page.getByRole('heading', { name: 'Parent invites' }).waitFor();
  await page.getByText('ann@example.test').first().waitFor();
  await exportButton.waitFor();
  await layout(page, '/admin with the overview down');

  // Expected refusals only: the real 401, the mocked 400, 403 and 500.
  const unexpected = phone.errors.filter((e) => !/status of (400|401|403|500)/.test(e));
  assert.deepEqual(unexpected, [], 'no other console errors');
}
