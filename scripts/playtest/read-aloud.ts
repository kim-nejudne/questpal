// F29: read-aloud on /demo/play, with a fake `speechSynthesis` (real audio is a Kim check). The
// toggle defaults to on and persists across a reload; only finished replies are spoken, a send
// stops the current one, mute stops at once, 🔁 Hear again repeats the newest reply, a blocked
// browser shows "Tap to hear the DM", and with no voices the toggle and Hear again are hidden.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { checkLayout, fakeSpeech, settled, startSession, story } from './demo-play.ts';
import type { Harness } from './harness.ts';

const REPLY = 'The path bends past a mossy stone. You hop over a puddle without a splash. That was brave! What do you do?'; // prettier-ignore
const SENTENCES = ['The path bends past a mossy stone.', 'You hop over a puddle without a splash.', 'That was brave!', 'What do you do?']; // prettier-ignore

type Speech = { spoken: string[]; cancels: number; block: boolean };
const speech = (page: Page) => page.evaluate(() => (window as unknown as { __speech: Speech }).__speech); // prettier-ignore
const toggle = (page: Page) => page.locator('.play-header').getByRole('button', { name: 'Read aloud' }); // prettier-ignore
const hearAgain = (page: Page) => story(page).getByRole('button', { name: 'Hear again' });

export default async function readAloud(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/');
  const { page } = phone;
  await fakeSpeech(page, { holdMs: 400 });
  await startSession(page);
  await page.goto('/demo/play');

  // Defaults to on; the opening is spoken once it is done, a sentence at a time, with waves.
  await settled(page);
  assert.equal(await toggle(page).getAttribute('aria-pressed'), 'true', 'read-aloud on by default');
  await page.locator('.play-header .waves').waitFor();
  // Whole sentences of the whole reply: nothing was handed over mid-stream.
  assert.deepEqual((await speech(page)).spoken, SENTENCES, 'the finished opening reply is read');
  await page.locator('.play-header .waves').waitFor({ state: 'detached' });
  await checkLayout(page, '390×844');
  await h.screenshot('default');

  // Hear again repeats the newest reply; a send stops it.
  await hearAgain(page).click();
  await page.locator('.play-header .waves').waitFor();
  assert.deepEqual((await speech(page)).spoken, [...SENTENCES, ...SENTENCES]);
  const cancels = (await speech(page)).cancels;
  await page.getByRole('button', { name: 'Follow the path' }).click();
  await page.locator('.play-header .waves').waitFor({ state: 'detached' });
  assert.ok((await speech(page)).cancels > cancels, 'sending stops speech');
  assert.equal(await hearAgain(page).count(), 0, 'no Hear again while the DM is writing');
  await settled(page);
  assert.equal((await speech(page)).spoken.length, SENTENCES.length * 3, 'the new reply is read');

  // Mute stops at once and persists across a reload; muted replies stay quiet.
  await toggle(page).click();
  assert.equal(await toggle(page).getAttribute('aria-pressed'), 'false');
  await page.locator('.play-header .waves').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => localStorage.getItem('questpal:read-aloud')), '0');
  await page.reload();
  await settled(page);
  assert.equal(await toggle(page).getAttribute('aria-pressed'), 'false', 'mute survives a reload');
  assert.deepEqual((await speech(page)).spoken, [], 'a restored story is not read');
  const turns = await page.locator('.story-turn').count();
  await page.getByRole('button', { name: 'Follow the path' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.story-turn').length > n, turns);
  await settled(page);
  assert.deepEqual((await speech(page)).spoken, [], 'muted: nothing read');
  await toggle(page).click();
  await page.reload();
  await settled(page);
  assert.equal(await toggle(page).getAttribute('aria-pressed'), 'true', 'on survives a reload');
  assert.deepEqual(phone.errors, [], 'no console errors');

  // Autoplay blocked (iOS without a tap): 🔇 and the hint; tapping it reads the newest reply.
  const ios = await h.openRole('blocked', 'phone', '/');
  await fakeSpeech(ios.page, { block: true });
  await startSession(ios.page);
  await ios.page.goto('/demo/play');
  await settled(ios.page);
  const hint = ios.page.getByRole('button', { name: 'Tap to hear the DM' });
  await hint.waitFor();
  assert.equal(await toggle(ios.page).getAttribute('aria-pressed'), 'false', '🔇 while blocked');
  await checkLayout(ios.page, 'blocked hint');
  await h.screenshot('blocked');
  await ios.page.evaluate(() => ((window as unknown as { __speech: Speech }).__speech.block = false)); // prettier-ignore
  await hint.focus();
  await ios.page.keyboard.press('Enter');
  await hint.waitFor({ state: 'detached' });
  await ios.page.waitForFunction(() => document.activeElement?.classList.contains('play-read'));
  assert.equal(await toggle(ios.page).getAttribute('aria-pressed'), 'true');
  assert.deepEqual((await speech(ios.page)).spoken, SENTENCES, 'the tap reads the newest reply');

  // No voices: the demo is text only.
  const quiet = await h.openRole('quiet', 'small', '/');
  await fakeSpeech(quiet.page, { noVoices: true });
  await startSession(quiet.page);
  await quiet.page.goto('/demo/play');
  await settled(quiet.page);
  await story(quiet.page).getByText(REPLY.slice(0, 20)).waitFor();
  assert.equal(await toggle(quiet.page).count(), 0, 'no toggle without voices');
  assert.equal(await hearAgain(quiet.page).count(), 0, 'no Hear again without voices');
  assert.deepEqual([...ios.errors, ...quiet.errors], [], 'no console errors');
}
