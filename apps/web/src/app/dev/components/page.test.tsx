import { afterEach, describe, expect, it, vi } from 'vitest';
import ComponentsPage from './page';

describe('/dev/components', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is a 404 on the production deploy', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(() => ComponentsPage()).toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
  });

  it('renders locally, in CI and in previews', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(ComponentsPage()).toBeTruthy();
  });
});
