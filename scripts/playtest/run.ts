// Usage: pnpm playtest <scenario>. Runs scripts/playtest/<scenario>.ts against PLAYTEST_URL.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BASE_URL, Harness } from './harness.ts';

const scenario = process.argv[2];
if (!scenario || !/^[a-z0-9-]+$/.test(scenario)) {
  console.error('usage: pnpm playtest <scenario>');
  process.exit(2);
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline)
      throw new Error(`${url} did not answer within ${timeoutMs / 1000} s`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

await waitForServer(BASE_URL, 90_000);
await waitForServer(`${BASE_URL}/api/health`, 90_000);
const mod = (await import(pathToFileURL(resolve('scripts/playtest', `${scenario}.ts`)).href)) as {
  default: (h: Harness) => Promise<void>;
};
const h = new Harness(scenario);
await h.launch();
try {
  await mod.default(h);
  await h.screenshot('end');
  console.log(`playtest ${scenario}: pass`);
} catch (err) {
  await h.screenshot('failure').catch(() => {});
  console.error(`playtest ${scenario}: FAIL\n${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await h.closeAll();
}
