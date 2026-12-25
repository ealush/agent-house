// One GUI viewer's stream: a snapshot, then appends (for a document, the entries rewritten too,
// under their seq: both clients' reducers replace their copy). The session's transcript is
// re-resolved every few seconds, so a fresh session whose transcript appears later,
// or a /clear that starts a new one, turns into a new snapshot rather than a stall.
import type { Entry, FeedMessage, FeedPage, FeedPrompt } from './schema.ts';
import { DocumentFeed, feedFor, type AnyFeed } from './feed.ts';

/** `from`: the first line that is this conversation's (server/subagents' spawned Codex threads). */
export type Source = { adapter: string; harness: string; file: string | null; from?: number } | 'no-adapter' | null;
export type Resolve = (fresh: boolean) => Promise<Source>;

const POLL_MS = 400;
const RESOLVE_MS = 2500;
export const SNAPSHOT = 200;
/** How far back from a viewer's newest entry a document's resume sends again (`resumeFrom`). */
export const REWRITTEN = 10;

type Open = { feed: AnyFeed; harness: string } | { reason: 'no-adapter' | 'no-transcript' | 'not-found' };

async function openFeed(resolve: Resolve, fresh: boolean): Promise<Open> {
  const src = await resolve(fresh);
  if (src === null) return { reason: 'not-found' };
  if (src === 'no-adapter') return { reason: 'no-adapter' };
  const feed = src.file ? feedFor(src.file, src.adapter, src.from) : null;
  return feed ? { feed, harness: src.harness } : { reason: 'no-transcript' };
}

/**
 * Where a viewer that already holds the transcript up to some entry asks to carry on
 * from (`?after=<seq>&id=<its id>&harness=<id>`): a device coming back to a session
 * it showed a moment or a day ago, instead of the newest page again, megabytes of it.
 */
export type Resume = { after: number; id: string; harness: string };

/**
 * Only what came after `resume`, when that entry is still this transcript's and not too much came since.
 * A document's entries are rewritten where they stand (agy's reply streams into the step it began as, its
 * thinking first; a tool's result lands among entries already sent), so the viewer's newest few may be an
 * earlier draft under the same seq and id: those go again, and replace the viewer's copy of each.
 */
export function resumeFrom(feed: AnyFeed, harness: string, resume: Resume | null): Entry[] | null {
  if (!resume || resume.harness !== harness) return null;
  const i = feed.entries.findIndex((e) => e.seq === resume.after);
  if (i < 0 || feed.entries[i].id !== resume.id) return null;
  const since = feed instanceof DocumentFeed ? feed.entries.slice(Math.max(0, i + 1 - REWRITTEN)) : feed.after(resume.after);
  return since.length <= SNAPSHOT ? since : null;
}

/** A line of ah's own in the conversation, said at `at` (ms): nothing of it is in the agent's transcript. */
export type Said = { at: number; text: string };

/**
 * `entries` with ah's own lines: each a notice in front of the first entry of the conversation
 * (`feed`) written after it. In that entry rather than one of its own, since an entry's place is its
 * line in the transcript, and every client that reads notices shows it there. One with nothing after
 * it yet waits for that, and one from before the oldest entry still held isn't shown.
 */
export function withSaid(entries: Entry[], { entries: all, floor }: { entries: readonly Entry[]; floor: number }, said: readonly Said[]): Entry[] {
  if (!said.length) return entries;
  const before = new Map<number, Said[]>();
  for (const s of said) {
    const next = all.find((e) => e.at >= s.at);
    if (next && !(floor > 0 && next === all[0])) before.set(next.seq, [...(before.get(next.seq) ?? []), s]);
  }
  return entries.map((e) => {
    const lines = before.get(e.seq);
    return lines ? { ...e, parts: [...lines.map((s) => ({ type: 'notice' as const, kind: 'info' as const, text: s.text })), ...e.parts] } : e;
  });
}

/** Runs until `signal` aborts. `send` writes one message to the client. */
export async function streamFeed(resolve: Resolve, send: (msg: FeedMessage) => void, signal: AbortSignal, resume: Resume | null = null, said: () => Said[] = () => []) {
  let feed: AnyFeed | null = null;
  let harness = '';
  let generation = -1;
  let head = 0;
  // A document's: the revision this viewer holds, and the oldest seq it was sent, so a rewrite of
  // an entry it was never sent (older than its page) rebuilds rather than leaving a gap above.
  let revision = 0;
  let low = 0;
  let unavailable = '';
  let resolvedAt = 0;
  let shown = false;

  while (!signal.aborted) {
    try {
      if (!feed || Date.now() - resolvedAt > RESOLVE_MS) {
        resolvedAt = Date.now();
        // While nothing is found yet, look harder: the transcript may have just appeared.
        const next = await openFeed(resolve, !feed);
        if ('reason' in next) {
          feed = null;
          if (next.reason !== unavailable) send({ type: 'unavailable', reason: next.reason });
          unavailable = next.reason;
        } else if (next.feed !== feed) {
          feed = next.feed;
          harness = next.harness;
          generation = -1;
          unavailable = '';
        }
      }
      if (feed) {
        await feed.update();
        const since = !shown ? resumeFrom(feed, harness, resume) : null;
        if (since) {
          // The viewer's copy carries on: the entries after it, not the newest page.
          send({ type: 'snapshot', reason: 'resume', harness, entries: withSaid(since, feed, said()), floor: feed.floor, head: feed.head, hasOlder: true });
          generation = feed.generation;
          head = feed.head;
          if (feed instanceof DocumentFeed) [revision, low] = [feed.revision, since[0]?.seq ?? resume!.after];
          shown = true;
        } else if (feed.generation !== generation || (feed instanceof DocumentFeed && feed.revision > revision && feed.changedSince(revision).some((e) => e.seq < low))) {
          const page = feed.page(Infinity, SNAPSHOT);
          const reason = !shown ? 'initial' : generation === -1 ? 'rotated' : 'truncated';
          send({ type: 'snapshot', reason, harness, entries: withSaid(page.entries, feed, said()), floor: feed.floor, head: feed.head, hasOlder: page.hasOlder });
          generation = feed.generation;
          head = feed.head;
          if (feed instanceof DocumentFeed) [revision, low] = [feed.revision, page.hasOlder ? page.entries[0].seq : 0];
          shown = true;
        } else if (feed instanceof DocumentFeed) {
          // What was added or rewritten since: a re-sent seq replaces the viewer's copy.
          if (feed.revision > revision) {
            const entries = withSaid(feed.changedSince(revision), feed, said());
            revision = feed.revision;
            head = feed.head;
            if (entries.length) send({ type: 'append', entries, head });
          }
        } else if (feed.head > head) {
          const entries = withSaid(feed.after(head), feed, said());
          head = feed.head;
          if (entries.length) send({ type: 'append', entries, head });
        }
      }
    } catch (err) {
      console.warn(`feed: ${(err as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

export async function feedPage(resolve: Resolve, before: number, limit: number, said: Said[] = []): Promise<FeedPage | null> {
  const open = await openFeed(resolve, false);
  if ('reason' in open) return null;
  await open.feed.update();
  const page = open.feed.page(before, limit);
  return { ...page, entries: withSaid(page.entries, open.feed, said) };
}

/** The GUI's rail of your messages needs all of them, not just the pages loaded so far. */
export async function feedPrompts(resolve: Resolve): Promise<FeedPrompt[] | null> {
  const open = await openFeed(resolve, false);
  if ('reason' in open) return null;
  await open.feed.update();
  // The same test the GUI's projection uses for a user block: a user entry with more than notices and tool results,
  // and yours (not one ah typed from another session, `from`).
  return open.feed.entries
    .filter((e) => e.role === 'user' && !e.from && e.parts.some((p) => p.type !== 'notice' && p.type !== 'tool_result'))
    .map((e) => ({
      seq: e.seq,
      at: e.at,
      text: e.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n').slice(0, 300),
    }));
}
