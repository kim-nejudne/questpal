// The player device's view (spec §4.6, F60): the seat's own stream, reduced by the TV's `tvAfter`
// (the same messages, already projected for this seat's hero), plus the DM's suggestions for the
// open round. Pure, so the screen only draws it.
import { CHOICE_ICONS, type PlayerHero, type RoundMode, type SeatInfo, type TableStreamEvent, type TurnChoice } from '@questpal/shared'; // prettier-ignore
import { orderNames, turnOf, tvAfter, tvStart, type Tv } from './tv';

export type Seat = Tv & {
  /** The newest reply's suggestion buttons (≤3); gone once the round goes to the DM. */
  choices: TurnChoice[];
};

export const seatStart = (info: SeatInfo): Seat => ({ ...tvStart(info), choices: [] });

export function seatAfter(s: Seat, msg: TableStreamEvent): Seat {
  const next = tvAfter(s, msg);
  const choices =
    msg.type === 'reply' ? usable(msg.choices) : next.writing || next.ended ? [] : s.choices;
  return { ...next, choices };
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
  | { kind: 'ended' | 'lobby' | 'writing' | 'listen' | 'out' }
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
