// F62: combat order and spotlight on the TV (1920×1080, mock `table.html?state=combat`) and two seats
// (390×844, mock `seat.html?state=locked`). The TV's and the seats' API are route-mocked over message
// logs as in `table` and `seat` (the real rounds are combat-turns.test.ts's). TV: "⚔️ Wren's turn!"
// with the order, Wren's card lifted, Bramble ⏳ Next, Pip 👀 Watching, the rest at 60%, the goblins
// with their condition in words and no HP, at 100% and 150%; then a spotlight: "🔦 Spotlight:
// Bramble", the others 👀 Listening. Seats: Bramble's phone is locked on Wren's turn ("You're next!",
// the order pills, Send locked) but drafts, and the draft is kept when Wren's turn goes to the DM;
// on Bramble's turn "Your turn!" shows for 1.5 s with a 200 ms buzz and Send sends the kept draft.
// Wren's phone sends on its turn, its draft clears, then it is locked on Bramble's turn.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';
import { draft, fakeRecognition, fakeSeat, fitsPhone, INFO } from './seat.ts';
import { fakeApi, fitsScreen, GAME, party, PLAYTHROUGH } from './table.ts';

const goblin = (id: string, condition: string) => ({ id, monsterId: 'goblin', status: 'active', condition }); // prettier-ignore
/** The fight at the Goblin Gate: Wren → Bramble → Pip → two goblins; `turn` indexes the order. */
const fight = (turn: number) => ({
  ...GAME,
  campaign: { ...GAME.campaign, monsters: [{ id: 'goblin', name: 'Goblin', description: '' }] },
  combat: {
    encounterId: 'e1',
    round: 1,
    order: ['h1', 'h2', 'h3', 'm1', 'm2'],
    turn,
    shieldUp: [],
    monsters: [goblin('m1', 'Wobbly'), goblin('m2', 'Fine')],
  },
});
const round = (heroes: Record<string, string>, mode: string) => ({
  type: 'round',
  endsAt: new Date(Date.now() + 50_000).toISOString(),
  heroes,
  mode,
});
const WRENS_TURN = round({ h1: 'thinking', h2: 'waiting', h3: 'waiting' }, 'combat');
const BRAMBLES_TURN = round({ h1: 'waiting', h2: 'thinking', h3: 'waiting' }, 'combat');

/** Records `navigator.vibrate` calls in `window.__buzz`. */
const recordBuzz = (page: Page) =>
  page.context().addInitScript(() => {
    const w = window as unknown as { __buzz: unknown[] };
    w.__buzz = [];
    Object.defineProperty(navigator, 'vibrate', { value: (ms: unknown) => (w.__buzz.push(ms), true), configurable: true }); // prettier-ignore
  });

export default async function combat(h: Harness): Promise<void> {
  // The TV in a fight.
  const api = fakeApi();
  const tvRole = await h.openRole('tv', 'tv', '/');
  const tv = tvRole.page;
  await api.install(tv);
  api.push(
    ...['Wren', 'Bramble', 'Pip'].map((name, i) => api.row({ type: 'seat_joined', seatNo: i + 1, heroId: `h${i + 1}`, name })), // prettier-ignore
    { type: 'state', state: fight(0) },
    { type: 'reply', text: 'Goblins burst out of the gate, waving pots and spoons!' },
    WRENS_TURN,
  );
  await tv.goto(`/table/${PLAYTHROUGH}`);
  const row = tv.getByRole('status').filter({ hasText: 'Wren’s turn!' });
  await row.waitFor();
  await row.getByText('Order: Wren → Bramble → Pip → Goblin').waitFor();
  const card = (name: string) => party(tv).filter({ hasText: name });
  await card('Wren · Ranger').filter({ hasText: 'Your turn' }).waitFor();
  await card('Bramble').filter({ hasText: 'Next' }).waitFor();
  await card('Pip').filter({ hasText: 'Watching' }).waitFor();
  const style = (name: string) =>
    card(name).first().evaluate((el) => ({ opacity: getComputedStyle(el).opacity, lifted: getComputedStyle(el).transform !== 'none' })); // prettier-ignore
  await tv.waitForTimeout(400); // the lift's transition
  assert.deepEqual(await style('Wren'), { opacity: '1', lifted: true }, 'the card on turn lifts');
  assert.deepEqual(
    await style('Bramble'),
    { opacity: '0.6', lifted: false },
    'the others dim to 60%',
  );
  const goblins = party(tv).filter({ hasText: 'Goblin' });
  assert.equal(await goblins.count(), 2, 'both goblins in the strip');
  await goblins.filter({ hasText: 'Wobbly' }).waitFor();
  await goblins.filter({ hasText: 'Fine' }).waitFor();
  assert.equal(
    await goblins.filter({ hasText: /HP|\d/ }).count(),
    0,
    'monsters show words, never HP',
  );
  assert.equal(await tv.locator('.tv-ring').count(), 0, 'a fight shows the banner, not the ring');
  await fitsScreen(tv, 'combat');
  await h.screenshot('tv-combat');

  await tv.getByRole('button', { name: 'Settings' }).click();
  const dialog = tv.getByRole('dialog', { name: 'Table settings' });
  await dialog.getByRole('button', { name: '150%' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await fitsScreen(tv, 'combat at 150%');
  await h.screenshot('tv-combat-150');

  // The fight is over; the DM puts Bramble in the spotlight.
  api.push({ type: 'state', state: GAME }, round({ h1: 'waiting', h2: 'thinking', h3: 'waiting' }, 'spotlight')); // prettier-ignore
  await tv.getByRole('status').filter({ hasText: 'Spotlight: Bramble' }).waitFor();
  await card('Bramble').filter({ hasText: 'Spotlight' }).waitFor();
  for (const name of ['Wren', 'Pip']) await card(name).filter({ hasText: 'Listening' }).waitFor();
  assert.equal(await party(tv).filter({ hasText: 'Goblin' }).count(), 0);
  await fitsScreen(tv, 'spotlight at 150%');
  await h.screenshot('tv-spotlight');
  assert.deepEqual(tvRole.errors, [], 'no console errors on the TV');

  // Bramble's phone: locked on Wren's turn, drafting.
  const bApi = fakeSeat({ ...INFO, seatNo: 2, heroId: 'h2', status: 'playing' });
  const bRole = await h.openRole('bramble', 'phone', '/');
  const bramble = bRole.page;
  await fakeRecognition(bramble);
  await recordBuzz(bramble);
  await bApi.install(bramble);
  bApi.push({ type: 'state', state: fight(0) }, { type: 'reply', text: 'Goblins!' }, WRENS_TURN);
  await bramble.goto('/seat');
  const lock = bramble.getByRole('status').filter({ hasText: 'Wren’s turn' });
  await lock.getByText('You’re next!').waitFor();
  const pills = lock.getByRole('list', { name: 'Fight order' }).getByRole('listitem');
  assert.deepEqual((await pills.allInnerTexts()).map((t) => t.trim()), ['Wren', 'You', 'Pip', 'Goblin']); // prettier-ignore
  const send = bramble.getByRole('button', { name: 'Send on your turn' });
  assert.ok(await send.isDisabled(), 'Send is locked off turn');
  await bramble.getByRole('button', { name: 'Tap to talk' }).waitFor(); // the small mic still drafts
  await draft(bramble).fill('I bash the goblin with my shield');
  await bApi.lastSent(bramble, { text: 'I bash the goblin with my shield', ready: false });
  await fitsPhone(bramble, 390, '/seat locked');
  await h.screenshot('seat-locked');

  // Wren's turn goes to the DM: Bramble's draft stays. Then Bramble's turn.
  bApi.push({ type: 'writing' });
  await bramble.getByText('The DM is writing…').waitFor();
  assert.equal(
    await draft(bramble).inputValue(),
    'I bash the goblin with my shield',
    'the draft is kept',
  );
  bApi.push({ type: 'state', state: fight(1) }, { type: 'reply', text: 'Wren’s arrow pings off a pot!' }, BRAMBLES_TURN); // prettier-ignore
  const banner = bramble.getByRole('status').filter({ hasText: 'Your turn!' });
  await banner.waitFor();
  assert.deepEqual(await bramble.evaluate(() => (window as unknown as { __buzz: unknown[] }).__buzz), [200], 'one 200 ms buzz'); // prettier-ignore
  await h.screenshot('seat-your-turn');
  await banner.waitFor({ state: 'detached', timeout: 2500 });
  await bramble.getByText('It’s your turn in the fight!').waitFor();
  await bramble.getByRole('button', { name: 'Send my move' }).click();
  await bApi.lastSent(bramble, { text: 'I bash the goblin with my shield', ready: true });
  await bramble.getByRole('button', { name: 'Sent! Tap to change' }).waitFor();
  assert.deepEqual(bRole.errors, [], 'no console errors on Bramble’s phone');

  // Wren's phone: sends on its turn, the draft clears, then it is locked on Bramble's turn.
  const wApi = fakeSeat({ ...INFO, status: 'playing', mic: false });
  const wRole = await h.openRole('wren', 'phone', '/');
  const wren = wRole.page;
  await wApi.install(wren);
  wApi.push({ type: 'state', state: fight(0) }, { type: 'reply', text: 'Goblins!' }, WRENS_TURN);
  await wren.goto('/seat');
  await wren.getByText('It’s your turn in the fight!').waitFor();
  await draft(wren).fill('I shoot an arrow at the wobbly goblin');
  await wren.getByRole('button', { name: 'Send my move' }).click();
  await wApi.lastSent(wren, { text: 'I shoot an arrow at the wobbly goblin', ready: true });
  wApi.push({ type: 'writing' });
  await wren.waitForFunction(() => document.querySelector('textarea')?.value === '');
  wApi.push({ type: 'state', state: fight(1) }, { type: 'reply', text: 'Ping!' }, BRAMBLES_TURN);
  const wLock = wren.getByRole('status').filter({ hasText: 'Bramble’s turn' });
  await wLock.getByText('Watch the fight').waitFor();
  assert.deepEqual((await wLock.getByRole('listitem').allInnerTexts()).map((t) => t.trim()), ['You ✓', 'Bramble', 'Pip', 'Goblin']); // prettier-ignore
  await fitsPhone(wren, 390, '/seat locked without the mic');
  await h.screenshot('seat-wren-locked');
  assert.deepEqual(wRole.errors, [], 'no console errors on Wren’s phone');
}
