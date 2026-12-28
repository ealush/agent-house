import { useCallback, useEffect, useRef, useState } from 'react';
import type { HostApi, Job, JobRun, State } from './api.ts';
import { age, look } from './agents.ts';
import { askConfirm } from './ask.tsx';
import { contextMenu } from './contextMenu.ts';
import { DecisionCard } from './DecisionCard.tsx';
import { errorText } from './errors.ts';
import { JobEditor, editable } from './JobEditor.tsx';
import { AhMenu, dangerApart } from './AhMenu.tsx';
import { Icon, type IconName } from './icons.tsx';
import { capital, cronWords, isOver, jobGroups, nextWords, triggerWords, whenWords } from './jobWords.ts';
import { NewButton, SectionLabel } from './PageHead.tsx';
import { PageHead } from './PageTitle.tsx';
import { Keycaps } from './shortcuts.tsx';
import { plainSnippet } from './snippet.ts';
import { useSteady } from './steadyCards.ts';
import { EmptyState, Loading } from './loadingStates.tsx';
import { Swipe, type SwipeAction } from './Swipe.tsx';

const RUN_WORD: Record<string, string> = { eligible: 'Waiting its turn', running: 'Running', succeeded: 'Done', failed: 'Failed', uncertain: 'Not sure how it went', cancelled: 'Cancelled', skipped: 'Skipped', waiting: 'Needs you' };

/** What can be done to a job: the same list for its buttons, its menu, its keys and its swipe. */
type Verb = { id: 'run' | 'pause' | 'resume' | 'edit' | 'cancel'; label: string; icon: IconName; key: string; danger?: boolean; run: () => void };

type Props = { state: State; client: HostApi; narrow: boolean; onOpenSession: (uid: string) => void };

/** Scheduled and conditional agent work on this host (server/jobs). */
export function JobsView({ state, client, narrow, onOpenSession }: Props) {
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
    const ok = await askConfirm({ title: `Cancel “${j.name}”?`, body: "It won't run again, and runs waiting their turn are cancelled. A run already talking to an agent finishes.", confirm: 'Cancel job', cancel: 'Keep it', danger: true });
    if (ok) act(j.id, 'cancel');
  };
  const verbs = (j: Job): Verb[] => [
    ...(j.state !== 'cancelled' ? [{ id: 'run' as const, label: 'Run now', icon: 'play' as const, key: 'R', run: () => act(j.id, 'run') }] : []),
    ...(j.state === 'paused'
      ? [{ id: 'resume' as const, label: 'Resume', icon: 'reload' as const, key: 'P', run: () => act(j.id, 'resume') }]
      : ['scheduled', 'waiting'].includes(j.state)
        ? [{ id: 'pause' as const, label: 'Pause', icon: 'pause' as const, key: 'P', run: () => act(j.id, 'pause') }]
        : []),
    ...(editable(j) && j.state !== 'cancelled' ? [{ id: 'edit' as const, label: 'Edit…', icon: 'edit' as const, key: 'E', run: () => setEditing(j) }] : []),
    ...(!isOver(j) ? [{ id: 'cancel' as const, label: 'Cancel job…', icon: 'close' as const, key: 'Delete', danger: true, run: () => void cancel(j) }] : []),
  ];
  const waiting = state.jobs?.waiting ?? [];
  const steady = useSteady(waiting.map((d) => d.runId));
  const uncertain = state.jobs?.uncertain ?? [];
  const running = new Set((state.jobs?.running ?? []).map((r) => r.id));
  const { live, over } = jobGroups(jobs ?? []);
  // What's over is there to look up, not to read past; with nothing else to show, it's the page.
  const [showOver, setShowOver] = useState(false);
  const row = (j: Job) => (
    <JobRow key={j.id} job={j} verbs={verbs(j)} jobs={jobs ?? []} place={j.action.kind === 'launch' && j.action.hostId ? machineOf(j.action.hostId) : null} running={running.has(j.id)} open={open === j.id} onToggle={() => setOpen(open === j.id ? null : j.id)}>
      <JobDetail job={j} runs={runs} verbs={verbs(j)} machineOf={machineOf} canOpen={(uid) => state.windows.some((w) => w.uid === uid)} onOpenSession={onOpenSession} />
    </JobRow>
  );

  return (
    <div className="page jobs-page" data-title="Jobs">
      <PageHead title="Jobs">{jobs?.length !== 0 && <NewButton label="New job" round={narrow} onClick={() => setEditing('new')} />}</PageHead>
      {error && <p className="form-error" role="alert">{error}</p>}
      {editing && <JobEditor job={editing === 'new' ? null : editing} state={state} client={client} jobs={jobs ?? []} onSaved={() => (setEditing(null), reload())} onClose={() => setEditing(null)} />}
      {waiting.length > 0 && (
        <>
          <SectionLabel first count={waiting.length}>
            Needs you
          </SectionLabel>
          <div className="cards requests" {...steady}>
            {waiting.map((d) => (
              <DecisionCard key={d.runId} d={d} client={client} onDone={reload} />
            ))}
          </div>
        </>
      )}
      {uncertain.length > 0 && (
        <>
          <SectionLabel first={!waiting.length}>Not sure how it went</SectionLabel>
          <ul className="rows">
            {uncertain.map((u) => (
              <li key={u.runId} className="row job-unsure">
                <span className="grow" dir="auto">
                  {u.name}
                  <span className="hint">{capital(u.why || 'it may not have arrived')}.</span>
                </span>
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
            <NewButton label="New job" onClick={() => setEditing('new')} />
          }
        />
      )}
      {live.length > 0 && (
        <>
          {(waiting.length > 0 || uncertain.length > 0 || over.length > 0) && <SectionLabel first={!waiting.length && !uncertain.length}>Scheduled</SectionLabel>}
          <ul className="rows jobs-list" data-rove=".job-open">
            {live.map(row)}
          </ul>
        </>
      )}
      {over.length > 0 && (
        <>
          <button className="jobs-over" aria-expanded={showOver || live.length === 0} disabled={live.length === 0} onClick={() => setShowOver(!showOver)}>
            Finished <span className="count">{over.length}</span>
            {live.length > 0 && <Icon name={showOver ? 'chevron-down' : 'chevron-right'} size={14} />}
          </button>
          {(showOver || live.length === 0) && (
            <ul className="rows jobs-list" data-rove=".job-open">
              {over.map(row)}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/** How a job stands, when that's more than "scheduled": one mark, or its next time. */
function JobState({ job: j, running }: { job: Job; running: boolean }) {
  if (running)
    return (
      <span className="job-state run">
        <span className="dot busy" /> Running
      </span>
    );
  if (j.state === 'waiting') return <span className="job-state">Waiting for you</span>;
  if (j.state === 'failed') return <span className="job-state bad">Failed</span>;
  if (j.state === 'paused') return <span className="job-state">Paused</span>;
  if (isOver(j)) return <span className="job-state">{j.state === 'cancelled' ? 'Cancelled' : 'Done'} · {age(j.updatedAt)}</span>;
  const next = nextWords(j);
  return next ? <span className="job-state">{next}</span> : null;
}

/**
 * One job: its name, when it runs, and what's next. What can be done to it is under the pointer
 * (buttons, a right click), a key away on the row (R, P, E, Delete), and on touch in its swipe,
 * its ··· and its detail.
 */
function JobRow({ job: j, verbs, jobs, place, running, open, onToggle, children }: { job: Job; verbs: Verb[]; jobs: Job[]; /** The machine it starts on, when that isn't this one. */ place: string | null; running: boolean; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const quick = verbs.filter((v) => v.id === 'run' || v.id === 'pause' || v.id === 'resume');
  const swipes: SwipeAction[] = quick.map((v) => ({ label: v.label, icon: v.icon, ...(v.id === 'run' ? { tone: 'accent' as const } : {}), run: v.run }));
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const verb = verbs.find((v) => v.key.toLowerCase() === e.key.toLowerCase() || (v.key === 'Delete' && e.key === 'Backspace'));
    if (!verb) return;
    e.preventDefault();
    verb.run();
  };
  const failed = j.lastRun?.state === 'failed' && j.state !== 'failed';
  return (
    <li className={open ? 'open' : undefined}>
      <Swipe actions={swipes}>
        <div className="row job-row" {...(verbs.length ? contextMenu(() => setMenu(true)) : {})}>
          <button ref={main} className="stack job-open" onClick={onToggle} onKeyDown={onKeyDown} aria-expanded={open}>
            <span className="name" dir="auto">{j.name}</span>
            <span className="sub">
              {triggerWords(j.trigger, jobs)}
              {place && ` · on ${place}`}
              {failed && <span className="job-bad"> · Last run failed</span>}
            </span>
            <JobState job={j} running={running} />
          </button>
          {verbs.length > 0 && (
            <span className="job-acts" data-open={menu || undefined}>
              {quick.map((v) => (
                <button key={v.id} className="icon-btn small job-quick" aria-label={`${v.label}: ${j.name}`} data-tip={`${v.label} (${v.key})`} onClick={v.run}>
                  <Icon name={v.icon} size={16} />
                </button>
              ))}
              <button ref={more} className="icon-btn small" aria-label={`${j.name}: more`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
                <Icon name="more" size={16} />
              </button>
              <AhMenu label={j.name} trigger={more} returnFocus={main} open={menu} onOpenChange={setMenu} sheet={!!main.current?.closest('.narrow')} items={dangerApart(verbs.map((v) => ({ id: v.id, label: v.label, onAction: v.run, danger: v.danger, end: <Keycaps keys={[v.key === 'Delete' ? 'Del' : v.key]} /> })))} />
            </span>
          )}
        </div>
      </Swipe>
      {open && children}
    </li>
  );
}

/** What a job does, how it went, and what can be done to it: the row, opened. */
function JobDetail({ job: j, runs, verbs, machineOf, canOpen, onOpenSession }: { job: Job; runs: JobRun[]; verbs: Verb[]; machineOf: (id: string) => string; canOpen: (uid: string) => boolean; onOpenSession: (uid: string) => void }) {
  const a = j.action;
  const starts = a.kind === 'launch' ? a : null;
  const facts = starts
    ? [`Starts ${look(starts.preset).name}`, starts.hostId && `on ${machineOf(starts.hostId)}`, starts.cwd.split('/').filter(Boolean).at(-1), starts.model, starts.effort, starts.worktree && 'its own worktree']
    : [a.kind === 'send' ? 'Messages a session' : 'Asks you first'];
  const says = a.kind === 'launch' ? a.prompt : a.kind === 'send' ? a.text : a.kind === 'decide' ? a.title : '';
  return (
    <div className="job-detail">
      {says && (
        <p className="job-says" dir="auto">
          {says}
        </p>
      )}
      <p className="job-facts" title={starts?.cwd}>
        {facts.filter(Boolean).join(' · ')}
        {j.trigger.kind === 'cron' && !cronWords(j.trigger.expr) && (
          <>
            {' · '}
            <code dir="ltr">{j.trigger.expr}</code>
          </>
        )}
      </p>
      {runs.length > 0 && (
        <ul className="job-runs" aria-label="Runs">
          {runs.slice(0, 10).map((r) => {
            const note = r.error ?? r.outcome.skippedBecause ?? (r.outcome.reply && plainSnippet(r.outcome.reply.split('\n')[0]).slice(0, 140));
            return (
              <li key={r.id}>
                <span className={`job-state ${r.state === 'failed' || r.state === 'uncertain' ? 'bad' : r.state === 'waiting' ? 'ask' : r.state === 'running' ? 'run' : ''}`}>{RUN_WORD[r.state] ?? r.state}</span>
                <span className="job-run-at">
                  {r.startedAt ? age(r.startedAt) : r.scheduledFor ? whenWords(r.scheduledFor) : ''}
                  {r.attempt > 1 ? ` · try ${r.attempt}` : ''}
                </span>
                <span className="job-run-note" dir="auto">
                  {note}
                  {r.outcome.shared && !r.error && <span className="job-run-shared">Answered together with another message</span>}
                </span>
                {/* Only while it's there to open. */}
                {r.sessionUid && canOpen(r.sessionUid) && (
                  <button className="btn small ghost" onClick={() => onOpenSession(r.sessionUid!)}>
                    Open session
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {runs.length === 0 && j.runCount === 0 && <p className="job-facts">It hasn't run yet.</p>}
      {verbs.length > 0 && (
        <div className="job-verbs">
          {verbs.map((v) => (
            <button key={v.id} className={`btn small ${v.danger ? 'ghost danger' : ''}`} onClick={v.run}>
              {v.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
