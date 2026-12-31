// What the journals' readers share: which category a tool is, the few words that name an action without copying its
// content, and the guessed size of a text or a picture (only to split what was measured, engine.ts).

import type { Category } from '../../shared/tokens';

const FILES = new Set(['Read', 'NotebookRead', 'Glob', 'Grep', 'LS', 'view_image']);
const COMMANDS = new Set(['Bash', 'PowerShell', 'BashOutput', 'KillShell', 'Monitor', 'TaskOutput', 'TaskStop', 'exec', 'exec_command', 'shell', 'shell_command', 'write_stdin', 'wait']);
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']);
const AGENTS = new Set(['Agent', 'Task', 'Workflow', 'spawn_agent']);

/** A server's category, under the name its tools carry ("claude.ai Docs" is `claude_ai_Docs` there). */
export const mcpCategory = (server: string): Category => (server === 'claude-in-chrome' ? 'chrome' : `mcp:${server.replace(/[^A-Za-z0-9_-]/g, '_')}`);

export function toolOf(name: string): { cat: Category; detail: string } {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return { cat: mcpCategory(mcp[1]), detail: mcp[2] };
  const cat: Category = FILES.has(name)
    ? 'files'
    : COMMANDS.has(name)
      ? 'commands'
      : EDITS.has(name)
        ? 'edits'
        : AGENTS.has(name)
          ? 'agents'
          : /^web_?search$/i.test(name)
            ? 'websearch'
            : /^web_?fetch$/i.test(name)
              ? 'webfetch'
              : 'tools';
  return { cat, detail: name };
}

const short = (text: string, max = 48): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? '';

/** Programs whose next word says what they do ("git log", "npm test"); any other keeps its name alone. */
const VERBS = new Set(['git', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'gh', 'docker', 'cargo', 'go', 'kubectl', 'supabase', 'wrangler', 'pip', 'uv', 'make', 'systemctl', 'brew', 'apt', 'dotnet', 'flutter']);

/** A leading `cd`, `sudo`, `env` or variable, quoted and substituted values included. */
const LEAD = /^\s*(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s"';&|]+)\s*(?:&&|;|\n)|(?:sudo|env)(?=\s)|[A-Za-z_]\w*=(?:"(?:\\.|[^"\\])*"|'[^']*'|\$\((?:[^()"'`]|"[^"]*"|'[^']*'|\([^()]*\))*\)|\$\{[^}]*\}|`[^`]*`|\$(?![({])|\\.|[^\s"'`$();&|<>\\])*(?=[\s;&]|$)(?:\s*(?:&&|;))?)/;

/** The program a command runs, never its arguments: nothing when the line cannot be read for sure. */
export function programOf(command: unknown): string {
  if (Array.isArray(command)) {
    const [first, ...rest] = command.map(String);
    // A shell given its script, or a program given its arguments as they are.
    if (rest.length > 1 && /^(-l?c|-command|\/c)$/i.test(rest.at(-2)!)) return programOf(rest.at(-1));
    return programOf([baseName(first ?? ''), /^[a-z][a-z-]{1,20}$/.test(rest[0] ?? '') ? rest[0] : ''].join(' '));
  }
  let text = String(command ?? '');
  for (let lead = LEAD.exec(text); lead; lead = LEAD.exec(text)) text = text.slice(lead[0].length);
  // A variable left at the head has a value this cannot delimit.
  if (/^\s*[A-Za-z_]\w*=/.test(text)) return '';
  const words = text.trim().split(/\s+/);
  const program = baseName(words[0]?.replace(/^["'(]+|["')]+$/g, '') ?? '');
  if (!/^[\w.][\w.-]{0,31}$/.test(program)) return '';
  return VERBS.has(program) && /^[a-z][a-z-]{1,20}$/.test(words[1] ?? '') ? `${program} ${words[1]}` : program;
}

export function labelOf(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const file = text(i.file_path) || text(i.notebook_path);
  if (file) return short(baseName(file));
  const command = text(i.command) || text(i.cmd);
  if (command) return programOf(command);
  if (text(i.url)) {
    try {
      return short(new URL(text(i.url)).host);
    } catch {
      return '';
    }
  }
  if (name.startsWith('mcp__') && /^[a-z_]{1,32}$/.test(text(i.action))) return text(i.action);
  if (text(i.subagent_type)) return short(text(i.subagent_type));
  if (name === 'Skill' && /^[\w:-]{1,48}$/.test(text(i.skill))) return text(i.skill);
  return '';
}

export const textTokens = (chars: number): number => chars / 3.5;
/** Calls and schemas: braces and keys make more tokens per character than prose. */
export const jsonTokens = (chars: number): number => chars / 3;

/** A picture costs a token per 28×28 patch, after being scaled to fit 2576 px and 4784 patches (Claude's limits). */
export function patches(width: number, height: number): number {
  let scale = Math.min(1, 2576 / Math.max(width, height));
  const count = () => Math.ceil((width * scale) / 28) * Math.ceil((height * scale) / 28);
  while (count() > 4784) scale *= 0.98;
  return count();
}

/** The size of a base64 PNG, JPEG or GIF, read from its first bytes. */
export function imageTokens(data: unknown): number {
  const unknown = 1500;
  if (typeof data !== 'string') return unknown;
  const head = Buffer.from(data.slice(0, 90_000), 'base64');
  if (head.length > 24 && head.readUInt32BE(0) === 0x89504e47) return patches(head.readUInt32BE(16), head.readUInt32BE(20));
  if (head.length > 10 && head.toString('latin1', 0, 3) === 'GIF') return patches(head.readUInt16LE(6), head.readUInt16LE(8));
  if (head.length > 4 && head[0] === 0xff && head[1] === 0xd8) {
    let at = 2;
    while (at + 9 < head.length && head[at] === 0xff) {
      const marker = head[at + 1];
      if (marker >= 0xc0 && marker <= 0xc3) return patches(head.readUInt16BE(at + 7), head.readUInt16BE(at + 5));
      at += 2 + head.readUInt16BE(at + 2);
    }
  }
  return unknown;
}

/** The server of each MCP name in a list, to split what names them. */
export function serversIn(names: unknown): string[] {
  return (Array.isArray(names) ? names : []).map((n) => /^mcp__(.+?)__/.exec(String(n))?.[1] ?? '');
}
