// The TV table screen's view (spec §4.6, §4.8, F59): the table's stream, reduced. Pure, so the
// screen only draws it. A page load replays the session's rows, so this rebuilds the screen.
import {
  type KidNote,
  type PlayerEvent,
  type PlayerGame,
  type RoundHeroState,
  type RoundMode,
  type SeatView,
  type Stat,
  type TableStreamEvent,
  type TableView,
} from '@questpal/shared';
import { chipFor, STAT } from '../app/demo/play/chips';
import type { EventChipProps } from '../components/event-chip';
import { seatsAfter } from './table';

/** A checked DM reply, numbered from 1, and the chips of the engine events that came before it. */
export type TvReply = { id: number; text: string; chips: EventChipProps[] };
/** The "Last roll" card: the die's number and the result in words (§4.8: always text). */
export type LastRoll = { die: number; line: string; detail: string };

export type Tv = {
  seats: SeatView[];
  notice: string | null;
  game: PlayerGame | null;
  /** Newest last; the panel shows the last few, older ones muted. */
  replies: TvReply[];
  /** Engine events since the last reply: the next reply's chips. */
  pending: PlayerEvent[];
  writing: boolean;
  round: {
    endsAt: string;
    heroes: Record<string, RoundHeroState>;
    mode: RoundMode;
    /** Heroes whose last words were held back (F67): each seat shows only its own. */
    notes: Record<string, KidNote>;
  } | null;
  /** A real-world worry paused the table until a grown-up resumes it (F67, §10.1). */
  paused: boolean;
  lastRoll: LastRoll | null;
  /** Rolls seen so far: each new one shows the TV's big center die for 2 s (F65). */
  rolls: number;
  ended: boolean;
};

const KEEP_REPLIES = 3;
const ROUND_SECONDS = 60;
const num = (v: unknown) => (typeof v === 'number' ? v : null);

/** The seat device starts from its `SeatInfo` the same way (F60). */
export const tvStart = (table: Pick<TableView, 'seats' | 'status'>): Tv => ({
  seats: table.seats,
  notice: null,
  game: null,
  replies: [],
  pending: [],
  writing: false,
  round: null,
  paused: false,
  lastRoll: null,
  rolls: 0,
  ended: table.status === 'ended',
});

export function tvAfter(tv: Tv, msg: TableStreamEvent): Tv {
  switch (msg.type) {
    case 'state': // once the game exists, only seats with a hero are left to join (F64)
      return { ...tv, game: msg.state, seats: tv.seats.filter((s) => s.heroId !== null) };
    case 'writing':
      return { ...tv, writing: true, round: null, paused: false };
    case 'round': // a new round also ends a DM call that wrote no reply (it failed or was paused)
      return { ...tv, writing: false, paused: false, round: { endsAt: msg.endsAt, heroes: msg.heroes, mode: msg.mode ?? 'party', notes: msg.notes ?? {} } }; // prettier-ignore
    case 'paused':
      return { ...tv, writing: false, round: null, paused: true };
    case 'reply': {
      const game = tv.game;
      const chips = game
        ? tv.pending.flatMap((event) => chipFor({ type: 'tool_event', tool: '', event }, game, '') ?? []) // prettier-ignore
        : [];
      const id = (tv.replies.at(-1)?.id ?? 0) + 1;
      const replies = [...tv.replies, { id, text: msg.text, chips }].slice(-KEEP_REPLIES);
      return { ...tv, replies, pending: [], writing: false };
    }
    case 'tool_event': {
      const e = msg.event;
      if (e.type === 'table_ended') return { ...tv, ended: true, writing: false, round: null, paused: false }; // prettier-ignore
      if (e.type === 'seat_joined' || e.type === 'seat_removed' || e.type === 'hero_created') {
        const next = seatsAfter(tv.seats, e);
        return { ...tv, seats: next.seats, notice: next.notice ?? tv.notice };
      }
      const roll = rollOf(e, tv.game);
      const pending = [...tv.pending, e];
      return roll ? { ...tv, pending, lastRoll: roll, rolls: tv.rolls + 1 } : { ...tv, pending };
    }
  }
}

const heroName = (game: PlayerGame | null, id: unknown) =>
  game?.heroes.find((h) => h.id === id)?.name ?? 'A hero';

/** The roll an event shows on the "Last roll" card, or null when it isn't a roll. */
function rollOf(e: PlayerEvent, game: PlayerGame | null): LastRoll | null {
  if (e.type === 'check_resolved' || e.type === 'attack_resolved') {
    const d20 = num(e.d20);
    const total = num(e.total);
    if (d20 === null || total === null) return null;
    const bonus = total - d20;
    const stat = STAT[e.stat as Stat] ?? 'Bonus';
    const line = `${heroName(game, e.heroId)}: ${d20} ${bonus < 0 ? '−' : '+'} ${Math.abs(bonus)} ${stat} = ${total}`; // prettier-ignore
    const detail =
      e.type === 'check_resolved'
        ? `Needed ${num(e.target) ?? '?'} · ${e.success === true ? 'Success!' : 'Not this time'}`
        : e.hit === true ? 'Hit!' : 'Miss!'; // prettier-ignore
    return { die: d20, line, detail };
  }
  if (e.type === 'monster_attacked') {
    const total = num(e.total);
    if (total === null) return null;
    const kind = game?.combat?.monsters.find((m) => m.id === e.monsterId)?.monsterId ?? e.monsterId;
    const name = game?.campaign.monsters.find((m) => m.id === kind)?.name ?? 'The monster';
    const hit = e.hit === true ? 'Hit!' : 'Miss!';
    const detail = `Needed ${num(e.target) ?? '?'} to hit ${heroName(game, e.heroId)} · ${hit}`;
    return { die: total, line: `${name}: ${total}`, detail };
  }
  return null;
}

/** The waiting row's words: who the round still waits for, and how many of those asked are ready. */
export function roundLine(tv: Tv): { waiting: string[]; ready: number; total: number } | null {
  if (!tv.round) return null;
  const states = Object.entries(tv.round.heroes).filter(([, s]) => s !== 'waiting');
  return {
    waiting: states.filter(([, s]) => s !== 'ready').map(([id]) => heroName(tv.game, id)),
    ready: states.filter(([, s]) => s === 'ready').length,
    total: states.length,
  };
}

/** Whole seconds left on the round's 60 s ring at `now` (ms), 0–60. */
export function secondsLeft(endsAt: string, now: number): number {
  const left = Math.ceil((Date.parse(endsAt) - now) / 1000);
  return Number.isNaN(left) ? 0 : Math.min(ROUND_SECONDS, Math.max(0, left));
}

/**
 * Whom the open round asks (F62): `asked` may send; in a fight `next` is the device after the one
 * on turn (⏳ Next), the first other hero of the round after it in the fight's order.
 */
export function turnOf(tv: Tv): { mode: RoundMode; asked: string[]; next: string | null } | null {
  if (!tv.round) return null;
  const { mode, heroes } = tv.round;
  const asked = Object.keys(heroes).filter((id) => heroes[id] !== 'waiting');
  const order = tv.game?.combat?.order ?? [];
  const at = order.indexOf(asked[0] ?? '');
  const after = [...order.slice(at + 1), ...order.slice(0, at)];
  const next = mode === 'combat' && at >= 0 ? (after.find((id) => id in heroes) ?? null) : null;
  return { mode, asked, next };
}

/** A hero card's state line (DESIGN.md "TV hero card"). */
export type CardState = RoundHeroState | 'turn' | 'next' | 'watching' | 'spotlight' | 'listening';

export function cardState(tv: Tv, heroId: string): CardState | null {
  const st = tv.round?.heroes[heroId];
  const turn = turnOf(tv);
  if (!st || !turn || turn.mode === 'party') return st ?? null;
  if (st === 'ready') return 'ready';
  if (turn.mode === 'spotlight') return st === 'waiting' ? 'listening' : 'spotlight';
  return st !== 'waiting' ? 'turn' : heroId === turn.next ? 'next' : 'watching';
}

/** The fight's order by name ("Wren → Bramble → Goblin"): standing heroes and monsters, a run of the same monster once. */
export function orderNames(game: PlayerGame | null): string[] {
  const c = game?.combat;
  if (!c) return [];
  const names = c.order.flatMap((id) => {
    const hero = game.heroes.find((h) => h.id === id);
    if (hero) return hero.hp > 0 ? [hero.name] : [];
    const m = c.monsters.find((x) => x.id === id);
    return m?.status === 'active' ? [monsterName(game, m.monsterId)] : [];
  });
  return names.filter((n, i) => n !== names[i - 1]);
}

export const monsterName = (game: PlayerGame, kind: string) =>
  game.campaign.monsters.find((m) => m.id === kind)?.name ?? 'Monster';

/**
 * The TV's chapter-end card (F65, §4.6 Chapter end): while a seated kid still owes the chapter's
 * level-up choice (engine state), the chapter just finished and who is choosing. The AI companion
 * has no device, so it isn't waited for. Null after the last chapter: the adventure is over.
 */
export function chapterEnd(
  tv: Tv,
): { number: number; title: string; choosing: string[]; seated: number } | null {
  const game = tv.game;
  if (!game || game.finished) return null;
  const seated = new Set(tv.seats.filter((s) => s.taken).map((s) => s.heroId));
  const kids = game.heroes.filter((h) => seated.has(h.id));
  const choosing = kids.filter((h) => h.levelUps > 0);
  // The chapter before the current one in number order (numbers may skip).
  const chapters = [...game.campaign.chapters].sort((a, b) => a.number - b.number);
  const done = chapters[chapters.findIndex((c) => c.id === game.chapterId) - 1];
  if (!choosing.length || !done) return null;
  return { number: done.number, title: done.title, choosing: choosing.map((h) => h.name), seated: kids.length }; // prettier-ignore
}
