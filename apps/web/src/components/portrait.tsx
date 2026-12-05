// Portrait: round, sunken, gold-ringed (DESIGN.md "Portrait"). Until the skins' archetype SVG sets
// land, the icon is a Noto stand-in (🏹 🛡️ 🔮 🔭, as in the mocks).
import { Icon, type IconName } from './icon';

export type PortraitSize = 36 | 44 | 52 | 64 | 80;

type PortraitProps = {
  icon: IconName;
  /** Who it shows; leave it out when the name is printed next to it. */
  label?: string;
  size?: PortraitSize;
  className?: string;
};

export function Portrait({ icon, label, size = 44, className }: PortraitProps) {
  return (
    <span
      className={className ? `portrait ${className}` : 'portrait'}
      style={{ width: size, height: size }}
      role={label ? 'img' : undefined}
      aria-label={label}
    >
      <Icon name={icon} size={Math.round(size * 0.55)} />
    </span>
  );
}
