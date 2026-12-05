// F26: /demo → /demo/heroes → Start adventure. Pick the theme, pick and rename a hero, change the
// reading level, start: the API receives exactly those choices and speech is primed in the tap. A
// paused demo (list or start) sends the visitor to /demo/paused. Layout at 390×844 and 360×640 @150%.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { TURNSTILE_TOKEN, type Harness } from './harness.ts';

const look = (page: Page) =>
  page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    brokenIcons: [...document.querySelectorAll<HTMLImageElement>('img.icon')]
      .filter((img) => !img.complete || img.naturalWidth === 0)
      .map((img) => img.src),
    smallTargets: [...document.querySelectorAll('main a, main button, main input')]
      .map((a) => [a.textContent?.trim() || a.id, a.getBoundingClientRect()] as const)
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([name]) => name),
  }));

async function checkLayout(page: Page, width: number, where: string): Promise<void> {
  await page.waitForFunction(() =>
    [...document.images].every((img) => img.complete && img.naturalWidth > 0),
  );
  const l = await look(page);
  assert.ok(
    l.scrollWidth <= width,
    `${where}: no horizontal scroll at ${width} (${l.scrollWidth})`,
  );
  assert.deepEqual(l.brokenIcons, [], `${where}: every icon loads`);
  assert.deepEqual(l.smallTargets, [], `${where}: every target is at least 48×48`);
}

async function heroesPage(page: Page): Promise<void> {
  await page.goto('/demo');
  const card = page.getByRole('link', { name: /Test Trail/ });
  await card.waitFor();
  assert.equal(await card.getAttribute('data-skin'), 'fantasy', 'the card wears its skin');
  assert.match((await card.textContent()) ?? '', /find the lost cheese.*~8 min/);
  await card.click();
  await page.waitForURL('**/demo/heroes?oneShot=test-oneshot');
  await page.getByRole('heading', { name: 'Pick your hero' }).waitFor();
}

export default async function demoStart(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/');
  const { page } = phone;
  // Count speak() calls across navigations: priming must happen in the Start tap.
  await page.context().addInitScript(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const speak = synth.speak.bind(synth);
    synth.speak = (u: SpeechSynthesisUtterance) => {
      sessionStorage.setItem('primed', String(Number(sessionStorage.getItem('primed') ?? 0) + 1));
      if (u.text === '') sessionStorage.setItem('primedEmpty', '1');
      speak(u);
    };
  });
  await heroesPage(page);
  await checkLayout(page, 390, '/demo/heroes');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.skin), 'fantasy');

  const heroes = page.getByRole('group', { name: 'Heroes' }).getByRole('button');
  assert.equal(await heroes.count(), 4, 'four pre-made heroes');
  const ranger = page.getByRole('button', { name: /Ranger/ });
  assert.match((await ranger.textContent()) ?? '', /Sharpshooter.*Strong \+0 · Quick \+3 · Clever \+1 · HP 10/); // prettier-ignore
  await ranger.click();
  assert.equal(await ranger.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('button', { name: /Knight/ }).getAttribute('aria-pressed'), 'false'); // prettier-ignore

  // Rename: ≤20 characters, letters only; a digit shows the rule.
  const name = page.getByLabel('Hero name (optional)');
  assert.equal(await name.getAttribute('maxlength'), '20');
  assert.equal(await name.getAttribute('placeholder'), 'Ranger');
  await name.fill('R2');
  await page.getByText('Use letters, spaces, apostrophes and hyphens only.').waitFor();
  assert.equal(await name.getAttribute('aria-invalid'), 'true');
  await name.fill('Wren');
  assert.equal(await name.getAttribute('aria-invalid'), null);

  // Reading level: 9–10 by default.
  const level = page.getByRole('group', { name: 'Reading level' });
  assert.equal(await level.getByRole('button', { name: '9–10' }).getAttribute('aria-pressed'), 'true'); // prettier-ignore
  await level.getByRole('button', { name: '6–8' }).click();
  assert.equal(await level.getByRole('button', { name: '6–8' }).getAttribute('aria-pressed'), 'true'); // prettier-ignore

  await page.getByText('No sign-up.').waitFor();
  // F32: Turnstile renders invisibly for our action; nothing of it shows.
  const widget = await page.evaluate(() => (window as unknown as { __turnstile: { renders: number; action: string } }).__turnstile); // prettier-ignore
  assert.deepEqual(widget, { renders: 1, resets: 0, action: 'demo_start' });
  assert.equal(
    await page.locator('.demo-turnstile').isVisible(),
    false,
    'the widget takes no room',
  );
  assert.equal(await page.getByRole('link', { name: 'Privacy' }).getAttribute('href'), '/privacy');
  await h.screenshot('heroes');
  assert.deepEqual(phone.errors, [], 'no console errors before starting');

  const [request] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith('/api/demo/sessions') && r.method() === 'POST'),
    page.getByRole('button', { name: 'Start adventure' }).click(),
  ]);
  const response = await request.response();
  assert.equal(response?.status(), 201, 'the session starts');
  assert.deepEqual(request.postDataJSON(), {
    oneShotId: 'test-oneshot',
    archetype: 'sharpshooter',
    ageGroup: '6-8',
    name: 'Wren',
    turnstileToken: TURNSTILE_TOKEN, // F32: the invisible widget's token goes with the start
  });
  await page.waitForURL('**/demo/play');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('primedEmpty')), '1', 'speech primed with an empty utterance'); // prettier-ignore
  // The server kept the choices: the cookie restores Wren the Sharpshooter.
  const view = await page.evaluate(async () => (await fetch('/api/demo/session')).json());
  const hero = view.state.heroes.find((x: { id: string }) => x.id === view.heroId);
  assert.equal(hero.name, 'Wren');
  assert.equal(hero.archetype, 'sharpshooter');

  // The smallest phone at 150% text.
  const small = await h.openRole('small', 'small', '/');
  await small.page.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
  await small.page.goto('/demo');
  await small.page.getByRole('link', { name: /Test Trail/ }).waitFor();
  await checkLayout(small.page, 360, '/demo @150%');
  await heroesPage(small.page);
  await checkLayout(small.page, 360, '/demo/heroes @150%');
  assert.deepEqual(small.errors, [], 'small phone: no console errors');

  // Paused: the list or the start answering 503 {paused: true} goes to /demo/paused.
  const paused = { status: 503, contentType: 'application/json', body: '{"paused":true}' };
  const off = await h.openRole('paused', 'phone', '/');
  await off.page.route('**/api/demo/one-shots', (r) => r.fulfill(paused));
  await off.page.goto('/demo');
  await off.page.waitForURL('**/demo/paused');
  await off.page.getByRole('heading', { name: 'The dragon is napping' }).waitFor();
  await checkLayout(off.page, 390, '/demo/paused');

  const capped = await h.openRole('capped', 'phone', '/');
  await heroesPage(capped.page);
  await capped.page.route('**/api/demo/sessions', (r) => r.fulfill(paused));
  await capped.page.getByRole('button', { name: 'Start adventure' }).click();
  await capped.page.waitForURL('**/demo/paused');
  await capped.page.getByRole('heading', { name: 'The dragon is napping' }).waitFor();

  // F32: 8 sessions playing (429 busy) or a failed Turnstile (403): a message, a fresh token, and
  // the next tap starts.
  const busy = await h.openRole('busy', 'phone', '/');
  await heroesPage(busy.page);
  const refusals = [
    { status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'busy', message: 'x' }) }, // prettier-ignore
    { status: 403, contentType: 'application/json', body: '{"error":"turnstile_failed"}' },
  ];
  await busy.page.route('**/api/demo/sessions', (r) => {
    const next = refusals.shift();
    return next ? r.fulfill(next) : r.continue();
  });
  const start = busy.page.getByRole('button', { name: 'Start adventure' });
  await start.click();
  await busy.page
    .getByRole('alert')
    .getByText(/Lots of heroes are on adventures right now/)
    .waitFor();
  await h.screenshot('busy');
  await start.click();
  await busy.page.getByRole('alert').getByText('Tap Start adventure to try again.').waitFor();
  const resets = await busy.page.evaluate(() => (window as unknown as { __turnstile: { resets: number } }).__turnstile.resets); // prettier-ignore
  assert.equal(resets, 2, 'each refused start asks for a new token');
  await start.click();
  await busy.page.waitForURL('**/demo/play');
}
