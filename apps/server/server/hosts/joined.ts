// A machine that joined another ah's House: what it keeps of that (runner.json in the state
// directory, owner-only) and how it joins. The credential is in that file and nowhere else.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { peerUrlAllowed } from '../peerUrl.ts';
import { HostError } from './store.ts';

export type Joined = {
  /** The hub's origin. */
  hub: string;
  hostId: string;
  token: string;
  name: string;
  /** The folders sessions from the hub may start in. */
  roots: string[];
};

const file = (stateDir: string) => join(stateDir, 'runner.json');

/** What this machine joined, or null: it's an ah of its own. Unreadable is an error, never "not joined". */
export function readJoined(stateDir: string): Joined | null {
  if (!existsSync(file(stateDir))) return null;
  const v = JSON.parse(readFileSync(file(stateDir), 'utf8')) as Partial<Joined>;
  if (typeof v.hub !== 'string' || typeof v.hostId !== 'string' || typeof v.token !== 'string' || !Array.isArray(v.roots)) throw new Error(`${file(stateDir)} isn't a joined host's file`);
  return { hub: v.hub, hostId: v.hostId, token: v.token, name: v.name ?? '', roots: v.roots.map(String) };
}

/** The hub's address as given: an origin, https unless it's this machine. */
export function hubOrigin(address: string): string {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(address) ? address : `https://${address}`);
  } catch {
    throw new HostError(400, `${address} isn't an address`);
  }
  if (!peerUrlAllowed(url.origin)) throw new HostError(400, 'the hub must be reached over https');
  return url.origin;
}

/** Trades a pairing code for this machine's credential, and keeps it. */
export async function joinHouse(o: { hub: string; code: string; name: string; roots: string[]; stateDir: string }): Promise<Joined> {
  const hub = hubOrigin(o.hub);
  // An ah with a database is a House of its own: its sessions and history stay untouched.
  if (existsSync(join(o.stateDir, 'ah.db')) && !existsSync(file(o.stateDir))) {
    throw new HostError(409, `${o.stateDir} belongs to an ah of its own, which this leaves alone. Join from another state directory, with its own tmux (XDG_STATE_HOME and TMUX_TMPDIR).`, 'already_a_hub');
  }
  // Here before: the same host again, whose sessions are still its own. Said to that hub only.
  const before = readJoined(o.stateDir);
  const was = before?.hub === hub ? { hostId: before.hostId, token: before.token } : undefined;
  const res = await fetch(`${hub}/api/auth/host/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ah': '1' },
    body: JSON.stringify({ code: o.code, name: o.name, os: process.platform, was }),
    // Never to wherever a redirect points: the answer holds a credential.
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as { hostId?: string; token?: string; name?: string; error?: string };
  if (!res.ok || !body.hostId || !body.token) throw new HostError(res.ok ? 502 : res.status || 502, body.error ?? `${hub} didn't answer as ah does (HTTP ${res.status})`);
  const joined: Joined = { hub, hostId: body.hostId, token: body.token, name: body.name ?? o.name, roots: o.roots };
  mkdirSync(o.stateDir, { recursive: true, mode: 0o700 });
  const tmp = `${file(o.stateDir)}.tmp`;
  writeFileSync(tmp, JSON.stringify(joined, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file(o.stateDir));
  return joined;
}
