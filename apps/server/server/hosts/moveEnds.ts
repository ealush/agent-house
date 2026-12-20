// The two kinds of end a move has (move.ts): this machine's own stores (server/migrate), and a
// joined host's, asked of it over its connection. Files cross on sockets of their own, at the
// pace of whoever writes them down, and are checked there against the hash the source gave.
import { createReadStream } from 'node:fs';
import { PassThrough, type Readable } from 'node:stream';
import { WebSocket } from 'ws';
import { DomainError } from '../errors.ts';
import type { Manifest, Preflight } from '../migrate/manifest.ts';
import { HOUSE, type MigrationService } from '../migrate/service.ts';
import type { HostLinks } from './hub.ts';
import type { End } from './move.ts';
import type { Op } from './runner.ts';
import { parseAnswer } from './protocol.ts';
import { HostError } from './store.ts';

const HIGH = 2 * 1024 * 1024;
/** As long as hashing and copying a long conversation takes on a slow disk. */
const STEP_MS = 120_000;

export function localEnd(name: string, s: MigrationService, arrive: End['arrive'], atRest: End['atRest']): End {
  return {
    name,
    atRest,
    manifest: (uid, id, running) => s.offer(uid, id, running),
    read: async (id, file) => createReadStream(s.offered(id, file)),
    preflight: (m, cwd, uid) => s.preflightFor(m, cwd, uid),
    receive: async (m, cwd) => void (await s.receive(m, cwd, HOUSE)),
    stage: async (id, f, body) => void (await s.stage(id, f.name, body, f.sha256)),
    commit: async (id, uid) => ({ cwd: (await s.commit(id, uid)).cwd }),
    verify: async (id) => (await s.verify(id)).resumable,
    arrive,
    undo: async (id) => void (await s.rollback(id)),
    leave: (_uid, harness, harnessId, copy) => s.putAway(harness, harnessId, copy),
  };
}

/** Its bytes to a socket, no faster than they're taken. Closes 1000 when that was all. */
async function pour(from: Readable, ws: WebSocket): Promise<void> {
  for await (const chunk of from) {
    if (ws.readyState !== WebSocket.OPEN) throw new HostError(504, 'the connection was lost', 'host_lost');
    ws.send(chunk as Buffer);
    while (ws.bufferedAmount > HIGH && ws.readyState === WebSocket.OPEN) await new Promise((r) => setTimeout(r, 10));
  }
}

/** What a socket carries, as a stream: whole when it closes with 1000, an error otherwise. `last`: a text frame that ends it. */
function drawn(ws: WebSocket, last = false): Readable {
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

export function farEnd(name: string, hostId: string, links: HostLinks): End {
  if (links.online(hostId) && links.protocol(hostId) < 2) throw new HostError(501, `${name} runs an older ah, which can't move sessions: update it`, 'unsupported_on_host');
  const refusal = (r: { status: number; body: unknown }) => {
    const b = (r.body ?? {}) as { error?: string; code?: string };
    return new HostError(r.status, b.error ?? `${name} refused`, b.code);
  };
  const ask = async <T>(step: string, args: Record<string, unknown>): Promise<T> => {
    const r = await links.call(hostId, 'move', { step, ...args }, STEP_MS);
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
    manifest: (uid, id, running) => ask<Manifest>('manifest', { uid, id, running }),
    read: async (id, file) => drawn(await socket({ dir: 'out', id, file })),
    preflight: (m, cwd, uid) => ask<Preflight>('preflight', { manifest: m, cwd, uid }),
    receive: async (m, cwd) => void (await ask('receive', { manifest: m, cwd })),
    stage: async (id, f, body) => {
      const ws = await socket({ dir: 'in', id, file: f.name, sha256: f.sha256 });
      const said = new Promise<string | null>((resolve) => {
        ws.on('message', (d, binary) => !binary && resolve(d.toString()));
        ws.on('close', () => resolve(null));
      });
      ws.resume();
      await pour(body, ws);
      ws.send('end');
      const answer = await said;
      ws.terminate();
      const r = answer === null ? null : parseAnswer(answer);
      if (!r) throw new HostError(504, `${name} stopped answering`, 'host_lost');
      if (r.status !== 200) throw refusal(r);
    },
    commit: (id, uid) => ask('commit', { id, uid }),
    verify: async (id) => (await ask<{ ok: boolean }>('verify', { id })).ok,
    arrive: async (id) => void (await ask('arrive', { id })),
    undo: async (id) => void (await ask('undo', { id })),
    leave: async (uid, harness, harnessId, copy) => void (await ask('leave', { uid, harness, harnessId, copy })),
  };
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
      case 'manifest': return ok(await end.manifest(text(a.uid), text(a.id), a.running === true));
      case 'preflight': return ok(await end.preflight(a.manifest as Manifest, await folder(a.cwd), text(a.uid)));
      case 'receive': return ok(await end.receive(a.manifest as Manifest, await folder(a.cwd)));
      case 'commit': return ok(await end.commit(text(a.id), text(a.uid)));
      case 'verify': return ok({ ok: await end.verify(text(a.id)) });
      case 'arrive': return ok(await end.arrive(text(a.id)));
      case 'undo': return ok(await end.undo(text(a.id)));
      case 'leave': return ok(await end.leave(text(a.uid), text(a.harness), text(a.harnessId), typeof a.copy === 'string' ? a.copy : null));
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
