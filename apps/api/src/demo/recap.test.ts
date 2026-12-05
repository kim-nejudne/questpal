import { readFileSync } from 'node:fs';
import { newGame } from '@questpal/rules';
import { Campaign, projectGame } from '@questpal/shared';
import { describe, expect, it } from 'vitest';
import { demoRecap } from './recap.js';

const campaign = Campaign.parse(
  JSON.parse(
    readFileSync(
      new URL('../../../../packages/shared/fixtures/test-oneshot.json', import.meta.url),
      'utf8',
    ),
  ),
);
const game = () =>
  newGame(campaign, {
    ageGroup: '9-10',
    heroes: [
      { id: 'h1', name: 'Pip', archetype: 'protector' },
      { id: 'h2', name: 'Wizard', archetype: 'brain' },
    ],
  });

describe('demoRecap', () => {
  it('a finished adventure: places, friends, clues and the hero’s haul, from the engine only', () => {
    const s = game();
    s.finished = true;
    s.discovered.location = ['cave'];
    s.discovered.npc = ['baker'];
    s.discovered.clue = ['c1'];
    s.heroes[0]!.gold = 12;
    s.heroes[0]!.tokens = 1;
    s.heroes[0]!.level = 2;
    expect(demoRecap(projectGame(s), 'h1', 'h2')).toBe(
      'Pip and Wizard finished Test Trail! They explored Village and Cave. They met Baker Bun. ' +
        'They found 1 clue. Pip ended with 12 gold and 1 Hero Token, at level 2.',
    );
  });

  it('a session the caps closed early pauses; nothing found leaves those lines out', () => {
    const s = game();
    s.heroes[0]!.gold = 0;
    s.heroes[0]!.tokens = 2;
    expect(demoRecap(projectGame(s), 'h1', 'h2')).toBe(
      'Pip and Wizard played Test Trail until the story paused in Village. ' +
        'Pip ended with 0 gold and 2 Hero Tokens.',
    );
  });

  it('never names a place, friend or clue the heroes did not find, nor DM-only text', () => {
    const s = game();
    const text = demoRecap(projectGame(s), 'h1', 'h2');
    expect(text).not.toMatch(/Cave|Baker|clue/);
  });
});
