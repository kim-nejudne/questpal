import { describe, expect, it } from 'vitest';
import { estimateTokens, loadPrompt, OUTPUT_SCHEMAS, parsePrompt, PROMPT_NAMES } from './index.js';

const file = (body: string, version = 1) => `---\nname: t\nversion: ${version}\n---\n\n${body}`;

describe('parsePrompt', () => {
  it('changes the hash when the text changes', () => {
    expect(parsePrompt(file('Roll a d20.')).hash).not.toBe(parsePrompt(file('Roll a d6.')).hash);
  });

  it('keeps the hash when only whitespace at the end changes', () => {
    const base = parsePrompt(file('Roll a d20.\n'));
    expect(parsePrompt(file('Roll a d20.')).hash).toBe(base.hash);
    expect(parsePrompt(file('Roll a d20.\n\n  \n\t')).hash).toBe(base.hash);
    expect(base.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(parsePrompt(file('Roll a d20.').replaceAll('\n', '\r\n')).hash).toBe(base.hash);
  });

  it('changes the hash when the version changes', () => {
    expect(parsePrompt(file('Roll a d20.', 2)).hash).not.toBe(
      parsePrompt(file('Roll a d20.')).hash,
    );
  });

  it('rejects a file without front matter, a name or a version', () => {
    expect(() => parsePrompt('Roll a d20.')).toThrow(/front matter/);
    expect(() => parsePrompt('---\nversion: 1\n---\nx')).toThrow(/name/);
    expect(() => parsePrompt('---\nname: t\n---\nx')).toThrow(/version/);
    expect(() => parsePrompt('---\nname: t\nversion: 1.5\n---\nx')).toThrow(/version/);
    expect(() => parsePrompt('---\nname: t\nversion 1\n---\nx')).toThrow(/front matter line/);
  });
});

describe('prompt files', () => {
  it.each(PROMPT_NAMES)('%s has its name and a version', (name) => {
    const p = loadPrompt(name);
    expect(p.name).toBe(name);
    expect(p.version).toBeGreaterThanOrEqual(1);
    expect(p.text.length).toBeGreaterThan(0);
  });

  it('keeps dm-core under 2K tokens by estimate', () => {
    expect(estimateTokens(loadPrompt('dm-core').text)).toBeLessThan(2000);
  });

  it.each(Object.entries(OUTPUT_SCHEMAS))(
    '%s states an example its schema accepts',
    (name, schema) => {
      const examples = [
        ...loadPrompt(name as keyof typeof OUTPUT_SCHEMAS).text.matchAll(/```json\n([\s\S]*?)```/g),
      ];
      expect(examples).toHaveLength(1);
      expect(schema.safeParse(JSON.parse(examples[0]![1]!)).success).toBe(true);
    },
  );

  it('gives every prompt except dm-core an output schema', () => {
    expect(Object.keys(OUTPUT_SCHEMAS).sort()).toEqual(
      PROMPT_NAMES.filter((n) => n !== 'dm-core').sort(),
    );
  });
});
