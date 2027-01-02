import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { test } from 'node:test';
import { dropFolder } from '../../testFolder';
import { lookRefusal } from './look';

// What a session that only looks may call, on a throwaway folder: every refusal is a way around the one before it.

const win = process.platform === 'win32';
const put = (path: string) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, 'SYNTHETIC'));

async function withFolders(body: (f: { shop: string; copy: string; other: string; why(tool: string, input?: object): string | null }) => void): Promise<void> {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'hub-look-')));
  try {
    const [shop, copy, other] = ['shop', 'shop-copy', 'other'].map((n) => join(base, n));
    for (const p of ['qc/notes.md', 'qc/cookies.txt', '.env', '.npmrc', '.netrc', 'auth.json', 'prod.env', 'server.pem', '.git/config']) put(join(shop, p));
    put(join(copy, 'main.ts'));
    put(join(other, 'notes.md'));
    const refusal = lookRefusal({ hub: ['mcp__hub__triage_items'], dirs: [shop, copy, ''] });
    body({ shop, copy, other, why: (tool, input = {}) => refusal(tool, input as Record<string, unknown>, shop) });
  } finally {
    await dropFolder(base);
  }
}

test('it reads in the folders to sort, and has no other tool than Read, Grep, Glob and its own', () =>
  withFolders(({ shop, copy, why }) => {
    const ok = (tool: string, input = {}) => assert.equal(why(tool, input), null, `${tool} ${JSON.stringify(input)}`);
    ok('mcp__hub__triage_items');
    ok('Read', { file_path: join(shop, 'qc', 'notes.md') });
    ok('Read', { file_path: join(copy, 'main.ts') });
    ok('Grep', { pattern: 'hero' });
    ok('Grep', { pattern: 'hero', path: 'qc', glob: '*.{md,ts}', output_mode: 'files_with_matches' });
    ok('Glob', { pattern: '**/.env*' });
    ok('Glob', { pattern: '*.ts', path: copy });
    for (const tool of ['Bash', 'PowerShell', 'Write', 'Edit', 'Agent', 'WebFetch', 'mcp__hub__message_master', 'mcp__files__delete']) assert.match(why(tool, { command: 'rm -rf out' }) ?? '', /Read, Grep, Glob/, tool);
  }));

test('a file of secrets is not opened, and no Grep gives lines: a search in a whole folder would read it too', () =>
  withFolders(({ shop, why }) => {
    for (const name of ['.env', '.npmrc', '.netrc', 'auth.json', 'prod.env', 'server.pem', 'qc/cookies.txt', '.git/config']) assert.match(why('Read', { file_path: join(shop, name) }) ?? '', /secret/i, name);
    assert.match(why('Grep', { pattern: '.', path: join(shop, '.env') }) ?? '', /secret/i);
    const lines = { pattern: '.', output_mode: 'content' };
    for (const input of [lines, { ...lines, path: shop }, { ...lines, glob: '.e*' }, { ...lines, path: join(shop, 'qc') }, { pattern: '.', output_mode: 'count' }, { pattern: '.', output_mode: 7 }]) {
      assert.match(why('Grep', input) ?? '', /files_with_matches/, JSON.stringify(input));
    }
  }));

test('nothing outside these folders is reached: by its path, from the home folder, by a pattern, on another machine', () =>
  withFolders(({ shop, other, why }) => {
    const out = (tool: string, input: object) => assert.ok(why(tool, input), `${tool} ${JSON.stringify(input)}`);
    const far = ['\\\\host.invalid\\share\\notes.md', '//host.invalid/share/notes.md'];
    for (const p of [join(other, 'notes.md'), `${shop}-copy-2`, '../other/notes.md', join(shop, '..', 'other'), '~', '~/notes.md', ' ~/notes.md', parse(shop).root, ...far]) {
      out('Read', { file_path: p });
      out('Grep', { pattern: '.', path: p });
      out('Glob', { pattern: '*', path: p });
    }
    for (const pattern of [join(other, '*'), '../other/*', 'qc/../../other/*', '{../other,qc}/*', '~/*']) out('Glob', { pattern });
    for (const file_path of [undefined, '', 7, join(shop, 'nowhere.md')]) out('Read', { file_path });
    if (win) for (const file_path of ['/c/notes.md', 'c:notes.md', `${join(shop, 'qc', 'notes.md')}::$DATA`, `\\\\?\\${join(other, 'notes.md')}`]) out('Read', { file_path });
  }));

test('a link inside that leads outside, or to a file of secrets, is judged by where it leads', () =>
  withFolders(({ shop, other, why }) => {
    symlinkSync(other, join(shop, 'qc', 'link'), win ? 'junction' : 'dir');
    symlinkSync(join(shop, '.git'), join(shop, 'qc', 'repo'), win ? 'junction' : 'dir');
    assert.ok(why('Read', { file_path: join(shop, 'qc', 'link', 'notes.md') }));
    assert.ok(why('Glob', { pattern: '*', path: 'qc/link' }));
    assert.match(why('Read', { file_path: join(shop, 'qc', 'repo', 'config') }) ?? '', /secret/i);
  }));
