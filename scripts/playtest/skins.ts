// F51: /demo/play in every skin on a 390×844 phone. One fake session (the fantasy test one-shot); the
// session view's theme is rewritten per skin, since the playtest has one approved demo one-shot only.
// Checks the skin, its display face, the skin's portrait and demo-play's layout checks (no horizontal
// scroll, 48 px targets, icons, sheet bar, header); sci-fi again at 150% text.
// Screenshots `.playtest/skins/phone-<skin>.png`.
import assert from 'node:assert/strict';
import type { Harness } from './harness.ts';
import { checkLayout, fakeSpeech, settled, startSession } from './demo-play.ts';

const SKINS = [
  { skin: 'fantasy', face: /Fraunces/i, portrait: /\/icons\/bow\.svg$/ },
  { skin: 'pirates', face: /Pirata/i, portrait: /\/icons\/bow\.svg$/ },
  { skin: 'scifi', face: /Oxanium/i, portrait: /\/icons\/scifi-sharpshooter\.svg$/ },
] as const;

export default async function skins(h: Harness): Promise<void> {
  const { page, errors } = await h.openRole('phone', 'phone', '/');
  await fakeSpeech(page);
  await startSession(page); // a sharpshooter
  // The opening turn plays once, under the real (fantasy) theme.
  await page.goto('/demo/play');
  await settled(page);

  for (const { skin, face, portrait } of SKINS) {
    await page.unrouteAll();
    await page.route('**/api/demo/session', async (route) => {
      const res = await route.fetch();
      const view = await res.json();
      view.state.campaign.meta.themeId = skin;
      await route.fulfill({ response: res, json: view });
    });
    await page.goto('/demo/play');
    await settled(page);
    await page.waitForFunction((s) => document.documentElement.dataset.skin === s, skin as string);
    await page.evaluate(() => document.fonts.ready);
    const look = await page.evaluate(() => ({
      faces: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family),
      display: getComputedStyle(document.querySelector('.play-title')!).fontFamily,
      portrait: document.querySelector<HTMLImageElement>('.sheet .portrait img')?.src ?? '',
    }));
    assert.ok(
      look.faces.some((f) => face.test(f)),
      `${skin}: display face loaded (${look.faces})`,
    );
    assert.match(look.display, face, `${skin}: the title uses the skin's display face`);
    assert.match(look.portrait, portrait, `${skin}: the skin's portrait`);
    await checkLayout(page, skin);
    await h.screenshot(skin);
  }
  // Oxanium is the widest display face: at 150% text the sci-fi header and sheet bar still fit.
  await page.evaluate(() => localStorage.setItem('questpal:text-scale', '1.5'));
  await page.reload();
  await settled(page);
  await checkLayout(page, 'scifi 150%', true);
  await h.screenshot('scifi-150');
  assert.deepEqual(errors, [], 'no console errors');
}
