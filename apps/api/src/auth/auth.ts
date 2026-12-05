// Better Auth (spec §13 Auth): email and password, sign-up off, sessions in httpOnly cookies.
// The browser reaches it through the `/api/*` rewrite, so its base URL is the web origin.
import { MIN_PASSWORD_LENGTH } from '@questpal/shared';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { Db } from '../db/database.js';
import { account, session, user, USER_ROLES, verification } from '../db/schema.js';

export type AuthConfig = { secret: string; webOrigin: string };

export const AUTH = Symbol('AUTH');
export const SETUP_LINK_TTL_S = 24 * 60 * 60;

/** Hosts that can't carry a cookie Domain (local runs); they get host-only cookies. */
export const isLocal = (host: string) => host === 'localhost' || /^[\d.]+$|^\[/.test(host);

export function createAuth(
  db: Db,
  { secret, webOrigin }: AuthConfig,
  // The CLI adds sendResetPassword to issue setup links; the server never can (DECISIONS 58).
  sendResetPassword?: NonNullable<BetterAuthOptions['emailAndPassword']>['sendResetPassword'],
) {
  const host = new URL(webOrigin).hostname;
  return betterAuth({
    baseURL: webOrigin,
    basePath: '/api/auth',
    secret,
    trustedOrigins: [webOrigin],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: { user, session, account, verification },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      resetPasswordTokenExpiresIn: SETUP_LINK_TTL_S,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword,
    },
    user: {
      additionalFields: {
        role: { type: [...USER_ROLES], required: true, defaultValue: 'parent', input: false },
      },
    },
    verification: { storeIdentifier: 'hashed' },
    advanced: {
      // Scoped to questpal.kimnejudne.dev so api.questpal.kimnejudne.dev receives it too (spec §13).
      crossSubDomainCookies: { enabled: !isLocal(host), domain: host },
      ipAddress: { disableIpTracking: true },
    },
    // Our own limiter on sign-in (LoginLimits): Better Auth's keys on a header a client can set.
    rateLimit: { enabled: false },
    telemetry: { enabled: false },
    // Messages only: Better Auth's extra arguments can carry request data (no emails or IPs in logs).
    logger: {
      level: 'warn',
      log: (level, message) => console.error(`[auth] ${level}: ${message}`),
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
