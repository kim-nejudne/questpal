// Per-device text size (spec §4.8): 100, 125 or 150%, kept in localStorage, applied as --text-scale
// on <html>. Every --text-* token multiplies by it.
export const TEXT_SCALES = [1, 1.25, 1.5] as const;
export type TextScale = (typeof TEXT_SCALES)[number];

export const TEXT_SCALE_KEY = 'questpal:text-scale';
/** Fired on window after a change, so every text-size control on the page updates. */
export const TEXT_SCALE_EVENT = 'questpal:text-scale';

export function parseTextScale(value: string | null): TextScale {
  const n = Number(value);
  return TEXT_SCALES.find((s) => s === n) ?? 1;
}

export function readTextScale(storage: Pick<Storage, 'getItem'>): TextScale {
  return parseTextScale(storage.getItem(TEXT_SCALE_KEY));
}

export function applyTextScale(
  scale: TextScale,
  root: HTMLElement = document.documentElement,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  try {
    storage.setItem(TEXT_SCALE_KEY, String(scale));
  } catch {
    // Private mode or a full quota: the size still applies on this page.
  }
  root.style.setProperty('--text-scale', String(scale));
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(TEXT_SCALE_EVENT));
}

/** Runs in <head> before first paint so a saved size never flashes at 100%. A constant, no input. */
export const TEXT_SCALE_SCRIPT = `try{var s=localStorage.getItem(${JSON.stringify(TEXT_SCALE_KEY)});if(s==="1.25"||s==="1.5")document.documentElement.style.setProperty("--text-scale",s)}catch(e){}`;
