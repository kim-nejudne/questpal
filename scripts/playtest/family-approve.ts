// F73: the approval screen (`/family/generate?campaign=<id>`) at 390×844 and 360×640. The
// signed-in parent is route-mocked by a small stateful fake of `/api/family*` (as F72's), since the
// dev API has no admin to invite a parent; approval.test.ts runs the real API and fake pipeline.
import assert from 'node:assert/strict';
import type {
  CampaignSpoilers,
  FamilyCampaignView,
  FamilyGenerationRun,
} from '../../packages/shared/src/index.ts';
import type { Page, Route } from 'playwright';
import { layout } from './family-setup.ts';
import type { Harness } from './harness.ts';

export const ID = '00000000-0000-4000-8000-0000000000a2';
const RUN_ID = '00000000-0000-4000-8000-0000000000f2';
export const PIN = '2468';
const SECRET = 'The cheese was hidden by the baker all along.';
const view = (version: number, status: 'draft' | 'approved' = 'draft'): FamilyCampaignView => ({
  id: ID,
  status,
  version,
  title: 'The Seahorse <b>Crown</b>',
  themeId: 'underwater',
  length: 'one-shot',
  ageRange: { min: 9, max: 10 },
  tone: 'adventurous',
  hook: 'A seahorse queen has lost her crown in the kelp forest.',
  chapters: 1,
  scores: version === 1 ? { themeFit: 5, ageFit: 4.8 } : { themeFit: 4.9, ageFit: 4.8 },
});
const spoilers = (version: number): CampaignSpoilers => ({
  version,
  sections: [
    { key: 'meta', value: { title: 'The Seahorse Crown', summary: { public: 'p', dmOnly: SECRET } } }, // prettier-ignore
    { key: 'archetypes', value: [{ archetype: 'brave', name: 'Shell Knight' }] },
    { key: 'world', value: { name: 'Kelp Deep', dmOnly: { truth: 'x' } } },
    { key: 'chapters.0', value: { id: 'ch1', title: 'Into the Kelp', dmOnly: { goal: SECRET } } },
    {
      key: 'npcs.0',
      value: {
        id: 'baker',
        name: 'Baker Bun',
        public: { short: version === 1 ? 'A floury baker.' : 'A sleepy baker who hums.' },
      },
    },
    { key: 'ending', value: { dmOnly: { text: 'They find the crown.' } } },
  ],
});

export function fakeFamily(page: Page) {
  const state = {
    version: 1,
    status: 'draft' as 'draft' | 'approved',
    polls: 0,
    pinTries: [] as string[],
    parts: [] as unknown[],
    approvals: [] as unknown[],
  };
  const handle = async (r: Route) => {
    const req = r.request();
    const path = new URL(req.url()).pathname.replace('/api/family', '');
    const body = req.postDataJSON() as Record<string, unknown> | null;
    if (req.method() === 'GET' && path === `/campaigns/${ID}`)
      return r.fulfill({ json: view(state.version, state.status) });
    if (req.method() === 'POST' && path === `/campaigns/${ID}/spoilers`) {
      state.pinTries.push(String(body?.pin));
      if (body?.pin !== PIN)
        return r.fulfill({ status: 403, json: { error: 'wrong_pin', triesLeft: 4 } });
      return r.fulfill({ json: spoilers(state.version) });
    }
    if (req.method() === 'POST' && path === `/campaigns/${ID}/parts`) {
      state.parts.push(body);
      state.polls = 0;
      return r.fulfill({ json: { status: 'running', runId: RUN_ID } });
    }
    if (req.method() === 'GET' && path === `/generation-runs/${RUN_ID}`) {
      const done = ++state.polls > 1;
      if (done) state.version = 2;
      const run: FamilyGenerationRun = {
        status: done ? 'stored' : 'running',
        phases: [],
        budget: false,
        campaignId: done ? ID : null,
        scores: null,
      };
      return r.fulfill({ json: run });
    }
    if (req.method() === 'POST' && path === `/campaigns/${ID}/approve`) {
      state.approvals.push(body);
      if (body?.version !== state.version)
        return r.fulfill({ status: 409, json: { error: 'stale_version' } });
      state.status = 'approved';
      return r.fulfill({ json: { status: 'approved', version: state.version } });
    }
    return r.fulfill({ status: 404, json: { error: 'not_found' } });
  };
  return { state, install: () => page.route('**/api/family**', handle) };
}

export default async function familyApprove(h: Harness): Promise<void> {
  const visitor = (await h.openRole('visitor', 'phone', `/family/generate?campaign=${ID}`)).page;
  await visitor.getByText('Log in to see your family.').waitFor();

  const page = (await h.openRole('parent', 'phone', '/')).page;
  const fake = fakeFamily(page);
  await fake.install();
  await page.goto(`/family/generate?campaign=${ID}`);

  // The player-safe summary: title as text, hook, scores, version; no spoilers on the page.
  await page.getByRole('heading', { name: 'Look over your campaign' }).waitFor();
  await page.getByRole('heading', { name: 'The Seahorse <b>Crown</b>' }).waitFor();
  await page.getByText('A seahorse queen has lost her crown').waitFor();
  await page.getByText('Theme fit 5.0 / 5 · Age fit 4.8 / 5').waitFor();
  await page.getByText('Draft, version 1').waitFor();
  assert.equal(await page.getByText(SECRET).count(), 0, 'no spoilers before the PIN');
  await layout(page, 390, 'approval summary');
  await h.screenshot('summary');

  // Spoilers behind the PIN: a wrong one says how many tries are left.
  await page.getByRole('button', { name: 'Show spoilers (grown-ups only)' }).click();
  await page.getByLabel('Parent PIN').fill('1111');
  await page.getByRole('button', { name: 'Show spoilers', exact: true }).click();
  await page.getByText('That PIN isn’t right. 4 tries left.').waitFor();
  assert.equal(await page.getByText(SECRET).count(), 0);
  await page.getByLabel('Parent PIN').fill(PIN);
  await page.getByRole('button', { name: 'Show spoilers', exact: true }).click();
  await page.getByText('Chapter 1: Into the Kelp').waitFor();
  await page.getByText('Character 1: Baker Bun').waitFor();
  assert.deepEqual(fake.state.pinTries, ['1111', PIN]);
  // Heroes can't be rewritten; the other parts can.
  const section = (label: string) => page.locator('.approval-section').filter({ hasText: label });
  await section('Heroes').locator('summary').click();
  assert.equal(await section('Heroes').getByRole('button', { name: 'Rewrite this part' }).count(), 0); // prettier-ignore
  await section('Chapter 1').locator('summary').click();
  await section('Chapter 1').getByText(SECRET).waitFor();
  await layout(page, 390, 'approval spoilers');
  await h.screenshot('spoilers');

  // Rewrite a part: the page follows the run, then shows version 2 with the spoilers still open.
  await section('Character 1').locator('summary').click();
  await section('Character 1').getByRole('button', { name: 'Rewrite this part' }).click();
  await page.getByText('Rewriting Character 1: Baker Bun…').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approve' }).isDisabled(), true);
  assert.ok(page.url().includes(`run=${RUN_ID}`), 'the run id is in the URL');
  await page.getByText('Rewritten. You’re looking at version 2.').waitFor({ timeout: 20_000 });
  assert.deepEqual(fake.state.parts, [{ part: 'npcs.0', version: 1 }]);
  await page.getByText('Draft, version 2').waitFor();
  await page.getByText('Theme fit 4.9 / 5').waitFor();
  // The rewritten part stays open, now showing the new text.
  await section('Character 1').getByText('A sleepy baker who hums.').waitFor();
  assert.ok(!page.url().includes('run='), 'the run leaves the URL once done');

  // Hide them again.
  await page.getByRole('button', { name: 'Hide spoilers' }).click();
  assert.equal(await page.getByText(SECRET).count(), 0);

  // 360×640.
  await page.setViewportSize({ width: 360, height: 640 });
  await layout(page, 360, 'approval at 360');
  await h.screenshot('narrow');

  // Approve the version shown: it goes to the library.
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Approved! It’s in your family library, ready to play.').waitFor();
  assert.deepEqual(fake.state.approvals, [{ version: 2 }]);
  await page.getByText('Approved, version 2.').waitFor();
  assert.equal(await page.getByRole('link', { name: /Open the family library/ }).getAttribute('href'), '/family/library'); // prettier-ignore
  assert.equal(await page.getByRole('button', { name: 'Approve' }).count(), 0);
  await layout(page, 360, 'approved');
  await h.screenshot('approved');

  // An unknown campaign: a calm message and the library link.
  await page.goto('/family/generate?campaign=00000000-0000-4000-8000-0000000000ff');
  await page.getByText('That campaign wasn’t found').waitFor();

  for (const role of ['visitor', 'parent']) {
    const errors = (h.roles.get(role)?.errors ?? []).filter(
      (e) => !/status of (401|403|404|409)/.test(e),
    );
    assert.deepEqual(errors, [], `${role}: no console errors`);
  }
}
