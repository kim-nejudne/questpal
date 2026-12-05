// F25: the landing page at 390×844 and 1280×800: no console errors, no horizontal scroll, Play the
// demo links to /demo, the footer links, 48 px targets, the clip plays and pauses, and with reduced
// motion it stays on its static first frame.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

const look = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector('main')!.getBoundingClientRect();
    return {
      scrollWidth: document.documentElement.scrollWidth,
      main: { left: main.left, width: main.width },
      shown: document.querySelectorAll('.clip-frame[data-shown="true"]').length,
      playing: document.querySelector('.clip')?.getAttribute('data-playing'),
      clipHeight: document.querySelector('.clip')!.getBoundingClientRect().height,
      brokenIcons: [...document.querySelectorAll<HTMLImageElement>('img.icon')]
        .filter((img) => !img.complete || img.naturalWidth === 0)
        .map((img) => img.src),
      smallTargets: [...document.querySelectorAll('main a, main button.clip-toggle')]
        .map(
          (a) =>
            [
              a.textContent?.trim() || a.getAttribute('aria-label'),
              a.getBoundingClientRect(),
            ] as const,
        )
        .filter(([, r]) => r.height < 48 || r.width < 48)
        .map(([name]) => name),
    };
  });

async function common(page: Page, width: number): Promise<void> {
  await page.getByRole('heading', { name: 'Claude is the Dungeon Master.' }).waitFor();
  // Not networkidle: Next keeps its prefetch of a route that doesn't exist yet (/demo, /login) open.
  await page.waitForLoadState('load');
  await page.waitForFunction(() =>
    [...document.images].every((img) => img.complete && img.naturalWidth > 0),
  );
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const play = page.getByRole('link', { name: 'Play the demo' });
  assert.equal(await play.getAttribute('href'), '/demo');
  const hrefs = { GitHub: 'https://github.com/kim-nejudne/questpal', '/lab': '/lab', 'Campaign Workshop': '/workshop', Privacy: '/privacy' }; // prettier-ignore
  const footer = page.locator('footer');
  for (const [name, href] of Object.entries(hrefs))
    assert.equal(await footer.getByRole('link', { name, exact: true }).getAttribute('href'), href);
  assert.equal(await page.getByRole('link', { name: 'Family login' }).getAttribute('href'), '/login'); // prettier-ignore
  await page.getByRole('heading', { name: 'The LLM tells the story. Code keeps score.' }).waitFor();
  await page.getByText('Family accounts are invite-only.').waitFor();
  const l = await look(page);
  assert.ok(l.scrollWidth <= width, `no horizontal scroll at ${width} (${l.scrollWidth})`);
  assert.deepEqual(l.brokenIcons, [], 'every icon loads');
  assert.deepEqual(l.smallTargets, [], 'every link and the clip toggle are at least 48×48');
}

export default async function landing(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/');
  await common(phone.page, 390);
  // The clip plays: the goblin line appears (at 5 s), then Pause stops it.
  await phone.page.getByRole('button', { name: 'Pause the clip' }).waitFor();
  const startHeight = (await look(phone.page)).clipHeight;
  await phone.page.waitForFunction(
    () => document.querySelectorAll('.clip-frame[data-shown="true"]').length >= 4,
    undefined,
    { timeout: 10_000 },
  );
  await h.screenshot('playing');
  assert.equal((await look(phone.page)).clipHeight, startHeight, 'the clip keeps its height as frames appear'); // prettier-ignore
  await phone.page.getByRole('button', { name: 'Pause the clip' }).click();
  const paused = (await look(phone.page)).shown;
  await phone.page.waitForTimeout(3000);
  assert.equal((await look(phone.page)).shown, paused, 'paused clip stays put');
  await phone.page.getByRole('button', { name: 'Play the clip' }).waitFor();
  assert.deepEqual(phone.errors, [], 'phone: no console errors');

  const desktop = await h.openRole('desktop', 'desktop', '/');
  await common(desktop.page, 1280);
  const d = await look(desktop.page);
  assert.ok(d.main.width <= 640, `desktop column at most 640 px (${d.main.width})`);
  assert.ok(Math.abs(d.main.left - (1280 - d.main.width) / 2) <= 1, 'desktop column centered');
  assert.deepEqual(desktop.errors, [], 'desktop: no console errors');

  // The smallest phone, at the largest text size (set the way the text-size control stores it).
  const small = await h.openRole('small', 'small', '/');
  await small.page.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
  await small.page.reload();
  await common(small.page, 360);
  assert.equal(
    await small.page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--text-scale').trim(),
    ),
    '1.5',
  );
  assert.deepEqual(small.errors, [], 'small phone: no console errors');

  // Reduced motion: the first frame stays, with the play overlay, until the visitor presses play.
  const calm = await h.openRole('calm', 'phone');
  await calm.page.emulateMedia({ reducedMotion: 'reduce' });
  await calm.page.goto('/');
  await common(calm.page, 390);
  const first = await look(calm.page);
  await calm.page.waitForTimeout(6000);
  const later = await look(calm.page);
  assert.equal(later.playing, 'false');
  assert.equal(later.shown, first.shown, 'reduced motion: the clip stays on its first frame');
  assert.equal(first.shown, 1, 'the first frame is the opening narration');
  await calm.page.getByRole('button', { name: 'Play the clip' }).waitFor();
  assert.deepEqual(calm.errors, [], 'reduced motion: no console errors');
}
