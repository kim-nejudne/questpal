import type { ArchetypeId, SkinId } from '@questpal/shared';
import type { IconName } from '../../components/icon';

// Noto stand-ins until the fantasy and pirates portraits exist (DESIGN.md "Icons", DECISIONS 47);
// sci-fi has its own set (F51).
const STAND_IN: Record<ArchetypeId, IconName> = {
  protector: 'shield',
  sharpshooter: 'bow',
  trickster: 'telescope',
  brain: 'crystal-ball',
};
export const portraitOf = (archetype: ArchetypeId, skin: SkinId): IconName =>
  skin === 'scifi' ? `scifi-${archetype}` : STAND_IN[archetype];
export const ARCHETYPE: Record<ArchetypeId, string> = {
  protector: 'Protector',
  sharpshooter: 'Sharpshooter',
  trickster: 'Trickster',
  brain: 'Brain',
};
