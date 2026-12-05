// F58 (and F64's hero creation after each join): `/join/:code` with the table and two phones in their own browser contexts, seeing each other:
// a phone joins by the QR's link (the token leaves the address bar) and lands on `/seat` (F60), the
// table shows "📱 Someone joined Seat 3", a second phone types the code, loses a seat to a race and
// joins another, and the first phone sees it join; the table removes the first phone's seat. Wrong and expired codes go
// through the real API (404). The signed-in parent and the table's API are route-mocked over one
// shared event log (the dev API has no admin to invite a parent, as F54–F57); tables.test.ts covers
// the real joins, cookies and streams.
import assert from 'node:assert/strict';
import type {
  ArchetypeId,
  HeroOptions,
  JoinView,
  SeatView,
  TableView,
} from '../../packages/shared/src/index.ts';
import type { Page, Route } from 'playwright';
import { layout } from './family-setup.ts';
import type { Harness } from './harness.ts';

const PLAYTHROUGH = '00000000-0000-4000-8000-000000000001';
const CODE = 'KXPT';
const TOKEN = 'qrTokenFromTheTable_12';
const TABLE: TableView = {
  id: '00000000-0000-4000-8000-0000000000b1',
  playthroughId: PLAYTHROUGH,
  title: 'Test Trail',
  code: CODE,
  joinToken: TOKEN,
  status: 'lobby',
  sessionNo: 1,
  lobbyUntil: '2099-12-05T19:00:00.000Z',
  lastTime: null,
  seats: [1, 2, 3, 4].map((n) => ({ seatNo: n, heroId: null, name: null, archetype: null, taken: false })), // prettier-ignore
};

export const MIA = '00000000-0000-4000-8000-00000000c001';
const card = (archetype: ArchetypeId, name: string, move: string) => ({ archetype, name, description: `A brave ${name.toLowerCase()}.`, stats: { strong: 1, quick: 1, clever: 1 }, hp: 10, move: { name: move, description: 'A trusty move.' } }); // prettier-ignore
const OPTIONS: HeroOptions = {
  skin: 'fantasy',
  heroes: [card('protector', 'Knight', 'Mighty Swing'), card('sharpshooter', 'Ranger', 'Sure Shot'), card('trickster', 'Rogue', 'Sneak'), card('brain', 'Wizard', 'Spark')], // prettier-ignore
  kids: [
    { id: MIA, nickname: 'Mia', avatarId: 'mage' },
    { id: '00000000-0000-4000-8000-00000000c002', nickname: 'Leo', avatarId: 'shield' },
  ],
};

/**
 * One table session as the API keeps it: the taken seats, the heroes made at them (F64) and its
 * public event log. The hero routes refuse a look with a link, as the code layer does.
 */
export function fakeApi(origin: string) {
  const taken = new Set<number>();
  const heroes = new Map<number, { heroId: string; name: string; archetype: ArchetypeId }>();
  const log: { id: number; event: Record<string, unknown> }[] = [];
  const previews: unknown[] = [];
  const created: unknown[] = [];
  const starts: unknown[] = [];
  const append = (event: Record<string, unknown>) => log.push({ id: log.length + 1, event });
  const seats = (): SeatView[] => TABLE.seats.map((s) => ({ ...s, ...heroes.get(s.seatNo), taken: taken.has(s.seatNo) })); // prettier-ignore
  const take = (seatNo: number) => {
    taken.add(seatNo);
    append({ type: 'seat_joined', seatNo, heroId: null, name: null });
  };
  // Rows after Last-Event-ID, then the response ends and EventSource comes back after `retry`.
  const stream = (r: Route) => {
    const after = Number(r.request().headers()['last-event-id'] ?? 0);
    const body = log
      .filter((row) => row.id > after)
      .map(
        (row) =>
          `id: ${row.id}\ndata: ${JSON.stringify({ type: 'tool_event', event: row.event })}\n\n`,
      ) // prettier-ignore
      .join('');
    return r.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'access-control-allow-origin': origin,
        'access-control-allow-credentials': 'true',
      },
      body: `retry: 300\n${body}`,
    });
  };

  async function table(page: Page) {
    await page.route('**/api/family/tables', (r) =>
      r.fulfill({ status: 201, json: { ...structuredClone(TABLE), seats: seats() } }),
    );
    await page.route(`**/api/family/tables/${TABLE.id}/seats/*`, (r) => {
      const n = Number(new URL(r.request().url()).pathname.split('/').pop());
      taken.delete(n);
      append({ type: 'seat_removed', seatNo: n });
      return r.fulfill({ status: 204 });
    });
    await page.route(`**/api/family/tables/${TABLE.id}/stream`, stream);
  }

  /** A phone: its own seat, whose stream is refused (401) once the seat is freed. */
  async function phone(page: Page) {
    let mine: number | null = null;
    await page.route('**/api/join/preview', (r) => {
      const body = r.request().postDataJSON() as { code: string; token?: string };
      previews.push(body);
      if (body.code !== CODE) return r.fulfill({ status: 404, json: { error: 'no_table' } });
      const view: JoinView = { title: TABLE.title, lobbyOpen: true, seats: seats() };
      return r.fulfill({ status: 200, json: view });
    });
    await page.route('**/api/join', (r) => {
      const { seatNo } = r.request().postDataJSON() as { seatNo: number };
      if (taken.has(seatNo)) return r.fulfill({ status: 409, json: { error: 'seat_taken' } });
      take(seatNo);
      mine = seatNo;
      return r.fulfill({ status: 201, json: { tableId: TABLE.id, seatNo, heroId: null } });
    });
    await page.route('**/api/seat', (r) =>
      mine !== null && taken.has(mine)
        ? r.fulfill({ json: { tableId: TABLE.id, seatNo: mine, heroId: heroes.get(mine)?.heroId ?? null, title: TABLE.title, themeId: 'fantasy', status: 'lobby', started: false, mic: false, realDice: false, seats: seats() } }) // prettier-ignore
        : r.fulfill({ status: 401, json: { error: 'no_seat' } }),
    );
    await page.route('**/api/seat/hero', (r) => {
      if (r.request().method() === 'GET') return r.fulfill({ json: OPTIONS });
      const body = r.request().postDataJSON() as { archetype: ArchetypeId; name?: string; look?: string }; // prettier-ignore
      created.push(body);
      if (body.look?.includes('www.')) return r.fulfill({ status: 422, json: { error: 'hero_words', field: 'look' } }); // prettier-ignore
      const hero = { heroId: `hero-${mine}`, name: body.name ?? OPTIONS.heroes.find((c) => c.archetype === body.archetype)!.name, archetype: body.archetype }; // prettier-ignore
      heroes.set(mine!, hero);
      append({ type: 'hero_created', seatNo: mine, ...hero });
      return r.fulfill({ status: 204 });
    });
    await page.route('**/api/seat/start', (r) => {
      starts.push(r.request().postDataJSON());
      return r.fulfill({ status: 204 });
    });
    await page.route('**/api/seat/stream', (r) =>
      mine !== null && taken.has(mine)
        ? stream(r)
        : r.fulfill({
            status: 401,
            headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' }, // prettier-ignore
            json: { error: 'no_seat' },
          }),
    );
  }

  return { table, phone, take, previews, created, starts };
}

/** A new playthrough's hero, made right after joining (F64): a friend's, named, the first card. */
export async function makeHero(page: Page, name: string): Promise<void> {
  await page.getByRole('heading', { name: 'Create a hero' }).waitFor();
  await page.getByRole('button', { name: 'A friend' }).click();
  await page.getByLabel('Hero name (optional)').fill(name);
  await page.getByRole('button', { name: 'This is my hero!' }).click();
}

export default async function join(h: Harness): Promise<void> {
  const api = fakeApi(new URL(h.baseUrl).origin);

  // Wrong and expired codes, through the real API: a friendly message and the code field.
  const lost = (await h.openRole('lost-phone', 'phone', '/join/ZZZZ')).page;
  await lost.getByRole('alert').filter({ hasText: 'We couldn’t find that table.' }).waitFor();
  assert.equal(await lost.getByLabel('The code on the table screen').inputValue(), 'ZZZZ');
  await lost.goto('/join/IL01'); // letters a code never has: refused before asking the API
  await lost.getByRole('alert').filter({ hasText: 'We couldn’t find that table.' }).waitFor();
  await layout(lost, 390, '/join wrong code');

  // The table device.
  const tv = (await h.openRole('table', 'desktop', '/')).page;
  await api.table(tv);
  await tv.goto(`/table/${PLAYTHROUGH}`);
  await tv.getByLabel('Code K X P T').waitFor();

  // Phone A scans the QR: the token rides along to the API and leaves the address bar.
  const a = (await h.openRole('phone-a', 'phone', '/')).page;
  await api.phone(a);
  await a.goto(`/join/${CODE}#${TABLE.joinToken}`);
  await a.getByText('Test Trail').waitFor();
  await a.getByRole('heading', { name: 'Pick your seat' }).waitFor();
  assert.equal(new URL(a.url()).hash, '', 'the QR token is dropped from the address bar');
  assert.deepEqual(api.previews.at(-1), { code: CODE, token: TABLE.joinToken });
  assert.equal(await a.getByRole('group', { name: 'Empty seats' }).getByRole('button').count(), 4);
  await layout(a, 390, '/join seat pick');
  await h.screenshot('join-pick');
  await a.getByRole('button', { name: /Seat 3/ }).click();
  await a.getByRole('button', { name: 'Join Seat 3' }).click();

  // The table sees phone A, and then the hero it makes.
  await tv.getByRole('status').filter({ hasText: 'Someone joined Seat 3' }).waitFor();
  const party = tv.getByRole('list', { name: 'Party' }).getByRole('listitem');
  await party.filter({ hasText: 'Seat 3' }).filter({ hasText: 'Joined' }).waitFor();
  await makeHero(a, 'Wren');
  await a.waitForURL('**/seat');
  await a.getByText('You’re Wren!').waitFor();
  await party.filter({ hasText: 'Wren' }).filter({ hasText: 'Joined' }).waitFor();

  // Phone B (a small phone) types the code; seat 2 goes to someone else while it picks.
  const b = (await h.openRole('phone-b', 'small', '/join')).page;
  await api.phone(b);
  await b.getByLabel('The code on the table screen').fill('kxpt');
  await b.getByRole('button', { name: 'Find my table' }).click();
  await b.waitForURL(`**/join/${CODE}`);
  await b.getByRole('heading', { name: 'Pick your seat' }).waitFor();
  assert.deepEqual(api.previews.at(-1), { code: CODE }, 'a typed code sends no token');
  assert.equal(await b.getByRole('button', { name: /Seat 3/ }).count(), 0, 'a taken seat is not offered'); // prettier-ignore
  await layout(b, 360, '/join seat pick at 360');
  api.take(2);
  await b.getByRole('button', { name: /Seat 2/ }).click();
  await b.getByRole('button', { name: 'Join Seat 2' }).click();
  await b.getByRole('alert').filter({ hasText: 'Someone just took that seat.' }).waitFor();
  assert.equal(await b.getByRole('button', { name: /Seat 2/ }).count(), 0, 'the list is fresh');
  await b.getByRole('button', { name: 'Join Seat 1' }).click();
  await makeHero(b, 'Ash');
  await b.waitForURL('**/seat');
  await b.getByText('You’re Ash!').waitFor();
  await layout(b, 360, '/seat joined at 360');

  // Phone A sees phone B, and so does the table.
  await a.getByRole('status').filter({ hasText: 'Someone joined Seat 1' }).waitFor();
  await party.filter({ hasText: 'Ash' }).filter({ hasText: 'Joined' }).waitFor();
  await layout(a, 390, '/seat joined');
  await h.screenshot('join-joined');

  // The table frees seat 3: phone A's seat stream is refused and it offers to join again.
  await tv.getByRole('button', { name: 'Settings' }).click();
  await tv.getByRole('button', { name: 'Remove Seat 3' }).click();
  await a.getByText('This phone isn’t at a table right now.').waitFor({ timeout: 10_000 });
  await a.getByRole('link', { name: 'Join a table' }).click();
  await a.getByLabel('The code on the table screen').waitFor();
  await layout(a, 390, '/join removed');

  for (const role of h.roles.values()) {
    // Only the expected refusals: the wrong code's 404, the seat race's 409, the freed seat's 401.
    const expected = /status of 40[149] \(|EventSource's response has a MIME type/;
    const unexpected = role.errors.filter((e) => !expected.test(e));
    assert.deepEqual(unexpected, [], `${role.name}: no console errors`);
  }
}
