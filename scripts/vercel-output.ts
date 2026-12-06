// `tsx scripts/vercel-output.ts pack <out.tgz>` | `check <out.tgz>`: the deploy's `web build` job
// packs `vercel build`'s output for the `vercel` job, which runs `vercel deploy --prebuilt` on
// another runner (B04). Vercel 54 doesn't copy a function's files into `.vercel/output`: each
// `.vc-config.json` names them in `filePathMap` by path from the repo root (`apps/web/.next/…`,
// `node_modules/.pnpm/…`), and the deploy uploads them from there. `pack` tars the output and those
// files; `check` unpacks a tarball into a scratch directory and lists every file a `.vc-config.json`
// names that isn't in it, and every symlink that dangles or points outside it.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const OUTPUT = '.vercel/output';

type Entry = { rel: string; abs: string };
// Every entry under `.vercel/output`, sorted; symlinked directories are listed, not entered.
function walk(root: string): Entry[] {
  const base = join(root, OUTPUT);
  if (!existsSync(base)) throw new Error(`no ${OUTPUT} under ${root}`);
  const found: Entry[] = [];
  const visit = (abs: string) => {
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      found.push({ rel: relative(base, child), abs: child });
      if (lstatSync(child).isDirectory()) visit(child);
    }
  };
  visit(base);
  return found;
}

const vcConfigs = (entries: Entry[]) =>
  entries.filter((e) => e.rel.endsWith('.vc-config.json') && lstatSync(e.abs).isFile());

const fileRefs = (abs: string): string[] =>
  Object.values(
    (JSON.parse(readFileSync(abs, 'utf8')) as { filePathMap?: Record<string, string> })
      .filePathMap ?? {},
  );

export function pack(root: string, outTgz: string) {
  const refs = new Set<string>();
  for (const c of vcConfigs(walk(root)))
    for (const r of fileRefs(c.abs)) if (!r.startsWith(`${OUTPUT}/`)) refs.add(r);
  const list = join(mkdtempSync(join(tmpdir(), 'vercel-refs-')), 'refs.txt');
  writeFileSync(list, [...refs].sort().join('\n') + '\n');
  try {
    execFileSync('tar', ['-czf', resolve(outTgz), '--verbatim-files-from', '-T', list, OUTPUT], {
      cwd: root,
    });
  } finally {
    rmSync(join(list, '..'), { recursive: true, force: true });
  }
  return refs.size;
}

export function problems(root: string): string[] {
  const real = realpathSync(root);
  const inside = (p: string) => p === real || p.startsWith(real + sep);
  const out: string[] = [];
  const entries = walk(root);
  for (const e of entries) {
    if (!lstatSync(e.abs).isSymbolicLink()) continue;
    const to = readlinkSync(e.abs);
    let target: string;
    try {
      target = realpathSync(e.abs);
    } catch {
      out.push(`symlink ${e.rel} -> ${to} does not resolve`);
      continue;
    }
    if (!inside(target)) out.push(`symlink ${e.rel} -> ${to} leaves the artifact`);
  }
  for (const c of vcConfigs(entries)) {
    for (const ref of fileRefs(c.abs)) {
      let target = '';
      try {
        target = realpathSync(resolve(root, ref));
      } catch {
        // reported below
      }
      if (!target || !inside(target)) out.push(`missing ${ref} (${c.rel})`);
    }
  }
  return out;
}

export function checkPacked(tgz: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'vercel-unpacked-'));
  try {
    execFileSync('tar', ['-xzf', resolve(tgz), '-C', dir]);
    return problems(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cmd, tgz] = process.argv.slice(2);
  if (cmd === 'pack' && tgz) {
    console.log(`packed ${OUTPUT} and ${pack('.', tgz)} file(s) it refers to into ${tgz}`);
  } else if (cmd === 'check' && tgz) {
    const found = checkPacked(tgz);
    for (const p of found) console.error(p);
    if (found.length) {
      console.error(
        `${found.length} problem(s): \`vercel deploy --prebuilt\` would fail on this artifact`,
      );
      process.exit(1);
    }
    console.log(`${tgz} carries every file its functions refer to`);
  } else {
    console.error('usage: tsx scripts/vercel-output.ts pack|check <out.tgz>');
    process.exit(2);
  }
}
