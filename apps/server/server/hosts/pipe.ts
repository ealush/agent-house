// A stream's two ends (docs/spec/20-one-house.md, HSE-3): a client's socket or response here, a
// joined host's own socket there. Whoever reads slowest sets the pace: past a few megabytes
// unread, the other end isn't read either, so nothing piles up in this process.
import type { ServerResponse } from 'node:http';
import { PassThrough, type Readable } from 'node:stream';
import type { Socket } from 'node:net';
import { createWebSocketStream, WebSocket, type RawData } from 'ws';
import { MEDIA_TYPES } from '../files.ts';
import { parseAnswer } from './protocol.ts';
import { HostError } from './store.ts';

const HIGH = 2 * 1024 * 1024;
const LOW = 256 * 1024;

const size = (d: RawData) => (Array.isArray(d) ? d.reduce((n, b) => n + b.length, 0) : d instanceof ArrayBuffer ? d.byteLength : d.length);

/** Sends to `to`, holding `from` while `to` is behind. */
export function forward(from: WebSocket, to: WebSocket, data: RawData, binary: boolean): void {
  if (to.readyState !== WebSocket.OPEN) return;
  to.send(data, { binary }, () => {
    if (from.isPaused && to.bufferedAmount < LOW) from.resume();
  });
  if (to.bufferedAmount > HIGH && from.readyState === WebSocket.OPEN) from.pause();
}

/** What a host may answer with as a stream, whatever it says: never a page, which would run as this hub's own. */
const TYPES = new Set(['application/json', 'text/event-stream', 'text/plain', ...MEDIA_TYPES]);
/** What's passed on of a file's head: how long it is, which part, and what it's called. */
const FILE_HEADERS = ['content-length', 'content-range', 'accept-ranges', 'content-disposition'] as const;

/** The head of a host's answer, or null when it isn't one. */
export function answerHead(raw: string): { status: number; type: string; headers?: Record<string, string> } | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  const { status, type, headers } = (v ?? {}) as { status?: unknown; type?: unknown; headers?: unknown };
  if (!Number.isInteger(status) || (status as number) < 200 || (status as number) > 599) return null;
  const base = typeof type === 'string' ? type.split(';')[0].trim().toLowerCase() : '';
  const said = (headers && typeof headers === 'object' ? headers : {}) as Record<string, unknown>;
  const kept = FILE_HEADERS.flatMap((k) => (typeof said[k] === 'string' && (k === 'content-length' ? /^\d{1,15}$/ : /^[\x20-\x7e]{1,2000}$/).test(said[k]) ? [[k, said[k]] as const] : []));
  return {
    status: status as number,
    type: MEDIA_TYPES.has(base) ? base : TYPES.has(base) ? `${base}; charset=utf-8` : 'application/octet-stream',
    ...(kept.length ? { headers: Object.fromEntries(kept) } : {}),
  };
}

/** Two sockets as one: what either says the other gets, and they end together. */
export function joinSockets(client: WebSocket, far: WebSocket): void {
  client.on('message', (d, binary) => forward(client, far, d, binary));
  far.on('message', (d, binary) => forward(far, client, d, binary));
  far.on('close', (code, reason) => {
    if (client.readyState === WebSocket.OPEN) client.close(code === 1000 || code >= 3000 ? code : 1011, reason.toString());
  });
  client.on('close', () => far.terminate());
  if (client.readyState !== WebSocket.OPEN) return far.terminate();
  // Gone before anyone listened: its end was already said, and won't be again.
  if (far.readyState !== WebSocket.OPEN) {
    client.resume();
    return client.close(1011);
  }
  // Both were held until now, so nothing said meanwhile is lost.
  client.resume();
  far.resume();
}

/** A host's socket carrying one HTTP answer: its head as JSON, then its bytes; closed with 1000 when that was all of it. */
export function toResponse(far: WebSocket, res: ServerResponse, o: { archive?: boolean } = {}): Promise<void> {
  return new Promise((resolve) => {
    let begun = false;
    /** What it said is still to come; more or less than that isn't this answer. */
    let left: number | null = null;
    far.on('message', (d, binary) => {
      if (!binary) {
        if (begun) return;
        begun = true;
        const head = answerHead(d.toString());
        if (!head || res.destroyed || res.headersSent) {
          res.destroy();
          return far.terminate();
        }
        const said = head.headers?.['content-length'];
        left = said === undefined || res.req.method === 'HEAD' || head.status === 204 || head.status === 304 ? null : Number(said);
        const events = head.type.startsWith('text/event-stream');
        // The folder zip alone may be framed by its own page (WebKit otherwise
        // refuses it unseen); only a real attachment, never a refusal.
        const archive = !!o.archive && head.status === 200 && /^attachment\b/.test(head.headers?.['content-disposition'] ?? '');
        res.writeHead(head.status, { ...head.headers, 'content-type': archive ? 'application/zip' : head.type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'content-security-policy': archive ? "default-src 'none'; sandbox; frame-ancestors 'self'" : "default-src 'none'; sandbox", ...(archive ? { 'x-frame-options': 'SAMEORIGIN' } : {}), ...(events ? { connection: 'keep-alive', 'x-accel-buffering': 'no' } : {}) });
        res.flushHeaders();
        return;
      }
      if (!begun || res.destroyed || !size(d)) return;
      // Node lets a wrong length through, into the next answer on that connection.
      if (left !== null && (left -= size(d)) < 0) return void res.destroy();
      if (!res.write(d as Buffer)) {
        far.pause();
        res.once('drain', () => far.resume());
      }
    });
    far.on('close', (code) => {
      // Cut off in the middle isn't the end of it: the client sees it fail.
      if (begun && code === 1000 && !left) res.end();
      else res.destroy();
      resolve();
    });
    res.on('close', () => far.terminate());
    if (far.readyState !== WebSocket.OPEN) {
      // Gone before anyone listened: its end was already said, and won't be again.
      res.destroy();
      return resolve();
    }
    if (res.destroyed) far.terminate();
    else far.resume();
  });
}

/** The other way round, on the host: a fetched answer into the socket, as fast as it's taken. */
export async function fromResponse(answer: Response, ws: WebSocket): Promise<void> {
  const headers = Object.fromEntries(FILE_HEADERS.flatMap((k) => (answer.headers.has(k) ? [[k, answer.headers.get(k)]] : [])));
  ws.send(JSON.stringify({ status: answer.status, type: answer.headers.get('content-type'), headers }));
  if (answer.body) {
    for await (const chunk of answer.body as unknown as AsyncIterable<Uint8Array>) {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(chunk);
      while (ws.bufferedAmount > HIGH && ws.readyState === WebSocket.OPEN) await new Promise((r) => setTimeout(r, 20));
    }
  }
  ws.close(1000);
}

/** Its bytes to a socket, no faster than they're taken. Closes 1000 when that was all. */
export async function pour(from: Readable, ws: WebSocket): Promise<void> {
  for await (const chunk of from) {
    if (ws.readyState !== WebSocket.OPEN) throw new HostError(504, 'the connection was lost', 'host_lost');
    ws.send(chunk as Buffer);
    while (ws.bufferedAmount > HIGH && ws.readyState === WebSocket.OPEN) await new Promise((r) => setTimeout(r, 10));
  }
}

/** What a socket carries, as a stream: whole when it closes with 1000, an error otherwise. `last`: a text frame that ends it. */
export function drawn(ws: WebSocket, last = false): Readable {
  const out = new PassThrough();
  let whole = false;
  ws.on('message', (d, binary) => {
    if (!binary) return void (last && ((whole = true), out.end()));
    if (!out.write(d as Buffer)) {
      ws.pause();
      out.once('drain', () => ws.resume());
    }
  });
  ws.on('close', (code) => {
    if (whole) return;
    if (code === 1000 && !last) out.end();
    else out.destroy(new HostError(504, 'the connection was lost', 'host_lost'));
  });
  ws.on('error', () => {});
  out.on('error', () => {});
  if (ws.readyState === WebSocket.OPEN) ws.resume();
  else out.destroy(new HostError(504, 'the connection was lost', 'host_lost'));
  return out;
}

/** A file to a host that asked for it on this socket, and what it said once it had it, or why it wouldn't. */
export async function deliver(body: Readable, ws: WebSocket): Promise<{ status: number; body: unknown } | null> {
  const said = new Promise<string | null>((resolve) => {
    ws.on('message', (d, binary) => !binary && resolve(d.toString()));
    ws.on('close', () => resolve(null));
  });
  ws.resume();
  try {
    // It can answer before it has it all: too large, or no room.
    await Promise.race([pour(body, ws).then(() => ws.readyState === WebSocket.OPEN && ws.send('end')), said]);
    const answer = await said;
    return answer === null ? null : parseAnswer(answer);
  } finally {
    ws.terminate();
  }
}

/**
 * A port of this machine to a hub's socket, until either ends. Once the port has said everything
 * the socket is closed and then waited for: the hub's own close is what says it has it all. Hung
 * up on before that, whatever the way there (a proxy) still held was lost with it. Something that
 * broke is hung up on at once, so the hub sees it cut off.
 */
export async function joinPort(dialed: Promise<Socket>, ws: WebSocket): Promise<void> {
  const closed = new Promise<void>((r) => (ws.readyState === WebSocket.CLOSED ? r() : void ws.once('close', () => r())));
  // Before the port answers: what the hub says right behind the opening waits in it.
  const far = createWebSocketStream(ws);
  far.on('error', () => {});
  const near = await dialed.catch(() => null);
  if (!near) return void far.destroy();
  let whole = false;
  near.on('error', () => {});
  near.on('end', () => (whole = true));
  near.on('close', () => whole || ws.terminate());
  near.pipe(far);
  far.pipe(near);
  await closed;
  near.destroy();
  far.destroy();
}
