// F30: /demo/end. A fake one-shot played to its end shows the recap and that session's numbers
// (turns, tool calls and rejections as the turns' traces streamed them, the ledger's cost), Play
// another while sessions are left today; after 3 sessions, Play another and the 4th Start adventure
// both say "You've played 3 adventures today. Come back tomorrow!". Layout at 390×844 and 360×640 @150%.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { fakeSpeech, startSession } from './demo-play.ts';
import type { Harness } from './harness.ts';

const LIMIT = "You've played 3 adventures today. Come back tomorrow!";

/** Plays the session to its end through the API; returns the tools its traces reported. */
export async function playToEnd(page: Page): Promise<{ ok: boolean }[]> {
  return page.evaluate(async () => {
    const tools: { ok: boolean }[] = [];
    for (let i = 0; i < 25; i++) {
      const res = await fetch('/api/turns', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(i === 0 ? {} : { choice: 0 }),
      });
      if (res.status === 409) return tools; // adventure_over
      const events = (await res.text())
        .split('\n\n')
        .flatMap((f) => /^data: (.*)$/m.exec(f)?.[1] ?? [])
        .map((d) => JSON.parse(d));
      for (const e of events) if (e.type === 'trace') tools.push(...e.tools);
      if (events.at(-1)?.ended) return tools;
    }
    throw new Error('the adventure never ended');
  });
}

async function checkLayout(page: Page, where: string): Promise<void> {
  const l = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    small: [...document.querySelectorAll('main a, main button')]
      .map((el) => [el.textContent?.trim(), el.getBoundingClientRect()] as const)
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([n]) => n),
    broken: [...document.querySelectorAll<HTMLImageElement>('img.icon')]
      .filter((img) => img.complete && img.naturalWidth === 0)
      .map((img) => img.src),
  }));
  assert.ok(l.scrollWidth <= l.width, `${where}: no horizontal scroll (${l.scrollWidth})`);
  assert.deepEqual(l.small, [], `${where}: every target is at least 48×48`);
  assert.deepEqual(l.broken, [], `${where}: every icon loads`);
}

const stat = (page: Page, label: string) =>
  page.locator('.end-stats div', { has: page.locator(`dt:text-is("${label}")`) }).locator('dd');

export default async function demoEnd(h: Harness): Promise<void> {
  // No session at all goes to the theme pick.
  const stranger = await h.openRole('stranger', 'phone', '/demo/end');
  await stranger.page.waitForURL('**/demo');

  const phone = await h.openRole('phone', 'phone', '/');
  const { page } = phone;
  await fakeSpeech(page);
  await startSession(page); // session 1 today

  const tools = await playToEnd(page);
  assert.ok(tools.length > 0, 'the DM used tools');
  await page.goto('/demo/end');
  await page.getByRole('heading', { name: 'The End' }).waitFor();
  const view = await page.evaluate(async () => (await fetch('/api/demo/session')).json());
  const end = await page.evaluate(async () => (await fetch('/api/demo/end')).json());
  assert.equal(await stat(page, 'Turns').textContent(), String(view.transcript.length));
  assert.equal(await stat(page, 'Tool calls').textContent(), String(tools.length));
  assert.equal(await stat(page, 'Rejections').textContent(), String(tools.filter((t) => !t.ok).length)); // prettier-ignore
  assert.ok(
    tools.some((t) => !t.ok),
    'the fake one-shot has the engine refusing magic gold',
  );
  assert.ok(end.stats.costUsd > 0, 'the session cost something');
  assert.equal(await stat(page, 'Cost').textContent(), `$${end.stats.costUsd.toFixed(3)}`);
  const recap = (await page.locator('.end-recap').textContent()) ?? '';
  assert.match(recap, /^Wren and \w+ (finished|played) Test Trail/, recap);
  assert.equal(await page.locator('.demo-kicker').textContent(), 'Test Trail');
  for (const name of ['/lab', 'Campaign Workshop', 'GitHub'])
    await page.getByRole('navigation', { name: 'More QuestPal' }).getByRole('link', { name }).waitFor(); // prettier-ignore
  const inspBg = await page.locator('.end-stats').evaluate((el) => getComputedStyle(el).backgroundColor); // prettier-ignore
  assert.equal(inspBg, 'rgb(27, 31, 39)', 'the numbers sit in the inspector register (--insp-bg)');
  await checkLayout(page, '390×844');
  await h.screenshot('end');

  // Play another goes to the theme pick while sessions are left.
  await page.getByRole('link', { name: 'Play another' }).click();
  await page.waitForURL('**/demo');

  // Sessions 2 and 3; the 3rd is played to its end: Play another now says come back tomorrow.
  await startSession(page);
  // A session still running is sent back to play (which opens its scene).
  await page.goto('/demo/end');
  await page.waitForURL('**/demo/play');
  await startSession(page);
  await playToEnd(page);
  await page.goto('/demo/end');
  await page.getByRole('status').filter({ hasText: LIMIT }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Play another' }).count(), 0);
  // /lab and the Workshop stay in the page's link row, once.
  assert.equal(await page.getByRole('link', { name: '/lab' }).count(), 1);
  await checkLayout(page, '390×844 limit');
  await h.screenshot('limit');

  // The 4th start, from the hero pick, gets the same message and creates nothing.
  await page.goto('/demo/heroes?oneShot=test-oneshot');
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/demo/sessions')),
    page.getByRole('button', { name: 'Start adventure' }).click(),
  ]);
  assert.equal(res.status(), 429);
  await page.getByRole('status').filter({ hasText: LIMIT }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Start adventure' }).count(), 0);
  // The panel takes the vanished button's focus and brings the links.
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('end-limit')), true); // prettier-ignore
  await page.locator('.end-limit').getByRole('link', { name: '/lab' }).waitFor();
  await page.locator('.end-limit').getByRole('link', { name: 'Campaign Workshop' }).waitFor();
  assert.match(page.url(), /\/demo\/heroes/);
  await h.screenshot('fourth-start');
  // The browser logs the refusals it was meant to get (409 not_ended, 429); nothing else may error.
  assert.deepEqual(
    phone.errors.filter((e) => !/status of (409|429)/.test(e)),
    [],
    'no console errors',
  );

  // The smallest phone at 150% text.
  const small = await h.openRole('small', 'small', '/');
  await small.page.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
  await fakeSpeech(small.page);
  await startSession(small.page);
  await playToEnd(small.page);
  await small.page.goto('/demo/end');
  await small.page.getByRole('link', { name: 'Play another' }).waitFor();
  await checkLayout(small.page, '360×640 @150%');
  await h.screenshot('small');
  assert.deepEqual(small.errors, [], 'no console errors at 360×640');
}
