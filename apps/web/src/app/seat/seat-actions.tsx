'use client';
// The seat's dice and device actions (spec §4.6 Roll requests and Device actions, §4.8 Rolls, F63;
// mock `seat.html` locked and tablet). The 🎲 is the demo's roll card, or with the kid's real-dice
// setting a picker for the number they rolled. 🧪 potion, ⭐ token and 🛡️ Shield Up go straight to
// the rules engine on the hero's turn; other moves add "I use <move>" to the draft. Everything shown
// comes from the engine's projected state on the seat's stream. SPEC-QUESTION: DECISIONS 83.
import type {
  DemoRollResult,
  PlayerGame,
  PlayerHero,
  SeatDevice,
  SeatLevelUp,
} from '@questpal/shared';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { Button } from '../../components/button';
import { Icon } from '../../components/icon';
import { Panel } from '../../components/panel';
import { gearOf, levelUpOf, movesOf, rollAsk } from '../../lib/seat';
import { STAT } from '../demo/play/chips';
import { RollCard, ROLL_MIN_MS, type RollUi } from '../demo/play/roll-card';

const REDUCED = '(prefers-reduced-motion: reduce)';
const subscribeMotion = (cb: () => void) => {
  const mq = window.matchMedia(REDUCED);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
export const useReducedMotion = () =>
  useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia(REDUCED).matches,
    () => false,
  );

/** Our own refusals, in words a kid reads (the engine's come with their own sentence). */
const REFUSED: Record<string, string> = {
  not_your_turn: 'Wait for your turn.',
  not_in_round: 'Wait for the DM to ask.',
};
const SLIPPED = 'That didn’t work. Try again.';

async function post(
  path: string,
  body: unknown,
): Promise<{ ok: true; body: unknown } | { ok: false; message: string | null }> {
  try {
    const res = await fetch(`/api/seat/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true, body: res.status === 204 ? null : await res.json() };
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (err.error === 'action_in_flight') return { ok: false, message: null };
    return { ok: false, message: (err.error && REFUSED[err.error]) ?? err.message ?? SLIPPED };
  } catch {
    return { ok: false, message: SLIPPED };
  }
}

export type SeatActs = ReturnType<typeof useSeatActions>;

/**
 * The roll card's state and the device actions for this seat's hero. `inRound`: a round is open
 * with this hero in it (rolls); `mine`: the round asks this hero (their turn: device actions).
 */
export function useSeatActions(
  game: PlayerGame | null,
  heroId: string | null,
  realDice: boolean,
  inRound: boolean,
) {
  // prettier-ignore
  const reducedMotion = useReducedMotion();
  const ask = rollAsk(game, heroId);
  /** A roll on its way or just landed; null shows the idle card for a waiting check. */
  const [landed, setLanded] = useState<RollUi | null>(null);
  /** Real dice: the kid tapped the token reroll and now picks the new number. */
  const [repick, setRepick] = useState(false);
  const [busy, setBusy] = useState<SeatDevice['action'] | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const idle: RollUi | null =
    ask?.check && inRound
      ? { ...ask.check, rolling: false, result: null, chips: [], offer: false, slipped: false }
      : null;
  const base = landed ?? idle;
  // The reroll offer comes from the engine's `canReroll` and the hero's tokens, as the stream has them.
  const card: RollUi | null = base && {
    ...base,
    offer: !!base.result && !base.rolling && base.result.check?.success === false && !!ask?.canReroll, // prettier-ignore
  };
  const picking = realDice && !!card && !card.rolling && (repick || !card.result);

  const roll = async (opts: { reroll?: boolean; d20?: number } = {}) => {
    const from = landed ?? idle;
    if (!from) return;
    setRepick(false);
    setNote(null);
    setLanded({ ...from, rolling: true, result: null, slipped: false });
    // The tumble only for the on-screen die (real dice already rolled on the table).
    const [r] = await Promise.all([
      post('roll', { ...(opts.reroll && { reroll: true }), ...(opts.d20 && { d20: opts.d20 }) }),
      new Promise((done) => setTimeout(done, reducedMotion || realDice ? 0 : ROLL_MIN_MS)),
    ]);
    if (!r.ok) {
      setLanded(opts.reroll ? { ...from, rolling: false } : null);
      setNote(r.message);
      return;
    }
    setLanded({ ...from, rolling: false, result: r.body as DemoRollResult });
  };

  const act = useCallback(async (action: SeatDevice['action']) => {
    setBusy(action);
    setNote(null);
    const r = await post('device', { action });
    setBusy(null);
    if (!r.ok) setNote(r.message);
  }, []);

  return {
    card,
    picking,
    reducedMotion,
    roll,
    /** The token reroll: at once on screen, or after the kid picks the new number. */
    reroll: () => (realDice ? setRepick(true) : void roll({ reroll: true })),
    done: () => {
      setLanded(null);
      setRepick(false);
    },
    act,
    busy,
    note,
    repick,
  };
}

/**
 * The chapter end's level-up choice (F65, §4.6; DESIGN.md seat "level-up choice"). A tap only picks
 * (the choice is for good, and a mis-tap is easy); the xl button sends it straight to the engine.
 * It can be sent whenever a round is open (`open`), not while the DM writes.
 */
export function LevelUpCard({
  game,
  hero,
  open,
}: {
  game: PlayerGame | null;
  hero: PlayerHero | null;
  open: boolean;
}) {
  const up = levelUpOf(game, hero);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!up) return null;
  const pick = up.options.find((o) => o.key === picked);
  const send = async (choice: SeatLevelUp['choice']) => {
    setBusy(true);
    setNote(null);
    const r = await post('level-up', { choice });
    setBusy(false);
    if (r.ok) setPicked(null);
    else setNote(r.message);
  };
  return (
    <Panel
      accent
      className="roll-card seat-levelup"
      role="group"
      aria-labelledby="seat-levelup-title"
    >
      <h2 className="roll-title" id="seat-levelup-title">
        <Icon name="sparkles" /> Level up! You’re level {up.level}
      </h2>
      <p className="roll-reason">
        <Icon name="heart" /> +2 max HP: now {up.hpMax}. Pick one more thing:
      </p>
      <div className="seat-levelup-picks">
        {up.options.map((o) => (
          <button
            key={o.key}
            type="button"
            className="btn"
            aria-pressed={picked === o.key}
            onClick={() => setPicked(o.key)}
          >
            {/* Not color alone: the pick says so in words. */}
            {picked === o.key && <Icon name="check" />} {o.label}
            {picked === o.key && ' · Picked'}
          </button>
        ))}
      </div>
      {note && (
        <p className="seat-note" role="alert">
          <Icon name="raised-hand" /> {note}
        </p>
      )}
      <Button
        variant="primary"
        size="xl"
        icon="sparkles"
        disabled={!pick || !open}
        loading={busy}
        onClick={() => pick && !busy && void send(pick.choice)}
      >
        {!open ? 'Wait for the DM…' : pick ? 'Level up!' : 'Tap your pick'}
      </Button>
    </Panel>
  );
}

/** The roll card, or the real-dice picker while the device needs the number rolled. */
export function RollArea({ acts, id }: { acts: SeatActs; id: string }) {
  const { card } = acts;
  /** Real dice: the number tapped, sent only when the kid confirms (a mis-tap is easy among 20). */
  const [picked, setPicked] = useState<number | null>(null);
  if (!card) return null;
  if (acts.picking)
    return (
      <Panel accent className="roll-card seat-picker" role="group" aria-labelledby={`${id}-title`}>
        <h2 className="roll-title" id={`${id}-title`}>
          <Icon name="game-die" /> {acts.repick ? 'Roll again!' : 'The DM asks for a roll!'}
        </h2>
        <p className="roll-reason">
          {card.advantage
            ? 'Roll two d20s and tap the higher number.'
            : 'Roll your d20 and tap the number you got.'}{' '}
          We add your {STAT[card.stat]} ({card.bonus < 0 ? `−${-card.bonus}` : `+${card.bonus}`}).
        </p>
        <div className="seat-picks">
          {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              className="btn seat-pick"
              aria-pressed={picked === n}
              onClick={() => setPicked(n)}
            >
              {n}
            </button>
          ))}
        </div>
        <Button
          variant="primary"
          size="xl"
          icon="game-die"
          disabled={picked === null}
          onClick={() => {
            if (picked === null) return;
            setPicked(null);
            void acts.roll({ d20: picked, reroll: acts.repick });
          }}
        >
          {picked === null ? 'Tap the number you rolled' : `I rolled ${picked}`}
        </Button>
      </Panel>
    );
  return (
    <RollCard
      id={id}
      ui={card}
      reducedMotion={acts.reducedMotion}
      onRoll={() => void acts.roll()}
      onReroll={acts.reroll}
      onDone={acts.done}
    />
  );
}

/**
 * The Turn tab's row (mock `seat.html?state=locked`): 🧪 Potion, ⭐ Token, 🛡️ Shield Up and the
 * hero's other moves, each only when the hero has it. Disabled off the hero's turn.
 */
export function ActionRow({
  game,
  hero,
  mine,
  acts,
  onMove,
}: {
  game: PlayerGame | null;
  hero: PlayerHero | null;
  mine: boolean;
  acts: SeatActs;
  onMove: (name: string) => void;
}) {
  // prettier-ignore
  if (!game || !hero) return null;
  const moves = movesOf(game, hero).filter((m) => m.left !== 0);
  const shield = game.combat ? moves.find((m) => m.shield) : undefined;
  const { potions } = gearOf(game, hero);
  const off = !mine || !!acts.busy;
  if (!potions && !hero.tokens && !moves.length) return null;
  return (
    <div className="seat-acts" role="group" aria-label="Moves and items">
      {potions > 0 && (
        <Button
          icon="test-tube"
          disabled={off}
          loading={acts.busy === 'potion'}
          onClick={() => void acts.act('potion')}
        >
          Potion
        </Button>
      )}
      {hero.tokens > 0 && (
        <Button
          icon="star"
          disabled={off}
          loading={acts.busy === 'token'}
          onClick={() => void acts.act('token')}
        >
          Token
        </Button>
      )}
      {shield && (
        <Button
          icon="shield"
          disabled={off}
          loading={acts.busy === 'shield'}
          onClick={() => void acts.act('shield')}
        >
          {shield.name}
        </Button>
      )}
      {moves
        .filter((m) => !m.shield)
        .map((m) => (
          <Button
            key={m.id}
            icon="sparkles"
            disabled={!mine}
            aria-label={`Add “I use ${m.name}” to what you do`}
            onClick={() => onMove(m.name)}
          >
            {m.name}
          </Button>
        ))}
    </div>
  );
}

/** A refused or failed action, in words (the engine's kid-safe sentence when it refused). */
export function ActNote({ acts }: { acts: SeatActs }) {
  return (
    <p className="seat-note seat-act-note" role="status">
      {acts.note && (
        <>
          <Icon name="raised-hand" /> {acts.note}
        </>
      )}
    </p>
  );
}
