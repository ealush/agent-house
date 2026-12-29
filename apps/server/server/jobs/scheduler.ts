import type { UploadCollect } from '../uploadScan.ts';
import { Owned, uploadJson } from '../uploadReferences.ts';
// The scheduler: durable jobs that start agents, speak to sessions, and wait for your
// decisions, on a time, a cron schedule, another job finishing, or a session going
// idle or ending (docs/spec/13-conductor.md, CND-4).
//
// Exactly-once delivery to an agent can't be promised (a process can die between
// typing and recording that it typed), so runs are built to be at-most-once with
// evidence, and to say "uncertain" rather than guess:
//  - a run is created once per cause: its idempotency key (the schedule slot, the
//    upstream run, the session event) is unique, so a duplicate trigger or a second
//    worker creates nothing;
//  - a run is claimed by a conditional update (eligible → running): one executor;
//  - before acting it records what it is about to do (the session uid it will start,
//    the transcript length before it types), so after a crash the evidence decides:
//    the session exists or not, the message is in the queue (its id is the run's),
//    in the transcript, or neither;
//  - a message that may or may not have reached the agent is `uncertain`, never
//    re-sent on its own; you choose (retry or skip).
// Concurrency, launches per hour and retries are bounded; retries back off with jitter.
import { randomUUID } from 'node:crypto';
import type { PrismaClient, Job as JobRow, JobRun as RunRow } from '../../generated/prisma/client.ts';
import type { SessionRecord } from '../registry.ts';
import type { WindowView } from '../sessions.ts';
import { checkZone, nextRun, parseCron, CronError } from './cron.ts';
import { JobError } from './error.ts';
import type { AfterMark } from './transcript.ts';
import { comesTo, type Own, type OwnAsk, type Went } from './turn.ts';
import { answerTo, answerWords, checkQuestion, isQuestion, OPEN_MAX, takenBack, tellAsker, type AnswerInput, type Answered, type Question } from './question.ts';
import type { Sender } from '../core.ts';
import { ahSays, jobSession, madeByUnknown, saysOf, SENDER_UNKNOWN, type MessageFrom, type Says } from '../envelope.ts';
import type { Alert, HeldAlert } from '../heldAlerts.ts';
import { asSession, clipped, titleAsSender } from '../names.ts';
import { wordsInSight } from '../askWords.ts';

export type LaunchAction = { kind: 'launch'; preset: string; cwd: string; prompt: string; name?: string; model?: string; effort?: string; mode?: string; worktree?: boolean; /** The host of this House it runs on (server/hosts); this one when absent. */ hostId?: string };
/**
 * `about` (a session, templated like `text`): the session this message is news of, so the target
 * is told it's the host's event about that one (server/envelope.ts), `event` what happened. Only
 * the host's own jobs and a session's jobs on itself (its wake subscriptions) say it.
 */
export type SendAction = { kind: 'send'; target: string; text: string; about?: string; event?: string };
/** `options`, `freeText`: it's answered with one of them, or in words, and `then` may quote it (`{{answer}}`). */
export type DecideAction = { kind: 'decide'; title: string; body?: string; then?: LaunchAction | SendAction } & Question;
export type Action = LaunchAction | SendAction | DecideAction;

export type Trigger =
  | { kind: 'at'; at: number }
  | { kind: 'every'; seconds: number }
  | { kind: 'cron'; expr: string; tz: string }
  | { kind: 'after'; job: string; on: 'success' | 'failure' | 'any' }
  | { kind: 'session'; uid: string; on: 'idle' | 'ended' | 'waiting' | 'stalled'; space?: string; managedBy?: string; excludeRoles?: Array<'chief' | 'worker' | 'reviewer'>; afterSeconds?: number; repeat?: boolean; exclude?: string[] }
  | { kind: 'overlap'; repo?: string; repeat?: boolean }
  | { kind: 'manual' };

export type Policy = {
  /** Stop scheduling after this many runs. */
  maxRuns?: number;
  /** Retries of a failed run (not of an uncertain one), with exponential backoff and jitter. */
  retries?: number;
  backoffSeconds?: number;
  /** A run that hasn't finished by then fails. */
  timeoutSeconds?: number;
  /** `finished` (default): the agent took the message and its turn ended. `delivered`: it took it. */
  until?: 'delivered' | 'finished';
  /** Runs sharing a key never overlap. */
  concurrencyKey?: string;
  /** Tell your devices when a run finishes or fails (decisions always do). */
  notify?: boolean;
  /** A permission mode the agent marks dangerous (skip permissions), allowed explicitly. */
  allowDangerous?: boolean;
  /** Keep the agent going through temporary failures (server/recovery). */
  autoRecover?: boolean;
  /** Skip a send run cleanly when the target session is busy, waiting, or already has queued messages. */
  skipIfBusy?: boolean;
  /** Skip a send run cleanly when the target session is not currently running (never resurrects ended sessions). */
  ifLive?: boolean;
  /**
   * A send to a session that's at work is never skipped for that: working, it goes to its queue
   * (as any send does); at a prompt, where typed words could answer it, it waits here and goes in
   * once the prompt is gone. An event (`event`) that's no longer so by then isn't told. Wins over
   * `skipIfBusy`.
   */
  waitIfBusy?: boolean;
};

export { JobError };

export type Limits = { maxConcurrent: number; maxLaunchesPerHour: number; maxRetriesPerMinute: number };
/** How much of the line a pass reads at a time, and how many of its runs whole. */
const LINE = 2000;
const PASS_RUNS = 200;
/** What was done for a run (`deliveryJson`) while nothing has been. */
const UNTRIED = '{}';
/** One in the line of runs whose turn has come. `place`: among those of the same second, in the order they came. */
type InLine = { at: number; place: number; id: string; jobId: string; untried: boolean };
export const DEFAULT_LIMITS: Limits = { maxConcurrent: 3, maxLaunchesPerHour: 20, maxRetriesPerMinute: 10 };

export type OverlapFact = {
  repoRoot: string;
  repoName: string;
  key: string;
  sessions: string[];
  files: string[];
};

export type SchedulerDeps = {
  /** Starts an agent session under `uid` and queues `prompt` with queue id `id`. */
  launch: (o: { preset: string; cwd: string; name: string; uid: string; prompt: string; id: string; model?: string; effort?: string; mode?: string; worktree?: boolean; hostId?: string; meta: Record<string, unknown>; createdBy?: string; /** Whose words `prompt` is. */ by: Says }) => Promise<void>;
  /** Types (or queues, or resumes then queues) `text` into `target`; `id` names the queue item. */
  send: (target: string, text: string, id: string, actorUid: string | null, by: Says) => Promise<{ outcome: string; uid: string }>;
  /** A session's uid for a target the person named (uid or harness:harnessId), if it exists. */
  resolveTarget: (ref: string) => Promise<string | null>;
  checkLaunch: (preset: string, o: { model?: string; effort?: string; mode?: string }, hostId?: string) => Promise<{ dangerous: boolean }>;
  record: (uid: string) => SessionRecord | undefined;
  freshUid: () => string;
  queueIds: (uid: string) => string[];
  /** Whether message `id` is no turn yet: queued, being typed in, or typed in and not in the conversation so far. Without it, only what's in the queue's list. */
  waits?: (uid: string, id: string) => boolean;
  /** How far message `id` got in a session of this machine: whether it only waits, or may have reached the agent. Of another's, `readTranscript` says it. */
  went: (uid: string, id: string) => Went;
  /** Messages and replies in the session's transcript after byte `from`. `own`: also where that one message stands and what came after it (null: it isn't there); an older ah on another machine leaves that out. */
  readTranscript: (uid: string, from: number, own?: OwnAsk) => Promise<(AfterMark & { own?: Own | null; went?: Went }) | null>;
  /** Whether the agent of a session on this machine isn't in its window any more. */
  agentGone?: (w: WindowView) => boolean;
  /** What sits unsent in the session's input box ('' empty, null unknown). */
  inputBox: (uid: string) => Promise<string | null>;
  alert: (p: Alert) => void;
  /** Whether a session's own alerts wait for its supervisor still, for something it raised at `since` (supervision.ts shouldMuteAlert). */
  muted?: (uid: string, since: number) => boolean;
  /** What a session is called in the lists; its record's own title may be only its agent's name. */
  titleOf?: (uid: string) => string | undefined;
  /** Whether a session is over for good: ended, and neither about to be brought back nor going on elsewhere. */
  over?: (uid: string) => boolean;
  /** A session asked you something: its supervisor hears of it. */
  asked?: (uid: string, q: { runId: string; title: string; body: string; options?: string[] }) => void;
  changed: () => void;
  limits: () => Limits;
  /** A limit the agent's provider stated, and until when (server/usage): new work waits for it. */
  capacity?: (harness: string) => Promise<{ until: number; why: string } | null>;
  /** This machine's id among the House's. */
  self?: () => string | null;
  /** It's on another machine, which tells a second ask under the same run from a first one. */
  away?: (uid: string) => boolean;
  /** Which agent a session runs (for a send's capacity check). */
  harnessOf?: (uid: string) => string | null;
  /** All registry records, for fleet-wide (`uid: '*'`) `ended` triggers. */
  records?: () => SessionRecord[];
  /** Whether a session's harness has a transcript reader ah can confirm delivery from. */
  hasTranscript?: (uid: string) => boolean;
  /** Takes a message back out of a session's queue; false when it isn't there any more (typed, or replaced), or is on another machine. */
  unqueue?: (uid: string, id: string) => boolean;
  /** Has another machine take a message out of its session's queue; done once it has said so. */
  unqueueThere?: (uid: string, id: string) => Promise<void>;
  /** Active file overlaps between concurrent checkouts, for `overlap` triggers. */
  overlaps?: () => Promise<OverlapFact[]>;
  /** Resolves a session's Space name, for Space-scoped `session` triggers (`uid: '*', space: '...'`). */
  spaceOf?: (uid: string) => string | null;
  /** Resolves a session's `managedBy` supervisor uid, for supervisor-scoped `session` triggers. */
  managedByOf?: (uid: string) => string | null;
  /** Resolves a session's supervision role, for `excludeRoles` on `session` triggers. */
  roleOf?: (uid: string) => 'chief' | 'worker' | 'reviewer' | null;
};

const now = () => Math.floor(Date.now() / 1000);

/** How often an answer whose session can't take it yet is tried. */
const TELL_AGAIN_SECONDS = 3;

/** How often one that waits for another machine to be back is tried. */
const HOLD_SECONDS = 15;
/** How soon a send that waits for its session to be past a prompt is looked at again. */
const WAIT_SECONDS = 5;
/** How long what a queued notice tells has to be over before it's taken back: a screen misread for a moment isn't news. */
const OVER_SECONDS = 5;
/** How long a message that was replaced in the queue is still looked for in the conversation: it may have gone in just before. */
const REPLACED_SECONDS = 30;

/** ah's own watches, a Chief's (`ensureChiefSubscriptions`, main.ts). Only what these tell is merged, or not told; never a job of yours or an agent's. */
const ofAh = (job: { createdBy: string }) => job.createdBy.startsWith('system:');
const eventIn = (run: { outcomeJson: string }): SessionEventOutcome | null => {
  const event = parse<{ event?: SessionEventOutcome }>(run.outcomeJson, {}).event;
  return event && (event.kind === 'waiting' || event.kind === 'idle') ? event : null;
};
const TOLD_LATER = 'a later event tells of the same session';

/** Whose words a job says: whoever last changed them, else its maker's (envelope.ts `saysOf`). */
const wordsOf = (job: { createdBy: string; wordsBy: string }): string => job.wordsBy || job.createdBy;
/**
 * A job's action as it's kept. One placed on another machine is kept as another kind, which an ah
 * from before there were any (rolled back to, by hand or by a failed update) can't run: it says
 * there's no such session. As a `launch` it would start the agent here instead.
 */
const PLACED = 'launch-on';
function keep(a: Action): string {
  const one = (x: LaunchAction | SendAction) => (x.kind === 'launch' && x.hostId ? { ...x, kind: PLACED, target: `on ${x.hostId}: it needs a newer ah`, text: x.prompt } : x);
  return JSON.stringify(a.kind === 'decide' ? { ...a, ...(a.then ? { then: one(a.then) } : {}) } : one(a));
}
function actionOf(json: string | null | undefined): Action {
  const one = (x: Record<string, unknown>) => {
    if (x?.kind !== PLACED) return x;
    const { target: _t, text: _x, ...rest } = x;
    return { ...rest, kind: 'launch' };
  };
  const a = parse<Record<string, unknown>>(json, {});
  return (a.kind === 'decide' && a.then ? { ...a, then: one(a.then as Record<string, unknown>) } : one(a)) as unknown as Action;
}
const id = (prefix: string) => `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
const parse = <T>(s: string | null | undefined, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};

/** What a session last said, as far as ah has read it (role, time, words); null when unknown. */
const saidOf = (w: WindowView | undefined): string | null => (w?.reply ? `${w.reply.role}\u0000${w.reply.at}\u0000${w.reply.text}` : null);

/**
 * How long the same "finished" about a session whose words ah can't read is held back as a repeat:
 * past it, it goes again (it may be a turn that said something ah couldn't see).
 */
const REPEAT_UNREAD_SECONDS = 600;
/** How long a run is left open that may have been answered before an older ah on another machine was first asked: past it, that can't be told. */
const UNTOLD_SECONDS = 30;
/** Seconds a session is at rest, its conversation no further, before a turn that didn't end with words is over, and its agent is gone before that turn broke off: how it stands is heard apart from what it said. */
const REST_SECONDS = 10;
/** How often a run another machine was asked for, and didn't answer, is asked about again. */
const ASK_AGAIN_SECONDS = 5;

/** How long a message that isn't in the conversation it was typed into, nor in the one its session went on in, is looked for still: ah finds a new file late. */
const LOST_SECONDS = 30;

/** How long an agent is gone from its window before that's more than a pass that caught it half way. */
const GONE_SECONDS = 3;

/** Whether ah has a session's agent go on after an error or a crash: soon, or it just did. */
const goesOnSoon = (w: WindowView | undefined): boolean => w?.recovery?.state === 'resuming' || (w?.recovery?.state === 'scheduled' && w.recovery.auto);

/** What a run whose turn is over came to: the last said in it, and whether that's to another message too. */
const answerOf = (own: Own | null): { reply?: string; shared?: true } =>
  own?.reply && own.turn !== 'stopped' ? { reply: own.reply.text.slice(0, 16_000), ...(own.shared ? { shared: true } : {}) } : {};

/** What to look for in a transcript to know a message arrived: its longest line, as written. */
function needle(text: string): string {
  const lines = text.split('\n').map((l) => l.trim());
  return lines.reduce((a, b) => (b.length > a.length ? b : a), '').slice(0, 60);
}

export type SessionEventOutcome = {
  kind: 'idle' | 'ended' | 'waiting' | 'stalled' | 'overlap';
  uid: string;
  title: string;
  agent: string | null;
  ask?: string | null;
  askId?: string | null;
  answerable?: boolean;
  reply?: string | null;
  stalledSeconds?: number;
  repo?: string;
  files?: string[];
  sessions?: string[];
};
export type Delivery = { mark?: number; dispatchingAt?: number; acceptedAt?: number; queuedAt?: number; typedAt?: number; observedAt?: number; finishedAt?: number; outcome?: string; launchedAt?: number; /** Asked of another machine, and what became of it isn't known: when it was last asked. */ unsureAt?: number; /** It waited for its session to be past a prompt (`waitIfBusy`): since when. */ waitedAt?: number };
/**
 * What a run asks for, as it was first asked: the words filled in, the session found, the machine.
 * Kept with the run before anything is done, and asked again word for word: a job changed
 * meanwhile, or another run's reply it quotes, is for the next run.
 */
type Asked = { action: LaunchAction | SendAction; name: string; createdBy: string; /** Whose words they are, when not its maker's (`wordsOf`). */ wordsBy?: string; autoRecover?: boolean; from?: Sender };
/** `expiresAt`: when it stops waiting for you, if it does. `held`: your devices haven't been told yet (its supervisor has it first). */
type Put = Pick<DecideAction, 'title' | 'then' | 'options' | 'freeText'> & { expiresAt?: number; held?: boolean };
type Since = { size: number; at: number };
type Kept = Delivery & {
  text?: string;
  asked?: Asked;
  decide?: Put;
  /** The message it asked for again, sent by a try before it that never saw it arrive. Without: its own, by the run's id. */
  message?: string;
  /**
   * Where its message stands in the conversation (`at`). `from`: of an older ah on another machine, that doesn't
   * say; its words were there by then, so what comes after stands after them. `early`: the agent had said something by then.
   */
  /** Since when its session goes on in another conversation, and it's in neither. */
  lostAt?: number;
  own?: { at?: number; from?: number; early?: true; /** At rest though the last it did wasn't to say something: how far the conversation was, and since when. */ rest?: Since; /** The same of its agent, gone from the window in the middle of the turn. */ gone?: Since };
};
/** Whether a run's message was typed in, as far as it was told. */
const typedIn = (d: Delivery): boolean => d.typedAt !== undefined || d.outcome === 'delivered' || d.outcome === 'typed';
/** The id a run's message goes under, in its session's queue. */
const messageOf = (run: RunRow): string => parse<Kept>(run.deliveryJson, {}).message ?? run.id;
/** What a decision put to you, which is what your yes is to: a job changed while it waits is changed for its next run. */
const putTo = (run: RunRow, job: Action): Put | null => parse<Kept>(run.deliveryJson, {}).decide ?? (job.kind === 'decide' ? job : null);
const askedOf = (run: RunRow): Asked | undefined => parse<Kept>(run.deliveryJson, {}).asked;
/** Its follow-up, once you said yes: a failure isn't tried again by itself. */
const decided = (run: RunRow): boolean => !!parse<{ decision?: string }>(run.outcomeJson, {}).decision;
/** A message a try sent and never saw arrive. */
type Unseen = { uid: string; id: string; mark: number; asked: Asked; typed: boolean; /** What to look for in the conversation. */ want: string | null };
/** What a session asks you (`ah ask`, `ask_user`). */
type Asking = { question: string; context?: string; options?: string[]; expiresSeconds?: number; createdBy: string };
/** An answer to what was asked, if only that it failed: not one that never came, nor a machine that isn't there. */
const answered = (err: unknown): boolean => {
  const { code, status } = err as { code?: string; status?: unknown };
  return err instanceof JobError || (typeof status === 'number' && !['host_unavailable', 'session_moving', 'launch_uncertain', 'host_lost'].includes(code ?? ''));
};
/** An answer that it won't: an ah that failed at it may do it yet, or has. */
const refused = (err: unknown): boolean => {
  const { status } = err as { status?: unknown };
  return answered(err) && !(typeof status === 'number' && status >= 500 && status !== 501);
};
/** Why a session can't be told something yet, and can later: a prompt it has up, its machine away or taking it over. */
const notNow = (err: unknown): boolean => ['self_control_denied', 'already_answered', 'host_unavailable', 'session_moving'].includes((err as { code?: string }).code ?? '');
export type JobView = { id: string; name: string; state: string; action: Action; trigger: Trigger; policy: Policy; nextRunAt: number | null; runCount: number; createdBy: string; createdAt: number; updatedAt: number; lastRun: RunView | null };
export type RunView = { id: string; jobId: string; seq: number; state: string; triggeredBy: string; scheduledFor: number; attempt: number; sessionUid: string | null; delivery: Delivery; outcome: { reply?: string; /** Said to another message as well, in the same turn. */ shared?: true; body?: string; decision?: string; choice?: string; answer?: string; note?: string; skippedBecause?: string; event?: SessionEventOutcome }; error: string | null; startedAt: number | null; endedAt: number | null; createdAt: number };

const runView = (r: RunRow): RunView => ({
  id: r.id,
  jobId: r.jobId,
  seq: r.seq,
  state: r.state,
  triggeredBy: r.triggeredBy,
  scheduledFor: r.scheduledFor,
  attempt: r.attempt,
  sessionUid: r.sessionUid,
  delivery: (({ asked: _, decide: _d, message: _m, own: _o, ...d }: Kept) => d)(parse<Kept>(r.deliveryJson, {})),
  outcome: (({ person: _, ...o }: RunView['outcome'] & { person?: true }) => o)(parse(r.outcomeJson, {})),
  error: r.error,
  startedAt: r.startedAt,
  endedAt: r.endedAt,
  createdAt: r.createdAt,
});

/** Inbox, the state stream and the native app: what's next and what needs you. */
export type JobsState = {
  next: Array<{ id: string; name: string; at: number }>;
  running: Array<{ id: string; name: string; runId: string; sessionUid: string | null }>;
  /** `options`, `freeText`: how it's answered, when not by go ahead or stop. `from`: the session it's from. */
  waiting: Array<{ id: string; name: string; runId: string; title: string; body: string; options?: string[]; freeText?: boolean; expiresAt?: number; askedAt?: number; from?: { uid: string; title: string; agent: string | null }; /** A question or a decision that came without a session, and by no one signed in. */ unknown?: true }>;
  /** `why`: what can't be told of it. */
  uncertain: Array<{ id: string; name: string; runId: string; why: string }>;
  /** Questions of the last day that are over, `from` and `text` as the session's feed has them once it has read them. When
   *  that is, isn't known here (an answer may wait in its queue): a client leaves out what its feed already has. One taken
   *  back is told nowhere else. */
  over: Array<{ runId: string; uid: string; at: number; from: MessageFrom; text: string }>;
};

/** How long a question that's over is still in the state, and how many are. */
const TOLD_SECONDS = 86_400;
const TOLD_MAX = 30;

export class Scheduler {
  private db: PrismaClient;
  private deps: SchedulerDeps;
  /** This process: runs it holds are its own; any other holder's were cut off (a restart). */
  readonly instance = randomUUID().slice(0, 8);
  private ticking: Promise<void> | null = null;
  private reconciled = false;
  private executing = new Set<string>();
  /** For fleet-wide (`uid: '*'`) `idle` triggers: `${jobId}:${uid}` → first seen working. */
  private fleetBusy = new Map<string, number>();
  /**
   * For `idle` triggers, `${jobId}:${uid}` → the last of what it said that's old news: told, or
   * said before it was watched (`since`, in seconds). Not what it had said when first seen
   * working: a quick answer is given before that.
   */
  private heard = new Map<string, { said: string | null; since: number }>();
  /** Last waiting episode fired per `${jobId}:${uid}`, so one prompt never triggers twice. */
  private waitingSeen = new Map<string, string>();
  /**
   * The last "finished" (`idle`) told to each session about each other one, `${target}\0${about}`:
   * its words, what the session had last said then, and when. The same again, with nothing said
   * since, isn't told twice (whatever trigger or job it came from).
   */
  private toldIdle = new Map<string, { text: string; said: string | null; at: number }>();
  /** Since when what a queued notice tells is over, by its run. */
  private overSince = new Map<string, number>();
  /** Last overlap signature seen per `${jobId}:${pairKey}` so the same overlap fires once. */
  private overlapSeen = new Map<string, string>();
  private summary: JobsState = { next: [], running: [], waiting: [], uncertain: [], over: [] };

  constructor(db: PrismaClient, deps: SchedulerDeps) {
    this.db = db;
    this.deps = deps;
  }

  state(): JobsState {
    return this.summary;
  }

  // ---------- definitions

  async validate(action: unknown, trigger: unknown, policy: unknown): Promise<{ action: Action; trigger: Trigger; policy: Policy }> {
    const a = action as Action;
    const t = trigger as Trigger;
    const p = (policy ?? {}) as Policy;
    const bad = (code: string, msg: string): never => {
      throw new JobError(400, code, msg);
    };
    const str = (v: unknown, name: string, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : bad('invalid_action', `${name} is required (at most ${max} characters)`));
    const checkRun = async (x: LaunchAction | SendAction) => {
      if (x.kind === 'launch') {
        str(x.preset, 'preset', 48);
        str(x.cwd, 'cwd', 1024);
        str(x.prompt, 'prompt', 32 * 1024);
        if (!x.cwd.startsWith('/') && !x.cwd.startsWith('~')) bad('invalid_action', 'cwd must be an absolute path');
        if (x.hostId !== undefined) str(x.hostId, 'hostId', 64);
        // This machine, by its own id, is none.
        if (x.hostId === this.deps.self?.()) delete x.hostId;
        let dangerous = false;
        try {
          dangerous = (await this.deps.checkLaunch(x.preset, { model: x.model, effort: x.effort, mode: x.mode }, x.hostId)).dangerous;
        } catch (err) {
          bad('invalid_launch', (err as Error).message);
        }
        if (dangerous && !p.allowDangerous) bad('dangerous_mode', `mode "${x.mode}" lets the agent act without asking; a scheduled job needs policy.allowDangerous to use it`);
      } else if (x.kind === 'send') {
        str(x.target, 'target', 120);
        str(x.text, 'text', 32 * 1024);
        if (x.about !== undefined) str(x.about, 'about', 120);
        if (x.event !== undefined) str(x.event, 'event', 40);
        if (!x.target.includes('{{') && !(await this.deps.resolveTarget(x.target))) bad('unknown_target', `no session ${x.target}`);
      } else bad('invalid_action', 'action.kind must be launch, send or decide');
    };
    if (!a || typeof a !== 'object') bad('invalid_action', 'action is required');
    if (a.kind === 'decide') {
      str(a.title, isQuestion(a) ? 'question' : 'title', isQuestion(a) ? 500 : 200);
      if (a.body !== undefined) str(a.body, 'body', 32 * 1024);
      checkQuestion(a);
      if (a.then) await checkRun(a.then);
    } else await checkRun(a);
    if (!t || typeof t !== 'object') bad('invalid_trigger', 'trigger is required');
    switch (t.kind) {
      case 'at':
        if (!Number.isFinite(t.at) || t.at <= 0) bad('invalid_trigger', 'trigger.at is a time (epoch seconds)');
        break;
      case 'every':
        if (!Number.isInteger(t.seconds) || t.seconds < 10 || t.seconds > 30 * 86_400) {
          bad('invalid_trigger', 'trigger.seconds must be a whole number between 10 and 2592000');
        }
        break;
      case 'cron':
        try {
          parseCron(t.expr);
          checkZone(t.tz);
        } catch (err) {
          bad('invalid_trigger', (err as CronError).message);
        }
        break;
      case 'after':
        if (!(await this.db.job.findUnique({ where: { id: String(t.job) } }))) bad('invalid_trigger', `no job ${t.job}`);
        if (!['success', 'failure', 'any'].includes(t.on)) bad('invalid_trigger', 'trigger.on is success, failure or any');
        break;
      case 'session':
        if (t.uid !== '*' && !(await this.deps.resolveTarget(String(t.uid)))) bad('invalid_trigger', `no session ${t.uid}`);
        if (!['idle', 'ended', 'waiting', 'stalled'].includes(t.on)) bad('invalid_trigger', 'trigger.on is idle, ended, waiting or stalled');
        if (t.afterSeconds !== undefined && (!Number.isInteger(t.afterSeconds) || t.afterSeconds < 30 || t.afterSeconds > 86_400)) {
          bad('invalid_trigger', 'trigger.afterSeconds must be a whole number between 30 and 86400');
        }
        if (t.repeat !== undefined && typeof t.repeat !== 'boolean') bad('invalid_trigger', 'trigger.repeat must be true or false');
        if (t.exclude !== undefined && (!Array.isArray(t.exclude) || t.exclude.length > 50 || t.exclude.some((x) => typeof x !== 'string' || !x))) {
          bad('invalid_trigger', 'trigger.exclude must be a list of session ids');
        }
        if (t.space !== undefined && (typeof t.space !== 'string' || !t.space.trim() || t.space.length > 64 || t.space.includes('/') || t.space.includes('\\') || t.space.includes('..'))) {
          bad('invalid_trigger', 'trigger.space must be a valid Space name');
        }
        if (t.managedBy !== undefined && (typeof t.managedBy !== 'string' || !/^[\w-]{1,40}$/.test(t.managedBy))) {
          bad('invalid_trigger', 'trigger.managedBy must be a session uid');
        }
        if (t.excludeRoles !== undefined && (!Array.isArray(t.excludeRoles) || t.excludeRoles.some((r) => !['chief', 'worker', 'reviewer'].includes(r)))) {
          bad('invalid_trigger', 'trigger.excludeRoles must contain chief, worker, or reviewer');
        }
        break;
      case 'overlap':
        if (t.repo !== undefined && (typeof t.repo !== 'string' || !t.repo.trim() || t.repo.length > 1024)) bad('invalid_trigger', 'trigger.repo must be a path or repo name');
        if (t.repeat !== undefined && typeof t.repeat !== 'boolean') bad('invalid_trigger', 'trigger.repeat must be true or false');
        break;
      case 'manual':
        break;
      default:
        bad('invalid_trigger', 'trigger.kind is at, every, cron, after, session, overlap or manual');
    }
    for (const k of ['maxRuns', 'retries', 'backoffSeconds', 'timeoutSeconds'] as const) {
      if (p[k] !== undefined && (!Number.isInteger(p[k]) || p[k]! < 0)) bad('invalid_policy', `${k} must be a whole number`);
    }
    for (const k of ['skipIfBusy', 'ifLive', 'waitIfBusy'] as const) {
      if (p[k] !== undefined && typeof p[k] !== 'boolean') bad('invalid_policy', `${k} must be true or false`);
    }
    if ((p.retries ?? 0) > 10) bad('invalid_policy', 'at most 10 retries');
    return { action: a, trigger: t, policy: p };
  }

  private firstRunAt(t: Trigger): number | null {
    if (t.kind === 'at') return Math.floor(t.at);
    if (t.kind === 'every') return now() + Math.floor(t.seconds);
    if (t.kind === 'cron') return Math.floor((nextRun(parseCron(t.expr), t.tz, Date.now()) ?? 0) / 1000) || null;
    return null;
  }

  async create(o: { name: string; action: unknown; trigger: unknown; policy?: unknown; createdBy: string }): Promise<JobView> {
    const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 120) : 'Job';
    const v = await this.validate(o.action, o.trigger, o.policy);
    const row = await this.db.job.create({
      data: { id: id('jb'), name, actionJson: keep(v.action), triggerJson: JSON.stringify(v.trigger), policyJson: JSON.stringify(v.policy), nextRunAt: this.firstRunAt(v.trigger), armedAt: now(), createdBy: o.createdBy, createdAt: now(), updatedAt: now() },
    });
    this.kick();
    return this.view(row);
  }

  async update(jobId: string, o: { /** Who changes it (`callerTag`): what it says is theirs from here. */ by: string; name?: string; action?: unknown; trigger?: unknown; policy?: unknown }): Promise<JobView> {
    const row = await this.job(jobId);
    if (['done', 'cancelled'].includes(row.state)) throw new JobError(409, 'finished', `it is ${row.state}`);
    const v = await this.validate(o.action ?? actionOf(row.actionJson), o.trigger ?? JSON.parse(row.triggerJson), o.policy ?? JSON.parse(row.policyJson));
    const changedTrigger = o.trigger !== undefined;
    const next = await this.db.job.update({
      where: { id: jobId },
      data: { name: o.name?.trim().slice(0, 120) || row.name, actionJson: keep(v.action), ...(keep(v.action) !== row.actionJson ? { wordsBy: o.by } : {}), triggerJson: JSON.stringify(v.trigger), policyJson: JSON.stringify(v.policy), ...(changedTrigger ? { nextRunAt: this.firstRunAt(v.trigger), armedAt: now(), sawBusyAt: null } : {}), updatedAt: now() },
    });
    this.kick();
    return this.view(next);
  }

  /** Who made it and who last changed its words (`callerTag`). */
  async madeBy(jobId: string): Promise<{ createdBy: string; wordsBy: string }> {
    const { createdBy, wordsBy } = await this.job(jobId);
    return { createdBy, wordsBy };
  }

  async pause(jobId: string): Promise<JobView> {
    const row = await this.job(jobId);
    if (['done', 'cancelled', 'failed'].includes(row.state)) throw new JobError(409, 'finished', `it is ${row.state}`);
    return this.view(await this.db.job.update({ where: { id: jobId }, data: { state: 'paused', updatedAt: now() } }));
  }

  async resume(jobId: string): Promise<JobView> {
    const row = await this.job(jobId);
    if (row.state !== 'paused') throw new JobError(409, 'not_paused', `it is ${row.state}`);
    const t = parse<Trigger>(row.triggerJson, { kind: 'manual' });
    // A schedule resumes at its next slot from now: paused time isn't made up.
    const nextRunAt = t.kind === 'cron' || t.kind === 'every' ? this.firstRunAt(t) : row.nextRunAt;
    const out = this.view(await this.db.job.update({ where: { id: jobId }, data: { state: 'scheduled', nextRunAt, armedAt: t.kind === 'session' ? now() : row.armedAt, sawBusyAt: t.kind === 'session' ? null : row.sawBusyAt, updatedAt: now() } }));
    this.kick();
    return out;
  }

  /** Cancels the job and its pending runs. A run already speaking to an agent is left to finish (cancelled, not undone). */
  async cancel(jobId: string): Promise<JobView> {
    await this.job(jobId);
    await this.db.$transaction([
      this.db.jobRun.updateMany({ where: { jobId, state: { in: ['eligible', 'waiting', 'uncertain'] } }, data: { state: 'cancelled', endedAt: now(), updatedAt: now() } }),
      this.db.job.update({ where: { id: jobId }, data: { state: 'cancelled', nextRunAt: null, updatedAt: now() } }),
    ]);
    this.kick();
    return this.view(await this.job(jobId));
  }

  /** Run now, once, whatever the trigger. */
  async runNow(jobId: string): Promise<RunView> {
    const row = await this.job(jobId);
    if (['cancelled'].includes(row.state)) throw new JobError(409, 'finished', 'it is cancelled');
    const run = await this.createRun(row, `manual:${jobId}:${Date.now()}`, 'manual', now());
    this.kick();
    return runView(run!);
  }

  private async job(jobId: string): Promise<JobRow> {
    const row = await this.db.job.findUnique({ where: { id: jobId } });
    if (!row) throw new JobError(404, 'not_found', 'no such job');
    return row;
  }

  private async view(row: JobRow): Promise<JobView> {
    const last = await this.db.jobRun.findFirst({ where: { jobId: row.id }, orderBy: { seq: 'desc' } });
    return { id: row.id, name: row.name, state: row.state, action: actionOf(row.actionJson), trigger: parse(row.triggerJson, { kind: 'manual' }), policy: parse(row.policyJson, {}), nextRunAt: row.nextRunAt, runCount: row.runCount, createdBy: row.createdBy, createdAt: row.createdAt, updatedAt: row.updatedAt, lastRun: last ? runView(last) : null };
  }

  async get(jobId: string): Promise<JobView & { runs: RunView[] }> {
    const row = await this.job(jobId);
    const runs = await this.db.jobRun.findMany({ where: { jobId }, orderBy: { seq: 'desc' }, take: 100 });
    return { ...(await this.view(row)), runs: runs.map(runView) };
  }

  async list(): Promise<JobView[]> {
    // A question that's been answered was one message, not work to look back on among the jobs.
    const rows = await this.db.job.findMany({ where: { NOT: { state: { in: ['done', 'cancelled', 'failed'] }, triggerJson: '{"kind":"manual"}', createdBy: { startsWith: 'session:' }, actionJson: { contains: '"freeText":true' } } }, orderBy: { createdAt: 'desc' }, take: 200 });
    return Promise.all(rows.map((r) => this.view(r)));
  }

  /** Not the paginated UI list: paused jobs, open decisions and unfinished runs still need their files. */
  async uploadContent(keep?: UploadCollect): Promise<unknown[]> {
    const content: unknown[] = [];
    const emit = keep ?? ((values: unknown[]) => { content.push(...values); });
    // A job's words will still run: one about the whole folder keeps it, by the job's name. An unfinished run's are its job's.
    const jobIds = new Set<string>();
    const ofRuns = new Map<string, unknown[]>();
    for (let after = ''; ;) {
      const runs = await this.db.jobRun.findMany({
        where: { id: { gt: after }, state: { in: ['eligible', 'running', 'waiting', 'uncertain'] } },
        orderBy: { id: 'asc' }, take: 100,
        select: { id: true, jobId: true, deliveryJson: true, outcomeJson: true },
      });
      for (const run of runs) {
        jobIds.add(run.jobId);
        const theirs = ofRuns.get(run.jobId) ?? [];
        ofRuns.set(run.jobId, theirs);
        theirs.push(run.deliveryJson === null ? null : uploadJson(run.deliveryJson, 'pending job deliveries'), run.outcomeJson === null ? null : uploadJson(run.outcomeJson, 'pending job outcomes'));
      }
      if (runs.length < 100) break;
      after = runs.at(-1)!.id;
      await new Promise<void>((done) => setImmediate(done));
    }
    for (let after = ''; ;) {
      const jobs = await this.db.job.findMany({
        where: { id: { gt: after }, OR: [{ state: { notIn: ['done', 'failed', 'cancelled'] } }, { id: { in: [...jobIds] } }] },
        orderBy: { id: 'asc' }, take: 100,
        select: { id: true, name: true, actionJson: true, triggerJson: true, policyJson: true },
      });
      emit(jobs.map((j) => new Owned({ kind: 'job', title: j.name }, [{ name: j.name, action: uploadJson(j.actionJson, 'pending jobs'), trigger: uploadJson(j.triggerJson, 'pending job triggers'), policy: uploadJson(j.policyJson, 'pending job policies') }, ...(ofRuns.get(j.id) ?? [])])));
      for (const j of jobs) ofRuns.delete(j.id);
      if (jobs.length < 100) break;
      after = jobs.at(-1)!.id;
      await new Promise<void>((done) => setImmediate(done));
    }
    for (const theirs of ofRuns.values()) emit(theirs); // a run whose job is gone: the files it names
    return content;
  }

  async run(runId: string): Promise<RunView> {
    const r = await this.db.jobRun.findUnique({ where: { id: runId } });
    if (!r) throw new JobError(404, 'not_found', 'no such run');
    return runView(r);
  }

  // ---------- runs

  /**
   * One run per cause: `key` is unique, so the same slot, upstream run or session
   * event creates nothing a second time (a duplicate trigger, a second worker, a
   * restart in between). Returns null when it already existed.
   */
  private async createRun(job: JobRow, key: string, triggeredBy: string, scheduledFor: number, o: { attempt?: number; state?: string; outcome?: Record<string, unknown>; asked?: Asked } = {}, tries = 0): Promise<RunRow | null> {
    try {
      return await this.db.$transaction(async (tx) => {
        const fresh = await tx.job.findUniqueOrThrow({ where: { id: job.id } });
        const seq = (await tx.jobRun.count({ where: { jobId: job.id } })) + 1;
        const run = await tx.jobRun.create({ data: { id: id('jr'), jobId: job.id, seq, idempotencyKey: key, triggeredBy, scheduledFor, attempt: o.attempt ?? 1, state: o.state ?? 'eligible', outcomeJson: JSON.stringify(o.outcome ?? {}), ...(o.asked ? { deliveryJson: JSON.stringify({ asked: o.asked }) } : {}), createdAt: now(), updatedAt: now() } });
        await tx.job.update({ where: { id: job.id }, data: { runCount: fresh.runCount + (o.attempt && o.attempt > 1 ? 0 : 1), updatedAt: now() } });
        return run;
      });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
      // This cause already has its run; or two causes raced for the same number: try again.
      if (await this.db.jobRun.findUnique({ where: { idempotencyKey: key } })) return null;
      if (tries < 3) return this.createRun(job, key, triggeredBy, scheduledFor, o, tries + 1);
      throw err;
    }
  }

  /** Resolves {{answer}} (yours, to the decision this follows), {{trigger.reply|session|title|agent|event|ask|stalledSeconds|repo|files|sessions}}, {{job:<id>.reply|session}}: data, never commands. */
  private async fill(text: string, run: RunRow): Promise<string> {
    const upstream = run.triggeredBy.startsWith('after:') ? await this.db.jobRun.findUnique({ where: { id: run.triggeredBy.slice(6) } }) : null;
    const event = parse<{ event?: SessionEventOutcome }>(run.outcomeJson, {}).event ?? null;
    const lastOf = async (jobId: string) => this.db.jobRun.findFirst({ where: { jobId, state: 'succeeded' }, orderBy: { seq: 'desc' } });
    const parts: string[] = [];
    let rest = text;
    const pattern = /\{\{\s*(?:(trigger|job:(jb-[0-9a-f]{8}))\.(reply|session|title|agent|event|ask|stalledSeconds|repo|files|sessions)|answer)\s*\}\}/;
    for (let m = rest.match(pattern); m; m = rest.match(pattern)) {
      parts.push(rest.slice(0, m.index));
      const field = m[3];
      if (!m[1]) {
        const said = answerWords(parse<Partial<Answered>>(run.outcomeJson, {}));
        if (!said) throw new JobError(409, 'missing_input', `${m[0]} has nothing to fill in: it isn't answered`);
        parts.push(said);
      } else if (m[1] === 'trigger' && event) {
        const val =
          field === 'session'
            ? event.uid
            : field === 'title'
              ? event.title
              : field === 'agent'
                ? (event.agent ?? 'shell')
                : field === 'event'
                  ? event.kind
                  : field === 'ask'
                    ? (event.ask ?? '')
                    : field === 'stalledSeconds'
                      ? String(event.stalledSeconds ?? 0)
                      : field === 'repo'
                        ? (event.repo ?? '')
                        : field === 'files'
                          ? (event.files ?? []).join(', ')
                          : field === 'sessions'
                            ? (event.sessions ?? []).join(', ')
                            : (event.reply ?? '');
        parts.push(val);
      } else {
        const src = m[1] === 'trigger' ? upstream : await lastOf(m[2]);
        if (!src) throw new JobError(409, 'missing_input', `${m[0]} has nothing to fill in yet`);
        const v = field === 'session' ? src.sessionUid : field === 'reply' ? parse<{ reply?: string }>(src.outcomeJson, {}).reply : null;
        if (!v) throw new JobError(409, 'missing_input', `${m[0]} has nothing to fill in`);
        parts.push(v);
      }
      rest = rest.slice(m.index! + m[0].length);
    }
    return parts.join('') + rest;
  }

  private async setRun(runId: string, data: Partial<RunRow>): Promise<RunRow> {
    return this.db.jobRun.update({ where: { id: runId }, data: { ...data, updatedAt: now() } });
  }

  /** Accepted, and not written down yet: run id → what to write. */
  private unwritten = new Map<string, Delivery>();

  /**
   * What a run asked for was done. Not being able to write that down doesn't make it a failure
   * (a retry would do it twice): it's written at a later pass.
   */
  private async accepted(run: RunRow, patch: Delivery): Promise<void> {
    const d = { ...patch, acceptedAt: now(), unsureAt: undefined };
    try {
      await this.setRun(run.id, { error: null, deliveryJson: JSON.stringify({ ...parse<Delivery>(run.deliveryJson, {}), ...d }) });
      this.unwritten.delete(run.id);
    } catch (err) {
      this.unwritten.set(run.id, d);
      console.warn(`job run ${run.id} went through, and couldn't be written down yet:`, (err as Error).message);
    }
  }

  private async setDelivery(run: RunRow, patch: Partial<Kept>): Promise<RunRow> {
    return this.setRun(run.id, { deliveryJson: JSON.stringify({ ...parse<Delivery>(run.deliveryJson, {}), ...patch }) });
  }

  /** Carries out a claimed run's action. Each step is recorded before the next. */
  private async execute(run: RunRow, job: JobRow, windows: WindowView[]): Promise<void> {
    const action = actionOf(job.actionJson);
    const policy = parse<Policy>(job.policyJson, {});
    const asker = decided(run) ? this.askerOf(job, putTo(run, action)) : null;
    if (asker) return this.tell(run, job, asker, windows);
    try {
      // Asked for already, and known (or said by you) not to have happened: that, not what the job says now.
      if (askedOf(run)) return await this.act(run, job, action.kind === 'decide' ? action.then : action, windows);
      if (action.kind === 'decide') {
        const body = action.body ? await this.fill(action.body, run) : '';
        const { title, then, options, freeText } = putTo(run, action)!;
        const put: Put = { title, ...(then ? { then } : {}), ...(options ? { options } : {}), ...(freeText ? { freeText } : {}), ...(action.expiresSeconds ? { expiresAt: now() + action.expiresSeconds } : {}), ...this.holds(job, run.createdAt) };
        run = await this.setRun(run.id, { state: 'waiting', outcomeJson: JSON.stringify({ ...parse(run.outcomeJson, {}), body: body.slice(0, 16_000) }), deliveryJson: JSON.stringify({ ...parse<Kept>(run.deliveryJson, {}), decide: put }) });
        await this.db.job.update({ where: { id: job.id }, data: { state: job.state === 'paused' ? 'paused' : 'waiting', updatedAt: now() } });
        this.announce(run, job, put);
        return;
      }
      if (action.kind === 'send' && (policy.ifLive || policy.skipIfBusy || policy.waitIfBusy)) {
        const target = await this.fill(action.target, run);
        const uid = await this.deps.resolveTarget(target);
        const w = uid ? windows.find((x) => x.uid === uid) : undefined;
        if (policy.ifLive && !w) {
          await this.skip(run, 'target session is not running');
          return;
        }
        // Never type an automated event wake into a session blocked on a permission/question prompt:
        // it's skipped, or (waitIfBusy) kept for when the prompt is gone.
        if (w && w.status === 'waiting' && policy.waitIfBusy) {
          if (await this.wait(run, policy, `waiting for ${w.uid} to be past its prompt`)) return;
          await this.skip(run, 'target session stayed at its prompt');
          return;
        }
        if (policy.ifLive && w && w.status === 'waiting') {
          await this.skip(run, 'target session is waiting on a prompt');
          return;
        }
        if (policy.skipIfBusy && !policy.waitIfBusy && w && (w.status === 'busy' || w.status === 'waiting' || w.queued > 0 || this.deps.queueIds(w.uid).length > 0)) {
          await this.skip(run, 'target session is busy');
          return;
        }
        // It waited: what it was to tell may have passed, or been told since by a later one.
        const passed = ofAh(job) || parse<Delivery>(run.deliveryJson, {}).waitedAt !== undefined ? await this.passed(run, job, windows) : null;
        if (passed) {
          if (!passed.forNow || !(await this.wait(run, policy, passed.why))) await this.skip(run, passed.why);
          return;
        }
        if (ofAh(job)) run = await this.withLatest(run, windows);
      }
      await this.act(run, job, action, windows);
    } catch (err) {
      if (await this.unsure(run.id, err)) return;
      if (action.kind === 'send' && (await this.hold(run, job, err))) return;
      await this.fail(run.id, (err as Error).message, !decided(run) && !(err instanceof JobError && err.code === 'missing_input'));
    }
  }

  /** Who's told your answer: the session that asked, when its question says nothing else to do with it. Never a shell: it would run it. */
  private askerOf(job: JobRow, put: Put | null): string | null {
    const uid = put && !put.then && isQuestion(put) ? jobSession(job.createdBy) : null;
    return uid && this.deps.record(uid)?.harness !== 'shell' ? uid : null;
  }

  /** What a decision says on your devices. */
  private alertOf(run: RunRow, job: JobRow, put: Put): Alert {
    const from = this.askedBy(job);
    const body = parse<{ body?: string }>(run.outcomeJson, {}).body || (put.options ?? []).join(' · ') || (from && isQuestion(put) ? '' : job.name);
    const who = from ? `${from.title ? asSession(from.title, from.uid) : 'An agent'} asks` : madeByUnknown(wordsOf(job)) ? SENDER_UNKNOWN : 'Decide';
    return { title: `${who}: ${put.title}`, body: clipped(body, 180), tag: `job-${job.id}`, url: '/#jobs' };
  }

  /** The session a decision comes from, when one made it. */
  private askedBy(job: JobRow | null): { uid: string; title: string; agent: string | null } | null {
    const uid = job?.createdBy.startsWith('session:') ? jobSession(job.createdBy) : null;
    const rec = uid ? this.deps.record(uid) : undefined;
    return uid ? { uid, title: this.deps.titleOf?.(uid) || rec?.title || '', agent: rec?.harness ?? null } : null;
  }

  /**
   * Whether your devices hear of a decision only once its session's supervisor has had its time with
   * it (heldAlerts): the session has its alerts muted. It's yours to answer either way. Written with
   * the decision itself, so a crash right after can't leave one nobody is ever told of.
   */
  private holds(job: JobRow, since: number): { held?: true } {
    const from = this.askedBy(job);
    return from && this.deps.muted?.(from.uid, since) ? { held: true } : {};
  }

  private announce(run: RunRow, job: JobRow, put: Put): void {
    if (!put.held) this.deps.alert(this.alertOf(run, job, put));
  }

  /** The decisions your devices haven't been told of yet. */
  async heldAlerts(): Promise<HeldAlert[]> {
    const out: HeldAlert[] = [];
    for (const run of await this.db.jobRun.findMany({ where: { state: 'waiting', deliveryJson: { contains: '"held":true' } }, orderBy: { createdAt: 'asc' } })) {
      const job = await this.db.job.findUnique({ where: { id: run.jobId } });
      const kept = parse<Kept>(run.deliveryJson, {});
      const from = this.askedBy(job);
      if (!job || !kept.decide?.held || !from) continue;
      const { held: _, ...put } = kept.decide;
      out.push({
        uid: from.uid,
        since: run.createdAt,
        what: 'question',
        alert: this.alertOf(run, job, put),
        // Only if it's still waiting: answered meanwhile, there's nothing to tell.
        told: async () => !!(await this.db.jobRun.updateMany({ where: { id: run.id, state: 'waiting' }, data: { deliveryJson: JSON.stringify({ ...kept, decide: put }) } })).count,
      });
    }
    return out;
  }

  /**
   * A session asks you something (`ah ask`, `ask_user`): yours to answer from the moment this
   * returns, whatever else waits. The same question still open is that one, not a second.
   */
  ask(o: Asking): Promise<{ run: RunView; existed: boolean }> {
    const asked = this.asking.then(() => this.putQuestion(o));
    this.asking = asked.catch(() => {});
    return asked;
  }

  /** One question at a time: the same one asked twice at once is one, and the limit counts them all. */
  private asking: Promise<unknown> = Promise.resolve();

  private async putQuestion(o: Asking): Promise<{ run: RunView; existed: boolean }> {
    const { action, trigger, policy } = await this.validate(
      { kind: 'decide', title: o.question, ...(o.context ? { body: o.context } : {}), ...(o.options?.length ? { options: o.options } : {}), freeText: true, ...(o.expiresSeconds ? { expiresSeconds: o.expiresSeconds } : {}) },
      { kind: 'manual' },
      { maxRuns: 1 },
    );
    const a = action as DecideAction;
    const by = jobSession(o.createdBy);
    if (by && this.deps.record(by)?.harness === 'shell') throw new JobError(409, 'not_an_agent', 'a shell has no conversation for the answer to come to: use `ah decide --free-text --wait`');
    if (by) {
      const open = await this.db.job.findMany({ where: { createdBy: o.createdBy, state: 'waiting' } });
      const runs = await this.db.jobRun.findMany({ where: { jobId: { in: open.map((j) => j.id) }, state: 'waiting' } });
      const same = runs.find((r) => {
        const put = parse<Kept>(r.deliveryJson, {}).decide;
        return put?.title === a.title && JSON.stringify(put.options ?? []) === JSON.stringify(a.options ?? []);
      });
      if (same) return { run: runView(same), existed: true };
      if (runs.length >= OPEN_MAX) throw new JobError(429, 'too_many_questions', `${runs.length} of your questions are still open: wait for answers, or withdraw some`);
    }
    const t = now();
    const base: Put = { title: a.title, ...(a.options ? { options: a.options } : {}), freeText: true, ...(a.expiresSeconds ? { expiresAt: t + a.expiresSeconds } : {}) };
    const [job, run, put] = await this.db.$transaction(async (tx) => {
      const j = await tx.job.create({ data: { id: id('jb'), name: a.title.split('\n')[0].slice(0, 120), state: 'waiting', actionJson: keep(a), triggerJson: JSON.stringify(trigger), policyJson: JSON.stringify(policy), armedAt: t, runCount: 1, createdBy: o.createdBy, createdAt: t, updatedAt: t } });
      const key = `ask:${j.id}`;
      const put: Put = { ...base, ...this.holds(j, t) };
      return [j, await tx.jobRun.create({ data: { id: id('jr'), jobId: j.id, seq: 1, state: 'waiting', idempotencyKey: key, triggeredBy: 'ask', scheduledFor: t, outcomeJson: JSON.stringify({ body: (a.body ?? '').slice(0, 16_000) }), deliveryJson: JSON.stringify({ decide: put }), createdAt: t, updatedAt: t } }), put] as const;
    });
    this.announce(run, job, put);
    const from = this.askedBy(job);
    if (from) this.deps.asked?.(from.uid, { runId: run.id, title: a.title, body: a.body ?? '', options: a.options });
    await this.refreshSummary();
    this.kick();
    return { run: runView(run), existed: false };
  }

  /** The job a run is of, for who may touch it. */
  async jobOf(runId: string): Promise<JobView> {
    return this.view(await this.job((await this.run(runId)).jobId));
  }

  /** A question taken back by whoever asked it: it isn't yours to answer any more. */
  async withdraw(runId: string, because = 'withdrawn by the session that asked'): Promise<RunView> {
    const run = await this.db.jobRun.findUnique({ where: { id: runId } });
    if (!run) throw new JobError(404, 'not_found', 'no such run');
    const outcome = { ...parse<Record<string, unknown>>(run.outcomeJson, {}), skippedBecause: because };
    const ok = await this.db.jobRun.updateMany({ where: { id: runId, state: 'waiting' }, data: { state: 'cancelled', outcomeJson: JSON.stringify(outcome), endedAt: now(), updatedAt: now() } });
    if (!ok.count) throw new JobError(409, 'not_waiting', `it is ${(await this.run(runId)).state}`);
    await this.finished(runId, 'cancelled');
    await this.refreshSummary();
    return this.run(runId);
  }

  /** Your answer, or that there's none, to the session that asked: as its host's word, never as an answer to a prompt it has up. */
  private async tell(run: RunRow, job: JobRow, asker: string, windows: WindowView[]): Promise<void> {
    // Typed into a prompt it would answer that instead: it goes in once the prompt is gone.
    if (windows.find((w) => w.uid === asker)?.status === 'waiting') return this.later(run, 'the session that asked is waiting on a prompt');
    const { decision, choice, answer, note, person } = parse<Partial<Answered>>(run.outcomeJson, {});
    const { text, from } = tellAsker(asker, run.id, putTo(run, actionOf(job.actionJson))!.title, { decision, choice, answer, note, person });
    const asked: Asked = { name: job.name, createdBy: job.createdBy, action: { kind: 'send', target: asker, text }, from };
    try {
      await this.act(await this.setRun(run.id, { deliveryJson: JSON.stringify({ ...parse<Kept>(run.deliveryJson, {}), asked }) }), job, undefined, windows);
    } catch (err) {
      if (await this.unsure(run.id, err)) return;
      if (notNow(err)) return this.later(run, (err as Error).message);
      await this.fail(run.id, (err as Error).message, false);
    }
  }

  /** What sessions were told of their questions before that was signed (server/envelope.ts recallPlain): the very words, and what they'd be now. */
  async toldPlainly(): Promise<Array<{ said: string; from: MessageFrom; body: string }>> {
    const runs = await this.db.jobRun.findMany({ where: { deliveryJson: { contains: '"text":"[ah] ' } } });
    const jobs = new Map((await this.db.job.findMany({ where: { id: { in: runs.map((r) => r.jobId) } } })).map((j) => [j.id, j]));
    return runs.flatMap((run) => {
      const job = jobs.get(run.jobId);
      const asked = askedOf(run);
      const put = job ? putTo(run, actionOf(job.actionJson)) : null;
      if (asked?.action.kind !== 'send' || asked.from || !put || !asked.action.text.startsWith('[ah] ') || !asked.action.text.includes(run.id)) return [];
      const { text: body, from } = tellAsker(asked.action.target, run.id, put.title, parse<Partial<Answered>>(run.outcomeJson, {}));
      return [{ said: asked.action.text, from, body }];
    });
  }

  /** Not now: the same run again in a few seconds, as it was before it was tried. */
  private async later(run: RunRow, why: string): Promise<void> {
    await this.db.jobRun.updateMany({ where: { id: run.id, state: 'running' }, data: { state: 'eligible', owner: null, scheduledFor: now() + TELL_AGAIN_SECONDS, deliveryJson: run.deliveryJson, error: why, updatedAt: now() } });
  }

  /**
   * A message for a session whose machine is away, and that machine wasn't asked: it waits for it
   * to be back, as one for a session that's busy waits for it. Nothing says an event twice, so
   * one that isn't told then never is. (A schedule has its next slot.)
   */
  private async hold(run: RunRow, job: JobRow, err: unknown): Promise<boolean> {
    const trigger = parse<Trigger>(job.triggerJson, { kind: 'manual' }).kind;
    if ((err as { code?: string }).code !== 'host_unavailable' || trigger === 'cron' || trigger === 'every') return false;
    if (now() - run.createdAt > (parse<Policy>(job.policyJson, {}).timeoutSeconds ?? 6 * 3600)) return false;
    // As before it was looked at (whether its session is at work, or at a prompt, is asked again),
    // and asking for what it asked: what the job says by then is for its next run.
    const asked = askedOf(await this.db.jobRun.findUniqueOrThrow({ where: { id: run.id } }));
    const deliveryJson = JSON.stringify({ ...parse<Kept>(run.deliveryJson, {}), ...(asked ? { asked } : {}) });
    const { count } = await this.db.jobRun.updateMany({ where: { id: run.id, state: 'running' }, data: { state: 'eligible', owner: null, scheduledFor: now() + HOLD_SECONDS, deliveryJson, sessionUid: run.sessionUid, error: (err as Error).message, updatedAt: now() } });
    return count > 0;
  }

  /**
   * Whether a failed ask may have been done after all: another machine was asked, and its answer
   * never came (or the message is in the session's queue, and the queue isn't saved: server/queued.ts). Then the run hasn't failed and isn't tried again as a new one, which would start or
   * say it twice. It's asked again as itself (askAgain), until that machine says what became of it.
   */
  private async unsure(runId: string, err: unknown): Promise<boolean> {
    const run = await this.db.jobRun.findUniqueOrThrow({ where: { id: runId } });
    const d = parse<Delivery>(run.deliveryJson, {});
    const code = (err as { code?: string }).code;
    // Not asked this time: still unsure if it was before, or if its session was started and only its
    // message wasn't sent (one that was never started is forgotten: no record of it is left).
    const started = askedOf(run)?.action.kind === 'launch' && !!run.sessionUid && !!this.deps.away?.(run.sessionUid);
    const before = d.unsureAt !== undefined || started;
    // Only an answer ends it. This ah failing to ask, or to read its own database, isn't one.
    // One that may have the message already goes on being asked when it only failed, also one that this very try started: else another gets it too.
    const over = started || parse<Kept>(run.deliveryJson, {}).message ? refused(err) : answered(err);
    const open = code === 'launch_uncertain' || code === 'host_lost' || (before && !over);
    if (!open) return false;
    await this.setDelivery(run, { unsureAt: now() });
    await this.setRun(runId, { error: (err as Error).message });
    this.kick();
    return true;
  }

  /** A run whose end another machine hasn't said: asked under the same name, which does it once at most. */
  private async askAgain(run: RunRow, job: JobRow): Promise<void> {
    if (job.state === 'cancelled') {
      await this.db.jobRun.updateMany({ where: { id: run.id, state: 'running' }, data: { state: 'cancelled', endedAt: now(), updatedAt: now() } });
      return;
    }
    const timeout = parse<Policy>(job.policyJson, {}).timeoutSeconds ?? 6 * 3600;
    if (run.startedAt && now() - run.startedAt > timeout) {
      await this.setRun(run.id, { state: 'uncertain', owner: null, error: `${run.error ?? 'the other machine stopped answering'} (it still hasn't said; check it, then send again or leave it)` });
      return;
    }
    try {
      await this.act(run, job, undefined);
    } catch (err) {
      if (await this.unsure(run.id, err)) return;
      // An answer its session can't take now (it has a prompt up by this time) waits, as when it was first told (tell).
      if (notNow(err) && decided(run) && this.askerOf(job, putTo(run, actionOf(job.actionJson)))) return this.later(run, (err as Error).message);
      await this.fail(run.id, (err as Error).message, !decided(run) && !(err instanceof JobError && err.code === 'missing_input'));
    }
  }

  /**
   * A send whose session is at a prompt goes back in line, to be looked at again shortly: false
   * once it has waited as long as a run may (`timeoutSeconds`, 6 h).
   */
  private async wait(run: RunRow, policy: Policy, why: string): Promise<boolean> {
    if (now() - run.createdAt > (policy.timeoutSeconds ?? 6 * 3600)) return false;
    const d = parse<Delivery>(run.deliveryJson, {});
    const { count } = await this.db.jobRun.updateMany({
      where: { id: run.id, state: 'running' },
      data: { state: 'eligible', owner: null, scheduledFor: now() + WAIT_SECONDS, deliveryJson: JSON.stringify({ ...d, waitedAt: d.waitedAt ?? now() }), error: why, updatedAt: now() },
    });
    return count > 0;
  }

  /**
   * Why an event that waited isn't news any more, or null while it is: the session it's about is
   * past the prompt it was at (or at another), is at work again after finishing (its next finish
   * is told), or a later run tells of the same session. `forNow`: it may be news again, so a watch
   * of ah's own waits: a session woken by its own background task says nothing new at the end of
   * that, and what it had finished then still stands.
   */
  private async passed(run: RunRow, job: JobRow, windows: WindowView[]): Promise<{ why: string; forNow?: boolean } | null> {
    const event = eventIn(run);
    if (!event) return null;
    if (await this.laterOf(run)) return { why: TOLD_LATER };
    const about = windows.find((x) => x.uid === event.uid);
    if (!about && ofAh(job) && this.deps.away?.(event.uid)) return { why: 'its machine hasn’t said yet how the session is', forNow: true };
    if (event.kind === 'waiting') {
      if (!about || about.status !== 'waiting' || (event.askId && about.askId && about.askId !== event.askId)) return { why: 'the prompt it told of is gone' };
      return null;
    }
    if (about && (about.status === 'busy' || about.status === 'waiting')) return { why: 'the session it told of is at work again', forNow: ofAh(job) };
    return null;
  }

  private laterOf(run: RunRow): Promise<RunRow | null> {
    return this.db.jobRun.findFirst({ where: { jobId: run.jobId, triggeredBy: run.triggeredBy, seq: { gt: run.seq }, state: { in: ['eligible', 'running', 'succeeded'] } }, orderBy: { seq: 'desc' } });
  }

  /** What the session a finish is about has said last, when that's more than the event has: its words may be read a little late. */
  private saidSince(event: SessionEventOutcome, windows: WindowView[]): { text: string; at: number } | null {
    const w = event.kind === 'idle' ? windows.find((x) => x.uid === event.uid) : undefined;
    if (!w?.reply || w.reply.role !== 'assistant' || (w.status !== 'idle' && w.status !== 'attention')) return null;
    const text = w.reply.text.slice(0, 4000);
    return text !== event.reply ? { text, at: w.reply.at } : null;
  }

  private async withLatest(run: RunRow, windows: WindowView[]): Promise<RunRow> {
    const event = eventIn(run);
    const said = event && this.saidSince(event, windows);
    return said ? this.setRun(run.id, { outcomeJson: JSON.stringify({ ...parse(run.outcomeJson, {}), event: { ...event, reply: said.text } }) }) : run;
  }

  /**
   * What ah's own watches have to tell, before any of it is started: the newest of each session and
   * kind is all there is to tell, whatever number wait (a Chief at work for hours, a backlog found at
   * start), and one in the Chief's queue is taken back once it's no longer so. The queue itself puts a
   * newer one in the older one's turn (server/queue.ts) and says so to nobody: the older run ends here.
   */
  private async tidy(windows: WindowView[]): Promise<void> {
    const open = await this.db.jobRun.findMany({ where: { state: { in: ['eligible', 'running'] }, triggeredBy: { startsWith: 'session:' } }, orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }] });
    const jobs = open.length ? new Map((await this.db.job.findMany({ where: { id: { in: [...new Set(open.map((r) => r.jobId))] }, createdBy: { startsWith: 'system:' } } })).map((j) => [j.id, j])) : new Map<string, JobRow>();
    const mine = open.flatMap((run) => {
      const job = jobs.get(run.jobId);
      const event = eventIn(run);
      return job && event ? [{ run, job, event, key: `${job.createdBy} ${event.kind} ${event.uid}` }] : [];
    });
    const newest = new Map(mine.map((m) => [m.key, m.run]));
    for (const { run, job, event, key } of mine) {
      if (this.executing.has(run.id)) continue;
      const over = newest.get(key)!.id !== run.id ? newest.get(key)! : null;
      if (run.state === 'eligible') {
        if (over) await this.skip(run, TOLD_LATER);
        continue;
      }
      const d = parse<Delivery>(run.deliveryJson, {});
      const uid = run.sessionUid;
      if (!uid || !d.acceptedAt || d.observedAt) continue;
      if (!this.deps.queueIds(uid).includes(messageOf(run))) {
        const later = over ?? (await this.laterOf(run));
        if (later && later.state !== 'eligible' && now() - d.acceptedAt >= REPLACED_SECONDS) await this.skip(run, TOLD_LATER);
        continue;
      }
      // Still in the queue. One newer that isn't sent yet takes its turn there once it is.
      if (over) continue;
      const passed = await this.passed(run, job, windows);
      if (!passed) {
        this.overSince.delete(run.id);
        const said = job.state === 'scheduled' ? this.saidSince(event, windows) : null;
        if (said) await this.fireOnce(job, `session:${job.id}:${event.uid}:said:${said.at}:${said.text.length}`, run.triggeredBy, { event: { ...event, reply: said.text } });
        continue;
      }
      const since = this.overSince.get(run.id) ?? now();
      this.overSince.set(run.id, since);
      if (now() - since < OVER_SECONDS || !this.deps.unqueue?.(uid, messageOf(run))) continue;
      this.overSince.delete(run.id);
      // Not told after all: the same words later aren't a repeat.
      this.toldIdle.delete(`${uid}\0${event.uid}`);
      if (!passed.forNow) await this.skip(run, passed.why);
      else await this.db.jobRun.updateMany({ where: { id: run.id, state: 'running' }, data: { state: 'eligible', owner: null, sessionUid: null, scheduledFor: now() + WAIT_SECONDS, deliveryJson: JSON.stringify({ waitedAt: d.waitedAt ?? now() }), error: passed.why, updatedAt: now() } });
    }
    for (const id of this.overSince.keys()) if (!open.some((r) => r.id === id)) this.overSince.delete(id);
  }

  private async skip(run: RunRow, reason: string): Promise<void> {
    const ok = await this.db.jobRun.updateMany({
      where: { id: run.id, state: { in: ['running', 'eligible'] } },
      data: { state: 'skipped', endedAt: now(), outcomeJson: JSON.stringify({ ...parse(run.outcomeJson, {}), skippedBecause: reason }), updatedAt: now() },
    });
    if (ok.count) await this.finished(run.id, 'skipped');
  }

  /** A job's action as this run asks for it: the words filled in, who it goes to found. */
  private async resolve(run: RunRow, job: JobRow, action: LaunchAction | SendAction): Promise<Asked> {
    const by = { name: job.name, createdBy: job.createdBy, ...(job.wordsBy ? { wordsBy: job.wordsBy } : {}) };
    if (action.kind === 'launch') {
      const prompt = await this.fill(action.prompt, run);
      return { ...by, name: action.name || job.name, action: { ...action, prompt }, ...(parse<Policy>(job.policyJson, {}).autoRecover ? { autoRecover: true } : {}) };
    }
    const target = await this.fill(action.target, run);
    const text = await this.fill(action.text, run);
    const uid = await this.deps.resolveTarget(target);
    if (!uid) throw new JobError(404, 'unknown_target', `no session ${target}`);
    // Who it's about, when the run can still say (a retry may not carry its trigger): without
    // it the message still goes, as the host's plain text.
    const about = action.about && (job.createdBy.startsWith('system:') || job.createdBy === `session:${uid}`) ? await this.fill(action.about, run).then((ref) => this.deps.resolveTarget(ref)).catch(() => null) : null;
    const event = about && action.event ? await this.fill(action.event, run).catch(() => null) : null;
    const from: Sender | null = about ? { kind: 'event', session: about, ...(event ? { event } : {}) } : this.ownWords(run, job, uid);
    return { ...by, action: { kind: 'send', target: uid, text }, ...(from ? { from } : {}) };
  }

  /** What a session (or a Chief's own watch) set to be said to itself comes from ah, on time or after your decision: you didn't type it. */
  private ownWords(run: RunRow, job: JobRow, target: string): Sender | null {
    if (jobSession(job.createdBy) !== target || jobSession(wordsOf(job)) !== target) return null;
    const put = decided(run) ? putTo(run, actionOf(job.actionJson)) : null;
    return ahSays(target, put ? { kind: 'event', event: parse<Partial<Answered>>(run.outcomeJson, {}).person ? 'decided' : 'answered', question: put.title, run: run.id } : { kind: 'event', event: 'scheduled' });
  }

  /** Asks for what the run is to do: `action`, or what it already asked for, when it did. */
  private async act(run: RunRow, job: JobRow, action: LaunchAction | SendAction | undefined, windows: WindowView[] = []): Promise<void> {
    const before = parse<Kept>(run.deliveryJson, {});
    if (!before.asked && !action) throw new JobError(409, 'missing_input', 'the job no longer says what to do');
    const asked = before.asked ?? (await this.resolve(run, job, action!));
    const older = await this.unseenBefore(run);
    // Once it has begun, what it asked for is settled: an answer that never came is asked for again as it was.
    let same = older && before.dispatchingAt === undefined ? await this.sameAgain(older, asked, windows) : null;
    if (older && same === 'elsewhere') same = (await this.takenOut(older)) ? null : 'went';
    if (older && same === 'went') return this.follow(run, older, asked);
    if (asked.action.kind === 'launch') {
      const a = asked.action;
      const by = saysOf(asked.wordsBy || asked.createdBy);
      if (older && same) run = await this.setRun(run.id, { sessionUid: older.uid, startedAt: run.startedAt ?? now(), deliveryJson: JSON.stringify({ ...before, asked, dispatchingAt: now(), message: older.id, mark: older.mark }) });
      // Asked to start again, this ah would open a second window for the session it had opened: that one is asked for the prompt.
      const begun = before.unsureAt !== undefined && !!run.sessionUid && !this.deps.away?.(run.sessionUid) && !!this.deps.record(run.sessionUid);
      const took = same || before.message || begun ? run.sessionUid : null;
      if (took) {
        // Its session is there and may have the prompt already: asked under the prompt's own id, it's there once.
        const out = await this.deps.send(took, a.prompt, messageOf(run), null, by).catch((err: unknown) => {
          if (!refused(err)) throw err;
          return null;
        });
        if (out) return this.accepted(run, { outcome: out.outcome, ...(out.outcome === 'delivered' ? { typedAt: now() } : { queuedAt: now() }) });
        // It won't take it. Another session is told it once it's known that this one never had it.
        const left: Unseen = { uid: took, id: messageOf(run), mark: parse<Kept>(run.deliveryJson, {}).mark ?? 0, asked, typed: false, want: needle(a.prompt) };
        if (!(await this.takenOut(left))) return this.follow(run, left, asked);
      }
      // The uid first: a restart finds out whether the launch happened by looking for it. One that won't take the prompt is no session for this.
      const uid = (took ? null : run.sessionUid) ?? this.deps.freshUid();
      run = await this.setRun(run.id, { sessionUid: uid, startedAt: run.startedAt ?? now(), deliveryJson: JSON.stringify({ ...before, asked, dispatchingAt: now(), mark: 0, ...(took ? { message: undefined, unsureAt: undefined } : {}) }) });
      await this.deps.launch({ preset: a.preset, cwd: a.cwd, name: asked.name, uid, prompt: a.prompt, id: run.id, model: a.model, effort: a.effort, mode: a.mode, worktree: a.worktree, hostId: a.hostId, createdBy: asked.createdBy, by, meta: { 'ah.job': { jobId: job.id, runId: run.id }, ...(asked.autoRecover ? { 'ah.recovery.auto': true } : {}) } });
      // Nobody was there to answer for the project's setup: it started without, and the run says why.
      const without = (this.deps.record(uid)?.meta?.['ah.setup'] as { without?: string } | undefined)?.without;
      if (without) run = await this.setRun(run.id, { outcomeJson: JSON.stringify({ ...parse(run.outcomeJson, {}), withoutSetup: without }) });
      await this.accepted(run, { launchedAt: now(), queuedAt: now(), outcome: 'queued' });
      if (older) await this.takeOut(older);
    } else {
      const { target: uid, text } = asked.action;
      const from = asked.from;
      const again = before.unsureAt !== undefined;
      // Asked again: what it looks for may have come since it was first asked.
      const mark = again ? (before.mark ?? 0) : older && same ? older.mark : ((await this.deps.readTranscript(uid, Number.MAX_SAFE_INTEGER).catch(() => null))?.size ?? 0);
      run = await this.setRun(run.id, { sessionUid: uid, startedAt: run.startedAt ?? now(), deliveryJson: JSON.stringify({ ...before, asked, dispatchingAt: now(), mark, text: from?.run ?? needle(text), ...(older && same ? { message: older.id } : {}) }) });
      const jobActor = jobSession(asked.createdBy);
      // The same "finished" as the last one told about that session, and nothing said there since
      // (an agent pausing for its own subagents, a wake ah can't tell from a turn): not told again.
      const told = from?.kind === 'event' && from.event === 'idle' ? `${uid}\0${from.session}` : null;
      const said = told ? saidOf(windows.find((w) => w.uid === from!.session)) : null;
      const last = told ? this.toldIdle.get(told) : undefined;
      if (!again && last && last.text === text && last.said === said && (said !== null || now() - last.at < REPEAT_UNREAD_SECONDS)) {
        await this.skip(run, 'the same event was told just before, with nothing said since');
        return;
      }
      const out = await this.deps.send(uid, text, messageOf(run), jobActor, from ?? saysOf(asked.wordsBy || asked.createdBy));
      if (told) {
        if (this.toldIdle.size > 1000) this.toldIdle.clear();
        this.toldIdle.set(told, { text, said, at: now() });
      }
      await this.accepted(run, { outcome: out.outcome, ...(out.outcome === 'delivered' ? { typedAt: now() } : { queuedAt: now() }) });
      if (older && !same) await this.takeOut(older);
    }
  }

  /** Follows a message that went in, or may have, and doesn't ask for it: it's never said a second time. */
  private async follow(run: RunRow, older: Unseen, asked: Asked): Promise<void> {
    const act = asked.action;
    const uid = act.kind === 'send' && this.sameSession(act.target, older) ? act.target : older.uid;
    const text = act.kind === 'send' ? { text: asked.from?.run ?? needle(act.text) } : {};
    run = await this.setRun(run.id, { sessionUid: uid, startedAt: run.startedAt ?? now(), deliveryJson: JSON.stringify({ ...parse<Kept>(run.deliveryJson, {}), asked, dispatchingAt: now(), message: older.id, mark: older.mark, ...text }) });
    await this.accepted(run, { outcome: 'delivered', typedAt: now() });
  }

  /** What a try asked for before, once something else is asked in its place: out of the queue it still waits in. */
  private async takeOut(older: Unseen): Promise<void> {
    if (this.deps.unqueue?.(older.uid, older.id) || !this.deps.away?.(older.uid)) return;
    await this.deps.unqueueThere?.(older.uid, older.id).catch((err) => console.warn(`taking a job's earlier message back from ${older.uid}'s queue:`, (err as Error).message));
  }

  /** The message of the try before this one, when that ended without seeing it arrive. */
  private async unseenBefore(run: RunRow): Promise<Unseen | null> {
    // One you asked to have sent again (`resend:`) you've looked at: it's sent.
    const id = /^retry:(.+)$/.exec(run.idempotencyKey)?.[1];
    const older = id ? await this.db.jobRun.findUnique({ where: { id } }) : null;
    if (!older?.sessionUid) return null;
    const d = parse<Kept>(older.deliveryJson, {});
    // A retry that started nothing (its machine was away) isn't the last word: what the one before it left still waits.
    if (!d.acceptedAt && !d.message && /^retry:/.test(older.idempotencyKey) && !this.deps.record(older.sessionUid)) return this.unseenBefore(older);
    // One that couldn't ask passes on the message it was asking for.
    if (!(d.acceptedAt ?? (d.message ? d.dispatchingAt : undefined)) || d.observedAt || !d.asked) return null;
    return { uid: older.sessionUid, id: messageOf(older), mark: d.mark ?? 0, asked: d.asked, typed: typedIn(d), want: await this.textOf(older, await this.job(older.jobId)) };
  }

  /**
   * Where the message of the try before this one is, when this one asks for the very same:
   * - `waits`: in its session's queue, and never went in. It's asked for under its id, which a queue holds and types
   *   once, after a restart and on another machine too;
   * - `went`: it has arrived since, or may have: it's followed, and never said again;
   * - `elsewhere`: it never went in, and is for another session now (a launch starts a new one, once that one has no
   *   agent to take it): out of that queue first.
   * Null: something else is asked for by now, or that message is nowhere any more.
   */
  private async sameAgain(older: Unseen, asked: Asked, windows: WindowView[]): Promise<'waits' | 'went' | 'elsewhere' | null> {
    const now = asked.action;
    const was = older.asked.action;
    if (now.kind === 'launch' ? was.kind !== 'launch' || JSON.stringify(now) !== JSON.stringify(was) : was.kind !== 'send' || now.text !== was.text) return null;
    const t = await this.lookFor(older);
    if (t && (t.own === undefined ? !!older.want && t.user.some((u) => u.includes(older.want!)) : t.own)) return 'went';
    // A launch's session with no agent in it (it ended, it never came up) won't take its prompt: a new one starts.
    const w = windows.find((x) => x.uid === older.uid);
    const ended = ['ended', 'unavailable'].includes(this.deps.record(older.uid)?.lifecycle ?? 'ended');
    const here = now.kind === 'send' ? this.sameSession(now.target, older) : w ? !!w.agent : !!this.deps.away?.(older.uid) && !ended;
    const went = this.wentOf(older.uid, older.id, t);
    // An older ah there, or one that doesn't answer, can't say: the same id is typed once there, and a new session would be told it anew.
    if (!went) return here && !older.typed ? 'waits' : 'went';
    if (went === 'none') return null;
    return went === 'waits' ? (here ? 'waits' : 'elsewhere') : 'went';
  }

  /** Whether `target` is the session that message went to: itself, or what it goes on as here. */
  private sameSession(target: string, older: Unseen): boolean {
    return target === older.uid || (!this.deps.away?.(target) && this.deps.went(target, older.id) !== 'none');
  }

  private lookFor(older: Unseen): ReturnType<SchedulerDeps['readTranscript']> {
    return this.deps.readTranscript(older.uid, older.mark, { id: older.id, want: older.want }).catch(() => null);
  }

  /** How far a message got: by this machine's own word, or by what its session's said in `t`. Undefined: that one is too old to say, or didn't answer. */
  private wentOf(uid: string, id: string, t: { went?: Went } | null): Went | undefined {
    return this.deps.away?.(uid) ? t?.went : this.deps.went(uid, id);
  }

  /** Takes a message that never went in out of the queue it waits in, so that another session can be told it. False when that can't be said: it may be typed in by now. */
  private async takenOut(older: Unseen): Promise<boolean> {
    const went = async () => this.wentOf(older.uid, older.id, await this.lookFor(older));
    if ((await went()) === 'waits') await this.takeOut(older);
    return (await went()) === 'none';
  }

  /** Whether message `id` is no turn yet, as far as this machine can tell. */
  private waits(uid: string, id: string): boolean {
    return this.deps.waits ? this.deps.waits(uid, id) : this.deps.queueIds(uid).includes(id);
  }

  /**
   * Whether a run has asked something of this session and doesn't know yet that it was done. Its
   * machine remembers what it was asked; another one it moved to would do it again.
   */
  async unanswered(uid: string): Promise<boolean> {
    const runs = await this.db.jobRun.findMany({ where: { sessionUid: uid, state: 'running' } });
    return runs.map((r) => parse<Delivery>(r.deliveryJson, {})).some((d) => !!d.dispatchingAt && !d.acceptedAt);
  }

  /** A run's message: what it typed, for finding it in the transcript. */
  private async textOf(run: RunRow, job: JobRow): Promise<string | null> {
    const a = actionOf(job.actionJson);
    const d = parse<Kept>(run.deliveryJson, {});
    if (d.text) return d.text;
    if (d.asked) return needle(d.asked.action.kind === 'launch' ? d.asked.action.prompt : d.asked.action.text);
    const act = a.kind === 'decide' ? putTo(run, a)?.then : a;
    if (!act) return null;
    try {
      return needle(await this.fill(act.kind === 'launch' ? act.prompt : act.text, run));
    } catch {
      return null;
    }
  }

  /** Watches a dispatched run: arrived, answered, finished, or the session went away. */
  private async observe(run: RunRow, job: JobRow, windows: WindowView[]): Promise<void> {
    const uid = run.sessionUid;
    if (!uid) return;
    const policy = parse<Policy>(job.policyJson, {});
    const d = parse<Kept>(run.deliveryJson, {});
    if (!d.acceptedAt) return;
    // An answer is told once it's typed or queued: what the session makes of it isn't this run's.
    if (this.askerOf(job, putTo(run, actionOf(job.actionJson)))) return this.succeed(run, {});
    const w = windows.find((x) => x.uid === uid);
    const rec = this.deps.record(uid);
    const noTranscript = this.deps.hasTranscript ? !this.deps.hasTranscript(uid) : false;
    const waits = this.waits(uid, messageOf(run));
    let silent = false;
    const t = noTranscript || waits ? null : await this.deps.readTranscript(uid, d.mark ?? 0, { id: messageOf(run), want: await this.textOf(run, job), ...(d.own?.at === undefined ? {} : { at: d.own.at }), ...(d.own?.gone && now() - d.own.gone.at >= GONE_SECONDS ? { gone: d.own.gone.size } : {}), ...(d.outcome === 'typed' ? { words: true } : {}) }).catch(() => ((silent = true), null));
    const went = this.wentOf(uid, messageOf(run), t);
    // Which messages wait on a machine with an older ah isn't known here, only how many.
    const waitsThere = t?.went ? t.went === 'waits' : !!w?.host && w.queued > 0 && (noTranscript || d.outcome !== 'delivered');
    // Only its own place says which answer is its own: neither the time of one, nor that the session is at rest.
    let own = t?.own ?? null;
    if (t && t.own === undefined) [run, own] = await this.fromOlder(run, job, t, waitsThere);
    const stillQueued = waits || (!own && waitsThere);
    const observed = !!own || !!d.observedAt || (noTranscript && !stillQueued);
    if (observed && !d.observedAt) run = await this.setDelivery(run, { observedAt: now() });
    const settled = w && w.status !== 'busy' && w.status !== 'waiting' && !stillQueued;
    const gone = noTranscript ? !!w && !stillQueued && !!this.deps.agentGone?.(w) : !!t?.gone;
    let kept = d.own;
    if (noTranscript || (typeof own?.at === 'number' && t?.own)) {
      const size = t?.size ?? 0;
      const rest = own?.turn === 'did' && settled && !gone ? (d.own?.rest?.size === size ? d.own.rest : { size, at: now() }) : undefined;
      const left = this.goneSince(d.own?.gone, own, gone, size);
      kept = noTranscript && !left ? undefined : { ...(own ? { at: own.at! } : {}), ...(rest ? { rest } : {}), ...(left ? { gone: left } : {}) };
      if (JSON.stringify(kept) !== JSON.stringify(d.own)) run = await this.setDelivery(run, { own: kept });
    }
    const since = (x: Since | undefined) => !!x && now() - x.at >= REST_SECONDS;
    const left = since(kept?.gone) && !goesOnSoon(w);
    const end = own ? comesTo(own, { settled: !!settled, quiet: since(kept?.rest), gone, left }) : null;
    if (observed && (policy.until === 'delivered' || end === 'done' || (settled && noTranscript && !gone && (w.status === 'attention' || now() - (d.typedAt ?? d.acceptedAt) >= 3)))) {
      return this.succeed(run, answerOf(own));
    }
    if (end && end !== 'done') return this.doubt(run, job, end.why);
    if (noTranscript && gone && left) return this.doubt(run, job, 'its agent went away before it was seen to be done');
    // The session went on in another conversation, and it's in neither: a new one's file may only be found late.
    const lost = !observed && went === 'moved';
    if (lost !== (d.lostAt !== undefined)) run = await this.setDelivery(run, { lostAt: lost ? now() : undefined });
    if (lost && d.lostAt && now() - d.lostAt >= LOST_SECONDS) return this.doubt(run, job, 'its message was sent, and its conversation went on in another file before it was seen there');
    if (d.typedAt === undefined && (went === 'sent' || went === 'moved')) run = await this.setDelivery(run, { typedAt: now() });
    // Said again by itself only when it's known not to have gone in. Not known of another machine (its ah is older, or it
    // doesn't answer): asked for there under its id, which is typed once, and never of another session (`sameAgain`).
    const never = went ? went === 'waits' : !typedIn(d);
    // Out of the queue, never typed: taken out by hand, say.
    const dropped = went === 'none' && !typedIn(d);
    const timeout = policy.timeoutSeconds ?? 6 * 3600;
    // From when the agent took it, or it was typed in: a message that waited long isn't given up while it's worked on.
    const { observedAt, typedAt } = parse<Delivery>(run.deliveryJson, {});
    const from = observedAt ?? typedAt ?? run.startedAt;
    if (from && now() - from > timeout) {
      const n = Math.round(timeout / 60);
      const minutes = timeout < 60 ? `${timeout} seconds` : `${n} minute${n === 1 ? '' : 's'}`;
      // Its agent has it: said again it might be done twice.
      if (observed) return this.doubt(run, job, `it didn't finish within ${minutes}`);
      if (dropped) return this.fail(run.id, 'its message isn’t in the session’s queue any more, and never went in', true);
      if (!never) return this.doubt(run, job, `its message was sent, and wasn’t seen in the conversation within ${minutes}`);
      // It stays in the queue and goes in once: the next try asks for that very one.
      return this.fail(run.id, !went && !waits ? `its message wasn’t seen to go in within ${minutes}: it may still wait in the session’s queue there` : `its message waited ${minutes} in the session’s queue: it goes in when its turn comes`, true);
    }
    // What another machine hasn't said yet is awaited.
    if (!silent && !w && rec && (rec.lifecycle === 'ended' || rec.lifecycle === 'unavailable')) {
      const last = own ? comesTo(own, { settled: true, quiet: false, gone: false, left: false }) : null;
      if (last === 'done') return this.succeed(run, answerOf(own));
      if (last || observed) return this.doubt(run, job, last?.why ?? 'the session ended before its turn finished');
      if (!never && !dropped) return this.doubt(run, job, 'its message was sent, and the session ended before it was seen in the conversation');
      return this.fail(run.id, 'the session ended before it took the message', true);
    }
  }

  /** Since when, and at what length of the conversation, its agent is gone in the middle of the turn, while that hasn't gone on since. */
  private goneSince(was: Since | undefined, own: Own | null, gone: boolean, size: number): Since | undefined {
    if (own && (own.over || own.turn === 'ended' || own.turn === 'stopped')) return undefined;
    // Back, or gone a second time: another crash is another time.
    if (!gone) return own?.turn === 'broken' && was && now() - was.at >= GONE_SECONDS ? was : undefined;
    return was && (was.size === size || own?.turn === 'broken') ? was : { size, at: now() };
  }

  /**
   * The same from an older ah on another machine, which says what came after a byte and not in which order. What
   * comes after the words were first seen there stands after them, and is their answer while no other message came.
   */
  private async fromOlder(run: RunRow, job: JobRow, t: AfterMark, waitsThere: boolean): Promise<[RunRow, Own | null]> {
    const { own, observedAt = now() } = parse<Kept>(run.deliveryJson, {});
    if (own?.from === undefined) {
      const want = await this.textOf(run, job);
      if (waitsThere || !want || !t.user.some((u) => u.includes(want))) return [run, null];
      return [await this.setDelivery(run, { own: { from: t.size, ...(t.replies.length ? { early: true } : {}) } }), { at: t.size, turn: 'taken' }];
    }
    const since = await this.deps.readTranscript(run.sessionUid!, own.from).catch(() => null);
    const reply = since?.replies.at(-1);
    if (!since || (!reply && !(own.early && now() - observedAt > UNTOLD_SECONDS))) return [run, { at: own.from, turn: 'taken' }];
    return [run, reply && !since.user.length ? { at: own.from, turn: 'said', reply } : { at: null, turn: 'taken' }];
  }

  /** What came of it can't be told: yours to say. Never done on a guess, nor said again. */
  private async doubt(run: RunRow, job: JobRow, why: string): Promise<void> {
    const error = `${why} (check the session, then send again or leave it)`;
    const { count } = await this.db.jobRun.updateMany({ where: { id: run.id, state: 'running' }, data: { state: 'uncertain', owner: null, error, updatedAt: now() } });
    if (count) this.tellOf(job, 'not sure', error);
    this.deps.changed();
  }

  private async succeed(run: RunRow, outcome: Record<string, unknown>): Promise<void> {
    const ok = await this.db.jobRun.updateMany({ where: { id: run.id, state: { in: ['running', 'waiting'] } }, data: { state: 'succeeded', endedAt: now(), outcomeJson: JSON.stringify({ ...parse(run.outcomeJson, {}), ...outcome }), deliveryJson: JSON.stringify({ ...parse<Delivery>(run.deliveryJson, {}), finishedAt: now() }), updatedAt: now() } });
    if (ok.count) await this.finished(run.id, 'succeeded');
  }

  private async fail(runId: string, error: string, retryable: boolean): Promise<void> {
    const ok = await this.db.jobRun.updateMany({ where: { id: runId, state: { in: ['running', 'eligible'] } }, data: { state: 'failed', error, endedAt: now(), updatedAt: now() } });
    if (!ok.count) return;
    const run = await this.db.jobRun.findUniqueOrThrow({ where: { id: runId } });
    const job = await this.db.job.findUniqueOrThrow({ where: { id: run.jobId } });
    const policy = parse<Policy>(job.policyJson, {});
    if (retryable && run.attempt <= (policy.retries ?? 0) && job.state !== 'cancelled' && job.state !== 'paused') {
      // Backoff doubles per attempt, with ±20% jitter so retries don't line up.
      const base = (policy.backoffSeconds ?? 60) * 2 ** (run.attempt - 1);
      const delay = Math.round(base * (0.8 + Math.random() * 0.4));
      await this.createRun(job, `retry:${run.id}`, `retry:${run.id}`, now() + delay, { attempt: run.attempt + 1 });
      return;
    }
    await this.finished(runId, 'failed');
  }

  /** A run reached an end: the job's next state, dependents, notifications. */
  private async finished(runId: string, how: 'succeeded' | 'failed' | 'cancelled' | 'skipped'): Promise<void> {
    const run = await this.db.jobRun.findUniqueOrThrow({ where: { id: runId } });
    const job = await this.db.job.findUniqueOrThrow({ where: { id: run.jobId } });
    const trigger = parse<Trigger>(job.triggerJson, { kind: 'manual' });
    const policy = parse<Policy>(job.policyJson, {});
    const more =
      ((trigger.kind === 'cron' || trigger.kind === 'every') && job.nextRunAt !== null) ||
      trigger.kind === 'after' ||
      trigger.kind === 'manual' ||
      ((trigger.kind === 'session' || trigger.kind === 'overlap') && !!trigger.repeat);
    const spent = policy.maxRuns !== undefined && job.runCount >= policy.maxRuns;
    let state = job.state;
    if (state === 'waiting') state = 'scheduled';
    if (!['paused', 'cancelled'].includes(state)) state = how === 'failed' && !more ? 'failed' : more && !spent ? 'scheduled' : 'done';
    await this.db.job.update({ where: { id: job.id }, data: { state, ...(spent ? { nextRunAt: null } : {}), updatedAt: now() } });
    if (how !== 'skipped') await this.cascade(run, how);
    if (how !== 'skipped' && (policy.notify || how === 'failed')) {
      const out = parse<{ reply?: string; shared?: true }>(run.outcomeJson, {});
      this.tellOf(job, how === 'succeeded' ? 'done' : how, how === 'failed' ? (run.error ?? '') : `${out.shared ? 'Answered together with another message: ' : ''}${out.reply ?? ''}`);
    }
    this.deps.changed();
  }

  /** Your devices hear how a run of it ended. */
  private tellOf(job: JobRow, ended: string, words: string): void {
    // The name is its maker's words: a session's, or nobody's ah can name, says whose job it is first.
    const maker = this.askedBy(job);
    const whose = maker ? (maker.title ? asSession(maker.title, maker.uid) : 'An agent') : madeByUnknown(wordsOf(job)) ? SENDER_UNKNOWN : null;
    const said = clipped(words, 180);
    this.deps.alert({ title: whose ? `${whose}: job ${ended}` : `${job.name}: ${ended}`, body: whose ? [job.name, said].filter(Boolean).join(' · ') : said || job.name, tag: `job-${job.id}`, url: '/#jobs' });
  }

  /** Jobs waiting on this one: one run each per upstream run (unique key), or a skipped run saying why. */
  private async cascade(run: RunRow, how: string): Promise<void> {
    const dependents = (await this.db.job.findMany({ where: { state: { in: ['scheduled', 'waiting'] } } })).filter((j) => {
      const t = parse<Trigger>(j.triggerJson, { kind: 'manual' });
      return t.kind === 'after' && t.job === run.jobId;
    });
    for (const dep of dependents) {
      const t = parse<Trigger>(dep.triggerJson, { kind: 'manual' }) as Extract<Trigger, { kind: 'after' }>;
      const fire = t.on === 'any' || (t.on === 'success' && how === 'succeeded') || (t.on === 'failure' && how === 'failed');
      if (fire) await this.createRun(dep, `after:${run.id}:${dep.id}`, `after:${run.id}`, now());
      else await this.createRun(dep, `after:${run.id}:${dep.id}`, `after:${run.id}`, now(), { state: 'skipped', outcome: { skippedBecause: `the job it waits for ${how === 'cancelled' ? 'was cancelled' : how}` } });
    }
  }

  /** Your answer to a decision run, once: go ahead or an answer (and run its follow-up), or stop. */
  /** `person`: one signed in decides it. Without, it isn't said to be yours. */
  async decide(runId: string, said: AnswerInput, person = false): Promise<RunView> {
    try {
      return await this.settleDecision(runId, said, person);
    } finally {
      // Off every screen with the next pass, not the one after it.
      await this.refreshSummary();
    }
  }

  private async settleDecision(runId: string, said: AnswerInput, person: boolean): Promise<RunView> {
    const run = await this.db.jobRun.findUnique({ where: { id: runId } });
    if (!run) throw new JobError(404, 'not_found', 'no such run');
    if (run.state !== 'waiting') throw new JobError(409, 'not_waiting', `it is ${run.state}`);
    const job = await this.job(run.jobId);
    const put = putTo(run, actionOf(job.actionJson));
    if (put?.expiresAt !== undefined && put.expiresAt <= now()) {
      await this.close(run, { decision: 'expired' });
      throw new JobError(409, 'not_waiting', 'it expired');
    }
    const answered: Answered = { ...answerTo(put ?? {}, said), ...(person ? { person: true as const } : {}) };
    if (this.askerOf(job, put)) {
      if (!(await this.close(run, answered))) throw new JobError(409, 'not_waiting', 'someone else decided first');
      this.kick();
      return this.run(runId);
    }
    if (answered.decision === 'declined') {
      if (!(await this.close(run, answered))) throw new JobError(409, 'not_waiting', 'someone else decided first');
      return this.run(runId);
    }
    // Approved: this run goes on to do its follow-up, and finishes when that does. Its time
    // starts now: however long it waited for you isn't the follow-up's.
    const outcomeJson = JSON.stringify({ ...parse(run.outcomeJson, {}), ...answered });
    const claimed = await this.db.jobRun.updateMany({ where: { id: runId, state: 'waiting' }, data: { state: 'running', owner: this.instance, outcomeJson, startedAt: now(), updatedAt: now() } });
    if (!claimed.count) throw new JobError(409, 'not_waiting', 'someone else decided first');
    const claimedRun = await this.db.jobRun.findUniqueOrThrow({ where: { id: runId } });
    if (!put?.then) {
      await this.succeed(claimedRun, {});
      return this.run(runId);
    }
    if (job.state === 'waiting') await this.db.job.update({ where: { id: job.id }, data: { state: 'scheduled', updatedAt: now() } });
    try {
      await this.act(claimedRun, job, put.then);
    } catch (err) {
      if (!(await this.unsure(runId, err))) await this.fail(runId, (err as Error).message, false);
    }
    this.kick();
    return this.run(runId);
  }

  /**
   * A decision that ends without its follow-up: you stopped it, or it expired. A question from a
   * session goes on to tell that session, whatever the answer. False when it was answered first.
   */
  private async close(run: RunRow, how: Answered): Promise<boolean> {
    const job = await this.job(run.jobId);
    const asker = this.askerOf(job, putTo(run, actionOf(job.actionJson)));
    // One that's over is brought back by an answer (you still want it), not to hear that there's none.
    const tell = !!asker && (how.decision === 'answered' || !this.deps.over?.(asker));
    const outcomeJson = JSON.stringify({ ...parse(run.outcomeJson, {}), ...how });
    const ok = await this.db.jobRun.updateMany({ where: { id: run.id, state: 'waiting' }, data: { outcomeJson, updatedAt: now(), ...(tell ? { state: 'eligible', scheduledFor: now(), startedAt: null } : { state: 'cancelled', endedAt: now() }) } });
    if (!ok.count) return false;
    if (tell) await this.db.job.updateMany({ where: { id: job.id, state: 'waiting' }, data: { state: 'scheduled', updatedAt: now() } });
    else await this.finished(run.id, 'cancelled');
    return true;
  }

  /** The decisions waiting on you that no longer should: past their time, or a question whose session is over. */
  private async sweep(): Promise<void> {
    for (const run of await this.db.jobRun.findMany({ where: { state: 'waiting' } })) {
      const put = parse<Kept>(run.deliveryJson, {}).decide;
      if (!put) continue;
      if (put.expiresAt !== undefined && put.expiresAt <= now()) {
        await this.close(run, { decision: 'expired' });
        continue;
      }
      if (put.then || !isQuestion(put) || !this.deps.over) continue;
      const asker = this.askerOf(await this.job(run.jobId), put);
      if (asker && this.deps.over(asker)) await this.withdraw(run.id, 'the session that asked has ended').catch(() => {});
    }
  }

  /** An uncertain run: send again what it asked for (you've checked it didn't arrive), or leave it. */
  async resolveUncertain(runId: string, o: { resend: boolean }): Promise<RunView> {
    const run = await this.db.jobRun.findUnique({ where: { id: runId } });
    if (!run) throw new JobError(404, 'not_found', 'no such run');
    if (run.state !== 'uncertain') throw new JobError(409, 'not_uncertain', `it is ${run.state}`);
    if (!o.resend) {
      await this.db.jobRun.updateMany({ where: { id: runId, state: 'uncertain' }, data: { state: 'cancelled', endedAt: now(), updatedAt: now() } });
      await this.finished(runId, 'cancelled');
      return this.run(runId);
    }
    const job = await this.job(run.jobId);
    await this.createRun(job, `resend:${run.id}`, `retry:${run.id}`, now(), { attempt: run.attempt + 1, asked: askedOf(run) });
    await this.db.jobRun.update({ where: { id: runId }, data: { state: 'failed', error: 'uncertain; sent again at your request', endedAt: now() } });
    this.kick();
    return this.run(runId);
  }

  // ---------- the loop

  /** Ask for a pass soon (something changed). */
  kick() {
    this.deps.changed();
  }

  private stopped = false;
  /** ah is stopping: no pass from here on. What is due is found by the next ah. */
  stop(): void {
    this.stopped = true;
  }

  /** One pass, from the core tick: due triggers, dependencies, starts within limits, watches. */
  tick(windows: WindowView[]): Promise<void> {
    if (this.stopped) return this.ticking ?? Promise.resolve();
    this.ticking ??= this.part('pass', () => this.pass(windows)).finally(() => (this.ticking = null));
    return this.ticking;
  }

  /** What each part of a pass failed with last. */
  private failing = new Map<string, string>();
  /** Does it: a failure ends that part alone, and is said once, not at every pass until it's over. */
  private async part(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
      this.failing.delete(what);
    } catch (err) {
      if (this.failing.get(what) !== String(err)) console.error(`scheduler ${what} failed:`, err);
      this.failing.set(what, String(err));
    }
  }

  private async pass(windows: WindowView[]) {
    if (!this.reconciled) {
      this.reconciled = true;
      await this.reconcile(windows);
    }
    const t = now();
    // Time: one-time, interval (`every`) and cron jobs that are due. A schedule missed while ah was down
    // runs once for the latest slot it missed, not once per slot.
    for (const job of await this.db.job.findMany({ where: { state: 'scheduled', nextRunAt: { lte: t } } })) {
      const trig = parse<Trigger>(job.triggerJson, { kind: 'manual' });
      const policy = parse<Policy>(job.policyJson, {});
      const slot = job.nextRunAt!;
      let next: number | null = null;
      const capped = policy.maxRuns !== undefined && job.runCount + 1 >= policy.maxRuns;
      if (trig.kind === 'cron' && !capped) next = Math.floor((nextRun(parseCron(trig.expr), trig.tz, Math.max(slot, t) * 1000) ?? 0) / 1000) || null;
      else if (trig.kind === 'every' && !capped) next = t + Math.floor(trig.seconds);
      await this.createRun(job, `slot:${job.id}:${slot}`, 'schedule', slot);
      await this.db.job.update({ where: { id: job.id }, data: { nextRunAt: next, lastFiredAt: t, updatedAt: now() } });
    }
    // Sessions & checkout overlaps: idle, waiting, stalled, ended, or concurrent file overlap.
    let cachedOverlaps: OverlapFact[] | null = null;
    for (const job of await this.db.job.findMany({ where: { state: 'scheduled', nextRunAt: null } })) {
      const trig = parse<Trigger>(job.triggerJson, { kind: 'manual' });
      const policy = parse<Policy>(job.policyJson, {});
      if (policy.maxRuns !== undefined && job.runCount >= policy.maxRuns) continue;
      if (trig.kind === 'overlap') {
        if (!trig.repeat && job.lastFiredAt) continue;
        if (!this.deps.overlaps) continue;
        cachedOverlaps ??= await this.deps.overlaps().catch(() => []);
        for (const ov of cachedOverlaps) {
          if (trig.repo && ov.repoRoot !== trig.repo && ov.repoName !== trig.repo) continue;
          const sig = `${ov.key}:${[...ov.files].sort().join(',')}`;
          const mapKey = `${job.id}:${ov.key}`;
          if (this.overlapSeen.get(mapKey) === sig) continue;
          this.overlapSeen.set(mapKey, sig);
          const outcome = {
            event: {
              kind: 'overlap' as const,
              uid: ov.sessions[0] ?? '',
              title: ov.repoName,
              agent: null,
              repo: ov.repoName,
              files: ov.files,
              sessions: ov.sessions,
            },
          };
          await this.fireOnce(job, `overlap:${job.id}:${sig}`, `overlap:${ov.repoName}`, outcome);
          if (!trig.repeat) break;
        }
        continue;
      }
      if (trig.kind !== 'session') continue;
      if (!trig.repeat && job.lastFiredAt) continue;
      const action = actionOf(job.actionJson);
      const stallAfter = trig.afterSeconds ?? 300;
      const stalledFor = (w: WindowView): number | null => {
        if (w.status !== 'busy') return null;
        const busyAt = w.busySince ?? null;
        if (busyAt === null) return null;
        const lastProgress = Math.max(busyAt, w.contentAt ?? busyAt);
        const silent = t - lastProgress;
        return silent >= stallAfter ? silent : null;
      };
      // A turn that ends on what's old news is a wake (its background task, a hook) that said
      // nothing: not a turn to report. Unknown (nothing read) is reported.
      const listen = (w: WindowView, since = t) => {
        const k = `${job.id}:${w.uid}`;
        let h = this.heard.get(k);
        if (!h) {
          if (this.heard.size > 5000) this.heard.clear();
          this.heard.set(k, (h = { said: since ? saidOf(w) : null, since }));
        } else if (w.reply && w.reply.at < h.since * 1000) h.said = saidOf(w);
        return h;
      };
      const saidNothing = (w: WindowView): boolean => {
        const h = listen(w);
        const nothing = h.said !== null && saidOf(w) === h.said;
        h.said = saidOf(w);
        return nothing;
      };
      const eventOf = (kind: SessionEventOutcome['kind'], w?: WindowView, rec?: SessionRecord, extra?: Partial<SessionEventOutcome>): Record<string, unknown> => ({
        event: {
          kind,
          uid: w?.uid ?? rec?.id ?? trig.uid,
          title: titleAsSender(w?.title ?? w?.name ?? rec?.title, w?.uid ?? rec?.id ?? trig.uid),
          agent: w?.agent ?? rec?.harness ?? null,
          ...(w?.ask ? { ask: wordsInSight(w.ask).slice(0, 2000) } : {}),
          ...(w?.askId ? { askId: w.askId } : {}),
          ...(w ? { answerable: w.answerable } : {}),
          ...(w?.reply ? { reply: w.reply.text.slice(0, 4000) } : {}),
          ...extra,
        },
      });
      if (trig.uid === '*') {
        const excluded = new Set(trig.exclude ?? []);
        if (action.kind === 'send' && !action.target.includes('{{')) excluded.add(action.target);
        const matchesScope = (uid: string, win?: WindowView): boolean => {
          if (trig.space) {
            const sp = win ? (win.space ?? null) : (this.deps.spaceOf?.(uid) ?? null);
            if (!sp || sp !== trig.space) return false;
          }
          if (trig.managedBy) {
            const mgr = win?.supervision?.managedBy ?? this.deps.managedByOf?.(uid) ?? null;
            if (mgr !== trig.managedBy) return false;
          }
          if (trig.excludeRoles?.length) {
            const role = win?.supervision?.role ?? this.deps.roleOf?.(uid) ?? null;
            if (role && trig.excludeRoles.includes(role)) return false;
          }
          return true;
        };
        if (trig.on === 'waiting') {
          for (const w of windows) {
            if (excluded.has(w.uid) || !matchesScope(w.uid, w)) continue;
            const wk = `${job.id}:${w.uid}`;
            if (w.status === 'waiting') {
              const ep = w.askId ?? String(w.activity || t);
              if (this.waitingSeen.get(wk) !== ep) {
                this.waitingSeen.set(wk, ep);
                await this.fireOnce(job, `session:${job.id}:${w.uid}:waiting:${ep}`, `session:${w.uid}`, eventOf('waiting', w));
                if (!trig.repeat) break;
              }
            } else {
              this.waitingSeen.delete(wk);
            }
          }
        } else if (trig.on === 'stalled') {
          for (const w of windows) {
            if (excluded.has(w.uid) || !matchesScope(w.uid, w)) continue;
            const silent = stalledFor(w);
            if (silent !== null) {
              const progressAt = Math.max(w.busySince ?? 0, w.contentAt ?? 0);
              const bucket = Math.floor(silent / stallAfter);
              const key = `session:${job.id}:${w.uid}:stalled:${progressAt}:${bucket}`;
              await this.fireOnce(job, key, `session:${w.uid}`, eventOf('stalled', w, undefined, { stalledSeconds: silent }));
              if (!trig.repeat) break;
            }
          }
        } else if (trig.on === 'idle') {
          for (const w of windows) {
            if (excluded.has(w.uid)) continue;
            const bk = `${job.id}:${w.uid}`;
            if (!matchesScope(w.uid, w)) {
              // Watched from when it's in scope: what it says before that is old news then.
              this.heard.delete(bk);
              this.fleetBusy.delete(bk);
              continue;
            }
            listen(w);
            const busy = this.fleetBusy.get(bk);
            if (w.status === 'busy' || w.status === 'waiting') {
              if (!busy) this.fleetBusy.set(bk, t);
            } else if (busy && (w.status === 'idle' || w.status === 'attention') && t - busy >= 2) {
              this.fleetBusy.delete(bk);
              if (saidNothing(w)) continue;
              await this.fireOnce(job, `session:${job.id}:${w.uid}:idle:${busy}`, `session:${w.uid}`, eventOf('idle', w));
              if (!trig.repeat) break;
            }
          }
        } else if (trig.on === 'ended') {
          const live = new Set(windows.map((x) => x.uid));
          for (const rec of this.deps.records?.() ?? []) {
            if (excluded.has(rec.id) || live.has(rec.id) || !matchesScope(rec.id)) continue;
            if (rec.endedAt && rec.endedAt >= job.armedAt) {
              await this.fireOnce(job, `session:${job.id}:${rec.id}:ended:${rec.endedAt}`, `session:${rec.id}`, eventOf('ended', undefined, rec));
              if (!trig.repeat) break;
            }
          }
        }
        continue;
      }
      const w = windows.find((x) => x.uid === trig.uid);
      const rec = this.deps.record(trig.uid);
      if (trig.on === 'waiting') {
        const wk = `${job.id}:${trig.uid}`;
        if (w && w.status === 'waiting') {
          const ep = w.askId ?? String(w.activity || t);
          if (this.waitingSeen.get(wk) !== ep) {
            this.waitingSeen.set(wk, ep);
            const key = trig.repeat ? `session:${job.id}:${w.uid}:waiting:${ep}` : `session:${job.id}:${job.armedAt}`;
            await this.fireOnce(job, key, `session:${trig.uid}`, eventOf('waiting', w));
          }
        } else {
          this.waitingSeen.delete(wk);
        }
        continue;
      }
      if (trig.on === 'stalled') {
        const silent = w ? stalledFor(w) : null;
        if (w && silent !== null) {
          const progressAt = Math.max(w.busySince ?? 0, w.contentAt ?? 0);
          const bucket = Math.floor(silent / stallAfter);
          const key = trig.repeat ? `session:${job.id}:${w.uid}:stalled:${progressAt}:${bucket}` : `session:${job.id}:${job.armedAt}`;
          await this.fireOnce(job, key, `session:${trig.uid}`, eventOf('stalled', w, undefined, { stalledSeconds: silent }));
        }
        continue;
      }
      if (trig.on === 'ended') {
        if (!w && rec?.endedAt && rec.endedAt >= job.armedAt) {
          const key = trig.repeat ? `session:${job.id}:ended:${rec.endedAt}` : `session:${job.id}:${job.armedAt}`;
          await this.fireOnce(job, key, `session:${trig.uid}`, eventOf('ended', undefined, rec), trig.repeat ? { armedAt: rec.endedAt + 1 } : undefined);
        }
        continue;
      }
      // Seen at work since it was armed (kept, so a restart remembers), then settled: its turn
      // ended. Screen output alone (a redraw, a clock) is not work.
      // (Already at work when ah started: what it had said before isn't known any more.)
      if (w) listen(w, job.sawBusyAt ? 0 : t);
      if (w && (w.status === 'busy' || w.status === 'waiting') && !job.sawBusyAt) {
        await this.db.job.update({ where: { id: job.id }, data: { sawBusyAt: t } });
      }
      if (job.sawBusyAt && w && (w.status === 'idle' || w.status === 'attention') && t - job.sawBusyAt >= 2) {
        if (saidNothing(w)) {
          await this.db.job.update({ where: { id: job.id }, data: { sawBusyAt: null, updatedAt: now() } });
          continue;
        }
        const key = trig.repeat ? `session:${job.id}:${job.sawBusyAt}` : `session:${job.id}:${job.armedAt}`;
        await this.fireOnce(job, key, `session:${trig.uid}`, eventOf('idle', w), trig.repeat ? { sawBusyAt: null, armedAt: t } : undefined);
      }
    }
    await this.sweep();
    await this.tidy(windows);
    await this.part('start', () => this.start(windows));
    for (const run of await this.db.jobRun.findMany({ where: { state: 'running', owner: this.instance } })) {
      if (this.executing.has(run.id)) continue;
      const job = await this.db.job.findUnique({ where: { id: run.jobId } });
      const late = this.unwritten.get(run.id);
      if (late) {
        await this.accepted(run, late);
        continue;
      }
      const unsureAt = parse<Delivery>(run.deliveryJson, {}).unsureAt;
      if (job && unsureAt !== undefined) {
        if (now() - unsureAt < ASK_AGAIN_SECONDS) continue;
        this.executing.add(run.id);
        void this.askAgain(run, job).catch((err) => console.warn(`job run ${run.id}:`, err)).finally(() => {
          this.executing.delete(run.id);
          this.kick();
        });
        continue;
      }
      if (job) await this.observe(run, job, windows).catch((err) => console.warn(`job run ${run.id}:`, err));
    }
    await this.refreshSummary();
  }

  private async fireOnce(job: JobRow, key: string, by: string, outcome: Record<string, unknown> = {}, jobPatch: Partial<JobRow> = {}) {
    const created = await this.createRun(job, key, by, now(), { outcome });
    if (created) await this.db.job.update({ where: { id: job.id }, data: { lastFiredAt: now(), ...jobPatch, updatedAt: now() } });
    return !!created;
  }

  /** What a run does now: its job's action, or what you approved of it. */
  private doing(run: RunRow, job: JobRow): Action {
    const saved = actionOf(job.actionJson);
    return this.askerOf(job, putTo(run, saved)) ? saved : (askedOf(run)?.action ?? saved);
  }

  /**
   * Whether a run takes one of the places (`maxConcurrent`): work that costs something does, a
   * session's start or a turn watched to its end. A question doesn't, nor its answer on the way
   * back, nor a message whose session has yet to take it: one at work for hours would hold up
   * everybody else's.
   */
  private takesPlace(run: RunRow, job: JobRow): boolean {
    const action = this.doing(run, job);
    if (action.kind !== 'send') return action.kind === 'launch';
    const d = parse<Delivery>(run.deliveryJson, {});
    return parse<Policy>(job.policyJson, {}).until !== 'delivered' && (d.queuedAt === undefined || d.observedAt !== undefined);
  }

  /**
   * The runs whose turn has come, oldest first, with their jobs. `stuck`: jobs of which nothing more starts at
   * this pass. Their runs that were never tried, which do just what the job says, are passed over: every other
   * run is seen, however many wait ahead of it. No question names what it leaves out, as one takes only so many
   * values, and between them the rest of ah goes on: the database answers without letting anything else in.
   */
  private async *due(t: number, stuck: ReadonlySet<string>): AsyncGenerator<{ run: RunRow; job: JobRow | undefined }> {
    const starts = (r: InLine) => !r.untried || !stuck.has(r.jobId);
    let last: Pick<InLine, 'at' | 'place'> = { at: -1, place: 0 };
    for (;;) {
      const rows = await this.db.$queryRaw<Record<keyof InLine, unknown>[]>`
        SELECT scheduledFor AS at, rowid AS place, id, jobId, deliveryJson = ${UNTRIED} AS untried FROM JobRun
        WHERE state = 'eligible' AND scheduledFor <= ${t} AND (scheduledFor, rowid) > (${last.at}, ${last.place})
        ORDER BY scheduledFor, rowid LIMIT ${LINE}`;
      const line = rows.map((r): InLine => ({ at: Number(r.at), place: Number(r.place), id: String(r.id), jobId: String(r.jobId), untried: !!Number(r.untried) }));
      for (let i = 0; i < line.length; ) {
        const page: InLine[] = [];
        for (; i < line.length && page.length < PASS_RUNS; i++) if (starts(line[i])) page.push(line[i]);
        if (!page.length) break;
        const runs = new Map((await this.db.jobRun.findMany({ where: { id: { in: page.map((r) => r.id) }, state: 'eligible' } })).map((r) => [r.id, r]));
        const jobs = new Map((await this.db.job.findMany({ where: { id: { in: [...new Set(page.map((r) => r.jobId))] } } })).map((j) => [j.id, j]));
        for (const r of page) if (starts(r) && runs.has(r.id)) yield { run: runs.get(r.id)!, job: jobs.get(r.jobId) };
        await new Promise((go) => setImmediate(go));
      }
      if (line.length < LINE) return;
      last = line.at(-1)!;
    }
  }

  /** Claims eligible runs within the limits, oldest first, and starts them. */
  private async start(windows: WindowView[]) {
    const limits = this.deps.limits();
    const t = now();
    if (!(await this.db.jobRun.findFirst({ where: { state: 'eligible', scheduledFor: { lte: t } }, select: { id: true } }))) return;
    const atWork = await this.db.jobRun.findMany({ where: { state: 'running' } });
    const theirs = new Map((await this.db.job.findMany({ where: { id: { in: atWork.map((r) => r.jobId) } } })).map((j) => [j.id, j]));
    // One whose session waits for you costs nothing until you answer, and you may be away for hours.
    const asking = new Set(windows.filter((w) => w.status === 'waiting').map((w) => w.uid));
    const placed = atWork.filter((r) => theirs.has(r.jobId) && this.takesPlace(r, theirs.get(r.jobId)!));
    const asks = placed.filter((r) => r.sessionUid && asking.has(r.sessionUid));
    let running = placed.length - asks.length;
    const launchedRecently = await this.db.jobRun.count({ where: { startedAt: { gte: t - 3600 }, deliveryJson: { contains: '"launchedAt"' } } });
    const retriesLastMinute = await this.db.jobRun.count({ where: { attempt: { gt: 1 }, startedAt: { gte: t - 60 } } });
    let launches = launchedRecently;
    let retries = retriesLastMinute;
    const stuck = new Set<string>();
    const keysTaken = new Set<string>();
    const limitOf = new Map<string, { until: number; why: string } | null>();
    const consider = async (run: RunRow, job: JobRow | undefined): Promise<void> => {
      if (!job || job.state === 'cancelled' || job.state === 'paused') {
        stuck.add(run.jobId);
        return;
      }
      const action = this.doing(run, job);
      // What holds this one back holds back the job's other runs too: not a question's, which may be answered, or not yet asked.
      const stop = () => void (run.deliveryJson === UNTRIED && actionOf(job.actionJson).kind !== 'decide' && stuck.add(job.id));
      const policy = parse<Policy>(job.policyJson, {});
      const costs = this.takesPlace(run, job);
      // Backpressure: past a limit a run simply waits its turn (still eligible).
      // Its own job's runs that wait for you count for it: one that asks each time would start session after session while you're away.
      if (costs && running + asks.filter((r) => r.jobId === run.jobId).length >= limits.maxConcurrent) {
        stop();
        return;
      }
      if (action.kind === 'launch' && launches >= limits.maxLaunchesPerHour) {
        stop();
        return;
      }
      // The agent is at a limit its provider stated: the run waits for the reset rather than
      // start work that can't go anywhere (never a switch to another provider).
      const agent = action.kind === 'launch' ? action.preset : action.kind === 'send' ? this.deps.harnessOf?.(action.target) : null;
      if (agent && !limitOf.has(agent)) limitOf.set(agent, (await this.deps.capacity?.(agent).catch(() => null)) ?? null);
      const held = agent ? limitOf.get(agent) : null;
      if (held) {
        if (!run.error?.startsWith('waiting for')) await this.setRun(run.id, { error: `waiting for ${agent}'s limit to reset at ${new Date(held.until * 1000).toISOString()} (${held.why})` });
        stop();
        return;
      }
      if (run.attempt > 1 && retries >= limits.maxRetriesPerMinute) return;
      if (policy.concurrencyKey) {
        if (!keysTaken.has(policy.concurrencyKey)) {
          const busy = await this.db.jobRun.findMany({ where: { state: { in: ['running', 'waiting'] }, NOT: { id: run.id } }, select: { jobId: true } });
          for (const j of await this.db.job.findMany({ where: { id: { in: [...new Set(busy.map((r) => r.jobId))] } }, select: { policyJson: true } })) {
            const key = parse<Policy>(j.policyJson, {}).concurrencyKey;
            if (key) keysTaken.add(key);
          }
        }
        if (keysTaken.has(policy.concurrencyKey)) {
          stop();
          return;
        }
      }
      // In the one statement: a job paused or changed since it was read, however long the look at a limit took, starts nothing of what it was.
      const claimed = await this.db.$executeRaw`
        UPDATE JobRun SET state = 'running', owner = ${this.instance}, leaseUntil = ${t + 300}, startedAt = ${run.startedAt ?? t}, error = NULL, updatedAt = ${t}
        WHERE id = ${run.id} AND state = 'eligible' AND EXISTS (
          SELECT 1 FROM Job WHERE id = ${job.id} AND state NOT IN ('paused', 'cancelled') AND actionJson = ${job.actionJson} AND policyJson = ${job.policyJson})`;
      if (!claimed) return;
      if (costs) running++;
      if (action.kind === 'launch') launches++;
      if (run.attempt > 1) retries++;
      this.executing.add(run.id);
      const fresh = await this.db.jobRun.findUniqueOrThrow({ where: { id: run.id } });
      void this.execute(fresh, job, windows).finally(() => {
        this.executing.delete(run.id);
        this.kick();
      });
    };
    // One that can't be looked at leaves the others their turn.
    let failed: { err: unknown } | undefined;
    for await (const { run, job } of this.due(t, stuck)) await consider(run, job).catch((err) => (failed ??= { err }));
    if (failed) throw failed.err;
  }

  /**
   * After a restart: runs another process held were cut off mid-way. The evidence
   * decides each one; nothing is launched or sent twice on a guess.
   */
  async reconcile(windows: WindowView[]): Promise<{ resumed: number; requeued: number; uncertain: number }> {
    let resumed = 0;
    let requeued = 0;
    let uncertain = 0;
    const orphans = await this.db.jobRun.findMany({ where: { state: 'running', NOT: { owner: this.instance } } });
    for (const run of orphans) {
      const job = await this.db.job.findUnique({ where: { id: run.jobId } });
      if (!job) continue;
      const action = actionOf(job.actionJson);
      const asked = askedOf(run);
      const act = asked?.action ?? (action.kind === 'decide' ? putTo(run, action)?.then : action);
      const d = parse<Delivery>(run.deliveryJson, {});
      const adopt = () => this.setRun(run.id, { owner: this.instance });
      if (!d.dispatchingAt || !act) {
        // Nothing was started for it: start it again.
        await this.setRun(run.id, { state: action.kind === 'decide' && !act && !decided(run) ? 'waiting' : 'eligible', owner: null });
        requeued++;
        continue;
      }
      const uid = run.sessionUid;
      const rec = uid ? this.deps.record(uid) : undefined;
      if (act.kind === 'launch' && uid && !rec && !windows.some((w) => w.uid === uid)) {
        // Its session never came to exist: the launch didn't happen. Launch it (same uid).
        await this.setRun(run.id, { state: 'eligible', owner: null });
        requeued++;
        continue;
      }
      if (!d.acceptedAt && uid && this.deps.away?.(uid)) {
        // Another machine was asked, or was about to be: asked again as the same run, it happens once.
        await adopt();
        await this.setDelivery(run, { unsureAt: d.unsureAt ?? 0 });
        resumed++;
        continue;
      }
      const want = await this.textOf(run, job);
      const queued = !!uid && this.waits(uid, messageOf(run));
      const t = uid ? await this.deps.readTranscript(uid, d.mark ?? 0).catch(() => null) : null;
      const arrived = !!want && !!t?.user.some((u) => u.includes(want));
      if (queued || arrived || d.acceptedAt) {
        // In the queue or the transcript, or the send was answered: it's on its way; keep watching.
        await adopt();
        if (!d.acceptedAt) await this.setDelivery(run, { acceptedAt: now(), outcome: queued ? 'queued' : 'typed' });
        resumed++;
        continue;
      }
      const box = uid ? await this.deps.inputBox(uid).catch(() => null) : null;
      const live = !!uid && windows.some((w) => w.uid === uid);
      if (act.kind === 'launch' && live && box === '') {
        // The session started but its prompt is nowhere: not queued, not typed, not in the
        // transcript. Queue it again under the same id (a second copy can't be queued).
        await adopt();
        await this.deps.send(uid!, asked ? act.prompt : await this.fill(act.prompt, run), run.id, null, saysOf(asked ? asked.wordsBy || asked.createdBy : wordsOf(job))).catch(() => {});
        await this.setDelivery(run, { acceptedAt: now(), outcome: 'queued' });
        resumed++;
        continue;
      }
      // A message that may have been typed without its arrival being recorded: you decide.
      await this.setRun(run.id, { state: 'uncertain', owner: null, error: 'ah stopped while delivering this; it may or may not have reached the agent (check the session, then send again or leave it)' });
      uncertain++;
    }
    // Dependents a crash cut off between an upstream run finishing and their run being made.
    const recent = await this.db.jobRun.findMany({ where: { state: { in: ['succeeded', 'failed', 'cancelled'] }, endedAt: { gte: now() - 86_400 } } });
    for (const r of recent) await this.cascade(r, r.state);
    return { resumed, requeued, uncertain };
  }

  private async refreshSummary() {
    const jobs = await this.db.job.findMany({ where: { state: { in: ['scheduled', 'waiting'] }, nextRunAt: { not: null } }, orderBy: { nextRunAt: 'asc' }, take: 50 });
    const byId = new Map(jobs.map((j) => [j.id, j]));
    const open = await this.db.jobRun.findMany({ where: { state: { in: ['running', 'waiting', 'uncertain'] } }, orderBy: { createdAt: 'asc' }, take: 100 });
    const nameOf = async (jobId: string) => byId.get(jobId)?.name ?? (await this.db.job.findUnique({ where: { id: jobId } }))?.name ?? jobId;
    const next = jobs.filter((j) => j.nextRunAt).slice(0, 10).map((j) => ({ id: j.id, name: j.name, at: j.nextRunAt! }));
    const running: JobsState['running'] = [];
    const waiting: JobsState['waiting'] = [];
    const uncertain: JobsState['uncertain'] = [];
    for (const r of open) {
      if (r.state === 'running') running.push({ id: r.jobId, name: await nameOf(r.jobId), runId: r.id, sessionUid: r.sessionUid });
      else if (r.state === 'uncertain') uncertain.push({ id: r.jobId, name: await nameOf(r.jobId), runId: r.id, why: r.error ?? '' });
      else {
        const job = byId.get(r.jobId) ?? (await this.db.job.findUnique({ where: { id: r.jobId } }));
        const a = actionOf(job?.actionJson);
        const put = putTo(r, a);
        const from = this.askedBy(job ?? null);
        waiting.push({
          id: r.jobId,
          name: job?.name ?? r.jobId,
          runId: r.id,
          title: put?.title ?? job?.name ?? '',
          body: (parse<{ body?: string }>(r.outcomeJson, {}).body ?? '').slice(0, 2000),
          ...(put?.options ? { options: put.options } : {}),
          ...(put?.freeText ? { freeText: true } : {}),
          ...(put?.expiresAt !== undefined ? { expiresAt: put.expiresAt } : {}),
          askedAt: r.createdAt,
          ...(from ? { from } : job && madeByUnknown(wordsOf(job)) ? { unknown: true as const } : {}),
        });
      }
    }
    const summary = { next, running, waiting, uncertain, over: await this.overLately() };
    if (JSON.stringify(summary) !== JSON.stringify(this.summary)) {
      this.summary = summary;
      this.deps.changed();
    }
  }

  /** What a session asked and no longer waits for, as its conversation says it: what the session was told, or will be; or that it was taken back. */
  private async overLately(): Promise<JobsState['over']> {
    const runs = await this.db.jobRun.findMany({
      where: { triggeredBy: 'ask', state: { not: 'waiting' }, updatedAt: { gt: now() - TOLD_SECONDS } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: TOLD_MAX,
    });
    const jobs = new Map((await this.db.job.findMany({ where: { id: { in: runs.map((r) => r.jobId) } } })).map((j) => [j.id, j]));
    return runs.reverse().flatMap((r) => {
      const job = jobs.get(r.jobId);
      const uid = this.askedBy(job ?? null)?.uid;
      const put = job && putTo(r, actionOf(job.actionJson));
      if (!uid || !put) return [];
      const how = parse<Partial<Answered>>(r.outcomeJson, {});
      return [{ runId: r.id, uid, at: r.endedAt ?? r.updatedAt, ...(how.decision ? tellAsker(uid, r.id, put.title, how) : takenBack(uid, r.id, put.title)) }];
    });
  }

  /** Cancels active jobs owned by `createdBy` (e.g. auto-subscribed Chief event wakes when that Chief ends). */
  async cancelByOwner(createdBy: string): Promise<number> {
    if (!createdBy) return 0;
    const active = await this.db.job.findMany({ where: { createdBy, state: { in: ['scheduled', 'waiting', 'paused'] } } });
    for (const j of active) await this.cancel(j.id).catch(() => {});
    return active.length;
  }

  /** Rebinds jobs owned by or targeting `oldUid` when a session/Chief is relaunched as `newUid`. */
  async renameSpace(from: string, to: string): Promise<void> {
    for (const j of await this.db.job.findMany({ where: { state: { in: ['scheduled', 'waiting', 'paused'] } } })) {
      const trigger = parse<Trigger>(j.triggerJson, { kind: 'manual' });
      if (trigger.kind !== 'session' || trigger.space !== from) continue;
      await this.db.job.update({ where: { id: j.id }, data: { triggerJson: JSON.stringify({ ...trigger, space: to }), updatedAt: now() } });
    }
  }

  async rekey(oldUid: string, newUid: string): Promise<void> {
    if (!oldUid || !newUid || oldUid === newUid) return;
    await Promise.all([
      this.db.job.updateMany({ where: { createdBy: `session:${oldUid}` }, data: { createdBy: `session:${newUid}` } }),
      this.db.job.updateMany({ where: { wordsBy: `session:${oldUid}` }, data: { wordsBy: `session:${newUid}` } }),
      this.db.job.updateMany({ where: { createdBy: `system:chief:${oldUid}` }, data: { createdBy: `system:chief:${newUid}` } }),
    ]);
    for (const r of await this.db.jobRun.findMany({ where: { state: 'waiting', deliveryJson: { contains: oldUid } } })) {
      const d = parse<Kept>(r.deliveryJson, {});
      const then = d.decide?.then;
      if (then?.kind === 'send' && then.target === oldUid) await this.setRun(r.id, { deliveryJson: JSON.stringify({ ...d, decide: { ...d.decide, then: { ...then, target: newUid } } }) });
    }
    const jobs = await this.db.job.findMany({ where: { state: { in: ['scheduled', 'waiting', 'paused'] } } });
    for (const j of jobs) {
      let dirty = false;
      const action = actionOf(j.actionJson);
      if (action.kind === 'send' && action.target === oldUid) {
        action.target = newUid;
        dirty = true;
      } else if (action.kind === 'decide' && action.then?.kind === 'send' && action.then.target === oldUid) {
        action.then.target = newUid;
        dirty = true;
      }
      const trigger = parse<Trigger>(j.triggerJson, {} as Trigger);
      if (trigger.kind === 'session') {
        if (trigger.uid === oldUid) {
          trigger.uid = newUid;
          dirty = true;
        }
        if (trigger.managedBy === oldUid) {
          trigger.managedBy = newUid;
          dirty = true;
        }
        if (trigger.exclude?.includes(oldUid)) {
          trigger.exclude = trigger.exclude.map((u) => (u === oldUid ? newUid : u));
          dirty = true;
        }
      }
      if (dirty) {
        await this.db.job.update({
          where: { id: j.id },
          data: { actionJson: keep(action), triggerJson: JSON.stringify(trigger), updatedAt: now() },
        });
      }
    }
  }
}
