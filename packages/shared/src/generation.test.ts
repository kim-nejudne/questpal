import { describe, expect, it } from 'vitest';
import { generationPhases, type GenerationStep } from './generation.js';

const step = (
  name: GenerationStep['step'],
  status: GenerationStep['status'] = 'ok',
): GenerationStep => ({
  step: name,
  status,
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  latencyMs: 0,
});
const states = (steps: GenerationStep[], status: Parameters<typeof generationPhases>[1]) =>
  generationPhases(steps, status).map((p) => `${p.phase}:${p.state}`);

describe('generationPhases (§4.4 Outline → World → Chapters → Rules check → Safety review)', () => {
  it('a run past the gate is writing its outline, the rest waiting', () => {
    expect(states([step('gate', 'skipped')], 'running')).toEqual([
      'outline:active',
      'world:waiting',
      'chapters:waiting',
      'rules:waiting',
      'safety:waiting',
    ]);
  });

  it('world and chapters are one expansion call, so they are written and finish together', () => {
    const outlined = [step('gate'), step('outline')];
    expect(states(outlined, 'running').slice(0, 3)).toEqual([
      'outline:done',
      'world:active',
      'chapters:active',
    ]);
    expect(states([...outlined, step('expansion')], 'expanded').slice(1, 4)).toEqual([
      'world:done',
      'chapters:done',
      'rules:active',
    ]);
  });

  it('checks and repairs are the rules check until the first review; a later repair is safety', () => {
    const checked = [
      step('gate'),
      step('outline'),
      step('expansion'),
      step('validate', 'failed'),
      step('repair'),
      step('validate'),
      step('balance'),
    ];
    expect(states(checked, 'expanded').slice(3)).toEqual(['rules:active', 'safety:waiting']);
    expect(states([...checked, step('review'), step('repair')], 'expanded').slice(3)).toEqual([
      'rules:done',
      'safety:active',
    ]);
    expect(states([...checked, step('review')], 'stored').every((s) => s.endsWith(':done'))).toBe(
      true,
    );
  });

  it('a run that ends early stops at the phase it was in', () => {
    const failed = [step('gate'), step('outline'), step('expansion'), step('validate', 'failed')];
    expect(states(failed, 'failed').slice(2)).toEqual([
      'chapters:done',
      'rules:stopped',
      'safety:waiting',
    ]);
    expect(states([step('gate'), step('outline', 'failed')], 'failed')[0]).toBe('outline:stopped');
    // A kill switch between steps: the next phase never started.
    expect(states([step('gate'), step('outline')], 'paused').slice(0, 3)).toEqual([
      'outline:done',
      'world:stopped',
      'chapters:stopped',
    ]);
  });
});
