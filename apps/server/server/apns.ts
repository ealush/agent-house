// Native push (APNs) for the iPhone/iPad app, beside Web Push (server/push.ts): the same
// transitions alert the same events, delivered through Apple's provider API with a
// token-signed (ES256 JWT) HTTP/2 connection. Device tokens belong to one native sign-in:
// signing out, being revoked, removing the device or its last day forgets them, and stops what's
// on its way out. Unused for a day it lets nobody in, but its alerts go on (auth.ts `alertsOnly`).
//
// Configured on the host only ("apns" in config.json): the team, the .p8 key Apple issued
// for it and the app's bundle id. Without it, registration is refused and nothing is sent.
import { connect, constants, type ClientHttp2Session } from 'node:http2';
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { WindowView } from './sessions.ts';
import { asks } from './askLine.ts';
import { DomainError } from './errors.ts';
import { InFlight } from './inFlight.ts';

export type ApnsConfig = { teamId: string; keyId: string; keyFile: string; topic: string };
export type ApnsEnvironment = 'sandbox' | 'production';
/** What a lock screen shows: everything Web Push shows, or only that something happened. */
export type ApnsPreview = 'full' | 'private';
export type ApnsEvents = { waiting: boolean; done: boolean };

export type ApnsDevice = {
  token: string;
  environment: ApnsEnvironment;
  events: ApnsEvents;
  preview: ApnsPreview;
  /** The native sign-in that registered it, and its device key. */
  sessionId: string;
  deviceId: string;
  label: string;
  at: number;
};

/**
 * An alert as server/push.ts builds it, plus what the app needs to route and act on it.
 * `tag` groups and replaces alerts (a session uid, or a review layer); `route` is the
 * same fragment the web app opens ("<uid>", "review/<stack>/<pr>").
 */
export type ApnsAlert = {
  title: string;
  body: string;
  tag: string;
  route: string;
  host: string;
  badge: number;
  /** Approve/Deny can answer it, and `body` says all that a yes would run. */
  answerable: boolean;
  /** The prompt a "needs you" alert is about (`WindowView.askId`): Approve/Deny sends it back. */
  prompt?: string | null;
};

/** A session that had alerted "needs you" stopped waiting (answered anywhere, moved on, ended). */
export type ApnsResolved = { route: string; host: string; tag: string; waiting: number };

const FILE = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'apns.json');
const ACTIVITIES_FILE = join(dirname(FILE), 'apns-activities.json');
const ORIGINS: Record<ApnsEnvironment, string> = { sandbox: 'https://api.sandbox.push.apple.com', production: 'https://api.push.apple.com' };
/** Apple accepts a provider token for an hour; refresh well before that, but not more than every 20 minutes. */
const JWT_MAX_AGE_MS = 40 * 60_000;
const TOKEN_RE = /^[0-9a-f]{64,200}$/;
/** Badge-only updates (a session stopped needing you) are coalesced to at most one per interval. */
const BADGE_INTERVAL_MS = 20_000;

/**
 * A Live Activity the app started on a device for one session (you sent it a message from
 * there), and the push token ActivityKit gave it. The host moves it along the Lock Screen
 * and Dynamic Island as the session works, waits on you and finishes, then ends it.
 */
export type ApnsActivity = {
  uid: string;
  token: string;
  environment: ApnsEnvironment;
  /** The native sign-in that started it: signing out or being revoked forgets it. */
  sessionId: string;
  preview: ApnsPreview;
  at: number;
  /** The session was seen at work since it started: only then does a stopped session end it. */
  started: boolean;
  /** The last state sent, so only a change goes out. */
  sent: ActivityState | null;
  sentAt: number;
};

/**
 * The app's `SessionAttributes.ContentState`: these keys and values decode on the device as-is.
 * `starting` (resuming, or picking up after a failure), `failed` (recovery gave up) and
 * `interrupted` (gone in a crash or restart, server/interruptions) are newer phases, and `until` a
 * newer optional key: a client that doesn't know them shows the phase name.
 */
export type ActivityState = {
  phase: 'working' | 'waiting' | 'finished' | 'limited' | 'starting' | 'failed' | 'interrupted';
  /** What it's doing, what it asks, or when its limit resets; null on a private preview. */
  detail: string | null;
  /**
   * An app that knows no `whole` draws Approve on this alone, under a `detail` it cuts at two lines: how
   * much of it shows depends on the phone and its text size, at the largest hardly a word. So never.
   */
  answerable: boolean;
  /** `detail` says all that a yes would do (askLine.ts): Approve may stand under it where all of it is drawn. */
  whole?: true;
  /** The request `whole` is about (`WindowView.askId`): an answer pressed late is never for the next one. */
  prompt?: string;
  /** When this phase began, seconds since 1970 (the Lock Screen counts up from it). */
  since: number;
  /** A limit's reset, or when ah will carry on (server/recovery), seconds since 1970. */
  until?: number | null;
};

/** A Live Activity lasts eight hours at most; its token is no use after that. */
const ACTIVITY_MAX_AGE_MS = 8 * 3600_000;
/** What it's doing changes all the time: one such update per interval, at low priority. */
const ACTIVITY_DETAIL_INTERVAL_MS = 15_000;
/** A finished session stays on the Lock Screen this long, then leaves. */
const ACTIVITY_LINGER_S = 15 * 60;

/**
 * The last thing said in a session, as a list shows it under its title: the agent's words, or
 * yours ("You: …") while it works on them and hasn't answered yet. One line, at most `max`.
 */
export function lastSaid(reply: WindowView['reply'], max = 120): string | null {
  const flat = reply?.text.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  const said = reply!.role === 'user' ? `You: ${flat}` : flat;
  return said.length > max ? said.slice(0, max - 1) + '…' : said;
}

/**
 * What a session's Live Activity says now; `detail` is one short line. While it works, the
 * last thing said rather than the tool it's running ("$ cd /tmp/…" says little about where a
 * conversation is), and once it's done, its answer; the tool only where there's no transcript.
 */
export function activityState(w: Pick<WindowView, 'status' | 'detail' | 'limit' | 'ask' | 'answerable'> & Partial<Pick<WindowView, 'askId' | 'recovery' | 'limitResetsAt' | 'reply'>>, since: number): ActivityState {
  const line = (t: string | null | undefined) => {
    const first = t?.split('\n').map((l) => l.trim()).find(Boolean) ?? null;
    return first && first.length > 120 ? first.slice(0, 119) + '…' : first;
  };
  const said = lastSaid(w.reply);
  const asked = asks(w);
  // Recovery (server/recovery) says more than the screen: whether ah will carry on, and when.
  const r = w.status === 'busy' ? null : w.recovery;
  if (r?.state === 'failed') return { phase: 'failed', detail: line(r.evidence), answerable: false, since };
  if (r?.state === 'resuming') return { phase: 'starting', detail: 'Picking up again', answerable: false, since };
  if (r?.state === 'needs_user') return { phase: 'waiting', detail: line(r.reason === 'credentials' ? 'Sign the agent in again' : r.evidence), answerable: false, since };
  if (r?.state === 'scheduled') return { phase: 'limited', detail: line(r.reason === 'rate_limit' ? `Going on after the reset (${r.evidence})` : `Trying again (${r.evidence})`), answerable: false, since, until: r.nextAttemptAt };
  if (w.limit && w.status !== 'busy') return { phase: 'limited', detail: line(w.limit), answerable: false, since, until: w.limitResetsAt ?? r?.resetsAt ?? null };
  if (w.status === 'waiting') return { phase: 'waiting', detail: line(asked.line || said || w.detail), answerable: false, ...(w.answerable && asked.whole ? { whole: true as const, ...(w.askId ? { prompt: w.askId } : {}) } : {}), since };
  if (w.status === 'busy') return { phase: 'working', detail: said ?? line(w.detail), answerable: false, since };
  return { phase: 'finished', detail: w.reply?.role === 'assistant' ? said : null, answerable: false, since };
}

export class ApnsError extends DomainError {}

/**
 * The provider origin: Apple's, or a loopback plaintext HTTP/2 stand-in when a test sets
 * AH_APNS_ORIGIN (never anything else: a token must not travel to an arbitrary host).
 */
export function apnsOrigin(environment: ApnsEnvironment, override = process.env.AH_APNS_ORIGIN): string {
  if (override) {
    const u = new URL(override);
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error('AH_APNS_ORIGIN must be a loopback http:// address');
    return u.origin;
  }
  return ORIGINS[environment];
}

/** The provider authentication token: ES256 over {alg, kid}.{iss, iat}. */
export function providerToken(config: Pick<ApnsConfig, 'teamId' | 'keyId'>, key: KeyObject, issuedAt = Math.floor(Date.now() / 1000)): string {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const input = `${part({ alg: 'ES256', kid: config.keyId })}.${part({ iss: config.teamId, iat: issuedAt })}`;
  const signature = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${input}.${signature}`;
}

/** The notification body. `private` keeps the session's title and question off the lock screen. */
export function apnsPayload(alert: ApnsAlert, event: 'waiting' | 'done', preview: ApnsPreview) {
  const titles = { waiting: 'A session needs you', done: 'A session finished' };
  return {
    aps: {
      alert: preview === 'full' ? { title: alert.title, body: alert.body } : { title: titles[event] },
      badge: alert.badge,
      sound: 'default',
      'thread-id': alert.tag,
      'interruption-level': event === 'waiting' ? 'time-sensitive' : 'active',
      // Approve/Deny on the notification only where one tap is safe: a known permission prompt, and
      // words that say all of it, which a private preview never does. Else a tap opens the session.
      ...(event === 'waiting' && alert.answerable && preview === 'full' ? { category: 'AH_APPROVAL' } : {}),
      // A finished session takes a reply from the notification (the app sends it like any message).
      ...(event === 'done' && !alert.route.startsWith('review') ? { category: 'AH_REPLY' } : {}),
    },
    // `waiting`: this host's sessions needing you, for a device that adds up several hosts.
    ah: { v: 1, host: alert.host, route: alert.route, event, waiting: alert.badge, ...(event === 'waiting' && alert.prompt ? { prompt: alert.prompt } : {}) },
  };
}

/**
 * A quiet background push that wakes the app to take a "needs you" alert out of
 * Notification Center once the session stops waiting, and to count its badge again. No
 * alert, sound or badge of its own: iOS delivers these as its budget allows.
 */
export function resolvedPayload(r: ApnsResolved) {
  return { aps: { 'content-available': 1 }, ah: { v: 1, host: r.host, route: r.route, event: 'resolved', waiting: r.waiting } };
}

type Delivery = { status: number; reason?: string };
type Transport = (origin: string, path: string, headers: Record<string, string>, body: string, signal?: AbortSignal) => Promise<Delivery>;

/** One HTTP/2 connection per provider origin, reopened when it closes. */
export function http2Transport(): Transport {
  const sessions = new Map<string, ClientHttp2Session>();
  const session = (origin: string) => {
    const open = sessions.get(origin);
    if (open && !open.closed && !open.destroyed) return open;
    const s = connect(origin);
    s.on('error', (err) => console.warn(`apns connection: ${err.message}`));
    s.on('close', () => sessions.get(origin) === s && sessions.delete(origin));
    s.unref();
    sessions.set(origin, s);
    return s;
  };
  return (origin, path, headers, body, signal) =>
    new Promise((resolve, reject) => {
      const req = session(origin).request({ [constants.HTTP2_HEADER_METHOD]: 'POST', [constants.HTTP2_HEADER_PATH]: path, ...headers }, { signal });
      let status = 0;
      let text = '';
      req.setTimeout(10_000, () => req.close(constants.NGHTTP2_CANCEL));
      req.on('response', (h) => (status = Number(h[constants.HTTP2_HEADER_STATUS])));
      req.setEncoding('utf8');
      req.on('data', (d) => (text += d));
      req.on('end', () => {
        let reason: string | undefined;
        try {
          reason = text ? JSON.parse(text).reason : undefined;
        } catch {}
        resolve({ status, reason });
      });
      req.on('error', reject);
      req.end(body);
    });
}

export class Apns {
  private devices = new Map<string, ApnsDevice>();
  /** Live Activities by token. */
  private activities = new Map<string, ApnsActivity>();
  private activitiesFile: string;
  private key: KeyObject | null = null;
  private jwt: { value: string; at: number } | null = null;
  private lastBadge: number | null = null;
  private badgeTimer: NodeJS.Timeout | null = null;
  private badgeSentAt = 0;
  readonly config: ApnsConfig | null;
  private file: string;
  private transport: Transport;

  constructor(config: ApnsConfig | null | undefined, opts: { file?: string; activitiesFile?: string; transport?: Transport } = {}) {
    this.file = opts.file ?? FILE;
    this.activitiesFile = opts.activitiesFile ?? (opts.file ? opts.file.replace(/(\.json)?$/, '-activities.json') : ACTIVITIES_FILE);
    this.transport = opts.transport ?? http2Transport();
    this.config = config && config.teamId && config.keyId && config.keyFile && config.topic ? config : null;
    if (this.config) {
      try {
        this.key = createPrivateKey(readFileSync(this.config.keyFile.replace(/^~(?=\/)/, homedir()), 'utf8'));
      } catch (err) {
        // A missing key disables APNs rather than failing every alert later.
        console.error(`APNs disabled: can't read ${this.config.keyFile} (${(err as Error).message})`);
        this.config = null;
      }
    }
    try {
      if (existsSync(this.file)) for (const d of JSON.parse(readFileSync(this.file, 'utf8')) as ApnsDevice[]) if (TOKEN_RE.test(d.token)) this.devices.set(d.token, d);
    } catch {}
    try {
      const fresh = Date.now() - ACTIVITY_MAX_AGE_MS;
      if (existsSync(this.activitiesFile))
        for (const a of JSON.parse(readFileSync(this.activitiesFile, 'utf8')) as ApnsActivity[]) if (TOKEN_RE.test(a.token) && a.at > fresh) this.activities.set(a.token, a);
    } catch {}
  }

  /** Whether this sign-in may still be alerted (Auth.mayAlert). */
  mayAlert: (sessionId: string) => boolean = () => true;
  private sending = new InFlight();

  get enabled() {
    return !!this.config && !!this.key;
  }

  /** Whether this sign-in's device has alerts on. */
  alerts(sessionId: string) {
    return [...this.devices.values()].some((d) => d.sessionId === sessionId && (d.events.waiting || d.events.done));
  }

  /** The app signed in again: its registration is the new sign-in's. */
  move(from: string, to: string) {
    const mine = [...this.devices.values()].filter((d) => d.sessionId === from);
    for (const d of mine) d.sessionId = to;
    if (mine.length) this.persist();
  }

  status(sessionId: string | null) {
    const mine = sessionId ? [...this.devices.values()].find((d) => d.sessionId === sessionId) : undefined;
    return {
      configured: this.enabled,
      topic: this.config?.topic ?? null,
      registration: mine ? { environment: mine.environment, events: mine.events, preview: mine.preview, at: mine.at } : null,
    };
  }

  register(d: Omit<ApnsDevice, 'at'>) {
    if (!this.enabled) throw new ApnsError(409, 'APNs is not configured on this host (see "apns" in config.json)');
    const token = d.token.toLowerCase();
    if (!TOKEN_RE.test(token)) throw new ApnsError(400, 'invalid device token');
    if (d.environment !== 'sandbox' && d.environment !== 'production') throw new ApnsError(400, 'invalid environment');
    // One registration per native sign-in: a reinstall's new token replaces the old one.
    for (const [t, x] of this.devices) if (x.sessionId === d.sessionId || t === token) this.devices.delete(t);
    this.devices.set(token, { ...d, token, preview: d.preview === 'private' ? 'private' : 'full', label: d.label.slice(0, 80), at: Date.now() });
    this.persist();
  }

  unregister(sessionId: string) {
    this.sending.stop(sessionId);
    let changed = false;
    for (const [t, d] of this.devices) if (d.sessionId === sessionId && this.devices.delete(t)) changed = true;
    if (changed) this.persist();
  }

  /** Forgets registrations and activities whose sign-in no longer exists (ended before this ran). */
  retain(live: Set<string>) {
    for (const d of [...this.devices.values()]) if (!live.has(d.sessionId)) this.unregister(d.sessionId);
    for (const a of [...this.activities.values()]) if (!live.has(a.sessionId)) this.forgetSession(a.sessionId);
  }

  /** A native sign-in ended (signed out, revoked, expired, device removed): stop alerting it. */
  forgetSession(sessionId: string) {
    this.unregister(sessionId);
    this.forgetActivities(sessionId);
  }

  forgetActivities(sessionId: string) {
    let changed = false;
    for (const [t, a] of this.activities) if (a.sessionId === sessionId && this.activities.delete(t)) changed = true;
    if (changed) this.persistActivities();
  }

  /**
   * A Live Activity the app started for session `uid`. Its preview follows the sign-in's alerts.
   * `rotated`: ActivityKit gave the same activity a new token; it carries on where it was.
   */
  registerActivity(a: Pick<ApnsActivity, 'uid' | 'token' | 'environment' | 'sessionId'> & { rotated?: boolean }) {
    if (!this.enabled) throw new ApnsError(409, 'APNs is not configured on this host (see "apns" in config.json)');
    const token = a.token.toLowerCase();
    if (!TOKEN_RE.test(token)) throw new ApnsError(400, 'invalid activity token');
    if (a.environment !== 'sandbox' && a.environment !== 'production') throw new ApnsError(400, 'invalid environment');
    if (!a.uid || a.uid.length > 200) throw new ApnsError(400, 'invalid session');
    // One per session per sign-in: a new one (a new message) replaces the last; a rotated token
    // keeps the activity's age and what it last showed.
    const prev = [...this.activities.values()].find((x) => x.sessionId === a.sessionId && x.uid === a.uid);
    for (const [t, x] of this.activities) if ((x.sessionId === a.sessionId && x.uid === a.uid) || t === token) this.activities.delete(t);
    const preview = [...this.devices.values()].find((d) => d.sessionId === a.sessionId)?.preview ?? 'full';
    const kept = a.rotated && prev ? { at: prev.at, started: prev.started, sent: prev.sent, sentAt: prev.sentAt } : { at: Date.now(), started: false, sent: null, sentAt: 0 };
    this.activities.set(token, { uid: a.uid, token, environment: a.environment, sessionId: a.sessionId, preview, ...kept });
    this.persistActivities();
  }

  /** The app ended it (dismissed, or a new one took its place). */
  unregisterActivity(sessionId: string, uid: string) {
    let changed = false;
    for (const [t, a] of this.activities) if (a.sessionId === sessionId && a.uid === uid && this.activities.delete(t)) changed = true;
    if (changed) this.persistActivities();
  }

  activityCount(sessionId: string) {
    return [...this.activities.values()].filter((a) => a.sessionId === sessionId).length;
  }

  /**
   * Called every tick with every window: each Live Activity follows its session. A change of
   * phase goes out at once (high priority when it needs you); a new line of what it's doing,
   * at most every 15 s at low priority (Apple budgets these). A session that stops working
   * ends its activity, which lingers a while showing how it finished.
   */
  /** How a session that's gone ended, when it didn't just finish (server/interruptions). */
  goneAs: (uid: string) => Pick<ActivityState, 'phase' | 'detail'> | null = () => null;

  follow(windows: WindowView[]) {
    if (!this.enabled || !this.activities.size) return;
    const byUid = new Map(windows.map((w) => [w.uid, w]));
    const t = Date.now();
    let changed = false;
    for (const a of [...this.activities.values()]) {
      const w = byUid.get(a.uid);
      if (t - a.at > ACTIVITY_MAX_AGE_MS || (!w && a.started)) {
        // Too old for Apple, or the session is gone: end it if it was showing anything, saying
        // so when it didn't finish but was cut off.
        if (a.sent) void this.deliverActivity(a, { ...a.sent, phase: 'finished', detail: null, answerable: false, whole: undefined, prompt: undefined, until: null, ...(w ? null : this.goneAs(a.uid)) }, 'end');
        this.activities.delete(a.token);
        changed = true;
        continue;
      }
      if (!w) continue;
      // Working, or recovering (resuming, limited with a plan): the activity follows it.
      const working = w.status === 'busy' || w.status === 'waiting' || w.recovery?.state === 'resuming' || w.recovery?.state === 'scheduled';
      if (!a.started && !working) continue; // the message hasn't reached it yet
      if (!a.started) (a.started = true), (changed = true);
      const phaseChanged = !a.sent || activityState(w, 0).phase !== a.sent.phase;
      const next = activityState(w, phaseChanged ? Math.floor(t / 1000) : a.sent!.since);
      if (a.preview === 'private') {
        next.detail = null;
        delete next.whole;
        delete next.prompt;
      }
      if (a.sent && next.phase === a.sent.phase && next.detail === a.sent.detail && next.answerable === a.sent.answerable && next.prompt === a.sent.prompt && next.whole === a.sent.whole && (next.until ?? null) === (a.sent.until ?? null)) continue;
      const quiet = !phaseChanged && next.answerable === a.sent!.answerable && next.whole === a.sent!.whole && next.prompt === a.sent!.prompt;
      if (quiet && t - a.sentAt < ACTIVITY_DETAIL_INTERVAL_MS) continue;
      // A limit ends it unless ah will carry on by itself (recovery scheduled): then it stays.
      const end = next.phase === 'finished' || next.phase === 'failed' || (next.phase === 'limited' && w.recovery?.state !== 'scheduled');
      a.sent = next;
      a.sentAt = t;
      void this.deliverActivity(a, next, end ? 'end' : 'update', quiet ? '5' : '10');
      if (end) this.activities.delete(a.token);
      changed = true;
    }
    if (changed) this.persistActivities();
  }

  private deliverActivity(a: ApnsActivity, state: ActivityState, event: 'update' | 'end', priority = '10') {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      aps: {
        timestamp: now,
        event,
        'content-state': state,
        ...(event === 'end' ? { 'dismissal-date': now + ACTIVITY_LINGER_S } : {}),
      },
    };
    return this.deliver(a, payload, { 'apns-push-type': 'liveactivity', 'apns-priority': priority, 'apns-topic': `${this.config!.topic}.push-type.liveactivity` }, () => {
      if (this.activities.delete(a.token)) this.persistActivities();
    });
  }

  private token(): string {
    const t = Date.now();
    if (!this.jwt || t - this.jwt.at > JWT_MAX_AGE_MS) this.jwt = { value: providerToken(this.config!, this.key!), at: t };
    return this.jwt.value;
  }

  /** An alert for every registered device that wants this event. Resolves once all are attempted. */
  async send(event: 'waiting' | 'done', alert: ApnsAlert): Promise<void> {
    if (!this.enabled) return;
    this.lastBadge = alert.badge;
    const targets = [...this.devices.values()].filter((d) => d.events[event]);
    await Promise.all(
      targets.map((d) =>
        this.deliver(d, apnsPayload(alert, event, d.preview), {
          'apns-push-type': 'alert',
          'apns-priority': event === 'waiting' ? '10' : '5',
          // A phone that was off for a while still hears that a session needs you.
          'apns-expiration': String(Math.floor(Date.now() / 1000) + 3600),
          // A newer alert for the same session replaces the older one on the device.
          'apns-collapse-id': alert.tag.slice(0, 64),
        }),
      ),
    );
  }

  /** Tells devices that alerted "needs you" for a session that it no longer waits. */
  async resolved(r: ApnsResolved): Promise<void> {
    if (!this.enabled) return;
    const targets = [...this.devices.values()].filter((d) => d.events.waiting);
    await Promise.all(
      targets.map((d) =>
        this.deliver(d, resolvedPayload(r), {
          'apns-push-type': 'background',
          // Background pushes must go at priority 5.
          'apns-priority': '5',
          'apns-expiration': String(Math.floor(Date.now() / 1000) + 600),
          'apns-collapse-id': `resolved-${r.tag}`.slice(0, 64),
        }),
      ),
    );
  }

  /**
   * The app icon's badge counts sessions that need you. When that count changes without
   * an alert (answered elsewhere, or the agent moved on), devices get a badge-only update,
   * coalesced so a burst of changes is one push.
   */
  badge(count: number) {
    if (!this.enabled || count === this.lastBadge) return;
    this.lastBadge = count;
    if (this.badgeTimer) return;
    const wait = Math.max(0, this.badgeSentAt + BADGE_INTERVAL_MS - Date.now());
    this.badgeTimer = setTimeout(() => {
      this.badgeTimer = null;
      this.badgeSentAt = Date.now();
      const badge = this.lastBadge ?? 0;
      const targets = [...this.devices.values()].filter((d) => d.events.waiting);
      void Promise.all(targets.map((d) => this.deliver(d, { aps: { badge } }, { 'apns-push-type': 'alert', 'apns-priority': '5' })));
    }, wait);
    this.badgeTimer.unref?.();
  }

  private async deliver(d: Pick<ApnsDevice, 'token' | 'environment' | 'sessionId'> & { label?: string }, payload: object, headers: Record<string, string>, gone = () => void (this.devices.delete(d.token) && this.persist())) {
    if (!this.mayAlert(d.sessionId)) return;
    try {
      const res = await this.sending.run(d.sessionId, (signal) => this.transport(apnsOrigin(d.environment), `/3/device/${d.token}`, { authorization: `bearer ${this.token()}`, 'apns-topic': this.config!.topic, ...headers }, JSON.stringify(payload), signal));
      // Apple says the token is gone: forget it (the app registers a fresh one at its next launch).
      if (res.status === 410 || (res.status === 400 && (res.reason === 'BadDeviceToken' || res.reason === 'DeviceTokenNotForTopic'))) {
        gone();
      } else if (res.status === 403 && res.reason === 'ExpiredProviderToken') {
        this.jwt = null;
      } else if (res.status !== 200) {
        console.error(`apns to ${d.label || 'device'} failed: ${res.status} ${res.reason ?? ''}`);
      }
    } catch (err) {
      // Its sign-in ended while it was being sent.
      if ((err as Error).name === 'AbortError') return;
      console.error(`apns to ${d.label || 'device'} failed: ${(err as Error).message}`);
    }
  }

  /**
   * Writes run one after another, so the file always ends up with the latest registrations,
   * and each lands whole (a part file renamed over it): a crash or a reader mid-write never
   * sees half a file, which on the next start would silently drop every registration.
   */
  private writing: Promise<void> = Promise.resolve();

  /** Once what it has been told is on disk (shutdown, tests). */
  settled(): Promise<void> {
    return this.writing;
  }

  private persist() {
    this.write(this.file, [...this.devices.values()]);
  }

  private persistActivities() {
    this.write(this.activitiesFile, [...this.activities.values()]);
  }

  private write(file: string, value: unknown) {
    const data = JSON.stringify(value, null, 2);
    this.writing = this.writing
      .then(() => mkdir(dirname(file), { recursive: true, mode: 0o700 }))
      .then(() => writeFile(`${file}.part`, data, { mode: 0o600 }))
      .then(() => rename(`${file}.part`, file))
      .catch((err) => console.error(`writing ${file} failed:`, err));
  }
}
