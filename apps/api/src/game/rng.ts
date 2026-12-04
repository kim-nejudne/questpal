// The production die for the rules engine (spec §7.6): unbiased crypto, never Math.random.
// Same shape as @questpal/rules' `Rng`; the rules package can't use crypto (it stays pure).
import { randomInt } from 'node:crypto';

export const cryptoRng = (sides: number): number => randomInt(1, sides + 1);
