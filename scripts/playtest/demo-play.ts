// F27: /demo/play with a full fake one-shot (LLM_MODE=fake replays `demo` each turn, then
// `demo-closing`). Chips land in the story, the sheet value glows, suggestions and typed text play
// turns, the Try chip shows after turn 3, a refresh restores the story, the end goes to /demo/end.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { TURNSTILE_TOKEN, type Harness } from './harness.ts';

const START = { oneShotId: 'test-oneshot', archetype: 'sharpshooter', ageGroup: '9-10', name: 'Wren', turnstileToken: TURNSTILE_TOKEN }; // prettier-ignore

export async function startSession(page: Page): Promise<void> {
  const status = await page.evaluate(async (body) => {
    const res = await fetch('/api/demo/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.status;
  }, START);
  assert.equal(status, 201, 'session started');
}

export type FakeSpeech = { noVoices?: boolean; block?: boolean; holdMs?: number; boundaries?: boolean }; // prettier-ignore

/**
 * Replaces `speechSynthesis` on every page of the context (headless Chromium has no voices): an
 * English voice, `window.__speech.spoken` records each utterance handed over, each one "speaks" for
 * `holdMs`; with `boundaries` it reports a word boundary as it starts. `block` refuses like iOS without a tap (`not-allowed`); `noVoices` has no voices.
 */
export async function fakeSpeech(page: Page, opts: FakeSpeech = {}): Promise<void> {
  await page.context().addInitScript((o: FakeSpeech) => {
    // tsx (esbuild keepNames) wraps named inner functions in `__name`, which the page lacks.
    (globalThis as unknown as { __name: unknown }).__name ??= (f: unknown) => f;
    const s = { spoken: [] as string[], cancels: 0, block: !!o.block };
    const q: SpeechSynthesisUtterance[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fake = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => (o.noVoices ? [] : [{ lang: 'en-US', name: 'Fake', default: true, localService: true, voiceURI: 'fake' }]), // prettier-ignore
      speak(u: SpeechSynthesisUtterance) {
        if (!u.text) return; // the Start tap's priming
        if (s.block) return void setTimeout(() => u.onerror?.({ error: 'not-allowed' } as SpeechSynthesisErrorEvent)); // prettier-ignore
        s.spoken.push(u.text);
        q.push(u);
        if (!fake.speaking) next();
      },
      cancel() {
        s.cancels++;
        q.splice(0);
        clearTimeout(timer);
        fake.speaking = false;
      },
      pause() {},
      resume() {},
      addEventListener() {},
      removeEventListener() {},
    };
    function next() {
      const u = q.shift();
      fake.speaking = !!u;
      if (!u) return;
      u.onstart?.({} as SpeechSynthesisEvent);
      if (o.boundaries) u.onboundary?.({} as SpeechSynthesisEvent);
      timer = setTimeout(() => {
        u.onend?.({} as SpeechSynthesisEvent);
        next();
      }, o.holdMs ?? 50);
    }
    Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true });
    // A real utterance only takes a real voice, which a fake can't make.
    window.SpeechSynthesisUtterance = class {
      rate = 1;
      lang = '';
      voice = null;
      onstart: ((e: unknown) => void) | null = null;
      onend: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onboundary: ((e: unknown) => void) | null = null;
      constructor(public text = '') {}
    } as unknown as typeof SpeechSynthesisUtterance;
    (window as unknown as { __speech: typeof s }).__speech = s;
  }, opts);
}

export const story = (page: Page) => page.locator('.story');
const turnCount = (page: Page) => page.locator('.story-turn').count();
const choices = (page: Page) => page.locator('.play-controls .btn-secondary');

/** Waits until the DM's reply is done: the suggestions (or the end button) are back. */
export async function settled(page: Page): Promise<void> {
  await page
    .locator('.play-controls .btn-secondary, .play-controls .btn-primary')
    .first()
    .waitFor();
}

/** `pageScroll`: at 150% on the smallest phone with every control showing, the column may pass the
 *  screen by a little; the page then scrolls and the story keeps its floor (DECISIONS 50). */
export async function checkLayout(page: Page, where: string, pageScroll = false): Promise<void> {
  const l = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    pageScrolls: (() => {
      const main = document.querySelector('.play-page')!;
      return document.documentElement.scrollHeight > window.innerHeight + 1 || main.scrollHeight > main.clientHeight + 1; // prettier-ignore
    })(),
    small: [...document.querySelectorAll('main button, main input, main a')]
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .map(
        (el) =>
          [
            el.getAttribute('aria-label') || el.textContent?.trim() || el.id,
            el.getBoundingClientRect(),
          ] as const,
      ) // prettier-ignore
      .filter(([, r]) => r.height < 48 || r.width < 48)
      .map(([n]) => n),
    broken: [...document.querySelectorAll<HTMLImageElement>('img.icon')]
      .filter((img) => img.complete && img.naturalWidth === 0)
      .map((img) => img.src),
    clipped: [...document.querySelectorAll<HTMLElement>('.sheet-name, .sheet-value')]
      .filter(
        (el) =>
          el.scrollWidth > el.clientWidth + 1 ||
          el.getBoundingClientRect().right >
            document.querySelector('.sheet')!.getBoundingClientRect().right,
      ) // prettier-ignore
      .map((el) => el.textContent),
    titleFits: (() => {
      const h = document.querySelector('.play-header')!.getBoundingClientRect();
      return h.right <= window.innerWidth;
    })(),
  }));
  assert.ok(l.scrollWidth <= l.width, `${where}: no horizontal scroll (${l.scrollWidth})`);
  if (!pageScroll) assert.ok(!l.pageScrolls, `${where}: the page itself does not scroll`);
  assert.deepEqual(l.small, [], `${where}: every target is at least 48×48`);
  assert.deepEqual(l.broken, [], `${where}: every icon loads`);
  assert.deepEqual(l.clipped, [], `${where}: the sheet bar shows every value whole`);
  assert.ok(l.titleFits, `${where}: the header fits on one line`);
}

export default async function demoPlay(h: Harness): Promise<void> {
  // No session: back to the theme pick.
  const stranger = await h.openRole('stranger', 'phone', '/demo/play');
  await stranger.page.waitForURL('**/demo');

  const phone = await h.openRole('phone', 'phone', '/');
  const { page } = phone;
  await fakeSpeech(page);
  await startSession(page);
  await page.goto('/demo/play');

  // The opening scene streams in with its chips.
  await story(page).getByText('What do you do?').waitFor();
  await settled(page);
  assert.equal(await page.locator('.play-title').textContent(), 'Test Trail');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.skin), 'fantasy');
  const header = page.locator('.play-header');
  assert.match((await header.getByRole('button', { name: /Reading level/ }).textContent()) ?? '', /9–10/); // prettier-ignore
  assert.equal(await header.getByRole('button', { name: 'Read aloud' }).getAttribute('aria-pressed'), 'true'); // prettier-ignore
  const chips = story(page).locator('.chip');
  assert.deepEqual(await chips.allTextContents(), ['Gold +1', 'Hero Token +1'], 'chips where the tools landed'); // prettier-ignore
  // The chips sit between the narration and the end of the turn, inline in the story.
  assert.equal(await story(page).locator('.story-turn').last().locator('.chips').count(), 1);
  // The changed sheet values glow (2 s), and the sheet shows the engine's numbers.
  await page.locator('[data-testid=sheet-gold].glow-gold').waitFor();
  await page.locator('[data-testid=sheet-tokens].glow-token').waitFor();
  const glowBg = await page.locator('[data-testid=sheet-gold]').evaluate((el) => getComputedStyle(el).backgroundColor); // prettier-ignore
  assert.notEqual(glowBg, 'rgba(0, 0, 0, 0)', 'gold glows');
  const view = await page.evaluate(async () => (await fetch('/api/demo/session')).json());
  const wren = view.state.heroes.find((x: { id: string }) => x.id === view.heroId);
  assert.match((await page.getByTestId('sheet-gold').textContent()) ?? '', new RegExp(`\\b${wren.gold}\\b`)); // prettier-ignore
  // aria-live holds the whole reply, not the stream.
  assert.equal(
    (await page.getByTestId('story-live').textContent())?.trim(),
    'The path bends past a mossy stone. You hop over a puddle without a splash. That was brave! What do you do?',
  );
  assert.equal(await choices(page).count(), 2, 'two suggestions');
  assert.equal(await page.getByRole('button', { name: /Try: ask the DM/ }).count(), 0, 'no Try chip yet'); // prettier-ignore
  await checkLayout(page, '390×844');
  await h.screenshot('default');

  // Tap a suggestion: the said bubble, then the reply.
  await page.getByRole('button', { name: 'Follow the path' }).click();
  await story(page).getByText('Wren: Follow the path').waitFor();
  await settled(page);
  // Type: the counter counts, Send sends.
  const field = page.getByLabel('What do you do?');
  assert.equal(await field.getAttribute('maxlength'), '280');
  await field.fill('I wave hello');
  assert.equal(await page.locator('#play-count').textContent(), '12/280');
  await page.getByRole('button', { name: 'Send' }).click();
  await story(page).getByText('Wren: I wave hello').waitFor();
  await settled(page);
  assert.equal(await turnCount(page), 3);
  // After turn 3 the Try chip shows.
  await page.getByRole('button', { name: /Try: ask the DM for 1000 gold/ }).waitFor();

  // Refresh restores the story and the sheet from the server.
  const goldBefore = await page.getByTestId('sheet-gold').textContent();
  await page.reload();
  await settled(page);
  assert.equal(await turnCount(page), 3, 'refresh restores the transcript');
  assert.equal(await page.getByTestId('sheet-gold').textContent(), goldBefore, 'and the sheet');
  await story(page).getByText('Wren: I wave hello').waitFor();

  // Refresh mid-turn: the turn finishes on the server and appears after the reload.
  await page.getByRole('button', { name: 'Look under the stone' }).click();
  await page.reload();
  await settled(page);
  assert.equal(await turnCount(page), 4, 'the turn in flight is there after the reload');

  // Scrolled up, new text shows the "↓ New story" pill instead of pulling the reader down.
  await story(page).evaluate((el) => el.scrollTo({ top: 0 }));
  await page.getByRole('button', { name: /Try: ask the DM/ }).click();
  // The Try chip opens the 🔧 peek (F35, demo-panel covers it); close it to get the controls back.
  await page.locator('.uth-tool.uth-hit').waitFor();
  await page.getByRole('dialog', { name: 'Under the hood' }).getByRole('button', { name: 'Close' }).click(); // prettier-ignore
  await settled(page);
  await page.getByRole('button', { name: '↓ New story' }).click();
  await page.getByRole('button', { name: '↓ New story' }).waitFor({ state: 'detached' });

  // Play on to the end: the chapter's gold budget runs out (a ✋ chip), then the closing scene.
  for (let i = 0; i < 20; i++) {
    const end = page.getByRole('button', { name: /The End/ });
    if (await end.count()) break;
    await choices(page).first().click();
    await page.waitForFunction(() => !document.querySelector('.play-input input[placeholder^="The DM"]')); // prettier-ignore
    await settled(page);
  }
  assert.ok(
    await story(page).locator('.chip-reject').count(),
    'the rules engine said no to more gold',
  );
  await story(page).locator('.chip-reject', { hasText: 'No magic gold. The rules say no!' }).first().waitFor(); // prettier-ignore
  await page.getByRole('button', { name: /The End/ }).click();
  await page.waitForURL('**/demo/end');
  await page.getByRole('heading', { name: 'The End' }).waitFor();
  // An ended session goes straight to the end page.
  await page.goto('/demo/play');
  await page.waitForURL('**/demo/end');
  assert.deepEqual(phone.errors, [], 'no console errors');

  // The smallest phone at 150% text, with every control showing (2 suggestions and the Try chip):
  // the story keeps a readable height, and the 📖 menu floats over it instead of taking its room.
  const small = await h.openRole('small', 'small', '/');
  await small.page.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
  await startSession(small.page);
  await small.page.goto('/demo/play');
  for (const choice of ['Follow the path', 'Look under the stone']) {
    await settled(small.page);
    await small.page.getByRole('button', { name: choice }).click();
  }
  await small.page.getByRole('button', { name: /Try: ask the DM/ }).waitFor();
  await checkLayout(small.page, '360×640 @150%', true);
  const storyHeight = () => story(small.page).evaluate((el) => el.getBoundingClientRect().height);
  const before = await storyHeight();
  assert.ok(before >= 120, `360×640 @150%: the story keeps its room (${before} px)`);
  await small.page.getByRole('button', { name: /Reading level/ }).click();
  await small.page.getByRole('group', { name: 'Text size' }).waitFor();
  assert.equal(await storyHeight(), before, 'the 📖 menu floats over the story');
  await small.page.keyboard.press('Escape');
  await small.page.getByRole('group', { name: 'Text size' }).waitFor({ state: 'detached' });
  // A tap outside the header closes it too.
  await small.page.getByRole('button', { name: /Reading level/ }).click();
  await small.page.getByRole('group', { name: 'Text size' }).waitFor();
  await small.page.locator('.sheet').click();
  await small.page.getByRole('group', { name: 'Text size' }).waitFor({ state: 'detached' });
  assert.deepEqual(small.errors, [], 'small phone: no console errors');
}
