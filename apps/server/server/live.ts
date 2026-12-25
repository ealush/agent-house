// A page's event streams over one WebSocket (/ws/live, admission.ts), so that no number of tabs,
// panes and linked machines uses up the six connections a browser keeps to an address over
// HTTP/1.1. What each stream says, and who may read it, isn't decided here: every subscription is
// a GET that goes through the same admission and the same route as over HTTP (`answer`), with the
// connection's own sign-in, asked again each time.
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { WebSocket } from 'ws';
import { MAX_ASK } from './mux/frames.ts';
import { MuxServer, type Sink } from './mux/serve.ts';

/** The socket takes nothing longer from a page (ws closes it with 1009). */
export const LIVE_MAX_PAYLOAD = MAX_ASK * 4;
/** An event stream's routes, here or on a peer; nothing else is a subscription. */
const STREAMS = /^(?:\/h\/[\w.-]{1,64})?\/api\/(?:events|sessions\/[\w:.-]{1,80}\/feed\/stream)$/;
export const isStream = (path: string) => STREAMS.test(path);

/** What a subscription's request carries of the one that opened the socket, as it came: who asks, and through what. The gate reads it again. */
const KEPT = ['host', 'origin', 'cookie', 'authorization', 'tailscale-user-login', 'user-agent'];
/** One event no stream of ah's comes near (a transcript's snapshot is a few MB). */
const EVENT_MAX = 32 * 1024 * 1024;

/** The event stream's bytes as they're written, taken apart into its events. */
export class EventReader {
  private text = new StringDecoder('utf8');
  private rest = '';
  private to: (name: string, data: string) => void;

  constructor(to: (name: string, data: string) => void) {
    this.to = to;
  }

  /** False: an event longer than any of ours, given up on. */
  write(chunk: Buffer | string): boolean {
    // Only what's new can hold the end of an event: one of megabytes comes in many pieces.
    let from = Math.max(0, this.rest.length - 1);
    this.rest += typeof chunk === 'string' ? chunk : this.text.write(chunk);
    for (let end; (end = this.rest.indexOf('\n\n', from)) >= 0; from = 0) {
      const lines = this.rest.slice(0, end).split('\n');
      this.rest = this.rest.slice(end + 2);
      let name = 'message';
      const data: string[] = [];
      for (const l of lines) {
        if (l.startsWith('event: ')) name = l.slice(7);
        else if (l.startsWith('data: ')) data.push(l.slice(6));
      }
      if (data.length) this.to(name, data.join('\n'));
    }
    return this.rest.length <= EVENT_MAX;
  }
}

/** Where a route writes its answer when that goes to a subscription instead of an HTTP connection. */
class Answer extends Writable {
  statusCode = 200;
  headersSent = false;
  req: IncomingMessage;
  private sink: Sink;
  private events: EventReader;
  private headers = new Map<string, unknown>();

  constructor(req: IncomingMessage, sink: Sink) {
    super({ decodeStrings: false });
    this.req = req;
    this.sink = sink;
    this.events = new EventReader((name, data) => sink.event(name, data));
    this.on('error', () => {});
    // Cut off, or over: the page asks again, as it does when a stream over HTTP ends.
    this.on('close', () => sink.end(this.refused()));
  }

  /** Not an event stream: the status says why, and the page doesn't ask again. */
  private refused(): number | undefined {
    if (!this.headersSent) return undefined;
    return this.statusCode === 200 && String(this.headers.get('content-type')).startsWith('text/event-stream') ? undefined : this.statusCode === 200 ? 406 : this.statusCode;
  }

  setHeader(name: string, value: unknown) {
    this.headers.set(name.toLowerCase(), value);
    return this;
  }
  getHeader(name: string) {
    return this.headers.get(name.toLowerCase());
  }
  removeHeader(name: string) {
    this.headers.delete(name.toLowerCase());
  }
  writeHead(status: number, headers: OutgoingHttpHeaders = {}) {
    this.statusCode = status;
    for (const [k, v] of Object.entries(headers)) this.setHeader(k, v);
    this.headersSent = true;
    return this;
  }
  flushHeaders() {
    this.headersSent = true;
  }

  override _write(chunk: Buffer | string, _encoding: string, done: (err?: Error) => void) {
    if (this.refused() !== undefined || this.events.write(chunk)) return done();
    done(new Error('an event too long'));
  }
}

/** A subscription's request: a GET of `path` by whoever opened the socket. Ends (`close`) when the page lets go. */
function asking(from: IncomingMessage, path: string): IncomingMessage {
  const headers: Record<string, unknown> = {};
  for (const name of KEPT) if (from.headers[name] !== undefined) headers[name] = from.headers[name];
  return Object.assign(new EventEmitter(), { method: 'GET', url: path, headers, socket: from.socket, complete: true, destroyed: false, httpVersion: '1.1' }) as unknown as IncomingMessage;
}

export type LiveDeps = {
  /** Answers a request as the HTTP server does, all of it: the gate, the sign-in, the admission, the route. */
  answer: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>;
  /** Whether whoever opened this still is signed in. */
  holds: () => boolean;
  pingMs: number;
};

/** Serves one socket until it closes. */
export function serveLive(ws: WebSocket, from: IncomingMessage, d: LiveDeps): void {
  const signedOut = () => ws.close(4401, 'signed out');
  const mux = new MuxServer(
    {
      send: (text, sent) => (ws.readyState === ws.OPEN ? ws.send(text, () => sent()) : undefined),
      close: (why) => ws.close(4400, why),
    },
    (path, sink) => {
      if (!d.holds()) {
        signedOut();
        return () => {};
      }
      let pathname = '';
      try {
        pathname = decodeURIComponent(new URL(path, 'http://x').pathname);
      } catch {}
      // `//other/…` would name a host: a path is what comes after ours.
      if (path.startsWith('//') || !isStream(pathname)) {
        sink.end(404);
        return () => {};
      }
      const req = asking(from, path);
      const res = new Answer(req, sink);
      void d.answer(req, res as unknown as ServerResponse).catch(() => res.destroy());
      return () => {
        Object.assign(req, { destroyed: true });
        req.emit('close');
        res.destroy();
      };
    },
  );
  // A sign-in that runs out closes nothing by itself (it's noticed when it's next used): looked at with each ping.
  const beat = setInterval(() => (d.holds() ? mux.ping(d.pingMs) : signedOut()), d.pingMs);
  mux.ping(d.pingMs);
  ws.on('message', (data, binary) => (binary ? ws.close(4400, 'not understood') : mux.hear(data.toString())));
  ws.on('close', () => {
    clearInterval(beat);
    mux.closed();
  });
}
