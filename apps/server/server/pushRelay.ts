// Alerts for the App Store app while it's closed, through a relay (apps/relay): only the app's
// developer has the key Apple takes them with, so a host without one of its own (server/apns.ts)
// hands each alert, sealed, to a relay that has it. The words are sealed for the phone alone
// (server/pushBox.ts); the relay sees which phone, this host's address, the time, and whether it's an
// alert or a silent push. This host never learns the phone's token: it carries a ticket the app
// sealed for the relay (packages/protocol/README.md).
//
// Off until "pushRelay" in config.json names a relay, and for each phone until its owner turns it on.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { apnsPayload, resolvedPayload, type ApnsAlert, type ApnsEvents, type ApnsPreview, type ApnsResolved } from './apns.ts';
import { sealBox, type BoxKind } from './pushBox.ts';
import { DomainError } from './errors.ts';
import { InFlight } from './inFlight.ts';

/** Why a phone's alerts stopped: its ticket was refused (the app makes another), or its token is dead. */
export type RelayStopped = 'ticket' | 'gone';

type RelayDevice = {
  /** What the relay opens; null once it refused it. */
  ticket: string | null;
  /** The app's 32 bytes, base64url: what its boxes are sealed with. */
  secret: string;
  events: ApnsEvents;
  preview: ApnsPreview;
  /** The native sign-in it's for. */
  sessionId: string;
  /** The one that turned it on, if the app has signed in again since: its ticket names the key made from that. */
  sender?: string;
  label: string;
  at: number;
  stopped: RelayStopped | null;
};
type Stored = { key: string; devices: RelayDevice[] };

/** How one push went: `sent`, or why it didn't. */
export type RelayOutcome = 'sent' | RelayStopped | 'slow_down' | 'relay_unavailable';

const FILE = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'push-relay.json');
const TICKET_RE = /^t1\.[\w-]{1,16}\.[\w-]{100,900}$/;
const SECRET_RE = /^[\w-]{43}$/;
/** iOS delivers few silent pushes an hour: a burst of changed counts is one. */
const BADGE_INTERVAL_MS = 20_000;

export class PushRelayError extends DomainError {}

/** The relay's address: https, and nothing in it but the host. Plain http only to this machine, for tests. */
export function relayOrigin(url: string): string {
  const u = new URL(url);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && u.hostname === '127.0.0.1')) throw new Error('it must be an https:// address');
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/') throw new Error('it must be a host alone, like https://relay.example.com');
  return u.origin;
}

export class PushRelay {
  private origin: string | null = null;
  private devices = new Map<string, RelayDevice>();
  /** What each sign-in's sender key is made from; made the first time a relay is set. */
  private key: Buffer | null = null;
  /** The relay asked for quiet until then, by sign-in. */
  private paused = new Map<string, number>();
  /** The count of sessions that need you, and the last one phones were told. */
  private lastBadge: number | null = null;
  private toldBadge: number | null = null;
  private badgeTimer: NodeJS.Timeout | null = null;
  private badgeSentAt = 0;
  private file: string;

  /** `url`: "pushRelay" in config.json; none for a host with an Apple key of its own, which needs no relay. */
  constructor(url: string | null | undefined, opts: { file?: string } = {}) {
    this.file = opts.file ?? FILE;
    if (!url) return;
    try {
      this.origin = relayOrigin(url);
    } catch (err) {
      console.error(`alerts through a relay are off: "pushRelay" in config.json: ${(err as Error).message}`);
      return;
    }
    try {
      if (existsSync(this.file)) {
        const stored = JSON.parse(readFileSync(this.file, 'utf8')) as Stored;
        if (SECRET_RE.test(stored.key)) this.key = Buffer.from(stored.key, 'base64url');
        for (const d of stored.devices) if (SECRET_RE.test(d.secret)) this.devices.set(d.sessionId, d);
      }
    } catch {}
    if (!this.key) {
      // Tickets name the key they're for, so without it none of them would be taken.
      this.devices.clear();
      this.key = randomBytes(32);
      this.persist();
    }
  }

  get enabled() {
    return !!this.origin;
  }

  /** What this host proves to the relay that it's the one a sign-in's ticket is for. */
  private senderKey(sessionId: string): Buffer {
    return createHmac('sha256', this.key!).update(`sender ${this.devices.get(sessionId)?.sender ?? sessionId}`).digest();
  }

  /** Whether this sign-in may still be alerted (Auth.mayAlert). */
  mayAlert: (sessionId: string) => boolean = () => true;
  private sending = new InFlight();

  /** Whether this sign-in's device has alerts on, and they get through. */
  alerts(sessionId: string) {
    const d = this.devices.get(sessionId);
    return !!d?.ticket && (d.events.waiting || d.events.done);
  }

  /** The app signed in again: its registration is the new sign-in's, still sent with the key its ticket names. */
  move(from: string, to: string) {
    const d = this.devices.get(from);
    if (!d) return;
    this.devices.delete(from);
    this.devices.set(to, { ...d, sessionId: to, sender: d.sender ?? from });
    this.persist();
  }

  status(sessionId: string | null) {
    const mine = sessionId ? this.devices.get(sessionId) : undefined;
    return {
      configured: this.enabled,
      /** What the app puts in its ticket, so that only this host can use it. */
      sender: this.enabled && sessionId ? createHash('sha256').update(this.senderKey(sessionId)).digest('base64url') : null,
      registration: mine ? { events: mine.events, preview: mine.preview, at: mine.at, stopped: mine.stopped } : null,
    };
  }

  /** One per native sign-in: a new ticket, or a changed choice, replaces what was there. */
  register(d: { ticket: string; secret: string; events: ApnsEvents; preview: ApnsPreview; sessionId: string; label: string }) {
    if (!this.enabled) throw new PushRelayError(409, 'No relay for alerts is set on this host (see "pushRelay" in config.json)');
    if (!TICKET_RE.test(d.ticket)) throw new PushRelayError(400, 'invalid ticket');
    if (!SECRET_RE.test(d.secret) || Buffer.from(d.secret, 'base64url').length !== 32) throw new PushRelayError(400, 'invalid secret');
    const sender = this.devices.get(d.sessionId)?.sender;
    this.devices.set(d.sessionId, { ...(sender ? { sender } : {}), ticket: d.ticket, secret: d.secret, events: d.events, preview: d.preview, sessionId: d.sessionId, label: d.label.slice(0, 80), at: Date.now(), stopped: null });
    this.paused.delete(d.sessionId);
    this.persist();
  }

  /** Turned off, signed out, revoked, expired or removed: its ticket and secret go. */
  forgetSession(sessionId: string) {
    this.sending.stop(sessionId);
    this.paused.delete(sessionId);
    if (this.devices.delete(sessionId)) this.persist();
  }

  /** Forgets sign-ins that ended before this ran. */
  retain(live: Set<string>) {
    for (const id of [...this.devices.keys()]) if (!live.has(id)) this.forgetSession(id);
  }

  /** An alert for every phone that wants this event. Resolves once all are attempted. */
  async send(event: 'waiting' | 'done', alert: ApnsAlert): Promise<void> {
    if (!this.enabled) return;
    // The phone counts its badge from the alert itself.
    this.lastBadge = this.toldBadge = alert.badge;
    await this.toAll((d) => d.events[event], 'alert', (d) => apnsPayload(alert, event, d.preview));
  }

  /** Tells phones that alerted "needs you" for a session that it no longer waits; it has the new count too. */
  async resolved(r: ApnsResolved): Promise<void> {
    if (!this.enabled) return;
    this.lastBadge = this.toldBadge = r.waiting;
    await this.toAll((d) => d.events.waiting, 'quiet', () => resolvedPayload(r));
  }

  /** The count of sessions that need you changed with no alert to say so. */
  badge(count: number) {
    if (!this.enabled || count === this.lastBadge) return;
    this.lastBadge = count;
    if (this.badgeTimer) return;
    this.badgeTimer = setTimeout(() => {
      this.badgeTimer = null;
      // Told meanwhile, by an alert or one taken down.
      const badge = this.lastBadge ?? 0;
      if (badge === this.toldBadge) return;
      this.toldBadge = badge;
      this.badgeSentAt = Date.now();
      void this.toAll((d) => d.events.waiting, 'quiet', () => ({ aps: { badge } }));
    }, Math.max(0, this.badgeSentAt + BADGE_INTERVAL_MS - Date.now()));
    this.badgeTimer.unref?.();
  }

  /** An alert to the phone that asks, now: whether it works is best known before it's needed. */
  async test(sessionId: string, host: string): Promise<RelayOutcome> {
    const d = this.devices.get(sessionId);
    if (!d) throw new PushRelayError(409, 'alerts are off for this device');
    const badge = this.lastBadge ?? 0;
    return this.deliver(d, 'alert', { aps: { alert: { title: 'Alerts are on', body: `From ${host}` }, badge, sound: 'default', 'thread-id': 'test' }, ah: { v: 1, host, route: '', event: 'test', waiting: badge } });
  }

  private async toAll(wants: (d: RelayDevice) => boolean, kind: BoxKind, payload: (d: RelayDevice) => Parameters<typeof sealBox>[2]): Promise<void> {
    await Promise.all([...this.devices.values()].filter(wants).map((d) => this.deliver(d, kind, payload(d))));
  }

  private async deliver(d: RelayDevice, kind: BoxKind, payload: Parameters<typeof sealBox>[2]): Promise<RelayOutcome> {
    if (!d.ticket || !this.mayAlert(d.sessionId)) return d.stopped ?? 'ticket';
    if (Date.now() < (this.paused.get(d.sessionId) ?? 0)) return 'slow_down';
    const { ticket } = d;
    try {
      const box = sealBox(Buffer.from(d.secret, 'base64url'), kind, payload);
      const r = await this.sending.run(d.sessionId, (ended) => fetch(`${this.origin}/v1/send`, {
        method: 'POST',
        // Nothing of this host's but the key it proves itself with.
        headers: { authorization: `Bearer ${this.senderKey(d.sessionId).toString('base64url')}`, 'content-type': 'application/json', 'user-agent': 'ah' },
        body: JSON.stringify({ v: 1, kind, ticket, box }),
        // A ticket goes to the relay it's for and nowhere it points.
        redirect: 'error',
        signal: AbortSignal.any([ended, AbortSignal.timeout(15_000)]),
      }));
      await r.body?.cancel();
      if (r.status === 200) return 'sent';
      if (r.status === 401 || r.status === 410) {
        const why = r.status === 401 ? 'ticket' : 'gone';
        // Unless the app has given a new one meanwhile, or turned them off.
        if (this.devices.get(d.sessionId) === d && d.ticket === ticket) {
          d.ticket = null;
          d.stopped = why;
          this.persist();
        }
        return why;
      }
      if (r.status === 429) {
        const wait = Math.min(Math.max(Number(r.headers.get('retry-after')) || 60, 1), 600);
        this.paused.set(d.sessionId, Date.now() + wait * 1000);
        return 'slow_down';
      }
      console.error(`alert through the relay failed: ${r.status}`);
    } catch (err) {
      // Its sign-in ended while it was being sent.
      if ((err as Error).name === 'AbortError') return 'ticket';
      const cause = (err as { cause?: { code?: string } }).cause?.code;
      console.error(`alert through the relay failed: ${cause ?? (err as Error).message}`);
    }
    return 'relay_unavailable';
  }

  /** One write after another, each whole (as apns.ts writes). */
  private writing: Promise<void> = Promise.resolve();

  /** Once what it has been told is on disk (shutdown, tests). */
  settled(): Promise<void> {
    return this.writing;
  }

  private persist() {
    const data = JSON.stringify({ key: this.key!.toString('base64url'), devices: [...this.devices.values()] } satisfies Stored, null, 2);
    this.writing = this.writing
      .then(() => mkdir(dirname(this.file), { recursive: true, mode: 0o700 }))
      .then(() => writeFile(`${this.file}.part`, data, { mode: 0o600 }))
      .then(() => rename(`${this.file}.part`, this.file))
      .catch((err) => console.error(`writing ${this.file} failed:`, err));
  }
}
