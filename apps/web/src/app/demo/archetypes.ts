import type { ArchetypeId } from '@questpal/shared';
import type { IconName } from '../../components/icon';

// Noto stand-ins until each skin's archetype portraits exist (DESIGN.md "Icons", DECISIONS 47).
export const PORTRAIT: Record<ArchetypeId, IconName> = {
  protector: 'shield',
  sharpshooter: 'bow',
  trickster: 'telescope',
  brain: 'crystal-ball',
};
export const ARCHETYPE: Record<ArchetypeId, string> = {
  protector: 'Protector',
  sharpshooter: 'Sharpshooter',
  trickster: 'Trickster',
  brain: 'Brain',
};
