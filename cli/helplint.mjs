#!/usr/bin/env node
// Launcher for the TypeScript CLI: Node ≥ 22.18 runs .ts files natively (type stripping);
// Node 22.6–22.17 needs --experimental-strip-types, so we re-run ourselves with it. No build step.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 6)) {
  console.error(`helplint needs Node.js 22.6 or newer (this is ${process.version}).`);
  process.exit(2);
}
const entry = fileURLToPath(new URL('./helplint.ts', import.meta.url));
if (!process.features?.typescript) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', entry, ...process.argv.slice(2)], {
    stdio: 'inherit',
  });
  process.exit(r.status ?? 2);
}
await import(new URL('./helplint.ts', import.meta.url).href);
