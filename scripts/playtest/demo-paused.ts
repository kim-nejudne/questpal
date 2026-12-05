// F38: /demo/paused at 390×844 and on desktop. When the demo returns is route-mocked per answer of
// GET /api/demo/status (turns-sse.test.ts covers the API's answers); the replay is the committed
// public/replays/demo.json, read-only in the solo layout, with its 🔧 traces.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

type Frame = { turnId?: string; narration?: string; said?: string; chip?: { tool?: string } };
const file = JSON.parse(readFileSync('apps/web/public/replays/demo.json', 'utf8')) as { frames: Frame[]; trace: { turns: unknown[] } }; // prettier-ignore
const turnIds = [...new Set(file.frames.filter((f) => !('choices' in f)).map((f) => f.turnId))];

const status = (page: Page, json: unknown) =>
  page.route('**/api/demo/status', (r) => r.fulfill({ json }));

async function layout(page: Page, what: string, width: number): Promise<void> {
  const l = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    smallTargets: [...document.querySelectorAll<HTMLElement>('main a, main button:not(.chip-jump)')]
      .filter((el) => el.offsetParent !== null)
      .map(
        (el) =>
          [
            el.textContent?.trim() || el.getAttribute('aria-label'),
            el.getBoundingClientRect(),
          ] as const,
      ) // prettier-ignore
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([name]) => name),
  }));
  assert.ok(l.scrollWidth <= width, `${what}: no horizontal scroll (${l.scrollWidth})`);
  assert.deepEqual(l.smallTargets, [], `${what}: every target is at least 48×48`);
}

export default async function demoPaused(h: Harness): Promise<void> {
  const phone = await h.openRole('phone', 'phone', '/demo/paused');
  const page = phone.page;
  const when = page.locator('.paused-when');

  // When it returns, from the cap that was hit.
  await page.getByRole('heading', { name: 'The dragon is napping' }).waitFor();
  for (const [returns, words] of [
    ['tomorrow', 'It will be back tomorrow!'],
    ['next_month', 'It will be back next month!'],
    ['soon', 'It will be back soon!'],
  ]) {
    await status(page, { open: false, returns });
    await page.reload();
    await when.filter({ hasText: `The demo is resting. ${words}` }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Play the demo' }).count(), 0);
  }
  await status(page, { open: true });
  await page.reload();
  await when.filter({ hasText: 'Good news: the demo is awake again!' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Play the demo' }).getAttribute('href'), '/demo'); // prettier-ignore
  await page.route('**/api/demo/status', (r) => r.fulfill({ status: 502, body: '' }));
  await page.reload();
  await when.filter({ hasText: 'It will be back soon!' }).waitFor();

  // The recorded replay, read-only: its turns, the player's lines, chips, and no controls. What to
  // expect comes from the committed file, which Kim replaces with a real export (A10).
  const story = page.locator('.story');
  await story.getByText(file.frames.find((f) => f.narration)!.narration!.slice(0, 30), { exact: false }).waitFor(); // prettier-ignore
  assert.equal(await page.locator('.story-turn').count(), turnIds.length);
  const said = file.frames.find((f) => f.said)?.said;
  if (said) await story.getByText(said).waitFor();
  assert.equal(await story.locator('.chip').count(), file.frames.filter((f) => f.chip).length);
  assert.equal(await page.locator('input, textarea, .play-controls, .play-input').count(), 0);
  assert.equal(await story.evaluate((el) => el.scrollTop), 0, 'the replay starts at its top');
  for (const name of ['Back to QuestPal', 'GitHub', '/lab', 'Campaign Workshop'])
    await page.getByRole('link', { name, exact: true }).waitFor();
  await layout(page, '/demo/paused', 390);
  await h.screenshot('paused');

  // 🔧: the recorded traces, and a chip that jumps to its tool call.
  const wrench = page.getByRole('button', { name: 'Under the hood' });
  assert.equal(await wrench.getAttribute('aria-pressed'), 'false');
  assert.equal(await story.locator('.chip-jump').count(), 0, 'chips are plain until the panel opens'); // prettier-ignore
  await wrench.click();
  const panel = page.getByRole('dialog', { name: 'Under the hood' });
  await panel.locator('.uth-turn').first().waitFor();
  assert.equal(await panel.locator('.uth-turn').count(), file.trace.turns.length);
  assert.equal(await wrench.getAttribute('aria-pressed'), 'true');
  const tool = file.frames.find((f) => f.chip?.tool)!.chip!.tool!;
  await story.locator('.chip-jump').first().click();
  await panel.locator(`.uth-tool.uth-hit[data-tool="${tool}"]`).waitFor();
  await h.screenshot('panel');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Under the hood'); // prettier-ignore

  // Desktop: the panel is the 420 px side panel beside the column.
  const desk = await h.openRole('desktop', 'desktop', '/demo/paused');
  await desk.page.getByRole('button', { name: 'Under the hood' }).click();
  await desk.page.locator('.uth-turn').first().waitFor();
  const box = (await desk.page.locator('.uth').boundingBox())!;
  assert.equal(Math.round(box.width), 420);
  assert.equal(Math.round(box.x + box.width), 1280);
  await layout(desk.page, '/demo/paused desktop', 1280);
  await h.screenshot('desktop');

  // Expected: the mocked 502 only.
  const unexpected = [...phone.errors, ...desk.errors].filter((e) => !/status of 502/.test(e));
  assert.deepEqual(unexpected, [], 'no other console errors');
}
