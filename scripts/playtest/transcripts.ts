// F76: `/family/transcripts` (the list, one adventure, the export), and the hard deletes of an
// adventure, a kid and the family, at 390×844 and 360×640. The signed-in parent is route-mocked
// by a small stateful fake of `/api/family*` (as F72's and F73's); delete.test.ts runs the real API.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { PlaythroughTranscript } from '../../packages/shared/src/index.ts';
import type { Page, Route } from 'playwright';
import { fakeFamily, layout } from './family-setup.ts';
import type { Harness } from './harness.ts';

export const PLAYTHROUGH = '00000000-0000-4000-8000-0000000000b6';
const KID = '00000000-0000-4000-8000-0000000000c6';
const PIN = '2468';
const SECRET = 'The bell is hidden in the crystal cave.';

const transcript: PlaythroughTranscript = {
  id: PLAYTHROUGH,
  campaignId: '00000000-0000-4000-8000-0000000000d6',
  title: 'The Lost <b>Bell</b>',
  themeId: 'fantasy',
  status: 'active',
  startedAt: '2026-12-05T17:00:00.000Z',
  heroes: [
    { id: 'h1', name: 'Wren', className: 'Ranger', kid: 'Mia', isCompanion: false, level: 2, hpNow: 9, hpMax: 12, gold: 5, tokens: 1, items: [{ name: 'Healing potion', qty: 2 }] }, // prettier-ignore
    { id: 'h2', name: 'Bram', className: 'Knight', kid: null, isCompanion: true, level: 2, hpNow: 14, hpMax: 14, gold: 0, tokens: 0, items: [] }, // prettier-ignore
  ],
  sessionCount: 2,
  flagCount: 1,
  sessions: [
    {
      sessionNo: 1,
      startedAt: '2026-12-05T17:00:00.000Z',
      endedAt: '2026-12-05T17:45:00.000Z',
      kidRecap: 'You opened the old gate and met a goofy goblin!',
      parentLog: `SESSION 1 — 2026-12-05\nChapter: 1\nWhat happened: the heroes opened the gate.\nDM notes (secret): ${SECRET}`, // prettier-ignore
      turns: [
        { round: 1, actions: [{ hero: 'Wren', text: 'I open the gate with my bow!' }], narration: 'The gate creaks open. A goblin waves hello.' }, // prettier-ignore
        { round: 2, actions: [{ hero: 'Wren', text: 'I wave back.' }], narration: 'The goblin giggles and runs off toward the woods.' }, // prettier-ignore
      ],
    },
    { sessionNo: 2, startedAt: '2026-12-06T17:00:00.000Z', endedAt: null, kidRecap: null, parentLog: null, turns: [] }, // prettier-ignore
  ],
  flags: [
    { kind: 'input', verdict: 'personal-info', hero: 'Wren', at: '2026-12-05T17:10:00.000Z' },
  ],
};
const { sessions: _s, flags: _f, ...summary } = transcript;

/** The transcripts API and the deletes, with the PIN set. */
export function fakeTranscripts(page: Page) {
  const state = { deleted: [] as string[], deletes: [] as unknown[], exports: 0 };
  const handle = async (r: Route) => {
    const req = r.request();
    const path = new URL(req.url()).pathname.replace('/api/family', '');
    if (req.method() === 'DELETE') {
      const body = req.postDataJSON() as { pin?: string };
      state.deletes.push({ path, body });
      if (!body.pin) return r.fulfill({ status: 403, json: { error: 'pin_required' } });
      if (body.pin !== PIN) return r.fulfill({ status: 403, json: { error: 'wrong_pin', triesLeft: 4 } }); // prettier-ignore
      state.deleted.push(path);
      return r.fulfill({ status: 204, body: '' });
    }
    const gone = state.deleted.includes(`/playthroughs/${PLAYTHROUGH}`);
    if (path === '/transcripts')
      return r.fulfill({ json: { playthroughs: gone ? [] : [summary] } });
    if (path === `/transcripts/${PLAYTHROUGH}`)
      return gone ? r.fulfill({ status: 404, json: {} }) : r.fulfill({ json: transcript });
    if (path.startsWith(`/transcripts/${PLAYTHROUGH}/export/`)) {
      if (++state.exports > 1)
        return r.fulfill({ status: 429, json: { error: 'export_limit', retryAfterS: 42 } });
      return r.fulfill({
        body: '# The Lost <b>Bell</b> — Session log\n',
        headers: { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="questpal-the-lost-b-bell-b-2026-12-07.md"' }, // prettier-ignore
      });
    }
    return r.fallback();
  };
  return { state, install: () => page.route('**/api/family**', handle) };
}

export default async function transcripts(h: Harness): Promise<void> {
  const visitor = (await h.openRole('visitor', 'phone', '/family/transcripts')).page;
  await visitor.getByText('Log in to see your family.').waitFor();

  const page = (await h.openRole('parent', 'phone', '/')).page;
  const family = fakeFamily(page);
  family.state.settings.pinSet = true;
  family.state.kids.push({ id: KID, nickname: 'Mia', avatarId: 'mage', ageGroup: '9-10', strictness: 'standard', micEnabled: false, realDice: false }); // prettier-ignore
  await family.install();
  const fake = fakeTranscripts(page); // routed after, so it answers first and falls back
  await fake.install();

  // The family page links the transcripts.
  await page.goto('/family');
  await page.getByRole('link', { name: 'Transcripts' }).click();
  await page.getByRole('heading', { name: 'Transcripts', exact: true }).waitFor();

  // The list: the title as text, the heroes, the counts.
  const card = page.getByRole('article', { name: 'The Lost <b>Bell</b>' });
  await card.waitFor();
  await card.getByText('2 sessions · 1 safety flag').waitFor();
  await card.getByText(/Wren\s*\(Mia\) · Ranger, level 2 · HP 9\/12/).waitFor();
  await card.getByText(/Bram\s*\(companion\)/).waitFor();
  await layout(page, 390, 'transcripts list');
  await h.screenshot('list');

  // One adventure: the recap, the grown-up log closed, the transcript, the flags as codes.
  await card.getByRole('link', { name: 'Read the transcript' }).click();
  await page.getByRole('heading', { name: 'Adventure transcript' }).waitFor();
  await page.getByText('You opened the old gate and met a goofy goblin!').waitFor();
  await page.getByText('The goblin giggles and runs off toward the woods.').waitFor();
  await page.getByText('The session log comes when the session ends.').waitFor();
  await page.getByText('Nothing was played this session.').waitFor();
  await page.getByText(/Words held back: personal info · Wren/).waitFor();
  assert.equal(await page.getByText(SECRET).isVisible(), false, 'the grown-up log starts closed');
  await page.locator('summary', { hasText: 'Grown-up log (has spoilers)' }).click();
  await page.getByText(SECRET).waitFor();
  await layout(page, 390, 'one transcript');
  await h.screenshot('transcript');

  // Export: the file downloads; a second within the minute says when to try again.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Markdown' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'questpal-the-lost-b-bell-b-2026-12-07.md');
  assert.match(await readFile((await download.path())!, 'utf8'), /— Session log/);
  await page.getByText('Downloaded.').waitFor();
  await page.getByRole('button', { name: 'JSON' }).click();
  await page.getByText('One download a minute. Try again in 42 seconds.').waitFor();

  // 360×640.
  await page.setViewportSize({ width: 360, height: 640 });
  await layout(page, 360, 'transcript at 360');
  await h.screenshot('narrow');

  // Delete the adventure: a confirm step that takes focus, then the PIN (set), a wrong one, the right one.
  await page.getByRole('button', { name: 'Delete adventure' }).click();
  const warning = page.getByText(/This deletes The Lost <b>Bell<\/b> for everyone at the table/);
  await warning.waitFor();
  assert.equal(await warning.evaluate((el) => el.closest('p') === document.activeElement), true, 'the warning takes focus'); // prettier-ignore
  await layout(page, 360, 'delete confirm');
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.getByRole('button', { name: 'Delete adventure' }).evaluate((el) => el === document.activeElement), true, 'focus returns to the button'); // prettier-ignore
  await page.getByRole('button', { name: 'Delete adventure' }).click();
  await page.getByRole('button', { name: 'Delete forever' }).click();
  await page.getByText('Enter your parent PIN to delete.').waitFor();
  await page.getByLabel('Parent PIN to delete').fill('1111');
  await page.getByRole('button', { name: 'Delete forever' }).click();
  await page.getByText('That PIN isn’t right. 4 tries left.').waitFor();
  await h.screenshot('delete-pin');
  await page.getByLabel('Parent PIN to delete').fill(PIN);
  await page.getByRole('button', { name: 'Delete forever' }).click();
  await page.getByText('No adventures yet.').waitFor();
  assert.deepEqual(fake.state.deleted, [`/playthroughs/${PLAYTHROUGH}`]);
  await page.goto(`/family/transcripts?playthrough=${PLAYTHROUGH}`);
  await page.getByText('We couldn’t find that adventure in your family.').waitFor();

  // Delete a kid: from their profile, back to the family page.
  await page.goto(`/family/kids/${KID}`);
  await page.getByRole('button', { name: 'Delete Mia' }).click();
  await page
    .getByText(/This deletes Mia’s profile and every adventure their hero played/)
    .waitFor();
  await layout(page, 360, 'kid delete confirm');
  await page.getByRole('button', { name: 'Delete forever' }).click();
  await page.getByLabel('Parent PIN to delete').fill(PIN);
  await page.getByRole('button', { name: 'Delete forever' }).click();
  await page.waitForURL('**/family');
  assert.deepEqual(fake.state.deleted.at(-1), `/kids/${KID}`);

  // Delete the family: to the landing page.
  await page.getByRole('heading', { name: 'Delete your family' }).waitFor();
  await page.getByRole('button', { name: 'Delete family' }).click();
  await page.getByText(/This deletes your family for good/).waitFor();
  await page.getByRole('button', { name: 'Delete forever' }).click();
  await page.getByLabel('Parent PIN to delete').fill(PIN);
  await page.getByRole('button', { name: 'Delete forever' }).click();
  await page.waitForURL((u) => u.pathname === '/');
  assert.deepEqual(fake.state.deleted.at(-1), '');

  for (const role of ['visitor', 'parent']) {
    const errors = (h.roles.get(role)?.errors ?? []).filter(
      (e) => !/status of (401|403|404|409|429)/.test(e),
    );
    assert.deepEqual(errors, [], `${role}: no console errors`);
  }
}
