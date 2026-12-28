import type { ChatItem } from './types';

// Finding words in a conversation: in what its items say, folded or not. No DOM: tested alone.

/** Case and accents aside; as long as the text it comes from, so that a place in one is the same place in the other. */
export const foldText = (text: string): string => text.replace(/[^\x00-\x7f]/g, (c) => c.toLowerCase().normalize('NFD')[0]).toLowerCase();

/** The marks a reader does not see around the words: "**Fait** : `npm test`" reads "Fait : npm test". */
const unmarked = (text: string) => text.replace(/\*\*|`/g, '');

/** Everything the conversation shows of an item once it is open. */
export function wordsOf(item: ChatItem): string {
  switch (item.kind) {
    case 'user':
      return [item.text, ...(item.files ?? []).map((file) => file.name)].join('\n');
    case 'peer':
      return `${item.auto ? '' : item.from}\n${unmarked(item.text)}`;
    case 'assistant':
      return unmarked(item.text);
    case 'thinking':
      return item.text;
    case 'tool':
      return [item.name, item.summary, item.detail, item.result ?? ''].join('\n');
    case 'permission':
      return [item.title ?? '', item.summary].join('\n');
    case 'notice':
      return [item.text, item.detail ?? ''].join('\n');
  }
}

/** Finds words in items, as the user types: what an item says is prepared once. */
export class Finder {
  private readonly words = new WeakMap<ChatItem, string>();

  /** The items that hold the words, in their order. */
  among(items: ChatItem[], query: string): string[] {
    const wanted = foldText(unmarked(query).trim());
    if (!wanted) return [];
    return items.filter((item) => this.of(item).includes(wanted)).map((item) => item.id);
  }

  private of(item: ChatItem): string {
    let words = this.words.get(item);
    if (words === undefined) this.words.set(item, (words = foldText(wordsOf(item))));
    return words;
  }
}
