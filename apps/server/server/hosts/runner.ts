// A joined host's end of the connection (docs/spec/20-one-house.md, HSE-2): it dials the hub,
// keeps dialing, says what it is, and runs the operations it has, by name. An operation it
// doesn't know is refused; there is no way to ask it for a command line.
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { DomainError, errorReply } from '../errors.ts';
import type { Ask } from './asks.ts';
import { CLOSE, FRAME_MAX, parseFrame, RUNNER_PROTOCOL, type Answer, type HostInfo, type Inventory, type ToHub, type Welcome } from './protocol.ts';
import type { HostPreset } from './offers.ts';
import type { BriefingRow } from './briefingProtocol.ts';
import { HostError } from './store.ts';
import type { Joined } from './joined.ts';

/** Runs one operation: its status and JSON answer. A DomainError becomes the answer it would over HTTP. */
export type Op = (args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>;

export type RunnerDeps = {
  joined: Joined;
  info: () => Promise<HostInfo>;
  ops: Record<string, Op>;
  /** The hub listens: say what runs here. */
  connected: () => void;
  /** What runs here now, said before an answer that names a window of it. */
  sayState?: () => Promise<void>;
};

const FIRST_RETRY_MS = 500;
const LAST_RETRY_MS = 30_000;
/** After "revoked" or an incompatible hub: asked again now and then, as either can be put right there. */
const REFUSED_RETRY_MS = 5 * 60_000;
/** How long a hub has to answer hello. A link that died before it did would otherwise look open for good. */
const WELCOME_MS = Number(process.env.AH_HOST_WELCOME_MS) || 15_000;

/** Longer than the hub takes for anything it answers (a start, with its worktree's setup). */
const ASK_MS = 100_000;

/** How long one that was cut off waits for the hub to be back. An agent waits for it meanwhile. */
const AGAIN_MS = Number(process.env.AH_HOST_AGAIN_MS) || 30_000;

/** An answer about a window the hub may not have heard of: one just started or resumed, or a receipt of that. */
const namesWindow = (body: unknown) => {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return (typeof b.id === 'string' && b.id.startsWith('@')) || b.resumed === true || b.state === 'started' || [b.terminal, b.operation].some((x) => !!x && typeof x === 'object');
};

/** What a host says of itself, without its presets when they'd be too much for a frame: one too large ends the connection. */
const fitting = (info: HostInfo): HostInfo => {
  if (Buffer.byteLength(JSON.stringify(info)) <= FRAME_MAX / 2) return info;
  const { presets: _, ...rest } = info;
  return rest;
};

/** What runs here, with this machine's time as it's sent: put on last, so the time alone never makes it news. */
const timed = (frame: string) => `${frame.slice(0, -1)},"now":${Math.floor(Date.now() / 1000)}}`;

export class Runner {
  private deps: RunnerDeps;
  private ws: WebSocket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private wait = FIRST_RETRY_MS;
  private stopped = false;
  /** Connected and agreed: what runs here is told from now on. */
  private welcome = false;
  /** The protocol agreed with this hub. */
  private protocol = 0;
  /** Which run of the hub this is connected to; empty for one too old to say. */
  private hubRun = '';
  private asks = new Map<string, (a: Answer | null) => void>();
  private said = '';
  /** What this host can start, as last said: with the hello, then whenever it changes. */
  private offered = '';
  private tooMuch = false;
  /** The latest of what runs here, not said because the connection was behind. */
  private behind: string | null = null;
  /** Every stream the hub asked for: they end with the connection, as they do on the hub. */
  private streams = new Set<WebSocket>();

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
    this.endStreams();
  }

  /** A socket to the hub with this host's credential. No Origin, no cookie: it isn't a page. */
  private socket(path: string): WebSocket {
    const url = new URL(path, this.deps.joined.hub);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return new WebSocket(url, { headers: { authorization: `Bearer ${this.deps.joined.token}` }, followRedirects: false, maxPayload: FRAME_MAX, handshakeTimeout: 10_000 });
  }

  /** A socket of its own for one stream the hub asked for. */
  open(stream: string): WebSocket {
    const ws = this.socket(`/ws/host/stream/${encodeURIComponent(stream)}`);
    this.streams.add(ws);
    ws.on('close', () => this.streams.delete(ws));
    return ws;
  }

  /** A link that died leaves them looking open here, each with a terminal or a feed behind it. */
  private endStreams(): void {
    for (const s of this.streams) s.terminate();
    this.streams.clear();
  }

  /** Connected within `ms`. */
  private async back(ms: number): Promise<boolean> {
    const until = Date.now() + ms;
    while (!this.welcome && !this.stopped && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
    return this.welcome;
  }

  /**
   * Asks the hub something for a session here. Not connected is `hub_unavailable`: nothing was
   * asked. Cut off before the answer, it's asked again under its id once the hub is back, which
   * answers what came of the first: an agent told "it may have done this" would do it twice.
   * Not back soon is `host_lost`.
   */
  async ask(a: Ask, ms = ASK_MS): Promise<{ status: number; body: unknown } | { ws: WebSocket }> {
    const id = randomUUID();
    const asked = performance.now();
    const under = this.hubRun;
    try {
      return await this.askOnce(a, id, ms);
    } catch (err) {
      if (a.method === 'GET' || (err as HostError).code !== 'host_lost' || !(await this.back(AGAIN_MS))) throw err;
      return await this.askOnce(a, id, ms, { again: Math.ceil(performance.now() - asked), under }).catch((e) => {
        throw (e as HostError).code === 'hub_unavailable' ? err : e;
      });
    }
  }

  private async askOnce(a: Ask, id: string, ms: number, before?: { again: number; under: string }): Promise<{ status: number; body: unknown } | { ws: WebSocket }> {
    const ws = this.ws;
    const hub = new URL(this.deps.joined.hub).host;
    if (!this.welcome || ws?.readyState !== WebSocket.OPEN) throw new HostError(503, `the hub (${hub}) can't be reached from here now. Nothing was done.`, 'hub_unavailable');
    if (this.protocol < 2) throw new HostError(501, "the hub's ah is too old for its sessions here to use it: update it", 'unsupported_on_host');
    const frame = JSON.stringify({ t: 'ask', id, ...a, ...before } satisfies ToHub);
    if (Buffer.byteLength(frame) > FRAME_MAX) throw new HostError(413, "that's too large to send to the hub");
    let timer: NodeJS.Timeout | undefined;
    const answer = await new Promise<Answer | null>((resolve) => {
      this.asks.set(id, resolve);
      timer = setTimeout(() => resolve(null), ms);
      ws.send(frame);
    });
    clearTimeout(timer);
    this.asks.delete(id);
    if (!answer) throw new HostError(504, `the hub (${hub}) stopped answering; it may have done this`, 'host_lost');
    if (typeof answer.stream !== 'string') return { status: answer.status, body: answer.body };
    const far = this.open(answer.stream);
    await new Promise<void>((ok, no) => {
      // Held until it's passed on: what comes right behind the opening isn't lost.
      far.once('open', () => (far.pause(), ok()));
      far.once('error', () => no(new HostError(504, `the hub (${hub}) stopped answering`, 'host_lost')));
    });
    far.on('error', () => {});
    return { ws: far };
  }

  /** What runs here now. Said when it changed; skipped while the connection is behind (the next one says it all). */
  tellState(runs: Omit<Inventory, 't' | 'now'>): void {
    const ws = this.ws;
    if (!this.welcome || ws?.readyState !== WebSocket.OPEN) return;
    const frame = JSON.stringify({ t: 'state', ...runs } satisfies Inventory);
    this.behind = null;
    if (frame === this.said) return;
    const size = Buffer.byteLength(timed(frame));
    if (size > FRAME_MAX) {
      if (!this.tooMuch) console.warn(`hub: what runs here is too much to say at once (${size} bytes)`);
      this.tooMuch = true;
      return;
    }
    this.tooMuch = false;
    if (ws.bufferedAmount > FRAME_MAX / 4) return void (this.behind = frame);
    this.said = frame;
    ws.send(timed(frame));
  }

  /**
   * One capture's finished Briefing rows, to the hub as they happen. False
   * when there is no connection to say it on (or nothing to say): the pull
   * on the next connection heals it, so nothing is queued here. A hub too
   * old to know the frame ignores it.
   */
  tellBriefing(source: string, rows: BriefingRow[]): boolean {
    const ws = this.ws;
    if (!rows.length || !this.welcome || ws?.readyState !== WebSocket.OPEN) return false;
    const frame = JSON.stringify({ t: 'briefing', source, now: Math.floor(Date.now() / 1000), rows } satisfies ToHub);
    if (Buffer.byteLength(frame) > FRAME_MAX) return false;
    ws.send(frame);
    return true;
  }

  /** What this host can start now. When that's not what the hub was told, it's told all this host says of itself again. */
  async tellOffers(presets: HostPreset[]): Promise<void> {
    const ws = this.ws;
    const now = JSON.stringify(presets);
    if (!this.welcome || !ws || now === this.offered) return;
    const before = this.offered;
    this.offered = now;
    const info = await this.deps.info().catch((err) => void console.error('hub: what this host is:', err));
    // Not said: the next pass tries again. A connection made meanwhile said its own.
    if (!info) return void (this.offered === now && (this.offered = before));
    if (ws === this.ws && this.welcome) this.tell(ws, { t: 'info', info: fitting(info) });
  }

  private async dial(): Promise<void> {
    const info = await this.deps.info().catch((err) => void console.error('hub: what this host is:', err));
    if (this.stopped) return;
    if (!info) return void (this.timer = setTimeout(() => void this.dial(), LAST_RETRY_MS));
    const ws = this.socket('/ws/host');
    this.ws = ws;
    let refused = false;
    let silence: NodeJS.Timeout | null = null;
    let quiet = 0;
    // The hub asks whether we're here; when it stops asking, the connection is dead however open it looks.
    // (Counted, as hub.ts does: a stall of this process isn't the hub's silence.)
    const alive = () => (quiet = 0);
    const watch = (pingMs: number) => {
      silence = setInterval(() => (++quiet > 3 ? ws.terminate() : undefined), pingMs);
    };
    let unanswered: NodeJS.Timeout | null = null;
    ws.on('open', () => {
      unanswered = setTimeout(() => ws.terminate(), WELCOME_MS);
      this.offered = JSON.stringify(info.presets ?? null);
      this.tell(ws, { t: 'hello', protocol: RUNNER_PROTOCOL, info: fitting(info) });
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
        if (!silence) watch(Number((f as unknown as Welcome).pingMs) || 10_000);
        this.wait = FIRST_RETRY_MS;
        this.said = '';
        this.behind = null;
        this.protocol = Number((f as unknown as Welcome).protocol) || 1;
        this.hubRun = typeof f.run === 'string' ? f.run : '';
        this.welcome = true;
        this.deps.connected();
        console.log(`hub: connected to ${this.deps.joined.hub} (connection ${String(f.generation)})`);
      } else if (f?.t === 'call' && typeof f.id === 'string' && typeof f.op === 'string') void this.run(ws, f.id, f.op, f.args);
      else if (f?.t === 'answer' && typeof f.id === 'string' && Number.isInteger(f.status)) this.asks.get(f.id)?.(f as unknown as Answer);
    });
    ws.on('error', () => {});
    ws.on('close', (code, reason) => {
      if (unanswered) clearTimeout(unanswered);
      if (silence) clearInterval(silence);
      if (ws !== this.ws || this.stopped) return;
      this.endStreams();
      this.ws = null;
      this.welcome = false;
      for (const lost of this.asks.values()) lost(null);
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
    // The hub knows a window by what was last said of it: that comes first.
    const names = namesWindow(answer.body);
    if (names) await this.deps.sayState?.().catch((err) => console.error('hub:', err));
    // On the connection that asked, or not at all: the hub has given up on an older one.
    if (ws.readyState !== WebSocket.OPEN) return;
    if (names && this.behind && ws === this.ws) {
      this.said = this.behind;
      this.behind = null;
      ws.send(timed(this.said));
    }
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
