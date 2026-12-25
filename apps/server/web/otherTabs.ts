// Is the host away, or has this browser no connection left? Over plain http a browser keeps six
// connections to one address, all its tabs and panes together, and a request past them waits
// without a word: from inside the page that looks the same as a host that's gone. The tabs know
// together: each counts the streams it holds, and says so, and whether it hears from the host,
// when another asks. Tab to tab, which takes no connection at all.

/** What browsers keep to one address over HTTP/1.1 (Chromium, Firefox and Safari alike). */
export const CONNECTIONS = 6;
/** A host pings each stream every 15 s (server/http.ts): heard longer ago than this is no longer known. */
export const FRESH_MS = 20_000;
/** Other tabs answer in a few ms; one that's asleep not at all. */
const ANSWER_MS = 600;
/** Full for this long before it's said: going from one session to the next holds both streams a moment. */
export const FULL_MS = 3000;

type Word = { type: 'ask'; id: string } | { type: 'answer'; id: string; heard: boolean; holds: number } | { type: 'changed' };
export type Others = { heard: boolean; holds: number };
/** Every connection taken: by this tab's own panes and machines alone, or with other tabs. */
export type Full = 'here' | 'tabs' | null;

export class TabTalk {
  private channel: BroadcastChannel | null;
  private now: () => number;
  private at = 0;
  private held = new Set<object>();
  private asked = new Map<string, (o: Others) => void>();
  /** Some tab opened or closed a stream, this one or another. */
  onchange: (() => void) | null = null;

  constructor(channel: BroadcastChannel | null, now: () => number = Date.now) {
    this.channel = channel;
    this.now = now;
    channel?.addEventListener('message', (e) => {
      const word = (e as MessageEvent).data as Word;
      if (word?.type === 'answer') this.asked.get(word.id)?.(word);
      else if (word?.type === 'ask') this.say({ type: 'answer', id: word.id, heard: !!this.at && this.now() - this.at <= FRESH_MS, holds: this.held.size });
      else if (word?.type === 'changed') this.onchange?.();
    });
  }

  private say(word: Word) {
    this.channel?.postMessage(word);
  }

  /** This tab's stream just said something. */
  heard() {
    this.at = this.now();
  }

  /** This tab's stream dropped. */
  lost() {
    this.at = 0;
  }

  get holds() {
    return this.held.size;
  }

  /** `stream` has a connection, or waits for one, until the returned function is called. */
  hold(stream: object): () => void {
    this.held.add(stream);
    this.changed();
    return () => {
      if (this.held.delete(stream)) this.changed();
    };
  }

  private changed() {
    this.say({ type: 'changed' });
    this.onchange?.();
  }

  /** What the other tabs hear and hold, together. `until`: enough is known, no need to wait for the rest. */
  others(ms = ANSWER_MS, until: (o: Others) => boolean = () => false): Promise<Others> {
    const all: Others = { heard: false, holds: 0 };
    if (!this.channel) return Promise.resolve(all);
    const id = `${Math.random()}`;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(late);
        this.asked.delete(id);
        resolve(all);
      };
      const late = setTimeout(done, ms);
      this.asked.set(id, (o) => {
        all.heard ||= o.heard;
        all.holds += o.holds;
        if (until(all)) done();
      });
      this.say({ type: 'ask', id });
    });
  }

  /** Whether another tab of this browser hears from the host; no answer in time is a no. */
  async hostHeard(ms?: number): Promise<boolean> {
    return (await this.others(ms, (o) => o.heard)).heard;
  }

  async full(ms?: number): Promise<Full> {
    const own = this.held.size;
    if (own >= CONNECTIONS) return 'here';
    // Only a tab that holds some can do something about it; one with none is waiting (outOfConnections).
    if (!own) return null;
    return own + (await this.others(ms, (o) => own + o.holds >= CONNECTIONS)).holds >= CONNECTIONS ? 'tabs' : null;
  }

  close() {
    this.channel?.close();
  }
}

/** This page's own, to the other tabs of this address. */
export const otherTabs = new TabTalk(typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('ah-tabs') : null);

/** An event stream from the host, counted for as long as it has a connection or waits for one. */
export function openStream(url: string): EventSource {
  const es = new EventSource(url);
  const letGo = otherTabs.hold(es);
  const close = es.close.bind(es);
  es.close = () => {
    close();
    letGo();
  };
  // Refused: the browser has closed it itself.
  es.addEventListener('error', () => es.readyState === EventSource.CLOSED && letGo());
  return es;
}

/** How this page's requests travel: over HTTP/2 or 3 all of them share one connection. Null until one has said. */
function shares(): boolean | null {
  const asked = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')] as PerformanceResourceTiming[];
  if (asked.some((e) => /^h[23]/.test(e.nextHopProtocol))) return true;
  return asked.some((e) => /^http\/1/.test(e.nextHopProtocol)) ? false : null;
}

/**
 * Asked when this tab has waited too long for the host: is it the browser, with every connection
 * taken by its other tabs?
 */
export async function outOfConnections(): Promise<boolean> {
  return !shares() && (await otherTabs.hostHeard());
}

/** Tells `fn` when no connection is left for a request, and when one is again. */
export function watchFull(fn: (full: Full) => void): () => void {
  let said: Full = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let round = 0;
  const look = async () => {
    const mine = ++round;
    clearTimeout(timer);
    const full = shares() === false ? await otherTabs.full() : null;
    if (stopped || mine !== round) return;
    if (!full) return say(null);
    if (said) say(full);
    // Still so in a moment, it's said; and looked at again for as long as it is, since a tab that crashed never says it let go.
    timer = setTimeout(async () => {
      const still = await otherTabs.full();
      if (stopped || mine !== round) return;
      say(still);
      if (still) void look();
    }, FULL_MS);
  };
  const say = (full: Full) => {
    if (full !== said) fn((said = full));
  };
  otherTabs.onchange = () => void look();
  void look();
  return () => {
    stopped = true;
    clearTimeout(timer);
    otherTabs.onchange = null;
  };
}
