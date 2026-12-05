// F57: the interim /table/:id lobby on a laptop (1280×800) and a phone (360×640). Signed out goes
// through the real API (401). The signed-in parent is route-mocked (the dev API has no admin to
// invite a parent, as F54/F55), and so is the table's stream on the API host: one `seat_joined` row.
// tables.test.ts covers the real API, joins and streams.
import assert from 'node:assert/strict';
import type { TableView } from '../../packages/shared/src/index.ts';
import type { Page } from 'playwright';
import { layout } from './family-setup.ts';
import type { Harness } from './harness.ts';

const PLAYTHROUGH = '00000000-0000-4000-8000-000000000001';
const TABLE: TableView = {
  id: '00000000-0000-4000-8000-0000000000b1',
  playthroughId: PLAYTHROUGH,
  title: 'Test Trail',
  code: 'KXPT',
  joinToken: 'A'.repeat(22),
  status: 'lobby',
  sessionNo: 1,
  lobbyUntil: '2026-12-05T19:00:00.000Z',
  seats: [1, 2, 3, 4].map((n) => ({
    seatNo: n,
    heroId: null,
    name: null,
    archetype: null,
    taken: false,
  })),
};

async function fakeTable(page: Page) {
  const removed: string[] = [];
  let streams = 0;
  await page.route('**/api/family/tables', (r) =>
    r.request().method() === 'POST'
      ? r.fulfill({ status: 201, json: structuredClone(TABLE) })
      : r.fulfill({ status: 404, json: {} }),
  );
  await page.route(`**/api/family/tables/${TABLE.id}/seats/*`, (r) => {
    removed.push(new URL(r.request().url()).pathname.split('/').pop()!);
    return r.fulfill({ status: 204 });
  });
  // The API host: one join, then a long retry so EventSource doesn't replay it in a loop.
  await page.route(`**/api/family/tables/${TABLE.id}/stream`, (r) => {
    streams++;
    const event = { type: 'tool_event', event: { type: 'seat_joined', seatNo: 3, heroId: null, name: null } }; // prettier-ignore
    return r.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'access-control-allow-origin': 'http://localhost:3000',
        'access-control-allow-credentials': 'true',
      },
      body: `retry: 600000\nid: 7\ndata: ${JSON.stringify(event)}\n\n`,
    });
  });
  return { removed, streams: () => streams };
}

export default async function tableLobby(h: Harness): Promise<void> {
  const visitor = (await h.openRole('visitor', 'phone', `/table/${PLAYTHROUGH}`)).page;
  await visitor.getByText('Log in to see your family.').waitFor();

  const page = (await h.openRole('parent', 'desktop', '/')).page;
  const fake = await fakeTable(page);
  await page.goto(`/table/${PLAYTHROUGH}`);
  await page.getByRole('heading', { name: 'Test Trail' }).waitFor();
  await page.getByLabel('Code K X P T').waitFor();
  await page.getByText(/\/join and type the code/).waitFor();
  // The stream's join reaches the table: the notice and the taken seat.
  await page.getByRole('status').filter({ hasText: 'Someone joined Seat 3' }).waitFor();
  assert.ok(fake.streams() >= 1, 'the table opened its stream on the API host');
  const removeSeat3 = page.getByRole('button', { name: 'Remove Seat 3' });
  await removeSeat3.waitFor();
  assert.equal(await page.getByRole('button', { name: /^Remove/ }).count(), 1);
  await layout(page, 1280, '/table lobby');
  await h.screenshot('table-lobby');

  await removeSeat3.click();
  await page.getByRole('button', { name: 'Remove Seat 3' }).waitFor({ state: 'detached' });
  assert.deepEqual(fake.removed, ['3']);

  const phone = (await h.openRole('parent-phone', 'phone', '/')).page;
  await phone.setViewportSize({ width: 360, height: 640 });
  await fakeTable(phone);
  await phone.goto(`/table/${PLAYTHROUGH}`);
  await phone.getByRole('button', { name: 'Remove Seat 3' }).waitFor();
  await layout(phone, 360, '/table lobby at 360');

  // Another family's or a finished playthrough: the API answers 404.
  await page.unroute('**/api/family/tables');
  await page.route('**/api/family/tables', (r) => r.fulfill({ status: 404, json: { error: 'no_table' } })); // prettier-ignore
  await page.goto(`/table/${PLAYTHROUGH}`);
  await page.getByText('This playthrough isn’t open for your family.').waitFor();
  await layout(page, 1280, '/table missing');
}
