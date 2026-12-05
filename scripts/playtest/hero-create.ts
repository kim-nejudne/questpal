// F64: hero creation and the AI companion. On a new playthrough a phone joins a seat and makes its
// hero on `/join` (who plays, the theme's archetype cards, name, look, the Ranger's pet), a refused
// look is answered on its field, the seat screen offers a solo kid the AI companion, waits while
// another phone makes its hero, then starts. Over join.ts's route-mocked table API (one shared log);
// heroes.test.ts covers the real API, the engine and the DM's opening.
import assert from 'node:assert/strict';
import { layout } from './family-setup.ts';
import type { Harness } from './harness.ts';
import { fakeApi, makeHero, MIA } from './join.ts';

const CODE = 'KXPT';
const TOKEN = 'qrTokenFromTheTable_12';

export default async function heroCreate(h: Harness): Promise<void> {
  const origin = new URL(h.baseUrl).origin;

  // A kid alone at the table: the companion offer, and its start.
  const solo = fakeApi(origin);
  const s = (await h.openRole('solo', 'phone', '/')).page;
  await solo.phone(s);
  await s.goto(`/join/${CODE}#${TOKEN}`);
  await s.getByRole('button', { name: 'Join Seat 1' }).click();
  await makeHero(s, 'Pip');
  await s.waitForURL('**/seat');
  await s.getByText('Playing on your own? An AI friend can come along and help.').waitFor();
  await layout(s, 390, '/seat start alone');
  await h.screenshot('hero-start-solo');
  await s.getByRole('button', { name: 'Start with an AI friend' }).click();
  await waitUntil(() => solo.starts.length === 1);
  assert.deepEqual(solo.starts, [{ companion: true }]);

  // A family table: the TV and two phones.
  const api = fakeApi(origin);
  const tv = (await h.openRole('table', 'desktop', '/')).page;
  await api.table(tv);
  await tv.goto('/table/00000000-0000-4000-8000-000000000001');
  const party = tv.getByRole('list', { name: 'Party' }).getByRole('listitem');

  const a = (await h.openRole('phone-a', 'phone', '/')).page;
  await api.phone(a);
  await a.goto(`/join/${CODE}#${TOKEN}`);
  await a.getByRole('button', { name: /Seat 2/ }).click();
  await a.getByRole('button', { name: 'Join Seat 2' }).click();
  await a.getByRole('heading', { name: 'Create a hero' }).waitFor();
  const cards = a.getByRole('group', { name: 'Pick a hero card' }).getByRole('button');
  assert.deepEqual(
    (await cards.allInnerTexts()).map((t) => t.split(' ·')[0]!.trim()),
    ['Knight', 'Ranger', 'Rogue', 'Wizard'],
    'the theme’s names on the archetype cards',
  );
  const save = a.getByRole('button', { name: 'This is my hero!' });
  assert.equal(await save.isDisabled(), true, 'who plays comes first');
  await a.getByRole('button', { name: 'Mia' }).click();
  assert.equal(await a.getByLabel('Your pet’s name (optional)').count(), 0, 'no pet for a Knight');
  await cards.filter({ hasText: 'Ranger' }).click();
  await a.getByLabel('Your pet’s name (optional)').fill('Pepper');
  await a.getByLabel('Hero name (optional)').fill('Wren2');
  await save.click();
  await a.getByText('Use letters, spaces, apostrophes and hyphens only.').waitFor();
  assert.equal(api.created.length, 0, 'a bad name never leaves the phone');
  await a.getByLabel('Hero name (optional)').fill('Wren');
  await a.getByLabel('What does your hero look like? (optional)').fill('see www.example.com');
  await save.click();
  await a.getByText('Let’s use different words here.').waitFor();
  await layout(a, 390, '/join create hero');
  await h.screenshot('hero-create');
  await a.getByLabel('What does your hero look like? (optional)').fill('Green cloak, muddy boots');
  await save.click();
  await a.waitForURL('**/seat');
  await a.getByText('You’re Wren!').waitFor();
  assert.deepEqual(api.created.at(-1), { kidProfileId: MIA, archetype: 'sharpshooter', name: 'Wren', look: 'Green cloak, muddy boots', petName: 'Pepper' }); // prettier-ignore
  await party.filter({ hasText: 'Wren' }).waitFor();

  // Phone B joins: phone A waits for its hero, then anyone may start (no companion for two).
  const b = (await h.openRole('phone-b', 'small', '/')).page;
  await api.phone(b);
  await b.goto(`/join/${CODE}#${TOKEN}`);
  await b.getByRole('button', { name: /Seat 4/ }).click();
  await b.getByRole('button', { name: 'Join Seat 4' }).click();
  await a.getByText('Waiting for Seat 4 to make a hero…').waitFor();
  await b.getByRole('heading', { name: 'Create a hero' }).waitFor();
  await layout(b, 360, '/join create hero at 360');
  await makeHero(b, 'Ash');
  await b.waitForURL('**/seat');
  await a.getByRole('button', { name: 'Everyone’s here: start!' }).click();
  await waitUntil(() => api.starts.length === 1);
  assert.deepEqual(api.starts, [{ companion: false }]);
  await party.filter({ hasText: 'Ash' }).waitFor();
  await h.screenshot('hero-start-party');

  for (const role of h.roles.values()) {
    // The refused look's 422, and the TV's family check (401: the parent's session is mocked away).
    const unexpected = role.errors.filter((e) => !/status of 4(01|22) \(/.test(e));
    assert.deepEqual(unexpected, [], `${role.name}: no console errors`);
  }
}

async function waitUntil(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(check());
}
