// The outside agent's own half: a local profile holding its Ed25519 key, and the
// signed requests it makes. The private key never leaves this file's profile on disk
// (0600 in a 0700 folder); the host only ever sees proofs.
import { generateKeyPairSync, createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { agentBytes, registrationBytes, type Registration } from './signing.ts';

export type AgentProfile = {
  profile: string;
  name: string;
  type: string;
  icon: string;
  about: string;
  spaceIds: string[];
  hostId: string;
  requestId: string;
  agentId: string;
  keyId: string;
  publicKey: string;
  privateKey: string; // PKCS8 DER, base64url
  state: string;
  cursor: number;
};

export const profileName = (raw: string): string => {
  const name = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error(`"${raw}" is not a usable profile name (letters, digits and dashes)`);
  return name;
};

export const agentHome = (env: NodeJS.ProcessEnv = process.env): string =>
  env.AH_AGENT_HOME?.trim() || join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'ah', 'agents');

export const profilePath = (profile: string, env: NodeJS.ProcessEnv = process.env): string =>
  join(agentHome(env), `${profileName(profile)}.json`);

export function loadProfile(profile: string, env: NodeJS.ProcessEnv = process.env): AgentProfile {
  const path = profilePath(profile, env);
  if (!existsSync(path)) throw new Error(`no outside-agent profile "${profileName(profile)}" here: register first (ah agent register --name …)`);
  if (lstatSync(path).isSymbolicLink()) throw new Error(`${path} is a link and holds a private key: refusing to follow it`);
  if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${path} is readable by others and holds a private key: chmod 600 it, or register again`);
  const p = JSON.parse(readFileSync(path, 'utf8')) as AgentProfile;
  if (!p.privateKey || !p.publicKey) throw new Error(`${path} is not a complete outside-agent profile`);
  const derived = (createPublicKey(keyOf(p)).export({ format: 'jwk' }) as { x: string }).x;
  if (derived !== p.publicKey) throw new Error(`${path}: the key does not match the profile's public key`);
  return { ...p, cursor: Number.isSafeInteger(p.cursor) && p.cursor >= 0 ? p.cursor : 0 };
}

export function saveProfile(p: AgentProfile, env: NodeJS.ProcessEnv = process.env): string {
  const dir = agentHome(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = profilePath(p.profile, env);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(p, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, path);
  chmodSync(path, 0o600);
  return path;
}

export function newKey(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string };
  return { publicKey: jwk.x, privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url') };
}

const keyOf = (p: Pick<AgentProfile, 'privateKey'>) =>
  createPrivateKey({ key: Buffer.from(p.privateKey, 'base64url'), format: 'der', type: 'pkcs8' });

export const signRegistration = (p: Pick<AgentProfile, 'privateKey' | 'publicKey'>, hostId: string, challenge: string, r: Omit<Registration, 'publicKey'>): string =>
  sign(null, registrationBytes(hostId, challenge, { ...r, publicKey: p.publicKey }), keyOf(p)).toString('base64url');

export type AgentReply = { status: number; data: any };

/** One signed request. Identity headers only: no cookie, Origin, session or bearer rides along. */
export async function agentRequest(base: string, p: AgentProfile, method: string, path: string,
  body?: unknown, requestId: string = randomUUID(), at = Math.floor(Date.now() / 1000)): Promise<AgentReply> {
  const bytes = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  const signature = sign(null, agentBytes(p.hostId, { agentId: p.agentId, keyId: p.keyId, method, path, at, requestId }, bytes), keyOf(p)).toString('base64url');
  const res = await fetch(base + path, {
    method,
    headers: {
      'x-ah-agent': p.agentId, 'x-ah-key': p.keyId, 'x-ah-time': String(at),
      'x-ah-request-id': requestId, 'x-ah-signature': signature,
      ...(method === 'GET' ? {} : { 'x-ah': '1', 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : bytes,
  });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  if (res.status === 401 && data?.code === 'agent_clock' && Number.isSafeInteger(data.serverTime)) {
    const offset = data.serverTime - at;
    return agentRequest(base, p, method, path, body, method === 'GET' ? randomUUID() : requestId,
      Math.floor(Date.now() / 1000) + offset);
  }
  return { status: res.status, data };
}

export const agentError = (r: AgentReply): string =>
  (typeof r.data?.error === 'string' && r.data.error) || `the host refused (${r.status})`;
