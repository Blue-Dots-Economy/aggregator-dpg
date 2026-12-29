/**
 * Entry point of `pnpm --filter ns-catalogue generate`; see `cli.ts`.
 *
 * Part of the `ns-catalogue` tool. pnpm runs the script in the package
 * directory, so a relative schemas path is resolved against `INIT_CWD`, where
 * the user ran the command.
 *
 * @module ns-catalogue
 */

import { fileURLToPath } from 'node:url';
import { runCli } from './cli.js';

process.exitCode = await runCli(process.argv.slice(2), {
  cwd: process.env.INIT_CWD ?? process.cwd(),
  configRoot: fileURLToPath(new URL('../../../config', import.meta.url)),
  copyRoot: fileURLToPath(new URL('../copy', import.meta.url)),
  print: (line) => process.stdout.write(`${line}\n`),
  now: new Date(),
});
