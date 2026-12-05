// Cloudflare Turnstile at demo session start (spec §9.3): the only module that talks to siteverify.
// The visitor's IP isn't sent (`remoteip` is optional): §9.6 keeps it for rate limits only.
import { Inject, Injectable } from '@nestjs/common';
import { TURNSTILE_ACTION } from '@questpal/shared';

export const TURNSTILE_SECRET = Symbol('TURNSTILE_SECRET');
export const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Cloudflare's published test secrets: always passes, always fails, "token already spent". Dev and
 * tests use the first; they are answered here, as Cloudflare would, without a network call.
 */
export const TEST_SECRETS: Record<string, boolean> = {
  '1x0000000000000000000000000000000AA': true,
  '2x0000000000000000000000000000000AA': false,
  '3x0000000000000000000000000000000AA': false,
};
export const TEST_SECRET_PASS = '1x0000000000000000000000000000000AA';

/** `undefined`: not configured (production without TURNSTILE_SECRET_KEY), so the demo is paused. */
@Injectable()
export class TurnstileService {
  constructor(@Inject(TURNSTILE_SECRET) private readonly secret: string | undefined) {}

  get configured(): boolean {
    return !!this.secret;
  }

  /**
   * Whether `token` is a fresh pass made by our widget for `demo_start`. Cloudflare refuses a token
   * twice, so one token starts one session. Throws when siteverify can't be reached.
   */
  async verify(token: string): Promise<boolean> {
    if (!this.secret) return false;
    const test = TEST_SECRETS[this.secret];
    if (test !== undefined) return test;
    const res = await fetch(SITEVERIFY, {
      method: 'POST',
      body: new URLSearchParams({ secret: this.secret, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`siteverify ${res.status}`);
    const r = (await res.json()) as { success?: unknown; action?: unknown };
    return r.success === true && r.action === TURNSTILE_ACTION;
  }
}
