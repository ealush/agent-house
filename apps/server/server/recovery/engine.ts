// Keeping agents going through temporary failures (docs/spec/13-conductor.md, CND-5).
//
// What it acts on is evidence, never a hunch: the agent's own error lines in its
// transcript (classified in classify.ts), its usage-limit notice on screen (with the
// reset time it prints), and a session found gone while it was working (a crash, a
// host restart) that you didn't end. Each becomes a durable Recovery row and events.
//
// What it does, only when automatic recovery is on for the session (off by default):
// at the time the provider named (else after a backoff with jitter), it sends the
// agent one continuation, through the normal send path, which resumes an ended
// session first (the same conversation, the same launch choices: it never changes
// model, provider or permissions). Before sending it checks the agent hasn't moved on
// (a newer turn in the transcript), isn't working, has nothing queued, and that the
// last attempt's message isn't still waiting. Attempts are bounded; credentials
// failures never retry. You can retry now, pause, cancel, or switch it off per session.
//
// waiting_capacity → scheduled → resuming → resolved
// recoverable (auto off) · needs_user (credentials) · failed (attempts spent) · stopped (you)
import type { PrismaClient, Recovery as Row } from '../../generated/prisma/client.ts';
import type { SessionRecord } from '../registry.ts';
import type { WindowView } from '../sessions.ts';
import { conversationKey } from '../registry.ts';
import { ADAPTERS, DOC_ADAPTERS } from '../feed/feed.ts';
import type { Entry } from '../feed/schema.ts';
import type { StoreVersion } from '../feed/storeVersion.ts';
import { answered, classify, lastError, limitStanding, quotedIn, progressed as progressedIn, standing as standingIn, transcriptErrors, type Finding, type LimitStanding } from './classify.ts';
import { offersModel } from '../choices.ts';
import { limitNotice, noticesIn } from '../limitWords.ts';
import { DomainError } from '../errors.ts';
import { neverStarted } from '../stopping.ts';
import { endingOf, lifeOf, meant, type Ending } from '../ending.ts';

import type { RecoveryConfig } from './settings.ts';
export { DEFAULT_RECOVERY, type RecoveryConfig } from './settings.ts';

export type RecoveryDeps = {
  config: () => RecoveryConfig;
  record: (uid: string) => SessionRecord | undefined;
  /** Whether it's a session of this machine: another's keeps its own going. Unsaid: it is. */
  here?: (r: SessionRecord) => boolean;
  /** Switches automatic recovery on for a session that took over a conversation that had it on. */
  keepGoing?: (uid: string) => void;
  /** The session's transcript file and its reader, when it has one. */
  transcript: (uid: string) => Promise<{ file: string; adapter: string } | null>;
  /** Complete lines written after byte `from` (bounded), and the file's length now. */
  readLines: (file: string, from: number) => Promise<{ size: number; lines: string[] }>;
  /** A conversation kept as a database (feed.ts `DOC_ADAPTERS`), whole; null when it can't be read. */
  entries: (file: string, adapter: string) => Promise<Entry[] | null>;
  /** How that database stands, without reading it: it's read again only when this has changed. */
  version: (file: string, adapter: string) => Promise<StoreVersion | null>;
  /** Whether the file was written within the last `seconds`. */
  fresh: (file: string, seconds: number) => Promise<boolean>;
  /** Types or queues `text` (resuming an ended session first); `id` names the queue item. */
  send: (uid: string, text: string, id: string) => Promise<{ outcome: string }>;
  /** Resumes an ended session without a message (its queued work goes in once it's up). */
  resume: (uid: string) => Promise<void>;
  /**
   * The agent died but its window lives on at a shell prompt: types the agent's own resume
   * command there (the same conversation and launch choices). False when the pane isn't
   * at a shell prompt, so nothing is typed.
   */
  /** True once its agent's line went in; why nothing was typed, where its window wasn't free for it. */
  restartInPlace: (uid: string) => Promise<boolean | string>;
  /** Closes Codex's offer of a cheaper model, when that's what stands in its box's place; rejected when it stays. */
  keepModel?: (uid: string) => Promise<void>;
  queueIds: (uid: string) => string[];
  alert: (p: { title: string; body: string; tag: string; url: string }) => void;
  changed: () => void;
};

export type RecoveryView = {
  state: string;
  reason: string;
  evidence: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: number | null;
  resetsAt: number | null;
  auto: boolean;
  updatedAt: number;
};

export class RecoveryError extends DomainError {
  declare readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(status, message, code);
  }
}

const now = () => Math.floor(Date.now() / 1000);
const progressed = (adapter: string, lines: string[]) => progressedIn(adapter, lines, ADAPTERS[adapter]);
const standing = (adapter: string, lines: string[]) => standingIn(adapter, lines, ADAPTERS[adapter]);
const said = (f: Finding) => f.text.replace(/\s+/g, ' ').trim().slice(0, 400);
/** Its conversation is a database: no lines to read on from, but each entry says when it was. */
const isDatabase = (adapter: string) => adapter in DOC_ADAPTERS;
const afterLastError = (adapter: string, lines: string[]) => lines.slice(lines.findLastIndex((l) => transcriptErrors(adapter, [l]).length > 0) + 1);
const goingAgain = (row: Row) => (row.state === 'resuming' ? 'the agent is working again after the continuation' : 'the agent went on by itself (or you moved it on)');
const ACTIVE = ['waiting_capacity', 'recoverable', 'scheduled', 'resuming'];
/** The agent going on ends these too: you paused it, its attempts are spent, or it needed you (to sign it in). */
const OPEN = [...ACTIVE, 'stopped', 'failed', 'needs_user'];
/**
 * Only an answer says it's going again: at a limit or signed out a message to it may be refused as well, and
 * after an attempt the message is ah's own "Go on". Otherwise what you say to it is you moving it on.
 */
const byAnswer = (row: Row) => row.state === 'resuming' || ['rate_limit', 'credentials'].includes(row.reason);
/** No usage limit runs longer: a time further off than this (seconds) was misread, and holds nothing. */
const LONGEST_LIMIT = 8 * 86_400;
/** Refused though the time it was given has come: tried again after a minute, then two, four … (seconds). */
const STEPS = { first: 60, longest: 900 };
/** The screen says the minute, the conversation at times the second. */
const SAME_TIME = 120;
const parse = <T>(s: string, d: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

/** `late`: refusals in a row since the time named had come. `from`, `until`: of one you cancelled, how far its conversation was read, and its reset. `left`: its session was ended on purpose, and it was dropped for that. */
/** `life`, `ended`: the life its session was in at the attempt, and whether that was over: then the attempt starts the next one. */
type Attempt = { phase?: string; at?: number; id?: string; mark?: number; life?: string; ended?: boolean };
type Mark = { failure?: number; at?: number; notices?: string[]; late?: number; from?: number; until?: number | null; left?: boolean };
const markOf = (row: Row) => parse<Mark>(row.markJson, {});
/** How long its transcript was when it failed, or at the last attempt: what follows is what it did since. -1 when that isn't known. */
const failedAt = (row: Row): number => (row.state === 'resuming' ? parse<{ mark?: number }>(row.lastAttemptJson, {}).mark : markOf(row).failure) ?? -1;
/** A limit's notices, as `limitNotice` labels them: the one it was recorded from, and what its screen has said of it since. */
const noticesOf = (row: Row): string[] => markOf(row).notices ?? [limitNotice(row.key.split(':')[0], row.evidence, row.createdAt)?.label ?? row.evidence];
const together = (a: string[], b: Array<string | null | undefined>) => [...new Set([...a, ...b.filter((x) => !!x) as string[]])].slice(-6);
/** The time a notice names is that of the limit already known: to the minute, or a time of day alone ("resets 3pm") read anew a day or more on. */
const sameTime = (notice: string, at: number, known: number) =>
  Math.abs(at - known) <= SAME_TIME || (at > known && !/resets [A-Z][a-z]{2} \d/.test(notice) && Math.abs(((at - known + 43_200) % 86_400) - 43_200) <= SAME_TIME);

export class RecoveryEngine {
  private db: PrismaClient;
  private deps: RecoveryDeps;
  /** Rows as last read, by key: the state stream reads these, not the database. */
  private rows = new Map<string, Row>();
  /** Where each transcript was read up to (in memory: a restart reads from its end). */
  private offsets = new Map<string, number>();
  private loaded: Promise<void> | null = null;
  private passing: Promise<void> | null = null;
  private actions: number[] = [];
  /** Each session's agent and status at the last pass: an agent that vanished mid-turn crashed. */
  private seen = new Map<string, { agent: string | null; status: string; life?: string }>();
  /** The limit each conversation last went on from: its notices can linger on screen; they aren't news. */
  private settled = new Map<string, { resetsAt: number | null; notices: string[]; from?: number; until?: number | null }>();
  /** Conversations that end on their agent's answer, by what was read last: it isn't being refused. */
  private answeredLast = new Map<string, boolean>();
  /** The limits a conversation quotes, by key; of one that's a database, how it stood when read. */
  private quotes = new Map<string, { version?: string; notices: string[] }>();
  /** When a due attempt (by its `nextAttemptAt`) first found its window looking busy, by key. */
  private lookedBusy = new Map<string, { due: number; at: number }>();
  /** The last look for an answer in a conversation that's a database, by key: how it stood, and since when one was looked for. */
  private lookedIn = new Map<string, { version: string; since: number }>();

  constructor(db: PrismaClient, deps: RecoveryDeps) {
    this.db = db;
    this.deps = deps;
  }

  private load(): Promise<void> {
    // Limits that are over too: the notice may still be on the screen, for as long as nobody says anything there.
    return (this.loaded ??= this.db.recovery.findMany({ where: { OR: [{ state: { not: 'resolved' } }, { reason: 'rate_limit' }] } }).then((rows) => {
      for (const r of rows) r.state === 'resolved' ? this.settled.set(r.key, { resetsAt: r.resetsAt, notices: noticesOf(r), from: markOf(r).from, until: markOf(r).until }) : this.rows.set(r.key, r);
    }));
  }

  /** Whether automatic recovery is on for a session: its own switch, else the host's. */
  auto(uid: string): boolean {
    const v = this.deps.record(uid)?.meta['ah.recovery.auto'];
    return typeof v === 'boolean' ? v : this.deps.config().auto;
  }

  view(key: string): RecoveryView | null {
    const r = this.rows.get(key);
    if (!r || r.state === 'resolved') return null;
    return { state: r.state, reason: r.reason, evidence: r.evidence, attempts: r.attempts, maxAttempts: r.maxAttempts, nextAttemptAt: r.nextAttemptAt, resetsAt: r.resetsAt, auto: this.auto(r.uid), updatedAt: r.updatedAt };
  }

  viewOf(w: { uid: string; agent?: string | null; harness?: string; harnessId: string | null }): RecoveryView | null {
    return this.view(conversationKey(w.agent ?? w.harness ?? '', w.harnessId ?? undefined, w.uid));
  }

  /**
   * When the provider lets a session's agent go on, while it's at a usage limit: by its conversation,
   * else by the notice on its screen. Null when no time was named, or none a limit can have, and once
   * the agent went on: more was bought, or another account signed in, and the notice is still on its
   * screen. Null too while an attempt to go on is made: "Go on now" is your word that it can. In doubt
   * null: a message refused costs little, a queue held for days a lot.
   */
  limitedUntil(w: Pick<WindowView, 'uid' | 'agent' | 'harnessId' | 'limit' | 'limitResetsAt'>): number | null {
    const key = conversationKey(w.agent ?? '', w.harnessId ?? undefined, w.uid);
    const row = this.rows.get(key);
    if (row?.state === 'resuming') return null;
    const limit = row?.reason === 'rate_limit' ? row : null;
    // A notice already told of is as old as it was then, whatever time its words would mean by now.
    const news = w.limit && !this.isOver(key, w.limit, w.limitResetsAt) && !(limit && noticesOf(limit).includes(w.limit));
    const t = now();
    // One you cancelled is still a limit: nobody is told to go on, and what's queued waits.
    const times = [limit?.resetsAt, news ? w.limitResetsAt : null, this.settled.get(key)?.until].filter((at): at is number => !!at && at > t && at <= t + LONGEST_LIMIT);
    return times.length ? Math.max(...times) : null;
  }

  /** What each conversation whose agent shows a limit's notice says of it, by session, and up to where it was read. */
  private limitsRead = new Map<string, LimitStanding & { file: string; from: number; version?: string }>();

  /**
   * The agent has answered since the usage-limit notice that still stands on its screen: more was bought, another account signed
   * in, or its model was switched. By its conversation, read as it is now. `label`, `at`: the notice, and since when ah has seen
   * it. A message to it says nothing of that, nor an error. In doubt it's at its limit.
   */
  async answeredAfter(uid: string, label: string, at: number): Promise<boolean> {
    const t = await this.deps.transcript(uid).catch(() => null);
    if (!t) return false;
    const last = this.limitsRead.get(uid);
    const was = last?.file === t.file ? last : undefined;
    let is: LimitStanding & { from: number; version?: string };
    if (isDatabase(t.adapter)) {
      const v = await this.deps.version(t.file, t.adapter).catch(() => null);
      if (was && v?.settled && was.version === v.version) is = was;
      else {
        const e = (await this.deps.entries(t.file, t.adapter).catch(() => null))?.findLast((x) => x.role === 'assistant') ?? null;
        is = { from: 0, version: v?.settled ? v.version : undefined, refused: null, answered: e && answered(e) ? e.at / 1000 : null };
      }
    } else {
      const from = was?.from ?? (await this.deps.readLines(t.file, Number.MAX_SAFE_INTEGER).then((end) => Math.max(0, end.size - 256 * 1024), () => null));
      const got = from === null ? null : await this.deps.readLines(t.file, from).catch(() => null);
      if (!got) return false;
      is = { from: got.size, ...limitStanding(t.adapter, got.lines, { refused: was?.refused ?? null, answered: was?.answered ?? null }, ADAPTERS[t.adapter]) };
    }
    this.limitsRead.set(uid, { file: t.file, ...is });
    // After the refusal in these very words, also while ah was off; where the conversation has none, after ah first saw them.
    return is.answered !== null && (is.refused === label || is.answered > at + 1);
  }

  /** The limit a notice on the screen names is one the session has gone on from, or never was at: its agent only quotes it. */
  private isOver(key: string, notice: string, resetsAt: number | null | undefined): boolean {
    const done = this.settled.get(key);
    return !!this.answeredLast.get(key) || !!this.quotes.get(key)?.notices.includes(notice) || (!!done && (done.notices.includes(notice) || (!!resetsAt && !!done.resetsAt && sameTime(notice, resetsAt, done.resetsAt))));
  }

  /** A limit is over: so is every notice of it, for as long as they stand on the screen. */
  private over(key: string, resetsAt: number | null | undefined, notices: Array<string | null | undefined>) {
    this.settled.set(key, { resetsAt: resetsAt ?? null, notices: together([], notices) });
  }

  private async event(key: string, state: string, detail: string) {
    await this.db.recoveryEvent.create({ data: { key, at: now(), state, detail: detail.slice(0, 1000) } });
  }

  private async save(key: string, data: Partial<Row> & { uid: string }): Promise<Row> {
    const row = await this.db.recovery.upsert({ where: { key }, create: { key, state: 'recoverable', reason: 'unknown', createdAt: now(), updatedAt: now(), ...data }, update: { ...data, updatedAt: now() } });
    this.rows.set(key, row);
    this.deps.changed();
    return row;
  }

  /** When the next attempt goes: the provider's word first, else backoff with jitter. */
  private nextAt(f: Pick<Finding, 'reason' | 'resetsAt' | 'retryAfter'>, attempts: number): number {
    const c = this.deps.config();
    const jitter = Math.round(Math.random() * c.jitterSeconds);
    if (f.resetsAt) return Math.max(now(), f.resetsAt) + jitter;
    if (f.retryAfter) return now() + f.retryAfter + jitter;
    return now() + Math.min(c.maxBackoffSeconds, c.backoffSeconds * 2 ** attempts) + jitter;
  }

  /** The same trouble again: a notice still on the screen, or one more refusal. What can be new in it is until when. */
  private async seenAgain(prev: Row, f: Finding, source: string, late?: number): Promise<void> {
    const known = noticesOf(prev);
    const named = !!f.notice && !known.includes(f.notice);
    // The conversation's latest word counts. The screen's does where there's none yet, or for a notice
    // that says more: not for its rounded minute, nor for one that only looks like tomorrow's by now.
    const better = !!f.resetsAt && f.resetsAt !== prev.resetsAt && (source !== 'screen' || !prev.resetsAt
      || (named && !sameTime(f.notice!, f.resetsAt, prev.resetsAt) && (prev.source === 'screen' || f.resetsAt > prev.resetsAt)));
    if (!better && !named) return;
    await this.save(prev.key, {
      uid: prev.uid,
      ...(f.notice || late ? { markJson: JSON.stringify({ ...markOf(prev), late, notices: together(known, [f.notice]) }) } : {}),
      ...(better ? { resetsAt: f.resetsAt, evidence: said(f), source } : {}),
      ...(better && prev.state === 'scheduled' ? { nextAttemptAt: this.nextAt(f, prev.attempts) } : {}),
    });
  }

  /**
   * Something went wrong in a session: record it, and plan what to do about it. `mark` and `at` are where
   * its conversation stood then, and when: what follows is what the agent did since, also after ah restarted.
   */
  async note(uid: string, key: string, f: Finding, source: 'transcript' | 'screen' | 'lifecycle', mark: number, at = Date.now()): Promise<void> {
    await this.load();
    if (f.reason === 'unknown') return;
    if (source === 'screen' && this.isOver(key, f.notice ?? f.text, f.resetsAt)) return;
    // What was dropped when its session was ended on purpose is past: this is new trouble. (Not its old notice, still on the screen.)
    const last = this.rows.get(key);
    const past = !!last && markOf(last).left && ['waiting_capacity', 'recoverable'].includes(last.state) && !(source === 'screen' && noticesOf(last).includes(f.notice ?? f.text));
    const prev = past ? undefined : last;
    const late = f.late === undefined ? undefined : ((prev?.reason === 'rate_limit' && markOf(prev).late) || 0) + 1;
    if (late) f = { ...f, resetsAt: Math.floor(f.late!) + Math.min(STEPS.longest, STEPS.first * 2 ** (late - 1)) };
    if (prev && prev.reason === f.reason && OPEN.includes(prev.state) && (prev.state !== 'resuming' || source === 'screen')) return this.seenAgain(prev, f, source, late);
    const evidence = said(f);
    if (f.reason === 'credentials') {
      await this.save(key, { uid, state: 'needs_user', reason: f.reason, evidence, source, nextAttemptAt: null, markJson: JSON.stringify({ failure: mark, at }) });
      await this.event(key, 'needs_user', `${evidence} — sign the agent in again; ah won't retry this on its own.`);
      this.deps.alert({ title: 'An agent needs you to sign it in', body: evidence.slice(0, 180), tag: `recovery-${key}`, url: `/#${uid}` });
      return;
    }
    const attempts = prev && prev.state === 'resuming' ? prev.attempts : 0;
    const auto = this.auto(uid);
    const max = this.deps.config().maxAttempts;
    if (auto && attempts >= max) {
      await this.save(key, { uid, state: 'failed', reason: f.reason, evidence, source, nextAttemptAt: null, ...(mark > 0 ? { markJson: JSON.stringify({ ...(prev ? markOf(prev) : {}), failure: mark, at }) } : {}) });
      await this.event(key, 'failed', `${evidence} — ${attempts} attempts made; stopped.`);
      this.deps.alert({ title: 'An agent kept failing', body: evidence.slice(0, 180), tag: `recovery-${key}`, url: `/#${uid}` });
      return;
    }
    const next = auto ? this.nextAt(f, attempts) : null;
    const state = auto ? 'scheduled' : f.reason === 'rate_limit' ? 'waiting_capacity' : 'recoverable';
    await this.save(key, { uid, state, reason: f.reason, evidence, source, attempts, maxAttempts: max, nextAttemptAt: next, resetsAt: f.resetsAt ?? null, markJson: JSON.stringify({ failure: mark, at, ...(f.notice ? { notices: [f.notice] } : {}), late }) });
    const why = f.resetsAt ? `the provider said capacity is back at ${new Date(f.resetsAt * 1000).toISOString()}` : f.retryAfter ? `the provider said to wait ${f.retryAfter}s` : `backing off (attempt ${attempts + 1} of ${max})`;
    await this.event(key, state, auto ? `${evidence} — next attempt at ${new Date(next! * 1000).toISOString()}: ${why}.` : `${evidence} — automatic recovery is off for this session${f.resetsAt ? `; it can go on after ${new Date(f.resetsAt * 1000).toISOString()}` : ''}.`);
  }

  /** An attempt that came to nothing. What the agent does since that attempt still counts, not only since now. */
  private async missed(row: Row, reason: Finding['reason'], why: string) {
    const last = parse<{ mark?: number; at?: number }>(row.lastAttemptJson, {});
    await this.note(row.uid, row.key, { reason, retryable: true, text: `${row.evidence} (${why})` }, 'lifecycle', last.mark ?? -1, last.at && last.at * 1000);
  }

  /** Its process ended while it was working: what it wrote until then isn't it going on. */
  private async crashed(uid: string, key: string, text: string) {
    await this.readToCrash(uid, key);
    await this.note(uid, key, { reason: 'process_exit', retryable: true, text }, 'lifecycle', this.offsets.get(key) ?? (await this.endOf(uid)));
  }

  /** Where its transcript ends, for one ah hasn't read yet: gone while ah was down. -1 when it ends on an error, which is still to be read. */
  private async endOf(uid: string): Promise<number> {
    const t = await this.deps.transcript(uid).catch(() => null);
    const end = t && !isDatabase(t.adapter) ? await this.deps.readLines(t.file, Number.MAX_SAFE_INTEGER).catch(() => null) : null;
    const got = end && (await this.deps.readLines(t!.file, Math.max(0, end.size - 256 * 1024)).catch(() => null));
    return !got || standing(t!.adapter, got.lines).last === 'error' ? -1 : got.size;
  }

  /** How its session ended, when it has (server/ending.ts). */
  private ending(uid: string): Ending {
    const r = this.deps.record(uid);
    return endingOf(r, !r || (this.deps.here?.(r) ?? true));
  }

  /** Ended on purpose, and not brought back since: it's left ended, whatever "Keep going" says. */
  leftEnded(uid: string): boolean {
    return this.ending(uid) === 'left';
  }

  /** It runs, or was only cut off. */
  private goesOn(uid: string): boolean {
    const how = this.ending(uid);
    return how === null || how === 'cut';
  }

  /**
   * What an end on purpose, or a move, leaves of a recovery; true when nothing more is to be done now.
   * Resumed before its time, it still goes on by itself; after it, or with an attempt under way when it
   * ended, going on is yours to say.
   */
  private async heldBack(row: Row, open: boolean): Promise<boolean> {
    const how = this.ending(row.uid);
    if (how === null || how === 'cut') return false;
    // Its window is still closing, or it's on its way and may yet stay.
    if (open || how === 'closing' || how === 'moving') return true;
    if (how === 'left') {
      const last = parse<Attempt>(row.lastAttemptJson, {});
      const tried = row.state === 'resuming';
      // An attempt you asked for is only starting its next life.
      if (tried && last.ended && last.life === lifeOf(this.deps.record(row.uid))) return false;
      if (!tried && (row.state !== 'scheduled' || !row.nextAttemptAt || row.nextAttemptAt > now())) return true;
      await this.save(row.key, { uid: row.uid, state: row.reason === 'rate_limit' ? 'waiting_capacity' : 'recoverable', nextAttemptAt: null, markJson: JSON.stringify({ ...markOf(row), left: true }) });
      await this.event(row.key, 'waiting', 'it was ended on purpose: left ended, and going on is yours to say');
      return true;
    }
    // Forgotten, not over: should it come back, it's read as one never seen here, also by the next ah.
    await this.event(row.key, 'resolved', how === 'away' ? 'it goes on elsewhere now, and is looked after there' : 'its session is gone');
    await this.db.recovery.deleteMany({ where: { key: row.key } });
    for (const m of [this.rows, this.settled, this.offsets, this.lookedBusy, this.lookedIn, this.answeredLast, this.quotes]) m.delete(row.key);
    this.deps.changed();
    return true;
  }

  /** Its conversation goes on in another session (taken up by hand in a terminal, relaunched): so does its recovery, and "Keep going" with it. */
  private async follow(key: string, uid: string, windows: WindowView[]) {
    const row = this.rows.get(key);
    if (!row || row.uid === uid || windows.some((x) => x.uid === row.uid)) return;
    const own = (id: string) => this.deps.record(id)?.meta['ah.recovery.auto'];
    if (own(row.uid) === true && own(uid) === undefined) this.deps.keepGoing?.(uid);
    await this.save(key, { uid });
  }

  /** A session found gone: if it was working and you didn't end it, it crashed (or the host restarted). */
  sessionEnded(r: SessionRecord, lastStatus: string) {
    this.limitsRead.delete(r.id);
    if (!r.harnessId || r.harness === 'shell' || meant(r)) return;
    if (lastStatus !== 'busy' && lastStatus !== 'waiting') return;
    const key = conversationKey(r.harness, r.harnessId, r.id);
    void this.crashed(r.id, key, "The agent's process ended while it was working (a crash, or the host restarted).").catch((err) => console.error('recovery:', err));
  }

  /** Each tick: read what's new in agents' transcripts and screens; act on what's due. */
  tick(windows: WindowView[]): Promise<void> {
    this.passing ??= this.pass(windows)
      .catch((err) => console.error('recovery pass failed:', err))
      .finally(() => (this.passing = null));
    return this.passing;
  }

  /**
   * What a crashed agent wrote between the last look at its transcript and its end isn't it going
   * on: read past now, or once restarted it looked like work since, and was never told to continue.
   * An error it ended on is left to be read: that's what went wrong.
   */
  private async readToCrash(uid: string, key: string) {
    const from = this.offsets.get(key);
    const t = from === undefined ? null : await this.deps.transcript(uid).catch(() => null);
    const got = t && (await this.deps.readLines(t.file, from!).catch(() => null));
    if (got && !transcriptErrors(t.adapter, got.lines).length) this.offsets.set(key, got.size);
  }

  private async pass(windows: WindowView[]) {
    await this.load();
    for (const w of windows) {
      // An agent gone from its window while it was working, its shell left behind: it crashed.
      const before = this.seen.get(w.uid);
      const rec = this.deps.record(w.uid);
      const life = lifeOf(rec);
      // At a limit it isn't in the middle of anything, whatever model Codex offers it there.
      this.seen.set(w.uid, { agent: w.agent, status: offersModel(w.ask) ? 'idle' : w.status, life });
      if (before?.agent && before.life === life && !w.agent && (before.status === 'busy' || before.status === 'waiting') && rec?.harnessId && rec.harness === before.agent && !meant(rec)) {
        const key = conversationKey(rec.harness, rec.harnessId, w.uid);
        await this.crashed(w.uid, key, "The agent's process ended while it was working; its window is still there.");
      }
      if (!w.agent || !w.harnessId) continue;
      const key = conversationKey(w.agent, w.harnessId, w.uid);
      const t = await this.deps.transcript(w.uid).catch(() => null);
      await this.follow(key, w.uid, windows);
      const row = this.rows.get(key);
      const open = !!row && OPEN.includes(row.state);
      if (t && isDatabase(t.adapter)) {
        if (open && (await this.answeredSince(t, row))) await this.resolve(key, goingAgain(row), w.limit);
        // Antigravity's own notice is worded otherwise than those an agent quotes.
        if (!open && w.limit && !w.limit.startsWith('Quota reached')) await this.readQuotes(t, key);
      } else if (t) {
        const from = this.offsets.get(key);
        // First look (a new session, or after a restart): at the end of what's there, and not again at a
        // failure already noted, which the agent may just have been told to go on from, or a limit you cancelled.
        const end = from ?? (await this.deps.readLines(t.file, Number.MAX_SAFE_INTEGER).catch(() => null))?.size ?? 0;
        const got = await this.deps.readLines(t.file, from ?? Math.max(0, open ? failedAt(row) : (this.settled.get(key)?.from ?? 0), end - 256 * 1024)).catch(() => null);
        this.offsets.set(key, got?.size ?? end);
        const lines = got?.lines ?? [];
        const is = standing(t.adapter, lines);
        if (is.last) this.answeredLast.set(key, is.last === 'answer');
        const quoted = quotedIn(t.adapter, lines, ADAPTERS[t.adapter]);
        if (quoted.length) this.quotes.set(key, { notices: [...new Set([...(this.quotes.get(key)?.notices ?? []), ...quoted])].slice(-50) });
        const done = this.settled.get(key);
        if (is.answered && done) done.until = null;
        const error = lastError(t.adapter, lines);
        // Read as it's written, a line without a time of its own was written now.
        const f = error && classify(error.text, error.at ?? (from === undefined ? undefined : now()), t.adapter);
        const limited = f?.reason === 'rate_limit';
        // Given up on, or paused by you, it went on and failed again before this look: that's new trouble.
        // (An attempt under way, or planned, is made in any case, and counts on.)
        const anew = open && !!f && is.went && ['failed', 'stopped'].includes(row.state) && (from !== undefined || failedAt(row) > 0);
        if (anew) await this.resolve(key, goingAgain(row));
        const still = open && !anew;
        // The agent answered since it failed: whoever moved it on, and while ah was down too, it's going
        // again. At the first look only what follows that failure tells: the end can hold older ones.
        if (still && (from === undefined ? await this.wentOn(t, row) : is.answered)) await this.resolve(key, goingAgain(row), w.limit, f?.notice);
        else if (is.answered) {
          // A limit it went on from: its notice, still on the screen, isn't news.
          if (limited && !still) this.over(key, f.resetsAt, [f.notice]);
        } else if (from === undefined) {
          // What it ends on now is current evidence when it's an error with nothing after it, and recent (6 h).
          if (f && (limited || !progressed(t.adapter, afterLastError(t.adapter, lines)))) {
            if (await this.deps.fresh(t.file, 6 * 3600)) await this.note(w.uid, key, f, 'transcript', got!.size);
            else if (limited && f.resetsAt && f.resetsAt <= now()) this.over(key, f.resetsAt, [f.notice]);
          }
        } else {
          // It wrote something since the failure.
          if (still && !byAnswer(row) && !f && progressed(t.adapter, lines)) await this.resolve(key, goingAgain(row));
          for (const text of transcriptErrors(t.adapter, lines).slice(0, -1)) await this.note(w.uid, key, classify(text, now(), t.adapter), 'transcript', got!.size);
          if (f) await this.note(w.uid, key, f, 'transcript', got!.size);
        }
      }
      // The usage-limit notice on screen, with the reset it prints.
      if (w.limit && w.limitResetsAt) await this.note(w.uid, key, { reason: 'rate_limit', retryable: true, resetsAt: w.limitResetsAt, text: w.limit, notice: w.limit }, 'screen', this.offsets.get(key) ?? 0);
    }
    await this.due(windows);
  }

  /**
   * Whether the agent went on since it failed, or since the last attempt, by its conversation.
   */
  private async wentOn(t: { file: string; adapter: string }, row: Row): Promise<boolean> {
    if (isDatabase(t.adapter)) return this.answeredSince(t, row);
    const mark = failedAt(row);
    const got = mark > 0 ? await this.deps.readLines(t.file, mark).catch(() => null) : null;
    return !!got && (byAnswer(row) ? standing(t.adapter, got.lines).answered : progressed(t.adapter, afterLastError(t.adapter, got.lines)));
  }

  /**
   * Whether the agent answered since it failed, or since the last attempt, in a conversation that's a
   * database: by when each entry was. One not yet answered is read again only once it has changed.
   */
  private async answeredSince(t: { file: string; adapter: string }, row: Row): Promise<boolean> {
    const attempt = row.state === 'resuming' ? parse<{ at?: number }>(row.lastAttemptJson, {}).at : undefined;
    const since = attempt ? attempt * 1000 : (markOf(row).at ?? row.updatedAt * 1000);
    const v = await this.deps.version(t.file, t.adapter).catch(() => null);
    const last = this.lookedIn.get(row.key);
    if (v?.settled && last?.version === v.version && last.since === since) return false;
    const entries = await this.deps.entries(t.file, t.adapter).catch(() => null);
    if (v?.settled && entries) this.lookedIn.set(row.key, { version: v.version, since });
    return !!entries?.some((e) => e.at > since && answered(e));
  }

  /** What limits a conversation that's a database quotes; read again only once it has changed. Not to be read, its screen isn't believed. */
  private async readQuotes(t: { file: string; adapter: string }, key: string) {
    const v = await this.deps.version(t.file, t.adapter).catch(() => null);
    if (v?.settled && this.quotes.get(key)?.version === v.version) return;
    const entries = await this.deps.entries(t.file, t.adapter).catch(() => null);
    this.answeredLast.set(key, !entries);
    if (entries) this.quotes.set(key, { version: v?.settled ? v.version : undefined, notices: entries.slice(-50).flatMap((e) => noticesIn(t.adapter, e.parts.filter((p) => p.type !== 'notice'), e.at / 1000)) });
  }

  private budget(): boolean {
    const t = now();
    this.actions = this.actions.filter((a) => t - a < 60);
    return this.actions.length < this.deps.config().maxActionsPerMinute;
  }

  private async due(windows: WindowView[]) {
    const t = now();
    for (const row of [...this.rows.values()]) {
      if (await this.heldBack(row, windows.some((x) => x.uid === row.uid))) continue;
      const phase = parse<{ phase?: string; at?: number; id?: string }>(row.lastAttemptJson, {});
      if (row.state === 'resuming' && phase.phase === 'restarting') {
        // The agent was restarted in its window: once it's up and settled, the continuation goes in.
        const w = windows.find((x) => x.uid === row.uid);
        const rec = this.deps.record(row.uid);
        if (w?.agent && w.agent === rec?.harness && (w.status === 'idle' || w.status === 'attention') && t - (phase.at ?? t) >= 3) {
          const out = await this.deps.send(row.uid, this.deps.config().prompt, phase.id!).catch((err) => ({ outcome: `failed: ${(err as Error).message}` }));
          await this.save(row.key, { uid: row.uid, lastAttemptJson: JSON.stringify({ ...phase, phase: 'sent', at: t }) });
          await this.event(row.key, 'resuming', `the agent is back up; sent "${this.deps.config().prompt}" (${out.outcome})`);
        } else if (t - (phase.at ?? t) > 90) {
          await this.missed(row, 'process_exit', "it didn't come back up after the restart");
        }
        continue;
      }
      if (row.state === 'resuming') {
        // A continuation that didn't move the agent within ten minutes counts as a failed attempt.
        const last = parse<{ at?: number }>(row.lastAttemptJson, {});
        if (last.at && t - last.at > 600) await this.missed(row, row.reason as Finding['reason'], 'no progress after the last attempt');
        continue;
      }
      if (row.state !== 'scheduled' || !row.nextAttemptAt || row.nextAttemptAt > t) continue;
      if (!this.auto(row.uid)) {
        await this.save(row.key, { uid: row.uid, state: row.reason === 'rate_limit' ? 'waiting_capacity' : 'recoverable', nextAttemptAt: null });
        continue;
      }
      if (!this.budget()) break;
      await this.attempt(row, windows, 'scheduled');
    }
  }

  /** One attempt: checked, then one continuation (or a plain resume when work is queued). */
  private async attempt(row: Row, windows: WindowView[], why: 'scheduled' | 'you') {
    const w = windows.find((x) => x.uid === row.uid);
    // A window can look at work for a moment when nobody is: a crashed agent's own last words, its
    // shell's prompt coming back, a stopped turn's notice still being drawn, a redraw as you open it.
    // Looked at again once it's quiet. (One that stays busy for half a minute is at work, or your
    // command, and is left to you; what its conversation says it did since is seen in pass(), at
    // once.) From the first look, not from when it was due: ah can have been down then.
    const crashed = row.reason === 'process_exit' && !!w && !w.agent;
    if (w?.status === 'busy' && (crashed || why === 'scheduled') && row.nextAttemptAt) {
      let first = this.lookedBusy.get(row.key);
      if (why === 'scheduled' && first?.due !== row.nextAttemptAt) this.lookedBusy.set(row.key, (first = { due: row.nextAttemptAt, at: now() }));
      if (!first || now() - first.at < 30) return;
    }
    this.lookedBusy.delete(row.key);
    if (w && !crashed && (w.status === 'busy' || (w.status === 'waiting' && !offersModel(w.ask)))) return this.resolve(row.key, 'it is already working again');
    const last = parse<{ id?: string }>(row.lastAttemptJson, {});
    if (last.id && this.deps.queueIds(row.uid).includes(last.id)) return; // the last one is still on its way
    const t = await this.deps.transcript(row.uid).catch(() => null);
    if (t && (await this.wentOn(t, row))) return this.resolve(row.key, 'the conversation moved on since the failure; nothing to send');
    // Ended meanwhile: sending to it would bring it back.
    if (why === 'scheduled' && !this.goesOn(row.uid)) return;
    const attempts = row.attempts + 1;
    // Named by its time too: the first attempt at its next trouble is another message, not this one asked again.
    const id = `rc${attempts}-${row.key.replace(/[^\w]/g, '').slice(-12)}-${now().toString(36)}`;
    this.actions.push(now());
    const rec = this.deps.record(row.uid);
    const of = { life: lifeOf(rec), ended: rec?.lifecycle === 'ended' };
    const size = t ? ((await this.deps.readLines(t.file, Number.MAX_SAFE_INTEGER).catch(() => null))?.size ?? 0) : 0;
    await this.save(row.key, { uid: row.uid, state: 'resuming', attempts, nextAttemptAt: null, lastAttemptJson: JSON.stringify({ id, at: now(), mark: size, why, ...of }) });
    try {
      if (crashed) {
        // Its window is alive, its agent isn't: restart the agent where it was, then continue.
        const restarted = await this.deps.restartInPlace(row.uid);
        if (restarted !== true) {
          // Said on the session too, not only in its history: what holds it is yours to clear, and it isn't tried again.
          const said = restarted || "Its agent can't be started again in its window; start it there yourself.";
          await this.save(row.key, { uid: row.uid, state: 'needs_user', nextAttemptAt: null, evidence: `${row.evidence.replace(/[.\s]*$/, '.')} ${said}` });
          await this.event(row.key, 'needs_user', said);
          return;
        }
        await this.save(row.key, { uid: row.uid, lastAttemptJson: JSON.stringify({ id, at: now(), mark: size, why, ...of, phase: 'restarting' }) });
        await this.event(row.key, 'resuming', `attempt ${attempts}${why === 'you' ? ' (you asked)' : ''}: restarted the agent in its window, resuming the same conversation`);
        return;
      }
      // Its offer of a cheaper model would keep every message out, and an Enter there would take it.
      if (w) await this.deps.keepModel?.(row.uid);
      if (this.deps.queueIds(row.uid).length) {
        await this.deps.resume(row.uid);
        await this.event(row.key, 'resuming', `attempt ${attempts}: resumed; its queued messages go in once it's up`);
      } else {
        const out = await this.deps.send(row.uid, this.deps.config().prompt, id);
        await this.event(row.key, 'resuming', `attempt ${attempts}${why === 'you' ? ' (you asked)' : ''}: sent "${this.deps.config().prompt}" (${out.outcome})`);
      }
    } catch (err) {
      // ah is stopping: nothing was tried. It's due again as it was, for the ah that starts next.
      if (neverStarted(err)) {
        this.actions.pop();
        await this.save(row.key, { uid: row.uid, state: row.state, attempts: row.attempts, nextAttemptAt: row.nextAttemptAt, lastAttemptJson: row.lastAttemptJson });
        return;
      }
      await this.event(row.key, 'resuming', `attempt ${attempts} failed: ${(err as Error).message}`);
      const f: Finding = { reason: row.reason as Finding['reason'], retryable: true, text: row.evidence };
      const auto = this.auto(row.uid);
      await this.save(row.key, { uid: row.uid, state: attempts >= row.maxAttempts ? 'failed' : auto ? 'scheduled' : 'recoverable', nextAttemptAt: attempts < row.maxAttempts && auto ? this.nextAt(f, attempts) : null });
      // Said once, with the last of them: nothing else would tell you that it stays as it is.
      if (attempts >= row.maxAttempts && why === 'scheduled') this.deps.alert({ title: w ? 'An agent couldn’t be continued' : 'A session couldn’t be brought back', body: (err as Error).message.slice(0, 180), tag: `recovery-${row.key}`, url: `/#${row.uid}` });
    }
  }

  /** `shown`: what notices there are of it now, on its screen and in its conversation: they're over with it. */
  private async resolve(key: string, why: string, ...shown: Array<string | null | undefined>) {
    const row = this.rows.get(key);
    if (!row) return;
    const notices = together(noticesOf(row), shown);
    if (row.reason === 'rate_limit') this.over(key, row.resetsAt, notices);
    await this.save(key, { uid: row.uid, state: 'resolved', nextAttemptAt: null, ...(row.reason === 'rate_limit' ? { markJson: JSON.stringify({ ...markOf(row), notices }) } : {}) });
    await this.event(key, 'resolved', why);
    this.rows.delete(key);
    this.lookedBusy.delete(key);
    this.lookedIn.delete(key);
  }

  /**
   * The session was brought back (server/interruptions), by you or by ah itself: that settles only what
   * its note told it of, that it was cut off. A limit is still one, and it goes on at the reset.
   */
  async settle(uid: string, why: string) {
    await this.load();
    const rec = this.deps.record(uid);
    const key = rec ? conversationKey(rec.harness, rec.harnessId, uid) : uid;
    const row = this.rows.get(key);
    if (row?.reason === 'process_exit') await this.resolve(key, why);
  }

  // ---------- your controls

  private async rowOf(uid: string): Promise<Row> {
    await this.load();
    const rec = this.deps.record(uid);
    const key = rec ? conversationKey(rec.harness, rec.harnessId, uid) : uid;
    const row = this.rows.get(key) ?? (await this.db.recovery.findUnique({ where: { key } }));
    if (!row) throw new RecoveryError(404, 'not_found', 'nothing to recover in this session');
    return row;
  }

  async get(uid: string) {
    await this.load();
    const rec = this.deps.record(uid);
    const key = rec ? conversationKey(rec.harness, rec.harnessId, uid) : uid;
    const row = this.rows.get(key) ?? (await this.db.recovery.findUnique({ where: { key } }));
    const events = await this.db.recoveryEvent.findMany({ where: { key }, orderBy: { id: 'desc' }, take: 50 });
    return { auto: this.auto(uid), ...(this.leftEnded(uid) ? { leftEnded: true } : {}), recovery: row ? { ...this.view(key), state: row.state, key } : null, events: events.map((e) => ({ at: e.at, state: e.state, detail: e.detail })) };
  }

  /** The rows now, synchronously (usage's live limits). */
  listNow(): Array<{ uid: string; harness: string; reason: string; resetsAt: number | null; source: string; evidence: string }> {
    return [...this.rows.values()].filter((r) => r.state !== 'resolved').map((r) => ({ uid: r.uid, harness: r.key.includes(':') ? r.key.slice(0, r.key.indexOf(':')) : '', reason: r.reason, resetsAt: r.resetsAt, source: r.source, evidence: r.evidence }));
  }

  async list() {
    await this.load();
    return [...this.rows.values()].map((r) => ({ key: r.key, uid: r.uid, ...this.view(r.key)! }));
  }

  /** You switched automatic recovery for a session: what's waiting is planned again under the new setting. */
  async autoChanged(uid: string): Promise<void> {
    const row = await this.rowOf(uid).catch(() => null);
    if (!row || !['waiting_capacity', 'recoverable', 'scheduled'].includes(row.state)) return;
    const auto = this.auto(uid);
    const f: Finding = { reason: row.reason as Finding['reason'], retryable: true, text: row.evidence, ...(row.resetsAt ? { resetsAt: row.resetsAt } : {}) };
    if (auto) await this.save(row.key, { uid, state: 'scheduled', nextAttemptAt: this.nextAt(f, row.attempts) });
    else await this.save(row.key, { uid, state: row.reason === 'rate_limit' ? 'waiting_capacity' : 'recoverable', nextAttemptAt: null });
    await this.event(row.key, auto ? 'scheduled' : row.state, auto ? `you switched automatic recovery on; next attempt at ${new Date(this.rows.get(row.key)!.nextAttemptAt! * 1000).toISOString()}` : 'you switched automatic recovery off; it waits for you');
  }

  /** retry now · pause · resume · cancel future attempts. */
  async control(uid: string, action: 'retry' | 'pause' | 'resume' | 'cancel', windows: WindowView[]) {
    const row = await this.rowOf(uid);
    if (action === 'retry') {
      if (row.state === 'resolved') throw new RecoveryError(409, 'resolved', 'it is going again already');
      await this.attempt(row, windows, 'you');
    } else if (action === 'pause') {
      if (!ACTIVE.includes(row.state)) throw new RecoveryError(409, 'not_active', `it is ${row.state}`);
      await this.save(row.key, { uid, state: 'stopped', nextAttemptAt: null });
      await this.event(row.key, 'stopped', 'you paused recovery');
    } else if (action === 'resume') {
      if (row.state !== 'stopped') throw new RecoveryError(409, 'not_paused', `it is ${row.state}`);
      const f: Finding = { reason: row.reason as Finding['reason'], retryable: true, text: row.evidence, ...(row.resetsAt ? { resetsAt: row.resetsAt } : {}) };
      const auto = this.auto(uid);
      await this.save(row.key, { uid, state: auto ? 'scheduled' : row.reason === 'rate_limit' ? 'waiting_capacity' : 'recoverable', nextAttemptAt: auto ? this.nextAt(f, row.attempts) : null });
      await this.event(row.key, 'resumed', 'you resumed recovery');
    } else {
      let mark = {};
      if (row.reason === 'rate_limit') {
        // For as long as its notice stands, and when ah starts again. A database can't be seen to answer without a row: it isn't held.
        const t = await this.deps.transcript(uid).catch(() => null);
        const from = !t || isDatabase(t.adapter) ? undefined : (this.offsets.get(row.key) ?? (await this.deps.readLines(t.file, Number.MAX_SAFE_INTEGER).catch(() => null))?.size);
        const over = { from, until: from === undefined ? null : row.resetsAt };
        this.settled.set(row.key, { resetsAt: row.resetsAt, notices: noticesOf(row), ...over });
        mark = { markJson: JSON.stringify({ ...markOf(row), notices: noticesOf(row), ...over }) };
      }
      await this.save(row.key, { uid, state: 'resolved', nextAttemptAt: null, ...mark });
      await this.event(row.key, 'resolved', 'you cancelled further attempts');
      this.rows.delete(row.key);
    }
    return this.get(uid);
  }
}
