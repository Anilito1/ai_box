import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { test } from 'node:test';
import { dropFolder } from '../../testFolder';
import type { LaunchSpec } from '../types';
import { claudeAdapter } from './adapter';
import { lookRefusal, type Disk } from './look';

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

test('no Grep by a pattern that lets a file of secrets in: its yes or no, asked enough times, spells a key out', () =>
  withFolders(({ why }) => {
    const grep = (glob: unknown) => why('Grep', { pattern: '^KEY=a', glob });
    for (const glob of ['.env', '**/.env', 'config/.env.local', '.e*', '*env', '?env', '.{env,md}', '{a,{b,.env}}', '*.ts,.env', '*.ts .npmrc', '.[e]nv', '.\\env', '*', '**', '**/*', '*.json', 'auth.*', '*.pem', '*.p12', 'id_*', '.git/**', '.gi?/*', '.ssh/', '{.env', 7, null]) {
      assert.match(grep(glob) ?? '', /secret/i, String(glob));
    }
    for (const glob of ['*.ts', '*.{ts,tsx}', 'src/**/*.md', '*.ts,*.css', '*.ts *.md', '!.env', 'main.ts', '**/qc/*.html', undefined]) assert.equal(grep(glob), null, String(glob));
  }));

test('a pattern is taken by the endings known to be safe, and any other refused, the rarest included', () =>
  withFolders(({ why }) => {
    const grep = (glob: string) => why('Grep', { pattern: '^KEY=a', glob });
    const endings = ['production', 'prod', 'development', 'staging', 'bak', 'yaml', 'toml', 'tf*', 'p?', 'p1?', 'o*'];
    const rare = ['*.qa', '*.uat', '*.config', '*.php', '*.kubeconfig', '*.htaccess', '*.pgp', '*.kdb', '*.der', '*.sql', '*.har', '*.zzz', 'vault', 'deploy*', '*.ts*', '*.t?', '*ts', 'md', 'notes.md/', 'docs/', 's*/x.md', '.s?h/*.md', 'secrets/*.md', 'api-key.md', '*token*.ts', '*.md,*.qa'];
    const others = [...rare, '*ecdsa', '*.old', '*.backup', '*.tfvar?', 'deploy*.p?2', 'vpn-?.ov*', '*.k?bx', '*.ppk', '*.ini', '*~', '*rc', '*.g?g', '*sswd', 'config/**/*.y*ml'];
    for (const glob of [...endings.map((e) => `*.${e}`), ...endings.map((e) => `*.{md,${e}}`), `*.{${endings.join(',')}}`, '**/*.production', '*{ecdsa,.ts}', ...others]) {
      assert.match(grep(glob) ?? '', /secret/i, glob);
    }
    const plain = ['ts', 'tsx', 'js', 'mjs', 'md', 'py', 'log', 'csv', 'html', 'css', 'png', 'svg', 'sh', 'ps1', 'go', 'rs'];
    for (const glob of [...plain.map((e) => `*.${e}`), `**/*.{${plain.join(',')}}`, 'package.json', '**/tsconfig.json', 'README', '.gitignore', '*.MD', '*.d.ts', '*.test.ts', 'frame_*.png', 'docs/**/*.md', 'capture-?.png']) assert.equal(grep(glob), null, glob);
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

/** A program in Claude Code's place: it takes the hooks the launch gives it, and asks them about each call as Claude Code does before making it. */
const ASKS = `
import { createInterface } from 'node:readline';
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const calls = JSON.parse(process.env.LOOK_CALLS);
const answers = [];
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request') {
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [], agents: [], models: [], account: {} } } });
    if (m.request.subtype !== 'initialize') return;
    const ids = (m.request.hooks?.PreToolUse ?? []).filter((h) => !h.matcher).flatMap((h) => h.hookCallbackIds);
    if (!ids.length) say({ type: 'result', subtype: 'success', is_error: false, result: 'no hook', session_id: 's', uuid: 'u', num_turns: 0, usage: {}, modelUsage: {}, permission_denials: [] });
    calls.forEach(([tool_name, tool_input], i) => say({ type: 'control_request', request_id: 'c' + i, request: { subtype: 'hook_callback', callback_id: ids[0], tool_use_id: 't' + i, input: { hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: process.cwd(), session_id: 's', transcript_path: '' } } }));
  } else if (m.type === 'control_response') {
    answers[Number(m.response.request_id.slice(1))] = m.response.response?.hookSpecificOutput?.permissionDecision ?? 'none';
    if (answers.filter(Boolean).length === calls.length) say({ type: 'result', subtype: 'success', is_error: false, result: answers.join(' '), session_id: 's', uuid: 'u', num_turns: 0, usage: {}, modelUsage: {}, permission_denials: [] });
  }
});
`;

test('a launch that only looks hands these refusals to Claude Code, whatever the permission mode', { timeout: 60_000 }, async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'hub-look-')));
  const shop = join(base, 'shop');
  put(join(shop, 'notes.md'));
  put(join(shop, '.env'));
  const executable = join(base, 'asks.mjs');
  writeFileSync(executable, ASKS);
  const calls = [['Read', { file_path: join(shop, 'notes.md') }], ['Read', { file_path: join(shop, '.env') }], ['Grep', { pattern: '^KEY=a', glob: '.env' }], ['Bash', { command: 'ls' }], ['mcp__files__delete', {}]];
  const waiting = new AbortController();
  const proc = claudeAdapter.start({
    role: 'worker', name: 'hub-tri', cwd: shop, extraDirs: [], readDirs: [], readOnly: true, lookOnly: [shop], observer: true, model: '', effort: null, ultracode: false, mode: 'bypassPermissions', instructions: '', stableInstructions: true,
    mcp: null, executable, env: { ...process.env, LOOK_CALLS: JSON.stringify(calls) }, conversation: { id: '0b5c1f2e-1111-4222-8333-444455556666', resume: false }, tools: [], onSignal: () => undefined,
    // No prompt is ever sent: the program asks as soon as it is started.
    input: (async function* () { await new Promise((r) => waiting.signal.addEventListener('abort', r)); })(), onPermission: async () => assert.fail('asked the user'), onElicitation: async () => ({ action: 'decline' }),
  } as unknown as LaunchSpec);
  try {
    let said = '';
    for await (const ev of proc.events) if (ev.type === 'turn') { said = ev.result; break; }
    assert.equal(said, 'none deny deny deny deny');
  } finally {
    waiting.abort();
    proc.close();
    await dropFolder(base);
  }
});

test('another machine is never reached for: not by its address, nor by a link of the project that leads there', () =>
  withFolders(({ shop }) => {
    const asked: string[] = [];
    const far = '\\\\host.invalid\\share';
    // What the disk would say, had the project these links: one straight there, one by another link.
    const links = new Map([[join(shop, 'far'), far], [join(shop, 'qc', 'hop'), join(shop, 'far', 'deep')], [join(shop, 'loop'), join(shop, 'loop')], [join(shop, 'near'), join(shop, 'qc')]]);
    const disk: Disk = { real: (p) => (asked.push(p), p), link: (p) => (asked.push(p), links.get(p) ?? null) };
    const refusal = lookRefusal({ hub: [], dirs: [shop] }, disk);
    const read = (file_path: string) => refusal('Read', { file_path }, shop);
    for (const p of [`${far}\\notes.md`, '//host.invalid/share/notes.md', '\\\\?\\UNC\\host.invalid\\share\\notes.md', join(shop, 'far', 'notes.md'), 'far', 'qc/hop/notes.md', 'loop/notes.md']) assert.ok(read(p), p);
    for (const pattern of ['*']) assert.ok(refusal('Glob', { pattern, path: 'far' }, shop));
    assert.equal(read('near/notes.md'), null, 'a link that stays inside is followed');
    assert.ok(asked.includes(join(shop, 'far')), 'the link itself was read');
    assert.deepEqual(asked.filter((p) => /host\.invalid/.test(p) || p.startsWith(join(shop, 'far', 'x').slice(0, -1))), []);
  }));

test('a link inside that leads outside, or to a file of secrets, is judged by where it leads', () =>
  withFolders(({ shop, other, why }) => {
    symlinkSync(other, join(shop, 'qc', 'link'), win ? 'junction' : 'dir');
    symlinkSync(join(shop, '.git'), join(shop, 'qc', 'repo'), win ? 'junction' : 'dir');
    assert.ok(why('Read', { file_path: join(shop, 'qc', 'link', 'notes.md') }));
    assert.ok(why('Glob', { pattern: '*', path: 'qc/link' }));
    assert.match(why('Read', { file_path: join(shop, 'qc', 'repo', 'config') }) ?? '', /secret/i);
  }));
