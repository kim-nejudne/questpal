// Game state the engine owns (spec §7.6). Every HP, item and roll the UI shows comes from here.
import {
  AGE_GROUPS,
  type AgeGroupId,
  type ArchetypeId,
  type Campaign,
  type Stat,
} from '@questpal/shared';

export type MoveState = {
  id: string;
  usage: 'any' | 'per-rest' | 'per-fight';
  used: number;
  max: number; // uses per rest or fight; level-up can raise it (spec §4.6)
};

export type HeroState = {
  id: string;
  name: string;
  archetype: ArchetypeId;
  stats: Record<Stat, number>;
  hp: number;
  hpMax: number;
  defense: number;
  moves: MoveState[];
  items: string[]; // item IDs, one entry per copy
  gold: number;
};

export type PendingCheck = {
  checkId: string;
  stat: Stat;
  difficulty: 'normal' | 'hard';
  target: number;
  advantage: boolean;
  reason: string;
  rollId: string | null; // the one roll made for this check; a second roll is rejected
};

export type Roll = { heroId: string; dice: number[]; d20: number; used: boolean };

export type GameState = {
  // Read-only reference; apply() never copies or changes it (DECISIONS 32).
  campaign: Campaign;
  ageGroup: AgeGroupId; // the youngest player's group sets the check targets (spec §2.2)
  chapterId: string;
  heroes: HeroState[];
  pendingChecks: Record<string, PendingCheck>; // by hero ID; a new request replaces the old one
  // shortcut: rolls are kept for the whole game; prune per round once combat (F10) has rounds.
  rolls: Record<string, Roll>; // by roll ID
  combat: { encounterId: string } | null; // F10 fills in the rest
  seq: number; // source of roll and check IDs, so IDs are deterministic
};

export type NewHero = { id: string; name: string; archetype: ArchetypeId };

/** Starts a game at the first chapter with each hero built from the campaign's archetype. */
export function newGame(
  campaign: Campaign,
  setup: { ageGroup: AgeGroupId; heroes: NewHero[] },
): GameState {
  const first = [...campaign.chapters].sort((a, b) => a.number - b.number)[0];
  if (!first) throw new Error('campaign has no chapters');
  if (!(setup.ageGroup in AGE_GROUPS)) throw new Error(`unknown age group ${setup.ageGroup}`);
  if (setup.heroes.length < 1 || setup.heroes.length > 4) throw new Error('a party has 1–4 heroes');
  if (new Set(setup.heroes.map((h) => h.id)).size !== setup.heroes.length)
    throw new Error('hero IDs must be unique');
  return {
    campaign,
    ageGroup: setup.ageGroup,
    chapterId: first.id,
    heroes: setup.heroes.map((h) => {
      const a = campaign.archetypes.find((x) => x.archetype === h.archetype);
      if (!a) throw new Error(`campaign has no ${h.archetype}`);
      return {
        id: h.id,
        name: h.name,
        archetype: h.archetype,
        stats: { ...a.stats },
        hp: a.hp,
        hpMax: a.hp,
        defense: a.defense,
        moves: a.moves.map((m) => ({ id: m.id, usage: m.usage, used: 0, max: 1 })),
        items: [...a.startingGear],
        gold: a.startingGold,
      };
    }),
    pendingChecks: {},
    rolls: {},
    combat: null,
    seq: 0,
  };
}
