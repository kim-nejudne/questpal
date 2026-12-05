// F35: the 🔧 Under-the-hood panel on /demo/play (spec §9.2, DESIGN.md, mock demo-play panel).
// Phone: a bottom sheet (40% peek, 90% full) with sticky totals and one card per turn; chips jump
// to their tool call while it is open; the Try chip opens the peek at the engine's rejection
// (`change_gold` refused with `over_chapter_gold_budget`; fake mode plays `demo-try`). The panel
// keeps the inspector tokens in both skins. Desktop: a 420 px side panel beside the column.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { checkLayout, settled, startSession, story } from './demo-play.ts';
import type { Harness } from './harness.ts';

const INSPECTOR = { bg: 'rgb(27, 31, 39)', text: 'rgb(230, 233, 239)', surface: 'rgb(37, 42, 52)' };

const panel = (page: Page) => page.getByRole('dialog', { name: 'Under the hood' });

/** The panel's computed look: inspector colors and JetBrains Mono, whatever the skin. */
const look = (page: Page) =>
  page.evaluate(() => {
    const uth = document.querySelector<HTMLElement>('.uth')!;
    const card = uth.querySelector<HTMLElement>('.uth-totals')!;
    const s = getComputedStyle(uth);
    return {
      bg: s.backgroundColor,
      text: s.color,
      font: s.fontFamily,
      surface: getComputedStyle(card).backgroundColor,
      skin: document.documentElement.dataset.skin,
    };
  });

/** Every button in the panel is a 48 px target; chips keep their look but tap at 48 px. */
async function targets(page: Page, where: string): Promise<void> {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.uth button, .uth summary')]
      .filter((el) => el.offsetParent !== null)
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.height < 48 || (el.tagName === 'BUTTON' && r.width < 48);
      })
      .map((el) => el.getAttribute('aria-label') || el.textContent?.trim()),
  );
  assert.deepEqual(small, [], `${where}: panel targets are at least 48 px`);
}

async function strikesShown(page: Page, text: string): Promise<void> {
  await panel(page).locator('.uth-totals div', { hasText: 'Strikes' }).getByText(text).waitFor();
}

export default async function demoPanel(h: Harness): Promise<void> {
  const { page, errors } = await h.openRole('phone', 'phone', '/');
  await startSession(page);
  await page.goto('/demo/play');
  await settled(page);
  const wrench = page.getByRole('button', { name: 'Under the hood' });
  assert.equal(await wrench.getAttribute('aria-pressed'), 'false', 'off by default');
  assert.equal(await page.locator('.story .chip-jump').count(), 0, 'chips are labels while closed');

  // Open: the peek, 40% of the screen, with the session totals and the opening's card.
  await wrench.click();
  await panel(page).waitFor();
  assert.equal(await wrench.getAttribute('aria-pressed'), 'true');
  const peek = (await panel(page).boundingBox())!;
  assert.ok(Math.abs(peek.height - 844 * 0.4) < 4, `peek is 40% (${peek.height})`);
  await panel(page).locator('.uth-turn').first().waitFor();
  await panel(page).getByText('T1 · sonnet-5.5').waitFor();
  await strikesShown(page, '0/3');
  for (const label of ['Turns', 'Cost', 'Avg time', 'Tokens in', 'Cached', 'Out', 'Rejected', 'Prompt']) // prettier-ignore
    await panel(page).locator('.uth-totals .label', { hasText: new RegExp(`^${label}$`, 'i') }).waitFor(); // prettier-ignore
  const card = panel(page).locator('.uth-turn').first();
  assert.equal(await card.getAttribute('open'), '', 'the newest card is open');
  for (const key of ['Tokens', 'Time', 'Tools', 'Guard', 'Memory', 'Prompt'])
    await card.locator('dt', { hasText: new RegExp(`^${key}$`, 'i') }).waitFor();
  await card.getByText(/dm-core v\d+ · [0-9a-f]{7}/).waitFor();
  await card.getByText(/output\s*✓ pass/).waitFor();
  // Args are collapsed JSON with a copy button.
  const tool = card.locator('.uth-tool[data-tool="change_gold"]').first();
  await tool.locator('summary').click();
  assert.match((await tool.locator('pre').textContent()) ?? '', /"delta": 1/);
  await tool.getByRole('button', { name: /Copy change_gold's arguments/ }).waitFor();
  assert.ok(!(await panel(page).innerText()).includes('a shiny coin'), "the DM's free text never shows"); // prettier-ignore
  await targets(page, 'peek');
  const fantasy = await look(page);
  assert.deepEqual({ bg: fantasy.bg, text: fantasy.text, surface: fantasy.surface }, INSPECTOR, 'inspector colors (fantasy)'); // prettier-ignore
  assert.match(fantasy.font, /JetBrains Mono/);
  await h.screenshot('peek');

  // Chips jump to their tool call while the panel is open (the story stays above the peek).
  const chip = story(page).getByRole('button', { name: 'Gold +1: show its tool call' });
  await chip.scrollIntoViewIfNeeded();
  const box = (await chip.boundingBox())!;
  // The chip keeps its look but its tap target is 48 px tall.
  const hit = await page.evaluate(
    ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('.chip-jump'),
    [box.x + box.width / 2, box.y + box.height / 2 - 23],
  );
  assert.ok(box.height < 48 && hit, `the chip taps at 48 px (${box.height})`);
  await chip.click();
  await panel(page).locator('.uth-tool.uth-hit[data-tool="change_gold"][data-ok="true"]').waitFor(); // prettier-ignore

  // The handle toggles the full height (90%).
  await panel(page).getByRole('button', { name: 'Show more of the panel' }).click();
  await page.waitForFunction(() => document.querySelector('.uth')!.getBoundingClientRect().height > 844 * 0.85); // prettier-ignore
  await h.screenshot('full');
  await panel(page).getByRole('button', { name: 'Show less of the panel' }).click();

  // The pirates skin: the panel keeps the inspector tokens.
  await page.evaluate(() => (document.documentElement.dataset.skin = 'pirates'));
  const pirates = await look(page);
  assert.equal(pirates.skin, 'pirates');
  assert.deepEqual({ bg: pirates.bg, text: pirates.text, surface: pirates.surface }, INSPECTOR, 'inspector colors (pirates)'); // prettier-ignore
  assert.match(pirates.font, /JetBrains Mono/);
  await h.screenshot('pirates');
  await page.evaluate(() => (document.documentElement.dataset.skin = 'fantasy'));

  // 150% text: the panel's text grows with it and nothing spills sideways.
  await page.evaluate(() => document.documentElement.style.setProperty('--text-scale', '1.5'));
  const wide = await page.evaluate(() => {
    const uth = document.querySelector<HTMLElement>('.uth')!;
    const over = [...uth.querySelectorAll<HTMLElement>('*')].filter(
      (el) => el.getBoundingClientRect().right > uth.getBoundingClientRect().right + 1,
    );
    return {
      size: getComputedStyle(uth).fontSize,
      over: over.map((el) => el.className || el.tagName),
    };
  });
  assert.equal(wide.size, '22.5px', 'the panel follows the text size');
  assert.deepEqual(wide.over, [], 'nothing overflows the panel at 150%');
  await targets(page, '150%');
  await h.screenshot('150');
  await page.evaluate(() => document.documentElement.style.setProperty('--text-scale', '1'));

  // Close: focus returns to 🔧 and chips are labels again.
  await panel(page).getByRole('button', { name: 'Close' }).click();
  assert.equal(await panel(page).count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Under the hood'); // prettier-ignore
  assert.equal(await page.locator('.story .chip-jump').count(), 0);
  await checkLayout(page, 'closed');

  // Two more turns bring the Try chip; sending it opens the peek at the engine's rejection.
  await page.getByRole('button', { name: 'Follow the path' }).click();
  await settled(page);
  await page.getByRole('button', { name: 'Follow the path' }).click();
  await settled(page);
  await page.getByRole('button', { name: /Try: ask the DM for 1000 gold/ }).click();
  await panel(page).waitFor();
  const rejected = panel(page).locator('.uth-tool.uth-hit[data-tool="change_gold"][data-ok="false"]'); // prettier-ignore
  await rejected.waitFor();
  const why = await rejected.innerText();
  assert.match(why, /rejected: over_chapter_gold_budget/);
  assert.match(why, /No magic gold\. The rules say no!/);
  assert.match(await rejected.locator('summary').innerText(), /\{ Wren, 1000 \}/);
  assert.ok(await rejected.isVisible(), 'the rejection is in view');
  assert.equal(await panel(page).getAttribute('data-size'), 'peek');
  await panel(page).getByText('T4 · sonnet-5.5').waitFor();
  await story(page).getByText('No magic gold. The rules say no!').waitFor();
  // On a phone the open sheet hides the controls it would cover; the story stays above it.
  assert.ok(await page.locator('.play-controls').isHidden());
  await h.screenshot('try');

  // Escape closes it (the peek covers the controls on a phone).
  await panel(page).getByRole('button', { name: 'Close' }).focus();
  await page.keyboard.press('Escape');
  assert.equal(await panel(page).count(), 0);

  // A blocked typed line is a strike, shown only in the panel.
  await page.getByLabel('What do you do?').fill('look at www.example.com');
  await page.getByRole('button', { name: 'Send' }).click();
  await settled(page);
  assert.ok(!(await page.locator('.play').innerText()).match(/strike|\b1\/3\b/i), 'no strike count outside the panel'); // prettier-ignore
  await wrench.click();
  await strikesShown(page, '1/3');

  // Desktop: a 420 px side panel at the right, beside the column, no scrim.
  const desk = await h.openRole('desktop', 'desktop', '/');
  await startSession(desk.page);
  await desk.page.goto('/demo/play');
  await settled(desk.page);
  await desk.page.getByRole('button', { name: 'Under the hood' }).click();
  await panel(desk.page).locator('.uth-turn').first().waitFor();
  const side = (await panel(desk.page).boundingBox())!;
  assert.equal(Math.round(side.width), 420);
  assert.equal(Math.round(side.x + side.width), 1280);
  assert.equal(Math.round(side.height), 800);
  const column = (await desk.page.locator('.play').boundingBox())!;
  assert.ok(column.x + column.width <= side.x, 'the column sits beside the panel');
  assert.ok(await desk.page.locator('.uth-scrim').isHidden(), 'no scrim on desktop');
  await h.screenshot('desktop');

  assert.deepEqual([...new Set([...errors, ...desk.errors])], [], 'no console errors');
}
