/** What a click on a local link may ask: open it (only when that runs nothing), show it in its folder, read it as text, run it. */
export type LocalFileAction = 'open' | 'reveal' | 'edit' | 'run';
/**
 * folder and document open at once; executable (opening it runs code), other (a type the hub does not open blindly) and
 * protected (secrets, the system's folders) open a box of actions first.
 */
export type LocalFileKind = 'folder' | 'document' | 'executable' | 'other' | 'protected';
/** A file a click did not open: what it is, what the main process allows on it, and its first lines when it is text. */
export interface LocalFileChoice {
  path: string;
  kind: Exclude<LocalFileKind, 'folder' | 'document'>;
  /** Why a protected path is: settings or secrets, or a folder of the system. */
  reason?: 'private' | 'system';
  actions: LocalFileAction[];
  /** Display-safe: controls and invisible characters are shown as marks, never interpreted. */
  preview?: string;
  truncated?: boolean;
  /** The content as shown: `run` gives it back, and main runs nothing that changed since. */
  digest?: string;
  /** It changed between the window shown and the click on Run: this is the new content. */
  changed?: boolean;
}
/** Renderer hints are untrusted; only the main process authorizes a path. `choose`: nothing opened, the user picks. */
export type LocalFileResult =
  | { ok: true }
  | { ok: false; error: 'invalid' | 'outside' | 'missing' | 'unsupported' | 'failed' }
  | { ok: false; error: 'choose'; file: LocalFileChoice };
export const LOCAL_FILE_PREFIX = '#ai-box-file=';
// Format characters (bidirectional overrides, zero-width, tags), line separators, C1 controls and the blank letters
// that make a shown text differ from what runs, or a name from what it really is.
const invisible = /[\p{Cf}\p{Zl}\p{Zp}\u0080-\u009f\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\ufe00-\ufe0f\uffa0\u{e0100}-\u{e01ef}]/gu;
/** Text as it really is: each invisible character becomes a visible ⟨U+XXXX⟩ mark. */
export const showInvisible = (text: string) =>
  text.replace(invisible, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`);
export const isLocalFileAction = (value: unknown): value is LocalFileAction => value === 'open' || value === 'reveal' || value === 'edit' || value === 'run';

/** What each kind allows. Reading as text needs text; a protected path is only shown in its folder. */
export function localFileActions(kind: LocalFileKind, text: boolean): LocalFileAction[] {
  if (kind === 'folder' || kind === 'document') return ['open', 'reveal'];
  if (kind === 'protected') return ['reveal'];
  return text ? ['run', 'reveal', 'edit'] : ['run', 'reveal'];
}

export function localFilePath(href: string): string | null {
  if (!href || href.length > 8192 || /[\x00-\x1f\x7f]/.test(href) || href.startsWith('#')) return null;
  // A drive-qualified local path is allowed; URLs, UNC/network shares and drive-relative paths are not.
  if (/^(?:[a-z][a-z0-9+.-]*:|[\\]{2}|\/\/)/i.test(href) && !/^[a-z]:[\\/]/i.test(href)) return null;
  // Source links may carry a line/column or a Markdown fragment; neither is a filename.
  return href.replace(/(?::\d+(?::\d+)?|#L\d+(?:C\d+)?)$/, '');
}
