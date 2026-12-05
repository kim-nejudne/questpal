import type { ArchetypeId, SkinId } from '@questpal/shared';
import type { IconName } from '../../components/icon';

// Noto stand-ins until each skin's portraits exist (DESIGN.md "Icons", DECISIONS 47); sci-fi has its
// own set (F51), which space station shares.
// SPEC-QUESTION: DECISIONS 94 (the F74 skins have no SVG sets of their own yet).
const STAND_IN: Record<ArchetypeId, IconName> = {
  protector: 'shield',
  sharpshooter: 'bow',
  trickster: 'telescope',
  brain: 'crystal-ball',
};
export const portraitOf = (archetype: ArchetypeId, skin: SkinId): IconName =>
  skin === 'scifi' || skin === 'space-station' ? `scifi-${archetype}` : STAND_IN[archetype];
export const ARCHETYPE: Record<ArchetypeId, string> = {
  protector: 'Protector',
  sharpshooter: 'Sharpshooter',
  trickster: 'Trickster',
  brain: 'Brain',
};
