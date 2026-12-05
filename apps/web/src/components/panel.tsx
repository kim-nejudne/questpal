// Panel (narration, cards, roll card) and the skin's Ornament (DESIGN.md "Narration panel", "Roll card").
import type { HTMLAttributes } from 'react';

type PanelProps = HTMLAttributes<HTMLElement> & {
  as?: 'div' | 'section' | 'article' | 'aside';
  /** The 2 px gold-leaf border of the roll card and the combat lock card. */
  accent?: boolean;
};

export function Panel({ as: Tag = 'div', accent, className, ...rest }: PanelProps) {
  const classes = ['panel', accent && 'panel-accent', className].filter(Boolean).join(' ');
  return <Tag {...rest} className={classes} />;
}

/** The skin's divider (`--ornament`), decorative only. */
export function Ornament({ className }: { className?: string }) {
  return <div className={className ? `ornament ${className}` : 'ornament'} aria-hidden="true" />;
}
