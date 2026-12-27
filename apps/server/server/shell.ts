// A shell command as its parts: what runs, with which words, fed by what. Only read, never run, and only as far as
// deeds.ts needs it. One pass from left to right, so a long line takes no longer than its length; what's nested too
// deep to be read says so (`Unread`), and is the owner's.

/** It can't be told what this runs. */
export class Unread extends Error {}

/** A piece of a word: as written, a variable, or what a command in it answers (`proc`: as a file, `<( )`). `wild`: a pattern for files. `open`: signs that make several words of one. */
export type Part = { text: string; wild?: true; open?: true } | { name: string } | { script: Script; proc: boolean };
/** `row`: the first of a row on the screen, in a reading that takes the rows as one line. */
export type Word = { parts: Part[]; row: boolean };
export type Redirect = { op: string; to?: Word; body?: Part[] };
/** Words, or a group of commands (`opener`: "(", "{", "while", "for"…). `piped`: it's fed by the one before. */
export type Command = { words: Word[]; redirects: Redirect[]; piped: boolean; group?: Script; opener?: string };
export type Script = Command[];

/** Stands where the screen breaks a row, in a reading that takes them as one line. */
export const ROW = '\r';
const DEEPEST = 40;
/** Of braces: how many a word may open, and how many words may come of it. */
const SIGNS = 40;
const MOST = 1000;
const OPENS: Record<string, string> = { '{': '}', while: 'done', until: 'done', for: 'done', select: 'done', if: 'fi', case: 'esac' };
/** Words that say when, not what: the command is what follows. */
const WHEN = new Set(['do', 'then', 'else', 'elif', '!']);

/** The words the shell makes of `{a,b}`: as many as it holds. A name's value stays one. */
function braces(word: Word): Word[] {
  if (!word.parts.some((p) => 'open' in p && p.text.includes('{'))) return [word];
  const first = word.parts[0]!;
  if ('text' in first && /^\w+\+?=/.test(first.text)) return [word];
  let count = 0;
  for (const p of word.parts) if ('open' in p) for (const c of p.text) if (c === '{' && ++count > SIGNS) throw new Unread();
  const signs: Part[] = word.parts.flatMap((p) => ('open' in p ? p.text.split(/([{},])/).filter(Boolean).map((text) => ({ text, open: true }) as Part) : [p]));
  const is = (part: Part | undefined, sign: string) => !!part && 'open' in part && part.text === sign;
  let made = 0;
  const spread = (its: Part[]): Part[][] => {
    for (let from = 0; from < its.length; from++) {
      if (!is(its[from], '{')) continue;
      const cuts = [from];
      let deep = 0;
      let to = from;
      for (; to < its.length; to++) {
        if (is(its[to], '{')) deep++;
        else if (is(its[to], '}') && --deep === 0) break;
        else if (is(its[to], ',') && deep === 1) cuts.push(to);
      }
      if (to === its.length || cuts.length < 2) continue;
      cuts.push(to);
      const rest = spread(its.slice(to + 1));
      const all: Part[][] = [];
      for (let i = 0; i + 1 < cuts.length; i++) for (const mid of spread(its.slice(cuts[i]! + 1, cuts[i + 1]))) for (const end of rest) {
        if (++made > MOST) throw new Unread();
        all.push([...its.slice(0, from), ...mid, ...end]);
      }
      return all;
    }
    return [its];
  };
  // One that comes to nothing is no word.
  return spread(signs).filter((parts) => parts.length).map((parts) => ({ parts, row: word.row }));
}

export function parse(text: string): Script {
  let at = 0;
  let deep = 0;
  /** Where the last of each stands: behind it, one more never closes. */
  const last = { "'": text.lastIndexOf("'"), '"': text.lastIndexOf('"'), '`': text.lastIndexOf('`'), '}': text.lastIndexOf('}') };

  /** From `$` on, inside double quotes or out; null when it's only the sign. */
  function dollar(): Part | null {
    const next = text[at + 1] ?? '';
    if (next === '(') {
      if (text[at + 2] === '(') {
        const sum = reckoned();
        if (sum) return sum;
      }
      at += 2;
      return { script: script(')'), proc: false };
    }
    if (next === '{') {
      if (at > last['}']) return null;
      const end = text.indexOf('}', at);
      const inner = text.slice(at + 2, end);
      const name = /^[A-Za-z_]\w*/.exec(inner)?.[0] ?? '';
      // With a default or a cut it's more than the variable: what's in there may be a command.
      if (name !== inner && /[$`]/.test(inner)) return (at += 2 + name.length), { script: script('}'), proc: false };
      at = end + 1;
      return { name: name === inner && name ? name : `?${inner}` };
    }
    const name = /[A-Za-z_]/.test(next) ? /\w+/y : /[\d@*#?$!-]/y;
    name.lastIndex = at + 1;
    const found = name.exec(text)?.[0];
    if (!found) return null;
    at += 1 + found.length;
    return { name: found };
  }

  /** A sum, `$(( ))`: only what commands in it answer counts. Null when it's a group in a command after all. */
  function reckoned(): Part | null {
    let end = at + 3;
    for (let open = 0; ; end++) {
      if (end >= text.length || end - at > 2000) return null;
      if (text[end] === '(') open++;
      else if (text[end] === ')' && open-- === 0) break;
    }
    if (text[end + 1] !== ')') return null;
    if (++deep > DEEPEST) throw new Unread();
    at += 3;
    const words: Word[] = [{ parts: [{ text: 'echo' }], row: false }];
    while (at < end) {
      const part = text[at] === '$' ? dollar() : text[at] === '`' && at < last['`'] ? tick() : null;
      if (part) words.push({ parts: [part], row: false });
      else at++;
    }
    at = Math.max(at, end + 2);
    deep--;
    return words.length === 1 ? { text: '0' } : { script: [{ words, redirects: [], piped: false }], proc: false };
  }

  function tick(): Part {
    at++;
    return { script: script('`'), proc: false };
  }

  /** What stands in double quotes, or in a here-document that isn't quoted, up to `end`. */
  function doubled(end: number | '"'): Part[] {
    const parts: Part[] = [];
    let run = '';
    const push = (part: Part) => (run && parts.push({ text: run }), (run = ''), parts.push(part));
    while (at < (end === '"' ? text.length : end)) {
      const c = text[at]!;
      if (c === '"' && end === '"') break;
      if (c === '\\' && /["\\$`\n\r]/.test(text[at + 1] ?? '')) (run += /[\n\r]/.test(text[at + 1]!) ? '' : text[at + 1]), (at += 2);
      else if (c === '`' && at < last['`']) push(tick());
      else if (c === '$') {
        const part = dollar();
        if (part) push(part);
        else (run += c), at++;
      } else (run += c === ROW ? ' ' : c), at++;
    }
    if (end === '"') at++;
    if (run || !parts.length) parts.push({ text: run });
    return parts;
  }

  function script(end: string): Script {
    if (++deep > DEEPEST) throw new Unread();
    const all: Script = [];
    let words: Word[] = [];
    let redirects: Redirect[] = [];
    let word: Word | null = null;
    let piped = false;
    let row = true;
    /** Redirections whose word, or whose text on the rows below, is still to come. */
    let wants: Redirect | null = null;
    const heres: Array<{ to: Redirect; quoted: boolean; tabs: boolean }> = [];
    const add = (part: Part) => {
      word ??= ((row = false), { parts: [], row: startsRow });
      const before = word.parts.at(-1);
      if ('text' in part && before && 'text' in before && !!before.wild === !!part.wild && !!before.open === !!part.open) before.text += part.text;
      else word.parts.push(part);
    };
    let startsRow = true;
    let quoted = false;
    const ends = () => {
      if (word) {
        if (wants) {
          if (wants.op.startsWith('<<') && wants.op !== '<<<') heres.push({ to: wants, quoted, tabs: wants.op === '<<-' });
          else wants.to = word;
          if (heres.at(-1)?.to === wants) wants.to = word;
          wants = null;
        } else words.push(...braces(word));
      }
      word = null;
      quoted = false;
      startsRow = row;
    };
    const closes = (pipes: boolean) => {
      ends();
      wants = null;
      if (words.length || redirects.length) {
        const before = all.at(-1);
        // What's behind a group's end feeds and keeps the group.
        if (before?.group && !words.length && behind) before.redirects.push(...redirects);
        else all.push({ words, redirects, piped });
        piped = pipes;
      } else if (pipes) piped = true;
      behind = false;
      words = [];
      redirects = [];
    };
    /** Of a `case`: where its last way ended; below 0 within one, which only `;;` ends. */
    let way = 0;
    /** Right behind a group: only redirections belong there. */
    let behind = false;
    const group = (opener: string, close: string) => {
      const its = script(close);
      all.push({ words: [], redirects: [], piped, group: its, opener });
      piped = false;
      behind = true;
      startsRow = row = false;
    };
    /** Takes off the sign in front of a list of patterns: `!(`, `@(`. */
    const sign = () => {
      const part = (word as Word | null)?.parts.at(-1);
      if (!part || !('text' in part) || !/[!@?*+]$/.test(part.text) || !/[!@?*+]/.test(text[at - 1]!)) return false;
      part.text = part.text.slice(0, -1);
      return true;
    };
    const literal = () => (word && word.parts.length === 1 && 'text' in word.parts[0]! && !quoted ? word.parts[0].text : null);
    for (; at < text.length; ) {
      const c = text[at]!;
      // A group's own last word, or the word that opens one.
      if (/[\s;|&()]/.test(c) && word && !words.length && !wants) {
        const it = literal();
        if (it !== null && it === end) return (word = null), closes(false), deep--, all;
        if (it !== null && WHEN.has(it)) {
          word = null;
          continue;
        }
        if (it !== null && Object.hasOwn(OPENS, it) && !behind) {
          word = null;
          group(it, OPENS[it]!);
          continue;
        }
      }
      if (c === end && (end === ')' || end === '`' || (end === '}' && c === '}'))) {
        closes(false);
        at++;
        deep--;
        return all;
      }
      if (c === '\n' || c === ROW) {
        ends();
        at++;
        row = startsRow = true;
        if (heres.length) heredocs(heres.splice(0));
        if (c === '\n') closes(false);
      } else if (/\s/.test(c)) (at++, ends());
      else if (c === '\\') {
        const next = text[at + 1];
        at += 2;
        if (next !== undefined && !/[\n\r]/.test(next)) add({ text: next }), (quoted = true);
      } else if (c === "'" && at < last["'"]) {
        const to = text.indexOf("'", at + 1);
        add({ text: text.slice(at + 1, to).replaceAll(ROW, ' ') });
        quoted = true;
        at = to + 1;
      } else if (c === '"' && at < last['"']) {
        at++;
        for (const part of doubled('"')) add(part);
        quoted = true;
      } else if (c === '`' && at < last['`']) add(tick());
      else if (c === '$' && text[at + 1] === "'" && at + 1 < last["'"]) {
        // With signs of its own for letters: not read.
        const to = text.indexOf("'", at + 2);
        const inner = text.slice(at + 2, to);
        add(inner.includes('\\') ? { name: `?${inner}` } : { text: inner });
        at = to + 1;
      } else if (c === '$') {
        const part = dollar();
        if (part) add(part);
        else add({ text: c }), at++;
      } else if (c === '#' && !word) {
        const to = /[\n\r]/g;
        to.lastIndex = at;
        at = to.exec(text)?.index ?? text.length;
      } else if ((c === '<' || c === '>') && text[at + 1] === '(') {
        at += 2;
        add({ script: script(')'), proc: true });
      } else if (c === '<' || c === '>' || (c === '&' && text[at + 1] === '>')) {
        if (/^\d+$/.test(literal() ?? '')) word = null;
        ends();
        const sign = /<<<|<<-|<<|<>|<&|<|&>>|&>|>>|>\||>&|>/y;
        sign.lastIndex = at;
        const op = sign.exec(text)![0];
        at += op.length;
        const same = /[\d-]+(?=[\s;|&)<>]|$)/y;
        same.lastIndex = at;
        // "2>&1" goes nowhere new.
        if ((op === '>&' || op === '<&') && same.test(text)) at = same.lastIndex;
        else redirects.push((wants = { op }));
      } else if (c === '|' || c === ';' || c === '&') {
        const twice = text[at + 1] === c;
        closes(c === '|' && !twice);
        if (c === ';' && /[;&]/.test(text[at + 1] ?? '')) way = all.length;
        at += twice || (c === '|' && text[at + 1] === '&') ? 2 : 1;
        startsRow = row = false;
      } else if (c === '(' && word && /=$/.test(literal() ?? '')) {
        // A list for a variable: its words are only words.
        at++;
        const its = script(')');
        add({ script: [{ words: [{ parts: [{ text: 'echo' }], row: false }, ...its.flatMap((i) => i.words)], redirects: [], piped: false }], proc: false });
      } else if (c === '(' && word && words.length && sign()) {
        // "!(keep)": whatever stands there but that.
        const from = at;
        for (let open = 0; ; ) {
          const it = text[at++];
          if (it === '(') open++;
          else if (it === ')' && --open === 0) break;
          // Only letters and the signs of a pattern: anything else may be a command, or close it elsewhere than here.
          else if (!it || at - from > 2000 || !/[\w.*?|/[\]-]/.test(it)) throw new Unread();
        }
        add({ text: '*', wild: true });
      } else if (c === '(') {
        const pipes: boolean = !words.length && !word ? piped : false;
        closes(false);
        piped = pipes;
        at++;
        group('(', ')');
      } else if (c === ')') {
        closes(false);
        at++;
        // What stood before it in a `case` is a pattern, and runs nothing.
        if (end === 'esac') {
          const pattern = all.splice(Math.max(1, way));
          if (way < 0 || pattern.some((it) => it.group || it.redirects.length)) throw new Unread();
          // But what's put into it by a command is run.
          const put = pattern.flatMap((it) => it.words.flatMap((w) => w.parts.filter((p) => 'script' in p)));
          if (put.length) all.push({ words: [{ parts: [{ text: 'echo' }], row: false }, { parts: put, row: false }], redirects: [], piped: false });
          piped = false;
          way = -1;
        }
      }
      else {
        const plain = /[^\s\\'"`$#<>|;&()*?[\]{}]+/y;
        plain.lastIndex = at;
        const run = plain.exec(text)?.[0] ?? c;
        add(/[*?[]/.test(run[0]!) ? { text: run, wild: true } : /[{},]/.test(run) ? { text: run, open: true } : { text: run });
        at += run.length;
      }
    }
    if (!words.length && literal() === end) word = null;
    closes(false);
    if (heres.length) heredocs(heres);
    deep--;
    return all;
  }

  /** The rows of here-documents, each up to its last word on a row of its own; without one, all there is. */
  function heredocs(heres: Array<{ to: Redirect; quoted: boolean; tabs: boolean }>): void {
    for (const { to, quoted } of heres) {
      const word = (to.to?.parts ?? []).map((p) => ('text' in p ? p.text : '')).join('');
      delete to.to;
      const from = at;
      let end = text.length;
      let next = text.length;
      for (let i = at; i < text.length; ) {
        const stop = /[\n\r]/g;
        stop.lastIndex = i;
        const till = stop.exec(text)?.index ?? text.length;
        if (till - i < word.length + 200 && text.slice(i, till).trim() === word) {
          (end = i), (next = Math.min(text.length, till + 1));
          break;
        }
        i = till + 1;
      }
      if (quoted) to.body = [{ text: text.slice(from, end).replaceAll(ROW, '\n') }];
      else (at = from), (to.body = doubled(end));
      at = Math.max(at, next);
    }
  }

  const all: Script = [];
  // A closing sign with nothing open ends nothing.
  while (at < text.length) all.push(...script(''));
  return all;
}
