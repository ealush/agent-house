// Shared by the CLI and daemon. The signed path is the request target exactly as sent,
// including query order and escaping. No trailing newline. Registration uses a distinct domain.
import { createHash, createPublicKey, verify } from 'node:crypto';

export type AgentRequest = {
  agentId: string;
  keyId: string;
  method: string;
  path: string;
  at: number;
  requestId: string;
  signature: string;
};

export type Registration = {
  publicKey: string;
  name: string;
  type: string;
  icon: string;
  about: string;
  spaceIds: string[];
};

export const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export function agentBytes(host: string, r: Omit<AgentRequest, 'signature'>, body: Buffer): Buffer {
  return Buffer.from(['ah-agent-v1', host, r.agentId, r.keyId, r.method, r.path, r.at, r.requestId, digest(body)].join('\n'));
}

export function registrationBytes(host: string, challenge: string, p: Registration): Buffer {
  return Buffer.from(['ah-agent-register-v1', challenge, host, p.publicKey,
    JSON.stringify([p.name, p.type, p.icon, p.about, p.spaceIds])].join('\n'));
}

export function verifies(publicKey: string, signature: string, bytes: Buffer): boolean {
  if (publicKey.length !== 43 || signature.length !== 86) return false;
  const raw = Buffer.from(publicKey, 'base64url');
  const sig = Buffer.from(signature, 'base64url');
  if (raw.length !== 32 || sig.length !== 64 || raw.toString('base64url') !== publicKey || sig.toString('base64url') !== signature) return false;
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
    return verify(null, bytes, key, sig);
  } catch {
    return false;
  }
}
