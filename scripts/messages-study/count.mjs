// What load.mjs counts in one transcript of the hub: numbers only, never a word of it. Apart from the reading of the
// files, so that a test ties the sentences recognised here to the ones the hub writes (src/main/messagesStudy.test.ts).

const START = /^\[(Mission du maître|Mission from the master|Mission du chef|Mission from the lead)[^\]\n]*\]/;
const FOLLOW = /^\[(Message du maître|Message from the master|Message du chef|Message from the lead)[^\]\n]*\]/;
/** What the hub adds around a message, hidden from the user (transcript.ts). */
const HUB_BLOCK = /<hub-(note|post|roster|handoff|topics?)>[\s\S]*?<\/hub-\1>/g;
/** The notes at the end of a message or of an answer (keptInfo.ts). */
const INFO = /(?:^|\n\n)---\n\[(?:For your information:|Pour information :)[^\]\n]*\]\n(- [\s\S]*)$/;
const GIVEN = /(\d+) (?:notes? kept until now handed over with it|notes? gardées? jusque-là remises? avec)/g;
const LOST = /(\d+) (?:notes? for .+?, never delivered, (?:is|are) dropped:|notes? pour .+?, jamais remises?, (?:est|sont) abandonnées? :)/g;
const SENDS = /^mcp__hub__message_worker$/;
const ANSWERS = /^mcp__hub__(message_worker|close_worker|list_workers)$/;

const total = (text, re) => [...text.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0);
const notesIn = (text) => (INFO.exec(text)?.[1].match(/^- /gm) ?? []).length;
const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('\n') : '');

const read = () => ({ messages: 0, master: 0, hub: 0, info: 0 });
export const empty = () => ({
  missions: 0,
  /** Missions that got a message after their brief. */
  followed: 0,
  /** Messages after the brief, by where they were read; characters: the master's own, those the hub added, the notes. */
  atWork: read(),
  atRest: read(),
  /** Calls of message_worker that went through, by what they carried. */
  sends: { message: 0, both: 0, info: 0 },
  /** Notes sent alone: each is kept, then given or dropped. */
  given: 0,
  dropped: 0,
});

export function add(a, b) {
  for (const [k, v] of Object.entries(b)) a[k] = typeof v === 'number' ? (a[k] ?? 0) + v : add(a[k] ?? {}, v);
  return a;
}

/** A message as it was read: the master's words apart from what the hub put around them. */
export function split(raw) {
  const own = raw.replace(HUB_BLOCK, '').trim();
  const head = (START.exec(own) ?? FOLLOW.exec(own))?.[0];
  if (!head) return null;
  const info = INFO.exec(own)?.[0].length ?? 0;
  const master = own.length - head.length - info;
  return { mission: START.test(own), master, info, hub: raw.length - master - info };
}

/** Lines worth parsing: most of a transcript is none of them. */
export const concerns = (line) => /\[M(?:ission|essage) |mcp__hub__(?:message|close|list)_worker|"tool_result"|<hub-note>/.test(line);

/** One transcript, from its entries in order; `seen`: entries a resumed conversation copied from another file. */
export function count(entries, { since = 0, until = Infinity, seen = new Set() } = {}) {
  const n = empty();
  const calls = new Map();
  let followed = true; // A message before any brief of the window belongs to a mission that is not counted.
  for (const o of entries) {
    const at = Date.parse(o.timestamp ?? '');
    if (!(at >= since && at < until) || o.isSidechain) continue;
    if (o.uuid) {
      if (seen.has(o.uuid)) continue;
      seen.add(o.uuid);
    }
    const blocks = Array.isArray(o.message?.content) ? o.message.content : [];
    for (const b of blocks) {
      if (b?.type === 'tool_use' && ANSWERS.test(b.name)) calls.set(b.id, b);
      const call = b?.type === 'tool_result' && calls.get(b.tool_use_id);
      if (!call) continue;
      calls.delete(b.tool_use_id);
      if (b.is_error) continue;
      const answer = textOf(b.content);
      n.dropped += total(answer, LOST);
      if (call.name === 'mcp__hub__list_workers') n.given += notesIn(answer);
      if (!SENDS.test(call.name)) continue;
      n.given += total(answer, GIVEN);
      const [message, info] = [call.input?.message, call.input?.info].map((x) => !!String(x ?? '').trim());
      n.sends[message && info ? 'both' : info ? 'info' : 'message']++;
    }
    // Read inside a turn, a message is an attachment of it; one that opens a turn is an entry of its own.
    const atWork = o.type === 'attachment' && o.attachment?.type === 'queued_command';
    if (!atWork && (o.type !== 'user' || blocks.some((b) => b?.type === 'tool_result'))) continue;
    const raw = textOf(atWork ? o.attachment.prompt : o.message?.content);
    for (const [note] of raw.matchAll(HUB_BLOCK)) n.dropped += total(note, LOST);
    const m = split(raw);
    if (!m) continue;
    if (m.mission) {
      n.missions++;
      followed = false;
      continue;
    }
    if (!followed) n.followed++;
    followed = true;
    add(atWork ? n.atWork : n.atRest, { messages: 1, master: m.master, hub: m.hub, info: m.info });
  }
  return n;
}

const share = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : '-');
const each = (a, b) => (b ? (a / b).toFixed(1) : '-');
/** The lines of the report, one value each. */
export function rows(n) {
  const messages = n.atWork.messages + n.atRest.messages;
  const sends = n.sends.message + n.sends.both + n.sends.info;
  const where = (label, r) => [
    [`${label}: characters by the master, per message`, each(r.master, r.messages)],
    [`${label}: characters added by the hub, per message`, each(r.hub, r.messages)],
    [`${label}: share added by the hub`, share(r.hub, r.hub + r.master + r.info)],
    [`${label}: characters of info, per message`, each(r.info, r.messages)],
  ];
  return [
    ['missions', n.missions],
    ['missions with a message after the brief', share(n.followed, n.missions)],
    ['messages after the brief', messages],
    ['messages per mission', each(messages, n.missions)],
    ['read at work', n.atWork.messages],
    ['share read at work', share(n.atWork.messages, messages)],
    ...where('at work', n.atWork),
    ...where('at rest', n.atRest),
    ['message_worker calls', sends],
    ['with info', share(n.sends.both + n.sends.info, sends)],
    ['info beside a message', n.sends.both],
    ['info alone: notes kept', n.sends.info],
    ['notes given later', n.given],
    ['notes dropped', n.dropped],
    ['notes still kept', Math.max(0, n.sends.info - n.given - n.dropped)],
  ];
}
