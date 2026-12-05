'use client';
// The roll card (DESIGN.md "Roll card", spec §4.8, design I-3): it replaces the suggestions while the
// DM waits for a roll. The die tumbles until the server's result lands (≥700 ms), says "Rolling…"
// after 3 s, then shows the result as text; the target is never shown before the roll.
import type { DemoRollResult, Stat } from '@questpal/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../../components/button';
import { Die } from '../../../components/die';
import type { EventChipProps } from '../../../components/event-chip';
import { Icon } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { rollChip, STAT } from './chips';
import './roll-card.css';

/** The tumble's minimum and when "Rolling…" shows (`--dur-roll-min`, `--dur-roll-wait`). */
export const ROLL_MIN_MS = 700;
export const ROLL_WAIT_MS = 3000;
/** How long a landed result stays before the card becomes its 🎲 chip. */
export const ROLL_SHOW_MS = 5000;

const CARD_ID = 'roll-card';

export type RollUi = {
  stat: Stat;
  bonus: number;
  advantage: boolean;
  /** The die is tumbling: the request is out, or the minimum tumble hasn't passed. */
  rolling: boolean;
  /** The landed roll; null before the roll. */
  result: DemoRollResult | null;
  /** The chips the story gets when the card closes: each landed roll and a spent token. */
  chips: EventChipProps[];
  /** A failed roll with a Hero Token left and the check still rerollable. */
  offer: boolean;
  /** The request failed; the button stays so the visitor can try again. */
  slipped: boolean;
};

const signed = (n: number) => (n < 0 ? `−${-n}` : `+${n}`);

/** "14 + 3 Quick = 17 · Need 10 · Success!": the engine's numbers, the target only after the roll. */
export function rollLine(result: DemoRollResult): string {
  const chip = rollChip(result);
  if (chip.type !== 'dice' || !result.check) return `${result.d20}`;
  const { bonus, total, target } = result.check;
  const plus = bonus < 0 ? `− ${-bonus}` : `+ ${bonus}`;
  return `${result.d20} ${plus} ${STAT[result.check.stat]} = ${total} · Need ${target} · ${chip.outcome}`;
}

type RollCardProps = {
  ui: RollUi;
  /** The card's id (focus target); `/seat` draws it in two tabs. */
  id?: string;
  reducedMotion: boolean;
  onRoll: () => void;
  onReroll: () => void;
  /** The card is done: it becomes its 🎲 chip in the story. */
  onDone: () => void;
};

export function RollCard({
  ui,
  id = CARD_ID,
  reducedMotion,
  onRoll,
  onReroll,
  onDone,
}: RollCardProps) {
  const [slow, setSlow] = useState(false);
  const { rolling, result, offer } = ui;

  // "Rolling…" as text once the roll takes longer than 3 s.
  useEffect(() => {
    if (!rolling) return;
    const t = setTimeout(() => setSlow(true), ROLL_WAIT_MS);
    return () => {
      clearTimeout(t);
      setSlow(false);
    };
  }, [rolling]);

  // A landed roll with nothing left to decide becomes its chip after a moment.
  useEffect(() => {
    if (rolling || !result || offer) return;
    const t = setTimeout(onDone, ROLL_SHOW_MS);
    return () => clearTimeout(t);
  }, [rolling, result, offer, onDone]);

  const landed = !rolling && result;
  // The Roll button unmounts as the result lands; keep a keyboard user's focus in the card.
  useEffect(() => {
    if (landed && document.activeElement === document.body) document.getElementById(id)?.focus();
  }, [landed, id]);
  const natural = landed ? result.check?.natural : null;
  // Advantage: both dice, the lower one grayed (the second when they tie).
  const faces: { value: number | '?'; low?: boolean }[] = landed
    ? result.dice.length > 1
      ? result.dice.map((d, i) => ({
          value: d,
          low: i !== result.dice.indexOf(Math.max(...result.dice)),
        }))
      : [{ value: result.d20 }]
    : ui.advantage
      ? [{ value: '?' }, { value: '?' }]
      : [{ value: '?' }];

  return (
    <Panel
      id={id}
      tabIndex={-1}
      accent
      className="roll-card"
      role="group"
      aria-label="Roll request"
    >
      <h2 className="roll-title">
        <Icon name="game-die" /> The DM asks for a roll!
      </h2>
      <p className="roll-reason">
        {!rolling && ui.slipped ? (
          <span role="alert">The dice slipped! Try again.</span>
        ) : ui.advantage ? (
          'With advantage: roll two dice and keep the best!'
        ) : (
          'Roll to see what happens!'
        )}
      </p>
      <div className="roll-row">
        <span
          className={[
            'roll-dice',
            rolling && !reducedMotion && 'roll-tumble',
            landed && 'roll-landed',
            natural && `roll-${natural}`,
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {faces.map((f, i) => (
            <Die
              key={`${i}-${f.value}`}
              value={f.value}
              className={f.low ? 'die-low' : undefined}
            />
          ))}
        </span>
        {!landed && (
          <Button
            variant="primary"
            size="xl"
            icon="game-die"
            className="roll-go"
            loading={rolling}
            onClick={onRoll}
          >
            {/* After 3 s the button says so as text (I-3). */}
            {rolling && slow ? 'Rolling…' : `Roll d20 + ${STAT[ui.stat]} (${signed(ui.bonus)})`}
          </Button>
        )}
        {/* Always mounted, so the result is announced when it lands. */}
        <p className="roll-status" role="status">
          {landed && (
            <>
              <b className="roll-line">{rollLine(result)}</b>
              {result.dice.length > 1 && (
                // The grayed die is only a look; say which dice were kept.
                <span className="sr-only">
                  {' '}
                  (rolled {result.dice.join(' and ')}, kept {result.d20})
                </span>
              )}
              {natural === 'amazing' && <span className="roll-natural"> Amazing!</span>}
              {natural === 'silly' && <span className="roll-natural"> Oops, something silly!</span>}
            </>
          )}
        </p>
      </div>
      {landed && offer && (
        <div className="roll-offer">
          <Button variant="primary" icon="star" onClick={onReroll}>
            Use a Hero Token to reroll?
          </Button>
          <Button size="sm" onClick={onDone}>
            No thanks
          </Button>
        </div>
      )}
    </Panel>
  );
}
