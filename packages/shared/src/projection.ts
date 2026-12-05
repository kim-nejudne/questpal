// The player projection (spec §5.1, §10.3; D19/I6): everything a visitor, kid or table screen
// receives passes through here. It is a whitelist: a field reaches players only if it is named
// below, and an event type with no rule is DM-only. Decisions are in DECISIONS 36.
import type { ArchetypeId, Campaign, Stat } from './campaign.js';

export type Condition = 'Fine' | 'Scratched' | 'Wobbly' | 'Ready to run';

/** A monster's health in words, so players never see its HP number (Binder: "The goblin looks wobbly!"). */
export function monsterCondition(hp: number, hpMax: number): Condition {
  const share = hp / hpMax;
  return share > 0.75
    ? 'Fine'
    : share > 0.5
      ? 'Scratched'
      : share > 0.25
        ? 'Wobbly'
        : 'Ready to run';
}

/** Who may see an event, as stored in `events.visibility` (spec §6); also the viewer's role. */
export type Visibility = 'public' | 'dm' | `hero:${string}`;

// The parts of the engine's GameState the projection reads. `packages/rules` depends on this
// package, so the shape is structural; the rules projection test checks GameState fits it.
type MoveIn = { id: string; usage: 'any' | 'per-rest' | 'per-fight'; used: number; max: number };
type HeroIn = {
  id: string;
  name: string;
  archetype: ArchetypeId;
  stats: Record<Stat, number>;
  hp: number;
  hpMax: number;
  defense: number;
  moves: MoveIn[];
  items: string[];
  gold: number;
  tokens: number;
  level: number;
  levelUps: number;
};
type CheckIn = {
  checkId: string;
  stat: Stat;
  difficulty: 'normal' | 'hard';
  target: number;
  advantage: boolean;
  rollId: string | null;
};
type MonsterIn = { id: string; monsterId: string; hp: number; hpMax: number; status: string };
type Kind = 'location' | 'clue' | 'npc' | 'item';
export type ProjectableState = {
  campaign: Campaign;
  chapterId: string;
  locationId: string;
  round: number;
  finished: boolean;
  heroes: HeroIn[];
  pendingChecks: Record<string, CheckIn>;
  lastFailed: Record<string, unknown>;
  combat: {
    encounterId: string;
    round: number;
    order: string[];
    turn: number;
    monsters: MonsterIn[];
    shieldUp: string[];
  } | null;
  discovered: Record<Kind, string[]>;
};

export type PlayerHero = HeroIn;
export type PlayerMonster = { id: string; monsterId: string; status: string; condition: Condition };

export type PlayerCampaign = {
  meta: {
    id: string;
    version: number;
    title: string;
    themeId: string;
    length: Campaign['meta']['length'];
    tone: Campaign['meta']['tone'];
    ageRange: { min: number; max: number };
    summary: string;
  };
  archetypes: {
    archetype: ArchetypeId;
    themedName: string;
    description: string;
    stats: Record<Stat, number>;
    hp: number;
    defense: number;
    // `effect` is the move's public mechanic (the Handbook's fixed archetype rules), so a device knows Shield Up.
    moves: {
      id: string;
      name: string;
      usage: MoveIn['usage'];
      effect: string;
      description: string;
    }[];
    startingGear: string[];
    startingGold: number;
  }[];
  world: { name: string; description: string };
  chapters: { id: string; number: number; title: string; goalHint: string }[];
  locations: { id: string; name: string; chapterId: string; connections: string[]; description: string }[]; // prettier-ignore
  npcs: { id: string; name: string; short: string }[];
  clues: { id: string; chapterId: string; text: string }[];
  items: { id: string; name: string; kind: string; price: number | null; description: string }[];
  shop: string[];
  monsters: { id: string; name: string; description: string }[];
};

export type PlayerGame = {
  campaign: PlayerCampaign;
  chapterId: string;
  locationId: string;
  round: number;
  finished: boolean;
  heroes: PlayerHero[];
  checks: Record<string, Omit<CheckIn, 'rollId'> & { rolled: boolean }>; // by hero ID
  canReroll: string[]; // hero IDs whose failed check a token can still reroll
  combat: {
    encounterId: string;
    round: number;
    order: string[];
    turn: number;
    shieldUp: string[];
    monsters: PlayerMonster[];
  } | null;
  discovered: Record<Kind, string[]>;
};

// A `rebuild` monster lying `fallen` will stand up again: that is the surprise, so players see it defeated.
const playerStatus = (status: string) => (status === 'fallen' ? 'defeated' : status);

/** What a player may see of a campaign and a game: public text, found things only, no numbers kept for the DM. */
export function projectGame(s: ProjectableState): PlayerGame {
  const c = s.campaign;
  const found = (kind: Kind) => new Set(s.discovered[kind]);
  const places = found('location');
  places.add(s.locationId);
  const chapterNo = c.chapters.find((ch) => ch.id === s.chapterId)?.number ?? 0;
  const owned = new Set(s.heroes.flatMap((h) => h.items));
  const seenItems = new Set([...found('item'), ...owned, ...c.shop.itemIds]);
  for (const a of c.archetypes) for (const id of a.startingGear) seenItems.add(id);
  const npcs = found('npc');
  const clues = found('clue');
  const fighting = new Set(s.combat?.monsters.map((m) => m.monsterId));

  const campaign: PlayerCampaign = {
    meta: {
      id: c.meta.id,
      version: c.meta.version,
      title: c.meta.title,
      themeId: c.meta.themeId,
      length: c.meta.length,
      tone: c.meta.tone,
      ageRange: { min: c.meta.ageRange.min, max: c.meta.ageRange.max },
      summary: c.meta.summary.public,
    },
    archetypes: c.archetypes.map((a) => ({
      archetype: a.archetype,
      themedName: a.themedName,
      description: a.public.description,
      stats: { ...a.stats },
      hp: a.hp,
      defense: a.defense,
      moves: a.moves.map((m) => ({ id: m.id, name: m.name, usage: m.usage, effect: m.effect.type, description: m.public.description })), // prettier-ignore
      startingGear: [...a.startingGear],
      startingGold: a.startingGold,
    })),
    world: { name: c.world.name, description: c.world.public.description },
    chapters: c.chapters
      .filter((ch) => ch.number <= chapterNo)
      .map((ch) => ({
        id: ch.id,
        number: ch.number,
        title: ch.title,
        goalHint: ch.public.goalHint,
      })),
    locations: c.locations
      .filter((l) => places.has(l.id))
      .map((l) => ({
        id: l.id,
        name: l.name,
        chapterId: l.chapterId,
        connections: l.connections.filter((id) => places.has(id)),
        description: l.public.description,
      })),
    npcs: c.npcs
      .filter((n) => npcs.has(n.id))
      .map((n) => ({ id: n.id, name: n.name, short: n.public.short })),
    clues: c.clues
      .filter((k) => clues.has(k.id))
      .map((k) => ({ id: k.id, chapterId: k.chapterId, text: k.public.text })),
    items: c.items
      .filter((i) => seenItems.has(i.id))
      .map((i) => ({
        id: i.id,
        name: i.name,
        kind: i.kind,
        price: i.price ?? null,
        description: i.public.description,
      })),
    shop: [...c.shop.itemIds],
    monsters: c.monsters
      .filter((m) => fighting.has(m.id))
      .map((m) => ({ id: m.id, name: m.name, description: m.public.description })),
  };

  return {
    campaign,
    chapterId: s.chapterId,
    locationId: s.locationId,
    round: s.round,
    finished: s.finished,
    heroes: s.heroes.map((h) => ({
      id: h.id,
      name: h.name,
      archetype: h.archetype,
      stats: { ...h.stats },
      hp: h.hp,
      hpMax: h.hpMax,
      defense: h.defense,
      moves: h.moves.map((m) => ({ id: m.id, usage: m.usage, used: m.used, max: m.max })),
      items: [...h.items],
      gold: h.gold,
      tokens: h.tokens,
      level: h.level,
      levelUps: h.levelUps,
    })),
    checks: Object.fromEntries(
      Object.entries(s.pendingChecks).map(([heroId, p]) => [
        heroId,
        {
          checkId: p.checkId,
          stat: p.stat,
          difficulty: p.difficulty,
          target: p.target,
          advantage: p.advantage,
          rolled: p.rollId !== null,
        },
      ]),
    ),
    canReroll: Object.keys(s.lastFailed),
    combat: s.combat && {
      encounterId: s.combat.encounterId,
      round: s.combat.round,
      order: [...s.combat.order],
      turn: s.combat.turn,
      shieldUp: [...s.combat.shieldUp],
      // An illusion copy is shown like its maker: no `copyOf`, and 1/1 HP reads Fine.
      monsters: s.combat.monsters.map((m) => ({
        id: m.id,
        monsterId: m.monsterId,
        status: playerStatus(m.status),
        condition: monsterCondition(m.hp, m.hpMax),
      })),
    },
    discovered: {
      location: [...places],
      clue: [...clues],
      npc: [...npcs],
      item: [...found('item')],
    },
  };
}

type Rule = { to: 'public' | 'hero' | 'dm'; keep: readonly string[] };
const dm: Rule = { to: 'dm', keep: [] };
const pub = (...keep: string[]): Rule => ({ to: 'public', keep });

/**
 * Every engine event type and what players see of it. DM free text (`reason`, `source`, memory
 * notes) and DM numbers (monster HP, Defense) are never kept. `hero` events go to that hero's seat only.
 */
export const EVENT_RULES = {
  check_requested: pub('checkId', 'heroId', 'stat', 'difficulty', 'target', 'advantage'),
  rolled: pub('rollId', 'heroId', 'dice', 'd20'),
  check_resolved: pub('checkId', 'heroId', 'stat', 'rollId', 'd20', 'total', 'target', 'success', 'natural'), // prettier-ignore
  damaged: pub('heroId', 'amount', 'hp'),
  knocked_out: pub('heroId'),
  party_down: pub('outcome', 'heroIds'),
  healed: pub('heroId', 'amount', 'hp', 'source'), // source is the engine's label, e.g. `potion:healing-potion`
  item_used: pub('heroId', 'itemId'),
  move_used: pub('heroId', 'moveId', 'usesLeft'),
  helped_up: pub('heroId', 'hp'),
  rested: pub('kind', 'movesReset'),
  combat_started: pub('encounterId', 'order', 'monsters'),
  round_started: pub('round'),
  turn_started: pub('round', 'actorId'),
  attack_resolved: pub('heroId', 'targetId', 'stat', 'rollId', 'd20', 'total', 'hit', 'damage', 'natural'), // prettier-ignore
  monster_hurt: pub('monsterId', 'amount', 'condition'),
  monster_out: pub('monsterId', 'status'),
  monster_rebuilt: pub('monsterId'),
  illusion_made: pub('monsterId'),
  monster_attacked: pub('monsterId', 'heroId', 'kind', 'dice', 'total', 'target', 'hit', 'damage', 'blockedBy'), // prettier-ignore
  encounter_adjusted: dm, // the DM's levers stay behind the screen
  combat_ended: pub('encounterId', 'outcome'),
  move_ready: { to: 'hero', keep: ['heroId', 'moveId'] }, // an armed move is the hero's secret until it lands
  shield_up: pub('heroId'),
  advantage_gained: pub('heroId', 'source'), // source is `token` or a move ID
  rerolled: pub('heroId', 'rollId', 'dice', 'd20'),
  token_spent: pub('heroId', 'use', 'tokens'),
  item_given: pub('heroId', 'itemId'),
  item_removed: pub('heroId', 'itemId'),
  gold_changed: pub('heroId', 'delta', 'gold'),
  item_bought: pub('heroId', 'itemId', 'price', 'gold'),
  token_awarded: pub('heroId', 'reason', 'tokens'), // reason is an enum, not DM text
  round_begun: dm,
  party_moved: pub('from', 'locationId'),
  revealed: pub('kind', 'id'),
  chapter_completed: pub('chapterId', 'nextChapterId'),
  leveled_up: pub('heroId', 'level', 'hpMax', 'hp'),
  level_up_chosen: { to: 'hero', keep: ['heroId', 'choice'] }, // a sheet choice on the hero's own device
  remembered: dm, // DM free text for memory_facts
} as const satisfies Record<string, Rule>;

export type EngineEvent = { type: string; [field: string]: unknown };
export type PlayerEvent = EngineEvent;

/** The table's own log rows, not the engine's (F57): the table shows every join (§4.5 join security). */
export const TABLE_EVENT_RULES = {
  seat_joined: pub('seatNo', 'heroId', 'name'),
  // A kid made a hero for their seat before Chapter 1 (F64): the seat's card shows it.
  hero_created: pub('seatNo', 'heroId', 'name', 'archetype'),
  seat_removed: pub('seatNo'),
  table_ended: pub(),
  // A DM reply, appended only after it passed the output check (or is our fallback line, F61);
  // the streams send it as `reply`.
  dm_reply: pub('text', 'choices'),
} as const satisfies Record<string, Rule>;

const RULES: Record<string, Rule> = { ...EVENT_RULES, ...TABLE_EVENT_RULES };
const ruleOf = (e: EngineEvent): Rule => (Object.hasOwn(RULES, e.type) ? RULES[e.type]! : dm);

/** The `visibility` an event is stored with; an unknown type is DM-only. */
export function eventVisibility(e: EngineEvent): Visibility {
  const rule = ruleOf(e);
  if (rule.to !== 'hero') return rule.to;
  return typeof e.heroId === 'string' ? `hero:${e.heroId}` : 'dm';
}

/** Whether a viewer (`public` table, `hero:<id>` seat, or `dm`) may receive an event. */
export function canSee(visibility: Visibility, viewer: Visibility): boolean {
  return viewer === 'dm' || visibility === 'public' || visibility === viewer;
}

/** The event as this viewer receives it, or null if they may not see it. The DM gets it whole. */
export function projectEvent(e: EngineEvent, viewer: Visibility): PlayerEvent | null {
  if (!canSee(eventVisibility(e), viewer)) return null;
  if (viewer === 'dm') return e;
  const out: PlayerEvent = { type: e.type };
  for (const k of ruleOf(e).keep) if (Object.hasOwn(e, k)) out[k] = e[k];
  if (e.type === 'monster_out') out.status = playerStatus(String(out.status));
  // A miss the DM arranged (adjust_encounter) reads as a plain miss.
  if (e.type === 'monster_attacked' && out.blockedBy === 'adjusted') out.blockedBy = null;
  // Nested engine data is rebuilt too, so a field added inside it later stays with the DM.
  if (e.type === 'combat_started' && Array.isArray(out.monsters))
    out.monsters = (out.monsters as { id: unknown; monsterId: unknown }[]).map((m) => ({ id: m.id, monsterId: m.monsterId })); // prettier-ignore
  return out;
}
