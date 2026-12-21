// The hub's end of every joined host's connection (docs/spec/20-one-house.md, HSE-2): one
// control socket per host, dialed by the host. It carries small typed calls and their results;
// anything long-lived or large gets a socket of its own. A host is available while its current
// connection answers pings. Losing it says nothing about the processes there.
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { CLOSE, FRAME_MAX, negotiate, parseFrame, parseHello, parseInventory, parseResult, RUNNER_PROTOCOL, type Inventory, type Result, type ToRunner } from './protocol.ts';
import { HostError, type HostRow, type HostStore } from './store.ts';

/** How often a host is asked whether it's still there. Away when two in a row go unanswered. */
export const PING_MS = Number(process.env.AH_HOST_PING_MS) || 10_000;
const HELLO_MS = 10_000;
const CALL_MS = 20_000;
/** How long a host that's let go has to close its socket itself. */
const GOODBYE_MS = 1000;
/** How long a host has to open a socket it was asked for. */
const STREAM_MS = 10_000;

type Link = {
  ws: WebSocket;
  generation: number;
  calls: Map<string, { done: (r: Result) => void; lost: () => void; answered?: boolean }>;
  /** Sockets it was asked for and hasn't opened yet, by id. */
  awaited: Map<string, (ws: WebSocket | null) => void>;
  streams: Set<WebSocket>;
  /** What it said it runs, not looked at yet: a later word replaces it, so a flood of them is one. */
  unread: { frame: Record<string, unknown> } | null;
  /** It has said what it runs, on this connection. */
  told: boolean;
};

export type HostView = {
  id: string;
  name: string;
  kind: 'local' | 'runner';
  os: string;
  /** Whether it answers now. `false`: unavailable; what it ran may still be running. */
  online: boolean;
  /** Epoch seconds it last answered; null while it's online, or when it never connected. */
  lastSeenAt: number | null;
  draining: boolean;
  /** Why it can't connect, when it tries and that's known (no runner protocol in common). */
  problem: string | null;
};

export class HostLinks {
  private store: HostStore;
  private links = new Map<string, Link>();
  private problems = new Map<string, string>();
  /** Whether clients were told of other hosts. */
  private listed = false;
  /** Connected, and not introduced yet: one per host, so they can't pile up. */
  private waiting = new Map<string, WebSocket>();
  /** Told when a host comes, goes or changes. */
  changed: () => void = () => {};
  /** What a host says it runs. Later frames wait for it. */
  inventory: (hostId: string, said: Inventory, current: () => boolean) => Promise<void> = async () => {};
  /** A host is connected and has said what it runs: what was left open with it can be settled. */
  connected: (hostId: string) => void = () => {};

  constructor(store: HostStore) {
    this.store = store;
  }

  online(id: string): boolean {
    return this.links.has(id);
  }

  view(h: HostRow): HostView {
    const online = h.kind === 'local' || this.online(h.id);
    return { id: h.id, name: h.name, kind: h.kind, os: h.os, online, lastSeenAt: online ? null : h.lastSeenAt, draining: h.draining, problem: online ? null : (this.problems.get(h.id) ?? null) };
  }

  /**
   * The hosts for the state stream. Undefined while there's only ever been this one, so nothing
   * changes for a House of one; null once the last of the others is gone, as clients keep a
   * field they aren't told about.
   */
  state(): HostView[] | null | undefined {
    const all = this.store.list();
    if (!all.some((h) => h.kind === 'runner')) return this.listed ? null : undefined;
    this.listed = true;
    return all.map((h) => this.view(h));
  }

  /** A socket whose credential the front door already checked. */
  /** `holds`: whether the credential it came with still does (HostStore.holding). */
  accept(ws: WebSocket, host: HostRow, holds: () => boolean): void {
    // Revoked, or let in again with a new credential, while this socket was being upgraded.
    if (!holds()) return ws.close(CLOSE.revoked, 'revoked');
    this.waiting.get(host.id)?.terminate();
    this.waiting.set(host.id, ws);
    const introduced = () => {
      clearTimeout(late);
      if (this.waiting.get(host.id) === ws) this.waiting.delete(host.id);
    };
    const late = setTimeout(() => ws.close(CLOSE.incompatible, 'no hello'), HELLO_MS);
    ws.once('close', introduced);
    ws.once('message', (raw, binary) => {
      introduced();
      const hello = binary ? null : parseHello(parseFrame(raw.toString()));
      const protocol = hello && negotiate(hello.protocol, RUNNER_PROTOCOL);
      if (!hello || !protocol) {
        console.warn(`host ${host.name}: not connected, no common runner protocol (here ${RUNNER_PROTOCOL.min}–${RUNNER_PROTOCOL.max})`);
        // Why it's away; while another connection of it works, it isn't.
        if (!this.links.has(host.id)) this.problems.set(host.id, hello ? `Its ah speaks runner protocol ${hello.protocol.min}–${hello.protocol.max}, this one ${RUNNER_PROTOCOL.min}–${RUNNER_PROTOCOL.max}. Update the older one.` : 'It connected without saying what it is.');
        this.changed();
        return ws.close(CLOSE.incompatible, `this hub speaks runner protocol ${RUNNER_PROTOCOL.min}-${RUNNER_PROTOCOL.max}; update the older side`);
      }
      void this.store.connected(host.id, hello.info).then(
        (generation) => this.open(ws, host, generation, protocol, holds),
        () => ws.close(CLOSE.revoked, 'revoked'),
      );
    });
  }

  private open(ws: WebSocket, host: HostRow, generation: number, protocol: number, holds: () => boolean): void {
    // Closed, revoked, joined again or overtaken while its row was written.
    if (ws.readyState !== ws.OPEN) return;
    if (!holds()) return ws.close(CLOSE.revoked, 'revoked');
    const prior = this.links.get(host.id);
    if (prior && prior.generation > generation) return ws.close(CLOSE.replaced, 'replaced');
    const link: Link = { ws, generation, calls: new Map(), awaited: new Map(), streams: new Set(), unread: null, told: false };
    let turn = Promise.resolve();
    this.links.set(host.id, link);
    this.problems.delete(host.id);
    if (prior) {
      this.lose(prior);
      prior.ws.close(CLOSE.replaced, 'replaced');
    }
    // Counted, not timed: after this process itself stalled, what the host said meanwhile is
    // still unread when the timer runs, and by the clock it would look like silence.
    let unanswered = 0;
    const ping = setInterval(() => {
      if (unanswered >= 2) return ws.terminate();
      unanswered++;
      ws.ping();
    }, PING_MS);
    ws.on('pong', () => (unanswered = 0));
    ws.on('message', (raw, binary) => {
      unanswered = 0;
      // Late frames of a connection that was replaced say nothing any more.
      if (binary || this.links.get(host.id) !== link) return;
      const f = parseFrame(raw.toString());
      // In order: an answer that says a session started comes after the state that shows it.
      const then = (read: () => Promise<void> | void) => (turn = turn.then(read).catch((err) => console.error(`host ${host.name}:`, err)));
      if (f?.t === 'state') {
        if (link.unread) return void (link.unread.frame = f);
        const unread = (link.unread = { frame: f as Record<string, unknown> });
        then(() => {
          if (link.unread === unread) link.unread = null;
          return this.hear(host.id, link, unread.frame);
        });
        return;
      }
      const result = f?.t === 'result' ? parseResult(f) : null;
      if (result) {
        // Once: a repeat would keep its place in line too, and what's said between them.
        const call = link.calls.get(result.id);
        if (!call || call.answered) return;
        call.answered = true;
        link.unread = null;
        then(() => this.take(link, result));
      }
    });
    ws.on('close', () => {
      clearInterval(ping);
      this.lose(link);
      if (this.links.get(host.id) !== link) return;
      this.links.delete(host.id);
      console.warn(`host ${host.name}: unavailable`);
      void this.store.seen(host.id).catch(() => {}).finally(() => this.changed());
    });
    this.tell(link, { t: 'welcome', protocol, hostId: host.id, generation, pingMs: PING_MS });
    console.log(`host ${host.name}: connected (connection ${generation})`);
    this.changed();
  }

  private async hear(hostId: string, link: Link, f: Record<string, unknown>): Promise<void> {
    const said = this.links.get(hostId) === link ? parseInventory(f) : null;
    if (!said) return;
    await this.inventory(hostId, said, () => this.links.get(hostId) === link);
    if (link.told || this.links.get(hostId) !== link) return;
    link.told = true;
    this.connected(hostId);
  }

  private take(link: Link, r: Result): void {
    const call = link.calls.get(r.id);
    link.calls.delete(r.id);
    call?.done(r);
  }

  private tell(link: Link, frame: ToRunner): void {
    link.ws.send(JSON.stringify(frame));
  }

  private lose(link: Link): void {
    for (const c of link.calls.values()) c.lost();
    link.calls.clear();
    for (const a of link.awaited.values()) a(null);
    link.awaited.clear();
    // What someone is looking at stops with it, rather than showing a screen that no longer moves.
    for (const s of link.streams) s.terminate();
    link.streams.clear();
  }

  /**
   * Asks a host for one operation. Throws `host_unavailable` when it wasn't asked, and
   * `host_lost` when it was and the answer never came: then nobody here knows whether it ran.
   */
  call(id: string, op: string, args: unknown, ms = CALL_MS): Promise<{ status: number; body: unknown }> {
    const link = this.links.get(id);
    const name = this.store.get(id)?.name ?? 'that host';
    if (!link) return Promise.reject(new HostError(503, `${name} is unavailable`, 'host_unavailable'));
    const call = randomUUID();
    const frame = JSON.stringify({ t: 'call', id: call, op, args } satisfies ToRunner);
    // One frame too large ends the whole connection, and everything on it.
    if (Buffer.byteLength(frame) > FRAME_MAX) return Promise.reject(new HostError(413, `that's too large to send to ${name}`));
    return new Promise((resolve, reject) => {
      const lost = () => reject(new HostError(504, `${name} stopped answering; it may have done this`, 'host_lost'));
      const timer = setTimeout(() => {
        link.calls.delete(call);
        lost();
      }, ms);
      link.calls.set(call, {
        done: (r) => {
          clearTimeout(timer);
          resolve({ status: r.status, body: r.body });
        },
        lost: () => {
          clearTimeout(timer);
          lost();
        },
      });
      link.ws.send(frame);
    });
  }

  /**
   * A socket of its own for something long or large (a terminal, a conversation's stream):
   * the host is asked to open one, and does, or says why not (a refusal as its own answer).
   */
  async stream(id: string, args: Record<string, unknown>): Promise<{ ws: WebSocket } | { refused: { status: number; body: unknown } }> {
    const link = this.links.get(id);
    if (!link) throw new HostError(503, `${this.store.get(id)?.name ?? 'that host'} is unavailable`, 'host_unavailable');
    const stream = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    // Opened, and nobody's yet: the host may open it and then say it couldn't, or say nothing.
    let spare: WebSocket | null = null;
    const opened = new Promise<WebSocket | null>((resolve) => {
      link.awaited.set(stream, (ws) => resolve((spare = ws)));
      timer = setTimeout(() => resolve(null), STREAM_MS);
    });
    try {
      const said = await this.call(id, 'open', { ...args, stream }, STREAM_MS);
      if (said.status !== 200) return { refused: said };
      const ws = await opened;
      if (!ws) throw new HostError(504, `${this.store.get(id)?.name} didn't open the connection`, 'host_lost');
      spare = null;
      return { ws };
    } finally {
      (spare as WebSocket | null)?.terminate();
      clearTimeout(timer);
      link.awaited.delete(stream);
    }
  }

  /** A socket a host opened: only one it was just asked for, on its current connection. */
  acceptStream(ws: WebSocket, host: HostRow, stream: string, holds: () => boolean): void {
    if (!holds()) return ws.close(CLOSE.revoked, 'revoked');
    const link = this.links.get(host.id);
    const awaited = link?.awaited.get(stream);
    if (!link || !awaited) return ws.close(CLOSE.replaced, 'not asked for');
    link.awaited.delete(stream);
    link.streams.add(ws);
    ws.on('close', () => link.streams.delete(ws));
    // Held until whoever asked listens: what it says first isn't lost.
    ws.pause();
    awaited(ws);
  }

  /**
   * Its credential holds no more: from here on nothing it says counts, whether or not it
   * answers the goodbye. What was asked of it is lost.
   */
  drop(id: string): void {
    this.waiting.get(id)?.terminate();
    const link = this.links.get(id);
    if (!link) return;
    this.links.delete(id);
    this.lose(link);
    link.ws.close(CLOSE.revoked, 'revoked');
    setTimeout(() => link.ws.terminate(), GOODBYE_MS).unref();
    void this.store.seen(id).catch(() => {}).finally(() => this.changed());
  }

  close(): void {
    for (const l of this.links.values()) l.ws.close(1001, 'server shutting down');
  }
}
