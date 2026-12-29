// References may be ordinary prose, a draft's chips, or durable JSON from a pending operation.
// Match conservatively: a false positive keeps an extra file; a false negative loses someone's input.
export type UploadProtection = { content: unknown[]; all?: boolean };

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

/** Paths and file URLs, including a URL query's escaped path. A directory candidate is also kept when it contains a referenced file. */
export function uploadMentioned(paths: string[], texts: string[]): boolean {
  return paths.some((path) => {
    const forms = [path, encodeURI(path), encodeURIComponent(path)];
    return texts.some((text) => forms.some((form) => text.includes(form)));
  });
}


type Branch = { next: Map<string, Branch>; paths: Set<string> };
const branch = (): Branch => ({ next: new Map(), paths: new Set() });

/** Scan each text once per root, rather than once per file. A terminal may be a prefix: keeping extra is safe. */
export class UploadReferences {
  private roots = new Map<string, Branch>();
  readonly kept = new Set<string>();
  private folders = new Set<string>();
  all = false;
  private seen = new Set<string>();
  constructor(roots: string[], candidates: Array<{ path: string; relative: string }>) {
    const encode = [((s: string) => s), encodeURI, encodeURIComponent];
    for (const root of new Set(roots)) for (const form of encode) {
      this.folders.add(form(root));
      this.folders.add(form(root + '/'));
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
  add(content: unknown[], remember = true): void {
    // Most writes name no upload. In that case do not parse their JSON or build any path list.
    const possible: unknown[] = [];
    const visit = (value: unknown): void => {
      if (typeof value === 'string') {
        if (remember && this.seen.has(value)) return;
        if (remember) this.seen.add(value);
        if (/uploads|\\u|\\\//.test(value)) possible.push(value);
      }
      else if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') Object.values(value).forEach(visit);
    };
    content.forEach(visit);
    for (const text of uploadTexts(possible)) {
      for (const folder of this.folders) {
        for (let from = 0, found: number; (found = text.indexOf(folder, from)) !== -1;) {
          from = found + folder.length;
          if (!text[from] || /[\s"'`<>)\]},;*?]/.test(text[from])) this.all = true;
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
