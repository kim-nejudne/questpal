import type { DemoRollResult } from '@questpal/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RollCard, rollLine, type RollUi } from './roll-card';

const idle: RollUi = {
  stat: 'quick',
  bonus: 3,
  advantage: false,
  rolling: false,
  result: null,
  chips: [],
  offer: false,
  slipped: false,
};
const roll = (
  d20: number,
  over: Partial<NonNullable<DemoRollResult['check']>> = {},
  dice = [d20],
): DemoRollResult => ({
  // prettier-ignore
  rollId: 'r1',
  dice,
  d20,
  check: { stat: 'quick', bonus: 3, total: d20 + 3, target: 13, success: d20 + 3 >= 13, natural: null, ...over }, // prettier-ignore
});
const noop = () => {};
const html = (ui: RollUi) =>
  renderToStaticMarkup(
    <RollCard ui={ui} reducedMotion={false} onRoll={noop} onReroll={noop} onDone={noop} />,
  );
const text = (ui: RollUi) => html(ui).replace(/<[^>]+>/g, '');

describe('RollCard', () => {
  it('never renders the target before the result: idle, advantage, or tumbling (a reroll included)', () => {
    for (const ui of [
      idle,
      { ...idle, advantage: true },
      { ...idle, rolling: true },
      // A reroll tumbles while the last result is still held: its target stays hidden too.
      { ...idle, rolling: true, result: roll(4) },
    ]) {
      expect(text(ui)).not.toContain('Need');
      expect(text(ui)).not.toContain('13');
      expect(text(ui)).toContain('Roll d20 + Quick (+3)');
    }
    expect(text({ ...idle, result: roll(14) })).toContain('Need 13');
  });

  it('lands on the result as text, then the target', () => {
    expect(text({ ...idle, result: roll(14) })).toContain('14 + 3 Quick = 17 · Need 13 · Success!');
    expect(rollLine(roll(4))).toBe('4 + 3 Quick = 7 · Need 13 · Not this time');
    expect(rollLine(roll(9, { stat: 'clever', bonus: -1, total: 8 }))).toBe('9 − 1 Clever = 8 · Need 13 · Not this time'); // prettier-ignore
  });

  it('a natural 20 bursts and says Amazing!; a natural 1 wobbles and says something silly', () => {
    const amazing = html({ ...idle, result: roll(20, { natural: 'amazing' }) });
    expect(amazing).toContain('roll-amazing');
    expect(amazing).toContain('Amazing!');
    const silly = html({ ...idle, result: roll(1, { natural: 'silly' }) });
    expect(silly).toContain('roll-silly');
    expect(silly).toContain('Oops, something silly!');
  });

  it('advantage shows two dice with the lower one grayed', () => {
    expect(html({ ...idle, advantage: true }).match(/class="die"/g)).toHaveLength(2);
    const landed = html({ ...idle, advantage: true, result: roll(15, {}, [5, 15]) });
    expect(landed.match(/class="die die-low"/g)).toHaveLength(1);
    expect(landed).toMatch(/class="die die-low"[^]*?>5<\/text>/);
    // A tie grays the second.
    expect(html({ ...idle, result: roll(8, {}, [8, 8]) }).match(/die-low/g)).toHaveLength(1);
  });

  it('offers the Hero Token reroll only after a failed roll that can be rerolled', () => {
    expect(text({ ...idle, result: roll(4), offer: true })).toContain(
      'Use a Hero Token to reroll?',
    );
    expect(text({ ...idle, result: roll(4) })).not.toContain('reroll');
  });

  it('tumbles only without reduced motion', () => {
    const tumbling = { ...idle, rolling: true };
    expect(html(tumbling)).toContain('roll-tumble');
    expect(
      renderToStaticMarkup(
        <RollCard ui={tumbling} reducedMotion onRoll={noop} onReroll={noop} onDone={noop} />,
      ),
    ).not.toContain('roll-tumble');
  });
});
