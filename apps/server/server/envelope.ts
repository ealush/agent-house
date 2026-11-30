// What ah types into a session on behalf of something other than you: an event about another
// session (a Chief's "a worker finished"), a message one session sent another, a mail's
// wake-up note. It still reaches the agent as typed text (that's the only way into its turn),
// so the text carries who it is from in a tag the agent reads as structure, not as you:
//
//   <ah-message kind="event" event="idle" session="ef4a94b9" title="…" agent="claude" … sig="…">
//   Worker finished its turn.
//   </ah-message>
//
// The tag opens the message on a line of its own and closes it on a line of its own. The
// conversation's feed takes it off again (feed.ts) and gives the entry a `from` instead, so
// clients draw it as the session's, not as your bubble. `sig` is this host's HMAC over what the
// tag says and the body's words: only a tag ah wrote is drawn as from a session. One typed by
// hand, or by an agent, stays a message of yours. Pure apart from the key: text in, text out.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { MessageFrom } from './feed/schema.ts';

export type { MessageFrom };

const KINDS = new Set(['event', 'message', 'mail']);
/** Every attribute, in the order written and signed. */
const FIELDS = ['kind', 'event', 'session', 'title', 'agent', 'role', 'space', 'subject', 'mail'] as const;
/** For the agent only: how to read the session, how to answer. Not signed, not carried. */
const HINTS = ['read', 'reply'] as const;

const OPEN = /^<ah-message((?:\s+[a-z-]+="[^"]*")*)\s*>[ \t]*\n/;
const CLOSE = /\n[ \t]*<\/ah-message>\s*$/;
const ATTR = /([a-z-]+)="([^"]*)"/g;

let key: Buffer = randomBytes(32);

/** The host's key for `sig` (main.ts derives it from a persisted secret, so it survives restarts). */
export function setEnvelopeKey(secret: string | Buffer): void {
  key = createHmac('sha256', secret).update('ah-message').digest();
}

const escape = (v: string) => v.replace(/[\r\n\t]+/g, ' ').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').trim();
const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** Agents re-wrap and trim what they're given: the signature is over the words, not the spaces. */
const squash = (s: string) => s.replace(/\s+/g, '');

function sign(from: MessageFrom, body: string): string {
  const said = FIELDS.map((f) => `${f}=${from[f] ?? ''}`).join('\n');
  return createHmac('sha256', key).update(said).update('\n\n').update(squash(body)).digest('base64url').slice(0, 22);
}

/** `body` in its tag, signed. `read`/`reply`: lines for the agent on reading the session, answering it. */
export function wrapMessage(from: MessageFrom, text: string, hints: { read?: string; reply?: string } = {}): string {
  const body = defused(text);
  const clean = { ...from, ...Object.fromEntries(FIELDS.map((f) => [f, from[f] === undefined ? undefined : escape(String(from[f]))])) } as MessageFrom;
  const attrs = [
    ...FIELDS.filter((f) => clean[f]).map((f) => `${f}="${clean[f]}"`),
    ...HINTS.filter((h) => hints[h]).map((h) => `${h}="${escape(hints[h]!)}"`),
    `sig="${sign(clean, body)}"`,
  ];
  return `<ah-message ${attrs.join(' ')}>\n${body}\n</ah-message>`;
}

/**
 * The words with any tag of ours in them made plain text: a session can't end its message early
 * and start one that says it's from someone else. The agent reads `&lt;ah-message`, not a tag.
 */
const defused = (text: string) => text.replace(/<(\s*\/?\s*)(ah-message)/gi, '&lt;$1$2');

/** Whether `line` is one of the tag's own lines (what's looked for in a transcript is the body). */
export const isEnvelopeLine = (line: string) => /^<ah-message(\s[^>]*)?>$|^<\/ah-message>$/.test(line.trim());

/**
 * A message ah wrapped, as the conversation has it back: who it's from and its body. Null for
 * anything else, a tag without this host's signature included: that one is yours, as typed.
 */
export function unwrapMessage(text: string): { from: MessageFrom; body: string } | null {
  const open = OPEN.exec(text);
  if (!open) return null;
  const rest = text.slice(open[0].length);
  const close = CLOSE.exec(rest);
  if (!close) return null;
  const body = rest.slice(0, close.index);
  const attrs: Record<string, string> = {};
  for (const m of open[1].matchAll(ATTR)) attrs[m[1]] = m[2];
  if (!KINDS.has(attrs.kind) || !attrs.session || !attrs.sig) return null;
  const from = Object.fromEntries(FIELDS.filter((f) => attrs[f] !== undefined).map((f) => [f, attrs[f]])) as MessageFrom;
  const want = Buffer.from(sign(from, body));
  const got = Buffer.from(attrs.sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { from: Object.fromEntries(Object.entries(from).map(([k, v]) => [k, unescape(v)])) as MessageFrom, body };
}
