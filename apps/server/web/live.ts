// Every event stream this page listens to (this host's state, linked machines', each open
// conversation) over one WebSocket, which isn't under the six connections a browser keeps to an
// address over HTTP/1.1 (server/live.ts). A host from before it, or a browser that won't open one
// there, gets an EventSource for each stream, as pages always used, and the limit with them.
import { MuxClient, type Dial } from './mux.ts';
import { otherTabs } from './otherTabs.ts';

/** Refused this often by a host that answers: something between won't carry it. */
const MISSES = 3;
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

/** One has opened from this page: nothing between refuses to carry it, and a failure is the connection's. */
let worked = false;
/** The one that's up. */
let up: WebSocket | null = null;
let misses = 0;
let overHttp = false;
const open = new Set<Stream>();

function fallBack() {
  if (overHttp) return;
  overHttp = true;
  for (const s of [...open]) s.start();
}

/** It didn't open. An older host says so (it may have been put back to one since); one that's away says nothing, and is tried again. */
async function missed() {
  try {
    const res = await fetch('/api/hello', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!res.ok) return;
    const { features } = await res.json();
    if (up) return;
    if (!features?.live || (!worked && ++misses >= MISSES)) fallBack();
  } catch {}
}

const dial: Dial = (heard) => {
  let ws: WebSocket;
  let opened = false;
  try {
    ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws/live`);
  } catch {
    // Not allowed here at all.
    queueMicrotask(() => (heard.down(false), fallBack()));
    return { send: () => {}, close: () => {} };
  }
  ws.onopen = () => {
    worked = opened = true;
    up = ws;
    heard.up();
  };
  ws.onmessage = (e) => heard.text(e.data as string);
  ws.onclose = (e) => {
    // One given up for dead may say so long after the next is up.
    if (up === ws) up = null;
    heard.down(e.code === SIGNED_OUT);
    if (!opened) void missed();
  };
  return { send: (s) => ws.readyState === WebSocket.OPEN && ws.send(s), close: () => ws.close() };
};
const client = new MuxClient(dial);

class Stream extends EventTarget implements HostStream {
  onerror: ((e?: Event) => void) | null = null;
  private inner: HostStream | null = null;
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
    this.inner?.close();
    const inner = (this.inner = overHttp || client.full ? counted(this.path()) : (client.open(this.path) as HostStream));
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
    this.inner?.close();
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
  // Awake again, or back online: at once, not when the pause between two tries is over.
  const wake = () => document.visibilityState === 'visible' && client.wake();
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
}
