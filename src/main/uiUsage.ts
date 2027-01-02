import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { readdir, readFile, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { addBatch, DAYS_KEPT, dayKey, dayText, emptyDay, exportText, isDayKey, lastDays, parseDay, reportOf, usageFacts, type ExportFormat, type UsageDay, type UsageReport } from '../shared/uiUsage';
import { StateWriter } from './stateWriter';

/** What the page sends within this long is saved at once. */
const SAVE_MS = 5_000;
const fileDay = (name: string): string | null => (name.endsWith('.json') && isDayKey(name.slice(0, -5)) ? name.slice(0, -5) : null);

/**
 * How the app is used, one small file of totals per local day in `<userData>/ui-usage` (docs/usage-locale.md). Nothing
 * is sent anywhere. Switched off, nothing is counted nor written, the folder included; what was counted stays until the
 * user erases it.
 */
export class UiUsage {
  readonly dir: string;
  private today: UsageDay | null = null;
  private writer: StateWriter | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The day this start of the app was last counted in. */
  private launchedOn = '';

  constructor(
    dataDir: string,
    private on: boolean,
    private readonly now: () => number = Date.now,
  ) {
    this.dir = join(dataDir, 'ui-usage');
  }

  set(on: boolean): void {
    // What was counted until then is kept.
    if (!on) this.stop();
    this.on = on;
  }

  /** What the page counted since its last report. */
  add(batch: unknown): void {
    if (!this.on) return;
    const day = this.dayOf(dayKey(this.now()));
    if (!addBatch(day, batch)) return;
    if (this.launchedOn !== day.day) {
      this.launchedOn = day.day;
      day.launches++;
    }
    this.timer ??= setTimeout(() => this.save(), SAVE_MS);
  }

  /** Every day kept, oldest first. */
  async days(): Promise<UsageDay[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const read = names.flatMap((name) => {
      const day = fileDay(name);
      return day && day !== this.today?.day ? [readFile(join(this.dir, name), 'utf8').then((text) => parseDay(day, text), () => null)] : [];
    });
    const days = (await Promise.all(read)).filter((d) => d !== null);
    if (this.today?.launches) days.push(structuredClone(this.today));
    return days.sort((a, b) => a.day.localeCompare(b.day));
  }

  async report(): Promise<UsageReport> {
    return reportOf(this.dir, this.on, await this.days(), this.now());
  }
  /** The text of the hub's tool, over the last `period` days (30 at most). */
  async facts(period: number): Promise<string> {
    return usageFacts(await this.report(), period, this.now());
  }
  async export(format: ExportFormat): Promise<string> {
    return exportText(await this.days(), format, this.now());
  }

  /** Erases all of it; the count goes on from zero when it is on. */
  async clear(): Promise<void> {
    const writer = this.writer;
    this.forget();
    this.launchedOn = '';
    // A save under way would put its file back.
    await writer?.idle();
    // Its own files only: the folder goes when nothing else is in it.
    for (const name of await readdir(this.dir).catch(() => [] as string[])) if (/^\d{4}-\d{2}-\d{2}\.json(?:\.tmp(?:-sync)?)?$/.test(name)) await rm(join(this.dir, name), { force: true });
    await rmdir(this.dir).catch(() => undefined);
  }

  /** The app closes, the count is switched off or the day ends: on disk when it returns. */
  stop(): void {
    this.flush();
    this.forget();
  }

  /** What was counted until now is on disk when it returns. */
  flush(): void {
    // A save under way may not land: the same text again costs nothing (stateWriter.ts).
    if (this.today && this.writer && this.launchedOn === this.today.day) {
      try {
        mkdirSync(this.dir, { recursive: true });
        this.writer.writeSync(dayText(this.today));
      } catch (err) {
        console.error('usage save failed:', err instanceof Error ? err.message : err);
      }
    }
  }

  private forget(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.today = null;
    this.writer = null;
  }

  private save(): void {
    this.timer = null;
    if (!this.today || !this.writer) return;
    try {
      mkdirSync(this.dir, { recursive: true });
    } catch {
      return; // Said by the write itself, next time.
    }
    this.writer.write(dayText(this.today));
  }

  /** The day being counted: read from its file at the first count of a start, and at midnight. */
  private dayOf(key: string): UsageDay {
    if (this.today?.day === key) return this.today;
    // The day left behind is on disk before the new one starts.
    if (this.today) this.stop();
    const file = join(this.dir, `${key}.json`);
    let day = emptyDay(key);
    try {
      day = parseDay(key, readFileSync(file, 'utf8'));
    } catch {
      // The first count of that day.
    }
    this.writer = new StateWriter(file, (err) => console.error('usage save failed:', err instanceof Error ? err.message : err));
    this.prune(key);
    return (this.today = day);
  }

  /** Once a day at most: the days too old go. */
  private prune(today: string): void {
    const [oldest] = lastDays(DAYS_KEPT, new Date(`${today}T12:00:00`).getTime());
    let names: string[] = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return; // Nothing kept yet.
    }
    for (const name of names) {
      const day = fileDay(name);
      if (day && day < oldest) void rm(join(this.dir, name), { force: true }).catch(() => undefined);
    }
  }
}
