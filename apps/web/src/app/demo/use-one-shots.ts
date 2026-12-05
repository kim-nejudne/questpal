'use client';
// The demo one-shots for `/demo` and `/demo/heroes`; paused sends the visitor to `/demo/paused`.
import type { DemoOneShotCard } from '@questpal/shared';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { demoApi, isPaused, PAUSED_PATH } from '../../lib/demo-api';

export type OneShots =
  { state: 'loading' } | { state: 'error' } | { state: 'ready'; cards: DemoOneShotCard[] };

export function useOneShots(): [OneShots, () => void] {
  const router = useRouter();
  const [result, setResult] = useState<OneShots>({ state: 'loading' });
  const load = useCallback(
    () =>
      demoApi('one-shots')
        .then((r) => {
          if (isPaused(r)) router.replace(PAUSED_PATH);
          else if (r.status === 200 && Array.isArray(r.body))
            setResult({ state: 'ready', cards: r.body as DemoOneShotCard[] });
          else setResult({ state: 'error' });
        })
        .catch(() => setResult({ state: 'error' })),
    [router],
  );
  useEffect(() => void load(), [load]);
  const retry = () => {
    setResult({ state: 'loading' });
    void load();
  };
  return [result, retry];
}
