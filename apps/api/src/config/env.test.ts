import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgres://app:secret-pooled@db.example.test/questpal',
  DATABASE_URL_UNPOOLED: 'postgresql://app:secret-direct@db.example.test/questpal',
  BETTER_AUTH_SECRET: 'test-better-auth-secret-0123456789abcdef',
  COOKIE_SECRET: 'test-cookie-secret-0123456789abcdefghijkl',
  WEB_ORIGIN: 'https://questpal.example.test',
};

function message(source: Record<string, string | undefined>): string {
  try {
    loadEnv(source);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('loadEnv did not throw');
}

describe('loadEnv', () => {
  it('parses a valid environment, defaulting PORT to 3001 and leaving optional keys unset', () => {
    const env = loadEnv(valid);
    expect(env).toMatchObject({ ...valid, PORT: 3001 });
    expect(env.ANTHROPIC_API_KEY_DEMO).toBeUndefined();
  });

  it('takes PGLITE_FLAGS_ON as comma-separated flag names', () => {
    expect(loadEnv({ ...valid, PGLITE_FLAGS_ON: 'demo_enabled' }).PGLITE_FLAGS_ON).toBe(
      'demo_enabled',
    );
    expect(message({ ...valid, PGLITE_FLAGS_ON: 'demo_enabled; rm' })).toBe(
      'Invalid environment: PGLITE_FLAGS_ON must be comma-separated flag names',
    );
  });

  it('accepts pglite://memory and pglite://<dir> database URLs', () => {
    expect(loadEnv({ ...valid, DATABASE_URL: 'pglite://memory' }).DATABASE_URL).toBe(
      'pglite://memory',
    );
    expect(
      loadEnv({ ...valid, DATABASE_URL_UNPOOLED: 'pglite://.pglite' }).DATABASE_URL_UNPOOLED,
    ).toBe('pglite://.pglite');
  });

  it('treats an empty value as unset, so .env.example blanks stay optional', () => {
    expect(
      loadEnv({ ...valid, ANTHROPIC_API_KEY_DEMO: '', NTFY_TOPIC: '' }).NTFY_TOPIC,
    ).toBeUndefined();
  });

  for (const name of Object.keys(valid)) {
    it(`a missing ${name} throws "Invalid environment: ${name} is required"`, () => {
      expect(message({ ...valid, [name]: undefined })).toBe(
        `Invalid environment: ${name} is required`,
      );
      expect(message({ ...valid, [name]: '' })).toBe(`Invalid environment: ${name} is required`);
    });
  }

  const malformed: [string, string][] = [
    ['DATABASE_URL', 'mysql://app:hunter2-db@db.example.test/questpal'],
    ['DATABASE_URL_UNPOOLED', 'not a url hunter2'],
    ['BETTER_AUTH_SECRET', 'hunter2-short'],
    ['COOKIE_SECRET', 'hunter2-short'],
    ['WEB_ORIGIN', 'https://hunter2.example.test/path'],
    ['PORT', 'hunter2'],
    ['PORT', '70000'],
  ];
  for (const [name, value] of malformed) {
    it(`a malformed ${name} (${value}) throws the exact message without the value`, () => {
      const msg = message({ ...valid, [name]: value });
      expect(msg).toMatch(new RegExp(`^Invalid environment: ${name} (must|is) `));
      expect(msg).not.toContain('hunter2');
      expect(msg).not.toContain(value);
    });
  }

  it('LLM_MODE defaults to fake, accepts live, and rejects anything else without quoting it', () => {
    expect(loadEnv(valid).LLM_MODE).toBe('fake');
    expect(loadEnv({ ...valid, LLM_MODE: 'live' }).LLM_MODE).toBe('live');
    expect(message({ ...valid, LLM_MODE: 'real-ish' })).toBe(
      'Invalid environment: LLM_MODE must be fake or live',
    );
  });
});
