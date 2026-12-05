// F63: the seat's device actions and tabs (mock `seat.html` locked and tablet). The seat's API is
// route-mocked as in `seat` and `combat` (the real gates are seat-actions.test.ts's), its game the
// real player projection of Dragonfall Keep, and its `POST /api/seat/roll` and `/api/seat/device`
// calls are recorded. Phone 390×844: locked on Bramble's turn, the potion, token, Shield Up and move
// buttons are disabled and nothing is sent; on Wren's turn the potion sends once; a move adds
// "I use <move>" to the draft; the DM's check rolls on screen and shows the result in words. A
// second phone with real dice: the picker sends the chosen number. My hero (moves with pips, gear),
// Story so far (story and quest log) and every tab hold no `dmOnly` text; 150% fits. Tablet 820×1180:
// the roll stays in the Turn column.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import dragonfall from '../../packages/shared/fixtures/dragonfall-keep.json' with { type: 'json' };
import { projectGame, type Campaign, type ProjectableState } from '../../packages/shared/src/index.ts'; // prettier-ignore
import { layout } from './family-setup.ts';
import type { Harness } from './harness.ts';
import { draft, fakeSeat, fitsPhone, INFO } from './seat.ts';

const campaign = dragonfall as unknown as Campaign;
const ids = <K extends 'locations' | 'clues' | 'npcs'>(k: K, n: number) => campaign[k].slice(0, n).map((x) => x.id); // prettier-ignore
type Hero = ProjectableState['heroes'][number];
const knight = (id: string, name: string, over: Partial<Hero> = {}): Hero => ({
  id, name, archetype: 'protector', stats: { strong: 3, quick: 1, clever: 0 }, hp: 8, hpMax: 12,
  defense: 13, gold: 5, tokens: 1, level: 1, levelUps: 0, items: ['sword', 'shield', 'potion'],
  moves: [
    { id: 'mighty-swing', usage: 'per-rest', used: 0, max: 1 },
    { id: 'shield-up', usage: 'per-fight', used: 0, max: 1 },
  ],
  ...over,
}); // prettier-ignore
/** Dragonfall Keep in chapter 1, projected for players as the real stream sends it. */
function game(over: Partial<ProjectableState> = {}) {
  const state: ProjectableState = {
    campaign,
    chapterId: 'ch1',
    locationId: 'oakhollow',
    round: 4,
    finished: false,
    heroes: [knight('h1', 'Wren'), knight('h2', 'Bramble', { tokens: 0 })],
    pendingChecks: {},
    lastFailed: {},
    combat: null,
    discovered: { location: ids('locations', 2), clue: ids('clues', 1), npc: ids('npcs', 2), item: [] }, // prettier-ignore
    ...over,
  };
  return projectGame(state);
}
const fight = (turn: number, over: Partial<ProjectableState> = {}) =>
  game({ combat: { encounterId: 'e1', round: 1, order: ['h1', 'h2', 'm1'], turn, shieldUp: [], monsters: [{ id: 'm1', monsterId: campaign.monsters[0]!.id, hp: 5, hpMax: 5, status: 'active' }] }, ...over }); // prettier-ignore
const round = (heroes: Record<string, string>, mode: string) => ({ type: 'round', endsAt: new Date(Date.now() + 50_000).toISOString(), heroes, mode }); // prettier-ignore
const CHECK = { h1: { checkId: 'c1', stat: 'strong' as const, difficulty: 'normal' as const, target: 12, advantage: false, rollId: null } }; // prettier-ignore

/** Every prose string the campaign keeps under `dmOnly`. */
function secrets(v: unknown, under = false): string[] {
  if (typeof v === 'string') return under && v.includes(' ') ? [v] : [];
  if (Array.isArray(v)) return v.flatMap((x) => secrets(x, under));
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => secrets(x, under || k === 'dmOnly')); // prettier-ignore
  return [];
}

/** Records the device's roll and action calls and answers them like the API. */
async function recordActions(page: Page, rollResult: (body: { d20?: number }) => object) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  await page.route(/\/api\/seat\/(roll|device)$/, (r) => {
    const path = new URL(r.request().url()).pathname.split('/').at(-1)!;
    const body = r.request().postDataJSON() as Record<string, unknown>;
    calls.push({ path, body });
    return path === 'roll' ? r.fulfill({ json: rollResult(body) }) : r.fulfill({ status: 204 });
  });
  return calls;
}
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const acts = (page: Page) => page.getByRole('group', { name: 'Moves and items' });

export default async function seatActions(h: Harness): Promise<void> {
  const hidden = secrets(dragonfall);
  assert.ok(hidden.length > 10, 'the fixture has dmOnly prose to look for');
  const noSecrets = async (page: Page, where: string) => {
    const text = await page.locator('body').innerText();
    for (const s of hidden)
      assert.ok(!text.includes(s), `${where}: no dmOnly text (${s.slice(0, 30)}…)`);
  };

  // Wren's phone, on-screen dice, in a fight on Bramble's turn.
  const api = fakeSeat({ ...INFO, status: 'playing', mic: false });
  const phone = (await h.openRole('phone', 'phone', '/')).page;
  await api.install(phone);
  const calls = await recordActions(phone, () => ({ rollId: 'r1', dice: [9], d20: 9, check: { stat: 'strong', bonus: 3, total: 12, target: 12, success: true, natural: null } })); // prettier-ignore
  api.push(
    { type: 'state', state: fight(1) },
    { type: 'reply', text: 'A goblin jumps out of the bushes, waving a spoon!' },
    round({ h1: 'waiting', h2: 'thinking' }, 'combat'),
  );
  await phone.goto('/seat');
  await phone.getByRole('heading', { name: 'Bramble’s turn' }).waitFor();
  const row = acts(phone);
  for (const name of ['Potion', 'Token', 'Shield Up!', /Mighty Swing/]) {
    const b = row.getByRole('button', { name });
    await b.waitFor();
    assert.ok(await b.isDisabled(), `locked: ${String(name)} is disabled`);
  }
  await fitsPhone(phone, 390, '/seat locked with actions');
  await h.screenshot('locked');
  await tabs(phone).getByRole('button', { name: 'My hero' }).click();
  const hero = phone.getByRole('region', { name: 'My hero' });
  assert.ok(await hero.getByRole('button', { name: 'Drink potion' }).isDisabled(), 'no potion off turn'); // prettier-ignore
  await hero.getByText('Potions and tokens unlock on your turn or when the DM asks.').waitFor();
  await hero.getByText('Shield Up!').waitFor();
  await hero.getByText('· once per fight').waitFor();
  assert.equal(await hero.locator('.seat-pip-on').count(), 2, 'a filled pip per use left');
  await hero.getByText('Sword · Shield').waitFor();
  await hero.getByText('Potions 1').waitFor();
  await noSecrets(phone, 'My hero');
  await h.screenshot('hero-locked');
  assert.equal(calls.length, 0, 'nothing sent off turn');

  // Wren's turn: the potion goes to the engine, once.
  api.push({ type: 'state', state: fight(0) }, round({ h1: 'thinking', h2: 'waiting' }, 'combat'));
  const drink = hero.getByRole('button', { name: 'Drink potion' });
  await phone.waitForFunction(() => !document.querySelector<HTMLButtonElement>('[aria-label="My hero"] .seat-acts-2 .btn')?.disabled); // prettier-ignore
  await drink.click();
  for (let i = 0; i < 30 && !calls.length; i++) await phone.waitForTimeout(100);
  assert.deepEqual(
    calls,
    [{ path: 'device', body: { action: 'potion' } }],
    'the potion on Wren’s turn',
  );
  // The engine's new state: the potion is gone, and drinking was Wren's turn.
  api.push(
    { type: 'state', state: fight(1, { heroes: [knight('h1', 'Wren', { hp: 12, items: ['sword', 'shield'] }), knight('h2', 'Bramble', { tokens: 0 })] }) }, // prettier-ignore
    round({ h1: 'waiting', h2: 'thinking' }, 'combat'),
  );
  await hero.getByText('Potions 0').waitFor();
  await phone.locator('.seat-stats').getByText('HP 12/12').waitFor();

  // A party round: a move adds "I use <move>" to the draft; the DM's check rolls on screen.
  api.push(
    { type: 'state', state: game({ pendingChecks: CHECK }) },
    { type: 'reply', text: 'The goblin runs off. A heavy gate blocks the way.' },
    round({ h1: 'thinking', h2: 'thinking' }, 'party'),
  );
  await tabs(phone).getByRole('button', { name: 'Turn' }).click();
  await row.getByRole('button', { name: /Mighty Swing/ }).click();
  assert.equal(await draft(phone).inputValue(), 'I use Mighty Swing.');
  const rollButton = phone.getByRole('button', { name: 'Roll d20 + Strong (+3)' });
  await rollButton.click();
  await phone.getByText('9 + 3 Strong = 12 · Need 12 · Success!').waitFor();
  assert.deepEqual(calls.at(-1), { path: 'roll', body: {} }, 'the on-screen 🎲 sends no number');
  await h.screenshot('rolled');
  await layout(phone, 390, '/seat roll card');

  // Story so far: the story and the quest log, nothing for the DM only, in every tab.
  await tabs(phone).getByRole('button', { name: 'Story' }).click();
  const story = phone.getByRole('region', { name: 'Story so far' });
  await story.getByText('A goblin jumps out of the bushes, waving a spoon!').waitFor();
  await story.getByText(`Chapter 1: ${campaign.chapters[0]!.title}`).waitFor();
  await story.getByText(campaign.clues[0]!.public.text).waitFor();
  await noSecrets(phone, 'Story so far');
  await h.screenshot('story');
  await tabs(phone).getByRole('button', { name: 'Dice' }).click();
  await noSecrets(phone, 'Dice');

  // 150% text: the action row and Ready still fit on the phone.
  await tabs(phone).getByRole('button', { name: 'My hero' }).click();
  await hero.getByRole('button', { name: '150%' }).click();
  await tabs(phone).getByRole('button', { name: 'Turn' }).click();
  await layout(phone, 390, '/seat actions at 150%');
  await h.screenshot('phone-150');
  await tabs(phone).getByRole('button', { name: 'My hero' }).click();
  await hero.getByRole('button', { name: '100%' }).click();

  // Real dice: the picker sends the number the kid rolled.
  const realApi = fakeSeat({ ...INFO, status: 'playing', mic: false, realDice: true });
  const real = (await h.openRole('real', 'phone', '/')).page;
  await realApi.install(real);
  const realCalls = await recordActions(real, (b) => ({ rollId: 'r2', dice: [b.d20], d20: b.d20, check: { stat: 'strong', bonus: 3, total: b.d20! + 3, target: 12, success: b.d20! + 3 >= 12, natural: null } })); // prettier-ignore
  realApi.push(
    { type: 'state', state: game({ pendingChecks: CHECK }) },
    { type: 'reply', text: 'The gate is heavy. Can you lift it?' },
    round({ h1: 'thinking', h2: 'thinking' }, 'party'),
  );
  await real.goto('/seat');
  await real.getByText('Roll your d20 and tap the number you got.').waitFor();
  assert.equal(await real.locator('#seat-roll-turn-title ~ .seat-picks .seat-pick').count(), 20, 'a button per face'); // prettier-ignore
  assert.equal(await real.getByRole('button', { name: /Roll d20/ }).count(), 0, 'no on-screen die');
  await fitsPhone(real, 390, '/seat real dice');
  await h.screenshot('real-dice');
  const send = real.getByRole('button', { name: 'Tap the number you rolled' });
  assert.ok(await send.isDisabled(), 'nothing sent before a number is picked');
  await real.locator('.seat-turn .seat-pick').filter({ hasText: /^14$/ }).click();
  assert.equal(realCalls.length, 0, 'a tap only picks the number');
  await real.getByRole('button', { name: 'I rolled 14' }).click();
  await real.getByText('14 + 3 Strong = 17 · Need 12 · Success!').waitFor();
  assert.deepEqual(realCalls, [{ path: 'roll', body: { d20: 14 } }], 'the chosen number is sent');

  // Tablet: the roll in the Turn column, the Dice panel points to it; moves and gear on the right.
  const tabletApi = fakeSeat({ ...INFO, status: 'playing', mic: false });
  const tablet = (await h.openRole('tablet', 'tablet', '/')).page;
  await tabletApi.install(tablet);
  await recordActions(tablet, () => ({}));
  tabletApi.push(
    { type: 'state', state: game({ pendingChecks: CHECK }) },
    { type: 'reply', text: 'The gate is heavy.' },
    round({ h1: 'thinking', h2: 'thinking' }, 'party'),
  );
  await tablet.goto('/seat');
  await tablet.getByRole('button', { name: 'Roll d20 + Strong (+3)' }).waitFor();
  await tablet
    .getByRole('group', { name: 'Sections' })
    .getByRole('button', { name: 'Dice' })
    .click();
  await tablet.getByText('The DM asks for a roll: roll in the Turn column.').waitFor();
  assert.equal(
    await tablet.locator('#seat-roll-dice').count(),
    1,
    'the Dice panel holds the card…',
  );
  assert.equal(
    await tablet.locator('#seat-roll-dice').isVisible(),
    false,
    '…but on a tablet only the Turn column shows it',
  );
  await tablet
    .getByRole('group', { name: 'Sections' })
    .getByRole('button', { name: 'My hero' })
    .click();
  await tablet.getByText('Shield Up!').waitFor();
  await layout(tablet, 820, '/seat tablet with actions');
  await noSecrets(tablet, 'tablet');
  await h.screenshot('tablet');
}
