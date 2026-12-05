// F50: /workshop at 390×844 and 1280×800. The empty state comes from the real dev API (no approved
// generated one-shots); the populated view is route-mocked with the API's shape (workshop.test.ts
// covers the API). The landing's footer link reaches it; no horizontal scroll, 48 px links.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

const zero = { inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0 }; // prettier-ignore
export const WORKSHOP = {
  campaigns: [
    {
      title: 'The Jelly Comet',
      themeId: 'pirates',
      ageRange: { min: 9, max: 10 },
      length: 'one-shot',
      tone: 'silly',
      summary: 'A wobbly comet lands in the harbor, and the whole port wants a taste.',
      approvedAt: '2026-12-05T10:00:00.000Z',
      costUsd: 0.4123,
      steps: [
        { ...zero, step: 'gate', status: 'ok', model: 'claude-haiku-5-5', inputTokens: 912, outputTokens: 14, costUsd: 0.0011, latencyMs: 820, verdict: 'ok' }, // prettier-ignore
        { ...zero, step: 'outline', status: 'ok', model: 'claude-opus-5-5', inputTokens: 2100, outputTokens: 1480, costUsd: 0.05, latencyMs: 14_200 }, // prettier-ignore
        { ...zero, step: 'expansion', status: 'ok', model: 'claude-opus-5-5', inputTokens: 1200, cacheReadTokens: 8000, cacheWriteTokens: 300, outputTokens: 6100, costUsd: 0.31, latencyMs: 61_000 }, // prettier-ignore
        { ...zero, step: 'validate', status: 'ok', latencyMs: 30, issues: ['dangling-id encounters.0.monsters.0.monsterId'], fixes: ['monsters.1.hp'] }, // prettier-ignore
        { ...zero, step: 'repair', status: 'ok', model: 'claude-opus-5-5', inputTokens: 600, cacheReadTokens: 8000, outputTokens: 90, costUsd: 0.03, latencyMs: 4100, fixes: ['replace /encounters/0/monsters/0/monsterId'] }, // prettier-ignore
        { ...zero, step: 'validate', status: 'ok', latencyMs: 25 },
        { ...zero, step: 'balance', status: 'ok', latencyMs: 2400 },
        { ...zero, step: 'review', status: 'ok', model: 'claude-haiku-5-5', inputTokens: 7000, outputTokens: 900, costUsd: 0.021, latencyMs: 3300, scores: { themeFit: 4.6, ageFit: 4.4 } }, // prettier-ignore
      ],
    },
  ],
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
  await page.route('**/api/workshop', (r) => r.fulfill({ json: WORKSHOP }));
  await page.reload();
  await page.getByRole('heading', { level: 2, name: 'The Jelly Comet' }).waitFor();
  const text = await page.locator('main').innerText();
  for (const fact of [
    'A wobbly comet lands in the harbor',
    'Pirates · ages 9–10 · one-shot · silly · approved 2026-12-05',
    '$0.412 · 8 steps',
    'Idea safety check: Done',
    'Verdict: ok',
    'opus-5.5 · $0.310 · 61.0 s',
    '1,200 in · 8,000 cached · 300 cache write · 6,100 out',
    'Found: dangling-id encounters.0.monsters.0.monsterId',
    'Fixed: replace /encounters/0/monsters/0/monsterId',
    'Theme fit 4.6/5 · Age fit 4.4/5',
  ])
    assert.ok(text.includes(fact), `${what}: shows "${fact}"`);
  await layout(page, width, what);
  await page.unrouteAll();
}

export default async function workshop(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/');
  await phone.page.getByRole('link', { name: 'Campaign Workshop' }).first().click();
  await phone.page.waitForURL('**/workshop');
  await phone.page.getByRole('heading', { level: 1, name: 'Campaign Workshop' }).waitFor();
  assert.equal(await phone.page.title(), 'Campaign Workshop · QuestPal');

  // The real dev API: nothing generated and approved yet.
  await phone.page.getByText('No generated library adventures yet.').waitFor();
  await layout(phone.page, 390, 'phone empty');

  await populated(phone.page, 390, 'phone');
  await h.screenshot('workshop-phone');

  const desktop = await h.openRole('desktop', 'desktop', '/workshop');
  await populated(desktop.page, 1280, 'desktop');
  await h.screenshot('workshop-desktop');

  // The API down: a way to try again.
  await desktop.page.route('**/api/workshop', (r) => r.fulfill({ status: 500, json: {} }));
  await desktop.page.reload();
  await desktop.page.getByRole('alert').getByText('Couldn’t load the workshop.').waitFor();
  await desktop.page.unrouteAll();
  await desktop.page.getByRole('button', { name: 'Try again' }).click();
  await desktop.page.getByText('No generated library adventures yet.').waitFor();

  assert.deepEqual(phone.errors, [], 'phone: no console errors');
  const unexpected = desktop.errors.filter((e) => !/status of 500/.test(e));
  assert.deepEqual(unexpected, [], 'desktop: no other console errors');
}
