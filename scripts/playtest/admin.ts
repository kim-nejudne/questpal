// F37: /admin at 390×844. Signed out against the real dev API (401). The admin states are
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
      },
    }),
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
  await layout(page, '/admin');
  await h.screenshot('admin-off');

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

  // Expected refusals only: the real 401, the mocked 403 and 500.
  const unexpected = phone.errors.filter((e) => !/status of (401|403|500)/.test(e));
  assert.deepEqual(unexpected, [], 'no other console errors');
}
