// F66: the chapter map. TV 1920×1080 and a phone 390×844, route-mocked as in `chapter-end`, with the
// real player projection of Dragonfall Keep. Chapter 1 with only Oakhollow found: the map draws it
// as the party's place, fog with "?" marks, and no other place's name anywhere on the page; Castle
// Brightvale found: its name and marker appear, then the party walks there and the 📍 moves; the
// phone's Story so far has the same map; everything fits at 100% and the phone at 150%.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import dragonfall from '../../packages/shared/fixtures/dragonfall-keep.json' with { type: 'json' };
import { projectGame, type Campaign } from '../../packages/shared/src/index.ts';
import type { Harness } from './harness.ts';
import { fakeSeat, fitsPhone, INFO } from './seat.ts';
import { fakeApi, fitsScreen, PLAYTHROUGH } from './table.ts';

const campaign = dragonfall as unknown as Campaign;
const game = (here: string, found: string[]) =>
  projectGame({
    campaign,
    chapterId: 'ch1',
    locationId: here,
    round: 2,
    finished: false,
    heroes: [
      { id: 'h1', name: 'Wren', archetype: 'protector', stats: { strong: 3, quick: 1, clever: 0 }, hp: 12, hpMax: 12, defense: 13, gold: 5, tokens: 1, level: 1, levelUps: 0, items: ['sword'], moves: [] }, // prettier-ignore
    ],
    pendingChecks: {},
    lastFailed: {},
    combat: null,
    discovered: { location: found, clue: [], npc: [], item: [] },
  });
const round = { type: 'round', endsAt: new Date(Date.now() + 50_000).toISOString(), heroes: { h1: 'thinking' }, mode: 'party' }; // prettier-ignore
const hidden = campaign.locations.filter((l) => l.id !== 'oakhollow');

/** The map's accessible name, and that no hidden place's name is anywhere on the page. */
async function onlyFound(page: Page, label: string) {
  const map = page.getByRole('img', { name: /^Chapter map\./ });
  await page.getByRole('img', { name: label }).waitFor();
  const text = await page.evaluate(() => document.body.innerHTML);
  const svg = await map.evaluate((el) => el.outerHTML);
  // The last place shares the adventure's title, which the header shows: for it, check the map.
  for (const l of hidden) assert.ok(!(l.name === campaign.meta.title ? svg : text).includes(l.name), `“${l.name}” is still under the fog`); // prettier-ignore
  assert.equal(await map.locator('.map-unknown').count(), 3, 'three ? marks in the fog');
  return map;
}

export default async function map(h: Harness): Promise<void> {
  const api = fakeApi();
  const tv = (await h.openRole('tv', 'tv', '/')).page;
  await api.install(tv);
  api.push(
    api.row({ type: 'seat_joined', seatNo: 1, heroId: 'h1', name: 'Wren' }),
    { type: 'state', state: game('oakhollow', ['oakhollow']) },
    { type: 'reply', text: 'Oakhollow’s bell rings. Something is wrong at the castle!' },
    round,
  );
  await tv.goto(`/table/${PLAYTHROUGH}`);
  const tvMap = await onlyFound(tv, 'Chapter map. You are at Oakhollow. Places found: Oakhollow.');
  assert.equal(await tvMap.locator('.map-here').count(), 1, 'the party’s place is marked');
  await fitsScreen(tv, 'TV with the map and the join card');
  await h.screenshot('tv-join-card');
  // Every seat taken: the join card goes and the map takes its room; names read at about 20 px.
  api.push(...['Bramble', 'Pip'].map((name, i) => api.row({ type: 'seat_joined', seatNo: i + 2, heroId: `h${i + 2}`, name }))); // prettier-ignore
  await tv.getByRole('region', { name: 'Join on your phone' }).waitFor({ state: 'detached' });
  const box = await tvMap.boundingBox();
  assert.ok(box && box.width > 400 && box.height > 250, `the TV map has room (${box?.width}×${box?.height})`); // prettier-ignore
  const name = await tvMap.locator('.map-name').evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(name >= 18, `place names read at TV size (${name} px)`);
  await fitsScreen(tv, 'TV with the map');
  await h.screenshot('tv-one-place');

  // The DM reveals the castle: its name and a visited marker appear on the path.
  api.push({ type: 'state', state: game('oakhollow', ['oakhollow', 'castle-brightvale']) });
  await tv.getByRole('img', { name: 'Chapter map. You are at Oakhollow. Places found: Oakhollow, Castle Brightvale.' }).waitFor(); // prettier-ignore
  assert.equal(await tvMap.locator('.map-visited').count(), 1);
  // The party walks there: the accent marker moves.
  api.push({ type: 'state', state: game('castle-brightvale', ['oakhollow', 'castle-brightvale']) });
  await tv.getByRole('img', { name: /You are at Castle Brightvale\./ }).waitFor();
  await h.screenshot('tv-two-places');

  // Wren's phone: the same map at the top of Story so far.
  const seat = fakeSeat({ ...INFO, status: 'playing', mic: false });
  const phone = (await h.openRole('wren', 'phone', '/')).page;
  await seat.install(phone);
  seat.push({ type: 'state', state: game('oakhollow', ['oakhollow']) }, { type: 'reply', text: 'Oakhollow’s bell rings.' }, round); // prettier-ignore
  await phone.goto('/seat');
  await phone.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Story' }).click(); // prettier-ignore
  await onlyFound(phone, 'Chapter map. You are at Oakhollow. Places found: Oakhollow.');
  await fitsPhone(phone, 390, '/seat Story with the map');
  await h.screenshot('phone-story');
  // 150% text on a fresh phone (the fake stream has already given the first one its messages).
  const big = (await h.openRole('wren-150', 'phone', '/')).page;
  await big.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
  const seat150 = fakeSeat({ ...INFO, status: 'playing', mic: false });
  await seat150.install(big);
  seat150.push({ type: 'state', state: game('oakhollow', ['oakhollow']) }, { type: 'reply', text: 'Oakhollow’s bell rings.' }, round); // prettier-ignore
  await big.goto('/seat');
  await big.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Story' }).click(); // prettier-ignore
  await big.getByRole('img', { name: /^Chapter map\./ }).waitFor();
  await fitsPhone(big, 390, '/seat Story with the map at 150%');
  await h.screenshot('phone-story-150');
}
