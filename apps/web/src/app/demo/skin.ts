import type { SkinId } from '@questpal/shared';
import { useEffect } from 'react';

/** The skins built in tokens.css. shortcut: sci-fi falls back to fantasy until F51 adds `scifi`. */
export const skinOf = (skin: SkinId): 'fantasy' | 'pirates' =>
  skin === 'pirates' ? 'pirates' : 'fantasy';

/** The page wears the adventure's skin on `<html>` while it is open, and puts the old one back. */
export function useSkin(skin: 'fantasy' | 'pirates' | null | undefined): void {
  useEffect(() => {
    if (!skin) return;
    const root = document.documentElement;
    const before = root.dataset.skin;
    root.dataset.skin = skin;
    return () => {
      if (before) root.dataset.skin = before;
      else delete root.dataset.skin;
    };
  }, [skin]);
}
