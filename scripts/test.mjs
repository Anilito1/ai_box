// Unit tests: each src/**/*.test.ts is bundled with esbuild into a temporary folder, then run by node --test.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { build } from 'esbuild';
import { builtStamp, sourceStamp } from './sourceStamp.mjs';

// Some tests drive the built app.
if (builtStamp('.') !== sourceStamp('.')) {
  const built = spawnSync(process.execPath, ['build.mjs'], { stdio: 'inherit' });
  if (built.status !== 0) process.exit(built.status ?? 1);
}

// After a fresh install the package downloads the app's binary when first asked for: once, here, rather than by several
// test files at a time, one of them starting what another still writes.
createRequire(import.meta.url)('electron');

const find = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? find(join(dir, e.name)) : e.name.endsWith('.test.ts') ? [join(dir, e.name)] : []));
const tests = find('src');
// Inside the project (its node_modules): the bundles keep the SDK and zod external, and they find them from here.
const out = resolve(mkdtempSync(join('node_modules', '.hub-tests-')));
try {
  const files = tests.map((src) => join(out, relative('src', src).replace(/[\\/]/g, '_').replace(/\.ts$/, '.mjs')));
  await Promise.all(
    tests.map((src, i) =>
      build({
        entryPoints: [src],
        outfile: files[i],
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'es2022',
        logLevel: 'warning',
        external: ['electron', '@anthropic-ai/claude-agent-sdk', 'zod'],
      }),
    ),
  );
  // A test that never ends is named, instead of holding the whole run.
  const run = spawnSync(process.execPath, ['--test', '--test-timeout=240000', ...files], { stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
