// Settings → Version on a hub, for every machine of its House (#763). The hub updates itself
// first: a newer hub works with older hosts (the runner protocol and per-host features allow
// mixed versions), an older one may not understand a newer host. Once it's back and its own
// watchdog says the update took, it asks each joined host to update to the very commit it moved
// to, all at once. Each host runs its own update (hosts/execute.ts `update`): it fetches from its
// own GitHub, builds and restarts under its own watchdog, or refuses. The hub sends no code.
//
// What each host made of it comes back as it reconnects: its commit is the one asked for, or its
// last update says it went back and why. A host that's away is asked when it's back. The record
// (house-update.json in the state directory) lasts across the hub's own restart, which is the
// first thing an update does.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostInfo, HostLastUpdate } from './hosts/protocol.ts';
import type { LastUpdate } from './update.ts';

/**
 * Where one host is: not asked yet (away, or the hub still restarting), asked, restarting into
 * the update, running it; or it refused, its build failed, its new server didn't start and it
 * went back, or its ah is from before House updates and is updated by hand.
 */
export type HostPhase = 'waiting' | 'asked' | 'updating' | 'updated' | 'refused' | 'failed' | 'rolled_back' | 'by_hand';
export type HostUpdate = { phase: HostPhase; at: number; reason: string | null; code: string | null };

/** The hub's own part: restarting into the update, back and running it, or its update didn't take (then no host is asked). */
export type HubPhase = 'updating' | 'updated' | 'failed';
export type HouseRecord = { to: string; startedAt: number; hub: HubPhase; hosts: Record<string, HostUpdate> };

export type Machine = { id: string; name: string; online: boolean; info: HostInfo | null };

export type HouseDeps = {
  stateDir: string;
  /** How the hub's own last update went (update.ts). */
  hubLast: () => LastUpdate | null;
  /** The joined hosts, as the hub knows them now. */
  machines: () => Machine[];
  call: (id: string, op: string, args: unknown, ms: number) => Promise<{ status: number; body: unknown }>;
  /** Told when what Version shows changed. */
  changed: () => void;
  /** How often the hub looks at its own update, or asks a host about its, while that watchdog decides (ms). */
  pollMs?: number;
};

/** What Version shows of the House: each joined host, the commit it runs, and its part in the last House update. */
export type HouseView = {
  house: { to: string; startedAt: number; hub: HubPhase } | null;
  hosts: Array<{ id: string; name: string; online: boolean; os: string; commit: string | null; version: string | null; updates: boolean | null; update: HostUpdate | null }>;
};

/** A host's build can take as long as the hub's own (update.ts BUILD_OPTS), and its fetch more. */
const ASK_MS = 20 * 60_000;
const ENDED = new Set(['updated', 'rolled_back', 'rollback_failed', 'interrupted']);
const WENT_BACK = new Set(['rolled_back', 'rollback_failed', 'interrupted']);
/** A watchdog still deciding: its server came up and must keep answering, or it's going back. */
const DECIDING = new Set(['restarting', 'failed']);
const LOOK_MS = 20_000;
const BY_HAND = "Its ah is from before a House could update it: run ah update there once, and Version covers it after that.";

const cut = (s: unknown) => (typeof s === 'string' ? s.slice(-4000) : null);

export class HouseUpdate {
  private d: HouseDeps;
  private rec: HouseRecord | null;
  private asking = new Set<string>();
  private watching: ReturnType<typeof setInterval> | null = null;
  /** Hosts back while their own watchdog still decides: asked until it says. */
  private polling = new Map<string, ReturnType<typeof setInterval>>();

  constructor(d: HouseDeps) {
    this.d = d;
    this.rec = this.read();
  }

  private get file(): string {
    return join(this.d.stateDir, 'house-update.json');
  }

  private read(): HouseRecord | null {
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8')) as HouseRecord;
      return typeof v?.to === 'string' && v.hosts && typeof v.hosts === 'object' ? v : null;
    } catch {
      return null;
    }
  }

  private write(): void {
    if (!this.rec) return;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.rec, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.d.changed();
  }

  private mark(id: string, phase: HostPhase, reason: string | null = null, code: string | null = null): void {
    if (!this.rec?.hosts[id]) return;
    this.rec.hosts[id] = { phase, at: Date.now(), reason, code };
    this.write();
  }

  /**
   * A House update starts: the hub moved to `to` and its watchdog restarts it (`restarting`), or
   * it already runs `to`. Every joined host is in it; none is asked before the hub is back.
   * Nothing to record without joined hosts.
   */
  begin(to: string, restarting: boolean): void {
    const machines = this.d.machines();
    if (!machines.length) return;
    this.rec = { to, startedAt: Date.now(), hub: restarting ? 'updating' : 'updated', hosts: Object.fromEntries(machines.map((m) => [m.id, { phase: 'waiting', at: Date.now(), reason: null, code: null }])) };
    this.write();
    if (!restarting) this.go();
  }

  /** At startup: an update this hub restarted in the middle of carries on once its own watchdog says how it went. */
  resume(): void {
    if (!this.rec || this.rec.hub !== 'updating' || this.watching) {
      if (this.rec?.hub === 'updated') this.go();
      return;
    }
    const look = async () => {
      const rec = this.rec;
      if (!rec || rec.hub !== 'updating') return this.stopWatching();
      const last = this.d.hubLast();
      if (!last || last.to !== rec.to || !ENDED.has(last.phase)) return;
      this.stopWatching();
      // Its watchdog says so only once the server it restarted into kept answering.
      if (last.phase === 'updated') {
        rec.hub = 'updated';
        this.write();
        this.go();
      } else {
        // The hub went back to what it ran: no host is asked to go where it couldn't.
        rec.hub = 'failed';
        this.write();
      }
    };
    this.watching = setInterval(() => void look().catch((err) => console.error('house update:', err)), this.d.pollMs ?? 2000);
    this.watching.unref();
    void look().catch((err) => console.error('house update:', err));
  }

  private stopWatching(): void {
    if (this.watching) clearInterval(this.watching);
    this.watching = null;
  }

  /** The hub is running the update: every host that's here now is asked, together. */
  private go(): void {
    for (const id of Object.keys(this.rec?.hosts ?? {})) void this.settle(id);
  }

  /** A host connected (or reconnected, after its own restart): what it says settles it, or it's asked now. */
  connected(id: string): void {
    void this.settle(id);
  }

  /** `now`: what it says now when asked (lastUpdate), over what it said as it connected. */
  private async settle(id: string, now?: { commit: string | null; lastUpdate: HostLastUpdate | null }): Promise<void> {
    const rec = this.rec;
    const was = rec?.hosts[id];
    if (!rec || !was || rec.hub !== 'updated') return;
    const m = this.d.machines().find((x) => x.id === id);
    if (!m?.online) return;
    const commit = now ? now.commit : m.info?.commit;
    const last = now ? now.lastUpdate : m.info?.lastUpdate;
    // Back, and its own watchdog still deciding: on the update and to keep answering, or going
    // back (its old server is up again before it says so). It says once it knows, when asked.
    if (was.phase !== 'waiting' && last?.to === rec.to && DECIDING.has(last.phase)) {
      if (was.phase !== 'updating') this.mark(id, 'updating');
      return this.poll(id, rec);
    }
    if (commit === rec.to) {
      if (was.phase !== 'updated') this.mark(id, 'updated');
      return;
    }
    // Asked, and back without it: its own watchdog put it back, and says why. Even after it came
    // up on the update once: a new server that stops within its watchdog's settling is undone.
    if ((was.phase === 'updating' || was.phase === 'asked' || was.phase === 'updated') && last?.to === rec.to && WENT_BACK.has(last.phase)) {
      return this.mark(id, last.phase === 'rolled_back' ? 'rolled_back' : 'failed', last.reason ?? `Its update ${last.phase === 'interrupted' ? 'was interrupted' : "didn't start, and going back didn't finish either"}.`, last.phase);
    }
    // Asked once per House update; again only when an ask was cut off before it was answered.
    if ((was.phase !== 'waiting' && was.phase !== 'asked') || this.asking.has(id)) return;
    this.asking.add(id);
    try {
      this.mark(id, 'asked');
      const out = await this.d.call(id, 'update', { to: rec.to }, ASK_MS);
      if (this.rec !== rec) return;
      const body = (out.body ?? {}) as Record<string, unknown>;
      const code = typeof body.code === 'string' ? body.code : null;
      if (out.status === 200) this.mark(id, body.restarting === true ? 'updating' : 'updated');
      else if (out.status === 501 && code === 'unsupported_on_host') this.mark(id, 'by_hand', BY_HAND, code);
      else if (code === 'build_failed') this.mark(id, 'failed', cut(body.error), code);
      else this.mark(id, 'refused', cut(body.error) ?? `It answered ${out.status}.`, code);
    } catch (err) {
      // Gone before it answered: what it says when it's back settles it.
      if (this.rec === rec && rec.hosts[id]?.phase === 'asked') this.mark(id, 'asked', `No answer yet: ${(err as Error).message}`);
    } finally {
      this.asking.delete(id);
    }
  }

  /** Ask a host how its update went until its watchdog has said; a host before `lastUpdate` is settled by its commit. */
  private poll(id: string, rec: HouseRecord): void {
    if (this.polling.has(id)) return;
    const stop = () => (clearInterval(this.polling.get(id)), this.polling.delete(id));
    let asking = false;
    const look = async () => {
      if (asking) return;
      if (this.rec !== rec || !this.d.machines().find((x) => x.id === id)?.online) return stop();
      asking = true;
      try {
        const out = await this.d.call(id, 'lastUpdate', {}, LOOK_MS);
        const body = (out.body ?? {}) as { commit?: string | null; lastUpdate?: HostLastUpdate | null };
        if (out.status !== 200) {
          stop();
          // It can't say: what it runs is all there is to go by.
          return void (this.d.machines().find((x) => x.id === id)?.info?.commit === rec.to && this.mark(id, 'updated'));
        }
        if (body.lastUpdate && DECIDING.has(body.lastUpdate.phase) && body.lastUpdate.to === rec.to) return;
        stop();
        await this.settle(id, { commit: body.commit ?? null, lastUpdate: body.lastUpdate ?? null });
      } catch {
        // Not answering now: asked again, or settled as it reconnects.
      } finally {
        asking = false;
      }
    };
    const timer = setInterval(() => void look(), this.d.pollMs ?? 3000);
    timer.unref();
    this.polling.set(id, timer);
  }

  view(): HouseView {
    const rec = this.rec;
    return {
      house: rec && { to: rec.to, startedAt: rec.startedAt, hub: rec.hub },
      hosts: this.d.machines().map((m) => ({
        id: m.id,
        name: m.name,
        online: m.online,
        os: m.info?.os ?? '',
        commit: m.info?.commit ?? null,
        version: m.info?.version ?? null,
        updates: m.info?.updates ?? null,
        update: rec?.hosts[m.id] ?? null,
      })),
    };
  }

  close(): void {
    this.stopWatching();
    for (const t of this.polling.values()) clearInterval(t);
    this.polling.clear();
  }
}
