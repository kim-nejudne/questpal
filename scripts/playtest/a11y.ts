// F75: the accessibility pass over every route. Each route opens in its own context (phones at
// 390×844, the table at 1920×1080), in the state other playtests drive it to, through their fakes:
// - axe-core (WCAG 2.0–2.2 A/AA rules) reports no serious or critical issue;
// - Tab reaches every visible control, and each shows the 3 px focus ring;
// - every button or link without words has a label;
// - at 150% text a phone page has no sideways scroll (the table: the TV still fits);
// then reduced motion on the demo, the TV and the seat: nothing moves longer than the 150 ms dice fade.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'playwright';
import {
  fakeFamily as fakeApproval,
  ID as APPROVAL_ID,
  PIN as APPROVAL_PIN,
} from './family-approve.ts';
import { fakeFamily } from './family-setup.ts';
import type { DeviceName, Harness } from './harness.ts';
import { playToEnd } from './demo-end.ts';
import { fakeSpeech, settled, startSession } from './demo-play.ts';
import { LAB } from './lab.ts';
import { fakeLibrary } from './library.ts';
import { GAME as SEAT_GAME, INFO, fakeRecognition, fakeSeat } from './seat.ts';
import { GAME, PLAYTHROUGH, fakeApi as fakeTable } from './table.ts';
import { PLAYTHROUGH as TRANSCRIPT, fakeTranscripts } from './transcripts.ts';
import { WORKSHOP } from './workshop.ts';

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const tableApi = fakeTable();
const seatApi = fakeSeat(INFO);
const KID = '00000000-0000-4000-8000-00000000000a';

type Route = {
  path: string;
  device?: DeviceName;
  /** Installs the fakes this route needs before it is opened. */
  setup?: (page: Page) => Promise<unknown>;
  /** Waits until the route shows its content (default: the first heading). */
  ready?: (page: Page) => Promise<unknown>;
  /** Console errors this state is expected to log (a refused request). */
  expected?: RegExp;
};

const overview = (page: Page) =>
  Promise.all([
    page.route('**/api/admin/overview', (r) => r.fulfill({ json: { spend: [{ category: 'demo', caps: [{ period: 'daily', spentUsd: 0.4, capUsd: 1.5 }] }], demoToday: { sessions: 5, completions: 3, flags: 1 }, flags: { demo_enabled: true, family_enabled: false, generation_enabled: false }, cache: [{ window: '1h', calls: 3, rate: 0.47 }, { window: '24h', calls: 40, rate: 0.62 }] } })), // prettier-ignore
    page.route('**/api/admin/demo-sessions', (r) => r.fulfill({ json: [] })),
    page.route('**/api/admin/families', (r) => r.fulfill({ json: [{ id: 'f1', name: 'ann', members: ['ann@example.test'] }] })), // prettier-ignore
    page.route('**/api/admin/me', (r) => r.fulfill({ json: { email: 'kim@example.test' } })),
    page.route('**/api/admin/generation-runs', (r) => r.fulfill({ json: [{ id: 'r1', category: 'reserve', status: 'stored', costUsd: 0.5, createdAt: '2026-12-06T12:00:00Z', finishedAt: '2026-12-06T12:05:00Z', steps: 8, error: null }] })), // prettier-ignore
    page.route('**/api/admin/invites', (r) => r.fulfill({ json: [{ id: 'i1', family: null, createdAt: '2026-12-05T12:00:00Z', expiresAt: '2099-12-12T12:00:00Z', usedAt: null, status: 'pending' }] })), // prettier-ignore
  ]);

const ROUTES: Route[] = [
  { path: '/' },
  { path: '/demo' },
  { path: '/demo/heroes?oneShot=test-oneshot' },
  {
    path: '/demo/play',
    setup: async (page) => {
      await fakeSpeech(page);
      await page.goto('/');
      await startSession(page);
    },
    ready: settled,
  },
  {
    path: '/demo/end',
    setup: async (page) => {
      await page.goto('/');
      await startSession(page);
      await playToEnd(page);
    },
  },
  {
    path: '/demo/paused',
    setup: (page) => page.route('**/api/demo/status', (r) => r.fulfill({ json: { open: false, returns: 'tomorrow' } })), // prettier-ignore
  },
  { path: '/privacy' },
  { path: '/lab', setup: (page) => page.route('**/api/lab', (r) => r.fulfill({ json: LAB })) },
  {
    path: '/workshop',
    setup: (page) => page.route('**/api/workshop', (r) => r.fulfill({ json: WORKSHOP })),
  },
  { path: '/login' },
  { path: '/login/setup#not-a-real-token' },
  { path: '/invite/not-a-real-token' },
  { path: '/join' },
  {
    path: '/join/ABCD',
    // Mocked: the real API rate-limits wrong codes per address, and playtests repeat.
    setup: (page) => page.route('**/api/join/preview', (r) => r.fulfill({ status: 404, json: { error: 'no_table' } })), // prettier-ignore
    ready: (p) => p.getByText('We couldn’t find that table.').waitFor(),
    expected: /status of 404/, // no table has this code
  },
  { path: '/admin', setup: overview, ready: (p) => p.getByRole('heading', { name: 'Parent invites' }).waitFor() }, // prettier-ignore
  { path: '/admin/generate', setup: overview },
  {
    path: '/family',
    setup: (page) => {
      const fake = fakeFamily(page);
      fake.state.kids.push({ id: KID, nickname: 'Mia', avatarId: 'mage', ageGroup: '9-10', strictness: 'standard', micEnabled: false, realDice: false }); // prettier-ignore
      return fake.install();
    },
    ready: (p) => p.getByText('Mia').first().waitFor(),
  },
  {
    path: `/family/kids/${KID}`,
    setup: (page) => {
      const fake = fakeFamily(page);
      fake.state.kids.push({ id: KID, nickname: 'Mia', avatarId: 'mage', ageGroup: '9-10', strictness: 'standard', micEnabled: false, realDice: false }); // prettier-ignore
      return fake.install();
    },
  },
  {
    path: '/family/library',
    setup: (page) => fakeLibrary(page).install(),
    ready: (p) => p.getByRole('article').first().waitFor(),
  },
  { path: '/family/generate', setup: (page) => fakeFamily(page).install() },
  {
    path: '/family/transcripts',
    setup: (page) => fakeTranscripts(page).install(),
    ready: (p) => p.getByRole('article').first().waitFor(),
  },
  {
    path: `/family/transcripts?playthrough=${TRANSCRIPT}`,
    setup: (page) => fakeTranscripts(page).install(),
    // With the grown-up log open and the delete's confirm step showing.
    ready: async (p) => {
      await p.locator('summary', { hasText: 'Grown-up log' }).click();
      await p.getByRole('button', { name: 'Delete adventure' }).click();
      await p.getByRole('button', { name: 'Delete forever' }).waitFor();
    },
  },
  {
    path: `/family/generate?campaign=${APPROVAL_ID}`,
    setup: (page) => fakeApproval(page).install(),
    // With the spoilers open behind the PIN: the sections and their Rewrite buttons.
    ready: async (p) => {
      await p.getByRole('button', { name: 'Show spoilers (grown-ups only)' }).click();
      await p.getByLabel('Parent PIN').fill(APPROVAL_PIN);
      await p.getByRole('button', { name: 'Show spoilers', exact: true }).click();
      await p.locator('.approval-section').filter({ hasText: 'Chapter 1' }).locator('summary').click(); // prettier-ignore
      await p.getByRole('button', { name: 'Rewrite this part' }).first().waitFor();
    },
  },
  {
    path: `/table/${PLAYTHROUGH}`,
    device: 'tv',
    setup: async (page) => {
      await fakeSpeech(page);
      await tableApi.install(page);
    },
    ready: async (page) => {
      await page.getByText('Waiting for players…').waitFor();
      tableApi.push(tableApi.row({ type: 'seat_joined', seatNo: 1, heroId: 'h1', name: 'Wren' }), { type: 'state', state: GAME }); // prettier-ignore
      await page.getByText('Chapter 1 · The Goblin Gate').waitFor();
    },
  },
  {
    path: '/seat',
    setup: async (page) => {
      await fakeRecognition(page);
      await seatApi.install(page);
    },
    // Pushed once the page listens: each install's stream starts where the last page left off.
    ready: async (page) => {
      await page.getByRole('heading', { name: 'Seat 1', level: 1 }).waitFor();
      seatApi.push(
        { type: 'state', state: SEAT_GAME },
        { type: 'reply', text: 'A goblin blocks the gate. What do you do?', choices: [{ text: 'Sneak past the guard', icon: 'sneak' }] }, // prettier-ignore
        { type: 'round', endsAt: new Date(Date.now() + 60_000).toISOString(), heroes: { h1: 'thinking' } }, // prettier-ignore
      );
      await page.getByRole('button', { name: 'Tap to talk' }).waitFor();
    },
  },
  { path: '/dev/components' },
];

/** axe-core over the page: the serious and critical violations, one line each. */
async function axe(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; impact: string; help: string; nodes: { target: string[] }[] }[] }> } }; // prettier-ignore
    const { violations } = await w.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, // prettier-ignore
      resultTypes: ['violations'],
    });
    return violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.impact} ${v.id} (${v.help}): ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(', ')}`); // prettier-ignore
  });
}

/** Marks the visible controls, Tabs through the page, and returns the missed and ring-less ones. */
async function keyboard(
  page: Page,
): Promise<{ missed: string[]; noRing: string[]; tabbed: number }> {
  const count = await page.evaluate(() => {
    const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'; // prettier-ignore
    const seenRadio = new Set<string>();
    const els = [...document.querySelectorAll<HTMLElement>(sel)].filter((el) => {
      if (el.closest('[inert], [aria-hidden="true"]') || el.tabIndex < 0) return false;
      // Rendered and visible: not display: none, nor inside a closed <details> (its summary opens
      // it). A visually hidden radio or checkbox (opacity 0, drawn by its label) still counts.
      if (!el.checkVisibility({ visibilityProperty: true })) return false;
      // Tab reaches one radio per group; the arrows move inside it.
      if (el instanceof HTMLInputElement && el.type === 'radio') {
        if (seenRadio.has(el.name)) return false;
        seenRadio.add(el.name);
      }
      return true;
    });
    els.forEach((el, i) => el.setAttribute('data-a11y-k', String(i)));
    (document.activeElement as HTMLElement | null)?.blur();
    return els.length;
  });
  const seen = new Set<string>();
  const noRing = new Set<string>();
  // Twice the controls: scrollable boxes (a spoiler's JSON) take a Tab stop of their own.
  for (let i = 0; i < 2 * count + 8 && seen.size < count; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const ring = (x: Element | null) => {
        if (!x) return false;
        const s = getComputedStyle(x);
        return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 3;
      };
      const radio = el instanceof HTMLInputElement && el.type === 'radio' ? document.querySelector(`[data-a11y-k][name="${el.name}"]`) : null; // prettier-ignore
      return {
        k: (radio ?? el).getAttribute('data-a11y-k'),
        name: el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 40) || el.id || el.tagName, // prettier-ignore
        // An input drawn by its label shows the ring on the label (`:has(:focus-visible)`).
        ring: ring(el) || ring(el.closest('label')) || ring(el.parentElement),
      };
    });
    if (!at?.k) continue;
    seen.add(at.k);
    if (!at.ring) noRing.add(at.name);
  }
  const missed = await page.evaluate(
    (s) =>
      [...document.querySelectorAll<HTMLElement>('[data-a11y-k]')]
        .filter((el) => !s.includes(el.getAttribute('data-a11y-k')!))
        .map((el) => el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 40) || el.outerHTML.slice(0, 80)), // prettier-ignore
    [...seen],
  );
  return { missed, noRing: [...noRing], tabbed: seen.size };
}

/** Buttons and links with no words of their own need a label. */
const unlabelled = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button, a[href], [role="button"]')]
      .filter((el) => el.checkVisibility({ visibilityProperty: true }))
      .filter((el) => !/[\p{L}\p{N}]/u.test(el.textContent ?? ''))
      .filter(
        (el) => !['aria-label', 'aria-labelledby', 'title'].some((a) => el.getAttribute(a)?.trim()),
      )
      .filter(
        (el) =>
          ![...el.querySelectorAll('img[alt]')].some((img) => img.getAttribute('alt')!.trim()),
      )
      .map((el) => el.outerHTML.slice(0, 100)),
  );

/** A new context's page; tsx (esbuild keepNames) wraps named inner functions in `__name`. */
async function role(h: Harness, name: string, device: DeviceName): Promise<Page> {
  const { page } = await h.openRole(name, device, '/');
  await page.context().addInitScript('globalThis.__name ??= (f) => f');
  await page.reload();
  return page;
}

async function open(h: Harness, r: Route, name: string): Promise<Page> {
  const page = await role(h, name, r.device ?? 'phone');
  await r.setup?.(page);
  await page.goto(r.path);
  await (r.ready ?? ((p: Page) => p.locator('h1').first().waitFor()))(page);
  await page.waitForTimeout(300);
  return page;
}

/**
 * Animations still running longer than the 150 ms dice fade (or forever). A stepped one (the sheet
 * glow: on, then off at once) changes a color without motion or a fade, so it doesn't count.
 */
const moving = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running')
      .filter((a) => {
        const t = a.effect!.getComputedTiming();
        const frames = (a.effect as KeyframeEffect).getKeyframes();
        const stepped = frames.every((f) => /^step/.test(f.easing ?? ''));
        if (stepped && Number(t.duration) <= 2000) return false; // up to --dur-glow
        return t.iterations === Infinity || Number(t.duration) > 150;
      })
      .map((a) => {
        const el = (a.effect as KeyframeEffect).target as Element | null;
        return `${(a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty} on ${el?.className}`; // prettier-ignore
      }),
  );

export default async function a11y(h: Harness): Promise<void> {
  const problems: string[] = [];
  const errors: string[] = [];
  for (const [i, r] of ROUTES.entries()) {
    const page = await open(h, r, `r${i}`);
    const where = `${r.path} (${r.device ?? 'phone'})`;
    for (const v of await axe(page)) problems.push(`${where}: axe ${v}`);
    for (const n of await unlabelled(page)) problems.push(`${where}: no label on ${n}`);
    const { missed, noRing, tabbed } = await keyboard(page);
    console.log(`${where}: axe done, Tab reached ${tabbed} controls`);
    for (const n of missed) problems.push(`${where}: Tab never reaches "${n}"`);
    for (const n of noRing) problems.push(`${where}: no 3 px focus ring on "${n}"`);

    // 150% text: a phone page still fits 390 px; the TV still fits its screen.
    await page.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
    await page.reload();
    await (r.ready ?? ((p: Page) => p.locator('h1').first().waitFor()))(page);
    const size = await page.evaluate(() => ({
      w: document.documentElement.scrollWidth,
      scale: document.documentElement.style.getPropertyValue('--text-scale'),
    }));
    assert.equal(size.scale, '1.5', `${where}: 150% text is on`);
    const width = r.device === 'tv' ? 1920 : 390;
    if (size.w > width) problems.push(`${where}: sideways scroll at 150% text (${size.w} px)`);
    const logged = h.roles.get(`r${i}`)!.errors.filter((e) => !r.expected?.test(e));
    errors.push(...logged.map((e) => `${where}: ${e}`));
    h.roles.delete(`r${i}`); // closed, so the end screenshot skips it
    await page.context().close();
  }

  // Reduced motion: the demo's turn, the TV's reply and the seat's mic.
  const demo = await role(h, 'calm-demo', 'phone');
  await demo.emulateMedia({ reducedMotion: 'reduce' });
  await fakeSpeech(demo);
  await startSession(demo);
  await demo.goto('/demo/play');
  await settled(demo);
  await demo.locator('.play-controls .btn-secondary').first().click();
  for (let t = 0; t < 20; t++) {
    for (const m of await moving(demo)) problems.push(`/demo/play reduced motion: ${m}`);
    await demo.waitForTimeout(100);
  }
  await settled(demo);
  assert.equal(await demo.locator('.word').count(), 0, 'no word fades with reduced motion');

  const api = fakeTable();
  const tv = await role(h, 'calm-tv', 'tv');
  await tv.emulateMedia({ reducedMotion: 'reduce' });
  await fakeSpeech(tv, { holdMs: 4000 });
  await api.install(tv);
  await tv.goto(`/table/${PLAYTHROUGH}`);
  api.push({ type: 'state', state: GAME }, { type: 'writing' });
  await tv.getByText('The DM is writing…').waitFor();
  for (const m of await moving(tv)) problems.push(`/table reduced motion (writing): ${m}`);
  const reply = 'A goblin guard snorts awake. “Who goes there?” he squeaks, and drops his keys.';
  api.push(
    api.row({ type: 'check_resolved', heroId: 'h1', stat: 'quick', d20: 14, total: 17, target: 10, success: true }), // prettier-ignore
    { type: 'reply', text: reply },
  );
  await tv.locator('.tv-reply').filter({ hasText: reply }).waitFor({ timeout: 2000 }); // whole, at once: no typewriter
  for (const m of await moving(tv)) problems.push(`/table reduced motion (reply): ${m}`);

  const seatApi = fakeSeat(INFO);
  const seat = await role(h, 'calm-seat', 'phone');
  await seat.emulateMedia({ reducedMotion: 'reduce' });
  await fakeRecognition(seat);
  await seatApi.install(seat);
  await seat.goto('/seat');
  seatApi.push(
    { type: 'state', state: SEAT_GAME },
    { type: 'round', endsAt: new Date(Date.now() + 60_000).toISOString(), heroes: { h1: 'thinking' } }, // prettier-ignore
  );
  await seat.getByRole('button', { name: 'Tap to talk' }).click();
  await seat.getByRole('button', { name: 'Listening… tap to stop' }).waitFor();
  await seat.waitForTimeout(300);
  for (const m of await moving(seat)) problems.push(`/seat reduced motion (listening): ${m}`);

  for (const r of h.roles.values()) errors.push(...r.errors.map((e) => `${r.name}: ${e}`));
  const unique = [...new Set(problems)];
  assert.deepEqual(unique, [], `accessibility problems:\n${unique.join('\n')}`);
  assert.deepEqual(errors, [], 'no console errors');
}
