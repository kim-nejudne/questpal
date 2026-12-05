// F39: /privacy at 390×844 and 1280×800: the sections in plain words, the facts §9.6 and §10.4 promise,
// no horizontal scroll, 48 px targets, no console errors, and the landing's footer link reaches it.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

const FACTS = [
  'scrambled code made from it',
  'changes every day',
  'deleted after 30 days',
  'no third-party tracking cookies',
  'Anthropic',
  'Voyage AI',
  'Google for Chrome, Apple for Safari',
  'Noto Emoji',
  'Apache License 2.0',
  'CC BY-NC 4.0',
];

async function check(page: Page, width: number, what: string): Promise<void> {
  await page.getByRole('heading', { level: 1, name: 'Privacy' }).waitFor();
  for (const name of [
    'The public demo',
    'Families',
    'Who else handles the data',
    'Talking and listening',
    'Credits and licenses',
  ])
    // prettier-ignore
    await page.getByRole('heading', { level: 2, name }).waitFor();
  const text = await page.locator('main').innerText();
  for (const fact of FACTS) assert.ok(text.includes(fact), `${what}: says "${fact}"`);
  const l = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    smallTargets: [...document.querySelectorAll('main a')]
      .map((a) => [a.textContent?.trim(), a.getBoundingClientRect()] as const)
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([name]) => name),
  }));
  assert.ok(l.scrollWidth <= width, `${what}: no horizontal scroll (${l.scrollWidth})`);
  assert.deepEqual(l.smallTargets, [], `${what}: every link is at least 48×48`);
}

export default async function privacy(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/');
  await phone.page.getByRole('link', { name: 'Privacy' }).click();
  await phone.page.waitForURL('**/privacy');
  await check(phone.page, 390, 'phone');
  assert.equal(await phone.page.title(), 'Privacy · QuestPal');

  const desktop = await h.openRole('desktop', 'desktop', '/privacy');
  await check(desktop.page, 1280, 'desktop');
  await h.screenshot('privacy');

  await phone.page.getByRole('link', { name: 'Back to QuestPal' }).click();
  await phone.page.waitForURL((url) => url.pathname === '/');
  assert.deepEqual(phone.errors, [], 'phone: no console errors');
  assert.deepEqual(desktop.errors, [], 'desktop: no console errors');
}
