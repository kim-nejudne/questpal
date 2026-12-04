// Dragonfall Keep as the engine's test campaign, with the Handbook's two-hero table (spec §5.3).
import { Campaign, type AgeGroupId } from '@questpal/shared';
import json from '../../shared/fixtures/dragonfall-keep.json' with { type: 'json' };
import { newGame } from './state.js';

export const keep = Campaign.parse(json);

/** A Knight (Sir Pip, 12 HP) and a Wizard (Mira, 8 HP) at Dragonfall Keep chapter 1. */
export const twoHeroes = (ageGroup: AgeGroupId = '9-10') =>
  newGame(keep, {
    ageGroup,
    heroes: [
      { id: 'pip', name: 'Sir Pip', archetype: 'protector' },
      { id: 'mira', name: 'Mira', archetype: 'brain' },
    ],
  });
