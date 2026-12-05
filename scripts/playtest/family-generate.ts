// F72: /family/generate at 390×844 and 360×640. Signed out goes through the real API (401). The
// signed-in parent is route-mocked by a small stateful fake of `/api/family*` that plays the fake
// pipeline's phases one poll at a time, as F55's library (the dev API has no admin to invite a
// parent); family-generation.test.ts runs the real fake pipeline over HTTP.
import assert from 'node:assert/strict';
import type {
  FamilyGenerationRun,
  FamilyGenerationStart,
  GenerationInputs,
  PhaseState,
} from '../../packages/shared/src/index.ts';
import type { Page, Route } from 'playwright';
import { layout } from './family-setup.ts';
import type { Harness } from './harness.ts';

const RUN_ID = '00000000-0000-4000-8000-0000000000f1';
const PHASES = ['outline', 'world', 'chapters', 'rules', 'safety'] as const;
const snapshot = (states: PhaseState[]) => PHASES.map((phase, i) => ({ phase, state: states[i]! }));
// What each poll answers: Outline, World and Chapters together (one model call), Rules, Safety, stored.
const PROGRESS: FamilyGenerationRun[] = [
  ['active', 'waiting', 'waiting', 'waiting', 'waiting'],
  ['done', 'active', 'active', 'waiting', 'waiting'],
  ['done', 'done', 'done', 'active', 'waiting'],
  ['done', 'done', 'done', 'done', 'active'],
].map((s) => ({ status: 'running', phases: snapshot(s as PhaseState[]), budget: false, campaignId: null, scores: null })); // prettier-ignore
const STORED: FamilyGenerationRun = {
  status: 'stored',
  phases: snapshot(['done', 'done', 'done', 'done', 'done']),
  budget: false,
  campaignId: '00000000-0000-4000-8000-0000000000a2',
  scores: { themeFit: 4.6, ageFit: 4.2 },
};
const BUDGET: FamilyGenerationRun = {
  status: 'failed',
  phases: snapshot(['stopped', 'waiting', 'waiting', 'waiting', 'waiting']),
  budget: true,
  campaignId: null,
  scores: null,
};

function fakeFamily(page: Page) {
  const state = {
    polls: 0,
    ending: STORED,
    busy: false,
    bodies: [] as GenerationInputs[],
  };
  const handle = async (r: Route) => {
    const req = r.request();
    const path = new URL(req.url()).pathname.replace('/api/family', '');
    if (req.method() === 'GET' && path === '')
      return r.fulfill({ json: { settings: {}, kids: [] } });
    if (req.method() === 'POST' && path === '/generate') {
      const body = req.postDataJSON() as GenerationInputs;
      state.bodies.push(body);
      if (state.busy) return r.fulfill({ status: 409, json: { error: 'generation_running', runId: RUN_ID } }); // prettier-ignore
      const answer: FamilyGenerationStart = body.idea?.includes('http')
        ? { status: 'rejected' }
        : body.idea === 'A seahorse who lost her crown' && state.bodies.length > 1
          ? { status: 'duplicate', campaignId: STORED.campaignId!, title: 'The Seahorse Crown' }
          : body.themeId === 'haunted-house'
            ? { status: 'paused' }
            : { status: 'running', runId: RUN_ID };
      if (answer.status === 'running') state.polls = 0;
      return r.fulfill({ json: answer });
    }
    if (req.method() === 'GET' && path === `/generation-runs/${RUN_ID}`)
      return r.fulfill({ json: PROGRESS[state.polls++] ?? state.ending });
    if (req.method() === 'GET' && path.startsWith('/generation-runs/'))
      return r.fulfill({ status: 404, json: { error: 'not_found' } });
    return r.fulfill({ status: 404, json: {} });
  };
  return { state, install: () => page.route('**/api/family**', handle) };
}

export default async function familyGenerate(h: Harness): Promise<void> {
  const visitor = (await h.openRole('visitor', 'phone', '/family/generate')).page;
  await visitor.getByText('Log in to see your family.').waitFor();
  await layout(visitor, 390, '/family/generate signed out');

  const page = (await h.openRole('parent', 'phone', '/')).page;
  const fake = fakeFamily(page);
  await fake.install();

  // The dashboard links here.
  await page.goto('/family');
  await page.getByRole('link', { name: /Make a campaign/ }).click();
  await page.getByRole('heading', { name: 'Make a campaign' }).waitFor();

  // The choices: 10 themes plus Other…, which asks for the theme in words.
  const themes = await page
    .getByLabel('Theme', { exact: true })
    .locator('option')
    .allTextContents();
  assert.equal(themes.length, 11);
  assert.equal(themes.at(-1), 'Other…');
  assert.equal(await page.getByLabel('Your theme').count(), 0);
  await page.getByLabel('Theme', { exact: true }).selectOption('other');
  await page.getByLabel('Your theme').waitFor();
  await page.getByLabel('Theme', { exact: true }).selectOption('underwater');
  for (const label of ['Length', 'Age group', 'Tone', 'Party size'])
    await page.getByLabel(label).waitFor();
  await page.getByLabel('Idea (optional)').fill('A seahorse who lost her crown');
  await page.getByText('29 / 200').waitFor();
  await layout(page, 390, '/family/generate form');
  await h.screenshot('form');

  // Make it: past the gate, the phases advance one poll at a time, then the ready card.
  await page.getByLabel('Length').selectOption('short');
  await page.getByRole('button', { name: /Make my campaign/ }).click();
  const phase = (name: string) => page.locator('.generate-phase').filter({ hasText: name });
  await phase('World').getByText('Working…').waitFor();
  await phase('Chapters').getByText('Working…').waitFor();
  await page.getByRole('status').filter({ hasText: 'Working on: World and Chapters.' }).waitFor();
  assert.ok(page.url().includes(`?run=${RUN_ID}`), 'the run id is in the URL');
  assert.equal(
    await page.getByLabel('Theme', { exact: true }).isDisabled(),
    true,
    'the form is locked meanwhile',
  );
  await h.screenshot('progress');
  await phase('Safety review').getByText('Working…').waitFor();
  await page.getByText('Your campaign is ready!').waitFor({ timeout: 20_000 });
  for (const name of ['Outline', 'World', 'Chapters', 'Rules check', 'Safety review'])
    await phase(name).getByText('Done').waitFor();
  await page.getByText('Theme fit 4.6 / 5 · Age fit 4.2 / 5').waitFor();
  // F73: ready goes to the approval screen.
  assert.equal(await page.getByRole('link', { name: /Look it over and approve/ }).getAttribute('href'), `/family/generate?campaign=${STORED.campaignId}`); // prettier-ignore
  assert.deepEqual(fake.state.bodies[0], {
    themeId: 'underwater',
    length: 'short',
    ageGroup: '9-10',
    tone: 'adventurous',
    partySize: 2,
    idea: 'A seahorse who lost her crown',
  });
  await layout(page, 390, '/family/generate ready');
  await h.screenshot('ready');

  // Coming back to the page later follows the run from the URL.
  await page.goto(`/family/generate?run=${RUN_ID}`);
  await page.getByText('Your campaign is ready!').waitFor({ timeout: 20_000 });

  // The same choices again offer the existing campaign.
  await page.getByLabel('Theme', { exact: true }).selectOption('underwater');
  await page.getByLabel('Length').selectOption('short');
  await page.getByLabel('Idea (optional)').fill('A seahorse who lost her crown');
  await page.getByRole('button', { name: /Make my campaign/ }).click();
  await page.getByText('You already made a campaign from these choices: The Seahorse Crown.').waitFor(); // prettier-ignore
  await page.getByRole('link', { name: /Open the family library/ }).waitFor();

  // The gate turns an idea away; a kill switch pauses making campaigns.
  await page.getByLabel('Idea (optional)').fill('see http://example.com');
  await page.getByRole('button', { name: /Make my campaign/ }).click();
  await page.getByRole('alert').filter({ hasText: 'can’t be used for a QuestPal story' }).waitFor();
  await page.getByLabel('Idea (optional)').fill('');
  await page.getByLabel('Theme', { exact: true }).selectOption('haunted-house');
  await page.getByRole('button', { name: /Make my campaign/ }).click();
  await page.getByRole('alert').filter({ hasText: 'paused right now' }).waitFor();

  // A spent family budget stops the run at its first phase.
  fake.state.ending = BUDGET;
  fake.state.polls = PROGRESS.length;
  await page.getByLabel('Theme', { exact: true }).selectOption('pirates');
  await page.getByRole('button', { name: /Make my campaign/ }).click();
  await page.getByRole('alert').filter({ hasText: 'budget doesn’t have enough left' }).waitFor();
  await phase('Outline').getByText('Stopped').waitFor();

  // A second tab while one runs follows the running one.
  fake.state.busy = true;
  fake.state.ending = STORED;
  fake.state.polls = 0;
  await page.getByRole('button', { name: /Make my campaign/ }).click();
  await page.getByText('Your campaign is ready!').waitFor({ timeout: 20_000 });
  assert.equal(fake.state.polls, PROGRESS.length + 1, 'the running run was followed to its end');

  // 360×640: the form and the progress fit.
  await page.setViewportSize({ width: 360, height: 640 });
  await layout(page, 360, '/family/generate at 360');
  await h.screenshot('narrow');

  // A run id that isn't the family's: a calm message and the form.
  await page.goto('/family/generate?run=00000000-0000-4000-8000-0000000000ff');
  await page.getByText('That campaign run wasn’t found.').waitFor();

  for (const role of ['visitor', 'parent']) {
    const errors = (h.roles.get(role)?.errors ?? []).filter(
      (e) => !/status of (401|403|404|409)/.test(e),
    );
    assert.deepEqual(errors, [], `${role}: no console errors`);
  }
}
