// F25, F82, F83, F84, F85: the landing page at 360×640, 390×844, 820×1180, 1280×800 and 1440×900: no console
// errors, no horizontal scroll, Play the demo inside the first viewport (and the world picker at 390×844
// and 1280×800), the links, 48 px targets, the world picker (click, keys, More worlds, data-skin, art),
// the clip plays and pauses (aria-pressed, back to its first frame), the trace card beside it on
// desktop (its tool row follows the clip's chip) and the disclosure on phones, the steps' h2 on one
// line at ≥1024, the interlude's plate follows the skin, ④'s six nodes on one row at ≥1024 (equal,
// no node text overflowing, even at 150%) and stacked below with their callouts, and with reduced
// motion nothing animates. ⑤ shows the tiles from GET /api/lab (rendered on the server, cached 60 s)
// or, when the page was rendered without it, the offline panel; PLAYTEST_LAB=live|offline pins which one
// the first page load must show (build with the API up for live; down for offline, then run within 60 s).
// ⑥ the invite note with Play the demo, and the footer.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { DeviceName, Harness } from './harness.ts';

const look = (page: Page) =>
  page.evaluate(() => {
    // No local functions in here: tsx's __name helper doesn't exist in the page.
    return {
      scrollWidth: document.documentElement.scrollWidth,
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
      pressed: document.querySelector('.clip-toggle')?.getAttribute('aria-pressed'),
      trace: document.querySelector('.trace-card')!.getBoundingClientRect().height,
      linked: [...document.querySelectorAll('.uth-tool[data-linked]')].filter((r) => r.getClientRects().length).map((r) => r.getAttribute('data-tool')), // prettier-ignore
      ringed: document.querySelectorAll('.clip-frame[data-linked="true"][data-shown="true"] .chip')
        .length,
      stepsH2Lines: Math.round(document.querySelector('#steps-title')!.getBoundingClientRect().height / parseFloat(getComputedStyle(document.querySelector('#steps-title')!).lineHeight)), // prettier-ignore
      interlude: getComputedStyle(document.querySelector('.interlude-plate')!).backgroundImage,
      clipHeight: document.querySelector('.clip')!.getBoundingClientRect().height,
      // Lazy images (the step spots) load when scrolled near; `steps()` checks them.
      brokenImages: [...document.images]
        .filter((img) => img.loading !== 'lazy' && (!img.complete || img.naturalWidth === 0))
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

const imagesLoaded = (page: Page, lazy = false) =>
  page.waitForFunction(
    (lazy) =>
      [...document.images]
        .filter((img) => lazy || img.loading !== 'lazy')
        .every((img) => img.complete && img.naturalWidth > 0),
    lazy,
  );

/** ④ The diagram: on one row at ≥1024 px (equal nodes, the lanes, the three callouts), stacked
 * below with the callouts under their nodes; never a node line wider than its node. */
async function diagram(page: Page, row: boolean, shot: string) {
  const block = page.locator('#under-the-hood');
  await block.scrollIntoViewIfNeeded();
  const g = await page.evaluate(() => ({
    nodes: [...document.querySelectorAll('.flow-node')].map((n) => n.getBoundingClientRect().toJSON() as DOMRect), // prettier-ignore
    overflow: [...document.querySelectorAll('.flow-node > span, .flow-node > strong')].filter((e) => e.scrollWidth > e.clientWidth + 0.5).map((e) => e.textContent), // prettier-ignore
    callouts: [...document.querySelectorAll('.callout')].filter((c) => c.checkVisibility()).map((c) => c.querySelector('h3')!.textContent), // prettier-ignore
    lane: document.querySelector('.flow-lane')!.checkVisibility(),
    pill: document.querySelector('.flow-pill')!.checkVisibility(),
  }));
  assert.equal(g.nodes.length, 6);
  assert.deepEqual(g.overflow, [], `no node text wider than its node (${shot})`);
  const [first] = g.nodes as [DOMRect];
  if (row) {
    assert.ok(g.nodes.every((n) => Math.abs(n.y - first.y) <= 1 && Math.abs(n.width - first.width) <= 1 && Math.abs(n.height - first.height) <= 1), `six equal nodes on one row (${shot})`); // prettier-ignore
    assert.ok(g.lane && g.pill, 'the narration lane and the reject pill are drawn');
    assert.deepEqual(g.callouts, ['Hard cost caps', 'Rules in code, not in the prompt', 'Evals on every prompt change']); // prettier-ignore
  } else {
    assert.ok(g.nodes.every((n, i) => Math.abs(n.x - first.x) <= 1 && (i === 0 || n.y > g.nodes[i - 1]!.y + g.nodes[i - 1]!.height)), `nodes stacked (${shot})`); // prettier-ignore
    assert.ok(!g.lane && !g.pill, 'no lanes when stacked');
    assert.deepEqual(g.callouts, ['Hard cost caps', 'Narration takes the other lane', 'Rules in code, not in the prompt', 'Evals on every prompt change']); // prettier-ignore
  }
  assert.ok((await look(page)).scrollWidth <= page.viewportSize()!.width, `no horizontal scroll (${shot})`); // prettier-ignore
  await block.screenshot({ path: `.playtest/landing/${shot}-under-the-hood.png` });
}

/** ⑤ Live numbers: the tiles (eval rows or "No smoke run yet", four caps rows with bars, the two small
 * tiles, bottoms aligned on desktop, sharing a row on phones) or the offline panel; then ⑥. */
async function numbers(page: Page, shot: string, want?: string) {
  const section = page.locator('section.live');
  await section.scrollIntoViewIfNeeded();
  const offline = await section.getByText('Live numbers are offline').isVisible();
  if (want) assert.equal(offline ? 'offline' : 'live', want, `⑤ renders ${want} (${shot})`);
  const g = await page.evaluate(() => ({
    updated: document.querySelector('.live-updated')?.textContent ?? null,
    rows: [...document.querySelectorAll('.live-evals .live-rows > li')].map((li) => [li.querySelector('.live-status')!.textContent, li.querySelector('small')!.textContent, li.querySelector('.live-frac')!.textContent]), // prettier-ignore
    noRun: !!document.querySelector('.live-evals')?.textContent?.includes('No smoke run yet'),
    caps: [...document.querySelectorAll('.live-caps .live-rows > li')].map((li) => [li.querySelector('b')!.textContent, li.querySelector('.live-bar')!.getBoundingClientRect().height]), // prettier-ignore
    tiles: [...document.querySelectorAll('.live-tile')].map((t) => t.getBoundingClientRect().toJSON() as DOMRect), // prettier-ignore
    offlineCaps: [...document.querySelectorAll('.live-offline-caps li')].map(
      (li) => li.textContent,
    ),
    offlineLinks: [...document.querySelectorAll('.live-offline-links a')].map((a) => [a.textContent, a.getAttribute('href')]), // prettier-ignore
    invite: document.querySelector('.invite')!.getBoundingClientRect().width,
    invitePlay: document.querySelector('.invite a.btn-primary')?.getAttribute('href'),
  }));
  if (offline) {
    assert.deepEqual(g.offlineCaps, ['demo $0.30 / session · $1.50 / day · $7.50 / month · $45 lifetime', 'family $25 lifetime', 'testing $19 lifetime', 'reserve $3 lifetime']); // prettier-ignore
    assert.deepEqual(g.offlineLinks, [['Try /lab →', '/lab'], ['Eval suites on GitHub →', 'https://github.com/kim-nejudne/questpal/tree/main/evals']]); // prettier-ignore
    assert.equal(g.updated, null, 'offline: no render time');
  } else {
    assert.match(g.updated ?? '', /^updated \d\d:\d\d UTC · cached 60 s$/);
    assert.ok(g.noRun || g.rows.length > 0, 'eval rows or the no-run note');
    for (const [status, gate, frac] of g.rows) {
      assert.match(status!, /^(✓ pass|✗ miss)$/);
      assert.match(gate!, /gate ·|shown only/);
      assert.match(frac!, /^\d+\/\d+$/, 'a fraction, never a percentage');
    }
    const order = g.rows.map(([, gate]) => (gate!.startsWith('hard') ? 0 : 1));
    assert.deepEqual(order, [...order].sort(), 'hard gates first');
    assert.deepEqual(g.caps, [
      ['demo', 4],
      ['family', 4],
      ['testing', 4],
      ['reserve', 4],
    ]);
    const [evals, caps, a, b] = g.tiles as [DOMRect, DOMRect, DOMRect, DOMRect];
    if (page.viewportSize()!.width >= 1024) {
      assert.ok(Math.abs(evals.bottom - a.bottom) <= 1 && Math.abs(a.bottom - b.bottom) <= 1, `bottoms aligned (${shot})`); // prettier-ignore
      assert.ok(caps.left > evals.right && a.top > caps.bottom, `eval tile left, caps over the small tiles (${shot})`); // prettier-ignore
    } else {
      assert.ok(Math.abs(a.top - b.top) <= 1 && a.top > caps.bottom && caps.top > evals.bottom, `stacked, the small tiles share a row (${shot})`); // prettier-ignore
    }
  }
  assert.ok(g.invite <= 886, `the invite panel is at most 886 px (${g.invite})`);
  assert.equal(g.invitePlay, '/demo');
  assert.ok((await look(page)).scrollWidth <= page.viewportSize()!.width, `no horizontal scroll (${shot})`); // prettier-ignore
  await section.screenshot({ path: `.playtest/landing/${shot}-numbers.png` });
  await page.locator('.invite-band').screenshot({ path: `.playtest/landing/${shot}-invite.png` });
}

/** ③ The step spots load once scrolled to. */
async function steps(page: Page) {
  await page.locator('.steps').scrollIntoViewIfNeeded();
  await imagesLoaded(page, true);
}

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
  await page.getByRole('heading', { name: 'Watch a turn, then read its trace.' }).waitFor();
  await page.getByRole('heading', { name: 'One TV, a phone per kid, one referee.' }).waitFor();
  await page.getByText('Behind every roll, one pure function.').waitFor();
  await page.getByText('Demo replay · 12 s loop, muted').or(page.getByText('Paused · first frame')).waitFor(); // prettier-ignore
  await page.getByRole('heading', { name: 'The LLM narrates. Code enforces.' }).waitFor();
  await page.getByText('Family accounts are invite-only.').waitFor();
  const l = await look(page);
  assert.equal(l.skin, 'fantasy');
  assert.ok(l.scrollWidth <= width, `no horizontal scroll at ${width} (${l.scrollWidth})`);
  assert.deepEqual(l.brokenImages, [], 'every image loads');
  assert.deepEqual(l.smallTargets, [], 'every link and button is at least 48×48');
  assert.ok(l.play <= height, `Play the demo inside the first viewport at ${width}×${height} (${l.play})`); // prettier-ignore
  // Only the active skin's layers load.
  assert.deepEqual(l.art, ['/landing/fantasy/plate.webp', '/landing/fantasy/creature.webp', '/landing/fantasy/characters.webp']); // prettier-ignore
  assert.ok(l.loadedArt.every((p) => /^\/landing\/(fantasy|steps)\//.test(p)), `only fantasy art (and the step spots) loads (${l.loadedArt})`); // prettier-ignore
  assert.match(
    l.interlude,
    /\/landing\/fantasy\/plate\.webp/,
    'the interlude shows the fantasy plate',
  );
  // ③ steps
  assert.equal(await page.locator('.steps-list > li').count(), 3);
  if (width >= 1024) assert.equal(l.stepsH2Lines, 1, `steps h2 on one line at ${width}`);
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
  // First, while the page is the one the run started with (ISR regenerates it after 60 s).
  await numbers(phone.page, 'phone', process.env.PLAYTEST_LAB);
  await phone.page.evaluate(() => window.scrollTo(0, 0));
  // The clip plays: the goblin line appears (at 5 s), then Pause stops it on its first frame.
  const pause = phone.page.getByRole('button', { name: 'Pause the clip' });
  assert.equal(await pause.getAttribute('aria-pressed'), 'false', 'playing: not pressed');
  const startHeight = (await look(phone.page)).clipHeight;
  await phone.page.waitForFunction(
    () => document.querySelectorAll('.clip-frame[data-shown="true"]').length >= 4,
    undefined,
    { timeout: 10_000 },
  );
  assert.equal((await look(phone.page)).clipHeight, startHeight, 'the clip keeps its height as frames appear'); // prettier-ignore
  await pause.click();
  assert.equal(await pause.getAttribute('aria-pressed'), 'true', 'Pause toggles aria-pressed');
  const paused = await look(phone.page);
  assert.equal(paused.shown, 1, 'paused: the first frame only');
  assert.equal(paused.ringed, 0, 'paused: no chip ringed');
  await phone.page.getByText('Paused · first frame · press Play to replay').waitFor();
  await phone.page.waitForTimeout(3000);
  assert.equal((await look(phone.page)).shown, 1, 'paused clip stays put');
  // Phone: the trace is a disclosure under the clip.
  const disclose = phone.page.getByRole('button', { name: /Show this turn’s trace/ });
  assert.equal(await disclose.getAttribute('aria-expanded'), 'false');
  assert.equal(await phone.page.locator('.trace-card').isVisible(), false, 'phone: trace closed');
  await disclose.click();
  assert.equal(await disclose.getAttribute('aria-expanded'), 'true');
  await phone.page.locator('.trace-turn[data-current] .uth-turn').waitFor();
  assert.equal(
    await phone.page.locator('.uth-turn:visible').count(),
    1,
    'phone: only this turn’s card',
  );
  assert.ok((await look(phone.page)).scrollWidth <= 390, 'phone: trace open, no horizontal scroll');
  await phone.page.locator('.see').screenshot({ path: '.playtest/landing/phone-trace.png' });
  await steps(phone.page);
  await phone.page.locator('.steps').screenshot({ path: '.playtest/landing/phone-steps.png' });
  await phone.page
    .locator('.interlude')
    .screenshot({ path: '.playtest/landing/phone-interlude.png' });
  await pause.click();
  assert.equal(await pause.getAttribute('aria-pressed'), 'false', 'Play toggles aria-pressed back');
  // Phone: More worlds is a bottom sheet.
  await phone.page.getByRole('button', { name: 'More worlds' }).click();
  const sheet = await phone.page.getByRole('listbox').boundingBox();
  assert.ok(sheet && Math.abs(sheet.y + sheet.height - 844) <= 1 && sheet.width === 390, 'phone: bottom sheet'); // prettier-ignore
  await phone.page.screenshot({ path: '.playtest/landing/phone-sheet.png' });
  await phone.page.keyboard.press('Escape');
  await pickPirates(phone.page);
  await phone.page.screenshot({ path: '.playtest/landing/phone-pirates.png' });
  await diagram(phone.page, false, 'phone');
  assert.deepEqual(phone.errors, [], 'phone: no console errors');

  const desktop = await size(h, 'desktop', 1280, 800, true);
  const d = await look(desktop.page);
  // Desktop: the trace card beside the clip, equal heights; no disclosure. Its tool row follows the
  // clip: once the gold chip shows, change_gold is tinted and the chip ringed.
  assert.ok(await desktop.page.locator('.trace-card').isVisible(), 'desktop: trace card visible');
  assert.equal(await desktop.page.getByRole('button', { name: /Show this turn’s trace/ }).isVisible(), false); // prettier-ignore
  const clipBox = (await desktop.page.locator('.clip').boundingBox())!;
  const traceBox = (await desktop.page.locator('.trace-card').boundingBox())!;
  assert.ok(Math.abs(clipBox.height - traceBox.height) <= 1 && Math.abs(clipBox.y - traceBox.y) <= 1, 'clip and trace: side by side, equal heights'); // prettier-ignore
  assert.deepEqual(d.linked, [], 'nothing tinted on the first frame');
  await desktop.page.waitForFunction(() => document.querySelector('.uth-tool[data-linked]'), undefined, { timeout: 10_000 }); // prettier-ignore
  const dl = await look(desktop.page);
  assert.deepEqual(dl.linked, ['change_gold'], 'the gold chip’s change_gold row is tinted');
  assert.equal(dl.ringed, 1, 'the gold chip is ringed');
  await desktop.page.locator('.see').screenshot({ path: '.playtest/landing/desktop-see.png' });
  await steps(desktop.page);
  await desktop.page.locator('.steps').screenshot({ path: '.playtest/landing/desktop-steps.png' });
  await diagram(desktop.page, true, 'desktop');
  await desktop.page.setViewportSize({ width: 1024, height: 768 });
  await diagram(desktop.page, true, 'desktop-1024');
  await numbers(desktop.page, 'desktop-1024');
  await desktop.page.setViewportSize({ width: 1280, height: 800 });
  await keyboard(desktop.page);
  await desktop.page.screenshot({ path: '.playtest/landing/desktop-underwater.png' });
  assert.match((await look(desktop.page)).interlude, /\/landing\/plate-blur\.webp/, 'skins without art: blurred plate in the interlude'); // prettier-ignore
  assert.deepEqual(desktop.errors, [], 'desktop: no console errors');

  const wide = await size(h, 'wide', 1440, 900, false);
  await pickPirates(wide.page);
  await wide.page.screenshot({ path: '.playtest/landing/wide-pirates.png' });
  assert.match((await look(wide.page)).interlude, /\/landing\/pirates\/plate\.webp/, 'the interlude follows the skin'); // prettier-ignore
  await wide.page.locator('.interlude').screenshot({ path: '.playtest/landing/wide-interlude-pirates.png' }); // prettier-ignore
  await steps(wide.page);
  await diagram(wide.page, true, 'wide');
  await numbers(wide.page, 'wide');
  await wide.page.screenshot({ path: '.playtest/landing/wide-full.png', fullPage: true });
  await wide.page.getByRole('radio', { name: 'Sci-fi' }).click();
  await wide.page.waitForFunction(() => !document.querySelector('img[src*="/landing/pirates/"]'));
  await imagesLoaded(wide.page);
  await wide.page.screenshot({ path: '.playtest/landing/wide-scifi.png' });
  assert.deepEqual(wide.errors, [], 'wide: no console errors');

  const tablet = await size(h, 'tablet', 820, 1180, true);
  assert.ok(await tablet.page.getByRole('button', { name: /Show this turn’s trace/ }).isVisible(), 'tablet: the trace disclosure'); // prettier-ignore
  await steps(tablet.page);
  await diagram(tablet.page, false, 'tablet');
  await numbers(tablet.page, 'tablet');
  await tablet.page.screenshot({ path: '.playtest/landing/tablet-full.png', fullPage: true });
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
    await diagram(big.page, device === 'wide', `${device}-text-150`);
    await numbers(big.page, `${device}-text-150`);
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
  assert.equal(later.pressed, 'true', 'reduced motion: the toggle starts pressed (paused)');
  assert.equal(later.shown, first.shown, 'reduced motion: the clip stays on its first frame');
  assert.equal(first.shown, 1, 'the first frame is the opening narration');
  assert.equal(later.running, 0, 'reduced motion: no running animations');
  await calm.page.getByRole('radio', { name: 'Sci-fi' }).click();
  assert.equal(await calm.page.locator('img[src*="/landing/fantasy/"]').count(), 0, 'instant skin swap'); // prettier-ignore
  assert.equal((await look(calm.page)).running, 0, 'reduced motion: no crossfade');
  await calm.page.getByText('Paused · first frame · press Play to replay').waitFor();
  assert.deepEqual(calm.errors, [], 'reduced motion: no console errors');
}
