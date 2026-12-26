// Messages you sent from this device, shown before the server has them. The
// composer adds one the moment you press send; the GUI feed draws it as your
// bubble (or the queue tray as a queued row) until the transcript or the queue
// list has the real thing. A send that fails takes it back out.
import { useSyncExternalStore } from 'react';
import { ApiError, byHost, hostApi, type HostApi, type SendResult } from './api.ts';
import { dropWords, keepOther, keepWords, sendsOf, wordsOf, type Words } from './words.ts';

export type Outgoing = {
  id: string;
  uid: string;
  text: string;
  at: number;
  /** sending: the request is in flight; sent: typed in, waiting for the transcript; queued: held until the agent is free. */
  state: 'sending' | 'sent' | 'queued';
  /** When the server answered. A queue fetch that started after this has the real row. */
  confirmedAt?: number;
  /** Older hosts may assign their own id to the queued copy. */
  queueId?: string;
  /** Not sent from here just now (`adopt`): it shows, and the view stays where you're reading. */
  adopted?: boolean;
  /** Sent before its files were on the host: how far their uploads are (0–1) until they are. */
  upload?: number;
  /** How many files it waits on. */
  uploads?: number;
  /** Its host's address, when it's kept on this device until the host has it (`Kept`). */
  base?: string;
};
/** What's kept with a message on this device: its host, whether that one knows it by its id, the machine, the files not uploaded yet. */
export type Kept = { base: string; named: boolean; on?: string; lost?: string[]; /** The words without those files. */ text?: string };

const EMPTY: Outgoing[] = [];
let items: Outgoing[] = [];
const listeners = new Set<() => void>();
let n = 0;

function set(next: Outgoing[]) {
  items = next;
  byUid.clear();
  for (const fn of listeners) fn();
}

/**
 * A bubble for a message being sent. Its id is the message's name to the host too (the send's
 * idempotency id, server/api/input.ts): a fresh one, or `id` to send the same message again.
 */
export function addOutgoing(uid: string, text: string, state: Outgoing['state'], id = sendId(), kept?: Kept): string {
  const at = Date.now();
  // On this device before its box is emptied (words.ts), until the host has it.
  if (kept) keepWords({ kind: 'send', base: kept.base, uid, id, text: kept.text ?? text, at, named: kept.named, ...(kept.on ? { on: kept.on } : {}), ...(kept.lost?.length ? { lost: kept.lost } : {}) });
  set([...items, { id, uid, text, at, state, ...(kept ? { base: kept.base } : {}) }]);
  return id;
}
export const sendId = () => `out-${Date.now()}-${++n}-${Math.random().toString(36).slice(2, 6)}`;

/** Every session's, as they stand. */
export const allOutgoing = (): readonly Outgoing[] => items;

export function updateOutgoing(id: string, patch: Partial<Pick<Outgoing, 'state' | 'confirmedAt' | 'queueId' | 'text' | 'upload' | 'uploads'>>) {
  const o = items.find((o) => o.id === id);
  if (!o) return;
  const kept = o.base !== undefined && wordsOf('send', o.base, o.uid, id);
  if (kept) {
    if (patch.confirmedAt) dropWords('send', kept.base, kept.uid, id);
    // Its files are on the host: it's whole, and goes now.
    else if (patch.text !== undefined) keepWords({ ...kept, text: patch.text, at: Date.now(), lost: undefined });
  }
  set(items.map((o) => (o.id === id ? { ...o, ...patch } : o)));
}

export function removeOutgoing(ids: string[]) {
  if (!ids.length) return;
  const drop = new Set(ids);
  for (const o of items) if (drop.has(o.id) && o.base !== undefined && !wordsOf('send', o.base, o.uid, o.id)?.failed) dropWords('send', o.base, o.uid, o.id);
  set(items.filter((o) => !drop.has(o.id)));
}

/** The toast that said a message couldn't go, put away with it. */
const notices = new Map<string, number>();
/** A message that couldn't go: kept on this device, with its id, until it's sent again or let go. */
export function failSend(base: string, uid: string, m: { id: string; text: string; named: boolean; maybe?: boolean; asked?: boolean; on?: string; notice?: number }) {
  const { notice, ...kept } = m;
  if (notice !== undefined) notices.set(m.id, notice);
  keepWords({ kind: 'send', base, uid, ...kept, failed: true });
}
/** Its words are in the box because ah put them there (`Words.boxed`), or were, until you typed. */
export function setBoxed(w: Words, boxed: boolean) {
  if (!!w.boxed !== boxed && wordsOf('send', w.base, w.uid, w.id)) keepWords({ ...w, boxed });
}
export const failedSends = (base: string, uid: string) => sendsOf(base, uid).filter((w) => w.failed);
/** Let go, or on its way again: returns the toast to put away. */
export function dropFailed(w: Words): number | undefined {
  const notice = notices.get(w.id);
  notices.delete(w.id);
  dropWords('send', w.base, w.uid, w.id);
  return notice;
}
/** Failed messages whose words are for their box, if it's empty. */
export const forBox = new Set<string>();

/**
 * A message a closed window left (words.ts). One whose files weren't all uploaded never went: it's a draft
 * again. One that failed there still has. One that was on its way is looked for: where it landed it's gone;
 * else it stands as not sent, for you to send again under its id. Never by itself: the agent may be asking
 * something by now, and would take it for the answer. `aside`: its session isn't open, so it's said (App).
 */
export function takeBack(w: Words, asDraft: (draft: Words) => void, aside: boolean): void {
  if (w.lost?.length) {
    dropWords('send', w.base, w.uid, w.id);
    const { id: _, named: __, kind: ___, ...draft } = w;
    if (wordsOf('draft', w.base, w.uid)?.text.trim()) keepOther({ ...draft, kind: 'draft' });
    else asDraft(keepWords({ ...draft, kind: 'draft' }));
    return;
  }
  if (w.failed) return;
  void (async () => {
    const client = hostApi(w.base);
    set([...items.filter((o) => o.id !== w.id), { id: w.id, uid: w.uid, text: w.text, at: w.at, state: 'sending', base: w.base, adopted: true }]);
    // Until the host has answered, it isn't known: one that's starting again has no answer yet, not a no.
    let there: 'queued' | 'sent' | null | undefined;
    for (let no = 0, wait = 1000; ; ) {
      there = await find(client, w.uid, w);
      if (there || (there === null && ++no === 3)) break;
      if (there === undefined) no = 0;
      await sleep(there === null ? 2000 : wait);
      wait = there === null ? 1000 : Math.min(30_000, wait * 2);
    }
    if (!wordsOf('send', w.base, w.uid, w.id)) return; // found meanwhile, or let go
    if (there) return updateOutgoing(w.id, { state: there, confirmedAt: Date.now() });
    // An ah that stopped as it typed it into an agent it can't read, and one after it that has no trace of it, nor its
    // id: that's no proof either way.
    const started = Date.parse((await client.hostVersion().catch(() => null))?.running?.startedAt ?? '');
    const restarted = started > ((!client.base && byHost(w.at)?.from) || w.at);
    // Nor is a host that no longer has the session at all.
    const unsure = !w.named || restarted || (await client.sent(w.uid, w.id).then(() => false, (e) => e instanceof ApiError && e.code === 'session_not_found'));
    if (!wordsOf('send', w.base, w.uid, w.id)) return;
    forBox.add(w.id);
    failSend(w.base, w.uid, { id: w.id, text: w.text, named: !unsure, maybe: unsure, on: w.on });
    removeOutgoing([w.id]);
    if (aside) window.dispatchEvent(new CustomEvent('ah:not-sent', { detail: { uid: w.uid } }));
  })();
}

// One stable array per session between changes, as useSyncExternalStore needs.
const byUid = new Map<string, Outgoing[]>();
function forUid(uid: string): Outgoing[] {
  let list = byUid.get(uid);
  if (!list) {
    const mine = items.filter((o) => o.uid === uid);
    list = mine.length ? mine : EMPTY;
    byUid.set(uid, list);
  }
  return list;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useOutbox(uid: string): Outgoing[] {
  return useSyncExternalStore(subscribe, () => forUid(uid));
}

/**
 * Where a message's words were when it was sent (SES-10, the app's send flight): its bubble flies
 * from there to its place in the conversation. Kept a moment; the conversation takes it once.
 */
export const flights = new Map<string, { left: number; bottom: number; at: number }>();

/** What a message waiting on its uploads says (the app's UploadBar). */
export const uploadWords = (o: Pick<Outgoing, 'upload' | 'uploads'>) =>
  (o.upload ?? 0) >= 0.995 ? 'Finishing the upload' : `Uploading ${(o.uploads ?? 1) === 1 ? 'the attachment' : `${o.uploads} attachments`} · ${Math.round((o.upload ?? 0) * 100)}%`;

/**
 * The way an agent's transcript may have what was typed: re-wrapped, and without characters nobody
 * sees (a word joiner from a pasted note), as the host tells it too (server/feed/landed.ts).
 */
export const sameText = (a: string, b: string) => plain(a) === plain(b);
const plain = (s: string) => s.normalize('NFC').replace(/[\p{Cf}\uFFFC]+/gu, '').replace(/\s+/g, ' ').trim();

const PICTURE = /(?<=^|\s)(?:'[^'\n]*\.(?:png|jpe?g|gif|webp|heic|heif|bmp|tiff?)'|(?:~|\.{0,2})\/\S+\.(?:png|jpe?g|gif|webp|heic|heif|bmp|tiff?))(?=\s|$)/gi;
const MARK = /\s*\[Image #\d+\]\s*/g;
const marked = (s: string) => s.replace(PICTURE, '[Image #0]').replace(MARK, ' [Image] ');

/**
 * Whether `shown`, a turn of yours in the conversation, is the message `sent`. Claude Code and Codex
 * write "[Image #7]" where a picture's path was, and keep the picture: the words and the pictures'
 * places are what's left to tell it by. Pure.
 */
export const asSaid = (shown: string, sent: string) => sameText(shown, sent) || (/\[Image #\d+\]/.test(shown) && sameText(marked(shown), marked(sent)));

/**
 * The sent bubbles the conversation has now, by your turns in it (`turns`, oldest first). Each turn
 * answers for one bubble, kept in `answered` (turn → bubble): two pictures sent one after the other
 * read the same, and the first one's turn isn't the second's. Pure but for `answered`.
 */
export function arrived(sent: readonly Outgoing[], turns: ReadonlyArray<{ key: string; at: number; text: string }>, answered: Map<string, string>): string[] {
  const done: string[] = [];
  for (const o of [...sent].sort((a, b) => a.at - b.at)) {
    // Only turns from around then on: an older identical message is not this one.
    const t = turns.find((t) => (answered.get(t.key) ?? o.id) === o.id && (!t.at || t.at >= o.at - 10_000) && asSaid(t.text, o.text));
    if (!t) continue;
    answered.set(t.key, o.id);
    done.push(o.id);
  }
  return done;
}

/**
 * Bubbles of messages the host's queue lists after all (waiting, or never confirmed): which to take
 * away, so each message is in one place. By its id where the host took ours, else by its words. Pure.
 */
export function misplaced(outbox: readonly Outgoing[], listed: Array<{ id: string; text: string; at: number }>): string[] {
  return outbox.filter((o) => o.state === 'sent' && listed.some((q) => q.id === o.id || (q.at * 1000 >= o.at - 10_000 && sameText(q.text, o.text)))).map((o) => o.id);
}

/**
 * The message the host says is on its way (`delivering`), when it isn't one this device sent: from
 * another device, from the queue, or from before this page was loaded. It's a bubble like this
 * device's own from here on. `shown`: your last messages in the conversation, which may have it.
 */
export function adopt(uid: string, delivering: { id: string; text: string; at: number }, shown: Array<{ at: number; text: string }>): void {
  const at = delivering.at * 1000;
  if (items.some((o) => o.uid === uid && o.state !== 'queued' && isDelivering(o, delivering))) return;
  if (shown.some((s) => (!s.at || s.at >= at - 10_000) && asSaid(s.text, delivering.text))) return;
  set([...items.filter((o) => !(o.uid === uid && o.id === delivering.id)), { id: delivering.id, uid, text: delivering.text, at, state: 'sent', adopted: true }]);
}

/** Whether the host is still watching for this one in the conversation. Pure. */
export const isDelivering = (o: Pick<Outgoing, 'id' | 'text'>, d: { id: string; text: string } | null) =>
  !!d && (d.id === o.id || sameText(d.text, o.text.slice(0, 2000)));

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A send that got no answer (the connection dropped after the host may have typed it in), asked
 * again under its id, on a host that takes one (`sendId`): it answers for the first if it took it,
 * never typing it twice, or takes it now. Tried a few times; null while the host can't be reached.
 * A refusal is thrown, as the send's own would be. Not once `still` says no: the session has asked
 * something since, and would take the message for its answer.
 */
export async function sendAgain(client: HostApi, uid: string, text: string, id: string, tries = 3, apart = 2000, still: () => boolean | Promise<boolean> = () => true): Promise<SendResult | null> {
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(apart);
    try {
      if (!(await still())) return null;
      return await client.send(uid, text, true, id);
    } catch (e) {
      if (e instanceof ApiError) throw e;
    }
  }
  return null;
}

/** What the host is typing into the session, or watches for: in neither its queue nor its conversation yet. */
const handOf = async (client: HostApi, uid: string) => (await client.state()).windows?.find((w) => w.uid === uid)?.delivering ?? null;

/** What a turn says. */
const words = (e: { parts: Array<{ type: string; text?: string }> }) => e.parts.map((p) => (p.type === 'text' ? (p.text ?? '') : '')).join('');

/**
 * The same question for a host without `sendId` (an older host, or a peer through one), which
 * names queued messages its own way: read off its queue and conversation, as the app's
 * Outbox.landed does. 'queued': a row with these words, queued since the send; 'sent': a turn of
 * yours with them written after the send (never one without a time, as grok's are, nor an earlier
 * one with the same words: those prove nothing). 'sent', too, while the host has it in hand: typed in and
 * watched for, it's in neither list yet, and then in one of them. Asked in the order a message goes, so it
 * isn't missed between two answers. Null in none. Asked a few times, as a turn takes a moment to be written.
 */
export async function landed(client: HostApi, uid: string, o: Pick<Outgoing, 'text' | 'at'> & { id?: string }, tries = 3, apart = 2000): Promise<'queued' | 'sent' | null> {
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(apart);
    const there = await look(client, uid, o);
    if (there) return there;
  }
  return null;
}

/** The host said no, as it will again; not that it couldn't be asked. */
export const refused = (e: unknown) => e instanceof ApiError && e.status < 500 && e.status !== 408 && e.status !== 429;

/** An answer; null for a no; undefined when the host couldn't be asked. */
const asked = <T>(answer: Promise<T>): Promise<T | null | undefined> => answer.catch((e) => (refused(e) ? null : undefined));

/** `landed`, asked once. Undefined: not found, and not every question was answered. */
async function look(client: HostApi, uid: string, o: Pick<Outgoing, 'text' | 'at'> & { id?: string }): Promise<'queued' | 'sent' | null | undefined> {
  const queued = await asked(client.queueAndUnsent(uid));
  // Queue rows carry the host's seconds.
  if (queued?.some((q) => q.id === o.id || (!q.unsent && q.at * 1000 >= o.at - 10_000 && sameText(q.text, o.text)))) return 'queued';
  const inHand = await asked(handOf(client, uid));
  // By its id alone, as one that's not confirmed: the same words may have been said a moment before.
  if (inHand && inHand.id === o.id) return 'sent';
  const page = await asked(client.feedPage(uid, Infinity, 20));
  if (page?.entries.some((e) => e.role === 'user' && !e.from && e.at > 0 && e.at >= o.at && asSaid(words(e), o.text))) return 'sent';
  return [queued, inHand, page].includes(undefined) ? undefined : null;
}

/**
 * What became of a message sent under this id, asked of the host: the words may be another's, and two clocks
 * don't agree. 'words' where it can't say (an older one): by those, then. Not reached, it throws.
 */
export async function askedById(client: HostApi, uid: string, id: string): Promise<'queued' | 'sent' | 'words' | null> {
  try {
    const { state } = await client.sent(uid, id);
    // Typed in and watched for, it stands in the conversation, as one there does.
    return state === 'delivering' || state === 'delivered' ? 'sent' : state;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return 'words';
    throw e;
  }
}

/**
 * A draft that is gone from the host, its last save never answered: sent since, from another device or tab? A draft has
 * no id, so by its words, but only where the host's own clock says they went out after they were last typed: 'sent'. The
 * same words from before are another message (null). 'unsure': too close to tell, or by a clock that isn't this host's.
 */
export async function sentSince(client: HostApi, uid: string, d: { text: string; at: number; on?: string }): Promise<'sent' | 'unsure' | null> {
  // In the order a message goes, so it isn't missed between two answers.
  const queued = await client.queueAndUnsent(uid).catch(() => []);
  const inHand = await handOf(client, uid).catch(() => null);
  const page = await client.feedPage(uid, Infinity, 20).catch(() => null);
  const times = [
    ...[...queued, ...(inHand ? [inHand] : [])].filter((q) => sameText(q.text, d.text)).map((q) => q.at * 1000),
    ...(page?.entries ?? []).filter((e) => e.role === 'user' && !e.from && e.at > 0 && asSaid(words(e), d.text)).map((e) => e.at),
  ];
  if (!times.length) return null;
  const typed = client.base || d.on ? null : byHost(d.at);
  if (!typed) return 'unsure';
  const last = Math.max(...times);
  // The queue has whole seconds.
  return last >= typed.to ? 'sent' : last + 1000 > typed.from ? 'unsure' : null;
}

type Sent = { id: string; text: string; at: number; named?: boolean };

/** `whereIs`, asked once. Undefined: the host couldn't be asked. */
async function find(client: HostApi, uid: string, o: Sent): Promise<'queued' | 'sent' | null | undefined> {
  const byId = o.named ? await askedById(client, uid, o.id).catch((e) => (refused(e) ? null : undefined)) : 'words';
  return byId === 'words' ? look(client, uid, o) : byId;
}

/** Where a message is: by its id where the host knows it by that, else by its words (`landed`). Asked a few times: it may still be on its way in. */
export async function whereIs(client: HostApi, uid: string, o: Sent, tries = 3, apart = 2000): Promise<'queued' | 'sent' | null> {
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(apart);
    const there = await find(client, uid, o);
    if (there) return there;
  }
  return null;
}

/** Match each optimistic row at most once. A named send may show in SSE before its POST returns.
 * Identical messages with separate ids are separate sends, even within one clock tick. */
export function pendingQueue(mine: readonly Outgoing[], listed: readonly { id: string; text: string; at: number }[]) {
  const ids = new Set(listed.map((q) => q.id));
  const pending = mine.filter((o) => !ids.delete(o.queueId ?? o.id));
  return pending.filter((o) => {
    if (o.queueId || o.confirmedAt === undefined) return true;
    const match = listed.find((q) => ids.has(q.id) && q.at * 1000 >= o.at - 10_000 && q.text === o.text);
    return !match || !ids.delete(match.id);
  });
}
