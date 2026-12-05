// Event chip, the wax seal (DESIGN.md "Event chip", spec §4.8): icon + word + number, so color is
// never the only cue. Number-carrying types require their number in the props type. Discovery,
// rejection and move chips have no number in the spec's examples (DECISIONS 47).
import { Icon, type IconName } from './icon';

/** Set when the hero isn't the viewer's own; the chip then names them. */
type Who = { hero?: string };

export type EventChipProps = (
  | ({ type: 'hp' | 'gold' | 'token'; amount: number } & Who)
  | ({ type: 'item'; item: string; amount: number } & Who)
  | ({
      type: 'dice';
      roll: number;
      /** The stat bonus and its stat's word ("Quick"); left out for a plain roll. */
      bonus?: { value: number; stat: string };
      /** Kid-safe outcome word from the engine ("Success!", "Miss!"). */
      outcome: string;
    } & Who)
  | ({ type: 'move'; move: string; icon: IconName } & Who)
  | { type: 'map'; place: string }
  | { type: 'reject'; message: string }
) & {
  tv?: boolean;
  className?: string;
  /** Only while the 🔧 panel is open: the chip becomes a button that jumps to its tool call. */
  onClick?: () => void;
};

const ICON: Record<Exclude<EventChipProps['type'], 'move'>, IconName> = {
  hp: 'heart',
  gold: 'coin',
  token: 'star',
  item: 'backpack',
  dice: 'game-die',
  map: 'map',
  reject: 'raised-hand',
};

const WORD = { hp: 'HP', gold: 'Gold', token: 'Hero Token' } as const;

/** "+5", "−2" (a real minus sign). */
export function signed(n: number): string {
  return n < 0 ? `−${Math.abs(n)}` : `+${n}`;
}

/** The chip's words, without its icon. */
export function chipText(p: EventChipProps): string {
  switch (p.type) {
    case 'hp':
    case 'gold':
    case 'token':
      return [p.hero, WORD[p.type], signed(p.amount)].filter(Boolean).join(' ');
    case 'item':
      return [p.hero, p.item, signed(p.amount)].filter(Boolean).join(' ');
    case 'dice': {
      const sum = p.bonus
        ? `${p.roll} ${p.bonus.value < 0 ? '−' : '+'} ${Math.abs(p.bonus.value)} ${p.bonus.stat} = ${p.roll + p.bonus.value}`
        : `${p.roll}`;
      return `${p.hero ? `${p.hero}: ` : ''}${sum} · ${p.outcome}`;
    }
    case 'move':
      return `${p.hero ? `${p.hero}: ` : ''}${p.move} used`;
    case 'map':
      return p.place;
    case 'reject':
      return p.message;
  }
}

export function EventChip(props: EventChipProps) {
  const color = props.type === 'move' ? 'item' : props.type;
  const icon = props.type === 'move' ? props.icon : ICON[props.type];
  const classes = ['chip', `chip-${color}`, props.tv && 'chip-tv', props.className]
    .filter(Boolean)
    .join(' ');
  const body = (
    <>
      <span className="seal">
        <Icon name={icon} />
      </span>
      {chipText(props)}
    </>
  );
  return props.onClick ? (
    <button
      type="button"
      className={`${classes} chip-jump`}
      data-chip={props.type}
      aria-label={`${chipText(props)}: show its tool call`}
      onClick={props.onClick}
    >
      {body}
    </button>
  ) : (
    <span className={classes} data-chip={props.type}>
      {body}
    </span>
  );
}
