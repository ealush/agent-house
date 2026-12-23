import { useCallback, useEffect, useRef, useState } from 'react';
import type { HostApi, Job, JobRun, JobTrigger, State } from './api.ts';
import { age, look } from './agents.ts';
import { askConfirm } from './ask.tsx';
import { DecisionCard } from './DecisionCard.tsx';
import { errorText } from './errors.ts';
import { JobEditor, editable } from './JobEditor.tsx';
import { AhMenu } from './AhMenu.tsx';
import { Icon } from './icons.tsx';
import { useSteady } from './standing.ts';
import { EmptyState, Loading } from './states.tsx';
import { Swipe, type SwipeAction } from './Swipe.tsx';

const STATE_WORD: Record<string, string> = { scheduled: 'scheduled', waiting: 'needs you', paused: 'paused', done: 'done', failed: 'failed', cancelled: 'cancelled' };
const RUN_WORD: Record<string, string> = { eligible: 'waiting its turn', running: 'running', succeeded: 'done', failed: 'failed', uncertain: 'uncertain', cancelled: 'cancelled', skipped: 'skipped', waiting: 'needs you' };

const when = (at: number) => new Date(at * 1000).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A trigger as you'd say it. */
export function triggerWords(t: JobTrigger, jobs: Job[]): string {
  switch (t.kind) {
    case 'at':
      return `At ${when(t.at)}`;
    case 'every': {
      const s = t.seconds;
      const span = s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`;
      return `Every ${span}`;
    }
    case 'cron': {
      const m = t.expr.match(/^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5)$/);
      if (m) return `${m[3] === '*' ? 'Every day' : 'Weekdays'} at ${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')} (${t.tz})`;
      return `On schedule ${t.expr} (${t.tz})`;
    }
    case 'after': {
      const name = jobs.find((j) => j.id === t.job)?.name ?? t.job;
      return t.on === 'any' ? `After ${name}` : `After ${name} ${t.on === 'success' ? 'succeeds' : 'fails'}`;
    }
    case 'session': {
      const who = t.uid === '*' ? 'any session' : 'its session';
      const what = t.on === 'waiting' ? 'needs you' : t.on === 'stalled' ? 'stalls' : t.on === 'idle' ? 'finishes a turn' : 'ends';
      return `${t.repeat ? 'Whenever' : 'When'} ${who} ${what}`;
    }
    case 'overlap':
      return `${t.repeat ? 'Whenever' : 'When'} checkouts overlap${t.repo ? ` in ${t.repo}` : ''}`;
    default:
      return 'When you run it';
  }
}

type Props = { state: State; client: HostApi; onOpenSession: (uid: string) => void };

/** Scheduled and conditional agent work on this host (server/jobs). */
export function JobsView({ state, client, onOpenSession }: Props) {
  const machineOf = (id: string) => state.executionHosts?.find((h) => h.id === id)?.name ?? 'another machine';
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The list itself didn't load (not an action that failed): said with Retry. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [runs, setRuns] = useState<JobRun[]>([]);
  /** The job in the editor: 'new', one to edit, or none. */
  const [editing, setEditing] = useState<Job | 'new' | null>(null);
  const reload = useCallback(() => {
    client.jobs().then(
      (r) => (setJobs(r.jobs), setLoadError(null)),
      (e) => setLoadError(errorText(e)),
    );
  }, [client]);
  // The stream carries the summary; the list follows it.
  useEffect(reload, [reload, JSON.stringify(state.jobs)]);
  useEffect(() => {
    if (!open) return;
    client.job(open).then((j) => setRuns(j.runs), () => setRuns([]));
  }, [client, open, jobs]);
  const act = (id: string, verb: 'pause' | 'resume' | 'cancel' | 'run') => void client.jobVerb(id, verb).then(reload, (e) => setError(errorText(e)));
  // Cancelling can't be taken back: asked first, in the app's words.
  const cancel = async (j: Job) => {
    const ok = await askConfirm({ title: `Cancel “${j.name}”?`, body: "It won't run again, and runs waiting their turn are cancelled. A run already talking to an agent finishes.", confirm: 'Cancel Job', cancel: 'Keep It', danger: true });
    if (ok) act(j.id, 'cancel');
  };
  /** What can be done to a job now, as its menu says it (a phone's ··· and the app's context menu). */
  const verbs = (j: Job): Array<{ label: string; run: () => void; danger?: boolean }> => [
    ...(j.state !== 'cancelled' ? [{ label: 'Run now', run: () => act(j.id, 'run') }] : []),
    ...(j.state === 'paused' ? [{ label: 'Resume', run: () => act(j.id, 'resume') }] : ['scheduled', 'waiting'].includes(j.state) ? [{ label: 'Pause', run: () => act(j.id, 'pause') }] : []),
    ...(editable(j) && j.state !== 'cancelled' ? [{ label: 'Edit…', run: () => setEditing(j) }] : []),
    ...(!['cancelled', 'done'].includes(j.state) ? [{ label: 'Cancel Job…', danger: true, run: () => void cancel(j) }] : []),
  ];
  /** Swiped left, as the app's: Run Now, and Pause or Resume. */
  const swipes = (j: Job): SwipeAction[] => [
    ...(j.state !== 'cancelled' ? [{ label: 'Run now', icon: 'send' as const, tone: 'accent' as const, run: () => act(j.id, 'run') }] : []),
    ...(j.state === 'paused' ? [{ label: 'Resume', icon: 'reload' as const, run: () => act(j.id, 'resume') }] : ['scheduled', 'waiting'].includes(j.state) ? [{ label: 'Pause', icon: 'stop' as const, run: () => act(j.id, 'pause') }] : []),
  ];
  const waiting = state.jobs?.waiting ?? [];
  const steady = useSteady(waiting.map((d) => d.runId));
  const uncertain = state.jobs?.uncertain ?? [];

  return (
    <div className="page" data-title="Jobs">
      <header className="page-head">
        <div className="grow">
          <h1 className="page-title">
            Jobs<span className="period">.</span>
          </h1>
          <p className="tagline">Agent work on a schedule, after other work, or when a session settles. It runs here, with no page open.</p>
        </div>
        <button className="btn primary" onClick={() => setEditing('new')}>
          New job
        </button>
      </header>
      {error && <p className="form-error" role="alert">{error}</p>}
      {editing && <JobEditor job={editing === 'new' ? null : editing} state={state} client={client} jobs={jobs ?? []} onSaved={() => (setEditing(null), reload())} onClose={() => setEditing(null)} />}
      {waiting.length > 0 && (
        <>
          <h2 className="section-label waiting first">
            Needs your decision <span className="count">{waiting.length}</span>
          </h2>
          <div className="cards" onClickCapture={steady}>
            {waiting.map((d) => (
              <DecisionCard key={d.runId} d={d} client={client} onDone={reload} />
            ))}
          </div>
        </>
      )}
      {uncertain.length > 0 && (
        <>
          <h2 className="section-label">Not sure it arrived</h2>
          <p className="hint">ah stopped while delivering these. Check the session, then send again or leave it.</p>
          <ul className="rows">
            {uncertain.map((u) => (
              <li key={u.runId} className="row quiet">
                <span className="grow">{u.name}</span>
                <button className="btn small" onClick={() => void client.resolveRun(u.runId, true).then(reload, (e) => setError(errorText(e)))}>
                  Send again
                </button>
                <button className="btn small ghost" onClick={() => void client.resolveRun(u.runId, false).then(reload, (e) => setError(errorText(e)))}>
                  Leave it
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {loadError && (
        <div className="form-error load-error" role="alert">
          <span>Couldn't load the jobs: {loadError}</span>
          <button className="btn small" onClick={reload}>
            Retry
          </button>
        </div>
      )}
      {!jobs && !loadError && <Loading lines={3} label="Loading jobs" />}
      {jobs && jobs.length === 0 && (
        <EmptyState
          icon="flag"
          title="No jobs"
          detail="A job starts an agent or messages a session at a time, every morning, or after another job. It runs on the host, with no page open."
          action={
            <button className="btn primary" onClick={() => setEditing('new')}>
              New job
            </button>
          }
        />
      )}
      {jobs && jobs.length > 0 && (
        <ul className="rows jobs-list">
          {jobs.map((j) => (
            <li key={j.id} className={open === j.id ? 'open' : undefined}>
              <Swipe actions={swipes(j)}>
              <div className="row quiet job-row">
                <button className="stack grow" onClick={() => setOpen(open === j.id ? null : j.id)} aria-expanded={open === j.id}>
                  <span className="name">{j.name}</span>
                  <span className="sub">
                    {triggerWords(j.trigger, jobs)}
                    {j.action.kind === 'launch' ? ` · starts ${look(j.action.preset).name}${j.action.hostId ? ` on ${machineOf(j.action.hostId)}` : ''}` : j.action.kind === 'send' ? ' · messages a session' : ' · asks you'}
                    {j.nextRunAt ? ` · next ${when(j.nextRunAt)}` : ''}
                  </span>
                </button>
                <span className={`pill ${j.state === 'waiting' ? 'waiting' : j.state === 'failed' ? 'danger' : ''}`}>{STATE_WORD[j.state] ?? j.state}</span>
                <JobMenu items={verbs(j)} name={j.name} />
                <span className="row-actions job-acts">
                  {j.state !== 'cancelled' && (
                    <button className="btn small ghost" onClick={() => act(j.id, 'run')}>
                      Run now
                    </button>
                  )}
                  {j.state === 'paused' ? (
                    <button className="btn small ghost" onClick={() => act(j.id, 'resume')}>
                      Resume
                    </button>
                  ) : ['scheduled', 'waiting'].includes(j.state) ? (
                    <button className="btn small ghost" onClick={() => act(j.id, 'pause')}>
                      Pause
                    </button>
                  ) : null}
                  {editable(j) && j.state !== 'cancelled' && (
                    <button className="btn small ghost" onClick={() => setEditing(j)}>
                      Edit
                    </button>
                  )}
                  {!['cancelled', 'done'].includes(j.state) && (
                    <button className="btn small ghost danger" onClick={() => void cancel(j)}>
                      Cancel
                    </button>
                  )}
                </span>
              </div>
              </Swipe>
              {open === j.id && (
                <ul className="job-runs">
                  {runs.length === 0 && <li className="hint">It hasn't run yet.</li>}
                  {runs.slice(0, 10).map((r) => (
                    <li key={r.id}>
                      <span className={`pill ${r.state === 'failed' || r.state === 'uncertain' ? 'danger' : r.state === 'waiting' ? 'waiting' : ''}`}>{RUN_WORD[r.state] ?? r.state}</span>
                      <span className="grow">
                        {r.startedAt ? age(r.startedAt) : r.scheduledFor ? `due ${when(r.scheduledFor)}` : ''}
                        {r.attempt > 1 ? ` · try ${r.attempt}` : ''}
                        {r.error ? ` · ${r.error}` : r.outcome.skippedBecause ? ` · ${r.outcome.skippedBecause}` : r.outcome.reply ? ` · ${r.outcome.reply.split('\n')[0].slice(0, 140)}` : ''}
                      </span>
                      {/* Only while it's there to open. */}
                      {r.sessionUid && state.windows.some((w) => w.uid === r.sessionUid) && (
                        <button className="btn small ghost" onClick={() => onOpenSession(r.sessionUid!)}>
                          Open session
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A phone's row: what can be done to the job, in a menu (an action sheet) under its ···. */
function JobMenu({ items, name }: { items: Array<{ label: string; run: () => void; danger?: boolean }>; name: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!items.length) return null;
  return (
    <span className="menu-wrap job-more">
      <button ref={button} className="icon-btn small" aria-label={`${name}: more`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="more" size={16} />
      </button>
      <AhMenu label={name} trigger={button} open={open} onOpenChange={setOpen} sheet items={items.map((it) => ({ id: it.label, label: it.label, onAction: it.run, danger: it.danger }))} />
    </span>
  );
}
