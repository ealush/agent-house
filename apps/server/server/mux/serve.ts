// The host's end of many event streams over one connection (frames.ts). It knows neither what
// carries it nor what a stream says: `line` sends text, `open` starts what a path names. Whether
// the caller may read that path is `open`'s to decide, by the same checks as over HTTP.
import { BUSY, MAX_STREAMS, cut, frame, readAsk } from './frames.ts';

export type Line = {
  /** `sent` once it has left for the other end, which is what lets the next go. */
  send: (text: string, sent: () => void) => void;
  close: (why: string) => void;
};

/** Where one stream's events go. `end(404)`: refused, and not to be asked again; without a status it just ended. */
export type Sink = { event: (name: string, data: string) => void; end: (status?: number) => void };
export type Open = (path: string, sink: Sink) => () => void;

/** Said and not yet taken by the other end, connection-wide: more waits here, where streams take turns. */
const AHEAD = 128 * 1024;
/** Waiting on one stream: past this it's ended (the page asks again, and gets what it missed), the others go on. */
const UNREAD_MAX = 8 * 1024 * 1024;

type Stream = { waiting: string[]; at: number; unread: number; stop: () => void; ended: string | null };

export class MuxServer {
  private streams = new Map<number, Stream>();
  /** Those with something to say, the next to speak first. */
  private turns: number[] = [];
  private ahead = 0;
  /** Refused, and the other end hasn't taken that yet. */
  private refusals = 0;
  private over = false;
  private line: Line;
  private start: Open;
  private limits: { ahead: number; unread: number; piece?: number };

  constructor(line: Line, start: Open, limits: { ahead?: number; unread?: number; piece?: number } = {}) {
    this.line = line;
    this.start = start;
    this.limits = { ahead: AHEAD, unread: UNREAD_MAX, ...limits };
  }

  get size() {
    return this.streams.size;
  }

  /** A message from the page. Anything but an ask ends the connection. */
  hear(text: string) {
    if (this.over) return;
    const ask = readAsk(text);
    if (!ask) return this.fail('not understood');
    if ('close' in ask) return this.drop(ask.close);
    if (this.streams.has(ask.open)) return this.fail('that stream is open');
    if (this.streams.size >= MAX_STREAMS) return this.refuse(ask.open);
    this.open(ask.open, ask.path);
  }

  /** Says the connection is alive, between streams' own words. */
  ping(every: number) {
    if (!this.over) this.say(frame(0, '.', `ping\n${JSON.stringify({ every })}`));
  }

  /** The connection is gone: every stream stops. */
  closed() {
    if (this.over) return;
    this.over = true;
    for (const s of this.streams.values()) s.stop();
    this.streams.clear();
    this.turns = [];
  }

  /** One stream too many ends by itself, the others go on; asking on without reading that ends them all. */
  private refuse(id: number) {
    if (++this.refusals > MAX_STREAMS) return this.fail('too many streams');
    this.say(frame(id, 'x', BUSY), () => this.refusals--);
  }

  private fail(why: string) {
    this.closed();
    this.line.close(why);
  }

  private open(id: number, path: string) {
    const s: Stream = { waiting: [], at: 0, unread: 0, stop: () => {}, ended: null };
    this.streams.set(id, s);
    // What stops it may only be known after it has already ended.
    let stopped = false;
    let stop: (() => void) | null = null;
    s.stop = () => {
      if (stopped) return;
      stopped = true;
      stop?.();
    };
    const sink: Sink = {
      event: (name, data) => {
        if (stopped || s.ended !== null) return;
        const text = `${name}\n${data}`;
        if (s.unread && s.unread + text.length > this.limits.unread) return this.end(id, s, '', true);
        s.waiting.push(text);
        s.unread += text.length;
        this.ready(id);
      },
      end: (status) => !stopped && s.ended === null && this.end(id, s, status ? String(status) : ''),
    };
    try {
      stop = this.start(path, sink);
    } catch {
      sink.end(500);
    }
    if (stopped) stop?.();
  }

  /** After what it still has to say, or `now`: without it. */
  private end(id: number, s: Stream, status: string, now = false) {
    s.ended = status;
    s.stop();
    if (now) [s.waiting, s.at, s.unread] = [[], 0, 0];
    this.ready(id);
  }

  /** The page no longer wants it. */
  private drop(id: number) {
    const s = this.streams.get(id);
    if (!s) return;
    this.streams.delete(id);
    this.turns = this.turns.filter((t) => t !== id);
    s.stop();
  }

  private ready(id: number) {
    if (this.over || !this.streams.has(id)) return;
    if (!this.turns.includes(id)) this.turns.push(id);
    this.pump();
  }

  /** One piece from each stream in turn, while the other end keeps up. */
  private pump() {
    while (!this.over && this.ahead < this.limits.ahead && this.turns.length) {
      const id = this.turns.shift()!;
      const s = this.streams.get(id)!;
      const text = s.waiting[0];
      if (text === undefined) {
        this.streams.delete(id);
        this.say(frame(id, 'x', s.ended ?? ''));
        continue;
      }
      const to = cut(text, s.at, this.limits.piece);
      const last = to === text.length;
      const piece = text.slice(s.at, to);
      s.unread -= piece.length;
      s.at = last ? 0 : to;
      if (last) s.waiting.shift();
      if (s.waiting.length || s.ended !== null) this.turns.push(id);
      this.say(frame(id, last ? '.' : '+', piece));
    }
  }

  private say(text: string, taken?: () => void) {
    this.ahead += text.length;
    let once = false;
    this.line.send(text, () => {
      if (once) return;
      once = true;
      this.ahead -= text.length;
      taken?.();
      this.pump();
    });
  }
}
