// F60: `/seat`, the player device (mock `seat.html`, phone explore and tablet). No seat goes through
// the real API (401). A seat's `GET /api/seat` and its stream on the API host are route-mocked over
// one message log, so every round state can be scripted (DECISIONS 79, 80; the real rounds are in
// rounds.test.ts and tables.test.ts), and its `POST /api/seat/action` sends are recorded (F61); a
// fake `SpeechRecognition` stands in for the browser's (headless Chromium has none). Phone 390×844
// with the mic: the lobby and a join → the game in the header → the DM asks, with time left and who
// is thinking → the mic fills the draft (on-device) → Fix a word, Clear, a suggestion → I'm ready
// and back, each sent to the round → the tabs → 150% text → the round goes to the DM and the draft clears → the end. Small
// phone 360×640 without the mic (text only), then its seat is freed. Tablet 820×1180: both columns.
// tables.test.ts covers `GET /api/seat`; listen.test.ts and seat.test.ts the mic and the reducer.
import assert from 'node:assert/strict';
import type { SeatInfo } from '../../packages/shared/src/index.ts';
import type { Page, Route } from 'playwright';
import { layout } from './family-setup.ts';
import type { Harness } from './harness.ts';

const HEROES = [
  { id: 'h1', name: 'Wren', archetype: 'sharpshooter', hp: 9, hpMax: 12, tokens: 1 },
  { id: 'h2', name: 'Bramble', archetype: 'protector', hp: 12, hpMax: 12, tokens: 0 },
];
export const INFO: SeatInfo = {
  tableId: '00000000-0000-4000-8000-0000000000b1',
  seatNo: 1,
  heroId: 'h1',
  title: 'Dragonfall Keep',
  themeId: 'fantasy',
  status: 'lobby',
  started: true, // a continuing playthrough: the stream brings its game
  mic: true,
  realDice: false,
  seats: HEROES.map((h, i) => ({ seatNo: i + 1, heroId: h.id, name: h.name, archetype: h.archetype as 'protector', taken: i === 0 })), // prettier-ignore
};
const hero = (h: (typeof HEROES)[number]) => ({ ...h, stats: { strong: 0, quick: 3, clever: 1 }, defense: 13, moves: [], items: [], gold: 5, level: 1, levelUps: 0 }); // prettier-ignore
const arch = (archetype: string, themedName: string) => ({ archetype, themedName, description: '', stats: {}, hp: 10, defense: 11, moves: [], startingGear: [], startingGold: 0 }); // prettier-ignore
/** The seat's projection of a game at the Goblin Gate, as F61 will send it. */
export const GAME = {
  campaign: {
    meta: { id: 'c', version: 1, title: 'Dragonfall Keep', themeId: 'fantasy', length: 'one-shot', tone: 'silly', ageRange: { min: 6, max: 12 }, summary: '' }, // prettier-ignore
    archetypes: [arch('sharpshooter', 'Ranger'), arch('protector', 'Knight')],
    world: { name: 'The Realm', description: '' },
    chapters: [{ id: 'ch1', number: 1, title: 'The Goblin Gate', goalHint: '' }],
    locations: [],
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
const REPLY = 'A goblin guard snorts awake. “Who goes there?” he squeaks, and drops his keys.';
const CHOICES = [
  { text: 'Sneak past the guard', icon: 'sneak' },
  { text: 'Ask him about Ember', icon: 'talk' },
];

/** One seat's API: its info and its stream, every message in order with its SSE id. */
export function fakeSeat(info: SeatInfo) {
  const log: string[] = [];
  let removed = false;
  const push = (...msgs: object[]) => msgs.forEach((m) => log.push(JSON.stringify(m)));
  const row = (event: object) => ({ type: 'tool_event', event });
  const cors = { 'access-control-allow-origin': 'http://localhost:3000', 'access-control-allow-credentials': 'true' }; // prettier-ignore
  async function install(page: Page) {
    // Chrome sends no Last-Event-ID to an intercepted stream, so the page's cursor is kept here.
    let cursor = 0;
    const stream = (r: Route) => {
      if (removed) return r.fulfill({ status: 401, headers: cors, json: { error: 'no_seat' } });
      const body = log.slice(cursor).map((m, i) => `id: ${cursor + i + 1}\ndata: ${m}\n\n`).join(''); // prettier-ignore
      cursor = log.length;
      return r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', ...cors }, body: `retry: 300\n${body}` }); // prettier-ignore
    };
    await page.route('**/api/seat', (r) => r.fulfill({ json: info }));
    await page.route('**/api/seat/stream', stream);
    // F61: what the device sends the round (its draft and Ready).
    await page.route('**/api/seat/action', (r) => {
      sent.push(r.request().postDataJSON() as { text: string; ready: boolean });
      return r.fulfill({ status: 204 });
    });
  }
  const sent: { text: string; ready: boolean }[] = [];
  /** Waits until the device's newest send to the round is `want`. */
  async function lastSent(page: Page, want: { text: string; ready: boolean }) {
    for (let i = 0; i < 50 && JSON.stringify(sent.at(-1)) !== JSON.stringify(want); i++) await page.waitForTimeout(100); // prettier-ignore
    assert.deepEqual(sent.at(-1), want, 'the round heard the draft and Ready');
  }
  return { install, push, row, sent, lastSent, remove: () => void (removed = true) };
}

/**
 * Replaces `SpeechRecognition` with a fake: `window.__rec.hear(text, final)` and `.end()` play the
 * browser's events on the newest recognizer; `.local` is what it was asked for `processLocally`.
 */
export async function fakeRecognition(page: Page): Promise<void> {
  await page.context().addInitScript(() => {
    (globalThis as unknown as { __name: unknown }).__name ??= (f: unknown) => f;
    type R = { onstart?: () => void; onresult?: (e: unknown) => void; onend?: () => void; processLocally?: boolean }; // prettier-ignore
    const rec = { last: null as R | null, local: null as boolean | null, starts: 0 };
    const w = window as unknown as Record<string, unknown>;
    w.__rec = Object.assign(rec, {
      hear(text: string, isFinal = true) {
        rec.last?.onresult?.({ results: [Object.assign([{ transcript: text }], { isFinal })] });
      },
      end() {
        rec.last?.onend?.();
      },
    });
    class Fake {
      lang = '';
      interimResults = false;
      continuous = false;
      processLocally?: boolean;
      onstart?: () => void;
      onresult?: (e: unknown) => void;
      onerror?: (e: unknown) => void;
      onend?: () => void;
      start() {
        rec.starts++;
        rec.last = this;
        rec.local = this.processLocally ?? false;
        setTimeout(() => this.onstart?.());
      }
      stop() {
        setTimeout(() => this.onend?.());
      }
      abort() {}
    }
    Object.assign(Fake, { available: async () => 'available' });
    Object.defineProperty(window, 'SpeechRecognition', { value: Fake, configurable: true });
  });
}

/** The phone shows one screen: no page scroll, nothing wider than the phone. */
export async function fitsPhone(page: Page, width: number, what: string): Promise<void> {
  await layout(page, width, what);
  const h = await page.evaluate(() => [document.documentElement.scrollHeight, innerHeight]);
  assert.ok(h[0]! <= h[1]!, `${what}: no page scroll (${h[0]} > ${h[1]})`);
}

/** The draft box holds `value` (React renders after the recognizer's event, so wait for it). */
const hasValue = (page: Page, value: string) =>
  page.waitForFunction((v) => document.querySelector('textarea')?.value === v, value, { timeout: 5000 }); // prettier-ignore
export const draft = (page: Page) => page.getByRole('textbox', { name: /What you do/ });
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Sections' });

export default async function seat(h: Harness): Promise<void> {
  // No seat cookie: the real API says 401, and the phone offers the code.
  const lost = await h.openRole('lost', 'phone', '/seat');
  await lost.page.getByText('This phone isn’t at a table right now.').waitFor();
  await lost.page.getByRole('link', { name: 'Join a table' }).waitFor();
  await fitsPhone(lost.page, 390, '/seat without a seat');

  // A phone with the mic on.
  const api = fakeSeat(INFO);
  const phoneRole = await h.openRole('phone', 'phone', '/');
  const phone = phoneRole.page;
  await fakeRecognition(phone);
  await api.install(phone);
  await phone.goto('/seat');
  await phone.getByText('You’re Wren!').waitFor(); // the seat's hero, before the game state arrives
  await phone.getByText('● Live').waitFor();
  await phone.getByRole('heading', { name: 'Seat 1', level: 1 }).waitFor();
  api.push(api.row({ type: 'seat_joined', seatNo: 2, heroId: 'h2', name: 'Bramble' }));
  await phone.getByRole('status').filter({ hasText: 'Someone joined Seat 2: Bramble' }).waitFor();
  assert.equal(await phone.getByRole('button', { name: 'Tap to talk' }).count(), 0, 'no mic in the lobby'); // prettier-ignore
  await h.screenshot('lobby');

  // The game: the header shows the hero; the DM asks.
  api.push({ type: 'state', state: GAME });
  await phone.getByRole('heading', { name: 'Wren · Ranger', level: 1 }).waitFor();
  const stats = phone.locator('.seat-stats');
  for (const t of ['HP 9/12', 'Gold 5', 'Tokens 1']) await stats.getByText(t).waitFor();
  api.push(
    { type: 'reply', text: REPLY, choices: CHOICES },
    { type: 'round', endsAt: new Date(Date.now() + 42_000).toISOString(), heroes: { h1: 'thinking', h2: 'thinking' } }, // prettier-ignore
  );
  await phone.getByText('The DM asks everyone:').waitFor();
  await phone.getByText('What do you do?').waitFor();
  await phone.getByText(/\b(4[0-2]|3\d) s left · Bramble is thinking$/).waitFor();
  const ready = phone.getByRole('button', { name: /I’m ready!|Ready! Tap to change/ });
  assert.ok(await ready.isDisabled(), 'nothing to send yet');
  await phone.getByText('Say or type what you do, then tap I’m ready.').waitFor();

  // The mic: listening, the words in the draft, on the device.
  const mic = phone.getByRole('button', { name: 'Tap to talk' });
  await mic.click();
  const listening = phone.getByRole('button', { name: 'Listening… tap to stop' });
  await listening.waitFor();
  assert.equal(await listening.getAttribute('aria-pressed'), 'true');
  await phone.evaluate(() => (window as unknown as { __rec: { hear: (t: string, f: boolean) => void } }).__rec.hear('I sneak behind', false)); // prettier-ignore
  await phone.evaluate(() => (window as unknown as { __rec: { hear: (t: string) => void } }).__rec.hear('I sneak behind the goblin and grab his keys')); // prettier-ignore
  await hasValue(phone, 'I sneak behind the goblin and grab his keys');
  await h.screenshot('phone-listening');
  await listening.click(); // tap to stop
  await mic.waitFor();
  assert.equal(await phone.evaluate(() => (window as unknown as { __rec: { local: boolean } }).__rec.local), true, 'recognized on the device'); // prettier-ignore
  await fitsPhone(phone, 390, '/seat explore');
  await h.screenshot('phone-explore');

  // Fix a word (the box takes focus), Clear, then a suggestion fills the draft.
  await phone.getByRole('button', { name: 'Fix a word' }).click();
  assert.equal(await draft(phone).evaluate((el) => el === document.activeElement), true);
  await draft(phone).pressSequentially('!');
  assert.equal(await draft(phone).inputValue(), 'I sneak behind the goblin and grab his keys!');
  await phone.getByRole('button', { name: 'Clear' }).click();
  assert.equal(await draft(phone).inputValue(), '');
  await phone.getByRole('button', { name: 'Sneak past the guard' }).click();
  assert.equal(await draft(phone).inputValue(), 'Sneak past the guard');
  assert.equal(await phone.getByRole('button', { name: 'Sneak past the guard' }).getAttribute('aria-pressed'), 'true'); // prettier-ignore
  await phone.getByRole('button', { name: 'Ask him about Ember' }).waitFor();

  // Ready, and tap to change: each settles into one send to the round (F61).
  await ready.click();
  await phone.getByRole('button', { name: 'Ready! Tap to change' }).waitFor();
  await api.lastSent(phone, { text: 'Sneak past the guard', ready: true });
  await h.screenshot('phone-ready');
  await ready.click();
  await phone.getByRole('button', { name: 'I’m ready!' }).waitFor();
  await api.lastSent(phone, { text: 'Sneak past the guard', ready: false });
  await ready.click();
  await draft(phone).fill('I wave at the goblin'); // editing un-readies
  await phone.getByRole('button', { name: 'I’m ready!' }).waitFor();
  await api.lastSent(phone, { text: 'I wave at the goblin', ready: false });

  // The tabs: Dice, My hero, Story so far, back to Turn (the draft is kept).
  await tabs(phone).getByRole('button', { name: 'Dice' }).click();
  await phone.getByText('No roll right now.', { exact: false }).waitFor();
  await tabs(phone).getByRole('button', { name: 'My hero' }).click();
  const hero = phone.getByRole('region', { name: 'My hero' });
  await hero.getByText('+3', { exact: true }).waitFor();
  await hero.getByText('Quick').waitFor();
  await hero.getByText('Defense 13').waitFor();
  await hero.getByText('HP 9/12').waitFor();
  assert.equal(await phone.getByText('What do you do?').isVisible(), false, 'one tab at a time on a phone'); // prettier-ignore
  await fitsPhone(phone, 390, '/seat my hero');
  await h.screenshot('phone-hero');
  await hero.getByRole('button', { name: '150%' }).click();
  await tabs(phone).getByRole('button', { name: 'Story' }).click();
  await phone.getByText(REPLY).waitFor();
  await tabs(phone).getByRole('button', { name: 'Turn' }).click();
  assert.equal(await draft(phone).inputValue(), 'I wave at the goblin');
  await layout(phone, 390, '/seat at 150%');
  // The Ready button stays on screen (sticky) while the Turn tab scrolls.
  const box = (await ready.boundingBox())!;
  const hit = await phone.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('.seat-ready'), [box.x + box.width / 2, box.y + box.height / 2]); // prettier-ignore
  assert.ok(hit, 'I’m ready! is on screen and not covered at 150%');
  await h.screenshot('phone-150');
  await tabs(phone).getByRole('button', { name: 'My hero' }).click();
  await hero.getByRole('button', { name: '100%' }).click();
  await tabs(phone).getByRole('button', { name: 'Turn' }).click();

  // The round goes to the DM: the draft is done with; the session ends.
  api.push({ type: 'writing' });
  await phone.getByText('The DM is writing…').waitFor();
  await hasValue(phone, '');
  assert.equal(await phone.getByRole('button', { name: 'Sneak past the guard' }).count(), 0);
  assert.equal(await ready.count(), 0, 'no Ready while the DM writes');
  api.push(api.row({ type: 'table_ended' }));
  await phone.getByText('This adventure session is over. Thanks for playing!').waitFor();
  assert.deepEqual(phoneRole.errors, [], 'no console errors on the phone');

  // A small phone whose kid has no mic: text only; then a grown-up frees the seat.
  const quiet = fakeSeat({ ...INFO, seatNo: 2, heroId: 'h2', mic: false, status: 'playing' });
  const smallRole = await h.openRole('small', 'small', '/');
  const small = smallRole.page;
  await fakeRecognition(small);
  await quiet.install(small);
  quiet.push(
    { type: 'state', state: GAME },
    { type: 'reply', text: REPLY, choices: CHOICES },
    { type: 'round', endsAt: new Date(Date.now() + 50_000).toISOString(), heroes: { h1: 'ready', h2: 'thinking' } }, // prettier-ignore
  );
  await small.goto('/seat');
  await small.getByRole('heading', { name: 'Bramble · Knight', level: 1 }).waitFor();
  await small.getByText('What do you do?').waitFor();
  assert.equal(await small.getByRole('button', { name: 'Tap to talk' }).count(), 0, 'no mic when the parent left it off'); // prettier-ignore
  assert.equal(await draft(small).getAttribute('placeholder'), 'Type what you do…');
  await fitsPhone(small, 360, '/seat at 360 without the mic');
  await h.screenshot('small-text-only');
  quiet.remove();
  quiet.push({ type: 'round', endsAt: new Date().toISOString(), heroes: {} }); // the stream reconnects
  await small.getByText('This phone isn’t at a table right now.').waitFor({ timeout: 10_000 });

  // Tablet: the Turn column beside the segmented control and My hero.
  const tabletApi = fakeSeat({ ...INFO, status: 'playing' });
  const tabletRole = await h.openRole('tablet', 'tablet', '/');
  const tablet = tabletRole.page;
  await fakeRecognition(tablet);
  await tabletApi.install(tablet);
  tabletApi.push(
    { type: 'state', state: GAME },
    { type: 'reply', text: REPLY, choices: CHOICES },
    { type: 'round', endsAt: new Date(Date.now() + 42_000).toISOString(), heroes: { h1: 'thinking', h2: 'ready' } }, // prettier-ignore
  );
  await tablet.goto('/seat');
  await tablet.getByText('What do you do?').waitFor();
  await tablet.getByRole('button', { name: 'Tap to talk' }).waitFor();
  const seg = tablet.getByRole('group', { name: 'Sections' });
  assert.equal(await seg.getByRole('button', { name: 'My hero' }).getAttribute('aria-pressed'), 'true'); // prettier-ignore
  await tablet.getByRole('region', { name: 'My hero' }).getByText('Defense 13').waitFor();
  assert.equal(await tabs(tablet).isVisible(), false, 'no bottom tabs on a tablet');
  const cols = await tablet.evaluate(() => getComputedStyle(document.querySelector('.seat-cols')!).gridTemplateColumns); // prettier-ignore
  assert.match(cols, /^380px \d+(\.\d+)?px$/, `the 380 px Turn column beside the rest (${cols})`);
  assert.ok(await tablet.getByText('What do you do?').isVisible(), 'the Turn column stays');
  await fitsPhone(tablet, 820, '/seat tablet');
  await h.screenshot('tablet');
  await seg.getByRole('button', { name: 'Story so far' }).click();
  await tablet.getByText(REPLY).waitFor();
  await tablet.getByText('What do you do?').waitFor();

  for (const role of [smallRole, tabletRole]) {
    // Only the freed seat's refusal.
    const unexpected = role.errors.filter((e) => !/status of 401 \(|EventSource's response has a MIME type/.test(e)); // prettier-ignore
    assert.deepEqual(unexpected, [], `${role.name}: no console errors`);
  }
}
