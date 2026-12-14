// "@path" in a message: a file you point the agent at (the composer's @ completion, the
// Files panel's Insert). Where it names a file that is there, ah draws it as a chip you
// can open: in the composer and in your turns in the feed.
import { useEffect, useState } from 'react';
import type { HostApi } from './api.ts';

export type Mention = { start: number; end: number; path: string };

// After a space or at the start, up to the next space; quotes and backticks end it.
const MENTION = /(?<=^|\s)@([^\s@`'"<>]+)/g;
// What follows a mention in a sentence, not part of its name: "see @a.md, then".
const TRAILING = /[.,;:!?)\]}]+$/;

/** Every "@path" in the text, where it starts (its @) and ends, and the path it names. */
export function findMentions(text: string): Mention[] {
  const out: Mention[] = [];
  for (const m of text.matchAll(MENTION)) {
    const path = m[1].replace(TRAILING, '');
    if (!path) continue;
    out.push({ start: m.index, end: m.index + 1 + path.length, path });
  }
  return out;
}

/** A mention's path on the host: as written when absolute or ~, else in the session's folder. */
export function resolveMention(cwd: string, path: string): string {
  if (path.startsWith('/') || path === '~' || path.startsWith('~/')) return path;
  return `${cwd.replace(/\/+$/, '')}/${path.replace(/^(\.\/)+/, '')}`;
}

const split = (abs: string) => {
  const i = abs.lastIndexOf('/');
  return { dir: abs.slice(0, i) || '/', name: abs.slice(i + 1) };
};

// The files in a folder, per host, for a little while: one listing answers every mention in it.
const KEEP_MS = 20_000;
const folders = new Map<string, { at: number; names: Promise<Set<string>> }>();

function filesIn(fs: HostApi['fs'], dir: string): Promise<Set<string>> {
  const key = `${fs.url('')}\n${dir}`;
  const hit = folders.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.names;
  // A folder that can't be listed (missing, outside the browsable roots) has nothing to open.
  const names = fs.list(dir, true).then(
    (l) => new Set(l.entries.filter((e) => e.type === 'file').map((e) => e.name)),
    () => new Set<string>(),
  );
  folders.set(key, { at: Date.now(), names });
  return names;
}

/** Whether a mention names a file that is there (and so can be opened). */
export async function mentionExists(fs: HostApi['fs'], cwd: string, path: string): Promise<boolean> {
  const { dir, name } = split(resolveMention(cwd, path));
  return !!name && (await filesIn(fs, dir)).has(name);
}

/**
 * The mentions in `text` that name a file on the host, as they are found. `skip` leaves out
 * the one still being typed (the @ completion's), so it doesn't turn into a chip mid-word.
 */
export function useFileMentions(fs: HostApi['fs'] | null, cwd: string | undefined, text: string, skip?: number): Mention[] {
  const [found, setFound] = useState<{ key: string; paths: Set<string> }>({ key: '', paths: new Set() });
  const mentions = fs && cwd ? findMentions(text).filter((m) => m.start !== skip) : [];
  const paths = [...new Set(mentions.map((m) => m.path))];
  const key = `${cwd}\n${paths.join('\n')}`;
  useEffect(() => {
    if (!fs || !cwd || !paths.length) return;
    let live = true;
    void Promise.all(paths.map(async (p) => ((await mentionExists(fs, cwd, p)) ? p : null))).then((hits) => {
      if (live) setFound({ key, paths: new Set(hits.filter((p): p is string => !!p)) });
    });
    return () => {
      live = false;
    };
  }, [fs, key]);
  // Until this text's answer is in, the last one: a chip doesn't blink off while you type elsewhere.
  return mentions.filter((m) => found.paths.has(m.path));
}

/** The text without one mention, and the space after it, for the chip's ×. Where the caret goes. */
export function removeMention(text: string, m: Mention): { text: string; caret: number } {
  // The space after it, or else the one before: "see @a.md, then" → "see, then".
  if (text[m.end] === ' ') return { text: text.slice(0, m.start) + text.slice(m.end + 1), caret: m.start };
  const start = text[m.start - 1] === ' ' ? m.start - 1 : m.start;
  return { text: text.slice(0, start) + text.slice(m.end), caret: start };
}

/** Where a mention's link points in rendered markdown: a fragment, which every URL filter keeps. */
export const MENTION_HREF = '#ah-mention:';
/** Where a session chip's link points in rendered markdown (`#ah-session:<uid>`). */
export const SESSION_HREF = '#ah-session:';

/** `agent`: the session's agent, whose logo its chip shows. */
export type SessionChipInfo = { uid: string; title: string; role?: string; status?: string; agent?: string | null };

const SESSION_REF =
  /\bhttps?:\/\/[^\s#<>()]+\/#([\w-]{4,40})(?:\?[^\s<>()]*)?|(?<=^|\s)#([\w-]{4,40})(?=$|[\s.,;:!?)\]}])|(?<=^|\s)(ah-[0-9a-f]{8}|[0-9a-f]{8})(?=$|[\s.,;:!?)\]}])/g;
const SESSION_URL = /^https?:\/\/[^\s#<>()]+\/#([\w-]{4,40})(?:\?[^\s<>()]*)?$/;

export function findSessionRefs(text: string): Array<{ start: number; end: number; uid: string; raw: string }> {
  const out: Array<{ start: number; end: number; uid: string; raw: string }> = [];
  for (const m of text.matchAll(SESSION_REF)) {
    const uid = m[1] ?? m[2] ?? m[3];
    if (!uid) continue;
    out.push({ start: m.index, end: m.index + m[0].length, uid, raw: m[0] });
  }
  return out;
}

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

/**
 * A remark plugin: turns session references (`#<uid>`, bare `<uid>`, or `https://host/#<uid>`)
 * matching a known session in `sessions` into clickable `#ah-session:<uid>` name chips.
 */
export function remarkSessionChips(sessions: Map<string, SessionChipInfo>) {
  const walk = (node: MdNode) => {
    if (!node.children) return;
    if (node.type === 'link') {
      const m = node.url?.match(SESSION_URL);
      if (m && sessions.has(m[1])) {
        const info = sessions.get(m[1])!;
        const singleText = node.children.length === 1 && node.children[0].type === 'text' ? node.children[0].value : null;
        node.url = SESSION_HREF + encodeURIComponent(info.uid);
        // Only relabel bare autolinks (where link text equals the URL), preserving explicit user labels.
        if (singleText === m[0]) {
          node.children = [{ type: 'text', value: info.title }];
        }
      }
      return;
    }
    node.children = node.children.flatMap((child): MdNode[] => {
      if (child.type !== 'text' || !child.value) {
        walk(child);
        return [child];
      }
      const text = child.value;
      const found = findSessionRefs(text).filter((r) => sessions.has(r.uid));
      if (!found.length) return [child];
      const out: MdNode[] = [];
      let at = 0;
      for (const r of found) {
        if (r.start > at) out.push({ type: 'text', value: text.slice(at, r.start) });
        const info = sessions.get(r.uid)!;
        out.push({
          type: 'link',
          url: SESSION_HREF + encodeURIComponent(info.uid),
          children: [{ type: 'text', value: info.title }],
        });
        at = r.end;
      }
      if (at < text.length) out.push({ type: 'text', value: text.slice(at) });
      return out;
    });
  };
  return () => (tree: MdNode) => walk(tree);
}

/**
 * A remark plugin: each mention of a file in `files` (as written → the path it opens) becomes
 * a link to it, in prose only. Code (inline or fenced) holds no text nodes, so a mention in it
 * stays as written; nor does a link's own text turn into a link inside it.
 */
export function remarkMentions(files: Map<string, string>) {
  const walk = (node: MdNode) => {
    if (!node.children || node.type === 'link') return;
    node.children = node.children.flatMap((child): MdNode[] => {
      if (child.type !== 'text' || !child.value) {
        walk(child);
        return [child];
      }
      const text = child.value;
      const found = findMentions(text).filter((m) => files.has(m.path));
      if (!found.length) return [child];
      const out: MdNode[] = [];
      let at = 0;
      for (const m of found) {
        if (m.start > at) out.push({ type: 'text', value: text.slice(at, m.start) });
        out.push({ type: 'link', url: MENTION_HREF + encodeURIComponent(files.get(m.path)!), children: [{ type: 'text', value: text.slice(m.start, m.end) }] });
        at = m.end;
      }
      if (at < text.length) out.push({ type: 'text', value: text.slice(at) });
      return out;
    });
  };
  return () => (tree: MdNode) => walk(tree);
}

/**
 * The text with a mention moved to `to` (an offset in the text as it is): taken out with a
 * space as by its ×, put in with a space each side where it lands. Where the caret goes, after
 * it. A drop inside another mention lands at that one's nearer end; on itself, nothing moves.
 */
export function moveMention(text: string, m: Mention, to: number, others: Mention[] = []): { text: string; caret: number } {
  const inside = others.find((o) => o.start < to && to < o.end);
  if (inside) to = to - inside.start < inside.end - to ? inside.start : inside.end;
  if (to >= m.start && to <= m.end) return { text, caret: m.end };
  const token = text.slice(m.start, m.end);
  const out = removeMention(text, m);
  const at = to > m.start ? Math.max(out.caret, to - (text.length - out.text.length)) : to;
  const t = out.text;
  const pad = at > 0 && !/\s/.test(t[at - 1]) ? ' ' : '';
  const after = at < t.length && t[at] === ' ' ? '' : ' ';
  const next = `${t.slice(0, at)}${pad}${token}${after}${t.slice(at)}`;
  return { text: next, caret: at + pad.length + token.length + 1 };
}
