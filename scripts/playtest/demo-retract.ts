// F34: a demo reply that fails its output check is retracted on /demo/play: its words leave the
// story, our redirect and "The DM rewrote that." replace them, and only the redirect is spoken.
// The fake DM's unsafe reply is seeded by `fake:demo=demo-unsafe` in the typed text (fake mode only).
import assert from 'node:assert/strict';
import { checkLayout, fakeSpeech, settled, startSession, story } from './demo-play.ts';
import type { Harness } from './harness.ts';

const spokenOf = (page: import('playwright').Page) =>
  page.evaluate(() => (window as unknown as { __speech: { spoken: string[] } }).__speech.spoken);

export default async function demoRetract(h: Harness): Promise<void> {
  const { page, errors } = await h.openRole('phone', 'phone', '/');
  await fakeSpeech(page);
  await startSession(page);
  await page.goto('/demo/play');
  await settled(page);

  await page.getByLabel('What do you do?').fill('I look around fake:demo=demo-unsafe');
  await page.getByRole('button', { name: 'Send' }).click();
  await story(page).getByText('The DM rewrote that.').waitFor();
  await settled(page);
  await story(page)
    .getByText(/tears out that page/)
    .waitFor();
  const text = await page.locator('body').innerText();
  assert.ok(!text.includes('FAKE-UNSAFE') && !text.includes('rude'), 'the failed words are gone');
  // The engine's change stands: its chip stays with the redirect.
  await story(page).locator('.story-turn').last().locator('.chips').waitFor();
  // Our choices replace the failed reply's.
  await page.getByRole('button', { name: 'Look around' }).waitFor();
  await page.getByRole('button', { name: 'Keep going' }).waitFor();
  const live = (await page.getByTestId('story-live').textContent()) ?? '';
  assert.match(live, /tears out that page/, 'the live region reads the redirect');

  // Read-aloud: only the redirect, never the failed reply.
  await page.waitForFunction(() => (window as unknown as { __speech: { spoken: string[] } }).__speech.spoken.some((s) => s.includes('tears out'))); // prettier-ignore
  const spoken = (await spokenOf(page)).join(' ');
  assert.ok(!spoken.includes('FAKE-UNSAFE') && !spoken.includes('rude'), 'never spoken');
  await h.screenshot('retracted');
  await checkLayout(page, 'retracted');

  // Hear again repeats the redirect.
  const before = (await spokenOf(page)).length;
  await page.getByRole('button', { name: 'Hear again' }).click();
  await page.waitForFunction((n) => (window as unknown as { __speech: { spoken: string[] } }).__speech.spoken.length > n, before); // prettier-ignore
  const again = (await spokenOf(page)).slice(before).join(' ');
  assert.match(again, /tears out/);
  assert.ok(!again.includes('FAKE-UNSAFE'));

  // A reload restores only the stored redirect; the story plays on.
  await page.reload();
  await settled(page);
  assert.ok(!(await page.locator('body').innerText()).includes('FAKE-UNSAFE'), 'not stored');
  await story(page)
    .getByText(/tears out that page/)
    .waitFor();
  await page.getByRole('button', { name: 'Look around' }).click();
  await story(page).getByText('Wren: Look around').waitFor();
  await settled(page);
  assert.deepEqual([...new Set(errors)], [], 'no console errors');
}
