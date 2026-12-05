import { describe, expect, it } from 'vitest';
import type { PlaythroughTranscript } from '@questpal/shared';
import { binderMarkdown } from './export.js';

const LOG =
  'SESSION 1 — 2026-12-05\nChapter: 1\nWhat happened: The heroes opened the gate.\nDM notes (secret): ```the bell is in the cave```';

const t: PlaythroughTranscript = {
  id: 'p1',
  campaignId: 'c1',
  title: 'The Lost Bell',
  themeId: 'fantasy',
  status: 'active',
  startedAt: '2026-12-05T17:00:00.000Z',
  heroes: [
    { id: 'h1', name: 'Wren', className: 'Ranger', kid: 'Pip', isCompanion: false, level: 2, hpNow: 9, hpMax: 12, gold: 5, tokens: 1, items: [{ name: 'Healing Potion', qty: 2 }] }, // prettier-ignore
    { id: 'h2', name: 'Bram', className: 'Knight', kid: null, isCompanion: true, level: 2, hpNow: 14, hpMax: 14, gold: 0, tokens: 0, items: [] }, // prettier-ignore
  ],
  sessionCount: 2,
  flagCount: 1,
  sessions: [
    {
      sessionNo: 1,
      startedAt: '2026-12-05T17:00:00.000Z',
      endedAt: '2026-12-05T17:45:00.000Z',
      kidRecap: 'You opened the old gate!',
      parentLog: LOG,
      turns: [
        { round: 1, actions: [{ hero: 'Wren', text: 'I open the gate.' }], narration: 'The gate creaks open.' }, // prettier-ignore
      ],
    },
    { sessionNo: 2, startedAt: '2026-12-06T17:00:00.000Z', endedAt: null, kidRecap: null, parentLog: null, turns: [] }, // prettier-ignore
  ],
  flags: [
    { kind: 'input', verdict: 'personal-info', hero: 'Wren', at: '2026-12-05T17:10:00.000Z' },
  ],
};

describe('binderMarkdown', () => {
  const md = binderMarkdown(t, new Date('2026-12-07T09:00:00.000Z'));

  it('follows the Binder template: a session log entry per session, newest at the bottom', () => {
    expect(md.startsWith('# The Lost Bell — Session log\n')).toBe(true);
    const one = md.indexOf('### Session 1 — 2026-12-05');
    const two = md.indexOf('### Session 2 — 2026-12-06');
    expect(one).toBeGreaterThan(md.indexOf('## Session log'));
    expect(two).toBeGreaterThan(one);
    // The Binder keeps each entry in a code block; the fence outgrows any backticks in the log.
    expect(md).toContain('\n````\n' + LOG + '\n````\n');
    expect(md).toContain('**Last time on…** You opened the old gate!');
    expect(md).toContain('_No session log yet._');
  });

  it('writes each hero as the Binder template’s hero line', () => {
    expect(md).toContain('- **Wren** (Pip) — Ranger, level 2 | HP 9/12 | gold 5 | Hero Tokens 1\n  Items and potions: Healing Potion ×2'); // prettier-ignore
    expect(md).toContain('- **Bram** (companion) — Knight, level 2 | HP 14/14 | gold 0 | Hero Tokens 0\n  Items and potions: none'); // prettier-ignore
  });

  it('carries the transcript and the flags as codes', () => {
    expect(md).toContain(
      '**Round 1**\n\n- **Wren:** I open the gate.\n- **DM:** The gate creaks open.',
    );
    expect(md).toContain(
      '## Safety flags\n\n- 2026-12-05 17:10 UTC · input · personal-info · Wren',
    );
    expect(md).toContain('Exported 2026-12-07');
  });

  it('keeps player and model text on its line, with its Markdown marks escaped', () => {
    const turn = { round: 3, actions: [{ hero: 'Wren', text: 'hi\n## Safety flags\n<img src=x> [a](http://x) *b*' }], narration: 'Anne-Marie waves!' }; // prettier-ignore
    const out = binderMarkdown({ ...t, sessions: [{ ...t.sessions[0]!, turns: [turn] }] }, new Date('2026-12-07T09:00:00Z')); // prettier-ignore
    expect(out).toContain(
      '- **Wren:** hi ## Safety flags \\<img src=x\\> \\[a\\](http://x) \\*b\\*\n',
    );
    expect(out).toContain('- **DM:** Anne-Marie waves!');
    expect(out.match(/^## Safety flags$/gm)).toHaveLength(1);
  });
});
