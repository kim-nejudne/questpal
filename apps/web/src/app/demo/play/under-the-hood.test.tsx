import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Story, type StoryTurn } from './story';
import { argSummary, kilo, memoryText, modelName, ms, usd } from './under-the-hood';

describe('🔧 panel numbers', () => {
  it('formats tokens, times, cost and model names like the mock', () => {
    expect(kilo(280)).toBe('280');
    expect(kilo(3100)).toBe('3.1k');
    expect(ms(410)).toBe('410 ms');
    expect(ms(1240)).toBe('1.2 s');
    expect(ms(null)).toBe('–');
    expect(usd(0.0042)).toBe('$0.004');
    expect(usd(0.0002)).toBe('<$0.001');
    expect(usd(0)).toBe('$0.000');
    expect(modelName('claude-sonnet-5-5')).toBe('sonnet-5.5');
  });

  it("shows the memory block's RAG mode and the retrieved fact ids (§7.8)", () => {
    expect(memoryText({ mode: 'all', tokens: 3100, facts: 1, total: 1, factIds: ['0a1b2c3d-0000'] })).toBe('all memory, 3.1k tokens · 1 fact · 0a1b2c3d'); // prettier-ignore
    expect(memoryText({ mode: 'all', tokens: 0, facts: 0, total: 0, factIds: [] })).toBe('all memory, 0 tokens · 0 facts'); // prettier-ignore
    expect(memoryText({ mode: 'top', tokens: 900, facts: 8, total: 41, factIds: ['aaaaaaaa-1', 'bbbbbbbb-2'] })).toBe('top 8 of 41 facts · aaaaaaaa bbbbbbbb'); // prettier-ignore
    expect(memoryText(null)).toBe('not recorded');
  });

  it('collapses args to their values, with hero ids as names', () => {
    expect(argSummary({ heroId: 'h1', delta: 1000 }, { h1: 'Wren' })).toBe('{ Wren, 1000 }');
    expect(argSummary({ heroIds: ['h1', 'h2'] }, { h1: 'Wren', h2: 'Bramble' })).toBe('{ Wren, Bramble }'); // prettier-ignore
    expect(argSummary({ delta: 1000, heroId: 'h1' }, { h1: 'Wren' })).toBe('{ Wren, 1000 }');
    expect(argSummary({}, {})).toBe('{ }');
  });
});

describe('chips jump to their tool call only while the panel is open', () => {
  const turn: StoryTurn = {
    turnId: 't1',
    parts: [
      { text: 'A coin! ' },
      { chips: [{ type: 'gold', amount: 1, tool: 'change_gold' }, { type: 'reject', message: 'No magic gold. The rules say no!', tool: 'change_gold' }] }, // prettier-ignore
    ],
  };
  const html = (onChip?: () => void) =>
    renderToStaticMarkup(
      <Story turns={[turn]} live={null} waitingText="…" reducedMotion={false} onChip={onChip} />,
    );

  it('closed: chips are plain labels', () => {
    expect(html()).not.toContain('<button type="button" class="chip');
  });

  it('open: each chip is a button named for its jump', () => {
    const out = html(() => {});
    expect(out).toContain('aria-label="Gold +1: show its tool call"');
    expect(out).toContain('aria-label="No magic gold. The rules say no!: show its tool call"');
  });

  it('a chip with no tool (a roll) or a turn not yet stored stays a label', () => {
    const out = renderToStaticMarkup(
      <Story
        turns={[{ parts: [{ chips: [{ type: 'gold', amount: 1, tool: 'change_gold' }] }] }, { turnId: 't2', parts: [{ chips: [{ type: 'dice', roll: 12, outcome: 'Success!' }] }] }]} // prettier-ignore
        live={null}
        waitingText="…"
        reducedMotion={false}
        onChip={() => {}}
      />,
    );
    expect(out).not.toContain('show its tool call');
  });
});
