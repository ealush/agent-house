// The sessions of this House that run on another host, seen from the hub
// (docs/spec/20-one-house.md, HSE-3): starting one there, what's known of them, and turning a
// request about one into an operation its host runs. The hub decides (supervision, Spaces,
// order); the host does. Nothing here reads a path, a window or a transcript of this machine.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex, Readable } from 'node:stream';
import { createWebSocketStream, type WebSocket } from 'ws';
import type { PrismaClient } from '../../generated/prisma/client.ts';
import { DomainError } from '../errors.ts';
import { askerOf, actorUid, HttpError, MESSAGE_BODY, readBody, send } from '../http.ts';
import { type Registry, type SessionRecord } from '../registry.ts';
import type { HistoryItem, WindowView } from '../sessions.ts';
import type { ControlAction } from '../supervision.ts';
import { answerOf, fingerprint, NotAsked, type Launches, type LaunchRow } from './launches.ts';
import { forOlderHost, wrapMessage, type MessageFrom } from '../envelope.ts';
import { supervisionOf, type HouseRole } from '../supervision.ts';
import { vouched } from './asks.ts';
import { lacking } from './offers.ts';
import { ALIAS_BASE, aliasOf, asked, has, hostRoute, isAlias, windowRoute, type Decided, type Needs, type Operation } from './operations.ts';
import { deliver, drawn, joinSockets, toResponse } from './pipe.ts';
import { summed, type Interrupted, type InterruptedSession, type InterruptionsState } from '../interruptions.ts';
import type { SearchParams, SearchResponse } from '../search.ts';
import { WENT, type OwnAsk } from '../jobs/turn.ts';
import { parseInventory, parseOwn, statusOf, type Inventory, type Said } from './protocol.ts';
import type { Transcript } from '../review/service.ts';
import type { RepoTools } from '../sidechat.ts';
import { HostError, type HostRow, type HostStore } from './store.ts';
import type { HostLinks } from './hub.ts';
import type { Readers } from './reading.ts';
import { effectiveYours, markYours, withYoursMeta, yoursFromMeta } from '../yours.ts';

/** A start takes as long as a worktree and its setup do. */
const START_MS = 90_000;
/** A fork waits for its parent's turn to end, up to two minutes, and then starts like any. */
const MAKE_MS = 210_000;
/** A launch kept for one that another session made. Its host knows it by the uid it was given. */
const MAKE = 'make:';
/** What ran on a host is kept for while it's away, at most this often. */
const KEEP_EVERY_MS = 5_000;
/** How long what a checkout is a clone of holds. */
const NAMES_MS = 10 * 60_000;

export type ElsewhereDeps = {
  db: PrismaClient;
  hosts: HostStore;
  links: HostLinks;
  launches: Launches;
  registry: Registry;
  readers: Readers;
  audit: (req: IncomingMessage, event: string, detail?: Record<string, unknown>) => void;
  assertControl: (actor: string | null, uid: string, action: ControlAction) => Decided['mode'];
  spaceOf: (uid: string) => string | null;
  /** Whether that subagent's transcript is on this machine. */
  subagentHere: (ref: string) => Promise<boolean>;
  /** Whether that continuation (`lk-…`) was made on this machine. */
  linkHere: (id: string) => Promise<boolean>;
  /** This ah's own presets, with their models. */
  presets: () => Promise<Parameters<typeof lacking>[2]>;
  draftOf: (uid: string) => { text: string; at: number } | null;
  /** What this House keeps of a session made from that one (Core.madeFrom). */
  madeFrom: (rec: SessionRecord, how: NonNullable<Operation['makes']>) => Record<string, unknown>;
  /** A session goes on under a new uid: what's kept of the old one here follows. */
  replaced: (oldUid: string, newUid: string) => Promise<void>;
  /** A Chief of Staff runs there now: what wakes it is set up. */
  chiefUp: (uid: string, space: string | null) => void;
  /** Some there were cut off just now: said here too. */
  interrupted: (incident: string, list: InterruptedSession[], reviving: boolean, host: string) => void;
  /** Something here changed: the clients are told. */
  changed: () => void;
};

/** Conversations of one host looked through, the latest first. */
const SEARCH_MAX = 2000;
/** How long the hub waits for a host's search; the host stops it then. */
export const HUB_WAITS_MS = 5000;
/** A host that didn't answer a search in time, as people read it after its name. */
export const TOOK_TOO_LONG = 'took too long to answer';

/** Its attached shell's number, beside its own among a host's aliases. */
const shellKey = (uid: string) => `${uid}/terminal`;

/** As much of it as a close frame holds: 123 bytes, not characters. */
const reason = (s: string) => new TextDecoder().decode(Buffer.from(s).subarray(0, 120)).replace(/\uFFFD+$/, '');

type Known = Inventory & { aliases: Map<string, string> };
type Reply = { status: number; body: unknown };

const refusal = (r: Reply): DomainError => {
  const b = (r.body ?? {}) as { error?: unknown; code?: unknown };
  return new HostError(r.status, typeof b.error === 'string' ? b.error : 'that host refused', typeof b.code === 'string' ? b.code : undefined);
};

/** Kept in `map` as its latest, and only so many of them: a host names as many as it likes. */
function latest(map: Map<string, string>, key: string, value: string): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > 5000) map.delete(map.keys().next().value!);
}

/** Who asks, as this ah found it, for a machine that has to take its word. Neither a person nor open: that machine doesn't know them. What `open` counts for is that machine's to say (`ownerKnown`, http.ts). */
const whoAsks = (req: IncomingMessage, person: boolean, device: string | null) => (person ? { person: true, ...(device ? { device } : {}) } : askerOf(req).kind === 'open' ? { open: true } : {});

export class Elsewhere {
  private d: ElsewhereDeps;
  /** What a host claimed of another's, said once in the log. */
  private refused = new Set<string>();
  private known = new Map<string, Known>();
  /** Kept in the database for while the host is away: what, when last, and what's waiting to be. */
  private kept = new Map<string, { which: string; at: number; later: NodeJS.Timeout | null }>();
  /** Sessions being asked of a host right now: no list it sent before can say they ended. */
  private asking = new Set<string>();
  private settling = new Set<string>();
  /** Asked to settle again while that was going on. */
  private unsettled = new Set<string>();
  private writing = new Map<string, Promise<void>>();

  constructor(deps: ElsewhereDeps) {
    this.d = deps;
  }

  /** What each host ran when it last said, so its sessions are listed before it's back. */
  async load(): Promise<void> {
    await this.d.launches.prune();
    for (const h of this.d.hosts.list()) {
      if (h.kind !== 'runner') continue;
      const row = await this.d.db.host.findUnique({ where: { id: h.id }, select: { inventoryJson: true } });
      let said: Inventory | null = null;
      try {
        said = row?.inventoryJson ? parseInventory(JSON.parse(row.inventoryJson)) : null;
      } catch {}
      if (said) this.known.set(h.id, { ...said, aliases: await this.aliases(h.id, said) });
    }
  }

  // ---------- what's known

  /** Its windows' numbers here. Made before they're shown, and never given to another. */
  private async aliases(hostId: string, said: Inventory): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const before = this.known.get(hostId);
    for (const w of said.windows) {
      const was = before?.epoch === said.epoch && before.windows.find((x) => x.uid === w.uid)?.id === w.id ? before.aliases.get(w.uid) : undefined;
      out.set(w.uid, was ?? (await this.alias(hostId, said.epoch, w.id, w.uid)));
      const shell = (w.terminal as { id?: unknown } | null | undefined)?.id;
      if (typeof shell === 'string' && /^@\d{1,9}$/.test(shell)) out.set(shellKey(w.uid), await this.alias(hostId, said.epoch, shell, w.uid));
    }
    return out;
  }

  private async alias(hostId: string, epoch: string, windowId: string, uid: string): Promise<string> {
    const key = [hostId, epoch, windowId, uid].join('/');
    const row = await this.d.db.remoteWindow.upsert({ where: { key }, create: { key, hostId, uid }, update: {} });
    return aliasOf(row.n);
  }

  /** A host said what it runs. It's the authority on that, and on nothing else. */
  async inventory(hostId: string, said: Inventory, current: () => boolean = () => true): Promise<void> {
    const host = this.d.hosts.get(hostId);
    if (!host || host.revokedAt) return;
    // A uid that's some other host's session isn't this one's to describe.
    const windows = said.windows.filter((w) => {
      const rec = this.d.registry.get(w.uid);
      if (!rec || rec.hostId === hostId) return true;
      if (!this.refused.has(`${hostId}/${w.uid}`)) console.warn(`host ${host.name}: said it runs ${w.uid}, which is another host's session`);
      this.refused.add(`${hostId}/${w.uid}`);
      return false;
    });
    const mine = { ...said, windows };
    const aliases = await this.aliases(hostId, mine);
    const open = new Set((await this.d.launches.open(hostId)).map((l) => l.uid));
    // Let go or joined again while that was looked up: that connection has no say any more.
    if (host.revokedAt || !current()) return;
    const before = new Set(this.cutOff(hostId).map((s) => s.incident));
    this.known.set(hostId, { ...mine, aliases });
    for (const w of windows as unknown as WindowView[]) {
      const before = this.d.registry.get(w.uid)?.lifecycle;
      this.d.registry.elsewhere(hostId, w.uid, {
        host: host.name,
        harness: w.agent ?? this.d.registry.get(w.uid)?.harness ?? 'shell',
        harnessId: w.harnessId ?? undefined,
        cwd: w.cwd,
        model: w.model ?? undefined,
        title: w.title,
        status: w.status,
        lifecycle: 'live',
        tmux: { session: w.session, windowId: aliases.get(w.uid)! },
        lastActivityAt: w.activity,
        createdAt: w.createdAt,
        // Not one this ah asked for: shown, and given nothing it could ask for here (asks.ts).
        ...(this.d.registry.get(w.uid) ? {} : { meta: { 'ah.stranger': true } }),
      });
      const sup = supervisionOf(this.d.registry.get(w.uid)?.meta);
      if (sup?.role === 'chief' && before !== 'live') this.d.chiefUp(w.uid, sup.space ?? this.d.spaceOf(w.uid));
      if (w.continued?.linkId) this.link(w.continued.linkId, w.uid);
      await this.follow(w.uid);
    }
    this.d.registry.endElsewhere(hostId, new Set([...windows.map((w) => w.uid), ...said.starting]), new Set([...open, ...this.asking]));
    this.sayCutOff(host, before);
    await this.keep(hostId, mine);
    this.d.changed();
  }

  /** Sessions there that were cut off and haven't come back, each incident under a name of its own here. */
  private cutOff(hostId: string): Array<InterruptedSession & { reviving: boolean }> {
    return (this.known.get(hostId)?.past ?? []).flatMap((p) => {
      const rec = p.interrupted && this.d.registry.get(p.uid);
      if (!rec || rec.hostId !== hostId || rec.lifecycle !== 'ended') return [];
      return [{ ...p.interrupted!, incident: `${hostId}-${p.interrupted!.incident}`, uid: rec.id, title: rec.title, harness: rec.harness, cwd: rec.cwd }];
    });
  }

  /** Told once: not what it said before, and not what's old by now (a host back after a week), by the clock it was noted by: that host's. */
  private sayCutOff(host: HostRow, before: ReadonlySet<string>): void {
    const fresh = new Map<string, Array<InterruptedSession & { reviving: boolean }>>();
    const now = this.known.get(host.id)?.now ?? Date.now() / 1000;
    for (const s of this.cutOff(host.id)) if (!before.has(s.incident) && now - s.at < 3600) fresh.set(s.incident, [...(fresh.get(s.incident) ?? []), s]);
    for (const [incident, list] of fresh) this.d.interrupted(incident, list, list.some((s) => s.reviving && !s.failed), host.name);
  }

  interruptions(): Array<InterruptedSession & { reviving: boolean }> {
    return [...this.known.keys()].filter((id) => !this.d.hosts.get(id)?.revokedAt).flatMap((id) => this.cutOff(id));
  }

  /** Forgets these, on the hosts they're of. How many were; one that's away refuses, when it's all that was asked. */
  async dismiss(uids: string[]): Promise<number> {
    const by = new Map<string, string[]>();
    for (const uid of uids) {
      const { hostId } = this.d.registry.get(uid)!;
      by.set(hostId!, [...(by.get(hostId!) ?? []), uid]);
    }
    let n = 0;
    let away: unknown = null;
    for (const [hostId, list] of by) {
      try {
        this.reachable(this.d.registry.get(list[0])!);
        const reply = await this.d.links.call(hostId, 'host', { method: 'POST', path: '/api/interruptions/dismiss', query: '', body: JSON.stringify({ uids: list }) });
        if (reply.status >= 400) throw refusal(reply);
        n += Number((reply.body as { dismissed?: unknown } | null)?.dismissed) || 0;
      } catch (err) {
        away = err;
      }
    }
    if (!n && away) throw away;
    return n;
  }

  /**
   * Keeps it for while that host is away and this hub restarts: at once when which sessions run
   * changed, and the rest (what they're doing) at most every few seconds, the last word included.
   */
  private async keep(hostId: string, mine: Inventory): Promise<void> {
    const which = JSON.stringify([mine.epoch, mine.windows.map((w) => [w.uid, w.id])]);
    const was = this.kept.get(hostId);
    const wait = was?.which === which ? was.at + KEEP_EVERY_MS - Date.now() : 0;
    if (wait <= 0) return await this.write(hostId);
    was!.later ??= setTimeout(() => void this.write(hostId).catch((err) => console.error('hosts: keeping what one runs:', err)), wait).unref();
  }

  /** One at a time for each host, each the latest: an older word is never written over a newer one. */
  private write(hostId: string): Promise<void> {
    const was = this.kept.get(hostId);
    if (was?.later) clearTimeout(was.later);
    if (was) was.later = null;
    const next = (this.writing.get(hostId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const { aliases: _, ...mine } = this.known.get(hostId) ?? { aliases: null };
      if (!('windows' in mine)) return void this.kept.delete(hostId);
      const which = JSON.stringify([mine.epoch, mine.windows.map((w) => [w.uid, w.id])]);
      this.kept.set(hostId, { which, at: Date.now(), later: this.kept.get(hostId)?.later ?? null });
      try {
        await this.d.db.host.update({ where: { id: hostId }, data: { inventoryJson: JSON.stringify(mine) } });
      } catch (err) {
        // Not kept: the next word of it is written, whatever it says.
        const k = this.kept.get(hostId);
        if (k) k.which = '';
        throw err;
      }
    });
    this.writing.set(hostId, next);
    return next;
  }

  /** What was waiting to be kept, or being kept, as this hub stops. */
  async settled(): Promise<void> {
    for (const [id, k] of this.kept) if (k.later || !k.which) void this.write(id).catch(() => {});
    await Promise.allSettled(this.writing.values());
  }

  /** What its host is told a session is: its role, whom it reports to, its Space. */
  private house(uid: string): HouseRole | null {
    const s = supervisionOf(this.d.registry.get(uid)?.meta);
    const space = s?.space ?? this.d.spaceOf(uid);
    return s?.role || s?.managedBy || space ? { ...(s?.role ? { role: s.role } : {}), ...(s?.managedBy ? { managedBy: s.managedBy } : {}), ...(space ? { space } : {}) } : null;
  }

  private hostView(hostId: string | undefined) {
    const h = hostId ? this.d.hosts.get(hostId) : undefined;
    if (!h) return null;
    const { id, name, online, lastSeenAt } = this.d.links.view(h);
    return { id, name, online, lastSeenAt };
  }

  /** As lists show them, beside this machine's own: running ones, and ones that ended. */
  views(): { windows: WindowView[]; history: HistoryItem[]; interruptions: InterruptionsState } {
    const windows: WindowView[] = [];
    for (const [hostId, known] of this.known) {
      const host = this.hostView(hostId);
      if (!host || this.d.hosts.get(hostId)?.revokedAt) continue;
      for (const w of known.windows as unknown as WindowView[]) {
        const rec = this.d.registry.get(w.uid);
        if (rec?.hostId !== hostId || rec.lifecycle !== 'live') continue;
        const { space: _space, supervision: _sup, terminal, ...own } = w;
        const shell = known.aliases.get(shellKey(w.uid));
        const space = this.d.spaceOf(w.uid);
        const supervision = supervisionOf(rec.meta) ?? undefined;
        const order = rec.meta['ah.order'];
        const yours = [yoursFromMeta(rec.meta), typeof own.yours === 'number' ? own.yours : undefined, effectiveYours(undefined, own as WindowView)].filter((v): v is number => v !== undefined).sort((a, b) => a - b)[0];
        if (yours !== undefined && yoursFromMeta(rec.meta) === undefined) markYours(this.d.registry, w.uid, yours);
        windows.push({
          ...own,
          id: known.aliases.get(w.uid)!,
          order: typeof order === 'number' ? order : null,
          pinned: rec.meta['ah.pinned'] === true,
          terminal: terminal && shell ? { ...terminal, id: shell } : null,
          ...(space ? { space } : {}),
          ...(supervision ? { supervision } : {}),
          ...(yours !== undefined ? { yours } : {}),
          ...(supervision?.managedBy ? { chief: supervision.managedBy } : {}),
          draft: this.d.draftOf(w.uid),
          ...(host.online ? {} : { viewers: 0, devices: [] }),
          host,
        });
      }
    }
    const history = this.d.registry
      .everywhere()
      .filter((r) => !this.d.registry.isLocal(r) && (r.lifecycle === 'ended' || r.lifecycle === 'unavailable'))
      .map((r) => this.past(r));
    const cut = this.interruptions();
    const reviving = new Set(cut.filter((s) => s.reviving).map((s) => s.uid));
    return { windows, history, interruptions: summed(cut, (s) => reviving.has(s.uid)) };
  }

  private past(r: SessionRecord): HistoryItem {
    const space = this.d.spaceOf(r.id);
    const said = this.known.get(r.hostId!)?.past?.find((p) => p.uid === r.id);
    const { queued: _q, reviving: _r, ...cut } = said?.interrupted ?? {};
    return {
      ref: r.id,
      kind: 'ended',
      harness: r.harness,
      harnessId: r.harnessId ?? null,
      title: r.title,
      cwd: r.cwd,
      project: r.cwd.split('/').filter(Boolean).pop() ?? r.cwd,
      ...(space ? { space } : {}),
      model: r.model ?? null,
      at: r.endedAt ?? r.lastActivityAt,
      pinned: r.meta['ah.pinned'] === true,
      worktree: said?.worktree ?? null,
      fork: said?.fork ?? null,
      continued: said?.continued ?? null,
      ...(said?.interrupted && r.lifecycle === 'ended' ? { interrupted: { ...(cut as Interrupted), incident: `${r.hostId}-${said.interrupted.incident}` } } : {}),
      host: this.hostView(r.hostId),
    };
  }

  // ---------- starting one

  /**
   * Starts a session on the host that was named, once. Not there, draining or unknown is an
   * error; it's never started anywhere else. When the answer is lost it's `launch_uncertain`,
   * settled from the host's own record of it once it's back.
   */
  async start(o: { log: (event: string, detail: Record<string, unknown>) => void; hostId: string; requestId: string; /** One it was given already. */ uid?: string; fingerprint: string; actor: string | null; /** A person signed in starts it (`byPerson`, http.ts). */ person?: boolean; body: Record<string, unknown>; meta: (uid: string) => Record<string, unknown>; beforeStart?: (meta: Record<string, unknown>) => Promise<void> }): Promise<Record<string, unknown>> {
    const uid = o.uid ?? this.d.registry.freshId();
    return this.d.launches.once(
      { requestId: o.requestId, uid, hostId: o.hostId, fingerprint: o.fingerprint },
      async () => {
        const host = this.ready(o.hostId);
        // By its own word, before anything is written down or asked: not found out on its screen.
        const no = host.info && lacking({ name: host.name, agents: host.info.agents, presets: host.info.presets }, { ...o.body, preset: String(o.body.preset) }, await this.d.presets());
        if (no) throw new NotAsked(400, no, 'not_on_host');
        const meta = o.meta(uid);
        if (supervisionOf(meta)?.role === 'chief' && this.d.links.protocol(o.hostId) < 2) throw new NotAsked(501, `${host.name} runs an older ah, where a Chief of Staff can't work: update it`, 'unsupported_on_host');
        if (o.beforeStart) await o.beforeStart(meta);
        const label = typeof o.body.label === 'string' && o.body.label.trim();
        this.asking.add(uid);
        let reply: Reply;
        try {
          this.d.registry.elsewhere(o.hostId, uid, { host: host.name, harness: String(o.body.preset), cwd: String(o.body.cwd), title: label || String(o.body.preset), status: 'busy', lifecycle: 'starting', lastActivityAt: Math.floor(Date.now() / 1000), meta });
          // Written down before it's asked: a hub that stops now knows what it was about to do.
          await this.d.registry.written(uid).catch(() => {
            throw new NotAsked(503, 'this ah couldn’t save the session, so nothing was started: try again', 'not_saved');
          });
          // Again: it may have been drained or let go while that was written.
          this.ready(o.hostId);
          reply = await this.d.links.call(o.hostId, 'start', { requestId: o.requestId, uid, actor: o.actor, mode: 'control', ...(o.person ? { person: true } : {}), body: o.body, house: this.house(uid) }, START_MS);
        } catch (err) {
          if (err instanceof HostError && err.code === 'host_lost') throw this.unknown(o.hostId, `${host.name} stopped answering while starting this. ah will find out whether it did when it's back, and won't start it again.`);
          this.d.registry.remove(uid);
          throw err instanceof HostError ? new NotAsked(err.status, err.message, err.code) : err;
        } finally {
          this.asking.delete(uid);
        }
        if (reply.status !== 201) {
          const no = refusal(reply);
          // It may have: it's asked about, as when the answer is lost.
          if (no.code === 'launch_uncertain') throw this.unknown(o.hostId, no.message);
          this.d.registry.remove(uid);
          throw no;
        }
        // It runs there from here on: what fails now is only this ah's note of it.
        const result = await this.result(o.hostId, uid, reply.body).catch((err) => {
          console.error(`${uid} started on ${host.name}, and couldn't be written down:`, (err as Error).message);
          throw this.unknown(o.hostId, `It started on ${host.name}, and this ah couldn't write that down. It asks again, and won't start it again.`);
        });
        o.log('session.create', { uid, host: o.hostId, preset: o.body.preset, cwd: o.body.cwd });
        return result;
      },
      (row) => this.settle(row),
    );
  }

  /** Refuses what a host's ah is too old for, before it's asked. */
  private able(host: HostRow | undefined, needs: Needs | undefined): void {
    if (host && needs && !has(host.info?.features, needs)) throw new HttpError(501, `${host.name} runs an older ah that doesn't have ${needs.what} yet. Update it in Settings → Version, or with \`ah update\` there.`, 'unsupported_on_host');
  }

  private ready(hostId: string): HostRow {
    const host = this.d.hosts.get(hostId);
    if (!host || host.revokedAt) throw new NotAsked(404, 'no such host', 'host_not_found');
    if (host.draining) throw new NotAsked(409, `${host.name} is draining: it takes no new sessions`, 'host_draining');
    if (!this.d.links.online(hostId)) throw new NotAsked(503, `${host.name} is unavailable. Nothing was started.`, 'host_unavailable');
    return host;
  }

  /** What a host answered to a start, as clients know it: the window by its number here. */
  private async result(hostId: string, uid: string, body: unknown): Promise<Record<string, unknown>> {
    const b = (body ?? {}) as Record<string, unknown>;
    return { ...(await this.named(hostId, uid, b)), uid, hostId };
  }

  /** `named`, for what was done already: without its window numbers when they can't be kept, never a failure. */
  private async shown(hostId: string, uid: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.named(hostId, uid, body).catch((err) => {
      console.error(`${uid}: its window's number here couldn't be kept:`, (err as Error).message);
      const { id: _id, windowId: _window, terminal: _terminal, ...rest } = body;
      return rest;
    });
  }

  /** Window numbers in an answer, as this hub's. Only a session's own: any other is dropped. */
  private async named(hostId: string, uid: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const out = { ...body };
    for (const k of ['id', 'windowId']) {
      const v = out[k];
      if (typeof v !== 'string' || !/^@\d+$/.test(v)) continue;
      out[k] = await this.alias(hostId, this.known.get(hostId)?.epoch ?? '', v, uid);
    }
    if (out.terminal && typeof out.terminal === 'object') out.terminal = await this.named(hostId, uid, out.terminal as Record<string, unknown>);
    return out;
  }

  /** A launch whose end isn't known: asked of the host it went to. */
  private async settle(row: LaunchRow): Promise<Record<string, unknown>> {
    const host = this.d.hosts.get(row.hostId);
    const uncertain = () => new HostError(504, `${host?.name ?? 'That host'} hasn't said whether this started. ah asks when it's back, and won't start it again.`, 'launch_uncertain');
    if (!host || !this.d.links.online(row.hostId)) throw uncertain();
    const makes = row.requestId.startsWith(MAKE);
    const reply = await this.d.links.call(row.hostId, 'receipt', { requestId: makes ? row.uid : row.requestId }).catch(() => null);
    const said = reply?.status === 200 ? (reply.body as { state?: string; status?: number | null; result?: Record<string, unknown> }) : null;
    if (said?.state === 'started') {
      const result = await (makes ? this.made(row.hostId, row.uid, said.result) : this.result(row.hostId, row.uid, said.result)).catch(() => null);
      if (!result || !(await this.d.launches.mark(row.requestId, 'started', 201, result).then(() => true, () => false))) throw uncertain();
      const open = (await this.d.launches.open(row.hostId)).map((l) => l.uid);
      const known = this.known.get(row.hostId);
      // It started, and may have ended since: the host's last word on what runs decides.
      if (known) this.d.registry.endElsewhere(row.hostId, new Set([...known.windows.map((w) => w.uid), ...known.starting]), new Set([...open, ...this.asking]));
      this.d.changed();
      return result;
    }
    if (said?.state === 'failed' || said?.state === 'none') {
      const why = said.state === 'none' ? { error: `it never reached ${host.name}`, code: 'never_started' } : (said.result ?? {});
      const status = said.state === 'none' ? 503 : statusOf(said.status, 500);
      await this.d.launches.mark(row.requestId, 'failed', status, why);
      this.d.registry.remove(row.uid);
      this.d.changed();
      return answerOf({ ...row, state: 'failed', status, result: why });
    }
    throw uncertain();
  }

  /** A host is back: what was asked of it and never answered is settled. */
  async settleAll(hostId: string): Promise<void> {
    // One at a time for each host, however often it comes and goes.
    if (this.settling.has(hostId)) return void this.unsettled.add(hostId);
    this.settling.add(hostId);
    let left = false;
    try {
      for (const row of await this.d.launches.open(hostId)) {
        if (this.d.launches.inFlight(row.requestId)) left = true;
        else await this.settle(row).catch((err) => (left ||= (err as HostError).code === 'launch_uncertain'));
      }
    } finally {
      this.settling.delete(hostId);
    }
    if (this.unsettled.delete(hostId) || left) void this.settleSoon(hostId);
  }

  /** A start whose end isn't known: asked about soon, and not taken for one that failed. */
  private unknown(hostId: string, why: string): HostError {
    void this.settleSoon(hostId);
    return new HostError(504, why, 'launch_uncertain');
  }

  private soon = new Set<string>();

  private async settleSoon(hostId: string): Promise<void> {
    if (this.soon.has(hostId)) return;
    this.soon.add(hostId);
    await new Promise((r) => setTimeout(r, 2000).unref());
    this.soon.delete(hostId);
    if (this.d.links.online(hostId)) await this.settleAll(hostId).catch((err) => console.error('settling launches:', err));
  }

  /** Revoked: nobody here will hear of its sessions again. They go to History as they were. */
  letGo(hostId: string): void {
    this.known.delete(hostId);
    for (const r of this.d.registry.everywhere()) {
      if (r.hostId === hostId && r.lifecycle !== 'ended') this.d.registry.elsewhere(hostId, r.id, { ...r, lifecycle: 'unavailable', status: 'ended' });
    }
    this.d.registry.flush();
    this.d.changed();
  }

  /**
   * One there that makes another: a fork, this one again with other settings, one in another agent.
   * It's known here, with its place in the House, before its host is asked to make it, so it's
   * never a stranger when it comes up. Once for each name a client gives it, as a start is: an
   * answer that's lost is asked about, and asking again never makes a second one.
   */
  private async make(rec: SessionRecord, op: Operation, args: Record<string, unknown> & { body: string | null }): Promise<Reply> {
    const hostId = rec.hostId!;
    let asked: { name?: unknown; to?: unknown; requestId?: unknown; idempotencyKey?: unknown } = {};
    try {
      asked = JSON.parse(args.body || '{}') ?? {};
    } catch {}
    const given = op.makes === 'continue' ? asked.idempotencyKey : asked.requestId;
    const requestId = `${MAKE}${op.makes}:${rec.id}:${typeof given === 'string' && given.length <= 120 ? given : randomUUID()}`;
    const uid = this.d.registry.freshId();
    const result = await this.d.launches.once(
      // A continuation's key is its name whatever else is asked with it, as on its own machine.
      { requestId, uid, hostId, fingerprint: op.makes === 'continue' ? '' : fingerprint(asked) },
      async () => {
        this.asking.add(uid);
        let reply: Reply;
        try {
          this.d.registry.elsewhere(hostId, uid, {
            host: rec.host,
            harness: op.makes === 'continue' && typeof asked.to === 'string' ? asked.to : rec.harness,
            cwd: rec.cwd,
            title: typeof asked.name === 'string' && asked.name.trim() ? asked.name.trim().slice(0, 80) : rec.title,
            status: 'busy',
            lifecycle: 'starting',
            lastActivityAt: Math.floor(Date.now() / 1000),
            meta: withYoursMeta(args.person === true, { ...this.d.madeFrom(rec, op.makes!), ...(op.makes === 'relaunch' ? { 'ah.replaces': rec.id } : {}) }),
          });
          await this.d.registry.written(uid).catch(() => {
            throw new NotAsked(503, 'this ah couldn’t save the session, so nothing was started: try again', 'not_saved');
          });
          reply = await this.d.links.call(hostId, 'make', { ...args, as: uid, made: this.house(uid) }, MAKE_MS);
        } catch (err) {
          if (err instanceof HostError && err.code === 'host_lost') throw this.unknown(hostId, `${rec.host} stopped answering while this was starting. ah finds out whether it did when it's back, and won't do it again.`);
          this.d.registry.remove(uid);
          throw err instanceof HostError ? new NotAsked(err.status, err.message, err.code) : err;
        } finally {
          this.asking.delete(uid);
        }
        if (reply.status >= 400) {
          const no = refusal(reply);
          if (no.code === 'launch_uncertain') throw this.unknown(hostId, no.message);
          this.d.registry.remove(uid);
          // Refused, nothing was made: asking again is a first time.
          throw new NotAsked(no.status, no.message, no.code);
        }
        return await this.made(hostId, uid, reply.body);
      },
      (row) => this.settle(row),
    );
    return { status: op.makes === 'relaunch' || result.existed === true ? 200 : 201, body: result };
  }

  /** What its host made for `uid`: this one, or one there already (gone on as itself), and then `uid` is nobody's. */
  private async made(hostId: string, uid: string, said: unknown): Promise<Record<string, unknown>> {
    const body = (said && typeof said === 'object' && !Array.isArray(said) ? said : {}) as Record<string, unknown>;
    const child = (body.operation as { childUid?: unknown } | null | undefined)?.childUid ?? body.uid;
    if (child === uid) await this.follow(uid);
    else this.d.registry.remove(uid);
    return this.shown(hostId, typeof child === 'string' ? child : uid, body);
  }

  /** One that took another's place, once it runs: what's kept of the old one is its own, and the old one is no more. */
  private async follow(uid: string): Promise<void> {
    const old = this.d.registry.get(uid)?.meta['ah.replaces'];
    if (typeof old !== 'string') return;
    this.d.registry.setMeta(uid, 'ah.replaces', undefined);
    // It runs already: what fails here is only this ah's note of it.
    await this.d.replaced(old, uid).catch((err) => console.error(`${uid} took ${old}'s place, and not all that was its own came along:`, (err as Error).message));
    this.d.registry.remove(old);
  }

  // ---------- asking something of one

  /** The session on another host that a path or window names; `null`: it names none of these. */
  find(path: string): { rec: SessionRecord; rest: string; window: boolean; child?: string } | 'no-window' | null {
    const byWindow = path.match(/^\/api\/windows\/(@\d+)(?:\/(.*))?$/);
    if (byWindow) {
      if (!isAlias(byWindow[1])) return null;
      const rec = this.byWindow(byWindow[1]);
      return rec ? { rec, rest: byWindow[2] ?? '', window: true } : 'no-window';
    }
    // Its conversation as text (server/portable): reading it is asked there, anything else isn't there yet.
    const portable = path.match(/^\/api\/portable\/conversations\/([\w:.-]{1,80})(?:\/(.*))?$/);
    const link = path.match(/^\/api\/portable\/operations\/(lk-[0-9a-f]{8})(\/(?:retry|cancel))?$/);
    const made = link && this.links.get(link[1]);
    if (link && !made) return null;
    const m = link ? [link[0], made!, `operation/${link[1]}${link[2] ?? ''}`] : portable ? [portable[0], portable[1], portable[2] ? `portable/${portable[2]}` : 'conversation'] : path.match(/^\/api\/sessions\/([\w:.-]{1,80})(?:\/(.*))?$/);
    const uid = m && this.d.registry.uidOf(m[1]);
    const rec = uid ? this.d.registry.get(uid) : this.childOf(m?.[1] ?? '');
    return rec && !this.d.registry.isLocal(rec) ? { rec, rest: uid ? (m![2] ?? '') : `child/${m![2] ?? ''}`, window: false, ...(uid ? {} : { child: m![1] }) } : null;
  }

  /** Continuations made there (`lk-…`), and from which session. */
  private links = new Map<string, string>();

  /** A host says which of its continuations is whose; never of one that's another host's. */
  private link(id: string, uid: string): void {
    const was = this.links.get(id);
    if (!/^lk-[0-9a-f]{8}$/.test(id) || (was && this.d.registry.get(was) && this.d.registry.get(was)!.hostId !== this.d.registry.get(uid)?.hostId)) return;
    latest(this.links, id, uid);
  }

  /** Subagents named by themselves alone (`codex:<thread>`), and whose they are: as their trees said. */
  private children = new Map<string, string>();

  private remember(uid: string, tree: unknown): void {
    const { nodes } = (tree ?? {}) as { nodes?: unknown };
    for (const n of Array.isArray(nodes) ? nodes : []) {
      if (typeof n?.ref !== 'string' || !/^[\w-]+:[\w-]+$/.test(n.ref)) continue;
      latest(this.children, n.ref, uid);
    }
  }

  /** The session there whose subagent `harness:conversation:agent` names, when no conversation here is its parent. */
  private childOf(ref: string): SessionRecord | undefined {
    const whose = this.children.get(ref);
    if (whose) return this.d.registry.get(whose);
    const parent = ref.match(/^([\w-]+:[\w-]+):[\w-]+$/)?.[1];
    if (!parent || this.d.registry.uidOf(parent)) return undefined;
    return this.d.registry.everywhere().find((r) => !this.d.registry.isLocal(r) && r.lifecycle !== 'unavailable' && `${r.harness}:${r.harnessId}` === parent);
  }

  /** Whose window a number is. Only the one a session has now: an old number is nobody's. */
  byWindow(id: string): SessionRecord | null {
    return this.d.registry.everywhere().find((r) => !this.d.registry.isLocal(r) && r.lifecycle === 'live' && r.tmux?.windowId === id) ?? null;
  }

  /**
   * Answers a request about a session on another host. False when it's none of these, or is
   * about what the hub keeps itself (its Space, its place in the list): its own routes answer.
   */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL, path: string, track: (conn: { close: () => void }) => () => void, person = false, device: string | null = null): Promise<boolean> {
    const found = this.find(path);
    if (!found) return false;
    if (found === 'no-window') throw new HttpError(404, 'no such window');
    // A conversation here that ah didn't start is in no record: its subagents are still this machine's.
    if (found.child && (await this.d.subagentHere(found.child))) return false;
    // A continuation made here is this machine's, whatever a host calls its own.
    const asks = path.match(/^\/api\/portable\/operations\/(lk-[0-9a-f]{8})/)?.[1];
    if (asks && (await this.d.linkHere(asks))) return false;
    const { rec, window } = found;
    const as = window ? windowRoute(req.method ?? 'GET', found.rest) : { method: req.method ?? 'GET', rest: found.rest };
    const what = as ? asked(as.method, as.rest) : { kind: 'unsupported' as const };
    if (what.kind === 'hub') return false;
    const host = this.d.hosts.get(rec.hostId!);
    if (what.kind === 'unsupported') throw new HttpError(501, `that isn't available yet for a session on ${host?.name ?? 'another host'}`, 'unsupported_on_host');
    const { op } = what;
    const parts = found.child ? [found.child.split(':').pop()!] : what.parts;
    const actor = this.actor(req);
    const mode = op.action ? this.d.assertControl(actor, rec.id, op.action) : 'control';
    const body = as!.method === 'GET' ? null : (await readBody(req, MESSAGE_BODY)).toString();
    const args = { uid: rec.id, op: op.name, parts, query: url.searchParams.toString(), body, actor, mode, ...whoAsks(req, person, device), house: this.house(rec.id) };
    this.reachable(rec);
    this.able(host, op.needs);
    if (op.stream) {
      // Signed out, what it's reading stops, as it does for a session here: while it's being opened too.
      let out = false;
      let reading: WebSocket | null = null;
      const stop = { close: () => ((out = true), reading?.terminate()) };
      const untrack = track(stop);
      const moved = op.name === 'feed.stream' ? this.d.readers.add(rec.id, stop) : null;
      try {
        const far = await this.d.links.stream(rec.hostId!, { kind: 'op', ...args });
        if ('refused' in far) send(res, far.refused.status, far.refused.body);
        else {
          reading = far.ws;
          if (out) far.ws.terminate();
          await toResponse(far.ws, res);
        }
      } finally {
        untrack();
        moved?.();
      }
      return true;
    }
    const reply = op.makes ? await this.make(rec, op, args) : await this.d.links.call(rec.hostId!, 'session', args, 60_000);
    if (person && reply.status < 400 && ['answer', 'choose', 'gate', 'questions', 'queue.send-now', 'resume'].includes(op.name)) markYours(this.d.registry, rec.id);
    const link = (reply.body as { operation?: { id?: unknown } } | null)?.operation?.id;
    if (typeof link === 'string') this.link(link, rec.id);
    if (op.audit) this.d.audit(req, op.audit, { uid: rec.id, host: rec.hostId, status: reply.status });
    const b = reply.body;
    if (op.name === 'subagents') this.remember(rec.id, b);
    // A window in the answer is this session's. (What it made is named as it's made.)
    send(res, reply.status, !op.makes && b && typeof b === 'object' && !Array.isArray(b) ? await this.shown(rec.hostId!, rec.id, b as Record<string, unknown>) : b);
    return true;
  }

  /**
   * Answers a request of yours about a joined host itself (`?host=<id>`): its files, for now. False
   * when it names this machine, or none. What isn't asked of hosts is refused: never done here instead.
   */
  async atHost(req: IncomingMessage, res: ServerResponse, url: URL, path: string, track: (conn: { close: () => void }) => () => void, person = false, device: string | null = null): Promise<boolean> {
    const id = url.searchParams.get('host');
    if (id === null) return false;
    const host = this.d.hosts.get(id);
    if (!host || host.revokedAt) throw new HttpError(404, 'no such host', 'host_not_found');
    const { method = 'GET' } = req;
    const r = hostRoute(method, path);
    if (host.kind === 'local') return false;
    if (!r) throw new HttpError(501, `${host.name} can't be asked that from here`, 'unsupported_on_host');
    // A session reads and writes files on its own machine.
    if (req.headers['x-ah-session'] !== undefined) throw new HttpError(403, "a session can't use another machine's files", 'upward_control_denied');
    if (!this.d.links.online(id)) throw new HostError(503, `${host.name} is unavailable.`, 'host_unavailable');
    this.able(host, r.needs);
    const query = new URLSearchParams(url.searchParams);
    query.delete('host');
    const args = { method, path, query: query.toString(), ...(r.who ? whoAsks(req, person, device) : {}) };
    const note = (status: number) => r.audit && this.d.audit(req, r.audit, { host: id, status, path: (query.get('path') ?? query.get('dir') ?? query.get('name') ?? '').slice(0, 1024) });
    if (!r.stream) {
      const body = method === 'GET' ? null : (await readBody(req, MESSAGE_BODY)).toString();
      const reply = await this.d.links.call(id, 'host', { ...args, body }, r.ms ?? 60_000);
      note(reply.status);
      send(res, reply.status, /^\/api\/(?:worktrees|checkouts)/.test(path) ? this.numbered(id, reply.body) : reply.body);
      return true;
    }
    let far: WebSocket | null = null;
    let out = false;
    const untrack = track({ close: () => ((out = true), far?.terminate()) });
    try {
      const size = Number(req.headers['content-length']);
      const got = await this.d.links.stream(id, { kind: 'host', ...args, ...(r.stream === 'in' ? (Number.isSafeInteger(size) && req.headers['content-length'] ? { size } : {}) : { range: req.headers.range ?? null }) });
      if ('refused' in got) return send(res, got.refused.status, got.refused.body), true;
      far = got.ws;
      if (out || req.destroyed) far.terminate();
      if (r.stream === 'out') return await toResponse(far, res, { archive: path === '/api/fs/archive' }), true;
      // Hung up on: what was sent so far is dropped there.
      req.on('close', () => !req.complete && far?.terminate());
      const said = await deliver(req, far).catch(() => null);
      if (!said) throw new HostError(504, `${host.name} stopped answering`, 'host_lost');
      note(said.status);
      send(res, said.status, said.body);
      return true;
    } finally {
      untrack();
    }
  }

  /** A file that session handed to its own ah for this one (main.ts, artifactToHub), as it arrives. */
  async file(uid: string, offer: string): Promise<Readable> {
    const rec = this.d.registry.get(uid)!;
    this.reachable(rec);
    const got = await this.d.links.stream(rec.hostId!, { kind: 'offer', offer });
    if ('refused' in got) throw refusal(got.refused);
    return drawn(got.ws);
  }

  /** The sessions in those folders, by their windows' numbers here. One that isn't known here has none. */
  private numbered(hostId: string, body: unknown): unknown {
    const known = this.known.get(hostId);
    const walk = (v: unknown, key: string): unknown => {
      if (Array.isArray(v)) return v.map((x) => walk(x, key));
      if (!v || typeof v !== 'object') return v;
      const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
      if ((key === 'live' || key === 'liveSessions') && typeof o.id === 'string') {
        const w = known?.windows.find((x) => x.id === o.id);
        o.id = (w && known!.aliases.get(w.uid)) ?? '';
      }
      return o;
    };
    return walk(body, '');
  }

  /** Its sessions' conversations with those words, on every host that runs any: what each found, or that it can't be asked. */
  async search(params: SearchParams, lineage: string | null): Promise<Array<{ host: string; body?: SearchResponse; error?: string }>> {
    const by = new Map<string, SessionRecord[]>();
    for (const r of this.d.registry.everywhere()) if (!this.d.registry.isLocal(r) && r.harnessId) by.set(r.hostId!, [...(by.get(r.hostId!) ?? []), r]);
    const asked = [...by].flatMap(([id, recs]) => {
      const host = this.d.hosts.get(id);
      return host && !host.revokedAt && (!params.host || host.name.toLowerCase().includes(params.host.toLowerCase())) ? [{ host, recs }] : [];
    });
    return Promise.all(
      asked.map(async ({ host, recs }) => {
        if (!this.d.links.online(host.id)) return { host: host.name, error: 'offline' };
        const mine = new Map(recs.sort((a, b) => b.lastActivityAt - a.lastActivityAt).slice(0, SEARCH_MAX).map((r) => [`${r.harness}:${r.harnessId}`, r]));
        const began = Date.now();
        const reply = await this.d.links.call(host.id, 'search', { params: { ...params, host: undefined, refs: [...mine.keys()] }, lineage }, HUB_WAITS_MS).catch(() => null);
        // It's up for all we know, and busy with another search perhaps. It stops then too, and may say so a moment before.
        if (reply?.status !== 200 && Date.now() - began >= HUB_WAITS_MS - 100) return { host: host.name, error: TOOK_TOO_LONG };
        const body = reply?.status === 200 ? (reply.body as SearchResponse) : null;
        if (!body || !Array.isArray(body.results)) return { host: host.name, error: reply ? 'unsupported' : 'unreachable' };
        const results = body.results.flatMap((h) => {
          const rec = mine.get(`${h.harness}:${h.harnessId}`);
          return rec ? [{ ...h, uid: rec.id, hostId: host.id, title: rec.title }] : [];
        });
        return { host: host.name, body: { ...body, results, notes: [] } };
      }),
    );
  }

  /** One of its operations, asked by the hub itself (moving it, a job's). `parts`: what its path names. */
  async ask(uid: string, op: 'terminate' | 'resume' | 'restore' | 'terminal.close' | 'queue.clear', body: Record<string, unknown> = {}, parts: string[] = []): Promise<Record<string, unknown>> {
    const rec = this.d.registry.get(uid)!;
    this.reachable(rec);
    const reply = await this.d.links.call(rec.hostId!, 'session', { uid, op, parts, query: '', body: JSON.stringify(body), actor: null, mode: 'control', house: this.house(uid) }, START_MS);
    if (reply.status >= 400) throw refusal(reply);
    return this.shown(rec.hostId!, uid, (reply.body ?? {}) as Record<string, unknown>);
  }

  private reachable(rec: SessionRecord): void {
    const host = this.d.hosts.get(rec.hostId!);
    if (!host || host.revokedAt) throw new HostError(404, "its host isn't one of this House any more", 'host_not_found');
    if (!this.d.links.online(host.id)) throw new HostError(503, `${host.name} is unavailable. Nothing was sent.`, 'host_unavailable');
  }

  /** A session asking has to be one ah knows: on this machine, or vouched for by the host it runs on (asks.ts). */
  private actor(req: IncomingMessage): string | null {
    if (req.headers['x-ah-session'] === undefined) return null;
    const uid = actorUid(req);
    const rec = uid ? this.d.registry.get(uid) : undefined;
    if (!rec || !(this.d.registry.isLocal(rec) || vouched.has(req))) throw new HttpError(403, 'unknown session', 'invalid_session_token');
    return uid;
  }

  /** A message for one (Core.send): already decided and remembered here. Its host writes on it who it's from. */
  async say(uid: string, m: { text: string; from: MessageFrom | null; enter: boolean; id?: string; /** The request it answers: an older host there doesn't read it. */ prompt?: string; /** Sessions of this House it names: nor does it read these. */ sessions?: string[]; unattended?: true } & Decided): Promise<Record<string, unknown>> {
    const rec = this.d.registry.get(uid)!;
    this.reachable(rec);
    if (m.from && (this.d.hosts.get(rec.hostId!)?.info?.features.messageFrom ?? 0) < 2) m = { ...m, ...forOlderHost(m.from, m.text) };
    const reply = await this.d.links.call(rec.hostId!, 'say', { uid, ...(m.from && this.d.links.protocol(rec.hostId!) < 2 ? { text: wrapMessage(m.from, m.text) } : { text: m.text, from: m.from }), house: this.house(uid), enter: m.enter, id: m.id ?? null, ...(m.prompt ? { prompt: m.prompt } : {}), ...(m.sessions ? { sessions: m.sessions } : {}), actor: m.actor, mode: m.mode, ...(m.person ? { person: true, ...(m.device ? { device: m.device } : {}) } : m.open ? { open: true } : {}), ...(m.unattended ? { unattended: true } : {}) }, 60_000);
    if (reply.status !== 200) throw refusal(reply);
    if (m.person) markYours(this.d.registry, uid);
    return this.shown(rec.hostId!, uid, reply.body as Record<string, unknown>);
  }

  /** What its processes listen on there: a dev server's port, for a preview. */
  async ports(uid: string): Promise<{ ports: number[]; live: boolean }> {
    const rec = this.d.registry.get(uid)!;
    this.reachable(rec);
    const reply = await this.d.links.call(rec.hostId!, 'ports', { uid });
    if (reply.status !== 200) throw refusal(reply);
    const b = (reply.body ?? {}) as { ports?: unknown; live?: unknown };
    return { ports: Array.isArray(b.ports) ? b.ports.filter((p): p is number => Number.isInteger(p) && p > 0 && p < 65536).slice(0, 100) : [], live: b.live === true };
  }

  /** What was said in its conversation after that byte of it, and what came of the message `own` (absent: its ah is too old to say). */
  async said(uid: string, from: number, own?: OwnAsk): Promise<Said | null> {
    const rec = this.d.registry.get(uid)!;
    this.reachable(rec);
    const reply = await this.d.links.call(rec.hostId!, 'said', { uid, from, ...(own ? { own } : {}) });
    if (reply.status !== 200) throw refusal(reply);
    const b = reply.body as Said | null;
    return b && typeof b.size === 'number' && Array.isArray(b.user) && Array.isArray(b.replies) ? { size: b.size, user: b.user, replies: b.replies, own: parseOwn(b.own), ...(b.gone === true ? { gone: true } : {}), ...(WENT.includes(b.went!) ? { went: b.went } : {}) } : null;
  }

  /** Its conversation as text, the latest of it. */
  async transcript(uid: string): Promise<Transcript | null> {
    const rec = this.d.registry.get(uid)!;
    this.reachable(rec);
    const reply = await this.d.links.call(rec.hostId!, 'transcript', { uid }, 30_000);
    if (reply.status !== 200) throw refusal(reply);
    const b = reply.body as Transcript | null;
    return b && Array.isArray(b.prompts) && Array.isArray(b.entries) ? b : null;
  }

  private names = new Map<string, { at: number; names: Promise<string[]> }>();

  /** The GitHub repositories its checkout there is a clone of. Asked of its host now and then: every session of a list is. */
  githubNames(uid: string): Promise<string[]> {
    const rec = this.d.registry.get(uid);
    if (!rec?.hostId) return Promise.resolve([]);
    const key = `${rec.hostId}\0${rec.cwd}`;
    const had = this.names.get(key);
    if (had && Date.now() - had.at < NAMES_MS) return had.names;
    if (!this.d.links.online(rec.hostId)) return had?.names ?? Promise.resolve([]);
    const names = this.d.links.call(rec.hostId, 'repo', { uid, names: true }, 10_000).then(
      (r) => {
        const list = (r.body as { names?: unknown } | null)?.names;
        return r.status === 200 && Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string' && /^[\w.-]+\/[\w.-]+$/.test(n)).slice(0, 20) : [];
      },
      () => (this.names.delete(key), had?.names ?? []),
    );
    this.names.set(key, { at: Date.now(), names });
    return names;
  }

  /** A connection to one of them, there. */
  async reach(uid: string, port: number): Promise<Duplex> {
    const rec = this.d.registry.get(uid);
    if (!rec) throw new HostError(404, 'session not found', 'session_not_found');
    this.reachable(rec);
    const far = await this.d.links.stream(rec.hostId!, { kind: 'port', uid, port });
    if ('refused' in far) throw refusal(far.refused);
    return createWebSocketStream(far.ws);
  }

  /** Its repository, for the side chat held here: the change, and how the rest of it is asked about. */
  async repo(uid: string): Promise<{ branch: string | null; pr: number | null; diff: string; tools: RepoTools | null }> {
    const rec = this.d.registry.get(uid)!;
    this.reachable(rec);
    const ask = async (args: Record<string, unknown>) => {
      const reply = await this.d.links.call(rec.hostId!, 'repo', { uid, ...args }, 60_000);
      if (reply.status !== 200) throw refusal(reply);
      return (reply.body ?? {}) as Record<string, unknown>;
    };
    const about = await ask({});
    const branch = typeof about.branch === 'string' ? about.branch : null;
    const pr = typeof about.pr === 'number' ? about.pr : null;
    // As here, a question that fails is a note to the model, not the end of its answer.
    const tools: RepoTools = (tool, args) => ask({ tool, args, pr, branch }).then((r) => String(r.text ?? ''), (err) => (err as Error).message);
    return { branch, pr, diff: typeof about.diff === 'string' ? about.diff : '', tools: about.tools === true ? tools : null };
  }

  /** Whose attached shell a number is, and its window there. It can outlive its agent, so it's read from what the number was made for. */
  private async shell(id: string): Promise<{ rec: SessionRecord; epoch: string; window: string } | null> {
    const row = await this.d.db.remoteWindow.findUnique({ where: { n: Number(id.slice(1)) - ALIAS_BASE } });
    const rec = row ? this.d.registry.get(row.uid) : undefined;
    const [, epoch, window] = row?.key.split('/') ?? [];
    return rec && rec.hostId === row!.hostId && window ? { rec, epoch, window } : null;
  }

  /** A client's terminal onto a window there. The host checks the session still has it. */
  async terminal(client: WebSocket, windowId: string, o: { cols: number; rows: number; device: string; client: string | null }): Promise<void> {
    client.pause();
    try {
      const own = this.byWindow(windowId);
      const known = own && this.known.get(own.hostId!);
      const at = own ? { rec: own, epoch: known?.epoch ?? '', window: known?.windows.find((w) => w.uid === own.id)?.id ?? '' } : await this.shell(windowId);
      if (!at) {
        client.resume();
        return client.close(4404, 'window not found');
      }
      const { rec, epoch, window } = at;
      this.reachable(rec);
      const far = await this.d.links.stream(rec.hostId!, { kind: 'terminal', uid: rec.id, window, epoch, cols: Number.isFinite(o.cols) ? o.cols : null, rows: Number.isFinite(o.rows) ? o.rows : null, device: o.device, client: o.client });
      if ('refused' in far) {
        client.resume();
        return client.close(far.refused.status === 404 ? 4404 : 1011, 'window not found');
      }
      joinSockets(client, far.ws);
    } catch (err) {
      client.resume();
      // Try again later: 4404 would say it's gone.
      client.close(1013, err instanceof DomainError ? reason(err.message) : 'host unavailable');
    }
  }
}
