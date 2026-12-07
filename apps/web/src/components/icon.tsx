// Every emoji in the UI renders from the bundled Noto Emoji SVGs (public/icons, Apache-2.0), never the
// OS emoji font, so TV and phones match (spec §4.8).
import type { ChoiceIcon } from '@questpal/shared';

export const ICON_NAMES = [
  'heart',
  'coin',
  'star',
  'game-die',
  'backpack',
  'map',
  'raised-hand',
  'speaker',
  'muted',
  'repeat',
  'wrench',
  'book',
  'mic',
  'scroll',
  'mage',
  'swords',
  'flashlight',
  'eyes',
  'zzz',
  'writing-hand',
  'check',
  'lock',
  'test-tube',
  'shield',
  'footprints',
  'speech',
  'magnifier',
  'runner',
  'handshake',
  'sparkles',
  'cart',
  'camping',
  'bulb',
  'bow',
  'crystal-ball',
  'telescope',
  'abacus',
  'money-wings',
  'family',
  'point-up',
  'mobile-phone',
  'pencil',
  'wastebasket',
  'stopwatch',
  'dizzy',
  'muscle',
  'brain',
  'hourglass',
  'play',
  'memo',
  'goblin',
  'dizzy-face',
  'bandage',
  // The landing's world picker (DESIGN.md "/ Landing (v2)").
  'dragon',
  'anchor',
  'rocket',
  'radioactive',
  'cityscape',
  't-rex',
  'superhero',
  'tropical-fish',
  'satellite',
  'ghost',
  // Skin art, not Noto (public/icons/README.md): the sci-fi archetype portraits.
  'scifi-protector',
  'scifi-sharpshooter',
  'scifi-trickster',
  'scifi-brain',
] as const;
export type IconName = (typeof ICON_NAMES)[number];

/** The icon for each DM choice (§7.5 `end_turn`, DECISIONS 47). */
export const CHOICE_ICON: Record<ChoiceIcon, IconName> = {
  sneak: 'footprints',
  talk: 'speech',
  fight: 'swords',
  look: 'magnifier',
  run: 'runner',
  help: 'handshake',
  magic: 'sparkles',
  item: 'backpack',
  shop: 'cart',
  rest: 'camping',
  other: 'bulb',
};

type IconProps = {
  name: IconName;
  /** Read by screen readers. Leave it out when a word next to the icon already says the same. */
  label?: string;
  /** Pixel size; by default the icon follows the text size (1.25em). */
  size?: number;
  className?: string;
};

export function Icon({ name, label, size, className }: IconProps) {
  return (
    // A fixed tiny SVG: next/image would only add a loader for nothing.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`/icons/${name}.svg`}
      alt={label ?? ''}
      aria-hidden={label ? undefined : true}
      draggable={false}
      className={className ? `icon ${className}` : 'icon'}
      style={size ? { width: size, height: size } : undefined}
    />
  );
}
