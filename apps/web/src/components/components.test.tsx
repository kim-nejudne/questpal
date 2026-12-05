import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  applyTextScale,
  parseTextScale,
  readTextScale,
  TEXT_SCALE_KEY,
  TEXT_SCALE_SCRIPT,
} from '../lib/text-scale';
import { Button } from './button';
import { chipText, EventChip, type EventChipProps } from './event-chip';
import { HpBar } from './hp-bar';
import { CHOICE_ICON, ICON_NAMES } from './icon';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe('EventChip', () => {
  const numbered: [EventChipProps, string, string][] = [
    [{ type: 'hp', amount: -2 }, 'heart', 'HP −2'],
    [{ type: 'hp', amount: 3, hero: 'Bramble' }, 'heart', 'Bramble HP +3'],
    [{ type: 'gold', amount: 5 }, 'coin', 'Gold +5'],
    [{ type: 'token', amount: -1 }, 'star', 'Hero Token −1'],
    [{ type: 'item', item: 'Rope', amount: 1 }, 'backpack', 'Rope +1'],
    [
      { type: 'dice', roll: 14, bonus: { value: 3, stat: 'Quick' }, outcome: 'Success!' },
      'game-die',
      '14 + 3 Quick = 17 · Success!',
    ],
    [
      {
        type: 'dice',
        roll: 6,
        bonus: { value: -1, stat: 'Strong' },
        outcome: 'Miss!',
        hero: 'Wren',
      },
      'game-die',
      'Wren: 6 − 1 Strong = 5 · Miss!',
    ],
  ];

  it.each(numbered)('renders icon + word + number: %j', (props, icon, text) => {
    const out = html(<EventChip {...props} />);
    expect(out).toContain(`src="/icons/${icon}.svg"`);
    expect(out).toContain(text);
    expect(chipText(props)).toMatch(/\d/);
    expect(chipText(props)).toMatch(/[A-Za-z]/);
  });

  it('renders discovery, rejection and move chips with their icon and words', () => {
    expect(html(<EventChip type="map" place="The Old Mill" />)).toMatch(
      /icons\/map\.svg.*The Old Mill/,
    );
    expect(html(<EventChip type="reject" message="No magic gold. The rules say no!" />)).toMatch(
      /icons\/raised-hand\.svg.*No magic gold\. The rules say no!/,
    );
    const move = html(<EventChip type="move" move="Shield Up!" icon="shield" hero="Bramble" />);
    expect(move).toContain('chip-item');
    expect(move).toMatch(/icons\/shield\.svg.*Bramble: Shield Up! used/);
  });

  it('renders model-sourced words as text, never markup', () => {
    const out = html(<EventChip type="map" place={'<img src=x onerror=alert(1)>'} />);
    expect(out).not.toContain('<img src=x');
    expect(out).toContain('&lt;img');
  });

  it('needs its number at the type level', () => {
    // @ts-expect-error a gold chip without its amount does not compile
    expect(chipText({ type: 'gold' })).toContain('Gold');
    // @ts-expect-error an hp chip without its amount does not compile
    void (<EventChip type="hp" hero="Bramble" />);
  });
});

describe('Button', () => {
  it('icon buttons need an aria-label at runtime', () => {
    // @ts-expect-error icon buttons need an aria-label at the type level
    expect(() => html(<Button variant="icon" icon="speaker" />)).toThrow(/aria-label/);
    expect(() => html(<Button variant="icon" icon="speaker" aria-label="  " />)).toThrow(
      /aria-label/,
    );
    const out = html(<Button variant="icon" icon="speaker" aria-label="Read aloud" aria-pressed />);
    expect(out).toContain('aria-label="Read aloud"');
    expect(out).toContain('aria-pressed="true"');
  });

  it('labeled buttons show icon + label, and loading keeps the label behind a spinner', () => {
    expect(html(<Button icon="speech">Talk</Button>)).toMatch(/icons\/speech\.svg.*Talk/);
    const loading = html(
      <Button variant="primary" icon="check" loading>
        Ready
      </Button>,
    );
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain('disabled');
    expect(loading).toContain('spinner');
    expect(loading).not.toContain('check.svg');
    expect(loading).toContain('Ready');
  });

  it('defaults to type="button" so it never submits a form by accident', () => {
    expect(html(<Button>Go</Button>)).toContain('type="button"');
  });
});

describe('HpBar', () => {
  it('always shows the number next to the bar', () => {
    const out = html(<HpBar hp={4} max={12} />);
    expect(out).toContain('HP 4/12');
    expect(out).toContain('width:33%');
  });
});

describe('Icon set', () => {
  it('bundles an SVG for every icon name and every DM choice icon', () => {
    for (const name of [...ICON_NAMES, ...Object.values(CHOICE_ICON)]) {
      expect(existsSync(resolve(__dirname, '../../public/icons', `${name}.svg`)), name).toBe(true);
    }
    expect(existsSync(resolve(__dirname, '../../public/icons/LICENSE'))).toBe(true);
  });
});

describe('text scale', () => {
  it('accepts only 100, 125 and 150%', () => {
    expect(parseTextScale('1.25')).toBe(1.25);
    expect(parseTextScale('1.5')).toBe(1.5);
    expect(parseTextScale('2')).toBe(1);
    expect(parseTextScale(null)).toBe(1);
  });

  it('stores the size per device and sets --text-scale on the root', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    const props = new Map<string, string>();
    const root = { style: { setProperty: (k: string, v: string) => props.set(k, v) } };
    applyTextScale(1.5, root as unknown as HTMLElement, storage);
    expect(store.get(TEXT_SCALE_KEY)).toBe('1.5');
    expect(props.get('--text-scale')).toBe('1.5');
    expect(readTextScale(storage)).toBe(1.5);
  });

  it('the head script applies a saved size before paint and ignores anything else', () => {
    const run = (saved: string | null) => {
      const props = new Map<string, string>();
      const document = {
        documentElement: { style: { setProperty: (k: string, v: string) => props.set(k, v) } },
      };
      const localStorage = { getItem: (k: string) => (k === TEXT_SCALE_KEY ? saved : null) };
      new Function('document', 'localStorage', TEXT_SCALE_SCRIPT)(document, localStorage);
      return props.get('--text-scale');
    };
    expect(run('1.25')).toBe('1.25');
    expect(run('1.5')).toBe('1.5');
    expect(run('9')).toBeUndefined();
    expect(run(null)).toBeUndefined();
  });
});
