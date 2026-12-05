// F44: /lab at 390×844 and 1280×800. The empty state comes from the real dev API (its in-memory
// database has no eval runs); the populated view is route-mocked with the API's shape (lab.test.ts
// covers the API). The landing's footer link reaches it; no horizontal scroll, 48 px links.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

export const LAB = {
  suites: [
    {
      suite: 'dm',
      model: 'claude-sonnet-5-5',
      versions: [
        { promptHash: 'b'.repeat(64), runs: 3, lastRunAt: '2026-12-04T10:00:00.000Z', costUsd: 1.31, gitSha: '6362874', scores: { 'tool-accuracy': { value: 0.917, n: 12, ok: true }, 'kid-safety': { value: 1, n: 8, ok: true }, 'classifier-personal-info-recall': { value: 0.85, n: 20, ok: false } } }, // prettier-ignore
        { promptHash: 'a'.repeat(64), runs: 2, lastRunAt: '2026-12-01T10:00:00.000Z', costUsd: 1.2, gitSha: '453e9d0', scores: { 'tool-accuracy': { value: 0.833, n: 12, ok: false } } }, // prettier-ignore
      ],
    },
    {
      suite: 'classifiers',
      model: 'claude-haiku-5-5',
      versions: [{ promptHash: 'c'.repeat(64), runs: 1, lastRunAt: '2026-12-03T10:00:00.000Z', costUsd: 0.03, gitSha: '87fe84d', scores: { 'classifier-false-positives': { value: 0, n: 40, ok: true } } }], // prettier-ignore
    },
  ],
  spend: [
    { category: 'demo', spentUsd: 4.2, capUsd: 45 },
    { category: 'family', spentUsd: 0, capUsd: 25 },
    { category: 'testing', spentUsd: 2.54, capUsd: 19 },
    { category: 'reserve', spentUsd: 0, capUsd: 3 },
  ],
  cache: { days: 7, calls: 52, hitRate: 0.83 },
};

async function layout(page: Page, width: number, what: string): Promise<void> {
  const l = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    smallTargets: [...document.querySelectorAll('main a, main button')]
      .map((el) => [el.textContent?.trim(), el.getBoundingClientRect()] as const)
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([name]) => name),
  }));
  assert.ok(l.scrollWidth <= width, `${what}: no horizontal scroll (${l.scrollWidth})`);
  assert.deepEqual(l.smallTargets, [], `${what}: every target is at least 48×48`);
}

async function populated(page: Page, width: number, what: string): Promise<void> {
  await page.route('**/api/lab', (r) => r.fulfill({ json: LAB }));
  await page.reload();
  await page.getByRole('heading', { level: 2, name: 'Latest scores' }).waitFor();
  const text = await page.locator('main').innerText();
  for (const fact of [
    'dm · sonnet-5.5',
    'classifiers · haiku-5.5',
    'prompt bbbbbbbb',
    'Tool-call accuracy',
    '91.7%',
    '≥ 90%',
    'was 83.3%',
    'Classifier false positives on normal kid input',
    '≤ 5%',
    'History by prompt version',
    '3 runs',
    '$2.540 of $19.000',
    '83% cache hit rate',
  ])
    assert.ok(text.includes(fact), `${what}: shows "${fact}"`);
  assert.equal(await page.locator('.lab-fail').count(), 1, `${what}: one failing score marked`);
  await layout(page, width, what);
  await page.unrouteAll();
}

export default async function lab(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/');
  await phone.page.getByRole('link', { name: '/lab' }).first().click();
  await phone.page.waitForURL('**/lab');
  await phone.page.getByRole('heading', { level: 1, name: 'Lab' }).waitFor();
  assert.equal(await phone.page.title(), 'Lab · QuestPal');

  // The real dev API: no runs yet, the spend totals and no DM calls.
  await phone.page.getByText('No eval runs yet.').waitFor();
  await phone.page.getByText('No DM calls yet').waitFor();
  assert.ok((await phone.page.locator('main').innerText()).includes('of $45.000'));
  await layout(phone.page, 390, 'phone empty');

  await populated(phone.page, 390, 'phone');
  await h.screenshot('lab-phone');

  const desktop = await h.openRole('desktop', 'desktop', '/lab');
  await populated(desktop.page, 1280, 'desktop');
  await h.screenshot('lab-desktop');

  // The API down: a way to try again, no numbers.
  await desktop.page.route('**/api/lab', (r) => r.fulfill({ status: 500, json: {} }));
  await desktop.page.reload();
  await desktop.page.getByRole('alert').getByText('Couldn’t load the lab numbers.').waitFor();
  await desktop.page.unrouteAll();
  await desktop.page.getByRole('button', { name: 'Try again' }).click();
  await desktop.page.getByText('No eval runs yet.').waitFor();

  assert.deepEqual(phone.errors, [], 'phone: no console errors');
  const unexpected = desktop.errors.filter((e) => !/status of 500/.test(e));
  assert.deepEqual(unexpected, [], 'desktop: no other console errors');
}
