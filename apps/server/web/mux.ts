// The page's end of many event streams over one connection (server/mux/frames.ts). Each stream
// is used as an EventSource is: it says `error` when the connection drops and comes back by
// itself, asking then for what it missed (`path` is read anew each time). It knows nothing of
// what carries it (`dial`).
import { BUSY, MAX_STREAMS, readFrame } from '../server/mux/frames.ts';

/** One connection being made: `up`, then `text` for each message, `down` once, however it ends. `refused`: don't try again. */
export type Heard = { up: () => void; text: (s: string) => void; down: (refused: boolean) => void };
export type Dial = (heard: Heard) => { send: (s: string) => void; close: () => void };

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;
const RETRY_MS = 1000;
/** The longest pause between two tries, about a browser's own for an event stream: a host that's back is seen soon. */
const RETRY_MOST_MS = 3000;
/** A connection that isn't up after this long, or is and has said nothing yet (the host's first word is a ping, at once), is given up. */
const GIVE_UP_MS = 10_000;
/** The same once the device wakes: whoever looks at it has waited for this one long enough. */
const WAKE_MS = 3000;

/** What subscribe() and useFeed() use of an EventSource, and no more. */
export class MuxSource extends EventTarget {
  readyState = CONNECTING;
  onerror: (() => void) | null = null;
  path: string | (() => string);
  private leave: (s: MuxSource) => void;

  constructor(path: string | (() => string), leave: (s: MuxSource) => void) {
    super();
    this.path = path;
    this.leave = leave;
  }

  close() {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.leave(this);
  }

  /** From the connection. */
  hear(name: string, data: string) {
    if (this.readyState === CLOSED) return;
    if (this.readyState === CONNECTING) {
      this.readyState = OPEN;
      this.dispatchEvent(new Event('open'));
    }
    this.dispatchEvent(new MessageEvent(name, { data }));
  }

  fail(forGood: boolean) {
    if (this.readyState === CLOSED) return;
    this.readyState = forGood ? CLOSED : CONNECTING;
    this.onerror?.();
  }
}

export class MuxClient {
  private dial: Dial;
  private line: ReturnType<Dial> | null = null;
  private isUp = false;
  private next = 1;
  private sources = new Map<MuxSource, { id: number; parts: string[]; again?: ReturnType<typeof setTimeout> }>();
  private byId = new Map<number, MuxSource>();
  private failures = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** When the next try is, and when the last was. */
  private retryAt = 0;
  private dialledAt = 0;
  private watch: ReturnType<typeof setInterval> | undefined;
  /** Takes the connection now up for dead. */
  private lose: (() => void) | null = null;
  /** When it was last heard from; not up yet: when it was dialled. */
  private heardAt = 0;
  private every = 0;
  private retryMs: number;
  /** Whether the host is there, asked before it's dialled again; and the one such question that counts. */
  private there: () => Promise<boolean>;
  private asking: object | null = null;

  /**
   * `there`: a plain request the host answers. Dialled while it's away, a browser counts each try against it, for all
   * its tabs together, and holds the next ones back (Firefox: 6 s after eight), long after it's there again.
   */
  constructor(dial: Dial, retryMs = RETRY_MS, there: () => Promise<boolean> = async () => true) {
    this.dial = dial;
    this.retryMs = retryMs;
    this.there = there;
  }

  /** Every place of a connection is taken: one more would wait for one of them. */
  get full() {
    return this.sources.size >= MAX_STREAMS;
  }

  open(path: string | (() => string)): MuxSource {
    const s = new MuxSource(path, (s) => this.left(s));
    this.sources.set(s, { id: 0, parts: [] });
    if (this.isUp) this.ask(s);
    // Somebody wants it now: not when the pause after a failure is over.
    else if (!this.line) this.connect();
    return s;
  }

  /** The device woke, or is back online: now, not when the pause is over. */
  wake() {
    if (!this.sources.size) return;
    // Quiet past its next ping: it died in the sleep, and saying so would take the watch longer.
    // Or it hangs half made, dialled when there was no network.
    if (this.line && Date.now() - this.heardAt > (this.every ? this.every * 1.3 : WAKE_MS)) this.lose?.();
    if (!this.line) this.connect();
  }

  /**
   * The host answered something else just now, so it's there: no pause is sat out, and a dial that
   * hangs from before is given up. A host that answers and still refuses this is asked again after
   * a second, as after a first failure.
   */
  answered() {
    if (this.isUp || !this.sources.size) return;
    if (this.line && Date.now() - this.heardAt > WAKE_MS) this.lose?.();
    if (!this.retry && !this.asking) return;
    const pause = Math.max(0, this.dialledAt + this.retryMs - Date.now()) + (this.retryMs * Math.random()) / 4;
    if (this.asking || Date.now() + pause < this.retryAt) this.after(pause, true);
  }

  private connect() {
    clearTimeout(this.retry);
    this.retry = undefined;
    this.asking = null;
    let mine: ReturnType<Dial> | null = null;
    let over = false;
    const current = () => !over && (mine === null || this.line === mine);
    this.heardAt = this.dialledAt = Date.now();
    this.every = 0;
    const down = (refused: boolean) => {
      if (!current()) return;
      over = true;
      this.down(refused);
    };
    mine = this.dial({
      up: () => {
        if (!current()) return;
        this.isUp = true;
        this.heardAt = Date.now();
        for (const s of this.sources.keys()) this.ask(s);
      },
      text: (t) => current() && this.hear(t),
      down,
    });
    if (over) return mine.close();
    this.line = mine;
    this.lose = () => {
      down(false);
      mine!.close();
    };
    clearInterval(this.watch);
    // A connection can die without a word (a laptop that slept, a phone in a lift), while it's made
    // too: silent for longer than its pings allow, or before the first of them, it's dead.
    this.watch = setInterval(() => {
      if (Date.now() - this.heardAt >= (this.every ? this.every * 2.5 : GIVE_UP_MS)) this.lose?.();
    }, 1000);
  }

  private down(refused: boolean) {
    clearInterval(this.watch);
    this.line = null;
    this.isUp = false;
    this.byId.clear();
    const all = [...this.sources];
    for (const [s, x] of all) {
      clearTimeout(x.again);
      x.id = 0;
      if (refused) this.sources.delete(s);
    }
    if (!refused && this.sources.size) this.later();
    for (const [s] of all) s.fail(refused);
  }

  private later() {
    const pause = Math.min(RETRY_MOST_MS, this.retryMs * 2 ** this.failures++);
    // Not all of a browser's tabs in the same instant, when a host is back.
    this.after(pause * (0.75 + Math.random() / 2));
  }

  /** `sure`: it's known to be there. */
  private after(ms: number, sure = false) {
    clearTimeout(this.retry);
    this.asking = null;
    this.retryAt = Date.now() + ms;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (!this.sources.size) return;
      if (sure) this.connect();
      else void this.again();
    }, ms);
  }

  private async again() {
    const mine = (this.asking = {});
    const there = await this.there();
    // Dialled meanwhile, or nobody listens any more.
    if (this.asking !== mine) return;
    this.asking = null;
    if (there) this.connect();
    else this.later();
  }

  private ask(s: MuxSource) {
    const x = this.sources.get(s);
    if (!x) return;
    x.id = this.next++;
    // Half an event from before is none: it comes whole.
    x.parts = [];
    this.byId.set(x.id, s);
    this.line!.send(JSON.stringify({ open: x.id, path: typeof s.path === 'string' ? s.path : s.path() }));
  }

  private hear(text: string) {
    this.heardAt = Date.now();
    const f = readFrame(text);
    if (!f) return;
    if (f.id === 0) return this.ping(f.text);
    const s = this.byId.get(f.id);
    const x = s && this.sources.get(s);
    // One closed here a moment ago: what was already on its way.
    if (!s || !x) return;
    if (f.mark === 'x') {
      this.byId.delete(f.id);
      // One too many: it has a place when another is closed.
      const busy = f.text === BUSY;
      const refused = !!f.text && !busy;
      if (refused) this.sources.delete(s);
      else x.again = setTimeout(() => this.isUp && this.sources.has(s) && this.ask(s), busy ? RETRY_MOST_MS : this.retryMs);
      return s.fail(refused);
    }
    x.parts.push(f.text);
    if (f.mark === '+') return;
    const whole = x.parts.join('');
    x.parts = [];
    this.failures = 0;
    const nl = whole.indexOf('\n');
    s.hear(whole.slice(0, nl), whole.slice(nl + 1));
  }

  /** The connection's own. Each stream has its own too: a linked machine's can go silent on a connection that lives. */
  private ping(text: string) {
    try {
      this.every = Number(JSON.parse(text.slice(text.indexOf('\n') + 1)).every) || 0;
    } catch {}
  }

  private left(s: MuxSource) {
    const x = this.sources.get(s);
    if (!x) return;
    clearTimeout(x.again);
    this.sources.delete(s);
    if (this.byId.delete(x.id) && this.isUp) this.line!.send(JSON.stringify({ close: x.id }));
    if (this.sources.size) return;
    // Nobody listens to anything: no connection is kept for it.
    clearTimeout(this.retry);
    clearInterval(this.watch);
    this.retry = undefined;
    this.asking = null;
    const line = this.line;
    this.line = null;
    this.isUp = false;
    line?.close();
  }
}
