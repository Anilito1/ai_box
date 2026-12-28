import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';

// "Allow everything" asks nothing: these few commands no one can undo are refused by the hub itself, without a card.
// Not a sandbox: only what the command plainly says is refused. A target the hub cannot read (an unknown variable, a
// script, a glob) goes through.

/** What a refused command would have done: the key of its text (`guard.*`). */
export type Irreversible = 'root' | 'home' | 'desktop' | 'repo' | 'git' | 'disk' | 'power';

interface Word {
  text: string;
  /** An operator (`;`, `|`, `(`, `>`…), never a quoted character. */
  op: boolean;
  /** Holds a variable or a substitution the hub cannot read. */
  unknown: boolean;
  /** The substitutions in it (`$(…)`, backquotes): commands of their own. */
  runs?: string[];
}

export interface GuardContext {
  /** Null: a folder the hub cannot tell; only absolute paths are read. */
  cwd: string | null;
  home?: string;
  powershell?: boolean;
}

const SHELLS = /^(ba|z|da|k)?sh$/;
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'time', 'exec', 'command', 'builtin', 'nohup', 'setsid']);
/** The options of the wrappers below that take a value. */
const WRAPPER_VALUES: Record<string, RegExp> = {
  sudo: /^(-[ugphCDRTrt]|--(user|group|prompt|host|chdir|chroot|role|type|close-from|command-timeout))$/,
  doas: /^-[uC]$/,
  env: /^(-[uCS]|--(unset|chdir))$/,
  nice: /^(-n|--adjustment)$/,
  ionice: /^(-[cnp]|--(class|classdata))$/,
  timeout: /^(-[ks]|--(signal|kill-after))$/,
};
const DISK = /^\/dev\/(sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|mmcblk\d|r?disk\d|mapper\/|md\d|dm-\d|disk\/)/;
/** Folders whose repos are throwaway copies: a clone made for a test may go. */
const THROWAWAY = /^\/(tmp|var\/tmp|dev\/shm)\/|\/\.aibox\/scratch\/|\/\.scratch\/|\/\.cache\//;
/** Where `$PWD` stood in a word: its value is known only when the command runs. */
const PWD = '\0';

/** What a shell line would plainly destroy for good, or null. */
export function irreversible(command: string, ctx: GuardContext): Irreversible | null {
  try {
    return scan(command, { home: homedir(), ...ctx }, new Map(), 0);
  } catch {
    // A path the system refuses to look at, a line too deep to read: in doubt, it goes through.
    return null;
  }
}

/** Null: assigned, to something the hub cannot read. */
type Vars = Map<string, string | null>;
type Context = GuardContext & { home: string };

function scan(command: string, ctx: Context, vars: Vars, depth: number): Irreversible | null {
  if (depth > 4) return null;
  let cwd = ctx.cwd;
  const outer: (string | null)[] = [];
  let words: Word[] = [];
  /** In `name=( … )`, `name()`, `[[ x =~ (…) ]]` or a `case` label: words, not commands. */
  let plain = false;
  const inner = (script: string) => scan(script, { ...ctx, cwd }, new Map(vars), depth + 1);
  const run = (): Irreversible | null => {
    const all = words.map((w) => (w.text.includes(PWD) ? { ...w, text: w.text.replaceAll(PWD, cwd ?? ''), unknown: w.unknown || cwd === null } : w));
    words = [];
    for (const w of all) {
      for (const script of w.runs ?? []) {
        const found = inner(script);
        if (found) return found;
      }
    }
    if (all.some((w, i) => w.op && w.text.startsWith('>') && !!all[i + 1] && DISK.test(all[i + 1].text))) return 'disk';
    // What a redirection names is neither an argument nor a target.
    const names = all.filter((w, i) => !w.op && !all[i - 1]?.op);
    if (track(vars, names)) return null;
    const argv = unwrap(names);
    const name = commandName(argv[0]);
    if (name === 'cd' || name === 'pushd' || name === 'set-location') {
      const to = argv.slice(1).find((w) => !w.text.startsWith('-') || w.text === '-');
      cwd = !to ? homeOf(vars, ctx) : to.unknown || to.text === '-' || (cwd === null && !isAbsolutePath(to.text)) ? null : resolve(cwd ?? '/', native(to.text));
      return null;
    }
    if (name === 'popd') cwd = null;
    if (SHELLS.test(name)) {
      const c = argv.findIndex((w) => /^-[a-z]*c$/.test(w.text));
      return c > 0 && argv[c + 1] ? inner(argv[c + 1].text) : null;
    }
    if (name === 'eval') return inner(argv.slice(1).map((w) => w.text).join(' '));
    return destroys(name, argv.slice(1), cwd, ctx);
  };
  for (const w of [...split(command, ctx, vars), { text: ';', op: true, unknown: false }]) {
    if (!w.op || /^[<>]/.test(w.text)) {
      words.push(w);
      continue;
    }
    if (w.text === '(' && words.length > 0 && !words.every((x) => KEYWORDS.has(x.text))) {
      plain = true;
      words = [];
    } else if (plain || (w.text === ')' && outer.length === 0) || (w.text === '|' && words.length === 1)) words = [];
    const found = run();
    if (found) return found;
    if (w.text === '(') outer.push(cwd);
    else if (w.text === ')') {
      plain = false;
      if (outer.length > 0) cwd = outer.pop() ?? null;
    }
  }
  return null;
}

/** The home folder as the line sees it: a test may have moved it. Null: moved somewhere the hub cannot tell. */
const homeOf = (vars: Vars, ctx: Context): string | null => (vars.has('HOME') ? (vars.get('HOME') ?? null) : ctx.home);

/** Keeps the variables a command sets; whether that is all it does. */
function track(vars: Vars, words: Word[]): boolean {
  if (words.length > 0 && words.every((w) => /^[A-Za-z_]\w*=/.test(w.text) || w.text === 'export')) {
    for (const w of words) {
      const eq = w.text.indexOf('=');
      if (eq > 0) vars.set(w.text.slice(0, eq), w.unknown ? null : w.text.slice(eq + 1));
    }
    return true;
  }
  // A name a loop or `read` fills is no longer the one assigned before.
  const [first, ...rest] = words.filter((w) => !KEYWORDS.has(w.text));
  if (/^(for|read|select|local|declare|typeset|unset|mapfile|readarray)$/.test(first?.text ?? '')) for (const w of rest) vars.set(w.text.split('=')[0], null);
  return false;
}

const WINDOWS = process.platform === 'win32';
/** A path as this system writes it: Git Bash's `/c/Users` is `C:/Users`. */
const native = (path: string) => (WINDOWS ? path.replace(/^\/([a-z])(?=\/|$)/i, '$1:/') : path);
const isAbsolutePath = (path: string) => /^([\\/]|[a-z]:)/i.test(path);

const commandName = (w: Word | undefined): string => (!w || w.unknown ? '' : basename(w.text.replace(/\\/g, '/')).replace(/\.exe$/i, '').toLowerCase());

/** Past the keywords, the assignments and the wrappers (`sudo`, `env`, `timeout 5`…) in front of a command. */
function unwrap(words: Word[]): Word[] {
  let i = 0;
  while (i < words.length) {
    const { text } = words[i];
    if (KEYWORDS.has(text) || /^[A-Za-z_]\w*=/.test(text)) {
      i++;
      continue;
    }
    const valued = WRAPPER_VALUES[commandName(words[i])];
    if (!valued) break;
    const wrapper = commandName(words[i++]);
    while (i < words.length && words[i].text.startsWith('-')) i += valued.test(words[i].text) ? 2 : 1;
    if (wrapper === 'timeout') i++;
  }
  return words.slice(i);
}

function destroys(name: string, args: Word[], cwd: string | null, ctx: Context): Irreversible | null {
  const texts = args.filter((w) => !w.unknown).map((w) => w.text);
  const has = (re: RegExp) => texts.some((a) => re.test(a));
  if (/^(mkfs(\..+)?|mke2fs|mkswap|blkdiscard|shred|tee)$/.test(name) && has(DISK)) return 'disk';
  if (name === 'wipefs' && has(DISK) && has(/^(-[a-z]*a[a-z]*|--all)$/)) return 'disk';
  if (name === 'dd' && texts.some((a) => a.startsWith('of=') && DISK.test(a.slice(3)))) return 'disk';
  if (name === 'cp' && DISK.test(texts.at(-1) ?? '')) return 'disk';
  if (name === 'sgdisk' && has(DISK) && has(/^(-Z|-o|--zap(-all)?|--clear)$/)) return 'disk';
  if (name === 'parted' && has(DISK) && has(/^(mklabel|mktable|mkpart|rm)$/)) return 'disk';
  if (name === 'diskutil' && has(/^(erase|partition|zero|secureErase)/i)) return 'disk';
  if (name === 'format' && has(/^[a-z]:$/i)) return 'disk';
  if (/^(format-volume|clear-disk|initialize-disk)$/.test(name)) return 'disk';

  if (/^(poweroff|halt|reboot|stop-computer|restart-computer)$/.test(name) && !has(/^(--help|--version|-w|--wtmp-only|-whatif)$/i)) return 'power';
  if (name === 'shutdown' && !has(/^(-c|-k|\/a|\/\?|--help|--show)$/)) return 'power';
  if (/^(systemctl|loginctl)$/.test(name) && /^(poweroff|reboot|halt|kexec|soft-reboot)$/.test(texts.find((a) => !a.startsWith('-')) ?? '')) return 'power';
  if (/^(init|telinit)$/.test(name) && /^[06]$/.test(texts[0] ?? '')) return 'power';

  for (const w of removed(name, args, ctx)) {
    if (w.unknown || (cwd === null && !isAbsolutePath(w.text))) continue;
    const found = protectedFolder(w.text, cwd ?? '/', ctx.home);
    if (found) return found;
  }
  return null;
}

const recurses = (flags: string[]) => flags.some((f) => /^(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)$/.test(f));

/** What a command deletes with everything inside. */
function removed(name: string, args: Word[], ctx: Context): Word[] {
  if (name === 'find') {
    while (/^-[LHP]$/.test(args[0]?.text ?? '')) args = args.slice(1);
    const first = args.findIndex((w) => /^[-(!]/.test(w.text));
    if (first < 1) return [];
    const tests = args.slice(first).map((w) => w.text);
    const exec = tests.findIndex((a) => a === '-exec' || a === '-execdir');
    const stop = tests.findIndex((a, i) => i > exec && (a === ';' || a === '+'));
    const execs = exec < 0 ? [] : tests.splice(exec, (stop < 0 ? tests.length : stop + 1) - exec);
    const deletes = tests.includes('-delete') || (execs[1] === 'rm' && recurses(execs));
    // Any other test narrows what goes: only a bare `find <folder> -delete` empties it.
    return deletes && tests.every((a) => /^(-delete|-depth|-xdev|-mount|-mindepth|-maxdepth|\d+)$/.test(a)) ? args.slice(0, first) : [];
  }
  if (ctx.powershell ? !/^(remove-item|ri|rm|rmdir|rd|del|erase)$/.test(name) : name !== 'rm') return [];
  const end = args.findIndex((w) => w.text === '--');
  const flags = (end < 0 ? args : args.slice(0, end)).filter((w) => w.text.startsWith('-')).map((w) => w.text);
  const recursive = ctx.powershell ? flags.some((f) => /^-r(ecurse|ecurs|ecur|ecu|ec|e)?$/i.test(f)) : recurses(flags);
  return recursive ? args.filter((w, i) => (end >= 0 && i > end) || !w.text.startsWith('-')) : [];
}

function protectedFolder(target: string, cwd: string, home: string): Irreversible | null {
  // `folder/*` empties the folder (hidden files too with `.*`); any other pattern is not read.
  const inside = /^(.*?)(?:^|[\\/])(\*|\.\*|\{\*,\.\*\}|\.\[!\.\]\*)$/.exec(target);
  const path = inside ? inside[1] || (/^[\\/]/.test(target) ? '/' : '.') : target;
  if (/[*?[\]{}]/.test(path)) return null;
  const full = resolve(cwd, native(path));
  const same = (a: string, b: string) => (WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b);
  const under = (a: string, b: string) => same(a.slice(0, b.length + 1), b + sep);
  if (full === dirname(full)) return 'root';
  // Without a slash behind it, a link goes and what it leads to stays.
  if (!inside && !/[\\/]$/.test(path) && lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  if (same(full, home) || under(home, full)) return 'home';
  if (same(dirname(full), home) && /^(Desktop|Bureau)$/i.test(basename(full))) return 'desktop';
  if (THROWAWAY.test(`${full}/`.replaceAll('\\', '/')) || temporary().some((dir) => under(full, dir))) return null;
  if (basename(full) === '.git') return isFolder(full) ? 'git' : null;
  // What git tracks comes back from its .git: only a repo that goes with it is lost.
  return ((!inside || inside[2] !== '*') && isFolder(join(full, '.git'))) || (inside?.[2] !== '.*' && holdsRepos(full)) ? 'repo' : null;
}

function temporary(): string[] {
  const dir = tmpdir();
  try {
    return [dir, realpathSync.native(dir)];
  } catch {
    return [dir];
  }
}

/** A worktree has a .git file, not a folder: its repo is elsewhere, and stays. */
const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** A folder of repos. */
function holdsRepos(dir: string): boolean {
  if (basename(dir) === 'node_modules') return false;
  try {
    return readdirSync(dir, { withFileTypes: true }).some((e) => e.isDirectory() && isFolder(join(dir, e.name, '.git')));
  } catch {
    return false;
  }
}

/** Where the `)` closing a `$(` opened just before i stands: quotes and heredocs inside are skipped. */
function closing(text: string, i: number): number {
  for (let depth = 1; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === "'") i = until(text, "'", i + 1);
    else if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '$' && text[i + 1] === '(') i = closing(text, i + 2);
      }
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
    else if (c === '<') {
      const doc = /^<<-?\s*(['"]?)(\w+)\1/.exec(text.slice(i, i + 80));
      if (!doc) continue;
      const end = new RegExp(`\\n\\t*${doc[2]}(?=\\n|\\)|$)`).exec(text.slice(i));
      i += end ? end.index + end[0].length - 1 : doc[0].length - 1;
    }
  }
  return text.length;
}
const until = (text: string, mark: string, from: number) => {
  const at = text.indexOf(mark, from);
  return at < 0 ? text.length : at;
};

/** A shell line as words and operators: quotes and simple variables read, comments and heredoc bodies left out. */
function split(command: string, ctx: Context, vars: Vars): Word[] {
  const out: Word[] = [];
  const heredocs: { end: string; tabs: boolean }[] = [];
  let word: Word | null = null;
  let quoted = false;
  const add = (text: string, unknown = false) => {
    word ??= { text: '', op: false, unknown: false };
    word.text += text;
    word.unknown ||= unknown;
  };
  const end = () => {
    if (word) {
      const before = out.at(-1);
      if (before?.op && /^<<-?$/.test(before.text)) heredocs.push({ end: word.text, tabs: before.text === '<<-' });
      if (!quoted && /^(\w+=)?~(?=$|[\\/])/.test(word.text)) {
        const home = homeOf(known, ctx);
        word.text = word.text.replace('~', () => home ?? '');
        word.unknown ||= home === null;
      }
      out.push(word);
    }
    word = null;
    quoted = false;
  };
  const op = (text: string) => {
    end();
    out.push({ text, op: true, unknown: false });
  };
  /** Reads what starts with `$` or a backquote at i (a variable, a substitution, a sum); returns where it ends. */
  const value = (i: number): number => {
    const runs = (script: string, end: number) => {
      if (script.trim() === 'pwd') add(PWD);
      else {
        add('', true);
        (word as Word).runs = [...((word as Word).runs ?? []), script];
      }
      return end + 1;
    };
    if (command[i] === '`') {
      const end = until(command, '`', i + 1);
      return runs(command.slice(i + 1, end), end);
    }
    if (command.startsWith('$((', i)) {
      add('', true);
      return until(command, '))', i) + 2;
    }
    if (command[i + 1] === '(') {
      const end = closing(command, i + 2);
      return runs(command.slice(i + 2, end), end);
    }
    const m = /^\$(?:\{(\w+)(?::?\?[^}]*)?\}|(?:env:)?([A-Za-z_]\w*))/i.exec(command.slice(i, i + 200));
    if (!m) {
      add('$', true);
      return i + 1;
    }
    const name = m[1] ?? m[2];
    const given = known.has(name) ? known.get(name) : name === 'PWD' ? PWD : /^(HOME|USERPROFILE)$/i.test(name) ? ctx.home : null;
    add(given ?? '', given == null);
    return i + m[0].length;
  };
  const known: Vars = new Map(vars);
  const escape = ctx.powershell ? '`' : '\\';
  let i = 0;
  /** Where the current command starts in `out`: its assignments count from the next one. */
  let start = 0;
  const closeCommand = () => {
    track(known, out.slice(start).filter((w, n, all) => !w.op && !all[n - 1]?.op));
    start = out.length;
  };
  while (i < command.length) {
    const c = command[i];
    if (c === escape) {
      if (command[i + 1] !== '\n') add(command[i + 1] ?? '');
      quoted = true;
      i += 2;
    } else if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (word === null) quoted = true;
      add(command.slice(i + 1, close < 0 ? undefined : close));
      i = close < 0 ? command.length : close + 1;
    } else if (c === '"') {
      if (word === null) quoted = true;
      add('');
      i++;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === escape && i + 1 < command.length) {
          add(command[i + 1]);
          i += 2;
        } else if (command[i] === '$' || (command[i] === '`' && !ctx.powershell)) i = value(i);
        else add(command[i++]);
      }
      i++;
    } else if (c === '$' || c === '`') i = value(i);
    else if (word === null && command.startsWith('((', i)) i = until(command, '))', i) + 2;
    else if (c === '\n') {
      op(';');
      closeCommand();
      i++;
      for (const h of heredocs.splice(0)) {
        while (i < command.length) {
          const eol = command.indexOf('\n', i);
          const line = command.slice(i, eol < 0 ? undefined : eol);
          i = eol < 0 ? command.length : eol + 1;
          if ((h.tabs ? line.replace(/^\t+/, '') : line) === h.end) break;
        }
      }
    } else if (/\s/.test(c)) {
      end();
      i++;
    } else if (c === '#' && word === null) {
      const eol = command.indexOf('\n', i);
      i = eol < 0 ? command.length : eol;
    } else if (/[<>]/.test(c)) {
      // `2>`: the number is the redirection's, not an argument.
      if (word && /^\d$/.test((word as Word).text)) word = null;
      const m = /^(<<<|<<-?|>>|>\||>&|<&|<>|[<>])/.exec(command.slice(i, i + 3)) as RegExpExecArray;
      op(m[0]);
      i += m[0].length;
    } else if (/[;|&()]/.test(c)) {
      op(c);
      closeCommand();
      i++;
    } else {
      add(c);
      i++;
    }
  }
  end();
  return out;
}
