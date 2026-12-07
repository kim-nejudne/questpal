// F25, F82: the landing page at 360×640, 390×844, 820×1180, 1280×800 and 1440×900: no console errors,
// no horizontal scroll, Play the demo inside the first viewport (and the world picker at 390×844 and
// 1280×800), the links, 48 px targets, the world picker (click, keys, More worlds, data-skin, art),
// the clip plays and pauses, and with reduced motion nothing animates.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { DeviceName, Harness } from './harness.ts';

const look = (page: Page) =>
  page.evaluate(() => {
    // No local functions in here: tsx's __name helper doesn't exist in the page.
    const column = document.querySelector('.landing')!.getBoundingClientRect();
    return {
      scrollWidth: document.documentElement.scrollWidth,
      column: { left: column.left, width: column.width },
      skin: document.documentElement.dataset.skin,
      play: document.querySelector('.hero-actions .btn-primary')!.getBoundingClientRect().bottom,
      picker: document.querySelector('.picker-row')!.getBoundingClientRect().bottom,
      h1: parseFloat(getComputedStyle(document.querySelector('h1')!).fontSize),
      heroHeight: document.querySelector('.hero')!.getBoundingClientRect().height,
      art: [...document.querySelectorAll<HTMLImageElement>('.hero-art img')].map((i) => i.getAttribute('src')), // prettier-ignore
      loadedArt: performance
        .getEntriesByType('resource')
        .map((e) => new URL(e.name).pathname)
        .filter((p) => p.startsWith('/landing/')),
      running: document.getAnimations().filter((a) => a.playState === 'running').length,
      particles: document.querySelectorAll('.hero-particles span').length,
      shown: document.querySelectorAll('.clip-frame[data-shown="true"]').length,
      playing: document.querySelector('.clip')?.getAttribute('data-playing'),
      clipHeight: document.querySelector('.clip')!.getBoundingClientRect().height,
      brokenImages: [...document.images]
        .filter((img) => !img.complete || img.naturalWidth === 0)
        .map((img) => img.src),
      smallTargets: [...document.querySelectorAll('main a, main button')]
        .filter((a) => a.getClientRects().length > 0)
        .map(
          (a) =>
            [
              a.textContent?.trim() || a.getAttribute('aria-label'),
              a.getBoundingClientRect(),
            ] as const,
        ) // prettier-ignore
        .filter(([, r]) => r.height < 48 || r.width < 48)
        .map(([name]) => name),
    };
  });

const imagesLoaded = (page: Page) =>
  page.waitForFunction(() =>
    [...document.images].every((img) => img.complete && img.naturalWidth > 0),
  );

async function common(page: Page, width: number, height: number) {
  await page.getByRole('heading', { name: 'Claude is the Dungeon Master.' }).waitFor();
  // Not networkidle: Next keeps its prefetch of a route that doesn't exist yet (/demo, /login) open.
  await page.waitForLoadState('load');
  await imagesLoaded(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const play = page.getByRole('link', { name: 'Play the demo' });
  assert.equal(await play.first().getAttribute('href'), '/demo');
  const hrefs = { GitHub: 'https://github.com/kim-nejudne/questpal', '/lab': '/lab', 'Campaign Workshop': '/workshop', Privacy: '/privacy' }; // prettier-ignore
  const footer = page.locator('footer');
  for (const [name, href] of Object.entries(hrefs))
    assert.equal(await footer.getByRole('link', { name, exact: true }).getAttribute('href'), href);
  const phone = width < 700;
  const nav = page.getByRole('navigation', { name: 'Main' });
  const login = nav.getByRole('link', { name: phone ? 'Family log in' : 'Family login', exact: true }); // prettier-ignore
  assert.equal(await login.getAttribute('href'), '/login');
  assert.equal(await nav.getByRole('link', { name: 'How it works' }).isVisible(), !phone, 'nav links: desktop and tablet only'); // prettier-ignore
  assert.equal(await page.getByRole('link', { name: 'How it works ↓' }).isVisible(), !phone, 'How it works ↓: desktop and tablet only'); // prettier-ignore
  await page.getByRole('heading', { name: 'The LLM tells the story. Code keeps score.' }).waitFor();
  await page.getByText('Family accounts are invite-only.').waitFor();
  const l = await look(page);
  assert.equal(l.skin, 'fantasy');
  assert.ok(l.scrollWidth <= width, `no horizontal scroll at ${width} (${l.scrollWidth})`);
  assert.deepEqual(l.brokenImages, [], 'every image loads');
  assert.deepEqual(l.smallTargets, [], 'every link and button is at least 48×48');
  assert.ok(l.play <= height, `Play the demo inside the first viewport at ${width}×${height} (${l.play})`); // prettier-ignore
  // Only the active skin's layers load.
  assert.deepEqual(l.art, ['/landing/fantasy/plate.webp', '/landing/fantasy/creature.webp', '/landing/fantasy/characters.webp']); // prettier-ignore
  assert.ok(l.loadedArt.every((p) => p.startsWith('/landing/fantasy/')), `only fantasy art loads (${l.loadedArt})`); // prettier-ignore
  assert.ok(l.particles > 0 && l.particles <= 40, `≤40 particles (${l.particles})`);
  return l;
}

/** Click Pirates: data-skin, the pirates plate loads, aria-checked moves. */
async function pickPirates(page: Page) {
  const pirates = page.getByRole('radio', { name: 'Pirates' });
  await pirates.hover();
  await pirates.click();
  await page.waitForFunction(() => document.documentElement.dataset.skin === 'pirates');
  assert.equal(await pirates.getAttribute('aria-checked'), 'true');
  assert.equal(await page.getByRole('radio', { name: 'Fantasy' }).getAttribute('aria-checked'), 'false'); // prettier-ignore
  await page.waitForFunction(
    () =>
    [...document.images].some((i) => i.src.endsWith('/landing/pirates/plate.webp') && i.complete && i.naturalWidth > 0), // prettier-ignore
  );
  // The crossfade ends and the fantasy layers leave.
  await page.waitForFunction(() => !document.querySelector('img[src*="/landing/fantasy/"]'));
}

/** Arrow keys, Home/End and the More worlds listbox (Esc returns focus; Enter picks). */
async function keyboard(page: Page) {
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim());
  const radio = (name: string) => page.getByRole('radio', { name });
  await radio('Fantasy').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await radio('Pirates').getAttribute('aria-checked'), 'true');
  assert.match((await focused())!, /Pirates/);
  await page.keyboard.press('End');
  assert.equal(await radio('Sci-fi').getAttribute('aria-checked'), 'true');
  await page.waitForFunction(() => document.documentElement.dataset.skin === 'scifi');
  await page.keyboard.press('ArrowRight'); // wraps
  assert.equal(await radio('Fantasy').getAttribute('aria-checked'), 'true');
  await page.keyboard.press('Home');
  assert.equal(await radio('Fantasy').getAttribute('aria-checked'), 'true');
  // Tab from the group lands on More worlds.
  await page.keyboard.press('Tab');
  const trigger = page.getByRole('button', { name: 'More worlds' });
  assert.equal(await trigger.evaluate((b) => b === document.activeElement), true, 'roving tabindex: one tab stop'); // prettier-ignore
  await page.keyboard.press('Enter');
  const list = page.getByRole('listbox', { name: 'More worlds' });
  await list.waitFor();
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(await list.getByRole('option').count(), 7);
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });
  assert.equal(await trigger.evaluate((b) => b === document.activeElement), true, 'Esc returns focus to More worlds'); // prettier-ignore
  // Open again, move to Cyberpunk… Underwater, pick it with Enter.
  await page.keyboard.press('Enter');
  await list.waitFor();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await list.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.documentElement.dataset.skin === 'underwater');
  assert.equal(await trigger.evaluate((b) => b === document.activeElement), true, 'a pick returns focus'); // prettier-ignore
  for (const n of ['Fantasy', 'Pirates', 'Sci-fi'])
    assert.equal(await radio(n).getAttribute('aria-checked'), 'false', `${n} unchecked`);
  await page.waitForFunction(
    () =>
    [...document.images].some((i) => i.src.endsWith('/landing/plate-blur.webp') && i.complete && i.naturalWidth > 0), // prettier-ignore
  );
  // The crossfade ends: only the blurred plate is left.
  await page.waitForFunction(() => !document.querySelector('.hero-art-set[data-entering], img[src*="/landing/fantasy/"]')); // prettier-ignore
  await trigger.click();
  assert.equal(await list.getByRole('option', { name: 'Underwater' }).getAttribute('aria-selected'), 'true'); // prettier-ignore
  await page.keyboard.press('Escape');
}

async function size(
  h: Harness,
  device: DeviceName,
  width: number,
  height: number,
  picker: boolean,
) {
  // prettier-ignore
  const r = await h.openRole(device, device, '/');
  const l = await common(r.page, width, height);
  if (picker) assert.ok(l.picker <= height, `picker row inside the first viewport (${l.picker})`);
  await r.page.screenshot({ path: `.playtest/landing/${device}-hero.png` });
  return r;
}

export default async function landing(h: Harness): Promise<void> {
  const phone = await size(h, 'phone', 390, 844, true);
  // The clip plays: the goblin line appears (at 5 s), then Pause stops it.
  await phone.page.getByRole('button', { name: 'Pause the clip' }).waitFor();
  const startHeight = (await look(phone.page)).clipHeight;
  await phone.page.waitForFunction(
    () => document.querySelectorAll('.clip-frame[data-shown="true"]').length >= 4,
    undefined,
    { timeout: 10_000 },
  );
  assert.equal((await look(phone.page)).clipHeight, startHeight, 'the clip keeps its height as frames appear'); // prettier-ignore
  await phone.page.getByRole('button', { name: 'Pause the clip' }).click();
  const paused = (await look(phone.page)).shown;
  await phone.page.waitForTimeout(3000);
  assert.equal((await look(phone.page)).shown, paused, 'paused clip stays put');
  await phone.page.getByRole('button', { name: 'Play the clip' }).waitFor();
  // Phone: More worlds is a bottom sheet.
  await phone.page.getByRole('button', { name: 'More worlds' }).click();
  const sheet = await phone.page.getByRole('listbox').boundingBox();
  assert.ok(sheet && Math.abs(sheet.y + sheet.height - 844) <= 1 && sheet.width === 390, 'phone: bottom sheet'); // prettier-ignore
  await phone.page.screenshot({ path: '.playtest/landing/phone-sheet.png' });
  await phone.page.keyboard.press('Escape');
  await pickPirates(phone.page);
  await phone.page.screenshot({ path: '.playtest/landing/phone-pirates.png' });
  assert.deepEqual(phone.errors, [], 'phone: no console errors');

  const desktop = await size(h, 'desktop', 1280, 800, true);
  const d = await look(desktop.page);
  assert.ok(d.column.width <= 640, `sections below the hero at most 640 px (${d.column.width})`);
  await keyboard(desktop.page);
  await desktop.page.screenshot({ path: '.playtest/landing/desktop-underwater.png' });
  assert.deepEqual(desktop.errors, [], 'desktop: no console errors');

  const wide = await size(h, 'wide', 1440, 900, false);
  await pickPirates(wide.page);
  await wide.page.screenshot({ path: '.playtest/landing/wide-pirates.png' });
  await wide.page.getByRole('radio', { name: 'Sci-fi' }).click();
  await wide.page.waitForFunction(() => !document.querySelector('img[src*="/landing/pirates/"]'));
  await imagesLoaded(wide.page);
  await wide.page.screenshot({ path: '.playtest/landing/wide-scifi.png' });
  assert.deepEqual(wide.errors, [], 'wide: no console errors');

  const tablet = await size(h, 'tablet', 820, 1180, true);
  assert.deepEqual(tablet.errors, [], 'tablet: no console errors');

  const small = await size(h, 'small', 360, 640, false);
  assert.deepEqual(small.errors, [], 'small phone: no console errors');

  // The largest text size (set the way the text-size control stores it): the h1 caps at 88 px and
  // the hero grows instead of clipping.
  for (const [device, width] of [
    ['wide', 1440],
    ['small', 360],
  ] as const) {
    const big = await h.openRole(`${device}-150`, device, '/');
    await big.page.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
    await big.page.reload();
    const l = await common(big.page, width, Infinity);
    assert.ok(l.h1 <= 88, `h1 caps at 88 px (${l.h1})`);
    if (device === 'wide') assert.ok(l.heroHeight >= 900, `hero grows (${l.heroHeight})`);
    await big.page.screenshot({ path: `.playtest/landing/${device}-text-150.png` });
    assert.deepEqual(big.errors, [], `${device} at 150%: no console errors`);
  }

  // Reduced motion: nothing runs (no particles, parallax or crossfade), the skin swaps at once, and
  // the clip stays on its first frame until the visitor presses play.
  const calm = await h.openRole('calm', 'phone');
  await calm.page.emulateMedia({ reducedMotion: 'reduce' });
  await calm.page.goto('/');
  const first = await common(calm.page, 390, 844);
  await calm.page.evaluate(() => window.scrollTo(0, 300));
  await calm.page.waitForTimeout(6000);
  const later = await look(calm.page);
  assert.equal(later.playing, 'false');
  assert.equal(later.shown, first.shown, 'reduced motion: the clip stays on its first frame');
  assert.equal(first.shown, 1, 'the first frame is the opening narration');
  assert.equal(later.running, 0, 'reduced motion: no running animations');
  await calm.page.getByRole('radio', { name: 'Sci-fi' }).click();
  assert.equal(await calm.page.locator('img[src*="/landing/fantasy/"]').count(), 0, 'instant skin swap'); // prettier-ignore
  assert.equal((await look(calm.page)).running, 0, 'reduced motion: no crossfade');
  await calm.page.getByRole('button', { name: 'Play the clip' }).waitFor();
  assert.deepEqual(calm.errors, [], 'reduced motion: no console errors');
}
