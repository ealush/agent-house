// The ticket: a phone's device token, sealed by the app to this relay's public key for one host
// (packages/protocol/README.md has the format). The host carries it without being able to read it;
// only this opens it, and only for the host that proves it's the one it was made for.
//
// HPKE (RFC 9180) in base mode with DHKEM(P-256, HKDF-SHA256), HKDF-SHA256 and AES-256-GCM, which the
// app has in CryptoKit. WebCrypto has its parts but not the whole, so the few steps are here.
import type { Environment } from './apple.ts';

/** A sealing key as its secret holds it: a private JWK with the name tickets call it by. */
export type SealingKey = { kid: string; kty: string; crv: string; x: string; y: string; d: string };
export type Phone = { token: string; environment: Environment };

/** A ticket this relay won't use: not its own, not whole, too old, or another host's. The host is told only that. */
export class Refused extends Error {}

const INFO = new TextEncoder().encode('agent-house push ticket v1');
/** The app makes a new one long before, whenever it connects; a phone that hasn't in this long is alerted no more. */
const MAX_AGE_SECONDS = 90 * 86_400;
/** A phone's clock may be ahead of ours. */
const AHEAD_SECONDS = 86_400;
const MAX_TICKET = 1024;

const utf8 = new TextEncoder();

export function fromBase64url(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[\w-]*$/.test(s)) throw new Refused('not base64url');
  try {
    return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  } catch {
    throw new Refused('not base64url');
  }
}

function join(...parts: Array<string | Uint8Array | number[]>): Uint8Array<ArrayBuffer> {
  const all = parts.map((p) => (typeof p === 'string' ? utf8.encode(p) : p));
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  // An empty key and one of zeros are the same to HMAC, and WebCrypto may refuse an empty one.
  const k = await crypto.subtle.importKey('raw', key.length ? key : new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

const KEM = join('KEM', [0, 0x10]);
const SUITE = join('HPKE', [0, 0x10, 0, 1, 0, 2]);
const NONE = new Uint8Array();
/** RFC 9180, section 4: LabeledExtract, and LabeledExpand for at most one block of output. */
const extract = (suite: Uint8Array, salt: Uint8Array<ArrayBuffer>, label: string, ikm: Uint8Array) => hmac(salt, join('HPKE-v1', suite, label, ikm));
const expand = async (suite: Uint8Array, prk: Uint8Array<ArrayBuffer>, label: string, info: Uint8Array, n: number) =>
  (await hmac(prk, join([0, n], 'HPKE-v1', suite, label, info, [1]))).slice(0, n);

/** Opens what was sealed to `key`: the sender's one-time public key (65 bytes), then the ciphertext. */
export async function hpkeOpen(key: SealingKey, info: Uint8Array, aad: Uint8Array<ArrayBuffer>, sealed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const enc = sealed.slice(0, 65);
  const own = join([4], fromBase64url(key.x), fromBase64url(key.y));
  const { kty, crv, x, y, d } = key;
  const secretKey = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  let dh: Uint8Array;
  try {
    // Refuses a point that isn't on the curve, as RFC 9180 (7.1.4) asks.
    const theirs = await crypto.subtle.importKey('raw', enc, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    dh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, secretKey, 256));
  } catch {
    throw new Refused('no key to open it with');
  }
  const shared = await expand(KEM, await extract(KEM, NONE, 'eae_prk', dh), 'shared_secret', join(enc, own), 32);
  const context = join([0], await extract(SUITE, NONE, 'psk_id_hash', NONE), await extract(SUITE, NONE, 'info_hash', info));
  const secret = await extract(SUITE, shared, 'secret', NONE);
  const aes = await crypto.subtle.importKey('raw', await expand(SUITE, secret, 'key', context, 32), 'AES-GCM', false, ['decrypt']);
  const iv = await expand(SUITE, secret, 'base_nonce', context, 12);
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, aes, sealed.slice(65)));
  } catch {
    throw new Refused("doesn't open");
  }
}

/** The phone a ticket is for, if `senderKey` is the key of the host it was made for. Throws `Refused` for any other. */
export async function openTicket(ticket: string, senderKey: string, keys: SealingKey[], now = Date.now()): Promise<Phone> {
  const [, kid = '', sealed = ''] = ticket.length <= MAX_TICKET ? (/^t1\.([\w-]{1,16})\.([\w-]+)$/.exec(ticket) ?? []) : [];
  const key = keys.find((k) => k.kid === kid);
  if (!key) throw new Refused('no such key');
  const text = new TextDecoder().decode(await hpkeOpen(key, INFO, utf8.encode(kid), fromBase64url(sealed)));
  let t: Record<string, unknown>;
  try {
    t = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Refused('not a ticket');
  }
  const seconds = now / 1000;
  if (t?.v !== 1 || typeof t.token !== 'string' || !/^[0-9a-f]{64,200}$/.test(t.token) || (t.env !== 'sandbox' && t.env !== 'production') || typeof t.iat !== 'number' || typeof t.sender !== 'string') throw new Refused('not a ticket');
  if (!(t.iat > seconds - MAX_AGE_SECONDS && t.iat < seconds + AHEAD_SECONDS)) throw new Refused('too old');
  const proof = fromBase64url(senderKey);
  if (proof.length !== 32) throw new Refused("another host's");
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', proof));
  const meant = fromBase64url(t.sender);
  if (meant.length !== hash.length || !hash.every((b, i) => b === meant[i])) throw new Refused("another host's");
  return { token: t.token, environment: t.env };
}
