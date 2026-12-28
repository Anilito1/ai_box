import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outfile = (root, tag) => join(root, 'node_modules', `.eval-${tag}.mjs`);

/**
 * harness.ts bundled against the sources of `srcRoot` (the current tree, or a tree of the reference) and loaded. A file
 * the reference does not have yet is an empty module: what it brings is missing there, as it was.
 */
export async function bundleHarness(root, srcRoot, tag) {
  await build({
    entryPoints: [join(root, 'scripts', 'eval', 'harness.ts')],
    outfile: outfile(root, tag),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2022',
    logLevel: 'error',
    external: ['electron', '@anthropic-ai/claude-agent-sdk', 'zod'],
    nodePaths: [join(root, 'node_modules')],
    plugins: [{
      name: 'src-root',
      setup(b) {
        b.onResolve({ filter: /^\.\.\/\.\.\/src\// }, (a) => {
          const path = join(srcRoot, a.path.replace(/^\.\.\/\.\.\//, '')).replace(/\.js$/, '') + '.ts';
          return { path, ...(existsSync(path) ? {} : { namespace: 'missing' }) };
        });
        b.onLoad({ filter: /.*/, namespace: 'missing' }, () => ({ contents: 'module.exports = {}' }));
      },
    }],
  });
  return import(`${pathToFileURL(outfile(root, tag)).href}?t=${Date.now()}`);
}

export const dropBundle = (root, tag) => rmSync(outfile(root, tag), { force: true });
