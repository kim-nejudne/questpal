// F49: /admin/generate at 390×844. Signed out against the real dev API (401). The admin states are
// route-mocked, as F37's: the dev API's in-memory database has no admin account. The stream replays
// the steps the fake pipeline takes on the test one-shot (approve.test.ts runs the real one over HTTP).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

async function layout(page: Page, what: string): Promise<void> {
  const l = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    smallTargets: [...document.querySelectorAll('main a, main button, main select, main textarea, main summary')]
      .map((el) => [el.id || el.textContent?.trim(), el.getBoundingClientRect()] as const)
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([name]) => name),
  })); // prettier-ignore
  assert.ok(l.scrollWidth <= 390, `${what}: no horizontal scroll (${l.scrollWidth})`);
  assert.deepEqual(l.smallTargets, [], `${what}: every target is at least 48×48`);
}

const RUN = '00000000-0000-4000-8000-0000000000a1';
const CAMPAIGN = '00000000-0000-4000-8000-0000000000c1';
const step = (s: string, status = 'ok', extra: object = {}) => ({
  step: s,
  status,
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  costUsd: s === 'expansion' ? 0.42 : s === 'outline' ? 0.08 : 0,
  latencyMs: 1200,
  ...extra,
});
const STEPS = [
  step('gate'),
  step('outline'),
  step('expansion'),
  step('validate', 'failed', { issues: ['dangling-id encounters.0.monsters.0.monsterId'] }),
  step('repair', 'ok', { fixes: ['replace /encounters/0/monsters/0/monsterId'] }),
  step('validate'),
  step('balance'),
  step('review', 'ok', { scores: { themeFit: 4.5, ageFit: 4.2 } }),
];
const sse = (events: unknown[]) =>
  events.map((e, i) => `id: ${i + 1}\ndata: ${JSON.stringify(e)}\n\n`).join('');

export default async function adminGenerate(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/admin/generate');
  const page = phone.page;

  // Signed out, through the real API.
  await page.getByText('Log in to see this page.').waitFor();
  await layout(page, 'signed out');

  // Signed in as the admin (mocked).
  const oneShot = JSON.parse(readFileSync('packages/shared/fixtures/test-oneshot.json', 'utf8'));
  const campaign = {
    ...oneShot,
    meta: { ...oneShot.meta, id: 'gen-00000000', themeId: 'pirates' },
  };
  let status: 'draft' | 'approved' = 'draft';
  const sent: unknown[] = [];
  await page.route('**/api/admin/me', (r) =>
    r.fulfill({ json: { email: 'a@b.c', role: 'admin' } }),
  );
  await page.route('**/api/admin/generate', (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill({
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        { type: 'run', runId: RUN },
        ...STEPS.map((s) => ({ type: 'step', step: s })),
        { type: 'done', outcome: { status: 'stored', runId: RUN, campaignId: CAMPAIGN, versionId: RUN, scores: { themeFit: 4.5, ageFit: 4.2 } } }, // prettier-ignore
      ]),
    });
  });
  await page.route(`**/api/admin/campaigns/${CAMPAIGN}`, (r) =>
    r.fulfill({
      json: {
        campaignId: CAMPAIGN,
        versionId: RUN,
        status,
        slug: status === 'approved' ? 'pirates-oneshot' : null,
        campaign: status === 'approved' ? { ...campaign, meta: { ...campaign.meta, id: 'pirates-oneshot' } } : campaign, // prettier-ignore
        scores: { themeFit: 4.5, ageFit: 4.2 },
        costUsd: 0.5,
      },
    }),
  );
  await page.route(`**/api/admin/campaigns/${CAMPAIGN}/approve`, (r) => {
    status = 'approved';
    return r.fulfill({ json: { status: 'approved', slug: 'pirates-oneshot' } });
  });
  await page.reload();

  // The inputs: theme, length, age group, tone, party size and an idea capped at 200.
  await page.getByLabel('Theme', { exact: true }).selectOption('pirates');
  for (const label of ['Length', 'Age group', 'Tone', 'Party size'])
    await page.getByLabel(label).waitFor();
  assert.equal(await page.getByLabel('Idea (optional)').getAttribute('maxlength'), '200');
  await page.getByLabel('Idea (optional)').fill('A parrot who hides treasure');
  await page.getByText('27 / 200').waitFor();
  await page.getByLabel('Theme', { exact: true }).selectOption('other');
  await page.getByLabel('Your theme').waitFor();
  await page.getByLabel('Theme', { exact: true }).selectOption('pirates');
  await layout(page, 'form');

  // Generate: every step with its state in words, then the result with spoilers.
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByText('Safety and fit review: Done').waitFor();
  assert.deepEqual(sent, [
    { themeId: 'pirates', length: 'one-shot', ageGroup: '9-10', tone: 'adventurous', partySize: 2, idea: 'A parrot who hides treasure' }, // prettier-ignore
  ]);
  assert.equal(await page.locator('.admin-step').count(), STEPS.length);
  await page.getByText('Code checks: Failed').waitFor();
  await page.getByText('Found: dangling-id encounters.0.monsters.0.monsterId').waitFor();
  await page.getByText('Total $0.500').waitFor();
  await page.getByRole('heading', { name: campaign.meta.title }).waitFor();
  await page.getByText('Draft, waiting for approval').waitFor();
  await page.locator('p').filter({ hasText: campaign.world.dmOnly.bigSecret }).waitFor();
  await page.getByText(/^Monsters \(\d+\)$/).click();
  await page.locator('.admin-section[open] pre').filter({ hasText: '"fleesAtHp"' }).waitFor();
  await layout(page, 'result');
  await h.screenshot('result');

  // Export JSON: the campaign as a file named by its id.
  const exportButton = page.getByRole('button', { name: 'Export JSON' });
  const [file] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
  assert.equal(file.suggestedFilename(), 'gen-00000000.json');
  assert.equal(
    JSON.parse(readFileSync((await file.path())!, 'utf8')).meta.title,
    campaign.meta.title,
  );

  // Approve, with a confirm step naming /demo.
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByText(/^Approve it\? Visitors can then play it from \/demo/).waitFor();
  await page.getByRole('button', { name: 'Yes, approve' }).click();
  await page.getByText('Approved · on /demo as pirates-oneshot').waitFor();
  await page.getByRole('status').filter({ hasText: 'Approved. /demo now offers it.' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approve' }).count(), 0);
  const [approved] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
  assert.equal(approved.suggestedFilename(), 'pirates-oneshot.json');
  await h.screenshot('approved');

  // A stream cut after two steps: the page follows the run until it ends.
  await page.route('**/api/admin/generate', (r) =>
    r.fulfill({
      headers: { 'content-type': 'text/event-stream' },
      body: sse([{ type: 'run', runId: RUN }, ...STEPS.slice(0, 2).map((s) => ({ type: 'step', step: s }))]), // prettier-ignore
    }),
  );
  await page.route(
    `**/api/admin/generation-runs/${RUN}`,
    (r) =>
    r.fulfill({ json: { status: 'failed', steps: [...STEPS.slice(0, 7), step('review', 'failed', { error: 'unsafe', issues: ['hard-rule npcs.0'] })], costUsd: 0.5, campaignId: null } }), // prettier-ignore
  );
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByText('Lost the live stream. Following the run…').waitFor();
  await page.getByText('failed at “Safety and fit review” (unsafe)').waitFor({ timeout: 15_000 });
  await page.getByText('Still wrong: hard-rule npcs.0').waitFor();
  await layout(page, 'failed');

  // A parent's session.
  await page.route('**/api/admin/me', (r) => r.fulfill({ status: 403, json: {} }));
  await page.reload();
  await page.getByText('This page is for the QuestPal admin.').waitFor();

  // /admin links here.
  await page.goto('/admin');
  assert.equal(await page.getByRole('link', { name: 'Generate a one-shot' }).getAttribute('href'), '/admin/generate'); // prettier-ignore

  const unexpected = phone.errors.filter((e) => !/status of (401|403)/.test(e));
  assert.deepEqual(unexpected, [], 'no other console errors');
}
