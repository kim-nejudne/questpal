// The player device's view (spec §4.6, F60): the seat's own stream, reduced by the TV's `tvAfter`
// (the same messages, already projected for this seat's hero), plus the DM's suggestions for the
// open round. Pure, so the screen only draws it.
import { CHOICE_ICONS, KID_NOTES, type PlayerGame, type PlayerHero, type RoundMode, type SeatInfo, type TableStreamEvent, type TurnChoice } from '@questpal/shared'; // prettier-ignore
import { STAT } from '../app/demo/play/chips';
import { orderNames, turnOf, tvAfter, tvStart, type Tv } from './tv';

export type Seat = Tv & {
  /** The newest reply's suggestion buttons (≤3); gone once the round goes to the DM. */
  choices: TurnChoice[];
  /** Every checked reply the seat has seen, oldest first: the Story so far tab (F63). */
  story: string[];
};

/** Plenty for a 12-hour session's Story so far; older replies drop off first. */
const KEEP_STORY = 200;

export const seatStart = (info: SeatInfo): Seat => ({ ...tvStart(info), choices: [], story: [] });

export function seatAfter(s: Seat, msg: TableStreamEvent): Seat {
  const next = tvAfter(s, msg);
  const choices =
    msg.type === 'reply' ? usable(msg.choices) : next.writing || next.ended ? [] : s.choices;
  const story = msg.type === 'reply' ? [...s.story, msg.text].slice(-KEEP_STORY) : s.story;
  return { ...next, choices, story };
}

/** The stream is our API's, but a malformed choice is dropped, never a crashed seat. */
const usable = (choices: unknown): TurnChoice[] =>
  (Array.isArray(choices) ? (choices as TurnChoice[]) : [])
    .filter(
      (c) => typeof c?.text === 'string' && (CHOICE_ICONS as readonly string[]).includes(c.icon),
    ) // prettier-ignore
    .slice(0, 3);

export const myHero = (s: Seat, heroId: string | null): PlayerHero | null =>
  s.game?.heroes.find((h) => h.id === heroId) ?? null;

/** What the DM-asks card says (DESIGN.md "/seat" states). */
export type Ask =
  | { kind: 'ended' | 'lobby' | 'writing' | 'listen' | 'out' | 'paused' }
  | {
      kind: 'asking';
      endsAt: string;
      thinking: string[];
      mode: RoundMode;
      /** This device may send now (everyone may in a party round). */
      mine: boolean;
      /** Who the round asks, by name (the lock card: "⚔️ Bramble's turn", "🔦 Spotlight: Ash"). */
      asked: string[];
      /** In a fight: this hero goes next. */
      next: boolean;
    };

export function askOf(s: Seat, heroId: string | null): Ask {
  if (s.ended) return { kind: 'ended' };
  if (s.paused) return { kind: 'paused' };
  if (!s.game || (!s.replies.length && !s.writing && !s.round)) return { kind: 'lobby' };
  const me = myHero(s, heroId);
  if (me && me.hp <= 0) return { kind: 'out' };
  if (s.writing) return { kind: 'writing' };
  if (!s.round) return { kind: 'listen' };
  // The others still deciding, by name: "Bramble is thinking".
  const thinking = Object.entries(s.round.heroes)
    .filter(([id, st]) => id !== heroId && st === 'thinking')
    .map(([id]) => s.game?.heroes.find((h) => h.id === id)?.name ?? 'A hero');
  const turn = turnOf(s)!;
  return {
    kind: 'asking',
    endsAt: s.round.endsAt,
    thinking,
    mode: turn.mode,
    mine: !!heroId && turn.asked.includes(heroId),
    asked: turn.asked.map((id) => s.game?.heroes.find((h) => h.id === id)?.name ?? 'A hero'),
    next: !!heroId && turn.next === heroId,
  };
}

/** Why this seat's last words were held back (F67): our fixed note, never their words. */
export const noteOf = (s: Seat, heroId: string | null): string | null => {
  const kind = heroId ? s.round?.notes[heroId] : undefined;
  return kind && kind in KID_NOTES ? KID_NOTES[kind] : null;
};

/** The lock card's order pills (mock `seat.html?state=locked`): who is on now, which is you, who went. */
export type Pill = { name: string; now: boolean; me: boolean; done: boolean };

export function orderPills(s: Seat, heroId: string | null): Pill[] {
  const me = s.game?.heroes.find((h) => h.id === heroId)?.name;
  const now = s.game?.heroes.find((h) => h.id === turnOf(s)?.asked[0])?.name;
  if (!s.game?.combat || !now) return [];
  const names = orderNames(s.game);
  const at = names.indexOf(now);
  return names.map((name, i) => ({ name, now: i === at, me: name === me, done: i < at }));
}

/** "Bramble is thinking", "Bramble and Pip are thinking". */
export function thinkingLine(names: string[]): string {
  if (!names.length) return '';
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`; // prettier-ignore
  return `${who} ${names.length === 1 ? 'is' : 'are'} thinking`;
}

/** A move on the My hero tab and the action row (F63), from the hero's uses and the public campaign. */
export type MoveRow = {
  id: string;
  name: string;
  /** "any time", "once per rest", "2 per fight". */
  when: string;
  /** Uses left (pips), or null for an any-time move. */
  left: number | null;
  max: number;
  /** Shield Up (`autoMiss`): a device action, not words for the DM. */
  shield: boolean;
};

const PER = { any: '', 'per-rest': 'rest', 'per-fight': 'fight' } as const;

export function movesOf(game: PlayerGame | null, hero: PlayerHero | null): MoveRow[] {
  if (!game || !hero) return [];
  const specs = game.campaign.archetypes.find((a) => a.archetype === hero.archetype)?.moves ?? [];
  return hero.moves.flatMap((m) => {
    const spec = specs.find((x) => x.id === m.id);
    if (!spec) return [];
    const any = m.usage === 'any';
    const when = any ? 'any time' : `${m.max === 1 ? 'once' : m.max} per ${PER[m.usage]}`;
    const left = any ? null : Math.max(0, m.max - m.used);
    return [{ id: m.id, name: spec.name, when, left, max: m.max, shield: spec.effect === 'autoMiss' }]; // prettier-ignore
  });
}

/** The hero's gear by name (potions counted apart, as the mock's gear line has them). */
export function gearOf(game: PlayerGame | null, hero: PlayerHero | null) {
  const items = (hero?.items ?? []).map((id) => game?.campaign.items.find((i) => i.id === id));
  return {
    names: items.flatMap((i) => (i && i.kind !== 'potion' ? [i.name] : [])),
    potions: items.filter((i) => i?.kind === 'potion').length,
  };
}

/** "I use <move>" added to the draft (§4.6: the DM resolves it with `use_move`), within 280. */
export function withMove(draft: string, move: string, max: number): string {
  const line = `I use ${move}.`;
  const t = draft.trim();
  return (t ? `${t}${/[.!?]$/.test(t) ? '' : '.'} ${line}` : line).slice(0, max);
}

/** The Story so far tab's quest log: the chapter's goal, where the party is, what it has found. */
export function questOf(game: PlayerGame | null) {
  if (!game) return null;
  const c = game.campaign;
  const chapter = c.chapters.find((ch) => ch.id === game.chapterId) ?? null;
  return {
    chapter: chapter && { number: chapter.number, title: chapter.title, goal: chapter.goalHint },
    place: c.locations.find((l) => l.id === game.locationId)?.name ?? null,
    clues: c.clues.map((k) => k.text),
    people: c.npcs.map((n) => ({ name: n.name, short: n.short })),
  };
}

/**
 * The roll the device asks for: the DM's check for this hero not rolled yet. `offer` is the token
 * reroll of a failed check, from the engine's `canReroll` and the hero's tokens, never a guess.
 */
export function rollAsk(game: PlayerGame | null, heroId: string | null) {
  const me = game?.heroes.find((h) => h.id === heroId);
  if (!game || !me) return null;
  const check = game.checks[me.id];
  return {
    check: check && !check.rolled ? { stat: check.stat, bonus: me.stats[check.stat], advantage: check.advantage } : null, // prettier-ignore
    canReroll: me.tokens > 0 && game.canReroll.includes(me.id),
  };
}

/**
 * The device's level-up card (F65, §4.6 Chapter end): the engine already added +2 max HP; the kid
 * owes one pick, +1 to a stat or one more use of a once-per-rest move. Null when nothing is owed or
 * the adventure is over (no more rounds to choose in).
 */
export function levelUpOf(game: PlayerGame | null, hero: PlayerHero | null) {
  if (!game || !hero || hero.levelUps < 1 || game.finished) return null;
  const stats = (Object.keys(STAT) as (keyof typeof STAT)[]).map((stat) => ({
    key: `stat:${stat}`,
    label: `+1 ${STAT[stat]} (now ${hero.stats[stat]})`,
    choice: { kind: 'stat' as const, stat },
  }));
  const moves = movesOf(game, hero)
    .filter((m) => hero.moves.find((x) => x.id === m.id)?.usage === 'per-rest')
    .map((m) => ({
      key: `move:${m.id}`,
      label: `${m.name}: ${m.max + 1} uses per rest`,
      choice: { kind: 'move' as const, moveId: m.id },
    }));
  return { level: hero.level, hpMax: hero.hpMax, options: [...stats, ...moves] };
}
