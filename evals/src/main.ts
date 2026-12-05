// The `pnpm eval` entry point; see cli.ts.
import { fileURLToPath } from 'node:url';
import { main } from './cli.js';

process.exitCode = await main(process.argv.slice(2), {
  env: process.env,
  fetch,
  log: (line) => console.log(line),
  outDir: fileURLToPath(new URL('../results', import.meta.url)),
});
