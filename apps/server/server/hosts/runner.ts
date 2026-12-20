// A joined host's end of the connection (docs/spec/20-one-house.md, HSE-2): it dials the hub,
// keeps dialing, says what it is, and runs the operations it has, by name. An operation it
// doesn't know is refused; there is no way to ask it for a command line.
import { WebSocket } from 'ws';
import { DomainError, errorReply } from '../errors.ts';
import { CLOSE, FRAME_MAX, parseFrame, RUNNER_PROTOCOL, type HostInfo, type ToHub, type Welcome } from './protocol.ts';
import type { Joined } from './joined.ts';

/** Runs one operation: its status and JSON answer. A DomainError becomes the answer it would over HTTP. */
export type Op = (args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>;

export type RunnerDeps = {
  joined: Joined;
  info: () => Promise<HostInfo>;
  ops: Record<string, Op>;
};

const FIRST_RETRY_MS = 500;
const LAST_RETRY_MS = 30_000;
/** After "revoked" or an incompatible hub: asked again now and then, as either can be put right there. */
const REFUSED_RETRY_MS = 5 * 60_000;
/** How long a hub has to answer hello. A link that died before it did would otherwise look open for good. */
const WELCOME_MS = Number(process.env.AH_HOST_WELCOME_MS) || 15_000;

export class Runner {
  private deps: RunnerDeps;
  private ws: WebSocket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private wait = FIRST_RETRY_MS;
  private stopped = false;

  constructor(deps: RunnerDeps) {
    this.deps = deps;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  start(): void {
    this.stopped = false;
    void this.dial();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close(1000);
  }

  /** A socket to the hub with this host's credential. No Origin, no cookie: it isn't a page. */
  protected socket(path: string): WebSocket {
    const url = new URL(path, this.deps.joined.hub);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return new WebSocket(url, { headers: { authorization: `Bearer ${this.deps.joined.token}` }, followRedirects: false, maxPayload: FRAME_MAX, handshakeTimeout: 10_000 });
  }

  private async dial(): Promise<void> {
    const info = await this.deps.info().catch((err) => void console.error('hub: what this host is:', err));
    if (this.stopped) return;
    if (!info) return void (this.timer = setTimeout(() => void this.dial(), LAST_RETRY_MS));
    const ws = this.socket('/ws/host');
    this.ws = ws;
    let refused = false;
    let silence: NodeJS.Timeout | null = null;
    let pingMs = 0;
    // The hub asks whether we're here; when it stops asking, the connection is dead however open it looks.
    const alive = () => {
      if (silence) clearTimeout(silence);
      if (pingMs) silence = setTimeout(() => ws.terminate(), pingMs * 3);
    };
    let unanswered: NodeJS.Timeout | null = null;
    ws.on('open', () => {
      unanswered = setTimeout(() => ws.terminate(), WELCOME_MS);
      this.tell(ws, { t: 'hello', protocol: RUNNER_PROTOCOL, info });
    });
    ws.on('ping', alive);
    ws.on('unexpected-response', (_req, res) => {
      refused = res.statusCode === 401 || res.statusCode === 403;
      console.warn(`hub: refused this host (HTTP ${res.statusCode})`);
      ws.terminate();
    });
    ws.on('message', (raw, binary) => {
      if (binary || ws !== this.ws) return;
      alive();
      const f = parseFrame(raw.toString());
      if (f?.t === 'welcome') {
        if (unanswered) clearTimeout(unanswered);
        pingMs = Number((f as unknown as Welcome).pingMs) || 0;
        alive();
        this.wait = FIRST_RETRY_MS;
        console.log(`hub: connected to ${this.deps.joined.hub} (connection ${String(f.generation)})`);
      } else if (f?.t === 'call' && typeof f.id === 'string' && typeof f.op === 'string') void this.run(ws, f.id, f.op, f.args);
    });
    ws.on('error', () => {});
    ws.on('close', (code, reason) => {
      if (unanswered) clearTimeout(unanswered);
      if (silence) clearTimeout(silence);
      if (ws !== this.ws || this.stopped) return;
      this.ws = null;
      refused ||= code === CLOSE.revoked || code === CLOSE.incompatible;
      if (code >= 4000) console.warn(`hub: ${reason.toString() || `closed (${code})`}`);
      // Spread out, so a hub coming back isn't dialed by everyone at once.
      const ms = refused ? REFUSED_RETRY_MS : this.wait * (0.75 + Math.random() / 2);
      this.wait = Math.min(LAST_RETRY_MS, this.wait * 2);
      this.timer = setTimeout(() => void this.dial(), ms);
    });
  }

  private async run(ws: WebSocket, id: string, op: string, args: unknown): Promise<void> {
    const answer = await this.answer(op, args);
    // On the connection that asked, or not at all: the hub has given up on an older one.
    if (ws.readyState !== WebSocket.OPEN) return;
    const frame = JSON.stringify({ t: 'result', id, ...answer } satisfies ToHub);
    // One frame too large ends the whole connection, and everything on it.
    if (Buffer.byteLength(frame) > FRAME_MAX) return this.tell(ws, { t: 'result', id, status: 502, body: { error: 'the answer is too large to send' } });
    ws.send(frame);
  }

  private async answer(op: string, args: unknown): Promise<{ status: number; body: unknown }> {
    try {
      const run = Object.hasOwn(this.deps.ops, op) ? this.deps.ops[op] : null;
      if (!run) throw new DomainError(501, `this host can't do that (${op})`, 'unsupported_on_host');
      return await run(args && typeof args === 'object' ? (args as Record<string, unknown>) : {});
    } catch (err) {
      const reply = errorReply(err);
      if (reply.internal) console.error(`hub's ${op}:`, err);
      return { status: reply.status, body: reply.body };
    }
  }

  private tell(ws: WebSocket, frame: ToHub): void {
    ws.send(JSON.stringify(frame));
  }
}
