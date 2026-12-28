import type { Check, CheckResult, SeenFacts } from '../shared/costs';
import { t } from './i18n';
import { bareLine, commandsOf, TEST_CMD, TESTS_FAILED } from './transcript';

/**
 * What the hub saw of a mission go by: its last tests, type check and build, the files changed since, the summaries of
 * its context, the provider's errors. Only what it saw: a CI, a subagent or a test run elsewhere is not in it.
 */
export interface MissionFacts {
  checks: Partial<Record<Check, CheckResult>>;
  /** Files changed since the last check. */
  changed: string[];
  summaries: number;
  faults: number;
  /** The line last given to the master: the same one is not said twice. */
  told: string;
}

export const newFacts = (): MissionFacts => ({ checks: {}, changed: [], summaries: 0, faults: 0, told: '' });

const CHECKS: Check[] = ['tests', 'types', 'build'];
const CHANGED_MAX = 200;
const RUN = String.raw`(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?`;
const TYPES_CMD = new RegExp(`^(?:${RUN}(?:typecheck|type-check|check-types|types|tsc)\\b|tsc\\b|vue-tsc\\b|mypy\\b|pyright\\b|cargo\\s+check\\b|deno\\s+check\\b)`);
const BUILD_CMD = new RegExp(`^(?:${RUN}build(?![-:\\w])|(?:vite|next|astro|nuxt)\\s+build\\b|cargo\\s+build\\b|go\\s+build\\b)`);
const TYPES_FAILED = /\berror TS\d+:|^Found [1-9]\d* errors?\b|\b[1-9]\d* errors?, /m;
/** A test report that says so itself, on a line that would say the failures too: what `tail` left of it is enough. */
const TESTS_PASSED = /^\s*Tests:?\s.*\b[1-9]\d* passed\b|\b[1-9]\d* passed\b.* in [\d.]+s|^\s*[1-9]\d* passing\b|^(?:#|ℹ) fail 0\b|^test result: ok\b/m;
/** The command never got to the check. */
const NOT_REACHED = /\bMissing script\b|\bERR_PNPM_NO_SCRIPT\b|\bcd:.*no such file or directory/i;
/** Asks the program about itself, checks nothing. */
const ASKS = /\s--(?:version|help|list-?tests|collect-only|showConfig|init)\b/i;
const IN_BACKGROUND = /\brunning in (?:the )?background\b/i;
/** The program kept part of the output for itself. */
const CUT = /\b(?:lines|characters|chars) truncated\b|\boutput too large\b/i;
const ANSI = /\u001b\[[\d;]*m/g;
/** Documents: changing one after the tests calls for no new test. */
const DOCUMENT = /\.(?:md|mdx|txt|rst|adoc|log)$/i;
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'ApplyPatch']);

/** The checks a command runs. */
export function checksIn(command: string): Check[] {
  const commands = commandsOf(command).filter((c) => !ASKS.test(c));
  const has = (re: RegExp) => commands.some((c) => re.test(c));
  return CHECKS.filter((c) => has(c === 'tests' ? TEST_CMD : c === 'types' ? TYPES_CMD : BUILD_CMD));
}

/** The exit code of a command, null when the program does not give it (Gemini), or the command did not run to its end. */
export function exitOf(block: { is_error?: unknown; exit_code?: unknown }, output: string, claude: boolean): number | null {
  if (typeof block.exit_code === 'number') return block.exit_code;
  if (!claude) return null;
  if (block.is_error !== true) return 0;
  const code = /^(?:Error: )?Exit code (\d+)/.exec(output)?.[1];
  return code ? Number(code) : null; // Refused, or interrupted.
}

/**
 * How a check ended. The exit code only speaks for a command alone (`npm test | tail` succeeds whatever the tests did);
 * elsewhere only the report itself is believed, else it "ran". Codes from 124 are a time limit, a program not found, a kill.
 */
export function checkResult(check: Check, command: string, exit: number | null, raw: string): CheckResult {
  const output = raw.replace(ANSI, '');
  if (IN_BACKGROUND.test(output) || (exit !== 0 && NOT_REACHED.test(output))) return 'ran';
  const line = bareLine(command).replace(/\d?>&\d|&>/g, '');
  const alone = !/\|\||[;|\n]|(?<!&)&(?!&)/.test(line) && commandsOf(command).filter((c) => !/^(?:cd|export|source|\.)\s/.test(c)).length === 1;
  if (alone && exit === 0) return 'passed';
  if (alone && exit !== null) return exit < 124 ? 'failed' : 'ran';
  if (check === 'tests' ? TESTS_FAILED.test(output) : check === 'types' && TYPES_FAILED.test(output)) return 'failed';
  return check === 'tests' && !exit && !CUT.test(output) && TESTS_PASSED.test(output) ? 'passed' : 'ran';
}

/** The files a step writes (several in one patch of Codex or Gemini). */
export function filesOf(name: string, input: unknown): string[] {
  if (!EDITS.has(name)) return [];
  const { file_path, notebook_path, changes } = (input ?? {}) as { file_path?: unknown; notebook_path?: unknown; changes?: unknown };
  const listed = Array.isArray(changes) ? changes.map((c: { path?: unknown } | null) => c?.path) : [];
  return (listed.length > 0 ? listed : [file_path ?? notebook_path]).filter((p): p is string => typeof p === 'string' && p !== '');
}

/** A finished step of the worker: the command it ran, or the files of its work it wrote. */
export function seeStep(f: MissionFacts, command: string | null, end: { failed: boolean; exit: number | null; output: string }, files: string[] = []): void {
  if (command !== null) {
    for (const check of checksIn(command)) {
      const result = checkResult(check, command, end.exit, end.output);
      if (result === 'ran' && end.failed) {
        // Refused or stopped (no exit code): nothing changes. Failed before or at the check: how it stands is not known.
        if (end.exit !== null) delete f.checks[check];
        continue;
      }
      f.checks[check] = result;
      f.changed = [];
      f.told = '';
    }
  } else if (!end.failed) {
    for (const file of files) if (!DOCUMENT.test(file) && !f.changed.includes(file) && f.changed.length < CHANGED_MAX) f.changed.push(file);
  }
}

/** The figures of the log: no text, no file name. */
export const seenOf = (f: MissionFacts): SeenFacts => ({ checks: { ...f.checks }, changed: f.changed.length, summaries: f.summaries, faults: f.faults });

/**
 * One line for the master when what the hub saw leaves a gap: a check whose last run failed, or files changed after the
 * last one. Empty when there is none, when no check was seen (nothing to say about it), or when it was already told.
 */
export function gapLine(f: MissionFacts): string {
  const of = (r: CheckResult) => CHECKS.filter((c) => f.checks[c] === r).map((c) => t(`facts.${c}`));
  const failed = of('failed');
  const passed = of('passed');
  if (failed.length === 0 && (passed.length === 0 || f.changed.length === 0)) return '';
  const parts = [
    failed.length > 0 ? t('facts.failed', { list: failed.join(', ') }) : '',
    passed.length > 0 ? t('facts.passed', { list: passed.join(', ') }) : '',
    f.changed.length > 0 ? t(f.changed.length > 1 ? 'facts.changed.many' : 'facts.changed.one', { n: f.changed.length }) : '',
  ].filter(Boolean);
  const line = t('facts.line', { facts: parts.join(t('facts.sep')) });
  if (line === f.told) return '';
  f.told = line;
  return line;
}
