// Web Push (F25): the daemon notices status changes on its own ticker and pings
// subscribed devices, so a phone hears "needs you" even with ah closed. Each
// device opts in per event. Requires HTTPS (pnpm serve) and, on iOS, the
// home-screen app.
import type { GateKind } from './agentgate.ts';
import { titleAmong } from './names.ts';
import webpush from 'web-push';
import { createHmac } from 'node:crypto';
import { Agent, globalAgent } from 'node:https';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { hostName } from './host.ts';
import { dirname, join } from 'node:path';
import type { WindowView } from './sessions.ts';
import { lastSaid, type Apns } from './apns.ts';
import { asks, besides } from './askLine.ts';
import type { PushRelay } from './pushRelay.ts';
import { shouldMuteAlert } from './supervision.ts';
import { Finishes } from './finishes.ts';
import { holdWords } from './queue.ts';
import { settingUp } from './checkouts/setupModel.ts';

export type PushEvents = { waiting: boolean; done: boolean };
/** What an alert says on this device: everything, or (private) only that a session needs you or finished, as the app's lock-screen setting. */
export type PushPreview = 'full' | 'private';
type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type Device = {
  subscription: Subscription;
  events: PushEvents;
  label: string;
  at: number;
  preview?: PushPreview;
  /** The last thing it was sent didn't get there: when, and what its push service said (null: nothing). */
  failed?: Failed;
  /** The sign-in (or token) that made it: its alerts last as long. Null with auth off; absent on one from before ah kept it. */
  signIn?: string | null;
  /** When it was told that its alerts stopped with its sign-in. */
  told?: number;
};
type Failed = { at: number; status: number | null };
/** "Send a Test", as sw.js shows it: as loud as any alert, though the page that asked is in front. */
export const testAlert = () => ({ title: 'Alerts get here', body: `A test from ${hostName()}.`, tag: 'ah:test', url: '/#settings/notifications', event: 'test', at: Date.now() });
/** A private alert's title: no session's name or question on a lock screen (apns.ts apnsPayload). */
const PRIVATE_TITLE = { waiting: 'A session needs you', done: 'A session finished' };

const DIR = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah');
const KEYS_FILE = join(DIR, 'vapid.json');
const SUBS_FILE = join(DIR, 'push.json');
/** Which browsers were told that a session needs them: ah may be down as it's answered. */
const TOLD_FILE = join(DIR, 'push-told.json');
/** Don't re-notify the same session more often than this ("finished" waits longer: server/finishes.ts). */
const COOLDOWN_S = 30;
/** How long a push service keeps an alert for a device that's away (seconds); one older than that is history. */
const TTL_S = 600;
/** A session's needs-you, and what takes it back, are for as long as it takes: as long as push services keep any. */
const KEPT_S = 28 * 86_400;
/** One that wasn't taken is tried again after this long, then twice as long, up to every quarter of an hour. */
const AGAIN_S = 30;
const AGAIN_MAX_S = 900;
/** A test is for someone looking at the screen. */
const TEST_TTL_S = 60;
/** A push service that says nothing for this long didn't take it. */
const ANSWER_MS = 20_000;
/** A session that was told of before ah started, and isn't listed, ended: unless its machine is still coming back. */
const BACK_S = 120;
/** What takes one back is given up on after so many tries: about a day of them. */
const BACK_TRIES = 100;
/** What a push service says that it will say again: this isn't for it (400), or not from here (401, 403); or it's gone (404, 410). */
const NEVER = new Set([400, 401, 403, 404, 410]);
/** One that may have it each time is told so often at most: its alert, and what takes that back. */
const UNSURE_TRIES = 3;
/** `unsure`: it didn't answer, so it may have it. `away`: no connection to it ever stood, so it has nothing. */
type Went = 'taken' | 'later' | 'never' | 'unsure' | 'away';
/** One send's own connection: by the host's proxy where Node is told to use one, as any other. */
class Line extends Agent {
  /** It got through, so what was sent may have arrived. */
  stood = false;
  private socket?: ReturnType<Agent['createConnection']>;
  constructor() {
    super({ proxyEnv: globalAgent.options.proxyEnv });
  }
  override createConnection(...[options, tunnelled]: Parameters<Agent['createConnection']>) {
    // Through a proxy, Node hands over the finished connection here; without one, it never calls this.
    this.socket = super.createConnection(options, (err, socket) => {
      if (!err) this.stood = true;
      tunnelled?.(err, socket);
    });
    this.socket?.once('secureConnect', () => (this.stood = true));
    return this.socket;
  }
  /** Nothing gets through it any more: one that hasn't by now never will. */
  end() {
    this.socket?.destroy();
    this.destroy();
  }
}
/**
 * The last a browser is to hear about a session's request: that it needs you, or (`over`) no longer does.
 * `say`: in what words, for the browser as it is by then; null when it no longer wants it.
 */
type Word = { uid: string; endpoint: string; over: boolean; say: (d: Device) => string | null; tries: number; /** Of those, how many count towards UNSURE_TRIES. */ unsure?: number; /** When to try again; Infinity while it's on its way. */ next: number; going?: Promise<Went>; /** One stood there before it. */ stood: boolean };
/** That alerts stopped is news for longer: a week. */
const STOPPED_TTL_S = 7 * 86_400;
/** How long pages that are open have, as ah starts, to come back and ask for their alerts (web/pushCare.ts keepPush). */
export const COME_BACK_MS = 120_000;
/**
 * All a browser without a sign-in still hears, once: no session's name, nor what it asks. Not at `/`: a
 * page from before it asks again as it comes back is then loaded anew by the tap (sw.js openAt), which does.
 */
export const STOPPED = { title: 'Open ah to keep alerts here', body: 'This device gets no more alerts until you do.', tag: 'sign-in', url: '/index.html#all', event: 'waiting' };

/** What each of these is called where its name says who it is. */
const namesIn = (windows: WindowView[]) => {
  const all = windows.map((w) => [w.uid, w.title || w.name] as const);
  return (w: WindowView) => titleAmong(w.title || w.name, w.uid, all);
};

/**
 * Which request a waiting session is at, by its clock (server/waitClock.ts): the same however its window
 * is drawn, and whoever tells of it. `askId` isn't: another width changes it. Null from a host that doesn't say.
 */
const requestAt = (w: WindowView): number | null => w.lastAskAt ?? w.waitingSince ?? null;

export class Push {
  /** Numbers each write's part file, unique across this process's hosts (save). */
  private static writes = 0;
  private keys: { publicKey: string; privateKey: string };
  private devices = new Map<string, Device>();
  private last = new Map<string, string>(); // uid → last status seen
  private lastSent = new Map<string, number>();
  /** The request (`requestAt`) each waiting session was told of, or had as ah started. */
  private told = new Map<string, number | null>();
  /** Sessions whose "needs you" alert went out and is still standing: resolved when they move on. */
  private alerted = new Set<string>();
  /** What browsers chose whose push service called them gone, by the address only they know: for their next one (renew). Until ah restarts. */
  private gone = new Map<string, Pick<Device, 'events' | 'preview' | 'label'>>();
  /** Where a session's alert stands, or may (its title, the browsers' endpoints): told again when it no longer needs you, until they have it. */
  private webAlerted = new Map<string, { title: string; endpoints: Set<string>; /** Those whose push service never answered. */ unsure?: Set<string> }>();
  /** Of those, the ones from before ah started that it hasn't seen since. */
  private unseen = new Set<string>();
  private started = Date.now() / 1000;
  /** What each browser hasn't been told yet of a session's request, by both. */
  private owed = new Map<string, Word>();
  /** How many were sent, and the newest of them each browser's push service answered, or didn't in time. */
  private sends = 0;
  private ended = new Map<string, number>();
  /** Each alerting session's title, as its alert named it. */
  private titles = new Map<string, string>();
  /** When each waiting session first entered `waiting` (epoch seconds), for fail-open escalation. */
  /** Waiting sessions whose direct user alert was muted for their supervisor: fail open if unhandled. */
  private mutedWaiting = new Set<string>();
  /** Per session, the held queue it alerted about (its oldest message's time): one alert each time one sticks. */
  private queueAlerted = new Map<string, number>();
  /** When each queue was last held by a usage limit (seconds): its wait counts from the reset. */
  private limitedAt = new Map<string, number>();
  /** Which turns have truly ended: a "finished" goes out once one has stayed done a while. */
  private finishes = new Finishes();
  private primed = false;
  private began = Date.now();
  /** Whether a sign-in still holds (Auth.stands). Only then does its browser hear of sessions. */
  holds: (signIn: string | null | undefined) => boolean = () => true;
  /** The last file write, so the next waits for it (save). */
  private writing: Promise<unknown> = Promise.resolve();
  /** Native app delivery (server/apns.ts), beside Web Push; main.ts wires it. */
  apns: Apns | null = null;
  /** The same through a relay (server/pushRelay.ts), for a host without an Apple key: one of the two is ever on. */
  relay: PushRelay | null = null;

  constructor() {
    if (existsSync(KEYS_FILE)) {
      this.keys = JSON.parse(readFileSync(KEYS_FILE, 'utf8'));
    } else {
      this.keys = webpush.generateVAPIDKeys();
      this.save(KEYS_FILE, this.keys);
    }
    try {
      if (existsSync(SUBS_FILE)) for (const d of JSON.parse(readFileSync(SUBS_FILE, 'utf8')) as Device[]) this.devices.set(d.subscription.endpoint, d);
    } catch {}
    try {
      for (const [uid, t] of Object.entries(JSON.parse(readFileSync(TOLD_FILE, 'utf8')) as Record<string, { title: string; endpoints: string[] }>)) {
        this.webAlerted.set(uid, { title: t.title, endpoints: new Set(t.endpoints) });
        // As they were when ah stopped: taken back if they no longer are.
        this.alerted.add(uid);
        this.last.set(uid, 'waiting');
        this.unseen.add(uid);
      }
    } catch {}
    webpush.setVapidDetails(`mailto:ah@${hostName()}.local`, this.keys.publicKey, this.keys.privateKey);
  }

  get publicKey() {
    return this.keys.publicKey;
  }

  subscribe(subscription: Subscription, events: PushEvents, label: string, preview: PushPreview = 'full', signIn: string | null = null) {
    if (!subscription?.endpoint?.startsWith('https://') || !subscription.keys?.p256dh || !subscription.keys?.auth) {
      throw new Error('invalid push subscription');
    }
    // Another choice doesn't bring the last alert here.
    const failed = this.devices.get(subscription.endpoint)?.failed;
    this.devices.set(subscription.endpoint, { subscription, events, label: label.slice(0, 80), at: Date.now(), preview, signIn, ...(failed ? { failed } : {}) });
    this.persist();
  }

  /** ah is open in this browser, by this sign-in: its alerts are that one's from now on, and go on if they had stopped. */
  seen(endpoint: string, signIn: string | null) {
    const d = this.devices.get(endpoint);
    if (!d || (d.signIn === signIn && !d.told)) return;
    d.signIn = signIn;
    delete d.told;
    this.persist();
  }

  /** Signed out, revoked or removed: its browsers are forgotten at once, what they were told is taken back, and they hear nothing more. */
  forgetSession(signIn: string) {
    for (const [endpoint, d] of this.devices) {
      if (d.signIn !== signIn) continue;
      this.takeAllBack(endpoint, d);
      this.unsubscribe(endpoint);
    }
  }

  /**
   * Browsers whose sign-in ran out, or that are from before ah kept it, are told once that their alerts
   * stopped. Their choices stay, for when ah is opened there again (`seen`). Not reached, they're told later.
   */
  tellStopped() {
    for (const [endpoint, d] of this.devices) {
      if (d.told || this.holds(d.signIn)) continue;
      // From before ah kept it: ah may be open there, signed in, and about to say so.
      if (!d.signIn && Date.now() - this.began < COME_BACK_MS) continue;
      this.takeAllBack(endpoint, d);
      const at = (d.told = Date.now());
      this.persist();
      void this.deliver(endpoint, d, JSON.stringify({ ...STOPPED, at }), 'normal', STOPPED_TTL_S).then((went) => {
        if (went === 'taken' || went === 'never' || d.told !== at) return;
        delete d.told;
        this.persist();
      });
    }
  }

  /**
   * The browser replaced a subscription (its push service rotated it; sw.js `pushsubscriptionchange`,
   * or the page finding the host had forgotten it): the new one keeps the old one's events, name and
   * preview, and the old one goes. Also when the push service has called the old one gone already.
   * One the host never had hears needs-you only, with no names: it may have asked for that.
   */
  renew(replaces: string, subscription: Subscription, label = '', signIn: string | null = null) {
    // What was said there already is the later word: this one may have been long on its way.
    const was = this.devices.get(subscription.endpoint) ?? this.devices.get(replaces) ?? this.gone.get(replaces);
    this.gone.delete(replaces);
    this.subscribe(subscription, was?.events ?? { waiting: true, done: false }, was?.label || label, was ? was.preview : 'private', signIn);
    if (replaces === subscription.endpoint) return;
    for (const told of this.webAlerted.values()) if (told.endpoints.delete(replaces)) told.endpoints.add(subscription.endpoint);
    this.persistTold();
    // What it's still to hear, it hears there.
    for (const [key, word] of [...this.owed]) {
      if (word.endpoint !== replaces) continue;
      this.owed.delete(key);
      const again = () => this.tell(word.uid, subscription.endpoint, word.over, word.say);
      if (!word.going) again();
      // On its way there: only if it doesn't arrive, and is still so.
      else void word.going.then((went) => went !== 'taken' && word.over !== this.alerted.has(word.uid) && !this.owed.has(`${word.uid}\n${subscription.endpoint}`) && again());
    }
    this.unsubscribe(replaces);
  }

  unsubscribe(endpoint: string) {
    this.ended.delete(endpoint);
    if (this.devices.delete(endpoint)) this.persist();
  }

  settings(endpoint: string): PushEvents | null {
    return this.devices.get(endpoint)?.events ?? null;
  }

  /** Why the last thing sent there didn't get there, or null when it did. */
  failed(endpoint: string): Failed | null {
    return this.devices.get(endpoint)?.failed ?? null;
  }

  /** An alert for this browser and no other, whatever it takes: whether its push service took it; null for one the host doesn't know. */
  async test(endpoint: string): Promise<boolean | null> {
    const d = this.devices.get(endpoint);
    if (!d) return null;
    return (await this.deliver(endpoint, d, JSON.stringify({ ...testAlert(), ...(d.preview === 'private' && { body: '' }) }), 'high', TEST_TTL_S)) === 'taken';
  }

  /** What this device's alerts say (`full` for one the host doesn't know). */
  preview(endpoint: string): PushPreview {
    return this.devices.get(endpoint)?.preview ?? 'full';
  }

  /** Called every tick: notify on transitions into needs-you / done, and on a queue stuck past `maxWait`. */
  /** `name`: an agent's display name ("Claude Code"), from its preset. */
  observe(windows: WindowView[], name: (agent: string) => string = (a) => a, maxWait = 0) {
    const named = namesIn(windows);
    const now = Date.now() / 1000;
    const present = new Set<string>(windows.map((w) => w.uid));
    // When each waiting session's request came (for a muted one's escalation): the window's own
    // word, by this machine's clock.
    const waitingSince = new Map<string, number>();
    for (const w of windows) {
      if (w.status === 'waiting') waitingSince.set(w.uid, this.here(`${w.uid}:waiting`, w, w.waitingSince, now));
      else this.mutedWaiting.delete(w.uid);
    }
    // The app icon's badge (sw.js): how many unmuted sessions need you as of this alert.
    const waiting = String(
      windows.filter(
        (w) =>
          w.status === 'waiting' &&
          !shouldMuteAlert({ supervision: w.supervision, event: 'waiting', liveUids: present, waitingSince: waitingSince.get(w.uid), now }),
      ).length,
    );
    // Turns that ended and stayed ended: not every pause between two bursts of work.
    const finished = new Set(this.finishes.observe(windows, now));
    for (const w of windows) {
      const prev = this.last.get(w.uid);
      this.last.set(w.uid, w.status);
      const back = this.unseen.delete(w.uid);
      if (w.status !== 'waiting') this.told.delete(w.uid);
      // It alerted "needs you" and has moved on: devices take that alert down.
      if (prev === 'waiting' && w.status !== 'waiting' && this.alerted.delete(w.uid)) {
        this.resolveNative(w.uid, Number(waiting));
        this.resolveWeb(w.uid, 'answered elsewhere', waiting);
      }
      // The first pass only learns current state; restarting ah must not replay alerts, nor one it told of that is only listed now.
      if (!this.primed || back) {
        if (w.status === 'waiting') this.told.set(w.uid, requestAt(w));
        continue;
      }
      let event: 'waiting' | 'done' | null = null;
      let escalated = false;
      if (w.status === 'waiting' && this.mutedWaiting.has(w.uid)) {
        // Fail-open check: a previously muted waiting session whose supervisor went away or
        // timed out now escalates directly to the user.
        if (!shouldMuteAlert({ supervision: w.supervision, event: 'waiting', liveUids: present, waitingSince: waitingSince.get(w.uid), now })) {
          this.mutedWaiting.delete(w.uid);
          event = 'waiting';
          escalated = true;
        }
      } else if (w.status === 'waiting' && this.untold(w)) {
        event = 'waiting';
      }
      // Its own spacing (Finishes) keeps "finished" apart; this cooldown is for "needs you". One that comes
      // too soon isn't lost: it's told when the time is up, if it still waits.
      if (!event && finished.has(w.uid)) event = 'done';
      if (!event || (event === 'waiting' && !escalated && now - (this.lastSent.get(w.uid) ?? 0) < COOLDOWN_S)) continue;
      if (shouldMuteAlert({ supervision: w.supervision, event, liveUids: present, waitingSince: waitingSince.get(w.uid), now })) {
        if (event === 'waiting') this.mutedWaiting.add(w.uid);
        continue;
      }
      this.lastSent.set(w.uid, now);
      // The session's title, as every screen names it ("Fix Safari login flash"), not its tmux window ("claude").
      const title = named(w);
      const asked = asks(w);
      const place = besides(w.project);
      if (event === 'waiting') {
        this.alerted.add(w.uid);
        this.told.set(w.uid, requestAt(w));
      }
      this.titles.set(w.uid, title);
      this.send(event, {
        // A turn that ended on the plan's usage limit didn't finish: say so, and when it resets.
        title: event === 'waiting' ? `${title} needs you` : w.limit ? `${title} hit its usage limit` : `${title} finished`,
        // Needing you: what for ("Wants to run pnpm test"), so the lock screen is enough to decide.
        // Otherwise what it said last (its answer, when it's done), as a chat's notification
        // shows the message; the agent's name only where there's no transcript to read.
        body: `${event === 'waiting' ? place.name : w.project} · ${(event === 'waiting' && asked.line) || w.limit || lastSaid(w.reply, 240) || (w.agent ? name(w.agent) : 'Shell')}`,
        tag: w.uid,
        url: `/#${w.uid}`,
        badge: waiting,
      }, w.answerable, w.askId, asked.whole && place.plain);
    }
    // A session that alerted and is gone (ended, killed) is resolved too.
    for (const uid of [...this.alerted]) {
      if (present.has(uid) || (this.unseen.has(uid) && now - this.started < BACK_S)) continue;
      this.unseen.delete(uid);
      this.alerted.delete(uid);
      this.last.delete(uid);
      this.mutedWaiting.delete(uid);
      this.resolveNative(uid, Number(waiting));
      this.resolveWeb(uid, 'ended', waiting);
    }
    for (const uid of this.titles.keys()) if (!present.has(uid)) this.titles.delete(uid);
    for (const uid of this.told.keys()) if (!present.has(uid)) this.told.delete(uid);
    for (const uid of this.mutedWaiting) if (!present.has(uid)) this.mutedWaiting.delete(uid);
    for (const word of this.owed.values()) if (word.next <= now) this.attempt(word);
    this.stuckQueues(windows, now, maxWait);
    for (const [key, seen] of this.seenHere) if (seen.pass !== now) this.seenHere.delete(key);
    this.primed = true;
    // Native badges also follow changes that alert nobody (answered on another device).
    this.apns?.badge(Number(waiting));
    this.relay?.badge(Number(waiting));
    // Live Activities follow every tick, not only alerting transitions: what it's doing changes too.
    this.apns?.follow(windows);
  }

  /**
   * Whether a waiting session asks something nobody was told of: it has just begun to wait, or went on to
   * another request, which can take less than a pass.
   */
  private untold(w: WindowView): boolean {
    const told = this.told.get(w.uid);
    return told === undefined || (told !== null && requestAt(w) !== null && told !== requestAt(w));
  }

  private seenHere = new Map<string, { since: number | undefined; at: number; pass: number }>();

  /**
   * `since` as the window says it, by this machine's clock. Another host's may be minutes off, and
   * an older one doesn't say when a request came: theirs count from when this one first saw them.
   */
  private here(key: string, w: WindowView, since: number | undefined, now: number): number {
    if (!w.host && since !== undefined) return since;
    const seen = this.seenHere.get(key);
    const at = seen && seen.since === since ? seen.at : now;
    this.seenHere.set(key, { since, at, pass: now });
    return at;
  }

  /**
   * Messages queued for a session that has held them longer than `maxWait` seconds: said once
   * for each time one sticks (its oldest message), never for a session whose question or screen
   * already alerted "needs you", nor one waiting out a usage limit, which goes in by itself at a time
   * that's known: its wait counts from there on. A queue behind a running turn is that turn's to end, and a screen
   * over the box then is mostly a request that alerts by itself: told only once it has waited six times
   * as long, when either is more likely stuck. Between turns such a screen is one you left open.
   */
  private stuckQueues(windows: WindowView[], now: number, maxWait: number) {
    const named = namesIn(windows);
    for (const w of windows) {
      const held = w.queueHeld;
      if (!held) this.limitedAt.delete(w.uid);
      if (held?.reason === 'limit') this.limitedAt.set(w.uid, now);
      if (!held || !maxWait || held.reason === 'prompt' || held.reason === 'gate' || held.reason === 'limit') {
        this.queueAlerted.delete(w.uid);
        continue;
      }
      const since = Math.max(this.here(`${w.uid}:queue`, w, held.since, now), this.limitedAt.get(w.uid) ?? 0);
      if (now - since < (held.reason === 'working' || (held.reason === 'covered' && w.status === 'busy') ? maxWait * 6 : maxWait) || this.queueAlerted.get(w.uid) === held.since) continue;
      this.queueAlerted.set(w.uid, held.since);
      // Learnt, not told, on the first pass: restarting ah must not replay alerts.
      if (!this.primed) continue;
      const waited = Math.round((now - since) / 60);
      const count = w.queued === 1 ? 'A message has' : `${w.queued} messages have`;
      this.alert({
        title: `${count} waited ${waited < 60 ? `${waited} min` : `${Math.round(waited / 60)} h`} for ${named(w)}`,
        body: `${w.project} · ${settingUp(w) ? 'Its checkout is still being set up' : holdWords(held.reason, held.by)}`,
        tag: `${w.uid}:queue`,
        url: `/#${w.uid}`,
      });
    }
    for (const kept of [this.queueAlerted, this.limitedAt]) for (const uid of kept.keys()) if (!windows.some((w) => w.uid === uid)) kept.delete(uid);
  }

  /** A needs-you alert that isn't a session's status (stack review, forwarded prompt): goes where "needs you" goes. */
  alert(payload: { title: string; body: string; tag: string; url: string; answerable?: boolean; prompt?: string | null }) {
    const { answerable = false, prompt = null, ...rest } = payload;
    // Its words are whoever sent it's own (a note, a title), beside what was asked: the app opens the session.
    this.send('waiting', rest, answerable, prompt);
  }

  /** The app takes its alert for a session down, on every phone that had it. */
  private resolveNative(uid: string, waiting: number) {
    const r = { route: uid, host: hostName(), tag: uid, waiting };
    void this.apns?.resolved(r);
    void this.relay?.resolved(r);
  }

  /**
   * `answerable`: Approve/Deny can answer what this alert is about. `whole`: its words say all that
   * a yes would run (askLine.ts); the app's Approve answers from the alert itself, so it needs both.
   * A browser's only opens the session.
   */
  private send(event: keyof PushEvents, payload: Record<string, string>, answerable = false, prompt: string | null = null, whole = false) {
    if (this.apns || this.relay) {
      const alert = {
        title: payload.title,
        body: payload.body,
        tag: payload.tag,
        route: payload.url.replace(/^\/#/, ''),
        host: hostName(),
        badge: Number(payload.badge ?? this.lastWaiting()),
        answerable: answerable && whole,
        prompt,
      };
      void this.apns?.send(event, alert);
      void this.relay?.send(event, alert);
    }
    // For sw.js: which event it is (a needs-you alert closes once the session moves on), and for a
    // prompt Deny can answer, its session and the ask it was about (a stale Deny never answers a newer one).
    // `at`: when it happened, for the alert's time (a phone offline a while gets it late).
    const full = { ...payload, event, at: Date.now(), ...(answerable && prompt ? { uid: payload.tag, ask: prompt } : {}) };
    const web = JSON.stringify(full);
    const quiet = JSON.stringify({ ...full, title: PRIVATE_TITLE[event], body: '' });
    // A session's needs-you alert, and who it went to: they're told when it's resolved.
    const session = event === 'waiting' && this.alerted.has(payload.tag) ? payload.tag : null;
    if (session) this.webAlerted.set(session, { endpoints: new Set(), ...this.webAlerted.get(session), title: this.titles.get(session) ?? payload.title });
    for (const [endpoint, d] of this.devices) {
      if (!d.events[event] || !this.holds(d.signIn)) continue;
      const words = (now: Device) => (!now.events[event] ? null : now.preview === 'private' ? quiet : web);
      if (session) this.tell(session, endpoint, false, words);
      else void this.deliver(endpoint, d, words(d)!, event === 'waiting' ? 'high' : 'normal');
    }
  }

  /**
   * A session told as needing you that no longer does (answered anywhere, or ended): each browser
   * that was told hears it, and its alert is replaced in place, quietly (sw.js). The app's APNs
   * push does this silently; a web push can't be silent (every one has to show a notification),
   * so it replaces what's there instead of adding to it. The badge goes with it.
   */
  private resolveWeb(uid: string, why: 'answered elsewhere' | 'ended', badge: string) {
    const told = this.webAlerted.get(uid);
    if (!told) return;
    // One nobody took is just dropped.
    for (const [key, word] of this.owed) if (word.uid === uid && !told.endpoints.has(word.endpoint)) this.owed.delete(key);
    const at = Date.now();
    for (const endpoint of [...told.endpoints]) {
      const d = this.devices.get(endpoint);
      if (!d || !this.holds(d.signIn)) {
        if (d) this.takeBack(uid, endpoint, d);
        this.stands(uid, endpoint, false);
      } else this.tell(uid, endpoint, true, (now) => JSON.stringify({ title: now.preview === 'private' ? 'A session no longer needs you' : `${told.title} · ${why}`, body: '', tag: uid, url: `/#${uid}`, badge, event: 'resolved', at }));
    }
    if (!told.endpoints.size) this.webAlerted.delete(uid);
  }

  /** Whether an alert of this session is with this browser, or may be. */
  private stands(uid: string, endpoint: string, is: boolean) {
    const told = this.webAlerted.get(uid);
    if (!told || told.endpoints.has(endpoint) === is) return;
    if (is) told.endpoints.add(endpoint);
    else if (told.endpoints.delete(endpoint) && !told.endpoints.size && !this.alerted.has(uid)) this.webAlerted.delete(uid);
    this.persistTold();
  }

  /** The newest word on a session's request, for one browser: tried until its push service takes it, or a newer one replaces it. */
  private tell(uid: string, endpoint: string, over: boolean, say: Word['say']) {
    const key = `${uid}\n${endpoint}`;
    const before = this.owed.get(key)?.going;
    const word: Word = { uid, endpoint, over, say, tries: 0, next: Infinity, stood: !!this.webAlerted.get(uid)?.endpoints.has(endpoint), ...(before ? { going: before } : {}) };
    this.owed.set(key, word);
    // After one still on its way: that would land later, and stand in this one's place.
    if (!before) this.attempt(word);
    else void before.then(() => this.owed.get(key) === word && this.attempt(word));
  }

  /** Held for a device that's away, a later one on the same topic replaces it. The push service is told no session's name. */
  private topic(uid: string): string {
    return createHmac('sha256', this.keys.privateKey).update(uid).digest('base64url').slice(0, 32);
  }

  /**
   * A browser whose sign-in ended may have a session's alert standing, or its push service holds one for when it's
   * back (a laptop that was off): the session's name and what it asks go, for a word that has neither.
   */
  private takeBack(uid: string, endpoint: string, d: Device) {
    const key = `${uid}\n${endpoint}`;
    const word = this.owed.get(key);
    this.owed.delete(key);
    const payload = JSON.stringify({ title: 'A session needed you', body: '', tag: uid, url: '/', badge: '0', event: 'resolved', at: Date.now() });
    const send = () => void this.deliver(endpoint, d, payload, 'normal', KEPT_S, this.topic(uid));
    // After one still on its way, or that would land in its place; and only if one is there then.
    if (word?.going) void word.going.then((went) => (word.stood || went === 'taken' || went === 'unsure') && send());
    else send();
  }
  private takeAllBack(endpoint: string, d: Device) {
    let any = false;
    for (const [uid, told] of this.webAlerted) if (told.endpoints.delete(endpoint)) (any = true), this.takeBack(uid, endpoint, d);
    if (any) this.persistTold();
  }

  private attempt(word: Word) {
    const key = `${word.uid}\n${word.endpoint}`;
    const d = this.devices.get(word.endpoint);
    const payload = d && this.holds(d.signIn) ? word.say(d) : null;
    // Nobody to tell by now, nothing wanted, or nothing there to take back.
    if (!d || payload === null || (word.over && !this.webAlerted.get(word.uid)?.endpoints.has(word.endpoint))) return void this.owed.delete(key);
    word.next = Infinity;
    word.stood = !!this.webAlerted.get(word.uid)?.endpoints.has(word.endpoint);
    if (!word.over) this.stands(word.uid, word.endpoint, true);
    word.going = this.deliver(word.endpoint, d, payload, word.over ? 'normal' : 'high', KEPT_S, this.topic(word.uid));
    void word.going.then((went) => {
      delete word.going;
      const told = this.webAlerted.get(word.uid);
      const { tries } = word;
      word.tries++;
      // It rings each time where only the answer is late; and what may not be there isn't taken back for a day.
      if (went === 'unsure' || (went === 'later' && word.over && told?.unsure?.has(word.endpoint))) word.unsure = (word.unsure ?? 0) + 1;
      const enough = (word.unsure ?? 0) >= UNSURE_TRIES || (word.over && word.tries >= BACK_TRIES);
      const done = went === 'taken' || went === 'never' || enough;
      if (!word.over && went === 'taken') told?.unsure?.delete(word.endpoint);
      if (!word.over && went === 'unsure' && !word.stood && told) (told.unsure ??= new Set()).add(word.endpoint);
      if (word.over ? done : went !== 'taken' && went !== 'unsure' && !word.stood) this.stands(word.uid, word.endpoint, false);
      if (this.owed.get(key) !== word) return;
      if (done) this.owed.delete(key);
      else word.next = Date.now() / 1000 + Math.min(AGAIN_MAX_S, AGAIN_S * 2 ** tries);
    });
  }

  /** What came of the `nth` thing sent, for a browser that may have chosen anew since: an older one's end says nothing over a newer one's. */
  private ends(endpoint: string, nth: number, failed?: Failed) {
    const d = this.devices.get(endpoint);
    if (!d || nth < (this.ended.get(endpoint) ?? 0)) return;
    this.ended.set(endpoint, nth);
    if (!failed && !d.failed) return;
    if (failed) d.failed = failed;
    else delete d.failed;
    this.persist();
  }

  /** Whether the push service took it, may another time, or never will. */
  private deliver(endpoint: string, d: Device, payload: string, urgency: 'high' | 'normal', ttl = TTL_S, topic?: string): Promise<Went> {
    const nth = ++this.sends;
    // What takes an alert back says nothing of whether alerts get there.
    const counts = JSON.parse(payload).event !== 'resolved';
    // web-push never ends one whose answer is cut off in the middle, and the next word waits for this one.
    const ends = new Promise<never>((_, no) => void setTimeout(() => no(new Error('no whole answer')), ANSWER_MS + 1000).unref());
    const line = new Line();
    return Promise.race([webpush.sendNotification(d.subscription, payload, { TTL: ttl, urgency, timeout: ANSWER_MS, agent: line, ...(topic ? { topic } : {}) }), ends]).then(
      (): Went => {
        if (counts) this.ends(endpoint, nth);
        return 'taken';
      },
      (err): Went => {
        line.end();
        // A proxy's refusal has a number too, and isn't the push service's.
        const status: number | undefined = line.stood ? err?.statusCode : undefined;
        // Gone/expired subscriptions are dropped; anything else is logged and kept.
        if (status === 404 || status === 410) {
          const { events, preview, label } = this.devices.get(endpoint) ?? d;
          this.gone.set(endpoint, { events, preview, label });
          this.unsubscribe(endpoint);
        } else {
          console.error(`push to ${d.label || 'device'} failed:`, err?.statusCode ?? err);
          if (counts) this.ends(endpoint, nth, { at: Date.now(), status: status ?? null });
        }
        if (!line.stood) return 'away';
        return !status ? 'unsure' : NEVER.has(status) ? 'never' : 'later';
      },
    );
  }

  private lastWaiting(): number {
    return [...this.last.values()].filter((s) => s === 'waiting').length;
  }

  private persist() {
    this.save(SUBS_FILE, [...this.devices.values()]);
  }

  private persistTold() {
    this.save(TOLD_FILE, Object.fromEntries([...this.webAlerted].map(([uid, t]) => [uid, { title: t.title, endpoints: [...t.endpoints] }])));
  }

  /** Once what it has been told is on disk (shutdown). */
  async settled(): Promise<void> {
    await this.writing;
  }

  /**
   * Written whole or not at all, one write at a time (as apns.ts writes): a reader (this host
   * starting again, another host started beside it, a test's next host) never finds half a
   * vapid.json and fails to start. The part file is this write's own: two hosts that both found
   * no keys each write theirs, and one truncating a shared part file could rename it empty.
   */
  private save(file: string, data: unknown) {
    const text = JSON.stringify(data, null, 2);
    const part = `${file}.${process.pid}-${++Push.writes}.part`;
    this.writing = this.writing
      .then(() => mkdir(dirname(file), { recursive: true, mode: 0o700 }))
      .then(() => writeFile(part, text, { mode: 0o600 }))
      .then(() => rename(part, file))
      .catch((err) => {
        console.error(`writing ${file} failed:`, err);
        return rm(part, { force: true }).catch(() => {});
      });
  }
}
