import { watchStream } from '../streamWatch.ts';
import { openStream, type HostStream } from '../live.ts';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { FeedMessage } from '../../server/feed/schema.ts';
import type { HostApi } from '../api.ts';
import { initialFeed, reduce, type Action, type FeedState } from './reducer.ts';
import { CACHE_PAGE, dropCached, loadCached, saveCached } from './feedCache.ts';

/**
 * Live typed events for one session. One stream carries the snapshot and every
 * append, so there is no subscribe/page race; older pages are fetched on demand.
 *
 * The state lives here, not in the component: splitting, moving a pane, or
 * sending a session to another workspace remounts the GUI, and it should come
 * back with the conversation already on screen and its stream still open.
 * A stream nobody shows is closed after LINGER_MS, long enough to bridge a
 * remount and no longer: over HTTP/1.1 a browser has six connections per host,
 * and streams left open for sessions you walked past would take all of them,
 * stalling every other request. Their entries are kept (the newest KEEP
 * sessions), so coming back paints at once while a snapshot catches up.
 * A reload starts from this browser's encrypted copy (feedCache.ts) the same way.
 */
const LINGER_MS = 2000;
const KEEP = 16;

/** Earlier messages: not asked for, a request out, or the last one failed. */
export type Older = 'idle' | 'loading' | 'failed';
/** Who asks for them: you, by coming to the top or by the button; a jump to a message further back; the connection, back while you wait at the top. */
export type OlderBy = 'scroll' | 'press' | 'jump' | 'back';
/** After a failure the page doesn't ask by itself for this long, twice as long after each one more. */
const OLDER_PAUSE_MS = 2000;
const OLDER_PAUSE_MOST_MS = 60_000;
/** An answer this late isn't coming: a connection can die without a word. */
const OLDER_GIVE_UP_MS = 60_000;
/** Pure: how long the page waits after its `failures`th in a row. */
export const olderPause = (failures: number) => Math.min(OLDER_PAUSE_MOST_MS, OLDER_PAUSE_MS * 2 ** (failures - 1));

type Feed = {
  url: string;
  /** The cache's key: the stream without its query, which names this page
   *  (`client` is new on every load), so a reload finds what the last one saved. */
  cacheKey: string;
  client: HostApi;
  ref: string;
  state: FeedState;
  older: Older;
  /** The request for earlier messages that's out: at most one. */
  asking: AbortController | null;
  olderFailures: number;
  /** The page asks by itself no sooner than this (performance.now). */
  olderFrom: number;
  /** What useSyncExternalStore reads: replaced on every change. */
  view: { state: FeedState; older: Older; olderFrom: number };
  listeners: Set<() => void>;
  users: number;
  es: HostStream | null;
  retry: ReturnType<typeof setTimeout> | null;
  linger: ReturnType<typeof setTimeout> | null;
  /** Its stream was closed after nobody showed it: only these are evicted. */
  closed: boolean;
  /** Settles once this browser's copy is in (or known absent). */
  cached: Promise<unknown>;
};

// Insertion order is recency: a feed is moved to the end whenever it is shown.
const feeds = new Map<string, Feed>();

function changed(f: Feed) {
  f.view = { state: f.state, older: f.older, olderFrom: f.olderFrom };
  for (const fn of f.listeners) fn();
}

function dispatch(f: Feed, a: Action) {
  // The connection is back: what was asked over the old one isn't coming, and what failed may be asked again.
  if (a.type === 'snapshot' && f.state.status !== 'live') {
    f.asking?.abort();
    f.asking = null;
    f.older = 'idle';
    f.olderFrom = 0;
  }
  const next = reduce(f.state, a);
  if (next === f.state) return;
  f.state = next;
  changed(f);
  if (a.type === 'snapshot' || a.type === 'append') {
    saveCached(f.cacheKey, { harness: next.harness, entries: next.entries.slice(-CACHE_PAGE), hasOlder: next.hasOlder || next.entries.length > CACHE_PAGE });
  } else if (a.type === 'unavailable') {
    dropCached(f.cacheKey);
  }
}

async function askOlder(f: Feed, oldest: number) {
  const asking = (f.asking = new AbortController());
  const { epoch } = f.state;
  f.older = 'loading';
  changed(f);
  const late = setTimeout(() => asking.abort(), OLDER_GIVE_UP_MS);
  try {
    const page = await f.client.feedPage(f.ref, oldest, undefined, asking.signal);
    if (f.asking !== asking) return;
    f.asking = null;
    f.older = 'idle';
    f.olderFailures = f.olderFrom = 0;
    // Only in front of what it was asked for: a conversation begun again meanwhile has another start.
    if (f.state.epoch === epoch && f.state.entries[0]?.seq === oldest) dispatch(f, { type: 'older', ...page });
    if (f.view.older !== 'idle') changed(f);
  } catch {
    if (f.asking !== asking) return;
    f.asking = null;
    f.older = 'failed';
    f.olderFrom = performance.now() + olderPause(++f.olderFailures);
    changed(f);
  } finally {
    clearTimeout(late);
  }
}

function open(f: Feed) {
  if (f.retry) clearTimeout(f.retry);
  f.retry = null;
  f.es?.close();
  // Holding the conversation already (kept from a moment ago, or this browser's
  // copy): ask only for what came after it, not the newest page again.
  const url = () => {
    const last = f.state.entries.at(-1);
    return last && f.state.harness ? `${f.url}&after=${last.seq}&id=${encodeURIComponent(last.id)}&harness=${encodeURIComponent(f.state.harness)}` : f.url;
  };
  const es = (f.es = openStream(url));
  for (const type of ['snapshot', 'append', 'unavailable'] as const) {
    es.addEventListener(type, (e) => dispatch(f, JSON.parse((e as MessageEvent).data) as FeedMessage));
  }
  watchStream(es, ['snapshot', 'append', 'unavailable'], () => {
    if (f.es === es) open(f);
  });
  es.onerror = () => {
    dispatch(f, { type: 'disconnected' });
    // EventSource retries by itself unless the server refused outright.
    if (es.readyState === EventSource.CLOSED && f.es === es) f.retry = setTimeout(() => open(f), 3000);
  };
}

function close(f: Feed) {
  if (f.retry) clearTimeout(f.retry);
  f.retry = null;
  f.es?.close();
  f.es = null;
  f.closed = true;
  // The next stream starts with a snapshot; until then this copy is what we have.
  dispatch(f, { type: 'disconnected' });
  for (const [url, old] of feeds) {
    if (feeds.size <= KEEP) break;
    if (old.closed && old.users === 0) feeds.delete(url);
  }
}

function create(client: HostApi, ref: string): Feed {
  const view = { state: initialFeed, older: 'idle' as const, olderFrom: 0 };
  const url = client.feedUrl(ref);
  const f: Feed = { url, cacheKey: url.split('?')[0], client, ref, state: initialFeed, older: 'idle', asking: null, olderFailures: 0, olderFrom: 0, view, listeners: new Set(), users: 0, es: null, retry: null, linger: null, closed: false, cached: Promise.resolve() };
  feeds.set(f.url, f);
  f.cached = loadCached(f.cacheKey)
    .then((cached) => cached && dispatch(f, { type: 'cached', ...cached }))
    .catch(() => {});
  return f;
}

function acquire(f: Feed, client: HostApi) {
  // Most recently shown last; re-inserted in case it was dropped since render.
  feeds.delete(f.url);
  feeds.set(f.url, f);
  f.client = client;
  f.closed = false;
  if (f.linger) clearTimeout(f.linger);
  f.linger = null;
  f.users++;
  if (f.es) return;
  // After a reload, the stream can resume from this browser's copy instead of sending the
  // newest page again (hundreds of KB): give the copy a moment to load, not longer.
  void Promise.race([f.cached, new Promise((r) => setTimeout(r, 300))]).then(() => {
    if (f.users > 0 && !f.es) open(f);
  });
}

function release(f: Feed) {
  f.users--;
  if (f.users > 0) return;
  f.linger = setTimeout(() => {
    f.linger = null;
    if (f.users === 0) close(f);
  }, LINGER_MS);
}

// iOS drops background connections; reopen as soon as we're visible again.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    for (const f of feeds.values()) {
      if (f.users > 0 && (!f.es || f.es.readyState === EventSource.CLOSED)) open(f);
    }
  });
}

export function useFeed(client: HostApi, ref: string) {
  // Looked up during render, so a remount paints the kept state on its first frame.
  const feed = feeds.get(client.feedUrl(ref)) ?? create(client, ref);
  useEffect(() => {
    acquire(feed, client);
    return () => release(feed);
  }, [feed, client]);
  const subscribe = useCallback(
    (fn: () => void) => {
      feed.listeners.add(fn);
      return () => feed.listeners.delete(fn);
    },
    [feed],
  );
  const { state, older, olderFrom } = useSyncExternalStore(subscribe, () => feed.view);

  /** One request at a time. By itself the page asks only while connected, and after a failure not before its pause is over. True: one went out. */
  const loadOlder = useCallback((by: OlderBy): boolean => {
    const f = feed;
    const oldest = f.state.entries[0]?.seq;
    if (f.asking || oldest === undefined || !f.state.hasOlder) return false;
    if (by !== 'press' && f.state.status !== 'live') return false;
    if ((by === 'scroll' || by === 'jump') && performance.now() < f.olderFrom) return false;
    void askOlder(f, oldest);
    return true;
  }, [feed]);

  return { state, loadOlder, older, olderFrom };
}
