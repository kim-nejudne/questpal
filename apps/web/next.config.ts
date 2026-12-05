import type { NextConfig } from 'next';
import vercel from './vercel.json' with { type: 'json' };

const local = !process.env.VERCEL;

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Public config, committed (spec §13; DECISIONS 20). An env var of the same name overrides it.
  env: {
    // The table and seat streams connect here directly (§7.13); locally the dev API.
    NEXT_PUBLIC_API_ORIGIN:
      process.env.NEXT_PUBLIC_API_ORIGIN ??
      (local ? 'http://localhost:3001' : 'https://api.questpal.kimnejudne.dev'),
    // Locally Cloudflare's invisible always-pass test key; on Vercel a placeholder until Kim sets
    // the real (public) site key here or in the project's env (DECISIONS 54, Kim check F32).
    NEXT_PUBLIC_TURNSTILE_SITE_KEY:
      process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ??
      (local ? '1x00000000000000000000BB' : 'turnstile-site-key-placeholder'),
  },
  // On Vercel, vercel.json does the rewrite. Locally, `pnpm dev` and `pnpm start` do it here.
  async rewrites() {
    if (!local) return [];
    return [{ source: '/api/:path*', destination: 'http://localhost:3001/api/:path*' }];
  },
  // `next start` sends vercel.json's headers too, so the CI playtest fails on a CSP that breaks the page.
  // Not in `next dev`, whose React refresh needs eval.
  async headers() {
    if (!local || process.env.NODE_ENV !== 'production') return [];
    // Locally the streams go to the dev API instead of api.questpal.kimnejudne.dev.
    return vercel.headers.map((h) => ({
      ...h,
      headers: h.headers.map((x) =>
        x.key === 'Content-Security-Policy'
          ? { ...x, value: x.value.replace('connect-src', 'connect-src http://localhost:3001') }
          : x,
      ),
    }));
  },
};

export default config;
