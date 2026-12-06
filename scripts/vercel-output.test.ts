// B04: the packed web build carries every file its `.vc-config.json` files point at.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkPacked, pack } from './vercel-output.ts';

let repo: string;
let out: string;
const put = (rel: string, body = 'x') => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), body);
};

// Shaped like `vercel build` 54 in this monorepo: functions name their files in `filePathMap`, by
// path from the repo root, instead of copying them; grouped functions are symlinked `.func` dirs.
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'vercel-output-'));
  out = join(repo, 'packed.tgz');
  put('.vercel/output/config.json', '{"version":3}');
  put('.vercel/output/static/favicon.ico');
  put(
    '.vercel/output/functions/index.func/.vc-config.json',
    JSON.stringify({
      handler: 'apps/web/___next_launcher.cjs',
      filePathMap: {
        'apps/web/.next/package.json': 'apps/web/.next/package.json',
        'node_modules/next/dist/server/next.js':
          'node_modules/.pnpm/next@16/node_modules/next/dist/server/next.js',
      },
    }),
  );
  symlinkSync('index.func', join(repo, '.vercel/output/functions/demo.func'));
  put('apps/web/.next/package.json', '{"type":"commonjs"}');
  put('node_modules/.pnpm/next@16/node_modules/next/dist/server/next.js');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('vercel output packing', () => {
  it('fails on the old packing, which carried only .vercel/output', () => {
    execFileSync('tar', ['-czf', out, '.vercel/output'], { cwd: repo });
    expect(checkPacked(out)).toEqual([
      'missing apps/web/.next/package.json (functions/index.func/.vc-config.json)',
      'missing node_modules/.pnpm/next@16/node_modules/next/dist/server/next.js (functions/index.func/.vc-config.json)',
    ]);
  });

  it('passes when pack carries the referenced files', () => {
    pack(repo, out);
    expect(checkPacked(out)).toEqual([]);
  });

  it('reports symlinks that dangle or leave the artifact', () => {
    symlinkSync('gone.func', join(repo, '.vercel/output/functions/dangling.func'));
    symlinkSync(join(repo, 'apps'), join(repo, '.vercel/output/functions/outside.func'));
    pack(repo, out);
    expect(checkPacked(out)).toEqual([
      'symlink functions/dangling.func -> gone.func does not resolve',
      `symlink functions/outside.func -> ${join(repo, 'apps')} leaves the artifact`,
    ]);
  });

  it('refuses a missing build', () => {
    rmSync(join(repo, '.vercel'), { recursive: true });
    expect(() => pack(repo, out)).toThrow(/no \.vercel\/output/);
  });
});
