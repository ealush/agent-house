// A job as the New and Edit Job form holds it (web/JobEditor.tsx), as the app's JobDraft
// (apps/ios Models/JobsModel.swift): every choice the host takes, in the form's words, and the
// body it sends. A job read in and written back is the same job; what the form doesn't show
// (other policy keys, a launch's own name, a trigger's extras) is kept as it was.
import type { Job, JobAction, JobTrigger } from './api.ts';

export type DraftKind = 'launch' | 'send' | 'decide';
export type DraftWhen = 'now' | 'at' | 'daily' | 'weekdays' | 'cron' | 'after' | 'session' | 'manual';
export type FollowUp = 'none' | 'launch' | 'send';
type Launch = Extract<JobAction, { kind: 'launch' }>;

export type JobDraft = {
  name: string;
  kind: DraftKind;
  // Start an agent (also a decision's follow-up)
  preset: string;
  /** The joined host it starts on, by id; '' is this ah. */
  machine: string;
  cwd: string;
  prompt: string;
  model: string | null;
  effort: string | null;
  mode: string | null;
  worktree: boolean;
  // Message a session (also a decision's follow-up)
  target: string;
  text: string;
  // Ask me
  title: string;
  body: string;
  followUp: FollowUp;
  // When
  when: DraftWhen;
  /** `at`: a datetime-local value, in this device's time. */
  at: string;
  /** `daily`, `weekdays`: "HH:MM". */
  time: string;
  cron: string;
  tz: string;
  afterJob: string;
  afterOn: 'success' | 'failure' | 'any';
  sessionUid: string;
  sessionOn: 'idle' | 'ended' | 'waiting' | 'stalled';
  // How it runs
  retries: number;
  timeoutMinutes: number;
  maxRuns: number;
  notify: boolean;
  autoRecover: boolean;
  allowDangerous: boolean;
  untilDelivered: boolean;
  /** What the job had that the form doesn't change. */
  kept: { policy: Record<string, unknown>; launch: Partial<Launch>; trigger: JobTrigger | null };
};

const pad = (n: number) => String(n).padStart(2, '0');
/** A moment as a datetime-local field shows it, in this device's time. */
export const localInput = (sec: number) => {
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** "M H * * *" or "M H * * 1-5": a time of day, every day or on weekdays. */
export function dailyCron(expr: string): { time: string; weekdays: boolean } | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5 || f[2] !== '*' || f[3] !== '*' || (f[4] !== '*' && f[4] !== '1-5') || !/^\d{1,2}$/.test(f[0]) || !/^\d{1,2}$/.test(f[1])) return null;
  const minute = Number(f[0]);
  const hour = Number(f[1]);
  if (minute > 59 || hour > 23) return null;
  return { time: `${pad(hour)}:${pad(minute)}`, weekdays: f[4] === '1-5' };
}

export function emptyDraft(preset = '', cwd = '', tz = Intl.DateTimeFormat().resolvedOptions().timeZone): JobDraft {
  return {
    name: '',
    kind: 'launch',
    preset,
    machine: '',
    cwd,
    prompt: '',
    model: null,
    effort: null,
    mode: null,
    worktree: false,
    target: '',
    text: '',
    title: '',
    body: '',
    followUp: 'launch',
    when: 'now',
    at: localInput(Math.floor(Date.now() / 1000) + 3600),
    time: '09:00',
    cron: '0 9 * * *',
    tz,
    afterJob: '',
    afterOn: 'success',
    sessionUid: '',
    sessionOn: 'idle',
    retries: 0,
    timeoutMinutes: 0,
    maxRuns: 0,
    notify: false,
    autoRecover: false,
    allowDangerous: false,
    untilDelivered: false,
    kept: { policy: {}, launch: {}, trigger: null },
  };
}

function fillLaunch(d: JobDraft, l: Launch) {
  const { kind: _, preset, cwd, prompt, model, effort, mode, worktree, hostId, ...rest } = l;
  Object.assign(d, { preset, machine: hostId ?? '', cwd, prompt, model: model ?? null, effort: effort ?? null, mode: mode ?? null, worktree: !!worktree });
  d.kept.launch = rest;
}

/** A job as the form shows it; null for a trigger or action this form can't say (every N, overlap). */
export function draftFromJob(job: Job): JobDraft | null {
  const d = emptyDraft();
  d.name = job.name;
  const a = job.action;
  if (a.kind === 'launch') {
    d.kind = 'launch';
    fillLaunch(d, a);
  } else if (a.kind === 'send') {
    Object.assign(d, { kind: 'send', target: a.target, text: a.text });
  } else if (a.kind === 'decide') {
    Object.assign(d, { kind: 'decide', title: a.title, body: a.body ?? '' });
    const then = a.then;
    if (!then) d.followUp = 'none';
    else if (then.kind === 'launch') {
      d.followUp = 'launch';
      fillLaunch(d, then as unknown as Launch);
    } else if (then.kind === 'send') Object.assign(d, { followUp: 'send', target: String(then.target ?? ''), text: String(then.text ?? '') });
    else return null;
  } else return null;
  const t = job.trigger;
  d.kept.trigger = t;
  switch (t.kind) {
    case 'at':
      Object.assign(d, { when: 'at', at: localInput(t.at) });
      break;
    case 'cron': {
      Object.assign(d, { cron: t.expr, tz: t.tz });
      const daily = dailyCron(t.expr);
      if (daily) Object.assign(d, { when: daily.weekdays ? 'weekdays' : 'daily', time: daily.time });
      else d.when = 'cron';
      break;
    }
    case 'after':
      Object.assign(d, { when: 'after', afterJob: t.job, afterOn: t.on });
      break;
    case 'session':
      Object.assign(d, { when: 'session', sessionUid: t.uid, sessionOn: t.on });
      break;
    case 'manual':
      d.when = 'manual';
      break;
    default:
      return null;
  }
  const p = job.policy as Record<string, unknown>;
  d.retries = Number(p.retries ?? 0);
  d.timeoutMinutes = Math.floor(Number(p.timeoutSeconds ?? 0) / 60);
  d.maxRuns = Number(p.maxRuns ?? 0);
  d.notify = !!p.notify;
  d.autoRecover = !!p.autoRecover;
  d.allowDangerous = !!p.allowDangerous;
  d.untilDelivered = p.until === 'delivered';
  d.kept.policy = p;
  return d;
}

function launch(d: JobDraft): Launch {
  return {
    kind: 'launch',
    preset: d.preset,
    cwd: d.cwd.trim(),
    prompt: d.prompt,
    ...(d.model ? { model: d.model } : {}),
    ...(d.effort ? { effort: d.effort } : {}),
    ...(d.mode ? { mode: d.mode } : {}),
    ...(d.worktree ? { worktree: true } : {}),
    ...(d.machine ? { hostId: d.machine } : {}),
    ...d.kept.launch,
  };
}

export function draftAction(d: JobDraft): JobAction {
  if (d.kind === 'launch') return launch(d);
  if (d.kind === 'send') return { kind: 'send', target: d.target, text: d.text };
  const then = d.followUp === 'launch' ? launch(d) : d.followUp === 'send' ? { kind: 'send' as const, target: d.target, text: d.text } : undefined;
  return { kind: 'decide', title: d.title.trim(), ...(d.body ? { body: d.body } : {}), ...(then ? { then } : {}) };
}

export function draftTrigger(d: JobDraft): JobTrigger {
  const kept = d.kept.trigger;
  switch (d.when) {
    case 'at':
      // Unchanged in the field (it shows minutes): the moment it had, to the second.
      if (kept?.kind === 'at' && localInput(kept.at) === d.at) return kept;
      return { kind: 'at', at: Math.floor(new Date(d.at).getTime() / 1000) };
    case 'daily':
    case 'weekdays': {
      const [h, m] = d.time.split(':').map(Number);
      return { kind: 'cron', expr: `${m} ${h} * * ${d.when === 'weekdays' ? '1-5' : '*'}`, tz: d.tz };
    }
    case 'cron':
      return { kind: 'cron', expr: d.cron.trim(), tz: d.tz };
    case 'after':
      return { ...(kept?.kind === 'after' ? kept : {}), kind: 'after', job: d.afterJob, on: d.afterOn };
    case 'session':
      return { ...(kept?.kind === 'session' ? kept : {}), kind: 'session', uid: d.sessionUid, on: d.sessionOn };
    default:
      return { kind: 'manual' };
  }
}

export function draftPolicy(d: JobDraft): Record<string, unknown> {
  const p: Record<string, unknown> = { ...d.kept.policy };
  const set = (k: string, v: unknown) => (v === undefined ? delete p[k] : (p[k] = v));
  set('retries', d.retries > 0 ? d.retries : undefined);
  set('timeoutSeconds', d.timeoutMinutes > 0 ? d.timeoutMinutes * 60 : undefined);
  set('maxRuns', d.maxRuns > 0 ? d.maxRuns : undefined);
  set('notify', d.notify || undefined);
  set('autoRecover', d.autoRecover || undefined);
  set('allowDangerous', d.allowDangerous || undefined);
  set('until', d.untilDelivered ? 'delivered' : d.kept.policy.until === 'delivered' ? undefined : d.kept.policy.until);
  return p;
}

/** The name it's given: what was typed, else the first line of what it says or asks. */
export function shownName(d: JobDraft): string {
  const typed = d.name.trim();
  if (typed) return typed;
  const words = d.kind === 'decide' ? d.title : d.kind === 'send' ? d.text : d.prompt;
  const first = words.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return first ? first.slice(0, 60) : 'Job';
}

export const draftRequest = (d: JobDraft) => ({ name: shownName(d), action: draftAction(d), trigger: draftTrigger(d), policy: draftPolicy(d) });

/** What's missing before the host would take it, in the form's words; null when it's complete. */
export function missing(d: JobDraft): string | null {
  const needsLaunch = d.kind === 'launch' || (d.kind === 'decide' && d.followUp === 'launch');
  const needsSend = d.kind === 'send' || (d.kind === 'decide' && d.followUp === 'send');
  if (d.kind === 'decide' && !d.title.trim()) return 'Say what to ask you.';
  if (needsLaunch) {
    if (!d.preset) return 'Choose an agent.';
    const folder = d.cwd.trim();
    if (!(folder.startsWith('/') || folder.startsWith('~'))) return 'Choose a folder (a full path).';
    if (!d.prompt.trim()) return 'Say what to ask the agent.';
  }
  if (needsSend) {
    if (!d.target) return 'Choose a session to message.';
    if (!d.text.trim()) return 'Say what to send.';
  }
  if (d.when === 'after' && !d.afterJob) return 'Choose the job it follows.';
  if (d.when === 'session' && !d.sessionUid) return 'Choose the session it waits on.';
  if (d.when === 'cron' && d.cron.trim().split(/\s+/).length !== 5) return 'A schedule has five fields: minute, hour, day, month, weekday.';
  if (d.when === 'at' && !(new Date(d.at).getTime() > 0)) return 'Choose when.';
  return null;
}
