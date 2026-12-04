import { describe, expect, it } from 'vitest';
import { cryptoRng } from './rng.js';

describe('cryptoRng', () => {
  it('rolls whole numbers from 1 to the number of sides, reaching both ends', () => {
    const rolls = Array.from({ length: 2000 }, () => cryptoRng(6));
    expect(rolls.every((r) => Number.isInteger(r) && r >= 1 && r <= 6)).toBe(true);
    expect(new Set(rolls)).toEqual(new Set([1, 2, 3, 4, 5, 6]));
  });
});
