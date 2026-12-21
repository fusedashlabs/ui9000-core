#!/usr/bin/env node
/** Launches the compiled data-link host. The published package does not run tsx. */
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../dist/host-bin.js', import.meta.url));
if (!existsSync(entry)) {
  process.stderr.write('ui9000-workspace-host is not built. Run: yarn build\n');
  process.exit(1);
}
await import(pathToFileURL(entry).href);
