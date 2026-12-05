// F65: chapter end, level-up, rests and tokens. The TV's and the seats' API are route-mocked over
// message logs as in `combat` and `seat-actions` (the real engine calls are level-up.test.ts's); the
// game is the real player projection of Dragonfall Keep. TV 1920×1080: each roll shows the big
// center die for 2 s and the "Last roll" card in words; at the chapter end the "Chapter 1 complete!"
// card names the kids still picking and goes once both have; Hero Tokens on the hero cards. Two
// phones 390×844: each shows "Level up!", a tap only picks, the xl button sends the choice once
// (Wren +1 Quick, Bramble one more Mighty Swing), the card goes when the engine's state says so;
// nothing can be sent while the DM writes; a long rest refills the move's pips; tokens in the header.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import dragonfall from '../../packages/shared/fixtures/dragonfall-keep.json' with { type: 'json' };
import { projectGame, type Campaign, type ProjectableState } from '../../packages/shared/src/index.ts'; // prettier-ignore
import type { Harness } from './harness.ts';
import { fakeSeat, fitsPhone, INFO } from './seat.ts';
import { fakeApi, fitsScreen, party, PLAYTHROUGH } from './table.ts';

const campaign = dragonfall as unknown as Campaign;
type Hero = ProjectableState['heroes'][number];
const knight = (id: string, name: string, over: Partial<Hero> = {}): Hero => ({
  id, name, archetype: 'protector', stats: { strong: 3, quick: 1, clever: 0 }, hp: 10, hpMax: 12,
  defense: 13, gold: 5, tokens: 1, level: 1, levelUps: 0, items: ['sword', 'shield'],
  moves: [
    { id: 'mighty-swing', usage: 'per-rest', used: 1, max: 1 },
    { id: 'shield-up', usage: 'per-fight', used: 0, max: 1 },
  ],
  ...over,
}); // prettier-ignore
/** After Chapter 1: level 2, +2 max HP, one choice owed (what `complete_chapter` leaves). */
const leveled = (over: Partial<Hero> = {}) => ({
  level: 2,
  hpMax: 14,
  hp: 12,
  levelUps: 1,
  ...over,
});
function game(chapterId: string, heroes: Hero[]) {
  const location = campaign.locations.find((l) => l.chapterId === chapterId)!.id;
  return projectGame({
    campaign,
    chapterId,
    locationId: location,
    round: 9,
    finished: false,
    heroes,
    pendingChecks: {},
    lastFailed: {},
    combat: null,
    discovered: { location: [location], clue: [], npc: [], item: [] },
  });
}
const ch1 = () => game('ch1', [knight('h1', 'Wren'), knight('h2', 'Bramble', { tokens: 2 })]);
const ch2 = (wren: Partial<Hero> = {}, bramble: Partial<Hero> = {}) =>
  game('ch2', [knight('h1', 'Wren', leveled(wren)), knight('h2', 'Bramble', { tokens: 2, ...leveled(bramble) })]); // prettier-ignore
const round = (heroes: Record<string, string>) => ({ type: 'round', endsAt: new Date(Date.now() + 50_000).toISOString(), heroes, mode: 'party' }); // prettier-ignore
const BOTH = round({ h1: 'thinking', h2: 'thinking' });
const CHAPTER_END = [
  { type: 'chapter_completed', chapterId: 'ch1', nextChapterId: 'ch2' },
  { type: 'leveled_up', heroId: 'h1', level: 2, hpMax: 14, hp: 12 },
  { type: 'leveled_up', heroId: 'h2', level: 2, hpMax: 14, hp: 12 },
];

/** Records the device's level-up calls and answers 204, as the API does. */
async function recordLevelUps(page: Page) {
  const calls: unknown[] = [];
  await page.route('**/api/seat/level-up', (r) => {
    calls.push(r.request().postDataJSON());
    return r.fulfill({ status: 204 });
  });
  return calls;
}
const card = (page: Page) => page.getByRole('group', { name: /Level up! You’re level 2/ });
async function waitFor(page: Page, done: () => boolean, what: string) {
  for (let i = 0; i < 30 && !done(); i++) await page.waitForTimeout(100);
  assert.ok(done(), what);
}

export default async function chapterEnd(h: Harness): Promise<void> {
  // The TV: Wren and Bramble seated, Pip's seat open.
  const api = fakeApi();
  const tv = (await h.openRole('tv', 'tv', '/')).page;
  await api.install(tv);
  api.push(
    ...['Wren', 'Bramble'].map((name, i) => api.row({ type: 'seat_joined', seatNo: i + 1, heroId: `h${i + 1}`, name })), // prettier-ignore
    { type: 'state', state: ch1() },
    { type: 'reply', text: 'The goblin chief grins and holds out a shiny key.' },
    BOTH,
  );
  await tv.goto(`/table/${PLAYTHROUGH}`);
  await tv.getByText('The goblin chief grins').waitFor();
  // Hero Tokens on the hero cards, from the engine state.
  await party(tv).filter({ hasText: 'Wren' }).filter({ hasText: '1' }).waitFor();
  await party(tv).filter({ hasText: 'Bramble' }).filter({ hasText: '2' }).waitFor();

  // A roll: the big center die for 2 s, the Last roll card in words.
  await tv.waitForTimeout(2300); // a page load replays the session: let any replayed die go
  assert.equal(await tv.locator('.tv-bigdie').count(), 0, 'no center die before a roll');
  api.push(api.row({ type: 'check_resolved', heroId: 'h1', stat: 'quick', d20: 17, total: 18, target: 12, success: true })); // prettier-ignore
  await tv.locator('.tv-bigdie').waitFor();
  const size = await tv
    .locator('.tv-bigdie svg')
    .evaluate((el) => parseFloat(getComputedStyle(el).width)); // layout size, not the scale-in;
  assert.equal(Math.round(size), 200, 'the center die is 200 px');
  assert.equal((await tv.locator('.tv-bigdie text').textContent())?.trim(), '17');
  const roll = tv.getByRole('region', { name: 'Last roll' });
  await roll.getByText('Wren: 17 + 1 Quick = 18').waitFor();
  await roll.getByText('Needed 12 · Success!').waitFor();
  await h.screenshot('tv-big-die');
  const shownAt = Date.now();
  await tv.locator('.tv-bigdie').waitFor({ state: 'detached', timeout: 3000 });
  const shown = Date.now() - shownAt;
  assert.ok(shown > 1200 && shown < 2600, `the center die goes after about 2 s (${shown} ms after the screenshot)`); // prettier-ignore
  await roll.getByText('Wren: 17 + 1 Quick = 18').waitFor(); // the card stays

  // The chapter end: the card names who is still picking.
  api.push(...CHAPTER_END.map(api.row), { type: 'state', state: ch2() }, { type: 'reply', text: 'The gate swings open. Chapter 2 begins!' }, BOTH); // prettier-ignore
  const ended = tv.getByRole('region', { name: 'Chapter 1 complete!' });
  await ended.waitFor();
  await ended.getByText('Everyone levels up:').waitFor();
  await ended.getByText('2 of 2 picking a level-up on their device: Wren, Bramble').waitFor();
  await party(tv).filter({ hasText: 'Wren' }).getByText('12/14').waitFor();
  assert.equal(await tv.getByRole('region', { name: 'Chapter map' }).count(), 0, 'the card takes the map’s place'); // prettier-ignore
  await fitsScreen(tv, 'TV at the chapter end');
  await h.screenshot('tv-chapter-end');
  // 150% text: the card steps aside like the map (no room beside the roll and join cards); nothing overflows.
  await tv.getByRole('button', { name: 'Settings' }).click();
  const dialog = tv.getByRole('dialog', { name: 'Table settings' });
  await dialog.getByRole('button', { name: '150%' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await fitsScreen(tv, 'TV chapter end at 150%');
  assert.ok(!(await ended.isVisible()), 'at 150% the chapter card steps aside');
  await h.screenshot('tv-chapter-end-150');
  await tv.getByRole('button', { name: 'Settings' }).click();
  await dialog.getByRole('button', { name: '100%' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();

  // Wren's phone: the level-up card; a tap only picks, the button sends once.
  const wrenApi = fakeSeat({ ...INFO, status: 'playing', mic: false });
  const wren = (await h.openRole('wren', 'phone', '/')).page;
  await wrenApi.install(wren);
  const wrenCalls = await recordLevelUps(wren);
  wrenApi.push({ type: 'state', state: ch2() }, { type: 'reply', text: 'Chapter 2 begins!' }, BOTH);
  await wren.goto('/seat');
  await card(wren).waitFor();
  await card(wren).getByText('+2 max HP: now 14.').waitFor();
  await wren.locator('.seat-stats').getByText('Tokens 1').waitFor();
  const send = card(wren).getByRole('button', { name: 'Tap your pick' });
  assert.ok(await send.isDisabled(), 'nothing to send before a pick');
  const quick = card(wren).getByRole('button', { name: /\+1 Quick \(now 1\)/ });
  await quick.click();
  assert.equal(await quick.getAttribute('aria-pressed'), 'true');
  await quick.getByText('Picked').waitFor(); // not color alone
  await wren.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Turn, level up waiting' }).waitFor(); // prettier-ignore
  assert.equal(wrenCalls.length, 0, 'a tap only picks');
  assert.equal(await card(wren).getByRole('button', { name: /Shield Up/ }).count(), 0, 'a once-per-fight move is not offered'); // prettier-ignore
  await fitsPhone(wren, 390, '/seat level-up');
  await h.screenshot('wren-level-up');
  await card(wren).getByRole('button', { name: 'Level up!' }).click();
  await waitFor(wren, () => wrenCalls.length === 1, 'Wren’s choice is sent');
  assert.deepEqual(wrenCalls, [{ choice: { kind: 'stat', stat: 'quick' } }]);
  // The engine's new state: Quick 2, no choice owed; the card goes.
  wrenApi.push({ type: 'state', state: ch2({ stats: { strong: 3, quick: 2, clever: 0 }, levelUps: 0 }) }); // prettier-ignore
  await card(wren).waitFor({ state: 'detached' });
  assert.equal(wrenCalls.length, 1, 'sent once');

  api.push({ type: 'state', state: ch2({ levelUps: 0 }) });
  await ended.getByText('1 of 2 picking a level-up on their device: Bramble').waitFor();

  // Bramble's phone: the DM is writing, so the choice waits; then one more Mighty Swing.
  const brambleApi = fakeSeat({ ...INFO, seatNo: 2, heroId: 'h2', status: 'playing', mic: false });
  const bramble = (await h.openRole('bramble', 'phone', '/')).page;
  await brambleApi.install(bramble);
  const brambleCalls = await recordLevelUps(bramble);
  brambleApi.push({ type: 'state', state: ch2({ levelUps: 0 }) }, { type: 'reply', text: 'Chapter 2 begins!' }, { type: 'writing' }); // prettier-ignore
  await bramble.goto('/seat');
  await card(bramble).waitFor();
  await bramble.locator('.seat-stats').getByText('Tokens 2').waitFor();
  const swing = card(bramble).getByRole('button', { name: /Mighty Swing: 2 uses per rest/ });
  await swing.click();
  assert.ok(await card(bramble).getByRole('button', { name: 'Wait for the DM…' }).isDisabled(), 'not while the DM writes'); // prettier-ignore
  brambleApi.push({ type: 'reply', text: 'A frog in a tiny hat hops up.' }, BOTH);
  await card(bramble).getByRole('button', { name: 'Level up!' }).click();
  await waitFor(bramble, () => brambleCalls.length === 1, 'Bramble’s choice is sent');
  assert.deepEqual(brambleCalls, [{ choice: { kind: 'move', moveId: 'mighty-swing' } }]);
  const swings = (used: number) => [knight('h2', 'Bramble', { tokens: 2, ...leveled({ levelUps: 0 }) })].map((b) => ({ ...b, moves: [{ id: 'mighty-swing', usage: 'per-rest' as const, used, max: 2 }, b.moves[1]!] }))[0]!; // prettier-ignore
  const withSwings = (used: number) => game('ch2', [knight('h1', 'Wren', leveled({ levelUps: 0 })), swings(used)]); // prettier-ignore
  brambleApi.push({ type: 'state', state: withSwings(2) });
  await card(bramble).waitFor({ state: 'detached' });

  // Both picked: the TV's chapter-end card gives the map back.
  api.push({ type: 'state', state: withSwings(2) });
  await ended.waitFor({ state: 'detached' });
  await tv.getByRole('region', { name: 'Chapter map' }).waitFor();
  await h.screenshot('tv-after');

  // A long rest gives every use back: My hero's pips refill from the engine state.
  await bramble.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'My hero' }).click(); // prettier-ignore
  const hero = bramble.getByRole('region', { name: 'My hero' });
  await hero.getByText('· 2 per rest').waitFor();
  assert.equal(await hero.locator('.seat-pip-on').count(), 1, 'Shield Up’s pip only');
  brambleApi.push(brambleApi.row({ type: 'rested', kind: 'long', movesReset: true }), { type: 'state', state: withSwings(0) }); // prettier-ignore
  await bramble.waitForFunction(() => document.querySelectorAll('[aria-label="My hero"] .seat-pip-on').length === 3); // prettier-ignore
  await h.screenshot('bramble-rested');
}
