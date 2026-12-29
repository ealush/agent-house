// References may be ordinary prose, a draft's chips, or durable JSON from a pending operation.
// Match conservatively: a false positive keeps an extra file; a false negative loses someone's input.

/**
 * Whose words they are, for the answer when they keep the whole folder: what kind of thing, and its
 * title or its session's name. Never the words themselves: a message is its writer's.
 */
export type UploadOwner = { kind: 'job' | 'message' | 'draft' | 'copy'; title: string };
/** What the durable scan found beside what it handed over piece by piece. `held`: nothing may go, and whose it is. */
export type UploadProtection = { content: unknown[]; held?: UploadOwner | null };

/**
 * Words that will still run or be sent: a job, a waiting message, a draft. Only there does a mention
 * of the folder itself keep everything in it ("sort ~/.cache/ah/uploads" will read whatever is there
 * then). Everywhere else (notes, mail, tasks, Space files, the prompt history) the folder is often
 * only spoken of, and a file stays when it's named by its path. A move is not such words: it names
 * its files one by one, and its record carries the folder's path by itself.
 */
export class Owned {
  readonly owner: UploadOwner;
  readonly content: unknown[];
  constructor(owner: UploadOwner, content: unknown[]) {
    this.owner = owner;
    this.content = content;
  }
}

/** A statement's values as the database's journal hands them on (readGate), with the table they go to: whose words they are decides what a Clear makes of them. */
export class Written {
  readonly table: string | null;
  readonly args: unknown[];
  constructor(table: string | null, args: unknown[]) {
    this.table = table;
    this.args = args;
  }
}

/** Tables whose rows are such words, for a write Clear sees only as it's made (readGate's journal): no title is known there. */
const WRITTEN: Record<string, UploadOwner['kind']> = { Job: 'job', JobRun: 'job' };
/** What the journal hands over, each write read as its table's owner would be: a job's words keep the whole folder they're about, a note's don't. */
export const written = (content: unknown[]): unknown[] => content.map((c) => (c instanceof Written && c.table && WRITTEN[c.table] ? new Owned({ kind: WRITTEN[c.table], title: '' }, c.args) : c));

/** Persisted structured input must never turn into an empty reference list after a parse failure. */
export function uploadJson(raw: string, owner: string): unknown {
  try { return JSON.parse(raw); }
  catch { throw new Error(`Clear stopped: ${owner} could not be read. Restore that saved state before clearing uploads.`); }
}

export function uploadTexts(content: unknown[]): string[] {
  const out: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      out.push(value);
      if (/^\s*[\[{]/.test(value)) {
        try { visit(JSON.parse(value)); } catch {} // Prose that starts with a bracket is still inspected as prose.
      }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  content.forEach(visit);
  return out;
}

/** JSON and code may escape a path. Inspect that interpretation too, without parsing a whole large document. */
export const unescaped = (s: string) => s.replace(/\\u([a-f\d]{4})|\\(["\\/bfnrt])/gi, (_, hex: string | undefined, char: string) => hex ? String.fromCharCode(parseInt(hex, 16)) : ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }[char] ?? char));

/** Paths and file URLs, including a URL query's escaped path. A directory candidate is also kept when it contains a referenced file. */
export function uploadMentioned(paths: string[], texts: string[]): boolean {
  return paths.some((path) => {
    const forms = [path, encodeURI(path), encodeURIComponent(path)];
    return texts.some((text) => forms.some((form) => text.includes(form)));
  });
}

/** The folder as a text may write it: as it is, and under "~", "$HOME" or "${HOME}" when it lies in the home folder. */
export function folderForms(folders: string[], home: string): string[] {
  const out = new Set<string>();
  for (const folder of folders) {
    out.add(folder);
    if (folder.startsWith(home + '/')) for (const short of ['~', '$HOME', '${HOME}']) out.add(short + folder.slice(home.length));
  }
  return [...out];
}

const SLASH = /^(?:\/|%2F|\\\/)/i;
/**
 * Whether the folder's name, which ends at `at` in `text`, stands there for the folder itself: at the
 * end of a sentence, before a colon or a comma, with a slash and no more, or with a pattern under it
 * ("uploads/*.png", "uploads/2026-12-2*"). Not when the name goes on ("uploads-old", "uploads.bak"),
 * and not before a single file's name: that one is a named file, or isn't there.
 */
export function wholeFolder(text: string, at: number): boolean {
  const rest = text.slice(at, at + 400);
  const slash = SLASH.exec(rest);
  if (slash) {
    const under = /^[^\s"'`<>|;]*/.exec(rest.slice(slash[0].length))![0].replace(/[.,:!?)\]}]+$/, '');
    return !under || /[*?[{]/.test(under);
  }
  if (!rest) return true;
  if (/^[\p{L}\p{N}_-]/u.test(rest)) return false;
  return !/^\.[\p{L}\p{N}_-]/u.test(rest);
}

type Branch = { next: Map<string, Branch>; paths: Set<string> };
const branch = (): Branch => ({ next: new Map(), paths: new Set() });

/** Scan each text once per root, rather than once per file. A terminal may be a prefix: keeping extra is safe. */
export class UploadReferences {
  private roots = new Map<string, Branch>();
  readonly kept = new Set<string>();
  private folders = new Set<string>();
  /** The first owner of words still to run or be sent that are about the whole folder: nothing in it goes then. */
  held: UploadOwner | null = null;
  /** Texts already looked at; `true`: as an owner's, which looks for everything. */
  private seen = new Map<string, boolean>();
  constructor(roots: string[], candidates: Array<{ path: string; relative: string }>) {
    const encode = [((s: string) => s), encodeURI, encodeURIComponent];
    for (const root of new Set(roots)) for (const form of encode) {
      this.folders.add(form(root));
      const prefix = form(root + '/');
      let tree = this.roots.get(prefix);
      if (!tree) this.roots.set(prefix, (tree = branch()));
      for (const file of candidates) {
        let at = tree;
        for (const char of form(file.relative)) {
          let next = at.next.get(char);
          if (!next) at.next.set(char, (next = branch()));
          at = next;
        }
        at.paths.add(file.path);
      }
    }
  }
  /** `owner`: whose words they are when they will still run or be sent (and for anything `Owned` inside). */
  add(content: unknown[], owner: UploadOwner | null = null, remember = true): void {
    // Most writes name no upload. In that case do not parse their JSON or build any path list.
    const possible: Array<[string, UploadOwner | null]> = [];
    const visit = (value: unknown, by: UploadOwner | null): void => {
      if (typeof value === 'string') {
        if (remember) {
          const before = this.seen.get(value);
          if (before !== undefined && (before || !by)) return;
          this.seen.set(value, !!by);
        }
        if (/uploads|\\u|\\\//.test(value)) possible.push([value, by]);
      }
      else if (value instanceof Owned) value.content.forEach((v) => visit(v, value.owner));
      else if (Array.isArray(value)) value.forEach((v) => visit(v, by));
      else if (value && typeof value === 'object') Object.values(value).forEach((v) => visit(v, by));
    };
    content.forEach((v) => visit(v, owner));
    for (const [value, by] of possible) for (const text of uploadTexts([value])) {
      if (by && !this.held) {
        scan: for (const folder of this.folders) {
          for (let from = 0, found: number; (found = text.indexOf(folder, from)) !== -1;) {
            from = found + folder.length;
            if (wholeFolder(text, from)) { this.held = by; break scan; }
          }
        }
      }
      for (const [prefix, tree] of this.roots) {
        for (let from = 0, found: number; (found = text.indexOf(prefix, from)) !== -1;) {
          let at: Branch | undefined = tree;
          from = found + prefix.length;
          for (const char of text.slice(from)) {
            at = at.next.get(char);
            if (!at) break;
            for (const path of at.paths) this.kept.add(path);
          }
        }
      }
    }
  }
}
