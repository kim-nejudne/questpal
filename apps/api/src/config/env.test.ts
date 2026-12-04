import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';

describe('loadEnv', () => {
  it('defaults PORT to 3001', () => {
    expect(loadEnv({})).toEqual({ PORT: 3001 });
  });

  it('rejects a malformed PORT without echoing its value', () => {
    expect(() => loadEnv({ PORT: 'not-a-port' })).toThrow(/^Invalid environment: PORT /);
    expect(() => loadEnv({ PORT: 'not-a-port' })).not.toThrow(/not-a-port/);
  });
});
