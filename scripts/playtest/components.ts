// F24: /dev/components in both skins at 390×844, no horizontal scroll at 100% or 150% text,
// Pirata One fetched only under the pirates skin, the text size kept per device. Screenshots both skins.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { Harness } from './harness.ts';

const look = (page: Page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    const faces = [...document.fonts];
    return {
      skin: document.documentElement.dataset.skin,
      scale: getComputedStyle(document.documentElement).getPropertyValue('--text-scale').trim(),
      scrollWidth: document.documentElement.scrollWidth,
      pirata: faces.filter((f) => /Pirata/i.test(f.family)).map((f) => f.status),
      fraunces: faces.filter((f) => /Fraunces/i.test(f.family)).map((f) => f.status),
      brokenIcons: [...document.querySelectorAll<HTMLImageElement>('img.icon')]
        .filter((img) => !img.complete || img.naturalWidth === 0)
        .map((img) => img.src),
      iconButtonsWithoutLabel: [...document.querySelectorAll('button.btn-icon')].filter(
        (b) => !b.getAttribute('aria-label'),
      ).length,
      overflowingIconButtons: [...document.querySelectorAll('button.btn-icon')].filter(
        (b) => b.scrollHeight > b.clientHeight + 4 || b.scrollWidth > b.clientWidth + 4,
      ).length,
      smallTargets: [...document.querySelectorAll('button')]
        .map((b) => b.getBoundingClientRect())
        .filter((r) => r.width < 48 || r.height < 48).length,
    };
  });

export default async function components(h: Harness): Promise<void> {
  const { page, errors } = await h.openRole('dev', 'phone', '/dev/components');
  await page.getByRole('heading', { name: 'Components' }).waitFor();
  await page.waitForLoadState('networkidle');

  const fantasy = await look(page);
  assert.equal(fantasy.skin, 'fantasy');
  assert.ok(fantasy.scrollWidth <= 390, `fantasy: no horizontal scroll (${fantasy.scrollWidth})`);
  assert.ok(fantasy.fraunces.includes('loaded'), 'Fraunces loaded for the fantasy heading');
  assert.ok(
    !fantasy.pirata.includes('loaded'),
    `Pirata One not loaded under fantasy (${fantasy.pirata})`,
  );
  assert.deepEqual(fantasy.brokenIcons, [], 'every icon SVG loads');
  assert.equal(fantasy.iconButtonsWithoutLabel, 0, 'icon buttons carry aria-label');
  assert.equal(fantasy.smallTargets, 0, 'every button is at least 48×48');
  await h.screenshot('fantasy');

  await page.getByRole('button', { name: 'Pirates' }).click();
  await page.waitForFunction(() =>
    [...document.fonts].some((f) => /Pirata/i.test(f.family) && f.status === 'loaded'),
  );
  const pirates = await look(page);
  assert.equal(pirates.skin, 'pirates');
  assert.ok(pirates.scrollWidth <= 390, `pirates: no horizontal scroll (${pirates.scrollWidth})`);
  await h.screenshot('pirates');

  await page.getByRole('button', { name: '150%' }).click();
  const big = await look(page);
  assert.equal(big.scale, '1.5');
  assert.ok(big.scrollWidth <= 390, `150%: no horizontal scroll (${big.scrollWidth})`);
  assert.equal(big.overflowingIconButtons, 0, '150%: icon and caption fit the 48 px icon buttons');
  await h.screenshot('pirates-150');

  // Kept per device: a reload starts at 150% (the head script) with the 150% button pressed.
  await page.reload();
  await page.getByRole('heading', { name: 'Components' }).waitFor();
  assert.equal((await look(page)).scale, '1.5');
  assert.equal(
    await page.getByRole('button', { name: '150%' }).getAttribute('aria-pressed'),
    'true',
  );
  await page.getByRole('button', { name: '100%' }).click();
  assert.equal((await look(page)).scale, '1');

  assert.deepEqual(errors, [], 'no console errors');
}
