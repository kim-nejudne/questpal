// Checks: request_check, roll and resolve_check (spec §7.5, §7.6; Handbook "Trying something").
import { describe, expect, it } from 'vitest';
import { apply, type ApplyResult, type Command, type GameEvent } from './apply.js';
import { twoHeroes } from './dragonfall.fixture.js';
import { fixedRng, seededRng, type Rng } from './rng.js';
import type { GameState } from './state.js';

const noDice: Rng = () => {
  throw new Error('no die should be rolled');
};

function ok(r: ApplyResult): { state: GameState; events: GameEvent[] } {
  if ('rejected' in r) throw new Error(`rejected: ${r.rejected}`);
  return r;
}

/** Requests a check for one hero, rolls the given d20(s) and resolves it. */
function check(
  state: GameState,
  heroId: string,
  cmd: Partial<Command & { type: 'request_check' }>,
  ...d20s: number[]
) {
  const requested = ok(
    apply(
      state,
      {
        type: 'request_check',
        heroIds: [heroId],
        stat: 'strong',
        difficulty: 'normal',
        reason: 'Push the cart',
        ...cmd,
      },
      noDice,
    ),
  );
  const rolled = ok(apply(requested.state, { type: 'roll', heroId }, fixedRng(...d20s)));
  const roll = rolled.events.find((e) => e.type === 'rolled');
  if (roll?.type !== 'rolled') throw new Error('no roll');
  const resolved = ok(
    apply(rolled.state, { type: 'resolve_check', heroId, rollId: roll.rollId }, noDice),
  );
  const result = resolved.events[0];
  if (result?.type !== 'check_resolved') throw new Error('not resolved');
  return { state: resolved.state, rollId: roll.rollId, roll, result };
}

describe('request_check', () => {
  it('resolves an easy check as a success with no roll ("Easy: it just happens")', () => {
    const r = ok(
      apply(
        twoHeroes(),
        {
          type: 'request_check',
          heroIds: ['pip', 'mira'],
          stat: 'clever',
          difficulty: 'easy',
          reason: 'Read the sign',
        },
        noDice,
      ),
    );
    expect(r.events).toEqual([
      expect.objectContaining({
        type: 'check_resolved',
        heroId: 'pip',
        success: true,
        rollId: null,
        d20: null,
      }),
      expect.objectContaining({
        type: 'check_resolved',
        heroId: 'mira',
        success: true,
        rollId: null,
        d20: null,
      }),
    ]);
    expect(r.state.pendingChecks).toEqual({});
  });

  it.each([
    ['9-10', 'normal', 10],
    ['9-10', 'hard', 15],
    ['11-12', 'normal', 10],
    ['11-12', 'hard', 15],
    ['6-8', 'normal', 8],
    ['6-8', 'hard', 12],
  ] as const)('sets the %s %s target to %i', (ageGroup, difficulty, target) => {
    const r = ok(
      apply(
        twoHeroes(ageGroup),
        {
          type: 'request_check',
          heroIds: ['pip'],
          stat: 'strong',
          difficulty,
          reason: 'Lift the gate',
        },
        noDice,
      ),
    );
    expect(r.events[0]).toMatchObject({ type: 'check_requested', heroId: 'pip', target });
    expect(r.state.pendingChecks.pip).toMatchObject({ target, stat: 'strong' });
  });

  it.each([
    ['6-8', 'normal', 6],
    ['6-8', 'hard', 10],
    ['9-10', 'normal', 8],
    ['11-12', 'hard', 13],
  ] as const)(
    'an extra-gentle %s %s check moves one step down to %i',
    (ageGroup, difficulty, target) => {
      const r = ok(
        apply(
          twoHeroes(ageGroup),
          { type: 'request_check', heroIds: ['pip'], stat: 'strong', difficulty, reason: 'Lift the gate', gentle: true }, // prettier-ignore
          noDice,
        ),
      );
      expect(r.events[0]).toMatchObject({ type: 'check_requested', target });
      expect(r.state.pendingChecks.pip).toMatchObject({ target });
    },
  );

  it('rejects a check for a knocked-out hero', () => {
    const state = twoHeroes();
    state.heroes[1]!.hp = 0;
    const r = apply(
      state,
      {
        type: 'request_check',
        heroIds: ['pip', 'mira'],
        stat: 'quick',
        difficulty: 'normal',
        reason: 'Dodge',
      },
      noDice,
    );
    expect(r).toEqual({ rejected: 'hero_knocked_out', reason: expect.any(String) });
  });

  it('rejects a check for an unknown hero', () => {
    const r = apply(
      twoHeroes(),
      {
        type: 'request_check',
        heroIds: ['ghost'],
        stat: 'quick',
        difficulty: 'normal',
        reason: 'Dodge',
      },
      noDice,
    );
    expect(r).toMatchObject({ rejected: 'unknown_hero' });
  });
});

describe('check resolution: d20 + stat vs target', () => {
  it('succeeds when the total meets the target (Knight Strong +3, roll 7 → 10 vs 10)', () => {
    const { result } = check(twoHeroes(), 'pip', {}, 7);
    expect(result).toMatchObject({ d20: 7, total: 10, target: 10, success: true, natural: null });
  });

  it('fails one short of the target (Wizard Strong +0, roll 9 → 9 vs 10)', () => {
    const { result } = check(twoHeroes(), 'mira', {}, 9);
    expect(result).toMatchObject({ total: 9, success: false });
  });

  it('adds the requested stat (Wizard Clever +3 on a hard spell: 12 → 15 vs 15)', () => {
    const { result } = check(twoHeroes(), 'mira', { stat: 'clever', difficulty: 'hard' }, 12);
    expect(result).toMatchObject({ stat: 'clever', total: 15, target: 15, success: true });
  });

  it('rolls two d20s and keeps the higher one with advantage', () => {
    const { roll, result } = check(twoHeroes(), 'mira', { advantage: true }, 4, 17);
    expect(roll.dice).toEqual([4, 17]);
    expect(result).toMatchObject({ d20: 17, total: 17, success: true });
  });

  it('marks a natural 20 as amazing and a natural 1 as silly', () => {
    expect(check(twoHeroes(), 'pip', {}, 20).result.natural).toBe('amazing');
    const silly = check(twoHeroes(), 'pip', {}, 1).result;
    expect(silly).toMatchObject({ natural: 'silly', success: false });
  });

  it('clears the pending check once resolved', () => {
    expect(check(twoHeroes(), 'pip', {}, 5).state.pendingChecks).toEqual({});
  });

  it('gives the same result for the same seed', () => {
    const run = () => {
      const s = ok(
        apply(
          twoHeroes(),
          {
            type: 'request_check',
            heroIds: ['pip'],
            stat: 'quick',
            difficulty: 'hard',
            reason: 'Jump',
            advantage: true,
          },
          noDice,
        ),
      ).state;
      return ok(apply(s, { type: 'roll', heroId: 'pip' }, seededRng(42))).events;
    };
    expect(run()).toEqual(run());
  });
});

describe('roll and rollId', () => {
  it('rejects a reused rollId', () => {
    const { state, rollId } = check(twoHeroes(), 'pip', {}, 12);
    const again = ok(
      apply(
        state,
        {
          type: 'request_check',
          heroIds: ['pip'],
          stat: 'strong',
          difficulty: 'normal',
          reason: 'Again',
        },
        noDice,
      ),
    ).state;
    expect(apply(again, { type: 'resolve_check', heroId: 'pip', rollId }, noDice)).toMatchObject({
      rejected: 'roll_already_used',
    });
  });

  it("rejects resolving another hero's roll", () => {
    let state = ok(
      apply(
        twoHeroes(),
        {
          type: 'request_check',
          heroIds: ['pip', 'mira'],
          stat: 'quick',
          difficulty: 'normal',
          reason: 'Run',
        },
        noDice,
      ),
    ).state;
    const rolled = ok(apply(state, { type: 'roll', heroId: 'pip' }, fixedRng(10)));
    state = rolled.state;
    const rollId = (rolled.events[0] as { rollId: string }).rollId;
    expect(apply(state, { type: 'resolve_check', heroId: 'mira', rollId }, noDice)).toMatchObject({
      rejected: 'not_your_roll',
    });
  });

  it('rejects a second roll for the same check, so nobody keeps the best roll', () => {
    const requested = ok(
      apply(
        twoHeroes(),
        {
          type: 'request_check',
          heroIds: ['pip'],
          stat: 'quick',
          difficulty: 'hard',
          reason: 'Leap',
        },
        noDice,
      ),
    ).state;
    const once = ok(apply(requested, { type: 'roll', heroId: 'pip' }, fixedRng(2))).state;
    expect(apply(once, { type: 'roll', heroId: 'pip' }, fixedRng(20))).toMatchObject({
      rejected: 'roll_already_made',
    });
  });

  it('rejects a roll left over from a check that was replaced', () => {
    const first = ok(
      apply(
        twoHeroes(),
        {
          type: 'request_check',
          heroIds: ['pip'],
          stat: 'quick',
          difficulty: 'normal',
          reason: 'Run',
        },
        noDice,
      ),
    ).state;
    const rolled = ok(apply(first, { type: 'roll', heroId: 'pip' }, fixedRng(19)));
    const staleId = (rolled.events[0] as { rollId: string }).rollId;
    const second = ok(
      apply(
        rolled.state,
        {
          type: 'request_check',
          heroIds: ['pip'],
          stat: 'clever',
          difficulty: 'hard',
          reason: 'Riddle',
          advantage: true,
        },
        noDice,
      ),
    ).state;
    expect(
      apply(second, { type: 'resolve_check', heroId: 'pip', rollId: staleId }, noDice),
    ).toMatchObject({
      rejected: 'not_this_check',
    });
    // The new check still gets its own roll, with advantage.
    expect(
      ok(apply(second, { type: 'roll', heroId: 'pip' }, fixedRng(3, 8))).events[0],
    ).toMatchObject({ dice: [3, 8] });
  });

  it('rejects an unknown rollId', () => {
    const state = ok(
      apply(
        twoHeroes(),
        {
          type: 'request_check',
          heroIds: ['pip'],
          stat: 'quick',
          difficulty: 'normal',
          reason: 'Run',
        },
        noDice,
      ),
    ).state;
    expect(
      apply(state, { type: 'resolve_check', heroId: 'pip', rollId: 'r99' }, noDice),
    ).toMatchObject({
      rejected: 'unknown_roll',
    });
  });

  it('rejects a roll with nothing to roll for', () => {
    expect(apply(twoHeroes(), { type: 'roll', heroId: 'pip' }, fixedRng(3))).toMatchObject({
      rejected: 'no_check_pending',
    });
  });

  it('rejects a roll by a knocked-out hero', () => {
    const state = ok(
      apply(
        twoHeroes(),
        {
          type: 'request_check',
          heroIds: ['pip'],
          stat: 'quick',
          difficulty: 'normal',
          reason: 'Run',
        },
        noDice,
      ),
    ).state;
    state.heroes[0]!.hp = 0;
    expect(apply(state, { type: 'roll', heroId: 'pip' }, fixedRng(3))).toMatchObject({
      rejected: 'hero_knocked_out',
    });
  });

  it('does not change the state it was given', () => {
    const state = twoHeroes();
    const before = structuredClone({ ...state, campaign: null });
    check(state, 'pip', {}, 12);
    expect({ ...state, campaign: null }).toEqual(before);
  });
});

describe('rejections', () => {
  it('carry a stable snake_case code and a short sentence', () => {
    const r = apply(twoHeroes(), { type: 'roll', heroId: 'nobody' }, noDice);
    expect(r).toEqual({ rejected: 'unknown_hero', reason: "We can't find that hero." });
  });
});
