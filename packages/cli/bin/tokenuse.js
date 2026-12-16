#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const distEntry = path.resolve(here, '../dist/index.js');

if (!fs.existsSync(distEntry)) {
  process.stderr.write(
    'Error: TokenUse CLI is not built yet. Run "npm run build" first.\n',
  );
  process.exitCode = 1;
} else {
  const { runCli } = await import(pathToFileURL(distEntry).href);
  process.exitCode = await runCli(process.argv.slice(2));
}
