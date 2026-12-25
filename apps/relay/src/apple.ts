// The relay's side of Apple's push service: the token it signs with the app's key, and the two
// things it ever sends: one fixed alert, and a silent push with no words at all.
import { connect } from 'cloudflare:sockets';
import { post, type Answer } from './h2.ts';
import { openTls } from './tls.ts';

export type Environment = 'sandbox' | 'production';
/** The app's push key, as Apple issues it. `key` is the .p8 file's text: a secret, never logged nor answered. */
export type AppleKey = { teamId: string; keyId: string; key: string; topic: string };
/** How Apple is reached: a socket this code speaks HTTP/2 over, or `fetch`, where Cloudflare's network speaks it for a Worker. */
export type Way = 'socket' | 'fetch';

const HOSTS: Record<Environment, string> = { sandbox: 'api.sandbox.push.apple.com', production: 'api.push.apple.com' };

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const utf8 = new TextEncoder();

async function readKey(pem: string): Promise<CryptoKey> {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

/**
 * Apple wants a token used for at least 20 minutes and refuses one over an hour old. Copies of a
 * Worker share nothing, so each takes its date from the same half hour and keeps it until the next.
 */
const TOKEN_SECONDS = 30 * 60;
let kept: { of: string; iat: number; token: Promise<string> } | null = null;

export function signingToken(apple: AppleKey, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000 / TOKEN_SECONDS) * TOKEN_SECONDS;
  const of = `${apple.teamId}\n${apple.keyId}\n${apple.key}`;
  if (kept?.of === of && kept.iat === iat) return kept.token;
  const token = sign(apple, iat);
  kept = { of, iat, token };
  // A key that can't be read is tried again: it may have been put right.
  token.catch(() => kept?.token === token && (kept = null));
  return token;
}

async function sign(apple: AppleKey, iat: number): Promise<string> {
  const part = (v: object) => base64url(utf8.encode(JSON.stringify(v)));
  const words = `${part({ alg: 'ES256', kid: apple.keyId })}.${part({ iss: apple.teamId, iat })}`;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await readKey(apple.key), utf8.encode(words));
  return `${words}.${base64url(new Uint8Array(signature))}`;
}

/** `alert`: something to show, which the app's extension opens first. `quiet`: for the app itself, shown to nobody. */
export type Kind = 'alert' | 'quiet';

/** What Apple, and a phone that can't open the box, are shown. The host has no say in it. */
function payload(kind: Kind, box: string): string {
  const aps = kind === 'alert' ? { alert: { title: 'Agent House', body: 'Something needs a look' }, sound: 'default', 'mutable-content': 1 } : { 'content-available': 1 };
  return JSON.stringify({ aps, ah: { v: 2, box } });
}

/** Apple's limit for an alert. */
const MAX_PAYLOAD = 4096;
/**
 * How each goes: Apple keeps trying a phone that's off for as long as the app takes an alert's box
 * for a new one, and takes a silent push only at the lower priority.
 */
const HOW: Record<Kind, { type: string; priority: string; seconds: number }> = {
  alert: { type: 'alert', priority: '10', seconds: 3600 },
  quiet: { type: 'background', priority: '5', seconds: 600 },
};

export type Sent = { status: number; reason?: string };
export type Reach = { way: Way; /** A stand-in for Apple on this machine, in tests. */ standIn?: string };

/** One push to one phone. Throws when Apple couldn't be reached; what it answers is the result. */
export async function push(apple: AppleKey, to: { token: string; environment: Environment }, kind: Kind, box: string, reach: Reach, now = Date.now()): Promise<Sent> {
  if (!/^[0-9a-f]{64,200}$/.test(to.token)) throw new Error('not a device token');
  const body = utf8.encode(payload(kind, box));
  if (body.length > MAX_PAYLOAD) throw new Error('over the size Apple takes');
  const how = HOW[kind];
  return ask(to.environment, `/3/device/${to.token}`, {
    authorization: `bearer ${await signingToken(apple, now)}`,
    'apns-topic': apple.topic,
    'apns-push-type': how.type,
    'apns-priority': how.priority,
    'apns-expiration': String(Math.floor(now / 1000) + how.seconds),
  }, body, reach);
}

/** Whether Apple's test host can be reached this way: with no key it says so (403 MissingProviderToken), and nobody is sent anything. */
export function knock(reach: Reach): Promise<Sent> {
  return ask('sandbox', `/3/device/${'0'.repeat(64)}`, { 'apns-topic': 'none' }, utf8.encode('{"aps":{}}'), reach);
}

async function ask(environment: Environment, path: string, headers: Record<string, string>, body: Uint8Array<ArrayBuffer>, { way, standIn }: Reach): Promise<Sent> {
  // Never anywhere else: a phone's token and the app's signature must not travel to another host.
  if (standIn && !/^127\.0\.0\.1:\d+$/.test(standIn)) throw new Error('a stand-in for Apple is on this machine only');
  const host = HOSTS[environment];
  if (way === 'fetch') {
    const r = await fetch(`${standIn ? `http://${standIn}` : `https://${host}`}${path}`, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    return read({ status: r.status, body: await r.text() });
  }
  const socket = standIn ? connect({ hostname: '127.0.0.1', port: Number(standIn.split(':')[1]) }, { secureTransport: 'off' }) : openTls(host);
  return read(await post(socket, host, path, headers, body));
}

/** Apple's answer: its status, and its word for why, if that's what it is. */
function read({ status, body }: Answer): Sent {
  let reason: unknown;
  try {
    reason = (JSON.parse(body) as { reason?: unknown }).reason;
  } catch {}
  return { status, ...(typeof reason === 'string' && /^[A-Za-z]{1,60}$/.test(reason) ? { reason } : {}) };
}
