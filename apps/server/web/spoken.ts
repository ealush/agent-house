// A message as Read Aloud speaks it, as the app's (Feed/Spoken.swift): what it says, not the marks
// that draw it. Each heading, paragraph, list item and table row is a passage of its own, so the
// voice stops between them as a reader would. Code and diagrams are named, not spelled out; a link is
// its words, a bare one its site; a path is its file's name; what was struck out isn't said. The
// passages are joined as sentences and cut into pieces a reader takes at a time (the host's reading
// subscription: its maxChars, in UTF-16 units as JavaScript's and the app's lengths are). Pure: the
// app's rules, tested as its.

/** Rows a table is read out to; a longer one is only named. */
export const TABLE_ROWS = 8;

const LANGUAGES: Record<string, string> = {
  swift: 'Swift', ts: 'TypeScript', tsx: 'TypeScript', typescript: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', javascript: 'JavaScript',
  json: 'JSON', py: 'Python', python: 'Python', rb: 'Ruby', ruby: 'Ruby', go: 'Go', rs: 'Rust', rust: 'Rust', sh: 'Shell', bash: 'Shell',
  zsh: 'Shell', shell: 'Shell', console: 'Shell', sql: 'SQL', html: 'HTML', css: 'CSS', yaml: 'YAML', yml: 'YAML', toml: 'TOML',
  kotlin: 'Kotlin', java: 'Java', c: 'C', cpp: 'C++', objc: 'Objective-C', prisma: 'Prisma',
};

function code(language: string, lines: number): string {
  const count = lines === 1 ? '1 line' : `${lines} lines`;
  const l = language.toLowerCase();
  if (l === 'mermaid') return 'A diagram.';
  if (l === 'diff' || l === 'patch') return `A diff, ${count}.`;
  return LANGUAGES[l] ? `${LANGUAGES[l]} code, ${count}.` : `Code, ${count}.`;
}

/** A bare link by its site: `https://github.com/a/b/pull/12` is "github.com". */
function site(url: string): string {
  try {
    const host = new URL(url).hostname;
    return host ? host.replace(/^www\./, '') : 'a link';
  } catch {
    return 'a link';
  }
}

/** Inline code as said: a path by its file's name (`apps/ios/Package.swift` is "Package.swift"), anything else as written. */
function inlineCode(s: string): string {
  if (!s.includes('/') || s.includes(' ') || s.startsWith('http')) return s;
  return s.split('/').filter(Boolean).at(-1) ?? s;
}

/** A line's words: its marks gone, what they marked said as the app says it. */
export function words(line: string): string {
  return line
    .replace(/`([^`]+)`/g, (_, c: string) => `\u0000${inlineCode(c)}\u0000`)
    .replace(/~~[^~]+~~/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => (alt ? `a picture of ${alt}` : 'a picture'))
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, text: string, url: string) => (text === url ? site(url) : text))
    .replace(/<(https?:\/\/[^>\s]+)>/g, (_, url: string) => site(url))
    // A bare link, as GFM finds it: the punctuation that ends the sentence isn't the link's.
    .replace(/(^|[\s(])(https?:\/\/[^\s)]+?)([.,;:!?]*)(?=[\s)]|$)/g, (_, before: string, url: string, end: string) => before + site(url) + end)
    .replace(/<[^>\n]+>/g, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](?!\s)(.+?)(?<!\s)[*_](?!\w)/g, '$1$2')
    .replace(/\u0000/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!|~])/g, '$1');
}

/** One line, single-spaced. */
const tidy = (s: string) => s.split(/\s+/).filter(Boolean).join(' ');

const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => words(c.trim()));

/** A message's Markdown as passages: a heading, a paragraph, a list item, a table row each; code and tables named. */
export function passages(markdown: string): string[] {
  const out: string[] = [];
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [];
  let ordered = 0;
  const flush = () => {
    if (paragraph.length) out.push(words(paragraph.join(' ')));
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/^\s*(>\s?)+/, '');
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(line);
    if (fence) {
      flush();
      let n = 0;
      for (i++; i < lines.length && !lines[i].replace(/^\s*(>\s?)+/, '').trim().startsWith(fence[1]); i++) n++;
      out.push(code(fence[2], n));
      continue;
    }
    if (!line.trim()) {
      flush();
      ordered = 0;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      out.push(words(heading[1]));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      flush();
      const header = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(cells(lines[i]));
      i--;
      if (rows.length > TABLE_ROWS) out.push(`A table of ${rows.length} rows.`);
      else for (const row of [header, ...rows]) out.push(row.filter(Boolean).join(', '));
      continue;
    }
    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);
    if (item) {
      flush();
      const n = item[2] ? Number(item[2]) : 0;
      if (item[2]) ordered = ordered ? ordered + 1 : n;
      const mark = item[3] !== undefined ? (item[3] === ' ' ? 'To do: ' : 'Done: ') : item[2] ? `${ordered}. ` : '';
      out.push(mark + words(item[4]));
      continue;
    }
    // A list item's next line, indented: still its words.
    if (/^\s{2,}\S/.test(raw) && !paragraph.length && out.length) {
      out[out.length - 1] += ` ${words(line.trim())}`;
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return out.map(tidy).filter(Boolean);
}

/**
 * Passages read one after another as one text, each ending as a sentence ("Severity, File, Finding"
 * with a full stop), so a reader that takes a few sentences at a time gets them together and still
 * pauses between them.
 */
export function joined(list: string[]): string {
  return list
    .map(tidy)
    .filter(Boolean)
    .map((p) => (/[.!?…:;]$/.test(p) || /[.!?…]$/.test(p.replace(/["'”’)\]]+$/, '')) ? p : `${p}.`))
    .join(' ');
}

/** `text` cut after any of `marks` that a space follows (closing quotes and brackets stay with the mark), trimmed. */
function cut(text: string, marks: string): string[] {
  const out: string[] = [];
  let current = '';
  const chars = [...text];
  for (let i = 0; i < chars.length; ) {
    current += chars[i];
    if (marks.includes(chars[i])) {
      let j = i + 1;
      while (j < chars.length && `"'”’)]`.includes(chars[j])) current += chars[j++];
      if (j === chars.length || chars[j] === ' ') {
        out.push(current.trim());
        current = '';
      }
      i = j;
      continue;
    }
    i++;
  }
  if (current.trim()) out.push(current.trim());
  return out.filter(Boolean);
}

/** A passage's sentences: each ends at . ! ? or … followed by a space ("3.5" and "e.g.x" stay whole). */
export const sentences = (text: string) => cut(text, '.!?…');

/** `parts` joined by spaces into runs of `max` at most; a part longer than that is cut by `smaller` first. */
function pack(parts: string[], max: number, smaller: (s: string) => string[]): string[] {
  const out: string[] = [];
  let run = '';
  for (const part of parts)
    for (const piece of part.length > max ? smaller(part) : [part]) {
      if (!run) run = piece;
      else if (run.length + 1 + piece.length <= max) run += ` ${piece}`;
      else {
        out.push(run);
        run = piece;
      }
    }
  if (run) out.push(run);
  return out;
}

/**
 * A text cut for a reader that takes `max` characters at a time: whole sentences together while they
 * fit, a longer sentence at its commas, then at its spaces; a single word longer than `max` by whole
 * characters.
 */
export function pieces(passage: string, max: number): string[] {
  const text = tidy(passage);
  if (max <= 0 || text.length <= max) return text ? [text] : [];
  return pack(sentences(text), max, (sentence) =>
    pack(cut(sentence, ',;:'), max, (clause) =>
      pack(clause.split(' '), max, (word) =>
        [...word].reduce<string[]>((runs, c) => {
          if (runs[runs.length - 1].length + c.length > max) runs.push('');
          runs[runs.length - 1] += c;
          return runs;
        }, ['']).filter(Boolean),
      ),
    ),
  );
}
