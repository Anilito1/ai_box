import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, type Stats } from 'node:fs';
import { chmod, copyFile, mkdtemp, open, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';
import { isLocalFileAction, localFileActions, localFilePath, showInvisible, type LocalFileKind, type LocalFileResult } from '../shared/localFiles';

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
};
const safeTypes = new Set(['.txt', '.md', '.markdown', '.csv', '.json', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico', '.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mp3', '.wav', '.ogg', '.flac', '.srt']);
/** Scripts: text an interpreter runs. Always shown as text, even with a NUL in it (cmd skips those). */
const scriptTypes = new Set([
  '.bat', '.cmd', '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.wsc', '.sct', '.hta', '.url', '.reg', '.inf', '.scf', '.ahk',
  '.iqy', '.jnlp', '.rdp', '.theme', '.library-ms', '.search-ms', '.settingcontent-ms', '.sh', '.bash', '.zsh', '.ksh', '.csh', '.fish',
  '.command', '.tool', '.terminal', '.desktop', '.applescript', '.py', '.pyw', '.rb', '.pl', '.php',
]);
/** Opened, these run code, install, mount or change settings: a click shows them first, and runs them on request only. */
const executableTypes = new Set([
  ...scriptTypes, '.exe', '.com', '.msi', '.msp', '.msix', '.appx', '.scr', '.pif', '.cpl', '.lnk', '.msc', '.chm', '.application', '.appref-ms',
  '.xll', '.xlam', '.ppam', '.docm', '.dotm', '.xlsm', '.xltm', '.pptm', '.potm', '.themepack', '.diagcab', '.gadget', '.iso', '.img', '.vhd',
  '.vhdx', '.appimage', '.run', '.scpt', '.pkg', '.dmg', '.deb', '.rpm', '.jar', '.appinstaller', '.msixbundle', '.appxbundle', '.xbap',
  '.psc1', '.ps1xml', '.msh', '.shs', '.job', '.vsto',
]);
const launchablePackage = /\.(?:app|workflow|bundle|plugin|prefpane|saver|service|wdgt|action)$/i;
/** Windows: a folder named `name.{CLSID}` opens a shell object, not a folder. */
const shellObject = /\.\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$/i;
const secretName = /^(?:id_rsa|id_ed25519|id_ecdsa|id_dsa|credentials|secrets?)(?:[._-]|$)/i;
const keyFile = /\.(?:pem|key|p12|pfx|ppk|jks|keystore|kdbx)$/i;
/** Settings and secrets: a hidden name (.env, .ssh), a key or credentials file. */
const hidden = (part: string) => part.startsWith('.') || secretName.test(part) || keyFile.test(part);
const privatePath = (path: string) => path.split(/[\\/]/).some((part) => hidden(part) || launchablePackage.test(part));
export interface LaunchCommand {
  file: string;
  args: string[];
  cwd: string;
  /** Windows: the arguments are already one quoted command line (cmd's own rules, not the C runtime's). */
  verbatim?: boolean;
}
export interface LocalFileShell {
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
  /** Starts a command on its own; rejects when it could not start. */
  launch(command: LaunchCommand): Promise<void>;
}
type LocalFileError = Extract<LocalFileResult, { ok: false; error: 'invalid' | 'outside' | 'missing' | 'unsupported' | 'failed' }>;
type Located = { ok: true; path: string; info: Stats; rels: string[] } | LocalFileError;

/** `name`: the input is a path of the disk, not a link a message wrote: `#`, `%`, `?` and `:12` are part of it. */
async function findLocalFile(workspace: string | undefined, input: unknown, also: string[], guard: boolean, name = false): Promise<Located> {
  if (!workspace || typeof input !== 'string') return { ok: false, error: 'invalid' };
  const path = name ? (/[\x00-\x1f\x7f]/.test(input) ? '' : input) : localFilePath(input);
  if (!path || (!name && (/[%#?]/.test(path) || (process.platform !== 'win32' && /[\\:]/.test(path))))) return { ok: false, error: 'invalid' };
  if (process.platform === 'win32') {
    const tail = /^[a-z]:[\\/]/i.test(path) ? path.slice(2) : path;
    // Alternate data streams, device names and Win32 name trimming must not change the checked target.
    if (/[<>:"|*]/.test(tail) || tail.split(/[\\/]/).some((part) => /[. ]$/.test(part) && part !== '.' && part !== '..' || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return { ok: false, error: 'invalid' };
  }
  const target = resolve(resolve(workspace), path);
  const lexicalRoot = [workspace, ...also].map((root) => resolve(root)).find((root) => inside(root, target));
  if (!lexicalRoot) return { ok: false, error: 'outside' };
  const lexical = relative(lexicalRoot, target);
  if (guard && privatePath(lexical)) return { ok: false, error: 'unsupported' };
  try {
    const root = await realpath(lexicalRoot);
    const canonical = await realpath(target);
    if (!inside(root, canonical)) return { ok: false, error: 'outside' };
    const rel = relative(root, canonical);
    if (guard && (launchablePackage.test(canonical) || privatePath(rel))) return { ok: false, error: 'unsupported' };
    return { ok: true, path: canonical, info: await stat(canonical), rels: [lexical, rel] };
  } catch (error) {
    return { ok: false, error: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'failed' };
  }
}

/**
 * A path a message names, checked against the folders it may come from: the workspace it is relative to, then `also`.
 * Gives its canonical path (links resolved) once it is inside one of them and not private. No raw OS errors.
 */
export async function locateLocalFile(workspace: string | undefined, input: unknown, also: string[] = []): Promise<{ ok: true; path: string; info: Stats } | LocalFileError> {
  return findLocalFile(workspace, input, also, true);
}

const systemRoot = (env: NodeJS.ProcessEnv) => (/^[a-z]:\\[^"%]*$/i.test(env.SystemRoot ?? '') ? env.SystemRoot! : 'C:\\Windows');

/** The system's own folders: nothing in them runs from a link (a document there still opens). */
export function systemPath(path: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  if (platform !== 'win32') return /^\/(?:bin|boot|dev|etc|lib|lib32|lib64|libexec|proc|sbin|sys|usr|System|Library|private\/etc)(?:\/|$)/.test(path);
  const target = win32.resolve(path).toLowerCase();
  return [systemRoot(env), env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', env.ProgramData || 'C:\\ProgramData']
    .map((root) => win32.resolve(root).toLowerCase())
    .some((root) => target === root || target.startsWith(root.endsWith('\\') ? root : `${root}\\`));
}

export interface LocalFileFacts {
  path: string;
  /** The path relative to the folder it was found in, as written and with links resolved. */
  rels: string[];
  type: 'folder' | 'file' | 'special';
  /** POSIX execute bit. */
  executable: boolean;
}

/** What a located path is: a folder or a document opens at a click; the others show their actions first. */
export function classifyLocalFile(f: LocalFileFacts, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { kind: LocalFileKind; reason?: 'private' | 'system' } {
  const privateRel = (rel: string) => {
    const parts = rel.split(/[\\/]/).filter(Boolean);
    // A bundle (Name.app) is a program to run; what is inside one is not a file to open.
    return parts.some(hidden) || parts.slice(0, -1).some((part) => launchablePackage.test(part));
  };
  if (f.rels.some(privateRel)) return { kind: 'protected', reason: 'private' };
  const name = f.path.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  const guarded = (kind: LocalFileKind) => (systemPath(f.path, platform, env) ? { kind: 'protected' as const, reason: 'system' as const } : { kind });
  if (f.type === 'folder') return launchablePackage.test(name) || (platform === 'win32' && shellObject.test(name)) ? guarded('executable') : { kind: 'folder' };
  if (f.type !== 'file') return { kind: 'protected', reason: 'system' };
  const ext = posix.extname(name).toLowerCase();
  if (safeTypes.has(ext)) return { kind: 'document' };
  // Without an extension, the execute bit decides what the file manager does with it.
  if (executableTypes.has(ext) || (platform !== 'win32' && !ext && f.executable)) return guarded('executable');
  return guarded('other');
}

const PREVIEW_BYTES = 16 * 1024;
const PREVIEW_LINES = 200;

/**
 * The first lines of a file, shown before running it; null when it is not text (a script always is). Controls (a lone
 * carriage return included) and invisible or bidirectional characters become visible marks: what is shown is what runs.
 * `bytewise`: cmd reads a .bat or .cmd byte by byte, so it is never decoded as UTF-16 (a UTF-16 character can hide a
 * line break there).
 */
export function previewText(head: Buffer, size: number, script = false, bytewise = false): { text: string; truncated: boolean } | null {
  let text: string;
  if (head[0] === 0xff && head[1] === 0xfe && !bytewise) text = head.subarray(2).toString('utf16le');
  else if (head.includes(0) && !script) return null;
  else text = head.toString('utf8').replace(/^\ufeff/, '');
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return {
    text: showInvisible(lines.slice(0, PREVIEW_LINES).join('\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, (c) => String.fromCharCode(c === '\x7f' ? 0x2421 : 0x2400 + c.charCodeAt(0)))),
    truncated: size > head.length || lines.length > PREVIEW_LINES,
  };
}

async function readHead(path: string): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(PREVIEW_BYTES);
    const { bytesRead } = await file.read(buffer, 0, PREVIEW_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

const HASHED_BYTES = 64 * 1024 * 1024;
/**
 * The content as it is now, from a single reading: its first bytes (the preview) and a hash of the whole, so the digest
 * covers what is shown. Past 64 MiB, the size and date (a program then has no preview anyway).
 */
async function readContent(path: string, info: Stats): Promise<{ head: Buffer; digest: string }> {
  if (info.size > HASHED_BYTES) return { head: await readHead(path), digest: `size:${info.size}:${info.mtimeMs}` };
  const hash = createHash('sha256');
  const head: Buffer[] = [];
  let kept = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
    if (kept < PREVIEW_BYTES) {
      const part = (chunk as Buffer).subarray(0, PREVIEW_BYTES - kept);
      head.push(part);
      kept += part.length;
    }
  }
  return { head: Buffer.concat(head), digest: hash.digest('hex') };
}

/** Without the execute bit, a script still runs through its interpreter. */
const interpreters: Record<string, string[]> = {
  '.sh': ['/bin/bash'], '.bash': ['/bin/bash'], '.command': ['/bin/bash'], '.tool': ['/bin/bash'], '.zsh': ['/bin/zsh'], '.ksh': ['/bin/ksh'],
  '.csh': ['/bin/csh'], '.fish': ['/usr/bin/env', 'fish'], '.py': ['/usr/bin/env', 'python3'], '.rb': ['/usr/bin/env', 'ruby'],
  '.pl': ['/usr/bin/env', 'perl'], '.php': ['/usr/bin/env', 'php'], '.jar': ['/usr/bin/env', 'java', '-jar'],
};
// Terminal runs it where the user sees it: `quoted form of` quotes each argument for the shell, nothing is interpolated.
const terminalScript = [
  'on run argv', 'set cmdline to "cd " & quoted form of item 1 of argv & " &&"', 'repeat with i from 2 to count of argv',
  'set cmdline to cmdline & " " & quoted form of item i of argv', 'end repeat', 'tell application "Terminal"', 'activate', 'do script cmdline',
  'end tell', 'end run',
];

/**
 * What runs a file in its own folder, as a double-click in the file manager would; null when it cannot be run safely.
 * Windows: cmd's `start` (the file's default action) from the file's folder, PowerShell for a .ps1 (whose default action
 * is to edit it). Every program is named by its full path: the file's folder is the current one, searched first.
 */
export function runCommand(path: string, executable: boolean, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): LaunchCommand | null {
  if (/[\x00-\x1f]/.test(path)) return null;
  if (platform === 'win32') {
    // cmd expands %…% even between quotes; delayed expansion (!) is off.
    if (/[%"]/.test(path)) return null;
    const system32 = win32.join(systemRoot(env), 'System32');
    const target = /\.ps1$/i.test(path)
      ? `"${win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')}" -NoProfile -ExecutionPolicy Bypass -NoExit -File "${path}"`
      : `"${path}"`;
    return { file: win32.join(system32, 'cmd.exe'), args: ['/d', '/v:off', '/s', '/c', `"start "" ${target}"`], cwd: win32.dirname(path), verbatim: true };
  }
  const cwd = posix.dirname(path);
  const ext = posix.extname(path).toLowerCase();
  if (platform === 'darwin' && (launchablePackage.test(path) || ext === '.pkg' || ext === '.dmg')) return { file: '/usr/bin/open', args: [path], cwd };
  const runner = executable ? [] : interpreters[ext];
  if (!runner) return null;
  if (platform === 'darwin') return { file: '/usr/bin/osascript', args: [...terminalScript.flatMap((line) => ['-e', line]), cwd, ...runner, path], cwd };
  return runner.length ? { file: runner[0], args: [...runner.slice(1), path], cwd } : { file: path, args: [], cwd };
}

/** The system's text editor on the file itself; null where there is none to name (Linux: a .txt copy opens instead). */
export function editCommand(path: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): LaunchCommand | null {
  if (platform === 'win32') return { file: win32.join(systemRoot(env), 'System32', 'notepad.exe'), args: [path], cwd: win32.dirname(path) };
  if (platform === 'darwin') return { file: '/usr/bin/open', args: ['-t', path], cwd: posix.dirname(path) };
  return null;
}

/** Starts a command detached from the hub. On Windows cmd itself gets no console: the window shown is the one `start` opens. */
export function launchDetached(command: LaunchCommand): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(command.file, command.args, { cwd: command.cwd, detached: true, stdio: 'ignore', windowsVerbatimArguments: command.verbatim ?? false });
    child.once('error', fail);
    child.once('spawn', () => {
      child.unref();
      done();
    });
  });
}

/**
 * Receives the workspace from session state, never from the renderer. No raw OS errors cross IPC. `also`: folders the
 * hub itself saves files in (the generated videos), opened from any conversation under the same rules.
 * `open` opens only what runs nothing (a folder, a document); anything else comes back as `choose`, with what it is and
 * the actions allowed on it, and each of those actions is checked again here when the user picks it. `run` runs only the
 * content shown: given another `digest` (the file changed since), it comes back as `choose`, with the new content.
 * `name`: `input` is a path git gave, taken as it is.
 */
export async function openLocalFile(
  workspace: string | undefined, input: unknown, action: unknown, shell: LocalFileShell, also: string[] = [], digest?: unknown, name = false,
): Promise<LocalFileResult> {
  if (!isLocalFileAction(action)) return { ok: false, error: 'invalid' };
  const found = await findLocalFile(workspace, input, also, false, name);
  if (!found.ok) return found;
  const { path, info } = found;
  const type = info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'special';
  const executable = (info.mode & 0o111) !== 0;
  const { kind, reason } = classifyLocalFile({ path, rels: found.rels, type, executable });
  try {
    if (action === 'reveal') {
      shell.showItemInFolder(path);
      return { ok: true };
    }
    if (kind === 'folder' || kind === 'document') {
      if (action !== 'open') return { ok: false, error: 'unsupported' };
      return (await shell.openPath(path)) ? { ok: false, error: 'failed' } : { ok: true };
    }
    // A protected file's content is never read, not even to show it; a bundle (a folder) has none to show.
    const content = kind === 'protected' ? null : !info.isFile() ? { head: null, digest: 'folder' } : action === 'edit' ? { head: await readHead(path).catch(() => null), digest: undefined } : await readContent(path, info);
    const ext = posix.extname(path).toLowerCase();
    const preview = content?.head ? previewText(content.head, info.size, scriptTypes.has(ext), ext === '.bat' || ext === '.cmd') : null;
    // Run only where something can run it: not a .exe on Linux, nor a file without its execute bit or a known interpreter.
    const runnable = kind !== 'executable' || runCommand(path, executable) !== null;
    const actions = localFileActions(kind, preview !== null).filter((a) => a !== 'run' || runnable);
    const now = content?.digest;
    const choose = (changed: boolean): LocalFileResult => ({
      ok: false, error: 'choose',
      file: { path, kind, ...(reason && { reason }), actions, ...(preview && { preview: preview.text, truncated: preview.truncated }), ...(now && { digest: now }), ...(changed && { changed }) },
    });
    if (action === 'open') return choose(false);
    if (!actions.includes(action)) return { ok: false, error: 'unsupported' };
    if (action === 'run' && digest !== now) return choose(true);
    if (action === 'edit') return (await editFile(path, shell)) ? { ok: true } : { ok: false, error: 'failed' };
    // A type the hub does not know opens with its default application, at the user's request.
    if (kind === 'other') return (await shell.openPath(path)) ? { ok: false, error: 'failed' } : { ok: true };
    const command = runCommand(path, executable);
    if (!command) return { ok: false, error: 'failed' };
    await shell.launch(command);
    return { ok: true };
  } catch {
    return { ok: false, error: 'failed' };
  }
}

const EDIT_COPY_BYTES = 8 * 1024 * 1024;

async function editFile(path: string, shell: LocalFileShell): Promise<boolean> {
  const command = editCommand(path);
  if (command) {
    await shell.launch(command);
    return true;
  }
  // A read-only copy: the editor saving it would otherwise lose the user's changes silently.
  if ((await stat(path)).size > EDIT_COPY_BYTES) return false;
  const copy = join(await mkdtemp(join(tmpdir(), 'ai-box-text-')), `${basename(path)}.txt`);
  await copyFile(path, copy);
  await chmod(copy, 0o444);
  return !(await shell.openPath(copy));
}
