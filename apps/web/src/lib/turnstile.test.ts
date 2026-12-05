import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOKEN_WAIT_MS, TokenBox } from './turnstile';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('TokenBox (the invisible widget’s token for Start adventure)', () => {
  it('a token already made is taken at once', async () => {
    const box = new TokenBox();
    box.put('t1');
    await expect(box.next()).resolves.toBe('t1');
  });

  it('a tap before the widget is done waits for its token', async () => {
    const box = new TokenBox();
    const taken = box.next();
    box.put('t1');
    await expect(taken).resolves.toBe('t1');
  });

  it('after a reset (token spent) or expiry the old token is never sent again', async () => {
    const box = new TokenBox();
    box.put('spent');
    box.clear();
    const taken = box.next();
    box.put('fresh');
    await expect(taken).resolves.toBe('fresh');
  });

  it('no token within the wait rejects, so Start adventure says try again', async () => {
    const box = new TokenBox();
    const taken = box.next();
    const check = expect(taken).rejects.toThrow(/token/);
    await vi.advanceTimersByTimeAsync(TOKEN_WAIT_MS);
    await check;
    box.put('late'); // a late token doesn't resolve the abandoned wait, and is there for the next tap
    await expect(box.next()).resolves.toBe('late');
  });
});
