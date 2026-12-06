// B10: the `vercel` job reads the deployment URL from `vercel deploy`'s stdout, which also carries
// the CLI's pnpm-lock warning. Runs the workflow's own line against a stub `vercel`.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const URL = 'https://questpal-cdwjwl9b5-kim-nejudne-projects.vercel.app';
const urlLine = readFileSync(join(import.meta.dirname, '../.github/workflows/deploy.yml'), 'utf8')
  .split('\n')
  .map((l) => l.trim())
  .find((l) => l.startsWith('url=$(vercel deploy'));

let bin: string;
beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), 'vercel-stub-'));
});
afterEach(() => rmSync(bin, { recursive: true, force: true }));

// Runs the line under the step's shell options with `stub` as the `vercel` command, then prints $url.
const run = (stub: string) => {
  writeFileSync(join(bin, 'vercel'), `#!/usr/bin/env bash\n${stub}\n`);
  chmodSync(join(bin, 'vercel'), 0o755);
  return execFileSync(
    'bash',
    ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', `${urlLine}\nprintf %s "$url"`],
    {
      env: { PATH: `${bin}:${process.env.PATH}`, VERCEL_TOKEN: 't' },
      encoding: 'utf8',
    },
  );
};

describe('deploy workflow: vercel deploy URL', () => {
  it('finds the line in deploy.yml', () => {
    expect(urlLine).toBeDefined();
  });

  it('keeps only the URL when the CLI prints its pnpm-lock warning first (vercel@54)', () => {
    const warning =
      'Error while parsing config file: "/home/runner/work/questpal/questpal/pnpm-lock.yaml"';
    expect(run(`echo '${warning}'; echo '${URL}'`)).toBe(URL);
  });

  it('keeps the URL when the CLI prints it alone', () => {
    expect(run(`echo '${URL}'`)).toBe(URL);
  });

  it('fails the step when the deploy fails', () => {
    expect(() => run(`echo 'Error: deploy failed' >&2; exit 1`)).toThrow();
  });
});
