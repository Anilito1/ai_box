import type { HubSnapshot, SessionView, SnapshotWire } from './types';

// Snapshots leave up to 12 times a second while sessions work, and most of their weight is the missions and last
// messages of sessions that did nothing meanwhile: 600 KB each with 120 sessions known. Only what changed travels.

/** A session's values as sent: objects as text, since the hub changes some of its lists in place. */
type Mark = unknown[];

const markOf = (s: SessionView): Mark => Object.entries(s).flatMap(([key, value]) => [key, value !== null && typeof value === 'object' ? JSON.stringify(value) : value]);
const same = (a: Mark, b: Mark): boolean => a.length === b.length && a.every((value, i) => value === b[i]);

/** The hub's side: remembers what the page last received. */
export class SnapshotSender {
  private last = new Map<string, Mark>();
  /** The queue gives the very same arrays until a card changes (DecisionQueue). */
  private queue: Pick<HubSnapshot, 'decisions' | 'closedDecisions'> | null = null;

  /** For a page that just loaded. */
  full(snapshot: HubSnapshot): SnapshotWire {
    this.last.clear();
    this.queue = null;
    return this.changed(snapshot);
  }

  changed(snapshot: HubSnapshot): SnapshotWire {
    const marks = new Map<string, Mark>();
    const sessions = snapshot.sessions.map((s) => {
      const mark = markOf(s);
      marks.set(s.id, mark);
      const last = this.last.get(s.id);
      return last && same(last, mark) ? s.id : s;
    });
    this.last = marks;
    const { decisions, closedDecisions, ...rest } = snapshot;
    if (this.queue?.decisions === decisions && this.queue.closedDecisions === closedDecisions) return { ...rest, sessions };
    this.queue = { decisions, closedDecisions };
    return { ...rest, sessions, decisions, closedDecisions };
  }
}

/** The page's side: the sessions left out are the ones it has, the very same objects. */
export class SnapshotReceiver {
  private known = new Map<string, SessionView>();
  private queue: Pick<HubSnapshot, 'decisions' | 'closedDecisions'> | null = null;

  /** Null when it names a session, or leaves out a queue, this page never got (sent before the page asked for a full one): not to be shown. */
  take(wire: SnapshotWire): HubSnapshot | null {
    const sessions: SessionView[] = [];
    for (const s of wire.sessions) {
      const view = typeof s === 'string' ? this.known.get(s) : s;
      if (!view) return null;
      sessions.push(view);
    }
    const queue = wire.decisions && wire.closedDecisions ? { decisions: wire.decisions, closedDecisions: wire.closedDecisions } : this.queue;
    if (!queue) return null;
    this.queue = queue;
    this.known = new Map(sessions.map((s) => [s.id, s]));
    return { ...wire, ...queue, sessions };
  }
}
