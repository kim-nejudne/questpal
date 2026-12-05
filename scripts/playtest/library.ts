// F55: /family/library at 390×844 and 360×640. Signed out goes through the real API (401). The
// signed-in parent is route-mocked by a small stateful fake of `/api/family/library*`, as F54's
// family-setup (the dev API has no admin to invite a parent); library.test.ts covers the API.
import assert from 'node:assert/strict';
import type { LibraryCard } from '../../packages/shared/src/index.ts';
import type { Page, Route } from 'playwright';
import { layout } from './family-setup.ts';
import type { Harness } from './harness.ts';

// No shared `playthroughs` array: structuredClone keeps a shared reference shared.
const base = { length: 'one-shot' as const, ageRange: { min: 6, max: 10 } };
const CARDS: LibraryCard[] = [
  { ...base, playthroughs: [], id: '00000000-0000-4000-8000-0000000000a1', title: 'Test Trail', themeId: 'fantasy', hook: 'Walk to the cave and find the lost cheese.', source: 'library', status: 'approved' }, // prettier-ignore
  { ...base, playthroughs: [], id: '00000000-0000-4000-8000-0000000000a2', title: 'The Salty Parrot', themeId: 'pirates', length: 'short', ageRange: { min: 9, max: 12 }, hook: 'A parrot knows where the map is.', source: 'family', status: 'draft' }, // prettier-ignore
  { ...base, playthroughs: [], id: '00000000-0000-4000-8000-0000000000a3', title: 'Moon Base Muddle', themeId: 'scifi', length: 'full', ageRange: { min: 11, max: 12 }, hook: 'Someone swapped the moon base’s labels.', source: 'family', status: 'approved' }, // prettier-ignore
];

export function fakeLibrary(page: Page) {
  const state = { cards: structuredClone(CARDS), starts: [] as string[] };
  const handle = async (r: Route) => {
    const req = r.request();
    const path = new URL(req.url()).pathname.replace('/api/family/library', '');
    if (req.method() === 'GET' && path === '') return r.fulfill({ json: { campaigns: state.cards } }); // prettier-ignore
    const card = state.cards.find((c) => path === `/${c.id}/start`);
    if (card && req.method() === 'POST') {
      if (card.status === 'draft')
        return r.fulfill({ status: 409, json: { error: 'not_approved' } });
      const id = `00000000-0000-4000-8000-00000000000${state.starts.length + 1}`;
      state.starts.push(card.id);
      card.status = 'in-progress';
      card.playthroughs.unshift({ id, startedAt: '2026-12-05T18:30:00.000Z' });
      return r.fulfill({ status: 201, json: { playthroughId: id } });
    }
    return r.fulfill({ status: 404, json: {} });
  };
  return { state, install: () => page.route('**/api/family/library**', handle) };
}

export default async function library(h: Harness): Promise<void> {
  const visitor = (await h.openRole('visitor', 'phone', '/family/library')).page;
  await visitor.getByText('Log in to see your family.').waitFor();
  await layout(visitor, 390, '/family/library signed out');

  const page = (await h.openRole('parent', 'phone', '/')).page;
  const fake = fakeLibrary(page);
  await fake.install();
  await page.goto('/family/library');
  await page.getByRole('heading', { name: 'Family library' }).waitFor();
  await page.getByRole('status').filter({ hasText: '3 campaigns' }).waitFor();
  const card = (title: string) => page.getByRole('article', { name: title });
  await card('Test Trail').getByText('Approved', { exact: true }).waitFor();
  await card('Test Trail').getByText('QuestPal library').waitFor();
  await card('The Salty Parrot').getByText('Draft', { exact: true }).waitFor();
  await card('The Salty Parrot').getByText('approve it before it can be played').waitFor();
  assert.equal(await card('The Salty Parrot').getByRole('button', { name: /Start new playthrough/ }).count(), 0); // prettier-ignore
  await layout(page, 390, '/family/library');
  await h.screenshot('library');

  // Filters: theme, length and age; none matching offers Show all.
  await page.getByLabel('Theme').selectOption('pirates');
  await page.getByRole('status').filter({ hasText: '1 of 3 campaigns match' }).waitFor();
  assert.equal(await card('Test Trail').count(), 0);
  await page.getByLabel('Theme').selectOption('');
  await page.getByLabel('Length').selectOption('full');
  await card('Moon Base Muddle').waitFor();
  await page.getByLabel('Ages').selectOption('6-8');
  await page.getByText('No campaigns match these filters.').waitFor();
  await page.getByRole('button', { name: 'Show all' }).click();
  await page.getByRole('status').filter({ hasText: '3 campaigns' }).waitFor();
  await page.getByLabel('Ages').selectOption('6-8');
  await page.getByRole('status').filter({ hasText: '1 of 3 campaigns match' }).waitFor();
  await card('Test Trail').waitFor();
  await page.getByLabel('Ages').selectOption('');

  // Start, then the card is in progress with a Continue to its table.
  await card('Test Trail')
    .getByRole('button', { name: /^Start new playthrough/ })
    .click();
  await card('Test Trail').getByText('In progress', { exact: true }).waitFor();
  await card('Test Trail').getByText('Started! Continue opens it on the table device.').waitFor();
  const cont = card('Test Trail').getByRole('link', { name: /^Continue started/ });
  assert.equal(await cont.getAttribute('href'), '/table/00000000-0000-4000-8000-000000000001');
  assert.deepEqual(fake.state.starts, [CARDS[0]!.id]);
  assert.equal(await page.getByRole('link', { name: /^Continue/ }).count(), 1, 'only the started card continues'); // prettier-ignore
  await layout(page, 390, '/family/library started');
  await h.screenshot('started');

  // The dashboard links here; then the small phone.
  await page.goto('/family');
  await page.getByRole('link', { name: 'Family library' }).waitFor();
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/family/library');
  await card('Moon Base Muddle').waitFor();
  await layout(page, 360, '/family/library at 360');
  await h.screenshot('small');

  for (const role of ['visitor', 'parent']) {
    const errors = (h.roles.get(role)?.errors ?? []).filter(
      (e) => !/status of (401|403|404)/.test(e),
    );
    assert.deepEqual(errors, [], `${role}: no console errors`);
  }
}
