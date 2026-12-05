import { monsterBand, type Campaign } from '@questpal/shared';
import { describe, expect, test } from 'vitest';
import { keep } from './dragonfall.fixture.js';
import { autoTune, balanceReport, simulateEncounter, tuneSteps } from './simulate.js';

// One encounter of Dragonfall Keep with one monster's numbers changed.
const only = (
  encounterId: string,
  monsterId: string,
  numbers: Partial<Campaign['monsters'][number]>,
) => ({
  ...keep,
  encounters: keep.encounters.filter((e) => e.id === encounterId),
  monsters: keep.monsters.map((m) => (m.id === monsterId ? { ...m, ...numbers } : m)),
});

describe('simulateEncounter', () => {
  test('the same seed gives the same win rate and rounds', () => {
    const a = simulateEncounter(keep, 'e-pie-goblins', { seed: 7 });
    expect(simulateEncounter(keep, 'e-pie-goblins', { seed: 7 })).toEqual(a);
    expect(a.fights).toBe(1000);
    // Pinned so a rules change that moves the balance shows up here.
    expect(simulateEncounter(keep, 'e-pie-goblins')).toEqual({
      fights: 1000,
      wins: 868,
      winRate: 0.868,
      avgRounds: 2.879,
    });
  });

  test('an unknown encounter is an error', () => {
    expect(() => simulateEncounter(keep, 'nope')).toThrow(/no encounter nope/);
  });
});

describe('Dragonfall Keep', () => {
  test(
    'every encounter sits inside its target, so auto-tune changes nothing',
    { timeout: 60_000 },
    () => {
      const tuned = autoTune(keep);
      expect(tuned.changes).toEqual([]);
      expect(tuned.ok).toBe(true);
      expect(tuned.inTargetBefore).toBe(keep.encounters.length);
      expect(tuned.campaign).toBe(keep);
      const rate = Object.fromEntries(tuned.report.map((r) => [r.encounterId, r.winRate]));
      expect(rate).toEqual({
        'e-pie-goblins': 0.868,
        'e-bramble-wolves': 0.964,
        'e-bat-swarm': 0.99,
        'e-grumbold': 0.722,
        'e-mudbelly-toll': 0.948,
        'e-skeleton-gate': 0.815,
        'e-enchanted-armor': 1,
        'e-tower-top': 0.104,
      });
      // Rounds are reported against each age group's fight length (§2.2).
      const goblins = tuned.report.find((r) => r.encounterId === 'e-pie-goblins')!;
      expect(goblins.rounds['6-8']).toEqual({ min: 2, max: 3, ok: true });
      expect(goblins.rounds['9-10']).toEqual({ min: 3, max: 5, ok: false });
    },
  );
});

describe('autoTune', () => {
  test(
    'moves a too-hard fight inside the band, staying inside the stat bands',
    { timeout: 60_000 },
    () => {
      const hard = only('e-bramble-wolves', 'bramble-wolf', { hp: 10, damage: 3 });
      const [before] = balanceReport(hard);
      expect(before!.winRate).toBeLessThan(0.75);
      const tuned = autoTune(hard);
      expect(tuned.ok).toBe(true);
      expect(tuned.inTargetBefore).toBe(0); // §8's before: the fight missed its target as written
      expect(tuned.report[0]!.winRate).toBeGreaterThanOrEqual(0.75);
      expect(tuned.changes.length).toBeGreaterThan(0);
      const band = monsterBand(2, false);
      for (const c of tuned.changes) {
        expect(c.monsterId).toBe('bramble-wolf');
        expect(c.to).toBe(c.from - 1);
        expect(c.to).toBeGreaterThanOrEqual(band[c.field].min);
      }
      expect(hard.monsters.find((m) => m.id === 'bramble-wolf')!.hp).toBe(10); // the input is untouched
    },
  );

  test('makes a too-easy boss harder, up to its band', { timeout: 60_000 }, () => {
    const easy = only('e-grumbold', 'grumbold', { hit: 2, damage: 2 });
    expect(balanceReport(easy)[0]!.winRate).toBeGreaterThan(0.97);
    const tuned = autoTune(easy);
    expect(tuned.ok).toBe(true);
    expect(tuned.changes.length).toBeGreaterThan(0);
    const band = monsterBand(3, true);
    for (const c of tuned.changes) {
      expect(c.to).toBe(c.from + 1);
      expect(c.to).toBeLessThanOrEqual(band[c.field].max);
    }
  });

  test("tuneSteps pauses after every simulation and ends with autoTune's result", () => {
    const hard = only('e-bramble-wolves', 'bramble-wolf', { hp: 10, damage: 3 });
    const opts = { fights: 100 };
    const steps = tuneSteps(hard, opts);
    let pauses = 0;
    let r = steps.next();
    while (!r.done) {
      pauses++;
      r = steps.next();
    }
    const tuned = autoTune(hard, opts);
    expect(r.value).toEqual(tuned);
    // One per encounter at the start, then per candidate step and per re-check of a tuned step.
    expect(pauses).toBeGreaterThan(tuned.changes.length * 2);
  });

  test('stops after maxSteps and reports the fight still out of band', () => {
    const hard = only('e-bramble-wolves', 'bramble-wolf', { hp: 10, damage: 3 });
    const tuned = autoTune(hard, { fights: 200, maxSteps: 0 });
    expect(tuned.changes).toEqual([]);
    expect(tuned.campaign).toBe(hard);
    expect(tuned.ok).toBe(false);
    expect(tuned.report[0]!.ok).toBe(false);
  });

  test('skips a fight no number can fix and tunes the next one', { timeout: 60_000 }, () => {
    // An invulnerable Ember alone is never hit, so the fight is won at once: a boss too easy with nothing to tune.
    const ember = {
      id: 'e-ember',
      chapterId: 'ch5',
      monsters: [{ monsterId: 'ember', count: 1 }],
      difficulty: 'boss' as const,
      alternativeSolutions: [],
    };
    const hard = only('e-bramble-wolves', 'bramble-wolf', { hp: 10, damage: 3 });
    const tuned = autoTune({ ...hard, encounters: [ember, ...hard.encounters] });
    expect(tuned.report[0]).toMatchObject({ encounterId: 'e-ember', winRate: 1, ok: false });
    expect(tuned.report[1]).toMatchObject({ encounterId: 'e-bramble-wolves', ok: true });
    expect(tuned.ok).toBe(false);
    expect(tuned.changes.every((c) => c.monsterId === 'bramble-wolf')).toBe(true);
  });
});
