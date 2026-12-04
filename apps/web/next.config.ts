import type { NextConfig } from 'next';
import vercel from './vercel.json' with { type: 'json' };

const local = !process.env.VERCEL;

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Public config, committed (spec §13; DECISIONS 20). An env var of the same name overrides it.
  env: {
    NEXT_PUBLIC_API_ORIGIN:
      process.env.NEXT_PUBLIC_API_ORIGIN ?? 'https://api.questpal.kimnejudne.dev',
    // Placeholder until the Turnstile feature sets Kim's real (public) site key.
    NEXT_PUBLIC_TURNSTILE_SITE_KEY:
      process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? 'turnstile-site-key-placeholder',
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
    return vercel.headers;
  },
};

export default config;
