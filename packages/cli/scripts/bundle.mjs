#!/usr/bin/env node
// Produces the single-file, standalone artifact actually published to npm.
// `tsc -b` (the `build` script) only type-checks and emits per-package JS
// linked together via node_modules workspace symlinks — fine inside this
// monorepo, but @temporal-migrate/core and the four adapter packages are
// never published (see their package.json `private: true`), so a consumer
// installing `temporal-migrate` from npm would have nothing to resolve
// those imports to. esbuild inlines all five of those internal workspace
// packages into one file; every third-party runtime dependency (commander,
// ts-morph, diff, temporal-polyfill, luxon, dayjs, moment, date-fns) stays
// external and is installed normally via this package's own "dependencies".
import { execSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const cliDir = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repoRoot = path.resolve(cliDir, '../..');

// npm only auto-includes README/LICENSE from the package's OWN directory,
// not the monorepo root — copy the root LICENSE in so it ships with the
// tarball. packages/cli/README.md is authored separately (npm-facing, not
// the full monorepo architecture doc).
copyFileSync(path.join(repoRoot, 'LICENSE'), path.join(cliDir, 'LICENSE'));

// Internal workspace packages resolve through node_modules symlinks to
// their own dist/index.js (per each package.json's "main") — they must be
// built first or esbuild will bundle a stale/missing file.
execSync('pnpm -r build', { cwd: repoRoot, stdio: 'inherit' });

await build({
  entryPoints: [path.join(cliDir, 'src/index.ts')],
  outfile: path.join(cliDir, 'dist/index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  external: [
    'commander',
    'date-fns',
    'dayjs',
    'diff',
    'luxon',
    'moment',
    'temporal-polyfill',
    'ts-morph',
  ],
});

chmodSync(path.join(cliDir, 'dist/index.js'), 0o755);

// tsc -b's own dist/index.d.ts and dist/index.js.map (emitted above, as a
// side effect of building this package like every other) describe the
// PRE-bundle output — stale and meaningless once esbuild has overwritten
// dist/index.js, so they'd just be confusing noise in the published
// tarball if left behind.
for (const stale of ['dist/index.d.ts', 'dist/index.js.map']) {
  const file = path.join(cliDir, stale);
  if (existsSync(file)) rmSync(file);
}

console.log('Bundled packages/cli/dist/index.js');
