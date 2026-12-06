// F53: /admin's parent invites and /invite/:token at 390×844. The admin states are route-mocked (the
// dev API's in-memory database has no admin account; invites.test.ts covers the API end to end). The
// dead-token case goes through the real API.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

async function layout(page: Page, what: string): Promise<void> {
  const l = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    smallTargets: [...document.querySelectorAll('main a, main button, main input')]
      .map((el) => [el.id || el.textContent?.trim(), el.getBoundingClientRect()] as const)
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([name]) => name),
  }));
  assert.ok(l.scrollWidth <= 390, `${what}: no horizontal scroll (${l.scrollWidth})`);
  assert.deepEqual(l.smallTargets, [], `${what}: every target is at least 48×48`);
}

const PASSWORD = 'correct horse battery';
const URL_MADE = 'http://localhost:3000/invite/abc123tok-made-by-the-mock-not-a-real-one';

export default async function invite(h: Harness): Promise<void> {
  // /admin, signed in as the admin (mocked).
  const admin = (await h.openRole('admin', 'phone', '/admin')).page;
  let sent: unknown;
  await admin.route('**/api/admin/overview', (r) =>
    r.fulfill({
      json: {
        spend: [],
        demoToday: { sessions: 0, completions: 0, flags: 0 },
        flags: { demo_enabled: false, family_enabled: false, generation_enabled: false },
        cache: [
          { window: '1h', calls: 0, rate: null },
          { window: '24h', calls: 0, rate: null },
        ],
      },
    }),
  );
  await admin.route('**/api/admin/demo-sessions', (r) => r.fulfill({ json: [] }));
  await admin.route('**/api/admin/families', (r) =>
    r.fulfill({ json: [{ id: 'f1', name: 'ann', members: ['ann@example.test'] }] }),
  );
  await admin.route('**/api/admin/generation-runs', (r) => r.fulfill({ json: [] }));
  await admin.route('**/api/admin/invites', (r) => {
    if (r.request().method() === 'GET') return r.fulfill({ json: [] });
    sent = r.request().postDataJSON();
    const familyId = (sent as { familyId?: string }).familyId ?? null;
    const expiresAt = new Date(Date.now() + 7 * 864e5).toISOString();
    return r.fulfill({ status: 201, json: { url: URL_MADE, expiresAt, familyId } });
  });
  await admin.reload();
  await admin.getByRole('heading', { name: 'Parent invites' }).waitFor();
  await admin.getByText('ann@example.test').waitFor();
  await admin.getByRole('button', { name: 'Invite a new family' }).click();
  assert.equal(await admin.getByLabel('Invite link').inputValue(), URL_MADE);
  assert.deepEqual(sent, {});
  await admin.getByText(/New family · valid until/).waitFor();
  await admin.getByRole('button', { name: 'Invite second parent to ann@example.test’s family' }).click(); // prettier-ignore
  await admin.getByText(/Second parent for ann@example\.test · valid until/).waitFor();
  assert.deepEqual(sent, { familyId: 'f1' });
  await layout(admin, '/admin invites');
  await admin.getByRole('heading', { name: 'Parent invites' }).scrollIntoViewIfNeeded();
  await h.screenshot('admin-invites');

  // /invite/:token: the form, the client checks, then a dead token through the real API.
  const parent = (await h.openRole('parent', 'phone', '/invite/not-a-real-token')).page;
  await parent.getByRole('heading', { name: 'Join QuestPal' }).waitFor();
  assert.equal(await parent.getByLabel('Email').getAttribute('autocomplete'), 'username');
  await layout(parent, '/invite');
  await parent.getByLabel('Email').fill('new@example.test');
  await parent.getByLabel('Password', { exact: true }).fill('short');
  await parent.getByRole('button', { name: 'Create account' }).click();
  await parent.getByRole('alert').filter({ hasText: 'At least 12 characters.' }).waitFor();
  await parent.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await parent.getByLabel('Type it again').fill('different horse battery');
  await parent.getByRole('button', { name: 'Create account' }).click();
  await parent.getByRole('alert').filter({ hasText: 'The two passwords don’t match.' }).waitFor();
  await parent.getByLabel('Type it again').fill(PASSWORD);
  await parent.getByRole('button', { name: 'Create account' }).click();
  await parent.getByRole('alert').filter({ hasText: 'expired or was already used' }).waitFor();
  await h.screenshot('invite-dead');

  // A taken email (mocked 409), then success (mocked 201): signed in, on to /family.
  await parent.route('**/api/invites/redeem', (r) => r.fulfill({ status: 409, json: {} }));
  await parent.getByRole('button', { name: 'Create account' }).click();
  await parent.getByRole('alert').filter({ hasText: 'already has a QuestPal account' }).waitFor();
  let signedIn: unknown;
  await parent.unroute('**/api/invites/redeem');
  await parent.route('**/api/invites/redeem', (r) =>
    r.fulfill({ status: 201, json: { email: 'new@example.test' } }),
  );
  await parent.route('**/api/auth/sign-in/email', (r) => {
    signedIn = r.request().postDataJSON();
    return r.fulfill({ json: { token: 'x' } });
  });
  await parent.route('**/api/auth/get-session', (r) =>
    r.fulfill({ json: { user: { email: 'new@example.test', role: 'parent' } } }),
  );
  await parent.route('**/api/family', (r) =>
    r.fulfill({
      json: {
        settings: {
          pinSet: false,
          sessionLimitMin: 45,
          tableReadAloud: true,
          voiceNoticeSeen: false,
        },
        kids: [],
      },
    }),
  );
  await parent.getByRole('button', { name: 'Create account' }).click();
  await parent.waitForURL('**/family');
  assert.deepEqual(signedIn, { email: 'new@example.test', password: PASSWORD });
  await parent.getByRole('heading', { name: 'Your family', exact: true }).waitFor();
  await parent.getByRole('heading', { name: 'Parent PIN' }).waitFor();
  await h.screenshot('invite-done');

  for (const role of ['admin', 'parent']) {
    const errors = (h.roles.get(role)?.errors ?? []).filter((e) => !/status of (410|409)/.test(e));
    assert.deepEqual(errors, [], `${role}: no console errors`);
  }
}
