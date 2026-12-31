// Where the tokens of one conversation went, request by request. Pure: the journals' readers feed it, a sink keeps
// what it finds.
//
// The provider measures each request (uncached input, cache written, cache read, output) but not what inside it cost
// what. Three facts give that back:
// - a request's prompt is the previous one plus what was added since, so the difference of two measured prompts is
//   the measured size of what was added; sizes guessed from the text only split it when several things came at once;
// - the prompt cache is a prefix: the first `read` tokens were read, the next `write` were written, the rest is
//   uncached input. So each thing's share of each kind follows from where it sits in the prompt;
// - the output is what the model just wrote: its thinking, its text and the arguments of its calls.
// Every measured token goes to exactly one category, 'unknown' when nothing explains it.

import type { Amount, Category } from '../../shared/tokens';
import type { Price } from './prices';

/** Figures are kept in slots of five minutes: a period's bounds are rounded to them. */
export const SLOT = 5 * 60_000;

/** One thing that enters the context. */
export interface Part {
  cat: Category;
  /** The tool or the source. */
  detail: string;
  /** A few safe words, never content. */
  label: string;
  /** Tokens guessed from its size. */
  est: number;
  /** Groups a call and its result into one action. */
  action?: string;
}

export interface OutBlock extends Part {
  kind: 'text' | 'thinking' | 'call';
}

export interface RequestUsage {
  input: number;
  write5m: number;
  write1h: number;
  read: number;
  output: number;
  /** The provider's count of reasoning tokens within `output`, when it gives one. */
  thinking?: number;
}

export interface Request {
  key: string;
  at: number;
  model: string;
  usage: RequestUsage;
  /** False for a request already counted in another journal (a conversation copied into a new one). */
  counted: boolean;
}

export interface SegmentRow {
  id: number;
  action: string;
  cat: Category;
  detail: string;
  label: string;
  /** The first request whose prompt held it, 0 while it has not been sent. */
  first: number;
  /** Its size in the context. */
  tokens: number;
  at: number;
  /** What was paid the first time, to add to what the row holds. */
  directTokens: number;
  directUnits: number;
}

export interface RequestRow {
  seq: number;
  at: number;
  model: string;
  input: number;
  write: number;
  read: number;
  output: number;
  /** Running totals of what one token already in the context cost and weighed, request after request. */
  cumUnits: number;
  cumCount: number;
  counted: boolean;
}

export interface Sink {
  bucket(at: number, model: string, cat: Category, detail: string, amount: Amount): void;
  /** Creates the row, or updates its size and first request and adds to its direct figures. */
  segment(row: SegmentRow): void;
  /** The last request whose prompt held it. */
  end(id: number, seq: number): void;
  request(row: RequestRow): void;
}

type Segment = Pick<SegmentRow, 'id' | 'action' | 'cat' | 'detail' | 'label' | 'first' | 'tokens' | 'at'>;
/** A request whose answer is being written: what it was sent with, and what of its output is already counted. */
type Open = Request & { blocks: OutBlock[]; pending: Part[]; composed: boolean; billed?: { output: number; thinking: number } };
/** An action's part of the last answer: its calls' arguments, or its text and thinking together. */
type Sized = Part & { action: string; tok: number; thought: number; id: number };

export interface ThreadState {
  seq: number;
  nextId: number;
  /** The system prompt and the tool definitions, ahead of everything else. */
  prefix: Segment[];
  live: Segment[];
  pending: Part[];
  /** The request whose output is still being written. */
  open: Open | null;
  /** The last request closed: a long answer writes on after a pause, and is taken up again. */
  done: Open | null;
  last: { prompt: number; at: number; model: string; ttl: number; out: Sized[] } | null;
  compacted: boolean;
  /** What the recorded request says the system prompt and tools are. */
  shape: Part[] | null;
  cumUnits: number;
  cumCount: number;
}

export const newThread = (): ThreadState => ({ seq: 0, nextId: 0, prefix: [], live: [], pending: [], open: null, done: null, last: null, compacted: false, shape: null, cumUnits: 0, cumCount: 0 });

const sum = <T>(list: T[], of: (item: T) => number): number => list.reduce((s, x) => s + of(x), 0);
const overlap = (a: number, b: number, from: number, to: number): number => Math.max(0, Math.min(b, to) - Math.max(a, from));
const promptOf = (u: RequestUsage): number => u.input + u.write5m + u.write1h + u.read;
const amount = (over: Partial<Amount>): Amount => ({ input: 0, write: 0, read: 0, output: 0, units: 0, reread: 0, rereadUnits: 0, ...over });

/** `total` shared among the parts by their guessed sizes (evenly when nothing is guessed). */
function share(parts: { est: number }[], total: number): number[] {
  const est = sum(parts, (p) => p.est);
  return parts.map((p) => (est > 0 ? (total * p.est) / est : total / parts.length));
}

export class Thread {
  constructor(
    readonly state: ThreadState,
    private readonly sink: Sink,
    private readonly price: (model: string, prompt: number, at: number) => Price | null,
  ) {}

  input(part: Part): void {
    this.state.pending.push(part);
  }

  /** The recorded system prompt and tool definitions: they re-split the prefix, whose size was measured. */
  shape(parts: Part[]): void {
    const s = this.state;
    s.shape = parts;
    if (!s.prefix.length) return;
    const total = sum(s.prefix, (p) => p.tokens);
    const at = s.prefix[0].at;
    for (const old of s.prefix) this.sink.end(old.id, s.seq);
    s.prefix = this.prefixOf(total, at, s.seq + 1);
  }

  request(req: Request): void {
    const s = this.state;
    const open = s.open;
    if (open?.key === req.key) {
      // Some servers only tell the prompt's size once the answer ends: the fullest reading wins.
      if (!open.composed && promptOf(req.usage) > promptOf(open.usage)) open.usage = { ...req.usage, output: open.usage.output, thinking: open.usage.thinking };
      open.usage.output = Math.max(open.usage.output, req.usage.output);
      open.usage.thinking = req.usage.thinking ?? open.usage.thinking;
      if (!open.composed && promptOf(open.usage) > 0) this.compose(open);
      return;
    }
    this.close();
    s.done = null;
    s.open = { ...req, usage: { ...req.usage }, blocks: [], pending: s.pending, composed: false };
    s.pending = [];
    if (promptOf(req.usage) > 0) this.compose(s.open);
  }

  /** More of the answer closed last: what it adds is counted on top. */
  reopen(key: string): boolean {
    const s = this.state;
    if (s.done?.key !== key) return false;
    s.open = s.done;
    s.done = null;
    return true;
  }

  block(key: string, block: OutBlock): void {
    if (this.state.open?.key === key) this.state.open.blocks.push(block);
  }

  /** The context was summarized: everything but the prefix leaves it. */
  compacted(): void {
    this.close();
    const s = this.state;
    for (const seg of s.live) this.sink.end(seg.id, s.seq);
    s.live = [];
    s.pending = [];
    s.done = null;
    s.compacted = true;
  }

  /** The request in progress is complete: its output goes to what it wrote. */
  close(): void {
    const s = this.state;
    const open = s.open;
    if (!open) return;
    s.open = null;
    // Never given a size: what it was sent goes with the next request.
    if (!open.composed) s.pending = [...open.pending, ...s.pending];
    const billed = open.billed ?? { output: 0, thinking: 0 };
    const output = Math.max(0, open.usage.output - billed.output);
    const price = this.price(open.model, s.last?.prompt ?? 0, open.at);
    const blocks: OutBlock[] = open.blocks.length ? open.blocks : [{ cat: 'answer', detail: 'text', label: '', est: 1, kind: 'text' }];
    const visible = blocks.filter((b) => b.kind !== 'thinking');
    const thoughts = blocks.filter((b) => b.kind === 'thinking');
    let thinking = Math.min(output, open.usage.thinking === undefined ? sum(thoughts, (b) => b.est) : Math.max(0, open.usage.thinking - billed.thinking));
    if (!visible.length) thinking = output;
    const shown = share(visible, output - thinking);
    const by = new Map<string, Sized>();
    const write = (b: Part, tok: number, thought: number) => {
      const action = b.action ?? `out:${s.seq}`;
      const units = price ? tok * price.output : 0;
      let out = by.get(action);
      if (!out) by.set(action, (out = { ...b, detail: b.action ? b.detail : 'text', action, tok: 0, thought: 0, id: ++s.nextId }));
      out.tok += tok;
      out.thought += thought;
      if (!open.counted) return;
      this.sink.bucket(open.at, open.model, b.cat, b.detail, amount({ output: tok, units }));
      this.sink.segment({ id: out.id, action, cat: out.cat, detail: out.detail, label: out.label, first: 0, tokens: 0, at: open.at, directTokens: tok, directUnits: units });
    };
    if (thinking > 0) write({ cat: 'answer', detail: 'thinking', label: '', est: thinking }, thinking, thinking);
    visible.forEach((b, i) => write(b, shown[i], 0));
    if (!open.composed || !s.last) return;
    s.last.out = open.billed ? [...s.last.out, ...by.values()] : [...by.values()];
    this.sink.request({ seq: s.seq, at: open.at, model: open.model, input: open.usage.input, write: open.usage.write5m + open.usage.write1h, read: open.usage.read, output: open.usage.output, cumUnits: s.cumUnits, cumCount: s.cumCount, counted: open.counted });
    s.done = { ...open, blocks: [], pending: [], billed: { output: open.usage.output, thinking: billed.thinking + thinking } };
  }

  private segmentOf(part: Part, tokens: number, at: number, first: number, id = ++this.state.nextId): Segment {
    return { id, action: part.action ?? `in:${id}`, cat: part.cat, detail: part.detail, label: part.label, first, tokens, at };
  }

  private prefixOf(total: number, at: number, first: number): Segment[] {
    const parts = this.state.shape?.length ? this.state.shape : [{ cat: 'system' as Category, detail: 'setup', label: '', est: 1 }];
    const sizes = share(parts, total);
    return parts.map((p, i) => {
      const seg = this.segmentOf({ ...p, action: `prefix:${p.cat}:${p.detail}` }, sizes[i], at, first);
      this.sink.segment({ ...seg, directTokens: 0, directUnits: 0 });
      return seg;
    });
  }

  /** Old content shrinks (thinking dropped, results cleared, conversation rewound): its rows are sized again. */
  private resize(target: number): void {
    const s = this.state;
    const total = sum(s.live, (x) => x.tokens);
    if (total <= 0) return;
    const factor = Math.max(0, target) / total;
    if (factor > 0.98 && factor < 1.02) {
      for (const seg of s.live) seg.tokens *= factor;
      return;
    }
    s.live = s.live.map((seg) => {
      this.sink.end(seg.id, s.seq - 1);
      const next = { ...seg, id: ++s.nextId, tokens: seg.tokens * factor, first: s.seq };
      this.sink.segment({ ...next, directTokens: 0, directUnits: 0 });
      return next;
    });
  }

  /** The prompt of a request: what is in it, how big, and what each thing paid. */
  private compose(req: Open): void {
    req.composed = true;
    const s = this.state;
    const { input, write5m, write1h, read } = req.usage;
    const write = write5m + write1h;
    const prompt = input + write + read;
    const last = s.last;
    s.seq++;
    const pending = req.pending;
    req.pending = [];
    const est = sum(pending, (p) => p.est);
    const fresh: { seg: Segment; tokens: number }[] = [];
    const acted = new Map<string, { seg: Segment; tokens: number }>();
    const add = (part: Part, tokens: number, id?: number) => {
      // A call and its result enter together: one row for the action.
      const same = part.action ? acted.get(part.action) : undefined;
      if (same && same.seg.cat === part.cat) {
        same.tokens += tokens;
        if (/screenshot|\(image\)/.test(part.detail)) same.seg.detail = part.detail;
        return;
      }
      if (tokens <= 0 && id === undefined) return;
      const entry = { seg: this.segmentOf(part, tokens, req.at, s.seq, id), tokens };
      fresh.push(entry);
      if (part.action) acted.set(part.action, entry);
    };
    const unknown = (tokens: number, detail: string) => add({ cat: 'unknown', detail, label: '', est: 0 }, tokens);
    const addPending = (total: number) => share(pending, total).forEach((tokens, i) => add(pending[i], tokens));

    if (!s.prefix.length) {
      // The first request: the fixed prompt is what the first messages do not explain.
      const messages = Math.min(est, prompt * 0.95);
      const rest = prompt - messages;
      const expected = sum(s.shape ?? [], (p) => p.est);
      // Far more than the recorded prompt and tools: a history this journal does not hold (a cut or copied file).
      const prefix = expected > 0 && rest > expected * 1.8 + 3000 ? expected * 1.2 : rest;
      s.prefix = this.prefixOf(prefix, req.at, s.seq);
      addPending(messages);
      if (rest - prefix > 0) unknown(rest - prefix, 'history');
    } else if (s.compacted || !last) {
      const fixed = Math.min(prompt, sum(s.prefix, (p) => p.tokens));
      if (fixed < sum(s.prefix, (p) => p.tokens)) s.prefix = s.prefix.map((p) => ({ ...p, tokens: (p.tokens * fixed) / sum(s.prefix, (x) => x.tokens) }));
      const messages = Math.min(est, prompt - fixed);
      addPending(messages);
      // What the summary kept of the old conversation, without a line of its own.
      add({ cat: 'compaction', detail: 'summary', label: '', est: 0 }, prompt - fixed - sum(fresh, (f) => f.tokens));
    } else {
      const delta = prompt - last.prompt;
      const out = sum(last.out, (b) => b.tok);
      const thought = sum(last.out, (b) => b.thought);
      const written = out - thought;
      // The counted text and calls go back in unless something left: the growth says whether thinking did too.
      if (delta >= 0 && delta >= written + 0.5 * est - 200) {
        const room = !pending.length || delta >= out + 0.5 * est ? delta - written : delta - written - est;
        const thinking = Math.max(0, Math.min(thought, room));
        const scale = Math.min(1, delta / (written || 1));
        for (const b of last.out) add(b, (b.tok - b.thought) * scale + (thought ? (b.thought * thinking) / thought : 0), b.id);
        const rest = delta - sum(fresh, (f) => f.tokens);
        if (!pending.length) {
          if (rest > 300) unknown(rest, 'injected');
          else if (rest > 0 && fresh.length) fresh[fresh.length - 1].tokens += rest;
          else if (rest > 0) unknown(rest, 'injected');
        } else {
          const taken = Math.min(rest, est * 1.6 + 300);
          addPending(taken);
          if (rest - taken > 0) unknown(rest - taken, 'injected');
        }
      } else {
        // The prompt grew less than what was added: something older left it.
        const fixed = sum(s.prefix, (p) => p.tokens);
        const room = Math.max(0, prompt - fixed);
        const wanted = written + est;
        const fit = wanted > room ? room / wanted : 1;
        for (const b of last.out) if (b.tok > b.thought) add(b, (b.tok - b.thought) * fit, b.id);
        pending.forEach((p) => add(p, p.est * fit));
        this.resize(room - sum(fresh, (f) => f.tokens));
      }
    }

    // Whatever rounding or an impossible case leaves over is shown, never spread.
    const before = sum(s.prefix, (p) => p.tokens) + sum(s.live, (p) => p.tokens);
    let gap = prompt - before - sum(fresh, (f) => f.tokens);
    if (gap > 0.5) unknown(gap, 'other');
    else if (gap < -0.5) {
      const all = before + sum(fresh, (f) => f.tokens);
      const factor = prompt / all;
      for (const seg of [...s.prefix, ...s.live]) seg.tokens *= factor;
      for (const f of fresh) f.tokens *= factor;
    }
    for (const f of fresh) f.seg.tokens = f.tokens;

    this.bill(req, last, fresh.map((f) => f.seg));
    s.live.push(...fresh.map((f) => f.seg));
    s.compacted = false;
    s.last = { prompt, at: req.at, model: req.model, ttl: write1h > 0 ? 3_600_000 : write5m > 0 ? 300_000 : (last?.ttl ?? 300_000), out: [] };
    this.sink.request({ seq: s.seq, at: req.at, model: req.model, input, write, read, output: req.usage.output, cumUnits: s.cumUnits, cumCount: s.cumCount, counted: req.counted });
  }

  /** Each thing's part of what was read from the cache, written to it and sent uncached, by its place in the prompt. */
  private bill(req: Request, last: ThreadState['last'], fresh: Segment[]): void {
    const s = this.state;
    const { input, write5m, write1h, read } = req.usage;
    const write = write5m + write1h;
    const prompt = input + write + read;
    const price = this.price(req.model, prompt, req.at);
    const writePrice = price && write > 0 ? (write5m * price.write5m + write1h * price.write1h) / write : (price?.write5m ?? 0);
    const units = (i: number, w: number, r: number) => (price ? i * price.input + w * writePrice + r * price.read : 0);
    const old = [...s.prefix, ...s.live];
    // What was already sent should be read back; a large part of it written again is a cache lost.
    const boundary = last ? sum(old, (x) => x.tokens) : 0;
    const lost = boundary - read > Math.max(2000, boundary * 0.05);
    const cause = !lost ? '' : req.at - last!.at > last!.ttl ? 'expired' : req.model !== last!.model ? 'model' : 'rewritten';

    let pos = 0;
    let oldUnits = 0;
    let oldCounted = 0;
    const pay = (seg: Segment, i: number, w: number, r: number) => {
      const paid = units(i, w, r);
      // A copied conversation: its rows are there for what it reads again, its first payment is counted elsewhere.
      if (!req.counted) return this.sink.segment({ ...seg, directTokens: 0, directUnits: 0 });
      this.sink.bucket(req.at, req.model, seg.cat, seg.detail, amount({ input: i, write: w, read: r, units: paid }));
      this.sink.segment({ ...seg, directTokens: seg.tokens, directUnits: paid });
    };
    const place = (seg: Segment, isNew: boolean) => {
      const from = pos;
      const to = (pos += seg.tokens);
      const r = overlap(from, to, 0, read);
      const w = overlap(from, to, read, read + write);
      const i = seg.tokens - r - w;
      if (isNew) {
        return pay(seg, i, w, r);
      }
      // Never sent before: the fixed prompt of a first request is paid once, as new.
      if (!last) return pay(seg, i, w, r);
      const again = lost ? i + w : 0;
      const kept = units(lost ? 0 : i, lost ? 0 : w, r);
      const tokens = seg.tokens - again;
      oldUnits += kept;
      oldCounted += tokens;
      if (!req.counted) return;
      this.sink.bucket(req.at, req.model, seg.cat, seg.detail, amount({ input: lost ? 0 : i, write: lost ? 0 : w, read: r, units: kept, reread: tokens, rereadUnits: kept }));
      if (again > 0) {
        const paid = units(i, w, 0);
        this.sink.bucket(req.at, req.model, 'cache', cause, amount({ input: i, write: w, units: paid, reread: again, rereadUnits: paid }));
      }
    };
    for (const seg of old) place(seg, false);
    for (const seg of fresh) place(seg, true);
    // A copy's readings are counted where the conversation was first read.
    if (boundary > 0 && req.counted) {
      s.cumUnits += oldUnits / boundary;
      s.cumCount += oldCounted / boundary;
    }
  }
}
