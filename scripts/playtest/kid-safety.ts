// F67: kid input safety at the family table. TV 1920×1080 and two phones 390×844, route-mocked as in
// `map` and `chapter-end` (the real routing per verdict, the flag, the alert and the pause are
// kid-safety.test.ts's), with the real player projection of Dragonfall Keep. A held-back note shows
// only on its own kid's phone, in our words; a worry pause replaces the TV's story with the gentle
// break card and every phone's round with it (the draft cleared); the TV's Resume asks for the parent
// PIN, says a wrong one in words, sends the right one, and the next round brings the story back.
import assert from 'node:assert/strict';
import dragonfall from '../../packages/shared/fixtures/dragonfall-keep.json' with { type: 'json' };
import { KID_NOTES, projectGame, TABLE_PAUSE, type Campaign } from '../../packages/shared/src/index.ts'; // prettier-ignore
import type { Harness } from './harness.ts';
import { fakeSeat, fitsPhone, INFO } from './seat.ts';
import { fakeApi, fitsScreen, PLAYTHROUGH } from './table.ts';

const campaign = dragonfall as unknown as Campaign;
const knight = (id: string, name: string) => ({ id, name, archetype: 'protector' as const, stats: { strong: 3, quick: 1, clever: 0 }, hp: 12, hpMax: 12, defense: 13, gold: 5, tokens: 1, level: 1, levelUps: 0, items: ['sword'], moves: [] }); // prettier-ignore
const game = projectGame({
  campaign,
  chapterId: 'ch1',
  locationId: 'oakhollow',
  round: 2,
  finished: false,
  heroes: [knight('h1', 'Wren'), knight('h2', 'Bramble')],
  pendingChecks: {},
  lastFailed: {},
  combat: null,
  discovered: { location: ['oakhollow'], clue: [], npc: [], item: [] },
});
const round = (notes?: Record<string, string>) => ({ type: 'round', endsAt: new Date(Date.now() + 50_000).toISOString(), heroes: { h1: 'thinking', h2: 'thinking' }, mode: 'party', ...(notes && { notes }) }); // prettier-ignore
const REPLY = 'The baker waves a floury hand. “Lost your way, little heroes?”';
const START = [
  { type: 'state', state: game },
  { type: 'reply', text: REPLY },
];

export default async function kidSafety(h: Harness): Promise<void> {
  // The phones: Wren's words were held back (personal info); Bramble's were not.
  const wrenApi = fakeSeat({ ...INFO, status: 'playing', mic: false });
  const wren = (await h.openRole('wren', 'phone', '/')).page;
  await wrenApi.install(wren);
  wrenApi.push(...START, round({ h1: 'personal-info' }));
  await wren.goto('/seat');
  const note = wren.getByRole('status').filter({ hasText: KID_NOTES['personal-info'] });
  await note.waitFor();
  await fitsPhone(wren, 390, '/seat with a note');
  await h.screenshot('wren-note');

  const brambleApi = fakeSeat({ ...INFO, seatNo: 2, heroId: 'h2', status: 'playing', mic: false });
  const bramble = (await h.openRole('bramble', 'phone', '/')).page;
  await brambleApi.install(bramble);
  brambleApi.push(...START, round({ h1: 'personal-info' }));
  await bramble.goto('/seat');
  await bramble.getByText('What do you do?').waitFor();
  assert.equal(await bramble.getByText(KID_NOTES['personal-info']).count(), 0, 'only Wren’s phone shows Wren’s note'); // prettier-ignore

  // The TV, with a parent PIN set.
  const api = fakeApi();
  const tv = (await h.openRole('tv', 'tv', '/')).page;
  await api.install(tv);
  await tv.route('**/api/family', (r) => r.fulfill({ json: { settings: { pinSet: true, sessionLimitMin: 45, tableReadAloud: false, voiceNoticeSeen: false }, kids: [] } })); // prettier-ignore
  const resumes: unknown[] = [];
  await tv.route(`**/api/family/tables/${INFO.tableId}/resume`, (r) => {
    const body = r.request().postDataJSON() as { pin?: string };
    resumes.push(body);
    if (body.pin !== '2468') return r.fulfill({ status: 403, json: { error: 'wrong_pin', triesLeft: 4 } }); // prettier-ignore
    api.push(round());
    return r.fulfill({ status: 204 });
  });
  api.push(
    ...['Wren', 'Bramble'].map((name, i) => api.row({ type: 'seat_joined', seatNo: i + 1, heroId: `h${i + 1}`, name })), // prettier-ignore
    ...START,
    round(),
  );
  await tv.goto(`/table/${PLAYTHROUGH}`);
  await tv.getByText(REPLY).waitFor();
  assert.equal(await tv.getByText(KID_NOTES['personal-info']).count(), 0, 'no note on the TV');

  // A worry: every device pauses.
  await bramble.getByRole('textbox', { name: /What you do/ }).fill('I wave back');
  api.push({ type: 'paused' });
  wrenApi.push({ type: 'paused' });
  brambleApi.push({ type: 'paused' });
  const card = tv.getByRole('region', { name: TABLE_PAUSE.title });
  await card.waitFor();
  await card.getByText(TABLE_PAUSE.text).waitFor();
  assert.equal(await tv.getByText(REPLY).count(), 0, 'the story steps aside');
  await fitsScreen(tv, 'TV paused');
  await h.screenshot('tv-paused');
  for (const [page, name] of [
    [wren, 'wren'],
    [bramble, 'bramble'],
  ] as const) {
    await page.getByRole('status').filter({ hasText: TABLE_PAUSE.title }).waitFor();
    assert.equal(
      await page.getByRole('textbox').count(),
      0,
      `${name}: nothing to send while paused`,
    );
    await fitsPhone(page, 390, `/seat paused (${name})`);
  }
  await h.screenshot('bramble-paused');

  // A grown-up resumes: a wrong PIN is said in words, the right one sends.
  const resume = card.getByRole('button', { name: 'Resume the adventure' });
  await card.getByLabel('Grown-ups: parent PIN').fill('1111');
  await resume.click();
  await card.getByRole('alert').getByText('That PIN isn’t right. Try again.').waitFor();
  await card.getByLabel('Grown-ups: parent PIN').fill('2468');
  await resume.click();
  await card.waitFor({ state: 'detached' });
  assert.deepEqual(resumes, [{ pin: '1111' }, { pin: '2468' }]);
  await tv.getByText(REPLY).waitFor();

  // The phones' next round: asking again, the paused draft gone.
  brambleApi.push(round());
  await bramble.getByText('What do you do?').waitFor();
  assert.equal(await bramble.getByRole('textbox', { name: /What you do/ }).inputValue(), '', 'the paused round’s draft is gone'); // prettier-ignore
  await h.screenshot('bramble-resumed');
}
