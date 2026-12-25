// The two kinds of end a move has (move.ts): this machine's own stores (server/migrate), and a
// joined host's, asked of it over its connection. Files cross on sockets of their own, at the
// pace of whoever writes them down, and are checked there against the hash the source gave.
import { createReadStream } from 'node:fs';
import { WebSocket } from 'ws';
import { DomainError } from '../errors.ts';
import { acceptedOf, type Manifest, type Preflight } from '../migrate/manifest.ts';
import type { KeptSaid, KeptShown } from '../migrate/kept.ts';
import type { Bring } from '../migrate/pack.ts';
import { HOUSE, type MigrationService } from '../migrate/service.ts';
import type { HostLinks } from './hub.ts';
import type { End } from './move.ts';
import { deliver, drawn, pour } from './pipe.ts';
import type { Op } from './runner.ts';
import { HostError } from './store.ts';

/** As long as hashing and copying a long conversation takes on a slow disk. */
const STEP_MS = 120_000;
/** A clone of a large repository over a slow link. */
const PREPARE_MS = 15 * 60_000;
/** Hashing, bundling or placing a few gigabytes on a busy machine. */
const WORK_MS = 15 * 60_000;
const KEPT_ASK_MS = 10_000;

export function localEnd(name: string, s: MigrationService, arrive: End['arrive'], atRest: End['atRest'], cutOff?: End['cutOff']): End {
  return {
    name,
    atRest,
    manifest: (uid, id, running, commits, bring) => s.offer(uid, id, running, commits, bring),
    read: async (id, file) => createReadStream(s.offered(id, file)),
    preflight: (m, cwd, uid, prepare) => s.preflightFor(m, cwd, uid, prepare),
    prepare: (m) => s.prepare(m),
    unprepare: (token) => s.unprepare(token),
    receive: async (m, cwd, accepted) => void (await s.receive(m, cwd, HOUSE, accepted)),
    stage: async (id, f, body) => void (await s.stage(id, f.name, body, f.sha256)),
    commit: async (id, uid) => ({ cwd: (await s.commit(id, uid)).cwd }),
    verify: async (id) => (await s.verify(id)).resumable,
    arrive,
    undo: (id) => s.undo(id),
    ...(cutOff ? { cutOff } : {}),
    drop: (uid) => s.dropBundle(uid),
    leave: async (uid, harness, harnessId, copy) => {
      await s.putAway(harness, harnessId, copy);
      await s.keepWork(uid);
    },
    kept: s.kept,
    keptOne: s.keptOne,
    dropKept: s.dropKept,
  };
}

export function farEnd(name: string, hostId: string, links: HostLinks): End {
  if (links.online(hostId) && links.protocol(hostId) < 2) throw new HostError(501, `${name} runs an older ah, which can't move sessions: update it`, 'unsupported_on_host');
  const refusal = (r: { status: number; body: unknown }) => {
    const { error, code, ...more } = (r.body ?? {}) as { error?: string; code?: string };
    return new HostError(r.status, error ?? `${name} refused`, code, more);
  };
  const ask = async <T>(step: string, args: Record<string, unknown>, ms = STEP_MS): Promise<T> => {
    const r = await links.call(hostId, 'move', { step, ...args }, ms);
    if (r.status !== 200) throw refusal(r);
    return r.body as T;
  };
  const socket = async (args: Record<string, unknown>) => {
    const r = await links.stream(hostId, { kind: 'move', ...args });
    if ('refused' in r) throw refusal(r.refused);
    return r.ws;
  };
  return {
    name,
    atRest: async (uid) => void (await ask('atRest', { uid })),
    // Packing, and putting it in place there, take as long as there is work.
    manifest: (uid, id, running, commits, bring) => ask<Manifest>('manifest', { uid, id, running, ...(commits ? { commits: true } : {}), ...(bring ? { bring } : {}) }, bring ? WORK_MS : STEP_MS),
    read: async (id, file) => drawn(await socket({ dir: 'out', id, file })),
    preflight: (m, cwd, uid, prepare) => ask<Preflight>('preflight', { manifest: m, cwd, uid, ...(prepare ? { prepare: true } : {}) }),
    // Making a clone can take as long as the network does.
    prepare: async (m) => {
      const r = await links.call(hostId, 'move', { step: 'prepare', manifest: m }, PREPARE_MS);
      if (r.status !== 200) throw refusal(r);
      return r.body as { cwd: string; token: string };
    },
    // An ah from before it says what stays answers without.
    unprepare: async (token) => {
      const { left } = await ask<{ left?: unknown }>('unprepare', { token });
      return Array.isArray(left) ? left.filter((p): p is string => typeof p === 'string' && p.length <= 1024).slice(0, 5) : [];
    },
    receive: async (m, cwd, accepted) => void (await ask('receive', { manifest: m, cwd, accepted })),
    stage: async (id, f, body) => {
      const ws = await socket({ dir: 'in', id, file: f.name, sha256: f.sha256 });
      const r = await deliver(body, ws);
      if (!r) throw new HostError(504, `${name} stopped answering`, 'host_lost');
      if (r.status !== 200) throw refusal(r);
    },
    commit: (id, uid, work) => ask('commit', { id, uid }, work ? WORK_MS : STEP_MS),
    verify: async (id) => (await ask<{ ok: boolean }>('verify', { id })).ok,
    arrive: async (id) => void (await ask('arrive', { id })),
    undo: async (id) => void (await ask('undo', { id })),
    cutOff: async (uid, at) => void (await ask('cutOff', { uid, at })),
    drop: async (uid) => void (await ask('drop', { uid })),
    leave: async (uid, harness, harnessId, copy) => void (await ask('leave', { uid, harness, harnessId, copy })),
    // A machine that's away isn't waited for: the others' are said without it.
    kept: async () => (await ask<{ kept: KeptSaid[] }>('kept', {}, KEPT_ASK_MS)).kept,
    keptOne: async (id) => (await ask<{ kept: KeptShown | null }>('keptOne', { id }, KEPT_ASK_MS)).kept,
    dropKept: async (id) => (await ask<{ ok: boolean }>('dropKept', { id })).ok,
  };
}

/** What a move was asked to bring, as it's written in a request; undefined when it wasn't. */
export function bringOf(v: unknown): Bring | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const b = v as Record<string, unknown>;
  const paths = (x: unknown) => (Array.isArray(x) ? x.filter((p): p is string => typeof p === 'string' && p.length > 0 && p.length <= 4096).slice(0, 500) : []);
  return { leave: paths(b.leave), secrets: paths(b.secrets), committed: paths(b.committed), branches: paths(b.branches) };
}

/** A joined host's side: the same steps on its own stores, inside the folders it was given. */
export function moveOp(end: End, allowed: (cwd: string) => Promise<boolean>): Op {
  const text = (v: unknown) => {
    if (typeof v !== 'string' || !v || v.length > 1024) throw new HostError(400, 'that host got a request it can’t read');
    return v;
  };
  const folder = async (v: unknown) => {
    const cwd = v === null || v === undefined ? null : text(v);
    if (cwd && !(await allowed(cwd))) throw new HostError(403, `sessions on ${end.name} can't work in ${cwd}`, 'outside_roots');
    return cwd;
  };
  const ok = (body: unknown = { ok: true }) => ({ status: 200, body });
  return async (a) => {
    switch (a.step) {
      case 'atRest': return ok(await end.atRest(text(a.uid)));
      case 'manifest': return ok(await end.manifest(text(a.uid), text(a.id), a.running === true, a.commits === true, bringOf(a.bring)));
      case 'preflight': return ok(await end.preflight(a.manifest as Manifest, await folder(a.cwd), text(a.uid), a.prepare === true));
      case 'prepare': {
        const made = await end.prepare(a.manifest as Manifest);
        if (!(await allowed(made.cwd))) {
          await end.unprepare(made.token);
          throw new HostError(403, `sessions on ${end.name} can't work in ${made.cwd}`, 'outside_roots');
        }
        return ok(made);
      }
      case 'unprepare': return ok({ ok: true, left: await end.unprepare(text(a.token)) });
      case 'receive': return ok(await end.receive(a.manifest as Manifest, await folder(a.cwd), acceptedOf(a.accepted)));
      case 'commit': return ok(await end.commit(text(a.id), text(a.uid)));
      case 'verify': return ok({ ok: await end.verify(text(a.id)) });
      case 'arrive': return ok(await end.arrive(text(a.id)));
      case 'cutOff': return ok(await end.cutOff?.(text(a.uid), typeof a.at === 'number' && a.at > 0 ? a.at : 0));
      case 'drop': return ok(await end.drop?.(text(a.uid)));
      case 'undo': return ok(await end.undo(text(a.id)));
      case 'leave': return ok(await end.leave(text(a.uid), text(a.harness), text(a.harnessId), typeof a.copy === 'string' ? a.copy : null));
      case 'kept': return ok({ kept: await end.kept?.() ?? [] });
      case 'keptOne': return ok({ kept: await end.keptOne?.(text(a.id)) ?? null });
      case 'dropKept': return ok({ ok: await end.dropKept?.(text(a.id)) ?? false });
      default: throw new HostError(400, 'that host got a request it can’t read');
    }
  };
}

/** A file of a move, on the socket the hub asked for. */
export async function moveFile(end: End, a: Record<string, unknown>, ws: WebSocket): Promise<void> {
  const [id, file] = [String(a.id), String(a.file)];
  if (a.dir === 'out') {
    await pour(await end.read(id, file), ws);
    return ws.close(1000);
  }
  let said: { status: number; body: unknown } = { status: 200, body: { ok: true } };
  await end.stage(id, { name: file, sha256: String(a.sha256) } as Manifest['files'][number], drawn(ws, true)).catch((err) => {
    said = err instanceof DomainError ? { status: err.status, body: { error: err.message, code: err.code } } : { status: 500, body: { error: 'it couldn’t be written there' } };
    if (!(err instanceof DomainError)) console.error('a move’s file:', err);
  });
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(said), () => ws.close(1000));
}
