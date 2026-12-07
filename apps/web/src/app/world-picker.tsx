'use client';
// The landing's world picker (DESIGN.md "/ Landing (v2)", mock landing-v2-states C): a radiogroup of
// the three skins with painted art, and a "More worlds" listbox of the other seven.
import { SKIN_IDS, THEMES, type SkinId } from '@questpal/shared';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon, type IconName } from '../components/icon';

export const FEATURED = ['fantasy', 'pirates', 'scifi'] as const satisfies readonly SkinId[];
export const MORE = SKIN_IDS.filter((s) => !(FEATURED as readonly SkinId[]).includes(s));
export const hasArt = (s: SkinId) => (FEATURED as readonly SkinId[]).includes(s);

export const WORLD_ICON: Record<SkinId, IconName> = {
  fantasy: 'dragon',
  pirates: 'anchor',
  scifi: 'rocket',
  'post-apocalyptic': 'radioactive',
  cyberpunk: 'cityscape',
  dinosaurs: 't-rex',
  superheroes: 'superhero',
  underwater: 'tropical-fish',
  'space-station': 'satellite',
  'haunted-house': 'ghost',
};

/** Radiogroup keys: arrows move and select (wrapping), Home/End jump. null = not ours. */
export function radioKey(index: number, key: string, n: number): number | null {
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % n;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + n) % n;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return null;
}

/** Listbox keys: arrows and Home/End move the active option, Enter/Space pick it, Esc closes. */
export function listKey(active: number, key: string, n: number): number | 'pick' | 'close' | null {
  if (key === 'ArrowDown') return Math.min(active + 1, n - 1);
  if (key === 'ArrowUp') return Math.max(active - 1, 0);
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  if (key === 'Enter' || key === ' ') return 'pick';
  if (key === 'Escape') return 'close';
  return null;
}

type Props = {
  skin: SkinId;
  onPick: (skin: SkinId) => void;
  /** Hover or focus on a world: the hero prefetches its art. */
  onPeek: (skin: SkinId) => void;
  /** Server-render the listbox open (tests only). */
  initialOpen?: boolean;
};

export function WorldPicker({ skin, onPick, onPeek, initialOpen = false }: Props) {
  const [open, setOpen] = useState(initialOpen);
  const [active, setActive] = useState(Math.max(0, MORE.indexOf(skin)));
  const radios = useRef<(HTMLButtonElement | null)[]>([]);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const checked = (FEATURED as readonly SkinId[]).indexOf(skin);

  useEffect(() => {
    if (open) list.current?.focus();
  }, [open]);

  const show = () => {
    setActive(Math.max(0, MORE.indexOf(skin)));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const pick = (s: SkinId) => {
    onPick(s);
    close();
  };

  const onRadioKey = (i: number, e: KeyboardEvent) => {
    const next = radioKey(i, e.key, FEATURED.length);
    if (next === null) return;
    e.preventDefault();
    onPick(FEATURED[next]!);
    radios.current[next]?.focus();
  };
  const onListKey = (e: KeyboardEvent) => {
    if (e.key === 'Tab') return setOpen(false);
    const r = listKey(active, e.key, MORE.length);
    if (r === null) return;
    e.preventDefault();
    if (r === 'pick') pick(MORE[active]!);
    else if (r === 'close') close();
    else {
      setActive(r);
      onPeek(MORE[r]!);
    }
  };

  return (
    <div className="picker">
      <p className="picker-label" id="picker-label">
        <strong>Pick a world</strong> · reskins this page
      </p>
      <div className="picker-row">
        <div role="radiogroup" aria-labelledby="picker-label" className="picker-chips">
          {FEATURED.map((s, i) => (
            <button
              key={s}
              ref={(el) => {
                radios.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={s === skin}
              // Roving tabindex: the checked chip, or the first when a More worlds skin is on.
              tabIndex={i === (checked < 0 ? 0 : checked) ? 0 : -1}
              className="picker-chip"
              onClick={() => onPick(s)}
              onKeyDown={(e) => onRadioKey(i, e)}
              onPointerEnter={() => onPeek(s)}
              onFocus={() => onPeek(s)}
            >
              {s === skin && <span aria-hidden="true">✓</span>}
              <Icon name={WORLD_ICON[s]} />
              {THEMES[s].name}
            </button>
          ))}
        </div>
        <div className="picker-more">
          <button
            ref={trigger}
            type="button"
            className="picker-chip picker-trigger"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? 'more-worlds' : undefined}
            onClick={() => (open ? setOpen(false) : show())}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                show();
              }
            }}
          >
            More worlds <span aria-hidden="true">▾</span>
          </button>
          {open && (
            <>
              {/* A tap outside closes the menu (and dims the page under the phone sheet). */}
              <div className="picker-backdrop" aria-hidden="true" onClick={close} />
              <ul
                ref={list}
                id="more-worlds"
                role="listbox"
                aria-label="More worlds"
                tabIndex={-1}
                aria-activedescendant={`world-${MORE[active]}`}
                className="picker-list"
                onKeyDown={onListKey}
              >
                {MORE.map((s, i) => (
                  <li
                    key={s}
                    id={`world-${s}`}
                    role="option"
                    aria-selected={s === skin}
                    data-active={i === active}
                    onClick={() => pick(s)}
                    onPointerEnter={() => {
                      setActive(i);
                      onPeek(s);
                    }}
                  >
                    {s === skin && <span aria-hidden="true">✓</span>}
                    <Icon name={WORLD_ICON[s]} />
                    {THEMES[s].name}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
