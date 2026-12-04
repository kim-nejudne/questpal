// The engine's only source of randomness, passed into apply() (spec §7.6). Production uses
// crypto (apps/api/src/game/rng.ts); tests and the balance simulation use seededRng.

/** Returns a whole number from 1 to `sides`, like rolling a die. */
export type Rng = (sides: number) => number;

/** Deterministic die roller (mulberry32): the same seed always gives the same rolls. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return (sides) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const unit = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return Math.floor(unit * sides) + 1;
  };
}

/** A die that returns these values in order: for tests that need an exact roll. */
export function fixedRng(...values: number[]): Rng {
  let i = 0;
  return (sides) => {
    const v = values[i++];
    if (v === undefined || v < 1 || v > sides)
      throw new Error(`fixedRng: no d${sides} value at ${i - 1}`);
    return v;
  };
}
