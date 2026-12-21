// A stream's two ends (docs/spec/20-one-house.md, HSE-3): a client's socket or response here, a
// joined host's own socket there. Whoever reads slowest sets the pace: past a few megabytes
// unread, the other end isn't read either, so nothing piles up in this process.
import type { ServerResponse } from 'node:http';
import { WebSocket, type RawData } from 'ws';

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
const TYPES = new Set(['application/json', 'text/event-stream', 'text/plain']);

/** The head of a host's answer, or null when it isn't one. */
export function answerHead(raw: string): { status: number; type: string } | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  const { status, type } = (v ?? {}) as { status?: unknown; type?: unknown };
  if (!Number.isInteger(status) || (status as number) < 200 || (status as number) > 599) return null;
  const base = typeof type === 'string' ? type.split(';')[0].trim().toLowerCase() : '';
  return { status: status as number, type: TYPES.has(base) ? `${base}; charset=utf-8` : 'application/octet-stream' };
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
export function toResponse(far: WebSocket, res: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    let begun = false;
    far.on('message', (d, binary) => {
      if (!binary) {
        if (begun) return;
        begun = true;
        const head = answerHead(d.toString());
        if (!head || res.destroyed || res.headersSent) {
          res.destroy();
          return far.terminate();
        }
        const events = head.type.startsWith('text/event-stream');
        res.writeHead(head.status, { 'content-type': head.type, 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; sandbox", ...(events ? { connection: 'keep-alive', 'x-accel-buffering': 'no' } : {}) });
        res.flushHeaders();
        return;
      }
      if (!begun || res.destroyed || !size(d)) return;
      if (!res.write(d as Buffer)) {
        far.pause();
        res.once('drain', () => far.resume());
      }
    });
    far.on('close', (code) => {
      // Cut off in the middle isn't the end of it: the client sees it fail.
      if (begun && code === 1000) res.end();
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
  ws.send(JSON.stringify({ status: answer.status, type: answer.headers.get('content-type') }));
  if (answer.body) {
    for await (const chunk of answer.body as unknown as AsyncIterable<Uint8Array>) {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(chunk);
      while (ws.bufferedAmount > HIGH && ws.readyState === WebSocket.OPEN) await new Promise((r) => setTimeout(r, 20));
    }
  }
  ws.close(1000);
}
