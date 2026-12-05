// F36: /login and /login/setup at 390×844. Against the real dev API: a wrong password, a dead setup
// link, a missing one and the client checks. The success states (signed in, log out, password set)
// are route-mocked: the dev API's in-memory database has no account to sign in with (F36 Kim check).
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

const look = (page: Page) =>
  page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    smallTargets: [...document.querySelectorAll('main a, main button, main input')]
      .map((el) => [el.id || el.textContent?.trim(), el.getBoundingClientRect()] as const)
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([name]) => name),
  }));

async function layout(page: Page, what: string): Promise<void> {
  const l = await look(page);
  assert.ok(l.scrollWidth <= 390, `${what}: no horizontal scroll (${l.scrollWidth})`);
  assert.deepEqual(l.smallTargets, [], `${what}: every target is at least 48×48`);
}

export default async function login(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/login');
  const page = phone.page;
  // Each run from its own address, so reruns stay under the 5-tries limit.
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.${Date.now() % 250}` });

  // Signed out: the form, labelled fields, no sign-up.
  await page.getByRole('heading', { name: 'Family login' }).waitFor();
  await page.getByText('There is no sign-up.').waitFor();
  const email = page.getByLabel('Email');
  const password = page.getByLabel('Password');
  assert.equal(await email.getAttribute('autocomplete'), 'username');
  assert.equal(await password.getAttribute('type'), 'password');
  await layout(page, '/login');

  // A wrong password, through the real API.
  await email.fill(`nobody-${Date.now()}@example.com`);
  await password.fill('not the right password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page
    .getByRole('alert')
    .filter({ hasText: 'That email and password don’t match.' })
    .waitFor();
  assert.equal(await password.getAttribute('aria-invalid'), 'true');

  // The limiter's 429.
  await page.route('**/api/auth/sign-in/email', (r) =>
    r.fulfill({ status: 429, json: { error: 'too_many_tries' } }),
  );
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByRole('alert').filter({ hasText: 'Too many tries. Wait 15 minutes' }).waitFor();

  // Signed in (mocked): who, and Log out back to the form.
  let session: unknown = { user: { email: 'kim@example.com', role: 'admin' } };
  await page.route('**/api/auth/sign-in/email', (r) => r.fulfill({ json: { token: 'x' } }));
  await page.route('**/api/auth/get-session', (r) => r.fulfill({ json: session }));
  await page.route('**/api/auth/sign-out', (r) => {
    session = null;
    return r.fulfill({ json: { success: true } });
  });
  await page.getByRole('button', { name: 'Log in' }).click();
  await page
    .getByRole('status')
    .filter({ hasText: 'signed in as kim@example.com (admin)' })
    .waitFor();
  await layout(page, '/login signed in');
  await h.screenshot('signed-in');
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByRole('button', { name: 'Log in' }).waitFor();
  await page.unrouteAll();

  // The setup link with no token.
  await page.goto('/login/setup');
  await page.getByRole('heading', { name: 'Set your password' }).waitFor();
  await page.getByText('This link has expired or was already used.').waitFor();

  // A dead token: client checks first, then the real API refuses it.
  await page.goto('/login/setup#not-a-real-token');
  const pw = page.getByLabel('New password');
  const again = page.getByLabel('Type it again');
  await layout(page, '/login/setup');
  await pw.fill('short');
  await again.fill('short');
  await page.getByRole('button', { name: 'Set password' }).click();
  // The rule is the field's help text; a short password turns it into the field's error.
  await page.locator('#setup-help.account-error', { hasText: 'At least 12 characters.' }).waitFor();
  assert.equal(await pw.getAttribute('aria-invalid'), 'true');
  await pw.fill('a long enough password');
  await again.fill('a different password');
  await page.getByRole('button', { name: 'Set password' }).click();
  await page.getByText('The two passwords don’t match.').waitFor();
  await again.fill('a long enough password');
  await page.getByRole('button', { name: 'Set password' }).click();
  await page.getByRole('alert').filter({ hasText: 'expired or was already used' }).waitFor();

  // A good token (mocked): done, the token leaves the address bar, Log in links to /login.
  await page.route('**/api/auth/reset-password', (r) => r.fulfill({ json: { status: true } }));
  await page.getByRole('button', { name: 'Set password' }).click();
  await page.getByRole('status').filter({ hasText: 'Your password is set.' }).waitFor();
  assert.equal(new URL(page.url()).hash, '', 'the token is dropped from the URL');
  assert.equal(await page.getByRole('link', { name: 'Log in' }).getAttribute('href'), '/login');
  await layout(page, '/login/setup done');

  // Only the expected refusals (the 401, the mocked 429 and the dead token's 400) reached the console.
  const unexpected = phone.errors.filter((e) => !/status of (400|401|429)/.test(e));
  assert.deepEqual(unexpected, [], 'no other console errors');
}
