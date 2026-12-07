// F59: the TV table screen `/table/:id` at 1920×1080 (mock `table.html`, explore), with the F57
// lobby's checks. Signed out goes through the real API (401). The signed-in parent and the table's
// stream on the API host are route-mocked over one message log, since nothing sends the round
// loop's messages before F61 (DECISIONS 79): lobby with the big QR and code → a join → the game →
// a round with the ring → "The DM is writing…" → a reply typed out at 40 cps with the spoken
// sentence underlined (fake `speechSynthesis` reporting boundaries) → a tap shows the rest, chips
// and the last roll → read-aloud toggle saved to the family → 150% text without page overflow →
// reduced motion shows a reply at once → the seat removed from Settings → the session's end; then
// 360×640 and a missing playthrough. tables.test.ts and tv.test.ts cover the API and the reducer.
import assert from 'node:assert/strict';
import type { TableView } from '../../packages/shared/src/index.ts';
import type { Page, Route } from 'playwright';
import { fakeSpeech } from './demo-play.ts';
import { layout } from './family-setup.ts';
import type { Harness } from './harness.ts';

export const PLAYTHROUGH = '00000000-0000-4000-8000-000000000001';
const HEROES = [
  { id: 'h1', name: 'Wren', archetype: 'sharpshooter', hp: 9, hpMax: 12, tokens: 1 },
  { id: 'h2', name: 'Bramble', archetype: 'protector', hp: 12, hpMax: 12, tokens: 0 },
  { id: 'h3', name: 'Pip', archetype: 'brain', hp: 8, hpMax: 8, tokens: 2 },
];
const TABLE: TableView = {
  id: '00000000-0000-4000-8000-0000000000b1',
  playthroughId: PLAYTHROUGH,
  title: 'Dragonfall Keep',
  code: 'KQXT',
  joinToken: 'A'.repeat(22),
  status: 'lobby',
  sessionNo: 1,
  lobbyUntil: new Date(Date.now() + 30 * 60_000).toISOString(),
  lastTime: null,
  seats: HEROES.map((h, i) => ({ seatNo: i + 1, heroId: h.id, name: h.name, archetype: h.archetype as 'protector', taken: false })), // prettier-ignore
};
const hero = (h: (typeof HEROES)[number]) => ({ ...h, stats: { strong: 1, quick: 3, clever: 2 }, defense: 11, moves: [], items: [], gold: 5, level: 1, levelUps: 0 }); // prettier-ignore
const arch = (archetype: string, themedName: string) => ({ archetype, themedName, description: '', stats: {}, hp: 10, defense: 11, moves: [], startingGear: [], startingGold: 0 }); // prettier-ignore
/** The player projection of a game at the Goblin Gate, as F61 will send it. */
export const GAME = {
  campaign: {
    meta: { id: 'c', version: 1, title: 'Dragonfall Keep', themeId: 'fantasy', length: 'one-shot', tone: 'silly', ageRange: { min: 6, max: 12 }, summary: '' }, // prettier-ignore
    archetypes: [
      arch('sharpshooter', 'Ranger'),
      arch('protector', 'Knight'),
      arch('brain', 'Wizard'),
    ],
    world: { name: 'The Realm', description: '' },
    chapters: [{ id: 'ch1', number: 1, title: 'The Goblin Gate', goalHint: '' }],
    locations: [{ id: 'gate', name: 'Goblin Gate', chapterId: 'ch1', connections: [], description: '' }], // prettier-ignore
    npcs: [],
    clues: [],
    items: [],
    shop: [],
    monsters: [],
  },
  chapterId: 'ch1',
  locationId: 'gate',
  round: 1,
  finished: false,
  heroes: HEROES.map(hero),
  checks: {},
  canReroll: [],
  combat: null,
  discovered: { location: ['gate'], clue: [], npc: [], item: [] },
};
const SENTENCE_1 = 'The castle gate creaks open.';
const LAST_TIME =
  'Wren and Bramble sneaked past the sleepy goblin guard and found a glowing lantern by the Goblin Gate. Ember the dragon is still snoring somewhere above.';
const REPLY = `${SENTENCE_1} Warm smoke curls over the wall, and somewhere far above, Ember the dragon snores like a kettle. A goblin guard snorts awake. “Who goes there?” he squeaks, and drops his keys. What do you do, heroes?`; // prettier-ignore

/** One table session as the API would stream it: every message, in order, with its SSE id. */
export function fakeApi() {
  const log: string[] = [];
  const sent: { method: string; path: string; body: unknown }[] = [];
  const push = (...msgs: object[]) => msgs.forEach((m) => log.push(JSON.stringify(m)));
  const row = (event: object) => ({ type: 'tool_event', event });
  async function install(page: Page) {
    // The messages this page hasn't had, then the response ends and EventSource comes back after
    // `retry`. Chrome sends no Last-Event-ID to an intercepted stream, so the page's cursor is kept
    // here (tables.test.ts covers the real replay from Last-Event-ID).
    let cursor = 0;
    const stream = (r: Route) => {
      const body = log.slice(cursor).map((m, i) => `id: ${cursor + i + 1}\ndata: ${m}\n\n`).join(''); // prettier-ignore
      cursor = log.length;
      return r.fulfill({
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
          'access-control-allow-origin': 'http://localhost:3000',
          'access-control-allow-credentials': 'true',
        },
        body: `retry: 300\n${body}`,
      });
    };
    const record = (r: Route) => {
      const req = r.request();
      sent.push({ method: req.method(), path: new URL(req.url()).pathname, body: req.postDataJSON() as unknown }); // prettier-ignore
    };
    await page.route('**/api/family/tables', (r) => r.fulfill({ status: 201, json: structuredClone(TABLE) })); // prettier-ignore
    await page.route(
      '**/api/family',
      (r) =>
      r.fulfill({ json: { settings: { pinSet: false, sessionLimitMin: 45, tableReadAloud: true, voiceNoticeSeen: false }, kids: [] } }), // prettier-ignore
    );
    await page.route('**/api/family/settings', (r) => (record(r), r.fulfill({ json: {} })));
    await page.route(`**/api/family/tables/${TABLE.id}/seats/*`, (r) => {
      record(r);
      push(row({ type: 'seat_removed', seatNo: Number(r.request().url().split('/').pop()) }));
      return r.fulfill({ status: 204 });
    });
    await page.route(`**/api/family/tables/${TABLE.id}/end`, (r) => {
      record(r);
      push(row({ type: 'table_ended' }));
      return r.fulfill({ status: 204 });
    });
    await page.route(`**/api/family/tables/${TABLE.id}/stream`, stream);
  }
  return { install, push, row, sent };
}

/** The TV at its size never scrolls, and nothing sticks out past the screen. */
export async function fitsScreen(page: Page, what: string): Promise<void> {
  const l = await page.evaluate(() => ({
    w: document.documentElement.scrollWidth,
    h: document.documentElement.scrollHeight,
    out: [...document.querySelectorAll('.tv-top > *, .tv-hero, .tv-wait, .tv-side > *')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5;
      })
      .map((el) => el.className),
  }));
  assert.ok(l.w <= 1920 && l.h <= 1080, `${what}: no page scroll (${l.w}×${l.h})`);
  assert.deepEqual(l.out, [], `${what}: everything on screen`);
}

export const party = (page: Page) =>
  page.getByRole('list', { name: 'Party' }).getByRole('listitem');

export default async function table(h: Harness): Promise<void> {
  const visitor = await h.openRole('visitor', 'phone', `/table/${PLAYTHROUGH}`);
  await visitor.page.getByText('Log in to see your family.').waitFor();

  const api = fakeApi();
  const tvRole = await h.openRole('tv', 'tv', '/');
  const tv = tvRole.page;
  await fakeSpeech(tv, { holdMs: 4000, boundaries: true });
  await api.install(tv);
  await tv.goto(`/table/${PLAYTHROUGH}`);

  // Lobby: the big join card in the story panel, the seats open in the strip.
  await tv.getByRole('heading', { name: 'Dragonfall Keep', level: 1 }).waitFor();
  const story = tv.getByRole('main', { name: 'Story' });
  await story.getByLabel('Code K Q X T').waitFor();
  await story.getByRole('img', { name: 'QR code to join' }).waitFor();
  assert.ok(((await story.locator('.tv-qr path').getAttribute('d')) ?? '').length > 500, 'a QR is drawn'); // prettier-ignore
  await tv.getByText('localhost:3000/join').waitFor();
  await tv
    .getByRole('status')
    .filter({ hasText: /Waiting for players….*0 of 3 joined/ })
    .waitFor();
  assert.equal(await party(tv).filter({ hasText: 'is open' }).count(), 3);
  await tv.getByText('No rolls yet').waitFor();
  await fitsScreen(tv, 'lobby');
  await h.screenshot('lobby');

  // A phone joins; the game arrives; the round opens with its ring.
  api.push(api.row({ type: 'seat_joined', seatNo: 1, heroId: 'h1', name: 'Wren' }), api.row({ type: 'seat_joined', seatNo: 2, heroId: 'h2', name: 'Bramble' })); // prettier-ignore
  await tv.getByRole('status').filter({ hasText: 'Someone joined Seat 2: Bramble' }).waitFor();
  api.push({ type: 'state', state: GAME });
  await tv.getByText('Chapter 1 · The Goblin Gate').waitFor();
  await party(tv).filter({ hasText: 'Wren · Ranger' }).filter({ hasText: 'HP 9/12' }).waitFor();
  await party(tv).filter({ hasText: 'Pip' }).filter({ hasText: 'Open · scan to join' }).waitFor();
  api.push({ type: 'round', endsAt: new Date(Date.now() + 42_000).toISOString(), heroes: { h1: 'ready', h2: 'thinking' } }); // prettier-ignore
  const wait = tv.getByRole('status').filter({ hasText: 'Waiting for: Bramble' });
  await wait.filter({ hasText: /1 of 2 ready/ }).waitFor();
  assert.match((await tv.locator('.tv-ring text').textContent()) ?? '', /^(4[0-3]|3\d) s$/);
  await party(tv).filter({ hasText: 'Wren' }).filter({ hasText: 'Ready' }).waitFor();
  await party(tv).filter({ hasText: 'Bramble' }).filter({ hasText: 'Thinking…' }).waitFor();

  // The DM writes; the checked reply types out with the spoken sentence underlined.
  api.push({ type: 'writing' });
  await story.getByText('The DM is writing…').waitFor();
  assert.equal(await wait.count(), 0, 'the round closes when it goes to the DM');
  api.push(
    api.row({ type: 'check_resolved', heroId: 'h1', stat: 'quick', d20: 14, total: 17, target: 10, success: true }), // prettier-ignore
    api.row({ type: 'damaged', heroId: 'h2', amount: 2, hp: 10 }),
    { type: 'reply', text: REPLY },
  );
  const reveal = story.getByRole('button', { name: 'Show the whole story now' });
  await reveal.waitFor();
  await tv.locator('.tv-spoken').filter({ hasText: SENTENCE_1 }).waitFor();
  const typed = (await reveal.textContent()) ?? '';
  assert.ok(typed.length > 0 && typed.length < REPLY.length, `typing, not all at once (${typed.length})`); // prettier-ignore
  assert.ok(REPLY.startsWith(typed), 'typed from the start');
  await fitsScreen(tv, 'typing');
  await h.screenshot('typing');
  await reveal.click();
  await story.locator('p.tv-reply').filter({ hasText: 'What do you do, heroes?' }).waitFor();
  await story.getByText('Bramble HP −2').waitFor();
  await tv.getByText('Wren: 14 + 3 Quick = 17', { exact: true }).waitFor();
  await tv.getByText('Needed 10 · Success!').waitFor();
  assert.equal(await tv.locator('[aria-live="polite"]').textContent(), REPLY, 'the live region has the whole reply'); // prettier-ignore

  // Read-aloud: on (the family's setting), Hear again, and the toggle saves to the family.
  const toggle = tv.getByRole('button', { name: /Reading aloud|Read aloud off/ });
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  await tv.getByRole('button', { name: 'Hear again' }).waitFor();
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(api.sent.at(-1), { method: 'PATCH', path: '/api/family/settings', body: { tableReadAloud: false } }); // prettier-ignore
  await toggle.click();
  await fitsScreen(tv, '100%');
  await h.screenshot('explore');

  // 150% text from the table's settings: still no page scroll.
  api.push({ type: 'round', endsAt: new Date(Date.now() + 50_000).toISOString(), heroes: { h1: 'thinking', h2: 'thinking' } }); // prettier-ignore
  await tv.getByRole('button', { name: 'Settings' }).click();
  const dialog = tv.getByRole('dialog', { name: 'Table settings' });
  await dialog.getByRole('button', { name: '150%' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await tv.getByRole('status').filter({ hasText: 'Waiting for: Wren, Bramble' }).waitFor();
  await fitsScreen(tv, '150%');
  await h.screenshot('explore-150');

  // Reduced motion: no typewriter, the reply is there at once.
  await tv.emulateMedia({ reducedMotion: 'reduce' });
  const NEXT = 'The keys jingle in the grass. Bramble picks them up with a grin.';
  api.push({ type: 'writing' }, { type: 'reply', text: NEXT });
  await story.locator('p.tv-reply').filter({ hasText: NEXT }).waitFor();
  assert.equal(await reveal.count(), 0, 'no typewriter under reduced motion');
  await tv.emulateMedia({ reducedMotion: 'no-preference' });

  // The parent frees a seat from Settings.
  await tv.getByRole('button', { name: 'Settings' }).click();
  await dialog.getByRole('button', { name: '100%' }).click();
  await dialog.getByRole('button', { name: 'Remove Seat 1: Wren' }).click();
  await dialog.getByRole('button', { name: 'Remove Seat 1: Wren' }).waitFor({ state: 'detached' });
  assert.equal(api.sent.at(-1)?.path, `/api/family/tables/${TABLE.id}/seats/1`);

  // The parent ends the session from Settings (B18): the dialog closes and the stream's
  // table_ended shows the session as over; Settings then offers no End session.
  await dialog.getByRole('button', { name: 'End session' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(api.sent.at(-1), { method: 'POST', path: `/api/family/tables/${TABLE.id}/end`, body: {} }); // prettier-ignore
  await story.getByText('This session is over.', { exact: false }).waitFor();
  await tv.getByRole('button', { name: 'Settings' }).click();
  assert.equal(await dialog.getByRole('button', { name: 'End session' }).count(), 0);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await fitsScreen(tv, 'ended');

  // A laptop and a phone still work; the phone is one scrolling column.
  const small = await h.openRole('small', 'small', '/');
  await fakeApi().install(small.page); // a fresh session: the lobby
  await small.page.goto(`/table/${PLAYTHROUGH}`);
  await small.page.getByRole('main', { name: 'Story' }).getByLabel('Code K Q X T').waitFor();
  await small.page.waitForFunction(() => document.querySelectorAll('.tv-hero').length >= 3);
  await layout(small.page, 360, '/table at 360');

  // Continue (F69): the next session opens with "Last time on…" in the story panel and the join
  // card beside it; the recap is the stored text, shown as is.
  const resumed = await h.openRole('resumed', 'tv', '/');
  await fakeApi().install(resumed.page);
  await resumed.page.unroute('**/api/family/tables');
  await resumed.page.route('**/api/family/tables', (r) => r.fulfill({ status: 201, json: { ...TABLE, sessionNo: 2, lastTime: LAST_TIME } })); // prettier-ignore
  await resumed.page.goto(`/table/${PLAYTHROUGH}`);
  const again = resumed.page.getByRole('main', { name: 'Story' });
  await again.getByRole('heading', { name: 'Last time on Dragonfall Keep…' }).waitFor();
  await again.getByText(LAST_TIME).waitFor();
  await resumed.page.locator('.tv-side').getByLabel('Code K Q X T').waitFor();
  assert.equal(await again.getByRole('img', { name: 'QR code to join' }).count(), 0);
  await fitsScreen(resumed.page, 'last time');
  await h.screenshot('last-time');
  assert.deepEqual(resumed.errors, [], 'no console errors on the resumed TV');

  assert.deepEqual(tvRole.errors, [], 'no console errors on the TV');

  // Another family's or a finished playthrough: the API answers 404. (its console 404 is expected).
  await tv.unroute('**/api/family/tables');
  await tv.route('**/api/family/tables', (r) => r.fulfill({ status: 404, json: { error: 'no_table' } })); // prettier-ignore
  await tv.goto(`/table/${PLAYTHROUGH}`);
  await tv.getByText('This playthrough isn’t open for your family.').waitFor();

  assert.deepEqual(small.errors, [], 'no console errors on the phone');
}
