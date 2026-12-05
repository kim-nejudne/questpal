// Cloudflare Turnstile, invisible, for demo session start (spec §4.2, §9.3). The widget runs when
// the hero pick opens, so Start adventure rarely waits; a token is used once, then the widget resets.
'use client';
import { TURNSTILE_ACTION } from '@questpal/shared';
import { useCallback, useState } from 'react';

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** Waiting longer than this for a token, Start adventure gives up with "try again". */
export const TOKEN_WAIT_MS = 15_000;

type RenderOptions = {
  sitekey: string;
  action: string;
  appearance: 'interaction-only';
  callback: (token: string) => void;
  'expired-callback': () => void;
  'error-callback': () => void;
};
export type TurnstileApi = {
  render(el: HTMLElement, options: RenderOptions): string;
  reset(id: string): void;
  remove(id: string): void;
};
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

/** The widget's latest token: `next()` takes it, or waits for the next one up to `waitMs`. */
export class TokenBox {
  private token: string | null = null;
  private waiters: ((t: string) => void)[] = [];

  put(t: string): void {
    this.token = t;
    for (const w of this.waiters.splice(0)) w(t);
  }

  clear(): void {
    this.token = null;
  }

  next(waitMs = TOKEN_WAIT_MS): Promise<string> {
    if (this.token) return Promise.resolve(this.token);
    return new Promise((resolve, reject) => {
      const done = (t: string) => {
        clearTimeout(timer);
        resolve(t);
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        reject(new Error('no turnstile token'));
      }, waitMs);
      this.waiters.push(done);
    });
  }
}

let loading: Promise<TurnstileApi> | undefined;
function load(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('no turnstile'))); // prettier-ignore
    s.onerror = () => {
      loading = undefined; // a later page may try again
      reject(new Error('turnstile script'));
    };
    document.head.append(s);
  });
  return loading;
}

/**
 * `mount` (a callback ref) renders the widget into its element (it shows only if Cloudflare wants a tap). `token()` resolves with a
 * fresh token, waiting for one if needed, and rejects after TOKEN_WAIT_MS. `reset()` after a token
 * was sent asks for the next one.
 */
export function useTurnstile(siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '') {
  // One mutable holder for the page's widget (not a ref: the callbacks below are read in render).
  const [s] = useState(() => ({
    api: undefined as TurnstileApi | undefined,
    id: undefined as string | undefined,
    box: new TokenBox(),
  }));

  // A callback ref: the container appears only once the hero pick has its cards.
  const mount = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      let gone = false;
      load()
        .then((api) => {
          if (gone) return;
          s.api = api;
          s.id = api.render(el, {
            sitekey: siteKey,
            action: TURNSTILE_ACTION,
            appearance: 'interaction-only',
            callback: (t) => s.box.put(t),
            'expired-callback': () => s.box.clear(), // Cloudflare refreshes it on its own
            'error-callback': () => s.box.clear(),
          });
        })
        .catch(() => {}); // token() times out and Start adventure says try again
      return () => {
        gone = true;
        if (s.api && s.id) s.api.remove(s.id);
        s.id = undefined;
        s.box.clear();
      };
    },
    [s, siteKey],
  );

  const token = useCallback(() => s.box.next(), [s]);

  const reset = useCallback(() => {
    s.box.clear();
    if (s.api && s.id) s.api.reset(s.id);
  }, [s]);

  return { mount, token, reset };
}
