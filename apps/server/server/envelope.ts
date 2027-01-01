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
//
// What ah says itself has `by="ah"` and is about the session it's typed into (`ahSays`): your
// answer to its question (`kind="answer"`, its body your words alone), a question that expired
// or that you closed, a note that it was interrupted. `means` tells the agent how to take it:
// an answer is your word, though ah typed it.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { MessageFrom } from './feed/schema.ts';

export type { MessageFrom };

const KINDS = new Set(['event', 'message', 'mail', 'answer']);
/** Every attribute, in the order written and signed. */
const FIELDS = ['kind', 'event', 'session', 'title', 'agent', 'role', 'space', 'subject', 'mail'] as const;
/** What ah says itself carries. Signed only where they're set: tags written before them still hold. */
const OWN = ['by', 'question', 'run', 'claims', 'icon', 'type', 'intent', 'avatar', 'external', 'message'] as const;
const CARRIED = [...FIELDS, ...OWN] as const;
/** For the agent only: how to take it, how to read the session, how to answer. Not signed, not carried. */
const HINTS = ['means', 'read', 'reply'] as const;
export type Hints = Partial<Record<(typeof HINTS)[number], string>>;

/** ah's own word to `session`. Titled, so an app that doesn't know `by` still names who said it. */
export const ahSays = (session: string, o: { kind: 'event' | 'answer' } & Pick<MessageFrom, 'event' | 'question' | 'run' | 'mail' | 'subject'>): MessageFrom => ({ ...o, session, title: 'Agent House', by: 'ah' });

/**
 * Words sent without a session and by no one signed in: from the command line, or with an API token.
 * They go in, and say that who sent them isn't known. A `message` with a title, so an app or a host
 * from before this names it so too. `session`: the one it's typed into (Core.senderOf), never a sender.
 */
export const SENDER_UNKNOWN = 'Sender unknown';
export const unknownSender = (session = '', said?: { claims?: string; icon?: string; type?: string; intent?: string; avatar?: string; mail?: string; subject?: string }): MessageFrom => ({ kind: 'message', event: 'unknown', session, title: SENDER_UNKNOWN, ...(said?.claims ? { claims: said.claims } : {}), ...(said?.icon ? { icon: said.icon } : {}), ...(said?.type ? { type: said.type } : {}), ...(said?.intent ? { intent: said.intent } : {}), ...(said?.avatar ? { avatar: said.avatar } : {}), ...(said?.mail ? { mail: said.mail } : {}), ...(said?.subject ? { subject: said.subject } : {}) });
/**
 * A registered outside agent's words: still `kind: 'message'`, `event: 'unknown'` and titled
 * "Sender unknown", with its registered name in `claims`, so a reader or host from before
 * `external` shows the name with its doubt and never as you or a session. `external` (its id)
 * and `message` (the ledger id) are the host's alone to set, after it checked the agent's key,
 * and are signed with the rest: a tag carrying them that this host didn't write is yours as typed.
 */
export const externalSender = (session: string, said: { external: string; message: string; claims: string; icon?: string; type?: string; intent?: string; avatar?: string }): MessageFrom => ({
  ...unknownSender(session, said),
  external: said.external,
  message: said.message,
});
/** Who a message is from, as its sender names it: the rest (title, agent, role, Space) is looked up. */
export type Sender = Pick<MessageFrom, 'kind' | 'session' | 'event' | 'subject' | 'mail' | 'by' | 'question' | 'run' | 'claims' | 'icon' | 'type' | 'intent' | 'avatar' | 'external' | 'message'>;
/**
 * Whose words are being sent. Everything that sends must say (there's no default): the owner's go in
 * bare, so words whose sender was left out would read as theirs.
 * `command`: ah's own typing for the agent's program (`/model opus`), which works only bare. Nobody's
 * words, and never an answer of the owner's.
 */
export type Says = 'owner' | 'command' | Sender;
/** The words of a session, as its own message. */
export const saidBySession = (session: string): Sender => ({ kind: 'message', session });
/**
 * Who asked, as it's kept in a row (`callerTag`, http.ts): `device:<label>`, `open` (sign-in off),
 * `session:<uid>`, `system:chief:<uid>` (ah's own watch for a Chief), `local`, `token:<name>`,
 * `preview:<device>`, `unknown`. `before`: a row from before this was kept, as the migration that
 * added it marked them (20261226010000_whose_words); nothing writes it today.
 */
export const jobSession = (tag: string | undefined): string | null => tag?.match(/^(?:session|system:chief):(.+)$/)?.[1] ?? null;
/** The only tags that are the owner's. Any other, one ah doesn't know or none at all, is nobody ah can name. */
const isOwners = (tag: string | undefined): boolean => tag === 'open' || tag === 'before' || !!tag?.startsWith('device:');
/** Whose words are those of who asked, by what was kept of them. */
export function saysOf(tag: string): Says {
  const session = jobSession(tag);
  return session ? saidBySession(session) : isOwners(tag) ? 'owner' : unknownSender();
}
/** Kept as from someone ah can't name: not a session, and not the owner. */
export const madeByUnknown = (tag: string): boolean => !jobSession(tag) && !isOwners(tag);

export const isUnknown = (from: Pick<MessageFrom, 'kind' | 'event'> | string | null | undefined): boolean => typeof from === 'object' && from?.kind === 'message' && from.event === 'unknown';

const OPEN = /^<ah-message((?:\s+[a-z-]+="[^"]*")*)\s*>[ \t]*\n/;
const CLOSE = /\n[ \t]*<\/ah-message>\s*$/;
const ATTR = /([a-z-]+)="([^"]*)"/g;

let key: Buffer = randomBytes(32);

/** The host's key for `sig` (main.ts derives it from a persisted secret, so it survives restarts). */
export function setEnvelopeKey(secret: string | Buffer): void {
  key = createHmac('sha256', secret).update('ah-message').digest();
}

/**
 * As a joined host whose ah doesn't know `answer` can write it on the message (it takes a kind it
 * doesn't know for you, typing): an event of ah's, its words saying whose answer it is, to what.
 */
export function forOlderHost(from: MessageFrom, text: string): { from: MessageFrom; text: string } {
  if (from.kind !== 'answer') return { from, text };
  return { from: { kind: 'event', event: 'answered', session: from.session, title: from.title }, text: `The user answered your question ${from.run} ("${from.question}"):\n${text}` };
}

const escape = (v: string) => v.replace(/[\r\n\t]+/g, ' ').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').trim();
const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** Agents re-wrap and trim what they're given: the signature is over the words, not the spaces. */
const squash = (s: string) => s.replace(/\s+/g, '');

function sign(from: MessageFrom, body: string): string {
  const said = [...FIELDS.map((f) => `${f}=${from[f] ?? ''}`), ...OWN.filter((f) => from[f]).map((f) => `${f}=${from[f]}`)].join('\n');
  return createHmac('sha256', key).update(said).update('\n\n').update(squash(body)).digest('base64url').slice(0, 22);
}

const written = (from: MessageFrom): MessageFrom => ({ ...from, ...Object.fromEntries(CARRIED.map((f) => [f, from[f] === undefined ? undefined : escape(String(from[f]))])) });

/** Who a message is from, in one word: tells its words from the same ones of another (feed/landed.ts). */
export const envelopeKey = (from: MessageFrom): string => sign(written(from), '');

/** `body` in its tag, signed. `hints`: for the agent, on taking it, reading the session, answering it. */
export function wrapMessage(from: MessageFrom, text: string, hints: Hints = {}): string {
  const body = defused(text);
  const clean = written(from);
  const attrs = [
    ...CARRIED.filter((f) => clean[f]).map((f) => `${f}="${clean[f]}"`),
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

/** The question a wrapped answer is to, by its tag alone: a conversation's name, read off another host's transcript too. */
export const questionOf = (text: string): string | null => {
  const q = / question="([^"]*)"/.exec(OPEN.exec(text)?.[1] ?? '')?.[1];
  return q ? unescape(q) : null;
};

/**
 * Attributes that stand whole in a (possibly clipped) `<ah-message …` opening tag, unescaped.
 * Never returns a half-read attribute; null if `text` does not start with `<ah-message`.
 */
export function readEnvelopeStart(text: string): Record<string, string> | null {
  const m = /^<ah-message(?=\s|>|$)/.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length);
  const end = rest.indexOf('>');
  const head = end >= 0 ? rest.slice(0, end) : rest;
  const attrs: Record<string, string> = {};
  for (const a of head.matchAll(/\s+([a-z-]+)="([^"]*)"/g)) attrs[a[1]] = unescape(a[2]);
  return attrs;
}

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
  const from = Object.fromEntries(CARRIED.filter((f) => attrs[f] !== undefined).map((f) => [f, attrs[f]])) as MessageFrom;
  const want = Buffer.from(sign(from, body));
  const got = Buffer.from(attrs.sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { from: Object.fromEntries(Object.entries(from).map(([k, v]) => [k, unescape(v)])) as MessageFrom, body };
}

/**
 * What ah told sessions about their questions before it signed that ("[ah] The user answered your
 * question jr-…"), by its words: taken from the runs it kept (Scheduler.toldPlainly), never from
 * how a message looks.
 */
const plain = new Map<string, { from: MessageFrom; body: string }>();
export function recallPlain(told: Array<{ said: string; from: MessageFrom; body: string }>): void {
  for (const t of told) plain.set(squash(t.said), { from: t.from, body: t.body });
}

/** Who a message in a conversation is from and its body: one ah wrapped, or one of those it typed plainly. Null: yours. */
export const readMessage = (text: string): { from: MessageFrom; body: string } | null => unwrapMessage(text) ?? (/^\s*\[ah\] /.test(text) ? (plain.get(squash(text)) ?? null) : null);
