// The landing page loads on a 390×844 phone with the fantasy skin, the /api rewrite works, no console errors.
import assert from 'node:assert/strict';
import type { Harness } from './harness.ts';

export default async function smoke(h: Harness): Promise<void> {
  const { page, errors } = await h.openRole('visitor', 'phone', '/');
  await page.getByRole('heading', { name: 'Claude is the Dungeon Master.' }).waitFor();

  const look = await page.evaluate(async () => ({
    // The self-hosted next/font face, not the literal 'Atkinson Hyperlegible' fallback in the stack.
    bodyFontLoaded: await document.fonts.ready.then((fonts) =>
      [...fonts].some((f) => /Atkinson/i.test(f.family) && f.status === 'loaded'),
    ),
    skin: document.documentElement.dataset.skin,
    bg: getComputedStyle(document.body).backgroundColor,
    width: document.documentElement.scrollWidth,
    height: window.innerHeight,
  }));
  assert.equal(look.skin, 'fantasy');
  assert.notEqual(look.bg, 'rgba(0, 0, 0, 0)', 'body background comes from --color-bg');
  assert.ok(look.bodyFontLoaded, 'Atkinson Hyperlegible Next loaded through next/font');
  assert.equal(look.height, 844, '390×844 phone viewport');
  assert.ok(look.width <= 390, `no horizontal scroll (scrollWidth ${look.width})`);

  const health = await page.evaluate(() => fetch('/api/health').then((r) => r.json()));
  assert.deepEqual(health, { ok: true }, '/api/health reaches the API through the rewrite');

  assert.deepEqual(errors, [], 'no console errors');
}
