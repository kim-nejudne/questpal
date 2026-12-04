import { describe, expect, it } from 'vitest';
import { startupMessage } from './startup-message.js';

describe('startupMessage', () => {
  it('keeps an env error whole (it never holds a value)', () => {
    const msg =
      'Invalid environment: DATABASE_URL must be a postgres:// URL, pglite://memory or pglite://<dir>';
    expect(startupMessage(new Error(msg))).toBe(msg);
  });

  it('adds the driver cause and blanks a URL with credentials', () => {
    const cause = Object.assign(new Error('connect to postgres://app:hunter2@db.test/x failed'), {
      code: 'ECONNREFUSED',
    });
    const msg = startupMessage(new Error('Failed query: select 1\nparams: ', { cause }));
    expect(msg).toBe('Failed query: select 1 params: ECONNREFUSED connect to <url> failed');
    expect(msg).not.toContain('hunter2');
  });

  it('blanks the configured URLs, bare user:pass@host and password= fragments', () => {
    const url = 'pglite://some-dir-hunter2';
    const msg = startupMessage(
      new Error(`open ${url} failed; tried app:hunter2@db.test:5432 with password=hunter2`),
      [url],
    );
    expect(msg).not.toContain('hunter2');
  });
});
