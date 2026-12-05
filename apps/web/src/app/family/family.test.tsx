import type { KidProfile, PlaythroughTranscript } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DeleteButton } from './delete-button';
import { pinMessage } from './family-panel';
import { TranscriptBody } from './transcripts/transcripts-panel';
import { nicknameOk } from './kid-fields';
import { sectionLabel } from './generate/approval-panel';
import { EndingCard, endingText, Phases } from './generate/generate-panel';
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

describe('/family/generate', () => {
  it('names each phase with an icon and a word, never color alone', () => {
    const html = renderToStaticMarkup(
      <Phases
        phases={[
          { phase: 'outline', state: 'done' },
          { phase: 'world', state: 'active' },
          { phase: 'chapters', state: 'active' },
          { phase: 'rules', state: 'waiting' },
          { phase: 'safety', state: 'stopped' },
        ]}
      />,
    );
    for (const text of ['Outline', 'World', 'Chapters', 'Rules check', 'Safety review'])
      expect(html).toContain(text);
    for (const text of ['Done', 'Working…', 'Waiting', 'Stopped']) expect(html).toContain(text);
    expect(html.match(/<svg|<img/g)?.length).toBe(5);
  });

  it('says how a run ended; a duplicate names the existing campaign and links the library', () => {
    expect(endingText({ status: 'failed', budget: true })).toContain('budget');
    expect(endingText({ status: 'failed', budget: false })).toContain('nothing was added');
    expect(endingText({ status: 'paused' })).toContain('paused');
    expect(endingText({ status: 'rejected' })).toContain('Try different words');
    const dup = renderToStaticMarkup(
      <EndingCard ending={{ status: 'duplicate', campaignId: 'c1', title: 'The <b>Pearl</b>' }} />,
    );
    expect(dup).toContain('The &lt;b&gt;Pearl&lt;/b&gt;'); // model text stays a text node
    expect(dup).toContain('href="/family/library"');
    const ready = renderToStaticMarkup(
      <EndingCard
        ending={{
          status: 'stored',
          campaignId: '00000000-0000-4000-8000-000000000001',
          scores: { themeFit: 4.5, ageFit: 4 },
        }}
      />,
    );
    expect(ready).toContain('Theme fit 4.5 / 5 · Age fit 4.0 / 5');
    // Ready goes to the approval screen.
    expect(ready).toContain(
      'href="/family/generate?campaign=00000000-0000-4000-8000-000000000001"',
    );
    expect(ready).toContain('Look it over and approve');
    expect(renderToStaticMarkup(<EndingCard ending={{ status: 'paused' }} />)).not.toContain(
      'href=',
    );
  });
});

describe('approval screen', () => {
  it('labels each spoiler section by its kind, number and name', () => {
    expect(sectionLabel('chapters.0', { title: 'To the Cave' })).toBe('Chapter 1: To the Cave');
    expect(sectionLabel('npcs.2', { name: 'Baker Bun' })).toBe('Character 3: Baker Bun');
    expect(sectionLabel('encounters.0', { id: 'e1' })).toBe('Fight 1');
    expect(sectionLabel('world', { name: 'Crumbly' })).toBe('World');
    expect(sectionLabel('meta', { title: 'The Pearl' })).toBe('Title and summary');
  });
});

describe('/family/transcripts', () => {
  const t: PlaythroughTranscript = {
    id: 'p1',
    campaignId: 'c1',
    title: 'Test Trail',
    themeId: 'fantasy',
    status: 'active',
    startedAt: '2026-12-05T17:00:00.000Z',
    heroes: [],
    sessionCount: 2,
    flagCount: 1,
    sessions: [
      {
        sessionNo: 1,
        startedAt: '2026-12-05T17:00:00.000Z',
        endedAt: '2026-12-05T17:45:00.000Z',
        kidRecap: 'You opened the gate!',
        parentLog: 'SESSION 1\nDM notes (secret): the bell is in the cave',
        turns: [{ round: 1, actions: [{ hero: 'Wren', text: '<b>I open it</b>' }], narration: 'It creaks.' }], // prettier-ignore
      },
      { sessionNo: 2, startedAt: '2026-12-06T17:00:00.000Z', endedAt: null, kidRecap: null, parentLog: null, turns: [] }, // prettier-ignore
    ],
    flags: [
      { kind: 'input', verdict: 'personal-info', hero: 'Wren', at: '2026-12-05T17:10:00.000Z' },
    ],
  };

  it('shows each session’s recap, the grown-up log closed, the transcript as text, and flags as codes', () => {
    const html = renderToStaticMarkup(<TranscriptBody t={t} />);
    expect(html).toContain('You opened the gate!');
    // The log (with its secret DM notes) sits in a closed disclosure.
    expect(html).toMatch(/<details class="approval-section"><summary>Grown-up log \(has spoilers\)<\/summary><pre>SESSION 1/); // prettier-ignore
    // Player and model text render as text, never markup.
    expect(html).toContain('&lt;b&gt;I open it&lt;/b&gt;');
    expect(html).toContain('It creaks.');
    expect(html).toContain('The session log comes when the session ends.');
    expect(html).toContain('Words held back: personal info');
    expect(html).toContain('· Wren');
  });

  it('a delete starts as a labelled button, before any confirm step', () => {
    const html = renderToStaticMarkup(
      <DeleteButton path="/kids/k1" label="Delete Pip" onDeleted={() => {}}>
        Pip’s adventures go too.
      </DeleteButton>,
    );
    expect(html).toContain('Delete Pip');
    expect(html).toContain('btn-delete');
    expect(html).not.toContain('Delete forever');
  });
});
