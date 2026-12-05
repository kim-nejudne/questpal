// F28: the roll card on /demo/play. The server's dice are random, so the rolls are faked at the
// HTTP boundary (DECISIONS 51): `GET /api/demo/session` gets a pending check (and the reroll
// chance, tokens) laid over the real view, and `POST /api/demo/roll` answers with scripted engine
// numbers. Success, a failure with the token reroll and "Rolling…", advantage, natural 20 and 1,
// and reduced motion.
import assert from 'node:assert/strict';
import type { DemoRollResult, DemoSessionView, Stat } from '../../packages/shared/src/index.ts';
import type { Page } from 'playwright';
import { checkLayout, settled, startSession, story } from './demo-play.ts';
import type { Harness } from './harness.ts';

type FakeCheck = { stat: Stat; target: number; advantage: boolean };
type Scripted = { body: DemoRollResult; delayMs?: number; status?: number; after: () => void };

const STAT_WORD: Record<Stat, string> = { strong: 'Strong', quick: 'Quick', clever: 'Clever' };

export default async function demoRoll(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/');
  const { page } = phone;
  let check: FakeCheck | null = null;
  let canReroll = false;
  let tokens: number | null = null;
  const queue: Scripted[] = [];
  const bodies: unknown[] = [];

  await page.route('**/api/demo/session', async (route) => {
    const res = await route.fetch();
    if (res.status() !== 200) return route.fulfill({ response: res });
    const v = (await res.json()) as DemoSessionView;
    if (check)
      v.state.checks[v.heroId] = { checkId: 'c-fake', difficulty: 'normal', rolled: false, ...check }; // prettier-ignore
    v.state.canReroll = canReroll ? [v.heroId] : [];
    if (tokens !== null) v.state.heroes.find((x) => x.id === v.heroId)!.tokens = tokens;
    await route.fulfill({ response: res, json: v });
  });
  await page.route('**/api/demo/roll', async (route) => {
    bodies.push(route.request().postDataJSON());
    const next = queue.shift();
    assert.ok(next, 'a scripted roll');
    if (next.delayMs) await new Promise((r) => setTimeout(r, next.delayMs));
    next.after();
    await route.fulfill({ status: next.status ?? 200, json: next.body });
  });

  await startSession(page);
  await page.goto('/demo/play');
  await settled(page);
  const view = (await page.evaluate(async () => (await fetch('/api/demo/session')).json())) as DemoSessionView; // prettier-ignore
  const bonus = view.state.heroes.find((x) => x.id === view.heroId)!.stats.quick;
  const card = page.locator('.roll-card');
  const sum = (d20: number) => `${d20} + ${bonus} Quick = ${d20 + bonus}`;
  const result = (d20: number, target: number, dice = [d20]): DemoRollResult => ({
    rollId: `r${d20}`,
    dice,
    d20,
    check: {
      stat: 'quick',
      bonus,
      total: d20 + bonus,
      target,
      success: d20 + bonus >= target,
      natural: d20 === 20 ? 'amazing' : d20 === 1 ? 'silly' : null,
    },
  });
  /** A check the DM asked for, as the page restores it. */
  async function ask(c: FakeCheck): Promise<void> {
    check = c;
    await page.reload();
    await card.waitFor();
    const text = (await card.textContent()) ?? '';
    assert.ok(text.includes(`Roll d20 + ${STAT_WORD[c.stat]} (+${bonus})`), 'the roll button names the stat and bonus'); // prettier-ignore
    assert.ok(!text.includes('Need') && !text.includes(String(c.target)), 'the target is hidden before the roll'); // prettier-ignore
    assert.equal(await page.locator('.play-controls > .btn-secondary').count(), 0, 'the card replaces the suggestions'); // prettier-ignore
  }
  const rollButton = () => card.getByRole('button', { name: /Roll d20/ });
  /** Waits for the card to close into its chips; returns the newest turn's chip texts. */
  async function closed(): Promise<string[]> {
    await card.waitFor({ state: 'detached' });
    await settled(page);
    return story(page).locator('.story-turn').last().locator('.chip').allTextContents();
  }

  // 1. Success: the die tumbles ≥700 ms, lands on the server result, then becomes a 🎲 chip.
  await ask({ stat: 'quick', target: 12, advantage: false });
  await h.screenshot('roll-requested');
  queue.push({ body: result(14, 12), after: () => (check = null) });
  const t0 = Date.now();
  await rollButton().click();
  await card.locator('.roll-tumble').waitFor();
  await card.locator('.roll-line').waitFor();
  assert.ok(Date.now() - t0 >= 700, `tumbles at least 700 ms (${Date.now() - t0})`);
  assert.equal(await card.locator('.roll-line').textContent(), `${sum(14)} · Need 12 · Success!`);
  assert.deepEqual(bodies.at(-1), {}, 'a plain roll sends {}');
  await checkLayout(page, 'roll landed');
  await h.screenshot('roll-success');
  const after1 = await closed();
  assert.equal(after1.at(-1), `${sum(14)} · Success!`, 'the card became a 🎲 chip');
  assert.ok((await page.locator('.play-controls > .btn-secondary').count()) > 0, 'suggestions are back'); // prettier-ignore

  // 2. Failure with a Hero Token left: "Rolling…" after 3 s, the reroll offer, the token spent.
  tokens = 1;
  await ask({ stat: 'quick', target: 18, advantage: false });
  queue.push({ body: result(3, 18), delayMs: 3400, after: () => { check = null; canReroll = true; } }); // prettier-ignore
  await rollButton().click();
  await card.getByText('Rolling…').waitFor({ timeout: 5000 });
  await card.locator('.roll-line').waitFor();
  assert.equal(await card.locator('.roll-line').textContent(), `${sum(3)} · Need 18 · Not this time`); // prettier-ignore
  const offer = card.getByRole('button', { name: 'Use a Hero Token to reroll?' });
  await offer.waitFor();
  await h.screenshot('roll-reroll-offer');
  // A reroll that fails on the way keeps the offer (the token wasn't spent).
  queue.push({ body: result(1, 18), status: 503, after: () => {} });
  await offer.click();
  await card.getByRole('alert').getByText('The dice slipped! Try again.').waitFor();
  // The browser logs the scripted 503; that one is expected.
  phone.errors.splice(
    0,
    phone.errors.length,
    ...phone.errors.filter((e) => !e.includes('status of 503')),
  );
  await offer.waitFor();
  assert.equal(await card.locator('.roll-line').textContent(), `${sum(3)} · Need 18 · Not this time`); // prettier-ignore
  queue.push({ body: result(19, 18), after: () => { canReroll = false; tokens = 0; } }); // prettier-ignore
  await offer.click();
  await card.locator('.roll-line').waitFor();
  assert.deepEqual(
    bodies.at(-1),
    { reroll: true },
    'the reroll asks the server for a token reroll',
  );
  assert.equal(await card.locator('.roll-line').textContent(), `${sum(19)} · Need 18 · Success!`); // prettier-ignore
  assert.equal(await offer.count(), 0, 'no second offer after a success');
  await page.locator('[data-testid=sheet-tokens].glow-token').waitFor();
  assert.match((await page.getByTestId('sheet-tokens').textContent()) ?? '', /\b0\b/, 'the token is spent'); // prettier-ignore
  const after2 = await closed();
  assert.deepEqual(after2.slice(-3), [`${sum(3)} · Not this time`, 'Hero Token −1', `${sum(19)} · Success!`]); // prettier-ignore

  // 3. Advantage: two dice, the lower one grayed.
  await ask({ stat: 'quick', target: 12, advantage: true });
  assert.equal(await card.locator('.die').count(), 2, 'two dice before the roll');
  queue.push({ body: result(16, 12, [6, 16]), after: () => (check = null) });
  await rollButton().click();
  await card.locator('.roll-line').waitFor();
  assert.equal(await card.locator('.die-low').count(), 1);
  assert.equal(await card.locator('.die-low text').textContent(), '6', 'the lower die is grayed');
  await h.screenshot('roll-advantage');
  await closed();

  // 4. Natural 20: the burst and "Amazing!". Natural 1: the wobble and something silly.
  await ask({ stat: 'quick', target: 12, advantage: false });
  queue.push({ body: result(20, 12), after: () => (check = null) });
  await rollButton().click();
  await card.locator('.roll-amazing').waitFor();
  await card.getByText('Amazing!').waitFor();
  await h.screenshot('roll-natural-20');
  await closed();
  await ask({ stat: 'quick', target: 12, advantage: false });
  queue.push({ body: result(1, 12), after: () => (check = null) });
  await rollButton().click();
  await card.locator('.roll-silly').waitFor();
  await card.getByText('Oops, something silly!').waitFor();
  await closed();

  // 5. Reduced motion: no tumble; the number fades in over 150 ms.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await ask({ stat: 'quick', target: 12, advantage: false });
  queue.push({ body: result(11, 12), delayMs: 400, after: () => (check = null) });
  await rollButton().click();
  await card.locator('.roll-go[aria-busy=true]').waitFor();
  assert.equal(await card.locator('.roll-tumble').count(), 0, 'no tumble with reduced motion');
  await card.locator('.roll-line').waitFor();
  const fade = await card.locator('.die text').evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.animationName, s.animationDuration];
  });
  assert.deepEqual(fade, ['die-land', '0.15s'], 'the number fades in over 150 ms');
  await closed();

  assert.equal(queue.length, 0, 'every scripted roll was used');
  assert.deepEqual(phone.errors, [], 'no console errors');

  // The smallest phone at 150% text: the card with the reroll offer fits without horizontal scroll.
  await smallPhone(h);
}

async function smallPhone(h: Harness): Promise<void> {
  const small = await h.openRole('small', 'small', '/');
  const page: Page = small.page;
  await page.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
  let check = true;
  await page.route('**/api/demo/session', async (route) => {
    const res = await route.fetch();
    if (res.status() !== 200) return route.fulfill({ response: res });
    const v = (await res.json()) as DemoSessionView;
    if (check)
      v.state.checks[v.heroId] = { checkId: 'c-fake', stat: 'quick', difficulty: 'normal', target: 30, advantage: true, rolled: false }; // prettier-ignore
    else v.state.canReroll = [v.heroId];
    v.state.heroes.find((x) => x.id === v.heroId)!.tokens = 1;
    await route.fulfill({ response: res, json: v });
  });
  await page.route('**/api/demo/roll', async (route) => {
    check = false;
    await route.fulfill({ json: { rollId: 'r1', dice: [2, 9], d20: 9, check: { stat: 'quick', bonus: 3, total: 12, target: 30, success: false, natural: null } } satisfies DemoRollResult }); // prettier-ignore
  });
  await startSession(page);
  await page.goto('/demo/play');
  await settled(page); // the opening scene's state replaces the view; the check shows on reload
  await page.reload();
  await page.locator('.roll-card').waitFor();
  await checkLayout(page, '360×640 @150% roll card', true);
  await page.getByRole('button', { name: /Roll d20/ }).click();
  await page.getByRole('button', { name: 'Use a Hero Token to reroll?' }).waitFor();
  await checkLayout(page, '360×640 @150% reroll offer', true);
  await page.getByRole('button', { name: 'Use a Hero Token to reroll?' }).scrollIntoViewIfNeeded();
  await h.screenshot('small-reroll-offer');
  assert.deepEqual(small.errors, [], 'small phone: no console errors');
}
