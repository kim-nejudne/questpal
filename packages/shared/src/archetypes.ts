// The four fixed archetypes, spec §5.1. Themes rename them; the numbers and move mechanics never change.
import type { ArchetypeId, Stat, TypedEffect } from './campaign.js';

export type ArchetypeMove = { usage: 'any' | 'per-rest' | 'per-fight'; effect: TypedEffect };

export type ArchetypeSpec = {
  stats: Record<Stat, number>;
  hp: number;
  defense: number;
  moves: ArchetypeMove[];
};

export const ARCHETYPES: Record<ArchetypeId, ArchetypeSpec> = {
  protector: {
    stats: { strong: 3, quick: 1, clever: 0 },
    hp: 12,
    defense: 13,
    moves: [
      { usage: 'per-rest', effect: { type: 'extraDamageDice', dice: 1 } },
      { usage: 'per-fight', effect: { type: 'autoMiss' } },
    ],
  },
  sharpshooter: {
    stats: { strong: 0, quick: 3, clever: 1 },
    hp: 10,
    defense: 13,
    moves: [
      { usage: 'any', effect: { type: 'rangedAttack', stat: 'quick' } },
      { usage: 'per-rest', effect: { type: 'petAssist', options: ['advantage', 'd6damage'] } },
    ],
  },
  trickster: {
    stats: { strong: 0, quick: 2, clever: 2 },
    hp: 9,
    defense: 12,
    moves: [
      // SPEC-QUESTION: §5.1 says "advantageOn sneak/locks" but an effect has one `on`; locks are part of sneaking (DECISIONS 28).
      { usage: 'any', effect: { type: 'advantageOn', on: 'sneak' } },
      { usage: 'per-rest', effect: { type: 'extraDamageDice', dice: 1, when: 'unseen' } },
    ],
  },
  brain: {
    stats: { strong: 0, quick: 1, clever: 3 },
    hp: 8,
    defense: 11,
    moves: [
      { usage: 'any', effect: { type: 'rangedAttack', stat: 'clever', dice: 'd6' } },
      { usage: 'per-rest', effect: { type: 'aoeDamage', targets: 3, dice: 'd6' } },
      { usage: 'any', effect: { type: 'flavor', text: 'Small harmless magic tricks' } },
    ],
  },
};
