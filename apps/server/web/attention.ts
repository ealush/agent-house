// When a session starts needing you or finishes, as the app tells it (SceneModel.notice,
// AlertRules): said aloud for every session; a nudge on the page in front for one that isn't
// on screen (the route or a split pane), never with a notification beside it; the device's
// notification while the page is away (the page's own when Web Push isn't on, which alerts by
// itself); the app icon's count; and alerts that are done with taken down (pushCare.ts). The
// service worker asks the page what it shows before it alerts (sw.js). Loaded just after the
// page, off its critical path: a list seen before it loads is its first look, which alerts nothing.
// What it needs of the page's own modules comes from App (`Kit`), not imports: a module the entry
// and a lazy chunk both import becomes a file of its own on the critical path (test/ui/bundle.test.ts).
import { Finishes } from '../server/finishes.ts';
import { look } from './agents.ts';
import type { State, Supervision } from './api.ts';
import type { HapticKind } from './haptic.ts';

export type Kit = {
  say: (text: string) => void;
  notify: typeof import('./pageNotice.ts').notifyFromPage;
  haptic: (kind: HapticKind) => void;
  AgentLogo: typeof import('./logos.tsx').AgentLogo;
  Pressable: typeof import('./Pressable.tsx').Pressable;
  gesture: Pick<typeof import('./gesture.ts'), 'Drag' | 'project' | 'settle'>;
};

export type NudgeKind = 'needs' | 'finished';
export type Nudge = { id: number; key: string; title: string; agent: string | null; kind: NudgeKind };
export type Row = { key: string; title: string; agent: string | null; status: string; subagents?: { active: number } | null; supervised?: boolean };
/** What became of one alert: a nudge, the device's notification, held until the page is back, or nothing (on screen). */
export type Told = { row: Row; kind: NudgeKind; how: 'nudge' | 'notify' | 'held' | 'none' };

/** At most this many cards at once; the others are counted. */
const MAX = 3;
/** The one in front first: what needs you before what's finished, then the newest. */
const ahead = (a: Nudge, b: Nudge) => Number(b.kind === 'needs') - Number(a.kind === 'needs') || b.id - a.id;

type Supervised = { host: string; uid: string; supervision?: Supervision | null };
/**
 * Whether a session's "finished" is its supervisor's to hear, not yours: a worker's whose alerts are muted, while its
 * supervisor is there. As the host's push has it (server/supervision.ts shouldMuteAlert), whose module isn't the page's.
 */
export function finishIsSupervisors(w: Supervised, all: readonly Supervised[]): boolean {
  const by = w.supervision?.muteAlerts === true ? w.supervision.managedBy : null;
  return !!by && all.some((x) => x.uid === by && x.host === w.host);
}

/** Which sessions to tell about, and how. No DOM: test/attention.test.ts drives it. */
export class Attention {
  /** The cards. */
  nudges: Nudge[] = [];
  /** What has no card of its own but counts in the stack: in the Inbox. */
  rest: Nudge[] = [];
  private still = false;
  private held: Nudge[] = [];
  private seen = new Map<string, string>();
  private finishes: Finishes;
  private id = 0;

  constructor(finishes = new Finishes()) {
    this.finishes = finishes;
  }

  /**
   * Every session as it is now (`now` in epoch seconds). A session turning to needing you, or
   * whose turn has stayed done a while, is told: nothing more when it's on screen in front; a
   * nudge when the page is in front; while it's away a notification when one can be made
   * (`notifies`), else a nudge held until it's back. The first look tells nothing. Nudges and
   * held ones go once their session is on screen, gone, or (needing you) answered anywhere.
   * A finish that's its supervisor's to hear (`supervised`) is none of these.
   */
  notice(rows: Row[], now: number, o: { shown: (key: string) => boolean; front: boolean; notifies: boolean }): Told[] {
    const finished = new Set(this.finishes.observe(rows.map((r) => ({ uid: r.key, status: r.status, subagents: r.subagents })), now));
    const told: Told[] = [];
    for (const row of rows) {
      const was = this.seen.get(row.key);
      const kind: NudgeKind | null = row.status === 'waiting' && was !== undefined && was !== 'waiting' ? 'needs' : finished.has(row.key) ? 'finished' : null;
      if (!kind) continue;
      if (o.front && o.shown(row.key)) {
        told.push({ row, kind, how: 'none' });
        continue;
      }
      if (kind === 'finished' && row.supervised) continue;
      this.held = this.held.filter((n) => n.key !== row.key);
      const nudge = { id: ++this.id, key: row.key, title: row.title, agent: row.agent, kind };
      if (o.front) this.show([nudge]);
      else {
        this.drop((n) => n.key === row.key);
        if (!o.notifies) this.held.push(nudge);
      }
      told.push({ row, kind, how: o.front ? 'nudge' : o.notifies ? 'notify' : 'held' });
    }
    this.seen = new Map(rows.map((r) => [r.key, r.status]));
    this.prune(o.shown);
    return told;
  }

  /** Nudges whose session is on screen, gone or (needing you) answered go. */
  prune(shown: (key: string) => boolean) {
    const stale = (n: Nudge) => shown(n.key) || !this.seen.has(n.key) || (n.kind === 'needs' && this.seen.get(n.key) !== 'waiting');
    this.drop(stale);
    this.held = this.held.filter((n) => !stale(n));
  }

  /** The page back in front: what was held (nothing told it meanwhile) shows now. */
  front(shown: (key: string) => boolean) {
    this.prune(shown);
    const held = this.held;
    this.held = [];
    if (held.length) this.show(held);
  }

  /** When a finish still waiting could be due (epoch seconds). */
  next() {
    return this.finishes.next();
  }

  dismiss(ids: readonly number[]) {
    this.drop((n) => ids.includes(n.id));
  }

  private drop(goes: (n: Nudge) => boolean) {
    if (![...this.nudges, ...this.rest].some(goes)) return;
    this.nudges = this.nudges.filter((n) => !goes(n));
    this.rest = this.rest.filter((n) => !goes(n));
    this.show([]);
  }

  /** Fanned out, under a finger or a mouse: each stays where it is, and one that comes joins at the end. In order, and three, once that's over. */
  hold(still: boolean) {
    if (this.still === still) return;
    this.still = still;
    if (!still) this.show([]);
  }

  private show(fresh: Nudge[]) {
    const cards = [...this.nudges];
    for (const n of fresh) {
      const at = cards.findIndex((o) => o.key === n.key);
      if (at < 0) cards.push(n);
      else cards[at] = n;
    }
    const all = [...cards, ...this.rest.filter((n) => !cards.some((c) => c.key === n.key))];
    const room = this.still ? Math.max(cards.length, MAX) : MAX;
    if (!this.still) all.sort(ahead);
    this.nudges = all.slice(0, room);
    this.rest = all.slice(room);
  }
}

// ---- the page's: one, fed by App

const core = new Attention();
const listeners = new Set<() => void>();
let state: State | null = null;
let onScreen = new Set<string>();
let finishTimer = 0;
let openKey: (key: string) => void = () => {};
let toInbox = () => {};
let pushOn: () => boolean = () => false;
/** The page's own parts, from App. */
export let kit: Kit;
/** Notifications the page made itself, by session, to take down once it's on screen. */
const made = new Map<string, Notification>();
let tidied = '';

const front = () => document.visibilityState !== 'hidden';
const shown = (key: string) => front() && onScreen.has(key);
const emit = () => listeners.forEach((l) => l());

/** The nudges, for Nudges.tsx. */
export const nudges = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** The cards: new ones whenever anything in the stack is. */
  get: () => core.nudges,
  rest: () => core.rest,
  /** The Inbox has them all. */
  inbox() {
    core.dismiss([...core.nudges, ...core.rest].map((n) => n.id));
    emit();
    toInbox();
  },
  open(n: Nudge) {
    core.dismiss([n.id]);
    emit();
    openKey(n.key);
  },
  dismiss(ids: readonly number[]) {
    core.dismiss(ids);
    emit();
  },
  hold(still: boolean) {
    core.hold(still);
    emit();
  },
};

/** Started once, by App: how to open a session and the Inbox, and whether Web Push is on (it alerts by itself). */
export function attend(o: { open: (key: string) => void; inbox: () => void; pushOn: () => boolean; kit: Kit }) {
  openKey = o.open;
  toInbox = o.inbox;
  pushOn = o.pushOn;
  kit = o.kit;
  document.addEventListener('visibilitychange', () => {
    if (!front()) return;
    const before = core.nudges;
    core.front(shown);
    if (core.nudges !== before) emit();
    // What came to the device while away is looked over again.
    tidied = '';
    tidy();
  });
  // The service worker asks before it alerts (is the page in front showing this session?), and
  // has the page go where a tapped alert leads, in place: no reload of its terminals and splits.
  navigator.serviceWorker?.startMessages?.();
  navigator.serviceWorker?.addEventListener('message', (e) => {
    const m = e.data;
    const reply = e.ports[0];
    if (!reply) return;
    if (m?.type === 'ah:shows') {
      const w = state?.windows.find((x) => x.uid === m.tag && x.host === state!.hostname);
      reply.postMessage({ shows: !!w && shown(w.key) });
    } else if (m?.type === 'ah:open') {
      const to = new URL(String(m.url), location.href);
      // Only ah's own page goes there in place; anything else is the worker's to open.
      if (to.origin !== location.origin || to.pathname.replace('/index.html', '/') !== location.pathname) return reply.postMessage({ ok: false });
      if (to.hash !== location.hash) location.hash = to.hash;
      reply.postMessage({ ok: true });
    }
  });
}

/** The page may make a notification of its own: allowed, and Web Push isn't doing it. */
const notifies = () => !pushOn() && typeof Notification !== 'undefined' && Notification.permission === 'granted';

/** Every new list from the host. */
export function observe(next: State) {
  state = next;
  window.clearTimeout(finishTimer);
  const before = core.nudges;
  const rows = next.windows.map((w) => ({ key: w.key, title: w.title, agent: w.agent, status: w.status, subagents: w.subagents, supervised: finishIsSupervisors(w, next.windows) }));
  const told = core.notice(rows, Date.now() / 1000, { shown, front: front(), notifies: notifies() });
  const due = core.next();
  if (due !== null) finishTimer = window.setTimeout(() => state && observe(state), Math.max(0, due - Date.now() / 1000) * 1000 + 100);
  for (const { row, kind, how } of told) {
    const title = kind === 'needs' ? `${row.title} needs you` : `${row.title} finished`;
    // Said for every session, the open one too: with a screen reader on, a dot changing colour says nothing.
    kit.say(title);
    if (how !== 'notify' || !notifies()) continue;
    const w = next.windows.find((x) => x.key === row.key)!;
    made.get(row.key)?.close();
    const n = kit.notify(title, { body: `${w.project} · ${look(w.agent).name}`, tag: w.key, url: `/#${w.key}`, event: kind === 'needs' ? 'waiting' : 'done' }, () => openKey(w.key));
    if (n) made.set(row.key, n);
  }
  if (core.nudges !== before) emit();
  // An installed app's icon (dock, home screen) shows the same count.
  const waiting = next.windows.filter((w) => w.status === 'waiting').length;
  try {
    if (waiting) void navigator.setAppBadge?.(waiting).catch(() => {});
    else void navigator.clearAppBadge?.().catch(() => {});
  } catch {}
  tidy();
}

/** The sessions on screen now: the route's, or every pane of a split. */
export function showing(keys: readonly string[]) {
  onScreen = new Set(keys);
  const before = core.nudges;
  core.prune(shown);
  if (core.nudges !== before) emit();
  tidy();
}

/**
 * Alerts that are done with go from the device's list: needing you once the session moved on
 * (answered here or anywhere), and anything about a session once it's on screen. Asked when
 * either changes, and when the page comes back to the front.
 */
function tidy() {
  if (!state || !front()) return;
  const here = state.hostname;
  const waiting = state.windows.filter((w) => w.status === 'waiting' && w.host === here).map((w) => w.uid);
  const seen = state.windows.filter((w) => w.host === here && onScreen.has(w.key)).map((w) => w.uid);
  for (const key of onScreen) {
    made.get(key)?.close();
    made.delete(key);
  }
  const ask = `${waiting.join(' ')}|${seen.join(' ')}`;
  if (ask === tidied) return;
  tidied = ask;
  void import('./pushCare.ts').then((m) => m.tidyNotifications(new Set(waiting), new Set(seen)), () => {});
}
