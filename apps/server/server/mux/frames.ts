// Many event streams over one connection: the frames, for both ends (serve.ts, web/mux.ts).
//
// Host to page, one text message a frame:
//   <id> <mark>\n<text>      `text` is a piece of one event: its name, a newline, its data.
//     +  more of this event follows    .  that was all of it    x  the stream ended; text is a status, or empty
//   Stream 0 is the connection's own: its one event is `ping`.
// Page to host, JSON: {"open": <id>, "path": "/api/…"} and {"close": <id>}.
//
// Order: a stream's events arrive in the order they were said. Between streams nothing is
// promised: a long event goes out in pieces, with other streams' between them.

/** The longest piece of an event in one frame, in UTF-16 units: what another stream waits behind. */
export const PIECE = 32 * 1024;
/** Streams one connection may have open. */
export const MAX_STREAMS = 64;
/** The status one more than that ends with: not now, rather than not at all. */
export const BUSY = '429';
/** The longest message a page has reason to send. */
export const MAX_ASK = 4096;

export type Mark = '+' | '.' | 'x';
export type Frame = { id: number; mark: Mark; text: string };
export type Ask = { open: number; path: string } | { close: number };

export const frame = (id: number, mark: Mark, text = '') => `${id} ${mark}\n${text}`;

export function readFrame(s: string): Frame | null {
  const m = /^(\d{1,9}) ([+.x])\n/.exec(s);
  return m ? { id: Number(m[1]), mark: m[2] as Mark, text: s.slice(m[0].length) } : null;
}

/** Where to cut `text` from `at`: never inside a character of two units, which text can't carry halved. */
export function cut(text: string, at: number, most = PIECE): number {
  const end = at + most;
  if (end >= text.length) return text.length;
  const c = text.charCodeAt(end - 1);
  return c >= 0xd800 && c <= 0xdbff ? end - 1 : end;
}

const isId = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) < 1e9;

/** What a page asked, or null for anything that isn't one. */
export function readAsk(s: string): Ask | null {
  if (s.length > MAX_ASK) return null;
  try {
    const a = JSON.parse(s);
    if (isId(a?.open) && typeof a.path === 'string' && a.path.startsWith('/')) return { open: a.open, path: a.path };
    if (isId(a?.close)) return { close: a.close };
  } catch {}
  return null;
}
