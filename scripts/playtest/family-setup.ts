// F54: /family and /family/kids/:id at 390×844 and 360×640. Signed out goes through the real API (401).
// The signed-in parent is route-mocked by a small stateful fake of `/api/family/*`: the dev API's
// in-memory database has no admin to make an invite (as F53's playtest); family.test.ts covers the API
// end to end (PIN lockout, isolation, validation, the voice notice).
import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright';
import type { Harness } from './harness.ts';

export async function layout(page: Page, width: number, what: string): Promise<void> {
  const l = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    smallTargets: [...document.querySelectorAll('main a, main button, main input, main select')]
      // A control hidden at this width (display: none) is not a target.
      .filter((el) => el.getClientRects().length > 0)
      .map(
        (el) =>
          [
            el.id || el.getAttribute('aria-label') || el.textContent?.trim(),
            el.getBoundingClientRect(),
          ] as const,
      ) // prettier-ignore
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([name]) => name),
  }));
  assert.ok(l.scrollWidth <= width, `${what}: no horizontal scroll (${l.scrollWidth})`);
  assert.deepEqual(l.smallTargets, [], `${what}: every target is at least 48×48`);
}

type Kid = Record<string, unknown> & { id: string; micEnabled: boolean };

/** The API as a parent's session sees it, kept in memory. */
export function fakeFamily(page: Page) {
  const state = {
    settings: { pinSet: false, sessionLimitMin: 45 as number | null, tableReadAloud: true, voiceNoticeSeen: false }, // prettier-ignore
    kids: [] as Kid[],
    pin: '',
    sent: [] as { method: string; path: string; body: unknown }[],
  };
  const handle = async (r: Route) => {
    const req = r.request();
    const path = new URL(req.url()).pathname.replace('/api/family', '');
    const body = req.postDataJSON() as Record<string, unknown> | null;
    state.sent.push({ method: req.method(), path, body });
    if (req.method() === 'GET' && path === '') return r.fulfill({ json: state });
    if (path === '/kids' && req.method() === 'POST') {
      const kid = { id: `00000000-0000-4000-8000-00000000000${state.kids.length + 1}`, strictness: 'standard', micEnabled: false, realDice: false, ...body } as Kid; // prettier-ignore
      state.kids.push(kid);
      return r.fulfill({ status: 201, json: kid });
    }
    const kid = state.kids.find((k) => path === `/kids/${k.id}`);
    if (kid && req.method() === 'GET') return r.fulfill({ json: kid });
    if (kid && req.method() === 'PATCH') {
      if (body?.micEnabled && !state.settings.voiceNoticeSeen)
        return r.fulfill({ status: 409, json: { error: 'voice_notice' } });
      Object.assign(kid, body);
      return r.fulfill({ json: kid });
    }
    if (path === '/voice-notice') {
      state.settings.voiceNoticeSeen = true;
      return r.fulfill({ json: state.settings });
    }
    if (path === '/settings') {
      Object.assign(state.settings, body);
      return r.fulfill({ json: state.settings });
    }
    if (path === '/pin') {
      if (state.settings.pinSet && body?.currentPin !== state.pin)
        return r.fulfill({ status: 403, json: { error: 'wrong_pin', triesLeft: 4 } });
      state.pin = String(body?.pin);
      state.settings.pinSet = true;
      return r.fulfill({ json: state.settings });
    }
    return r.fulfill({ status: 404, json: {} });
  };
  return { state, install: () => page.route('**/api/family**', handle) };
}

export default async function familySetup(h: Harness): Promise<void> {
  // Signed out, through the real API: a way to log in, nothing else.
  const visitor = (await h.openRole('visitor', 'phone', '/family')).page;
  await visitor.getByText('Log in to see your family.').waitFor();
  await visitor.getByRole('link', { name: 'Family login' }).waitFor();
  await layout(visitor, 390, '/family signed out');

  const page = (await h.openRole('parent', 'phone', '/')).page;
  const fake = fakeFamily(page);
  await fake.install();
  await page.goto('/family');
  await page.getByRole('heading', { name: 'Your family', exact: true }).waitFor();
  await page.getByText('No kids yet.').waitFor();
  assert.equal(await page.getByLabel('Session time limit').inputValue(), '45');
  assert.equal(await page.getByRole('button', { name: 'Table read-aloud' }).getAttribute('aria-pressed'), 'true'); // prettier-ignore
  await layout(page, 390, '/family empty');
  await h.screenshot('empty');

  // Add a kid: the client refuses digits; then a nickname, an age group and an avatar.
  await page.getByLabel('Nickname').fill('Pip 2');
  await page.getByRole('button', { name: 'Add kid' }).click();
  await page.getByRole('status').filter({ hasText: 'Check the nickname.' }).waitFor();
  assert.equal(await page.getByLabel('Nickname').getAttribute('aria-invalid'), 'true');
  assert.equal(fake.state.kids.length, 0);
  await page.getByLabel('Nickname').fill('Pip');
  await page.getByRole('group', { name: 'Age group' }).getByRole('button', { name: '6–8' }).click();
  await page.getByRole('button', { name: 'Telescope' }).click();
  assert.equal(await page.getByRole('button', { name: 'Telescope' }).getAttribute('aria-pressed'), 'true'); // prettier-ignore
  await page.getByRole('button', { name: 'Add kid' }).click();
  await page.getByRole('status').filter({ hasText: 'Added Pip.' }).waitFor();
  assert.deepEqual(fake.state.sent.at(-2)?.body, { nickname: 'Pip', ageGroup: '6-8', avatarId: 'telescope' }); // prettier-ignore
  const card = page.getByRole('listitem').filter({ hasText: 'Pip' });
  await card.getByText(/Ages 6–8/).waitFor();
  await card.getByText(/Mic off/).waitFor();

  // The PIN: set, then a change needs the current one.
  await page.getByLabel('PIN', { exact: true }).fill('2468');
  await page.getByLabel('Type it again').fill('2460');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await page.getByRole('alert').filter({ hasText: 'The two PINs don’t match.' }).waitFor();
  await page.getByLabel('Type it again').fill('2468');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await page.getByRole('status').filter({ hasText: 'PIN set.' }).waitFor();
  await page.getByRole('button', { name: 'Change PIN' }).waitFor();
  await page.getByLabel('Current PIN').fill('1111');
  await page.getByLabel('New PIN').fill('1357');
  await page.getByLabel('Type it again').fill('1357');
  await page.getByRole('button', { name: 'Change PIN' }).click();
  await page
    .getByRole('alert')
    .filter({ hasText: 'That PIN isn’t right. 4 tries left.' })
    .waitFor();

  // Settings: time limit off, read-aloud off.
  await page.getByLabel('Session time limit').selectOption('off');
  await page.getByRole('status').filter({ hasText: 'Time limit off.' }).waitFor();
  await page.getByRole('button', { name: 'Table read-aloud' }).click();
  await page.getByRole('status').filter({ hasText: 'Table read-aloud is now OFF.' }).waitFor();
  assert.deepEqual(fake.state.settings, { pinSet: true, sessionLimitMin: null, tableReadAloud: false, voiceNoticeSeen: false }); // prettier-ignore
  await layout(page, 390, '/family filled');
  await h.screenshot('dashboard');

  // The kid's page: strictness, the one-time voice notice before the mic, real dice.
  await page.getByRole('link', { name: 'Edit Pip' }).click();
  await page.waitForURL('**/family/kids/**');
  await page.getByRole('heading', { name: 'Kid profile' }).waitFor();
  await page.getByRole('button', { name: 'Extra gentle' }).click();
  const mic = page.getByRole('button', { name: 'Microphone' });
  assert.equal(await mic.getAttribute('aria-pressed'), 'false');
  await mic.click();
  await page.getByRole('heading', { name: 'Before you turn on the mic' }).waitFor();
  await page.getByText(/Google for Chrome, Apple for Safari/).waitFor();
  assert.equal(await mic.getAttribute('aria-pressed'), 'false', 'the notice comes before the mic');
  await layout(page, 390, '/family/kids notice');
  await h.screenshot('voice-notice');
  await page.getByRole('button', { name: 'Keep the mic off' }).click();
  assert.equal(await mic.getAttribute('aria-pressed'), 'false');
  await mic.click();
  await page.getByRole('button', { name: 'I understand, turn the mic on' }).click();
  await page.getByRole('button', { name: 'Microphone', pressed: true }).waitFor();
  // Once seen, the notice doesn't come back.
  await mic.click();
  await mic.click();
  assert.equal(await page.getByRole('heading', { name: 'Before you turn on the mic' }).count(), 0);
  await page.getByRole('button', { name: 'Real dice' }).click();
  await page.getByLabel('Nickname').fill('Pippa');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('status').filter({ hasText: 'Saved Pippa.' }).waitFor();
  assert.deepEqual(fake.state.kids[0], {
    id: fake.state.kids[0]!.id,
    nickname: 'Pippa',
    ageGroup: '6-8',
    avatarId: 'telescope',
    strictness: 'extra-gentle',
    micEnabled: true,
    realDice: true,
  });
  await layout(page, 390, '/family/kids saved');
  await h.screenshot('kid');

  // An unknown kid, then the small phone.
  await page.goto('/family/kids/00000000-0000-4000-8000-000000000099');
  await page.getByText('We couldn’t find that kid in your family.').waitFor();
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/family');
  await page.getByRole('listitem').filter({ hasText: 'Pippa' }).waitFor();
  await layout(page, 360, '/family at 360');
  await page.goto(`/family/kids/${fake.state.kids[0]!.id}`);
  await page.getByRole('button', { name: 'Microphone' }).waitFor();
  await layout(page, 360, '/family/kids at 360');
  await h.screenshot('small');

  for (const role of ['visitor', 'parent']) {
    const errors = (h.roles.get(role)?.errors ?? []).filter(
      (e) => !/status of (401|403|404)/.test(e),
    );
    assert.deepEqual(errors, [], `${role}: no console errors`);
  }
}
