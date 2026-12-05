import type { KidProfile } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { pinMessage } from './family-panel';
import { nicknameOk } from './kid-fields';
import { KidForm } from './kids/[id]/kid-editor';

const kid: KidProfile = {
  id: 'k1',
  nickname: 'Pip',
  ageGroup: '6-8',
  avatarId: 'telescope',
  strictness: 'standard',
  micEnabled: false,
  realDice: false,
};

describe('/family', () => {
  it('says how many PIN tries are left, and until when it is locked', () => {
    expect(pinMessage(403, { error: 'wrong_pin', triesLeft: 3 })).toBe(
      'That PIN isn’t right. 3 tries left.',
    );
    expect(pinMessage(403, { error: 'wrong_pin', triesLeft: 1 })).toContain('1 try left.');
    expect(pinMessage(429, { error: 'pin_locked', until: '2026-12-05T10:05:00.000Z' })).toMatch(
      /^Too many wrong tries\. The PIN is locked until .+\.$/,
    );
    expect(pinMessage(undefined, null)).toContain('Something went wrong');
  });

  it('takes the API’s nickname rule: letters only, up to 20', () => {
    expect(nicknameOk('Pip')).toBe(true);
    expect(nicknameOk('Anne-Marie O’Neil')).toBe(true);
    expect(nicknameOk('Pip 2')).toBe(false);
    expect(nicknameOk('a'.repeat(21))).toBe(false);
    expect(nicknameOk('pip.com')).toBe(false);
  });

  it('a kid’s mic shows off, with the voice notice not yet open', () => {
    const html = renderToStaticMarkup(<KidForm kid={kid} noticeSeen={false} />);
    expect(html).toMatch(/aria-pressed="false"[^>]*><span>Microphone/);
    expect(html).not.toContain('Before you turn on the mic');
    expect(html).toContain('value="Pip"');
  });
});
