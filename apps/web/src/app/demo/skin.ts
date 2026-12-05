import type { SkinId } from '@questpal/shared';

/** The skins built in tokens.css. shortcut: sci-fi falls back to fantasy until F51 adds `scifi`. */
export const skinOf = (skin: SkinId): 'fantasy' | 'pirates' =>
  skin === 'pirates' ? 'pirates' : 'fantasy';
