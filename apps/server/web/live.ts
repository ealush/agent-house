// Every event stream this page listens to (this host's state, linked machines', each open
// conversation) over one WebSocket, which isn't under the six connections a browser keeps to an
// address over HTTP/1.1 (server/live.ts). A host from before it, or a browser that won't open one
// there, gets an EventSource for each stream, as pages always used, and the limit with them. So does a
// page whose network carries everything but this, however well it went before, until it does again.
import { MuxClient, type Dial } from './mux.ts';
import { otherTabs } from './otherTabs.ts';

/** Refused this often in a row, or without a first word for this long, by a host that answers all else: something between won't carry it. */
const MISSES = 3;
const WORDLESS_MS = 10_000;
/** Over event streams, the connection is tried again this often; and at once when the network changes, or you come back to the tab. */
const AGAIN_MS = 5 * 60_000;
const SIGNED_OUT = 4401;
const CLOSED = 2;

/** What a reader of a stream uses: an EventSource's own ways, whichever carries it. */
export type HostStream = {
  readonly readyState: number;
  onerror: ((e?: Event) => void) | null;
  addEventListener: (name: string, fn: (e: Event) => void) => void;
  removeEventListener: (name: string, fn: (e: Event) => void) => void;
  close: () => void;
};

/** The one that's up, and has said something: a connection opened by something between that then carries nothing is none. */
let up: WebSocket | null = null;
/** Since the last word: how often it was refused, and from when it's been tried. */
let misses = 0;
let tryingSince = 0;
let overHttp = false;
const open = new Set<Stream>();

const inARow = () => void (misses = tryingSince = 0);

function fallBack() {
  if (overHttp) return;
  overHttp = true;
  for (const s of [...open]) s.start();
}

/** How long a plain request is waited for before the connection is tried without its answer. */
const ANSWER_MS = 2000;

/** Whether the host is there and has this at all: null when it's away. Undefined when nothing came in time, which says
 *  nothing of the host: such a request may still wait for one of the browser's few connections, all of them taken. */
async function carries(ms = 5000): Promise<boolean | null | undefined> {
  const signal = AbortSignal.timeout(ms);
  try {
    const res = await fetch('/api/hello', { cache: 'no-store', signal });
    return res.ok ? !!(await res.json()).features?.live : null;
  } catch {
    return signal.aborted ? undefined : null;
  }
}

/** It ended without a word. An older host says so (it may have been put back to one since); one that's away says nothing, and is tried again. */
async function missed() {
  // While event streams carry it all, a try that fails changes nothing.
  if (overHttp || !open.size) return;
  const wordless = tryingSince && Date.now() - tryingSince;
  const live = await carries();
  if (up || overHttp) return;
  if (live === null || live === undefined) return inARow();
  if (!live || ++misses >= MISSES || wordless >= WORDLESS_MS) fallBack();
}

let next: ReturnType<typeof setTimeout> | undefined;
let trying = false;
/** While anything goes as an event stream: in a while, whether the connection goes again. */
function again() {
  clearTimeout(next);
  next = setTimeout(() => {
    next = undefined;
    void tryAgain();
  }, AGAIN_MS);
}
async function tryAgain() {
  if (trying || !left()) return;
  again();
  trying = true;
  const live = await carries(ANSWER_MS);
  trying = false;
  if (live || live === undefined) for (const s of open) s.tryLive();
}
/** Whether any stream goes as an event stream now. */
const left = () => [...open].some((s) => s.http);

const dial: Dial = (heard) => {
  let ws: WebSocket;
  let spoke = false;
  let ended = false;
  tryingSince ||= Date.now();
  /** Ended, or given up for dead: that may be long before the browser says it closed. */
  const over = () => {
    if (!spoke && !ended) void missed();
    ended = true;
  };
  try {
    ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws/live`);
  } catch {
    // Not allowed here at all.
    queueMicrotask(() => (heard.down(false), fallBack()));
    return { send: () => {}, close: () => {} };
  }
  ws.onopen = () => heard.up();
  ws.onmessage = (e) => {
    if (!spoke && !ended) {
      spoke = true;
      up = ws;
      inARow();
    }
    heard.text(e.data as string);
  };
  ws.onclose = (e) => {
    // One given up for dead may say so long after the next is up.
    if (up === ws) up = null;
    if (e.code === SIGNED_OUT) ended = true;
    heard.down(e.code === SIGNED_OUT);
    over();
  };
  const close = () => {
    if (up === ws) up = null;
    over();
    ws.close();
  };
  return { send: (s) => ws.readyState === WebSocket.OPEN && ws.send(s), close };
};
// Away, it's asked by plain requests only. An older host answers those, and the dial then says it hasn't this.
const client = new MuxClient(dial, undefined, async () => (await carries(ANSWER_MS)) !== null);

class Stream extends EventTarget implements HostStream {
  onerror: ((e?: Event) => void) | null = null;
  private inner: HostStream | null = null;
  /** The same over the connection, while that's tried again: this one goes on until it says something. */
  private trial: HostStream | null = null;
  /** It goes as an event stream now. */
  http = false;
  private names = new Set<string>();
  private path: () => string;

  constructor(path: () => string) {
    super();
    this.path = path;
    open.add(this);
    this.start();
  }

  get readyState() {
    return this.inner?.readyState ?? CLOSED;
  }

  /** Over what this page uses now; again when that changes. One the connection has no place for goes by itself. */
  start() {
    this.trial?.close();
    this.trial = null;
    this.inner?.close();
    this.http = overHttp || client.full;
    if (overHttp && !next) again();
    this.take(this.http ? counted(this.path()) : (client.open(this.path) as HostStream));
  }

  /** The connection may go again: this stream moves to it with the first thing it says there, so nothing is missed meanwhile. */
  tryLive() {
    if (!this.http || this.trial || client.full) return;
    const trial = (this.trial = client.open(this.path) as HostStream);
    trial.onerror = () => {
      if (this.trial !== trial) return;
      this.trial = null;
      trial.close();
    };
    trial.addEventListener('open', () => {
      if (this.trial !== trial) return;
      this.trial = null;
      this.http = false;
      const was = this.inner;
      this.take(trial);
      // One that was down hears that it's up; the rest never notice.
      if (was?.readyState !== 1) this.dispatchEvent(new Event('open'));
      was?.close();
      if (!overHttp) return;
      overHttp = false;
      // One opened since the others were tried.
      for (const s of open) s.tryLive();
    });
  }

  private take(inner: HostStream) {
    this.inner = inner;
    for (const name of this.names) this.pass(inner, name);
    inner.onerror = () => {
      if (this.inner !== inner) return;
      if (inner.readyState === CLOSED) open.delete(this);
      this.onerror?.();
    };
  }

  override addEventListener(name: string, fn: ((e: Event) => void) | null) {
    super.addEventListener(name, fn);
    if (this.names.has(name)) return;
    this.names.add(name);
    if (this.inner) this.pass(this.inner, name);
  }

  private pass(inner: HostStream, name: string) {
    inner.addEventListener(name, (e) => this.inner === inner && this.dispatchEvent(name === 'open' ? new Event('open') : new MessageEvent(name, { data: (e as MessageEvent).data })));
  }

  close() {
    open.delete(this);
    this.trial?.close();
    this.trial = null;
    this.inner?.close();
    // Nobody listens: nothing is tried for them either.
    if (left()) return;
    clearTimeout(next);
    next = undefined;
  }
}

/** An EventSource, which takes a connection of the few there are for as long as it's open or waits for one. */
function counted(url: string): HostStream {
  const es = new EventSource(url);
  const letGo = otherTabs.hold(es);
  const close = es.close.bind(es);
  es.close = () => {
    close();
    letGo();
  };
  // Refused: the browser has closed it itself.
  es.addEventListener('error', () => es.readyState === CLOSED && letGo());
  return es as HostStream;
}

/** A stream of the host's at `path`; given a function, a reconnect asks it again, for where the reader is by then. */
export const openStream = (path: string | (() => string)): HostStream => new Stream(typeof path === 'string' ? () => path : path);

/** The host answered a request of this page's: it's there, so the connection needn't wait to be tried again. */
export const hostAnswered = () => client.answered();

if (typeof document !== 'undefined') {
  // Awake again, or on another network: at once, not when the pause between two tries is over. What went before says nothing about this one.
  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    void tryAgain();
    if (overHttp) return;
    inARow();
    client.wake();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  (navigator as { connection?: EventTarget }).connection?.addEventListener?.('change', wake);
}
