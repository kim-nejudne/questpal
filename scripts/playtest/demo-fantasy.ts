// F31: the fantasy one-shot on /demo. Its card comes first with the fantasy skin, its heroes carry
// the fantasy archetype names, and Start opens its play screen with the opening scene (fake DM),
// with no DM-only text anywhere the visitor can see. Layout at 390×844 and 360×640 @150%.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

const TITLE = 'The Honey Fair Muddle';
const DM_ONLY = /dmOnly|bigSecret|hoping to sell|Fuzz/;

async function noScroll(page: Page, width: number, where: string): Promise<void> {
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(scrollWidth <= width, `${where}: no horizontal scroll at ${width} (${scrollWidth})`);
}

async function pickFantasy(page: Page, width: number): Promise<void> {
  await page.goto('/demo');
  const card = page.getByRole('link', { name: new RegExp(TITLE) });
  await card.waitFor();
  assert.match((await page.getByRole('link').filter({ hasText: /min/ }).first().textContent()) ?? '', new RegExp(TITLE), 'the fantasy card comes first'); // prettier-ignore
  assert.equal(await card.getAttribute('data-skin'), 'fantasy');
  assert.match((await card.textContent()) ?? '', /the honey is gone/);
  await noScroll(page, width, '/demo');
  await card.click();
  await page.waitForURL('**/demo/heroes?oneShot=fantasy-oneshot');
  const heroes = page.getByRole('group', { name: 'Heroes' }).getByRole('button');
  await heroes.first().waitFor();
  const names = await heroes.allTextContents();
  for (const [i, name] of ['Knight', 'Ranger', 'Rogue', 'Wizard'].entries())
    assert.match(names[i] ?? '', new RegExp(name), `hero ${i + 1} is the ${name}`);
  await noScroll(page, width, '/demo/heroes');
}

export default async function demoFantasy(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/');
  const { page } = phone;
  await pickFantasy(page, 390);
  await h.screenshot('fantasy-heroes');

  await page.getByRole('button', { name: 'Start adventure' }).click();
  await page.waitForURL('**/demo/play');
  await page.locator('.story').getByText('What do you do?').waitFor();
  assert.equal(await page.locator('.play-title').textContent(), TITLE);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.skin), 'fantasy');
  await noScroll(page, 390, '/demo/play');
  await h.screenshot('fantasy-play');
  const view = await page.evaluate(async () => (await fetch('/api/demo/session')).text());
  assert.doesNotMatch(view, DM_ONLY, 'the session view carries no DM-only text');
  assert.doesNotMatch((await page.content()) ?? '', DM_ONLY, 'the page carries no DM-only text');
  assert.deepEqual(phone.errors, [], 'phone: no console errors');

  // The smallest phone at 150% text.
  const small = await h.openRole('small', 'small', '/');
  await small.page.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
  await pickFantasy(small.page, 360);
  assert.deepEqual(small.errors, [], 'small phone: no console errors');
}
