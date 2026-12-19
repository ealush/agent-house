// The hub's end of every joined host's connection (docs/spec/20-one-house.md, HSE-2): one
// control socket per host, dialed by the host. It carries small typed calls and their results;
// anything long-lived or large gets a socket of its own. A host is available while its current
// connection answers pings. Losing it says nothing about the processes there.
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { CLOSE, negotiate, parseFrame, parseHello, RUNNER_PROTOCOL, type Result, type ToRunner } from './protocol.ts';
import { HostError, type HostRow, type HostStore } from './store.ts';

/** How often a host is asked whether it's still there. Away after two and a half of these without an answer. */
export const PING_MS = Number(process.env.AH_HOST_PING_MS) || 10_000;
const HELLO_MS = 10_000;
const CALL_MS = 20_000;

type Link = { ws: WebSocket; generation: number; calls: Map<string, { done: (r: Result) => void; lost: () => void }> };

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
  /** Told when a host comes, goes or changes. */
  changed: () => void = () => {};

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

  /** The hosts for the state stream: null while there's only this one, so nothing changes for a House of one. */
  state(): HostView[] | null {
    const all = this.store.list();
    return all.some((h) => h.kind === 'runner') ? all.map((h) => this.view(h)) : null;
  }

  /** A socket whose credential the front door already checked. */
  accept(ws: WebSocket, host: HostRow): void {
    const late = setTimeout(() => ws.close(CLOSE.incompatible, 'no hello'), HELLO_MS);
    ws.once('close', () => clearTimeout(late));
    ws.once('message', (raw, binary) => {
      clearTimeout(late);
      const hello = binary ? null : parseHello(parseFrame(raw.toString()));
      const protocol = hello && negotiate(hello.protocol, RUNNER_PROTOCOL);
      if (!hello || !protocol) {
        console.warn(`host ${host.name}: not connected, no common runner protocol (here ${RUNNER_PROTOCOL.min}–${RUNNER_PROTOCOL.max})`);
        this.problems.set(host.id, hello ? `Its ah speaks runner protocol ${hello.protocol.min}–${hello.protocol.max}, this one ${RUNNER_PROTOCOL.min}–${RUNNER_PROTOCOL.max}. Update the older one.` : 'It connected without saying what it is.');
        this.changed();
        return ws.close(CLOSE.incompatible, `this hub speaks runner protocol ${RUNNER_PROTOCOL.min}-${RUNNER_PROTOCOL.max}; update the older side`);
      }
      void this.store.connected(host.id, hello.info).then(
        (generation) => this.open(ws, host, generation, protocol),
        () => ws.close(CLOSE.revoked, 'revoked'),
      );
    });
  }

  private open(ws: WebSocket, host: HostRow, generation: number, protocol: number): void {
    // Closed, revoked or overtaken while its row was written.
    if (ws.readyState !== ws.OPEN) return;
    if (this.store.get(host.id)?.revokedAt) return ws.close(CLOSE.revoked, 'revoked');
    const prior = this.links.get(host.id);
    if (prior && prior.generation > generation) return ws.close(CLOSE.replaced, 'replaced');
    const link: Link = { ws, generation, calls: new Map() };
    this.links.set(host.id, link);
    this.problems.delete(host.id);
    if (prior) {
      this.lose(prior);
      prior.ws.close(CLOSE.replaced, 'replaced');
    }
    let heard = Date.now();
    const ping = setInterval(() => {
      if (Date.now() - heard > PING_MS * 2.5) return ws.terminate();
      ws.ping();
    }, PING_MS);
    ws.on('pong', () => (heard = Date.now()));
    ws.on('message', (raw, binary) => {
      heard = Date.now();
      // Late frames of a connection that was replaced say nothing any more.
      if (binary || this.links.get(host.id) !== link) return;
      const f = parseFrame(raw.toString());
      if (f?.t !== 'result' || typeof f.id !== 'string' || typeof f.status !== 'number') return;
      const call = link.calls.get(f.id);
      link.calls.delete(f.id);
      call?.done(f as unknown as Result);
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

  private tell(link: Link, frame: ToRunner): void {
    link.ws.send(JSON.stringify(frame));
  }

  private lose(link: Link): void {
    for (const c of link.calls.values()) c.lost();
    link.calls.clear();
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
      this.tell(link, { t: 'call', id: call, op, args });
    });
  }

  /** Revoked: its sockets close now. */
  drop(id: string): void {
    this.links.get(id)?.ws.close(CLOSE.revoked, 'revoked');
  }

  close(): void {
    for (const l of this.links.values()) l.ws.close(1001, 'server shutting down');
  }
}
