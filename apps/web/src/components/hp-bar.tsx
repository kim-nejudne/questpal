// HP bar (DESIGN.md "HP bar"): the number is always shown next to the bar, so color is never the only cue.
import { Icon } from './icon';

type HpBarProps = { hp: number; max: number; tv?: boolean; className?: string };

export function HpBar({ hp, max, tv, className }: HpBarProps) {
  const pct = max > 0 ? Math.round((Math.min(Math.max(hp, 0), max) / max) * 100) : 0;
  const classes = ['hp-row', tv && 'hp-tv', className].filter(Boolean).join(' ');
  return (
    <span className={classes}>
      <Icon name="heart" />
      <span>
        HP {hp}/{max}
      </span>
      <span className="hp" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}
