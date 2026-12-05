import { describe, expect, it } from 'vitest';
import { JOIN_PROBLEM, joinProblem, tokenFromHash } from './join';

describe('join problems', () => {
  it('turns a refused preview or join into one of four fixed messages', () => {
    expect(joinProblem({ status: 404, body: { error: 'no_table' } })).toBe('wrong');
    expect(joinProblem({ status: 400, body: { error: 'invalid_body' } })).toBe('wrong');
    expect(joinProblem({ status: 429, body: { error: 'too_many_joins' } })).toBe('too-many');
    expect(joinProblem({ status: 409, body: { error: 'seat_taken' } })).toBe('taken');
    expect(joinProblem({ status: 500, body: null })).toBe('offline');
    expect(joinProblem(null)).toBe('offline');
    for (const text of Object.values(JOIN_PROBLEM)) expect(text).toMatch(/[.!]$/);
  });

  it('reads the QR’s 128-bit token from the hash and ignores anything else', () => {
    const token = 'abcDEF012345_-xyzXYZ01';
    expect(tokenFromHash(`#${token}`)).toBe(token);
    expect(tokenFromHash('')).toBeUndefined();
    expect(tokenFromHash('#short')).toBeUndefined();
    expect(tokenFromHash(`#${token}x`)).toBeUndefined();
  });
});
