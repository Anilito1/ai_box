import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { localFileActions, showInvisible } from '../shared/localFiles';
import { classifyLocalFile, editCommand, openLocalFile, previewText, runCommand, systemPath, type LaunchCommand, type LocalFileShell } from './localFiles';

const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

test('local-file boundary: five types, source lines, reveal, deleted files and shell errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'local-files-'));
  const opened: string[] = [];
  const revealed: string[] = [];
  const shell: LocalFileShell = { openPath: async (p) => { opened.push(p); return ''; }, showItemInFolder: (p) => { revealed.push(p); }, launch: async () => undefined };
  try {
    for (const name of ['read me.md', 'image.png', 'paper.pdf', 'video.mp4']) {
      await writeFile(join(root, name), 'synthetic fixture');
      assert.deepEqual(await openLocalFile(root, name, 'open', shell), { ok: true });
    }
    // A folder the hub saves files in (the generated videos) opens from any conversation, under the same rules.
    const videos = await mkdtemp(join(tmpdir(), 'local-files-videos-'));
    await writeFile(join(videos, 'clip.mp4'), 'synthetic fixture');
    await writeFile(join(videos, 'run.exe'), 'synthetic fixture');
    assert.deepEqual(await openLocalFile(root, join(videos, 'clip.mp4'), 'open', shell), { ok: false, error: 'outside' });
    assert.deepEqual(await openLocalFile(root, join(videos, 'clip.mp4'), 'open', shell, [videos]), { ok: true });
    assert.equal(opened.pop()?.endsWith('clip.mp4'), true);
    // A program is not opened: the click gets what it is and what can be done with it (Run only where Windows can run a .exe).
    assert.deepEqual(await openLocalFile(root, join(videos, 'run.exe'), 'open', shell, [videos]), {
      ok: false, error: 'choose',
      file: { path: await realpath(join(videos, 'run.exe')), kind: 'executable', actions: process.platform === 'win32' ? ['run', 'reveal', 'edit'] : ['reveal', 'edit'], preview: 'synthetic fixture', truncated: false, digest: sha256('synthetic fixture') },
    });
    assert.deepEqual(await openLocalFile(root, join(videos, '..', 'elsewhere.mp4'), 'open', shell, [videos]), { ok: false, error: 'outside' });
    await rm(videos, { recursive: true, force: true });
    await mkdir(join(root, 'samples'));
    assert.deepEqual(await openLocalFile(root, 'samples', 'open', shell), { ok: true });
    assert.equal(opened.length, 5);
    assert.deepEqual(await openLocalFile(root, 'read me.md:12:3', 'reveal', shell), { ok: true });
    assert.equal(revealed.length, 1);
    // A path git gave is taken as it is; the same text in a message is a link, with its own rules.
    for (const name of ['C# notes.md', '100%.md', ...(process.platform === 'win32' ? [] : ['why?.md', 'log:12'])]) {
      await writeFile(join(root, name), 'synthetic fixture');
      assert.deepEqual(await openLocalFile(root, join(root, name), 'reveal', shell, [], undefined, true), { ok: true }, name);
      assert.equal(revealed.pop(), await realpath(join(root, name)));
    }
    for (const name of ['../outside.md', 'a\0.md', '']) assert.equal((await openLocalFile(root, name, 'reveal', shell, [], undefined, true)).ok, false, name);
    revealed.push('');
    const desktop = join(root, 'Desktop');
    await mkdir(desktop);
    const correction = join(desktop, 'TD01-correction.md');
    await writeFile(correction, 'synthetic correction fixture');
    // Both a home workspace and a Desktop workspace authorize the same absolute document.
    for (const workspace of [root, desktop]) {
      assert.deepEqual(await openLocalFile(workspace, correction, 'open', shell), { ok: true });
      assert.deepEqual(await openLocalFile(workspace, correction, 'reveal', shell), { ok: true });
    }
    assert.deepEqual(await openLocalFile(root, 'gone.pdf', 'open', shell), { ok: false, error: 'missing' });
    assert.deepEqual(await openLocalFile(root, 'paper.pdf', 'open', { ...shell, openPath: async () => 'OS details never returned' }), { ok: false, error: 'failed' });
    assert.deepEqual(await openLocalFile(root, 'paper.pdf', 'open', { ...shell, openPath: async () => { throw new Error('secret'); } }), { ok: false, error: 'failed' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('malicious local-file requests never reach the shell', async () => {
  const outer = await mkdtemp(join(tmpdir(), 'local-file-security-'));
  const root = join(outer, 'workspace');
  let calls = 0;
  const shell: LocalFileShell = { openPath: async () => { calls++; return ''; }, showItemInFolder: () => { calls++; }, launch: async () => { calls++; } };
  try {
    await mkdir(root);
    await mkdir(join(outer, 'workspace-other'));
    await writeFile(join(outer, 'outside.txt'), 'synthetic');
    // Windows refuses a file symlink without privilege: that one case is left out there; a junction needs none.
    const fileLink = await symlink(join(outer, 'outside.txt'), join(root, 'escape.txt')).then(() => true, (e: NodeJS.ErrnoException) => {
      if (process.platform === 'win32' && e.code === 'EPERM') return false;
      throw e;
    });
    await symlink(outer, join(root, 'escape-dir'), process.platform === 'win32' ? 'junction' : 'dir');
    await mkdir(join(root, 'Danger.app'));
    await writeFile(join(root, '.env'), 'synthetic');
    await writeFile(join(root, 'run.command'), 'synthetic');
    await writeFile(join(root, 'launch.desktop'), 'synthetic');
    for (const input of ['../outside.txt', join(outer, 'outside.txt'), join(outer, 'workspace-other', 'x.txt'), ...(fileLink ? ['escape.txt'] : []), 'escape-dir/outside.txt']) {
      assert.deepEqual(await openLocalFile(root, input, 'open', shell), { ok: false, error: 'outside' });
    }
    // Neither a secret nor something that runs opens at a click: the user is shown what it is.
    for (const [input, kind] of [['.env', 'protected'], ['run.command', 'executable'], ['launch.desktop', 'executable'], ['Danger.app', 'executable']]) {
      const result = await openLocalFile(root, input, 'open', shell);
      assert.equal(result.ok === false && result.error === 'choose' && result.file.kind, kind, input);
    }
    // A secret, or what is inside an app bundle: never read, never run, only shown in its folder.
    await writeFile(join(root, 'Danger.app', 'inner.sh'), 'synthetic');
    for (const input of ['.env', 'Danger.app/inner.sh']) {
      const result = await openLocalFile(root, input, 'open', shell);
      assert.deepEqual(result.ok === false && result.error === 'choose' && [result.file.reason, result.file.actions, result.file.preview], ['private', ['reveal'], undefined]);
      for (const action of ['run', 'edit']) assert.deepEqual(await openLocalFile(root, input, action, shell), { ok: false, error: 'unsupported' });
    }
    for (const input of ['https://example.invalid', 'file:///etc/passwd', 'javascript:alert(1)', '//server/share', '\\\\server\\share', '%2e%2e/outside.txt', 'a\0.txt', 'C:secret.txt', {}, null]) {
      assert.deepEqual(await openLocalFile(root, input, 'open', shell), { ok: false, error: 'invalid' });
    }
    assert.deepEqual(await openLocalFile(undefined, 'file.txt', 'open', shell), { ok: false, error: 'invalid' });
    assert.deepEqual(await openLocalFile(root, 'file.txt', 'execute', shell), { ok: false, error: 'invalid' });
    const bundle = await openLocalFile(join(root, 'Danger.app'), '.', 'open', shell);
    assert.equal(bundle.ok === false && bundle.error === 'choose' && bundle.file.actions.join(), 'run,reveal');
    assert.equal(calls, 0);
  } finally { await rm(outer, { recursive: true, force: true }); }
});

test('local-file kinds: a click opens folders and documents only', () => {
  const win = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramData: 'C:\\ProgramData' };
  const kind = (path: string, o: { rels?: string[]; type?: 'folder' | 'file' | 'special'; executable?: boolean } = {}, platform: NodeJS.Platform = 'win32') =>
    classifyLocalFile({ path, rels: o.rels ?? [path.replace(/^(?:[A-Z]:)?[\\/](?:Users|home)[\\/]u[\\/]/, '')], type: o.type ?? 'file', executable: o.executable ?? false }, platform, win);
  const home = 'C:\\Users\\u\\';
  assert.deepEqual(kind(`${home}samples`, { type: 'folder' }), { kind: 'folder' });
  for (const name of ['notes.md', 'paper.PDF', 'clip.mp4']) assert.deepEqual(kind(home + name), { kind: 'document' });
  for (const name of ['tools\\start.cmd', 'run.bat', 'tool.ps1', 'setup.exe', 'go.vbs', 'build.sh', 'tweak.reg', 'link.lnk']) assert.deepEqual(kind(home + name), { kind: 'executable' }, name);
  for (const name of ['query.iqy', 'macro.docm', 'disk.iso', 'shell.terminal', 'helper.xll']) assert.deepEqual(kind(home + name), { kind: 'executable' }, name);
  for (const name of ['data.yaml', 'page.html', 'Makefile']) assert.deepEqual(kind(home + name), { kind: 'other' }, name);
  // A folder named name.{CLSID} opens a Windows shell object, not a folder.
  assert.deepEqual(kind(`${home}x.{21EC2020-3AEA-1069-A2DD-08002B30309D}`, { type: 'folder' }), { kind: 'executable' });
  for (const name of ['.env', 'project\\.env.local', '.ssh\\config', 'keys\\id_rsa', 'cert.pem', 'store.kdbx', 'credentials.json', 'secrets', '.git']) {
    assert.deepEqual(kind(home + name), { kind: 'protected', reason: 'private' }, name);
  }
  // A link may be named innocently and lead to a secret: both the written and the resolved path count.
  assert.deepEqual(kind(`${home}.ssh\\id_rsa`, { rels: ['notes.txt', '.ssh\\id_rsa'] }), { kind: 'protected', reason: 'private' });
  // The system's folders: what runs never runs from there; a document still opens.
  assert.deepEqual(kind('C:\\Windows\\System32\\evil.cmd', { rels: ['evil.cmd'] }), { kind: 'protected', reason: 'system' });
  assert.deepEqual(kind('C:\\Program Files\\App\\app.exe', { rels: ['app.exe'] }), { kind: 'protected', reason: 'system' });
  assert.deepEqual(kind('c:\\windows\\notes.txt', { rels: ['notes.txt'] }), { kind: 'document' });
  assert.deepEqual(kind('C:\\Windows', { rels: [''], type: 'folder' }), { kind: 'folder' });
  assert.deepEqual(kind(`${home}pipe`, { type: 'special' }), { kind: 'protected', reason: 'system' });
  // POSIX: an app bundle is a program, what is inside one is private; without an extension the execute bit decides.
  assert.deepEqual(kind('/home/u/Danger.app', { type: 'folder' }, 'darwin'), { kind: 'executable' });
  assert.deepEqual(kind('/home/u/Danger.app/Contents/MacOS/run', {}, 'darwin'), { kind: 'protected', reason: 'private' });
  assert.deepEqual(kind('/home/u/tool', { executable: true }, 'linux'), { kind: 'executable' });
  assert.deepEqual(kind('/home/u/LICENSE', {}, 'linux'), { kind: 'other' });
  // Every file of a Windows drive mounted on Linux has the execute bit: a document stays a document.
  assert.deepEqual(kind('/home/u/notes.md', { executable: true }, 'linux'), { kind: 'document' });
  assert.deepEqual(kind('/usr/bin/tool', { rels: ['tool'], executable: true }, 'linux'), { kind: 'protected', reason: 'system' });
  assert.equal(systemPath('/etc/hosts', 'linux'), true);
  assert.equal(systemPath('/home/u/etc/hosts', 'linux'), false);
  assert.equal(systemPath('C:\\Windows2\\x.cmd', 'win32', win), false);
  assert.equal(systemPath('C:\\ProgramData\\x.cmd', 'win32', win), true);

  assert.deepEqual(localFileActions('folder', false), ['open', 'reveal']);
  assert.deepEqual(localFileActions('document', true), ['open', 'reveal']);
  assert.deepEqual(localFileActions('executable', true), ['run', 'reveal', 'edit']);
  assert.deepEqual(localFileActions('executable', false), ['run', 'reveal']);
  assert.deepEqual(localFileActions('other', true), ['run', 'reveal', 'edit']);
  assert.deepEqual(localFileActions('protected', true), ['reveal']);
});

test('script preview: what is shown is what would run', () => {
  // A name too: an override hides the real extension (invoice + U+202E + txt.cmd shows as invoicedmc.txt).
  assert.equal(showInvisible('invoice' + String.fromCharCode(0x202e) + 'txt.cmd'), 'invoice\u27e8U+202E\u27e9txt.cmd');
  for (const code of [0xad, 0x85, 0x2028, 0x3164, 0xfe0f]) assert.equal(showInvisible(String.fromCharCode(code)), `\u27e8U+${code.toString(16).toUpperCase().padStart(4, '0')}\u27e9`);
  assert.equal(showInvisible(String.fromCodePoint(0xe0041)), '\u27e8U+E0041\u27e9');
  assert.equal(showInvisible('Caf\u00e9 \u00e0 l\u2019\u00e9t\u00e9'), 'Caf\u00e9 \u00e0 l\u2019\u00e9t\u00e9');
  const show = (text: string | Buffer, size?: number) => previewText(Buffer.isBuffer(text) ? text : Buffer.from(text), size ?? Buffer.byteLength(text));
  assert.deepEqual(show('@echo off\r\necho hi\r\n'), { text: '@echo off\necho hi', truncated: false });
  assert.deepEqual(show('\ufeffWrite-Host ok'), { text: 'Write-Host ok', truncated: false });
  assert.deepEqual(show(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Write-Host ok', 'utf16le')])), { text: 'Write-Host ok', truncated: false });
  // cmd reads bytes: U+0A0D, one character in UTF-16, is a line break for it, so a .bat or .cmd is shown as its bytes.
  const hidden = Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x0d, 0x0a, 0x42, 0x00]);
  assert.equal(previewText(hidden, hidden.length, true)?.text, 'A਍B');
  assert.equal(previewText(hidden, hidden.length, true, true)?.text, '��A␀\nB␀');
  // A lone carriage return, a bidirectional override, a zero-width space: shown, not obeyed.
  assert.equal(show('echo safe\rdel /q *')?.text, 'echo safe\u240ddel /q *');
  assert.equal(show('echo "\u202eexe.txt"')?.text, 'echo "⟨U+202E⟩exe.txt"');
  assert.equal(show('rm\u200b -rf')?.text, 'rm⟨U+200B⟩ -rf');
  assert.equal(show('tab\there\x1b[2J')?.text, 'tab\there\u241b[2J');
  assert.equal(show(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03])), null);
  assert.deepEqual(show(''), { text: '', truncated: false });
  assert.equal(show('x'.repeat(10), 50_000)?.truncated, true);
  const long = Array.from({ length: 250 }, (_, i) => `echo ${i}`).join('\n');
  const shown = show(long);
  assert.equal(shown?.truncated, true);
  assert.equal(shown?.text.split('\n').length, 200);
});

test('run and edit commands: own folder, programs by full path, nothing interpolated', () => {
  const env = { SystemRoot: 'C:\\Windows' };
  const script = 'C:\\Users\\u\\tools\\start.cmd';
  assert.deepEqual(runCommand(script, false, 'win32', env), {
    file: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/v:off', '/s', '/c', `"start "" "${script}""`], cwd: 'C:\\Users\\u\\tools', verbatim: true,
  });
  // Between quotes, & and ^ are text to cmd; % would still expand, so such a path is not run.
  assert.equal(runCommand('C:\\a&b^c\\x.bat', false, 'win32', env)?.args.at(-1), '"start "" "C:\\a&b^c\\x.bat""');
  assert.equal(runCommand('C:\\a\\%PATH%\\x.bat', false, 'win32', env), null);
  assert.equal(runCommand('C:\\a\\x.cmd', false, 'win32', { SystemRoot: 'C:\\"evil' })?.file, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(
    runCommand('C:\\a\\setup.ps1', false, 'win32', env)?.args.at(-1),
    '"start "" "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -NoExit -File "C:\\a\\setup.ps1""',
  );
  assert.deepEqual(runCommand('/home/u/run.sh', true, 'linux'), { file: '/home/u/run.sh', args: [], cwd: '/home/u' });
  assert.deepEqual(runCommand('/home/u/run.sh', false, 'linux'), { file: '/bin/bash', args: ['/home/u/run.sh'], cwd: '/home/u' });
  assert.equal(runCommand('/home/u/app.AppImage', false, 'linux'), null);
  assert.equal(runCommand('/home/u/a\nb.sh', true, 'linux'), null);
  const mac = runCommand("/Users/u/it's here/go.command", false, 'darwin') as LaunchCommand;
  assert.equal(mac.file, '/usr/bin/osascript');
  assert.deepEqual(mac.args.slice(-3), ["/Users/u/it's here", '/bin/bash', "/Users/u/it's here/go.command"]);
  assert.deepEqual(runCommand('/Users/u/Danger.app', true, 'darwin'), { file: '/usr/bin/open', args: ['/Users/u/Danger.app'], cwd: '/Users/u' });
  assert.deepEqual(editCommand(script, 'win32', env), { file: 'C:\\Windows\\System32\\notepad.exe', args: [script], cwd: 'C:\\Users\\u\\tools' });
  assert.deepEqual(editCommand('/Users/u/go.command', 'darwin'), { file: '/usr/bin/open', args: ['-t', '/Users/u/go.command'], cwd: '/Users/u' });
  assert.equal(editCommand('/home/u/run.sh', 'linux'), null);
});

test('local-file actions: each is checked again, only the one picked happens', async () => {
  const root = await mkdtemp(join(tmpdir(), 'local-file-actions-'));
  const calls: [string, string | LaunchCommand][] = [];
  const shell: LocalFileShell = {
    openPath: async (p) => { calls.push(['open', p]); return ''; },
    showItemInFolder: (p) => { calls.push(['reveal', p]); },
    launch: async (c) => { calls.push(['launch', c]); },
  };
  try {
    await mkdir(join(root, 'tools'));
    const script = join(root, 'tools', 'start.cmd');
    await writeFile(script, '@echo off\r\necho synthetic\r\n');
    // POSIX: its execute bit makes it runnable there too (nothing else runs a .cmd).
    await chmod(script, 0o755);
    await writeFile(join(root, 'setup.exe'), Buffer.from([0x4d, 0x5a, 0x00, 0x00]));
    await writeFile(join(root, 'data.yaml'), 'key: synthetic');
    await writeFile(join(root, 'notes.md'), 'synthetic');
    const canonical = await realpath(script);
    const digest = sha256('@echo off\r\necho synthetic\r\n');
    const run = runCommand(canonical, true);
    assert.deepEqual(await openLocalFile(root, script, 'open', shell), {
      ok: false, error: 'choose', file: { path: canonical, kind: 'executable', actions: ['run', 'reveal', 'edit'], preview: '@echo off\necho synthetic', truncated: false, digest },
    });
    assert.equal(calls.length, 0);
    assert.deepEqual(await openLocalFile(root, script, 'reveal', shell), { ok: true });
    assert.deepEqual(calls.pop(), ['reveal', canonical]);
    // Run: in its own folder, as a double-click in the file manager would.
    assert.deepEqual(await openLocalFile(root, script, 'run', shell, [], digest), run ? { ok: true } : { ok: false, error: 'unsupported' });
    if (run) {
      assert.deepEqual(calls.pop(), ['launch', run]);
      assert.equal(run.cwd, dirname(canonical));
    }
    assert.deepEqual(await openLocalFile(root, script, 'edit', shell), { ok: true });
    const edited = calls.pop();
    const edit = editCommand(canonical);
    if (edit) assert.deepEqual(edited, ['launch', edit]);
    else assert.equal(edited?.[0] === 'open' && String(edited[1]).endsWith('start.cmd.txt'), true);
    // A program has no text to read, and no Run where nothing can run it (a .exe on Linux); an unknown type opens with
    // its application, on request only.
    const program = await openLocalFile(root, 'setup.exe', 'open', shell);
    const runsExe = runCommand(await realpath(join(root, 'setup.exe')), false) !== null;
    assert.deepEqual(program.ok === false && program.error === 'choose' && [program.file.actions, program.file.preview], [runsExe ? ['run', 'reveal'] : ['reveal'], undefined]);
    assert.deepEqual(await openLocalFile(root, 'setup.exe', 'edit', shell), { ok: false, error: 'unsupported' });
    const other = await openLocalFile(root, 'data.yaml', 'open', shell);
    assert.equal(other.ok === false && other.error === 'choose' && other.file.kind, 'other');
    assert.deepEqual(await openLocalFile(root, 'data.yaml', 'run', shell, [], sha256('key: synthetic')), { ok: true });
    assert.deepEqual(calls.pop(), ['open', await realpath(join(root, 'data.yaml'))]);
    // A document opens at a click and is not run; a folder opens too.
    assert.deepEqual(await openLocalFile(root, 'notes.md', 'run', shell), { ok: false, error: 'unsupported' });
    assert.deepEqual(await openLocalFile(root, 'tools', 'open', shell), { ok: true });
    assert.deepEqual(calls.pop(), ['open', dirname(canonical)]);
    assert.deepEqual(await openLocalFile(root, 'gone.cmd', 'open', shell), { ok: false, error: 'missing' });
    assert.equal(calls.length, 0);
    if (run) assert.deepEqual(await openLocalFile(root, script, 'run', { ...shell, launch: async () => { throw new Error('secret'); } }, [], digest), { ok: false, error: 'failed' });
    // Only the content shown runs: without its digest, or once the file changed, Run shows the file again.
    const unseen = await openLocalFile(root, script, 'run', shell);
    assert.equal(unseen.ok === false && unseen.error === 'choose' && unseen.file.changed, true);
    await writeFile(script, '@echo off\r\ndel /q *\r\n');
    const changed = await openLocalFile(root, script, 'run', shell, [], digest);
    assert.deepEqual(changed.ok === false && changed.error === 'choose' && [changed.file.changed, changed.file.preview, changed.file.digest], [true, '@echo off\ndel /q *', sha256('@echo off\r\ndel /q *\r\n')]);
    assert.equal(calls.length, 0);
    // A NUL does not hide a script: it is shown as a mark, not as a binary without preview.
    await writeFile(script, Buffer.concat([Buffer.from('echo shown'), Buffer.from([0]), Buffer.from('\r\necho hidden')]));
    const nul = await openLocalFile(root, script, 'open', shell);
    assert.equal(nul.ok === false && nul.error === 'choose' && nul.file.preview, 'echo shown\u2400\necho hidden');
  } finally { await rm(root, { recursive: true, force: true }); }
});
