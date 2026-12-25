// The relay: takes a sealed alert from a person's own host, opens the ticket that says which phone
// it's for, and passes it to Apple signed with the app's key. It can't read the alert, keeps nothing,
// and says nothing anywhere about who sent what to whom. One endpoint:
//
//   POST /v1/send   Authorization: Bearer <the host's sender key>
//   { "v": 1, "kind": "alert" | "quiet", "ticket": "t1.…", "box": "…" }
//
// The formats are in packages/protocol/README.md; what each answer means to a host, in README.md.
import { push, type AppleKey, type Way } from './apple.ts';
import { openTicket, Refused, type Phone, type SealingKey } from './ticket.ts';

/** Cloudflare's rate limiter: approximate, counted in each of its places, forgotten after the minute. */
type Limiter = { limit(q: { key: string }): Promise<{ success: boolean }> };
export type Env = {
  /** Secret, put in by scripts/secrets.mjs: Apple's team, key id and .p8, as JSON. */
  APPLE_KEY?: string;
  /** Secret, by the same: the keys tickets are sealed to, the one in use first. */
  SEALING_KEYS?: string;
  TOPIC?: string;
  WAY?: string;
  PER_PHONE?: Limiter;
  PER_ADDRESS?: Limiter;
  /** Tests only, and only this machine (apple.ts refuses anything else). */
  APPLE_STAND_IN?: string;
};

/** A box is always this long (2048 bytes inside), so anything else isn't one. */
const BOX = /^[\w-]{2768}$/;
const MAX_BODY = 8192;

const say = (status: number, error?: string, headers: Record<string, string> = {}) =>
  Response.json(error ? { ok: false, error } : { ok: true }, { status, headers: { 'cache-control': 'no-store', ...headers } });

/** Both secrets and both limiters, or nothing at all: a relay without its limits doesn't run. */
function configured(env: Env) {
  if (!env.APPLE_KEY || !env.SEALING_KEYS || !env.TOPIC || !env.PER_PHONE || !env.PER_ADDRESS || (env.WAY !== 'socket' && env.WAY !== 'fetch')) return null;
  try {
    const apple: AppleKey = { ...(JSON.parse(env.APPLE_KEY) as Omit<AppleKey, 'topic'>), topic: env.TOPIC };
    const keys = JSON.parse(env.SEALING_KEYS) as SealingKey[];
    return apple.teamId && apple.keyId && apple.key && keys.length ? { apple, keys, way: env.WAY as Way, perPhone: env.PER_PHONE, perAddress: env.PER_ADDRESS, secret: env.SEALING_KEYS } : null;
  } catch {
    return null;
  }
}

/** What a limiter counts by: it tells two apart and says nothing of either, not even to Cloudflare's counters. */
async function blind(secret: string, what: string): Promise<string> {
  const utf8 = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', utf8.encode(`limits\n${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8.encode(what)))));
}

/** The sender's address as Cloudflare saw it. Of an IPv6 one the first half: one household has all of the rest. */
function addressOf(request: Request): string {
  const ip = request.headers.get('cf-connecting-ip') ?? '';
  if (!ip.includes(':')) return ip;
  const [head = '', tail] = ip.split('::');
  const [front, back] = [head ? head.split(':') : [], tail ? tail.split(':') : []];
  const middle = tail === undefined ? [] : Array<string>(Math.max(0, 8 - front.length - back.length)).fill('0');
  return [...front, ...middle, ...back].slice(0, 4).map((part) => parseInt(part, 16).toString(16)).join(':');
}

/** The body, if it's no longer than any real one: read no further than that. */
async function read(request: Request): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = request.body?.getReader();
  if (!reader) return '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > MAX_BODY) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/send') return say(404, 'not_found');
    const relay = configured(env);
    if (!relay) return say(503, 'not_configured');
    const slow = () => say(429, 'slow_down', { 'retry-after': '60' });
    // Before any work: opening a ticket costs more than sending rubbish does.
    if (!(await relay.perAddress.limit({ key: await blind(relay.secret, `from ${addressOf(request)}`) })).success) return slow();

    const text = await read(request);
    if (text === null) return say(413, 'too_large');
    let q: Record<string, unknown> | null;
    try {
      q = JSON.parse(text) as Record<string, unknown> | null;
    } catch {
      q = null;
    }
    const sender = /^Bearer ([\w-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
    if (q?.v !== 1 || (q.kind !== 'alert' && q.kind !== 'quiet') || typeof q.ticket !== 'string' || typeof q.box !== 'string' || !BOX.test(q.box)) return say(400, 'bad_request');

    let phone: Phone;
    try {
      phone = await openTicket(q.ticket, sender ?? '', relay.keys);
    } catch (err) {
      // Why isn't said: to its own host all of it means "get a new one", and anyone else needn't know.
      if (err instanceof Refused) return say(401, 'ticket');
      console.error('a sealing key is unusable');
      return say(503, 'not_configured');
    }
    if (!(await relay.perPhone.limit({ key: await blind(relay.secret, `to ${phone.token}`) })).success) return slow();

    try {
      const { status, reason } = await push(relay.apple, phone, q.kind, q.box, { way: relay.way, standIn: env.APPLE_STAND_IN });
      if (status === 200) return say(200);
      // The phone's token is no good any more: Apple's three ways of saying so.
      if (status === 410 || (status === 400 && (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic'))) return say(410, 'gone');
      if (status === 429 && reason === 'TooManyRequests') return slow();
      // For whoever runs the relay (a key Apple refuses, say): Apple's word, and nobody's name.
      console.error(`apple: ${status} ${reason ?? ''}`.trim());
    } catch {
      // Not its message: a failed `fetch` may quote the address, and the phone's token is in it.
      console.error('apple: unreachable');
    }
    return say(502, 'apple');
  },
};
