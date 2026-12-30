import type { RemoteCard } from './decisionDesk';

// A request answered from the ChatGPT app. Claude Code asks the user to confirm each such answer; Codex asks nothing in
// "Allow everything". The hub then wants the user's own words: the master has shown them the request as it is, each
// choice under a code ("12A"), and a message written on the phone holds that code and nothing else.

const SHOWN_MAX = 40_000;
const SAID_MAX = 200;

const codeOf = (id: number, index: number) => `${id}${String.fromCharCode(65 + index)}`;
/** Without what a model changes as it lays the lines out: spaces, Markdown, quotes. Tells which line goes with which. */
const plain = (text: string) => text.toLowerCase().replace(/[\s`*_\\>|#·=:"'’«»]+/g, '');
/** To the character, spacing aside: a pipe, a redirection or a quote less, and it is another command. */
const exact = (text: string) => text.replace(/[‘’]/g, "'").replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();

/** What the master copies for the user, word for word. */
export function cardLines(card: RemoteCard): string {
  return [`${card.id} · ${card.from} · ${card.request}`, ...card.choices.map((c, i) => `${codeOf(card.id, i)} = ${c.label}`)].join('\n');
}

/** The codes of a message made of codes only ("12A", "12a, 13 B"); none of any other message. */
export function codesIn(text: string): string[] {
  const words = text.trim().toUpperCase();
  if (!/^\d{1,9}\s*[A-Z](?:(?:\s*[,;.]\s*|\s+(?:(?:ET|AND)\s+)?)\d{1,9}\s*[A-Z])*\s*[.!]?$/.test(words)) return [];
  return [...words.matchAll(/(\d{1,9})\s*([A-Z])/g)].map((m) => `${Number(m[1])}${m[2]}`);
}

export class PhoneConsent {
  /** What the master wrote to the user, the latest last. */
  private shown = '';
  /** The user's last code for each request, with what they had been shown by then. */
  private readonly said = new Map<number, { code: string; shown: string }>();

  wrote(text: string): void {
    this.shown = `${this.shown}\n${text}`.slice(-SHOWN_MAX);
  }

  /** A message written on the phone. */
  heard(text: string): void {
    for (const code of codesIn(text)) {
      const id = Number.parseInt(code, 10);
      this.said.delete(id);
      this.said.set(id, { code, shown: this.shown });
    }
    for (const id of [...this.said.keys()].slice(0, -SAID_MAX)) this.said.delete(id);
  }

  /** The user was shown this very request and that choice, then wrote its code. */
  agreed(card: RemoteCard, choice: string): boolean {
    const i = card.choices.findIndex((c) => c.id === choice);
    const said = this.said.get(card.id);
    if (i < 0 || !said || said.code !== codeOf(card.id, i)) return false;
    const { label } = card.choices[i];
    const lines = plain(said.shown);
    const words = exact(said.shown);
    return lines.includes(plain(`${card.id} ${card.from} ${card.request}`)) && lines.includes(plain(`${codeOf(card.id, i)} ${label}`)) && words.includes(exact(card.request)) && words.includes(exact(label));
  }

  clear(): void {
    this.shown = '';
    this.said.clear();
  }
}
