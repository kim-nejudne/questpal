'use client';
// Text size 100/125/150% (spec §4.8), for the 📖 menu, the 🧙 My hero tab and the table's settings.
import { useSyncExternalStore } from 'react';
import {
  applyTextScale,
  parseTextScale,
  TEXT_SCALE_EVENT,
  TEXT_SCALES,
  type TextScale,
} from '../lib/text-scale';
import { Button } from './button';

function subscribe(onChange: () => void) {
  window.addEventListener(TEXT_SCALE_EVENT, onChange);
  return () => window.removeEventListener(TEXT_SCALE_EVENT, onChange);
}
// <html> already carries the saved size (the head script), so read it from there.
const current = (): TextScale =>
  parseTextScale(document.documentElement.style.getPropertyValue('--text-scale') || null);
const onServer = (): TextScale => 1;

export function TextSizeControl() {
  const scale = useSyncExternalStore(subscribe, current, onServer);
  return (
    <div className="segmented" role="group" aria-label="Text size">
      {TEXT_SCALES.map((s) => (
        <Button key={s} size="sm" aria-pressed={scale === s} onClick={() => applyTextScale(s)}>
          {s * 100}%
        </Button>
      ))}
    </div>
  );
}
