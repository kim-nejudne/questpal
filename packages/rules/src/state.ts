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
  tokens: number; // Hero Tokens to spend on advantage or a reroll
  tokenRound: number | null; // the story round of the last award (≤1 per 3 rounds)
  level: number; // starts at 1; +1 at each chapter end (Binder "Leveling up")
  levelUps: number; // level-up choices still owed (+1 stat or +1 per-rest move use)
};

export type Discoverable = 'location' | 'clue' | 'npc' | 'item';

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

export type MonsterStatus = 'active' | 'fallen' | 'defeated' | 'fled' | 'surrendered' | 'pacified';

export type MonsterState = {
  id: string; // instance ID in this fight, e.g. `goblin-2`
  monsterId: string; // the campaign monster
  hp: number;
  hpMax: number;
  status: MonsterStatus; // only `active` monsters act or can be hit; `fallen` may rebuild
  copyOf: string | null; // an illusion copy names its maker; copies never act
  rebuildIn: number | null; // rounds until a fallen `rebuild` monster stands up again
  missNext: boolean; // adjust_encounter `miss`: its next attack misses
};

export type CombatState = {
  encounterId: string;
  round: number;
  order: string[]; // fixed: heroes in party order, then monsters (spec §4.6); copies are not in it
  turn: number; // index into `order` of the actor whose turn it is
  monsters: MonsterState[];
  attackRollId: string | null; // the active hero's one attack roll this turn
  reinforced: boolean; // adjust_encounter `reinforce` is allowed once per fight
  shieldUp: string[]; // hero IDs with Shield Up! armed (`autoMiss`)
  attackAdvantage: boolean; // the active hero's attack roll keeps the higher of two d20s
  // A damage move armed for this turn's attack; its use is spent only if the attack hits.
  boost: { moveId: string; dice: number; bonus: number } | null;
};

export type GameState = {
  // Read-only reference; apply() never copies or changes it (DECISIONS 32).
  campaign: Campaign;
  ageGroup: AgeGroupId; // the youngest player's group sets the check targets (spec §2.2)
  chapterId: string;
  locationId: string; // where the party is; move_party changes it
  loot: { gold: number; itemIds: string[] }; // what is left of this chapter's loot budget
  round: number; // story rounds (one per DM turn), counted by begin_round; token awards use it
  heroes: HeroState[];
  pendingChecks: Record<string, PendingCheck>; // by hero ID; a new request replaces the old one
  lastFailed: Record<string, PendingCheck>; // by hero ID: a failed check a token can reroll until the next round
  // shortcut: outside fights, used check rolls are kept until the next fight prunes them; prune on resolve if the state grows.
  rolls: Record<string, Roll>; // by roll ID; pruned at each round start and at end_combat
  combat: CombatState | null;
  discovered: Record<Discoverable, string[]>; // IDs the party has found; the map's fog of war
  finished: boolean; // the last chapter is complete
  seq: number; // source of roll and check IDs, so IDs are deterministic
};

/** The adventure starts at the first chapter's first location. */
export function startLocationId(campaign: Campaign): string {
  const first = [...campaign.chapters].sort((a, b) => a.number - b.number)[0];
  return (campaign.locations.find((l) => l.chapterId === first?.id) ?? campaign.locations[0]!).id;
}

export type NewHero = { id: string; name: string; archetype: ArchetypeId };

/** A level-1 hero built from the campaign's archetype (its fixed stat line, §5.1). */
export function newHero(campaign: Campaign, h: NewHero): HeroState {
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
    tokens: 0,
    tokenRound: null,
    level: 1,
    levelUps: 0,
  };
}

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
    locationId: startLocationId(campaign),
    loot: { gold: first.lootBudget.gold, itemIds: [...first.lootBudget.itemIds] },
    round: 0,
    heroes: setup.heroes.map((h) => newHero(campaign, h)),
    pendingChecks: {},
    lastFailed: {},
    rolls: {},
    combat: null,
    discovered: { location: [startLocationId(campaign)], clue: [], npc: [], item: [] },
    finished: false,
    seq: 0,
  };
}
