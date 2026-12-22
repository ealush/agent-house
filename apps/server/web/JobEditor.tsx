// New and Edit Job (as the app's JobEditor): what it does (start an agent, message a session,
// or ask you first and then do one of those), when (now, at a time, every day, weekdays, on a
// schedule, after another job, when a session settles, only when you run it), and how it runs
// (retries, a time limit, a cap on runs, notifications, recovery, a dangerous mode allowed).
import { useEffect, useId, useRef, useState } from 'react';
import type { ExecutionHost, HostApi, Job, State } from './api.ts';
import { catalogOf, effortsFor, fitting } from './presets.ts';
import { errorText } from './errors.ts';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { MachineSelect } from './MachineSelect.tsx';
import { HOSTS_PAGE, JOBS_THERE, machinesOf } from './machines.ts';
import { folderOn, lastPlace, onMachine } from './newPlace.ts';
import { draftFromJob, draftRequest, emptyDraft, missing, type JobDraft } from './jobDraft.ts';

const toast = (text: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: text }));

const WHEN: Array<[JobDraft['when'], string]> = [
  ['now', 'Now'],
  ['at', 'At a time'],
  ['daily', 'Every day'],
  ['weekdays', 'Weekdays'],
  ['cron', 'On a schedule'],
  ['after', 'After another job'],
  ['session', 'When a session settles'],
  ['manual', 'Only when I run it'],
];

/** Whether the form can say this job (its trigger and action); the others are shown, not edited. */
export const editable = (job: Job) => draftFromJob(job) !== null;

export function JobEditor({ job, state, client, jobs, onSaved, onClose }: { job: Job | null; state: State; client: HostApi; jobs: Job[]; onSaved: () => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  useEffect(() => dialog.current?.showModal(), []);
  const sessions = state.windows.filter((w) => w.agent && (!w.host || w.host === state.hostname));
  const others = jobs.filter((j) => j.id !== job?.id);
  const agentsOn = (m: ExecutionHost | undefined) => catalogOf(state, m).filter((p) => p.available && !p.hidden && p.command && p.id !== 'shell');
  const [d, setDraft] = useState<JobDraft>(() => (job && draftFromJob(job)) || emptyDraft(agentsOn(undefined)[0]?.id ?? '', state.windows.find((w) => w.agent && !w.runsOn)?.cwd ?? '~'));
  const set = (patch: Partial<JobDraft>) => setDraft((x) => ({ ...x, ...patch }));
  // Where it starts: this ah, or a machine joined to it, with what that one can run.
  const machines = machinesOf(state, JOBS_THERE);
  // A job may name this ah itself by its id, as one added from a session on another machine does. With
  // no machine joined any more, only the list of them says which id that is.
  useEffect(() => {
    if (!d.machine || machines.some((m) => m.kind === 'runner' && m.id === d.machine)) return;
    const mine = (hosts: Array<{ id: string; kind: string }>) => hosts.some((h) => h.kind === 'local' && h.id === d.machine) && setDraft((x) => (x.machine === d.machine ? { ...x, machine: '' } : x));
    if (machines.length) return void mine(machines);
    if ((state.features?.multiHostExecution ?? 0) >= HOSTS_PAGE) void client.houseHosts().then((r) => mine(r.hosts), () => {});
  }, [d.machine, machines.length]);
  const machine = machines.find((m) => m.kind === 'runner' && m.id === d.machine);
  const agents = agentsOn(machine);
  async function toMachine(id: string) {
    const to = machines.find((m) => (m.kind === 'local' ? '' : m.id) === id);
    // This ah is there to go back to when no other is left.
    if (!to && id) return;
    const hub = machines.find((m) => m.kind === 'local')?.id ?? '';
    const from = { machine: d.machine || hub, cwd: d.cwd };
    const there = agentsOn(id ? to : undefined);
    // What that machine's agent doesn't have goes back to its default.
    const same = there.find((p) => p.id === d.preset);
    const c = same && fitting(same, { mode: d.mode ?? undefined, model: d.model ?? undefined, effort: d.effort ?? undefined }, state.presets.find((p) => p.id === d.preset)).choice;
    set({ machine: id, preset: same?.id ?? there[0]?.id ?? '', model: c?.model ?? null, effort: c?.effort ?? null, mode: c?.mode ?? null });
    const folders = await lastPlace(client, d.cwd).then((p) => p.folders, () => ({}));
    const cwd = await folderOn(id || hub, from, folders, id ? onMachine(client, id) : client, to?.roots ?? []);
    // Unless you've typed another, or picked another machine, meanwhile.
    setDraft((x) => (x.machine === id && x.cwd === from.cwd ? { ...x, cwd } : x));
  }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preset = agents.find((p) => p.id === d.preset);
  const efforts = preset ? effortsFor(preset, preset.models?.find((m) => m.id === d.model)) : [];
  const dangerous = !!preset?.modes?.find((m) => m.id === d.mode)?.dangerous;
  const title = job ? 'Edit job' : 'New job';
  const needsLaunch = d.kind === 'launch' || (d.kind === 'decide' && d.followUp === 'launch');
  const lack = needsLaunch && d.machine && !machine ? 'Choose a machine: the one it started on isn’t in this House any more.' : missing(d);
  const needsSend = d.kind === 'send' || (d.kind === 'decide' && d.followUp === 'send');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (lack) return;
    setSaving(true);
    setError(null);
    try {
      const body = draftRequest({ ...d, cwd: d.machine ? d.cwd : d.cwd.trim().replace(/^~(?=\/|$)/, state.home) });
      const saved = job ? await client.updateJob(job.id, body) : await client.createJob(body);
      if (!job && d.when === 'now') await client.jobVerb(saved.id, 'run');
      toast(job ? `Saved “${saved.name}”` : `Added “${saved.name}”`);
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  }

  const ids = useId();
  // Its label apart from it (for=), so the label says only its name, not every option too.
  const choose = (label: string, value: string, onChange: (v: string) => void, options: Array<[string, string]>) => (
    <div className="field">
      <label htmlFor={`${ids}${label}`}>{label}</label>
      <select id={`${ids}${label}`} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
  const sessionOptions = (value: string): Array<[string, string]> => [['', 'Choose…'], ...sessions.map((w): [string, string] => [w.uid, w.title]), ...(value && !sessions.some((w) => w.uid === value) ? [[value, value] as [string, string]] : [])];
  const count = (label: string, value: number, max: number, onChange: (n: number) => void, hint: string) => (
    <div className="field job-count">
      <label htmlFor={`${ids}${label}`}>{label}</label>
      <input id={`${ids}${label}`} type="number" inputMode="numeric" min={0} max={max} value={value} onChange={(e) => onChange(Math.max(0, Math.min(max, Math.floor(Number(e.target.value) || 0))))} />
      <small className="hint">{hint}</small>
    </div>
  );
  const toggle = (label: string, on: boolean, onChange: (v: boolean) => void) => (
    <label className="check">
      <input type="checkbox" switch="" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );

  return (
    <dialog ref={dialog} className="dialog new-session job-editor" aria-label={title} {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <form onSubmit={(e) => void save(e)}>
        <header className="ns-head">
          <h2>{title}</h2>
        </header>
        <fieldset className="job-section">
          {choose('Does', d.kind, (v) => set({ kind: v as JobDraft['kind'] }), [
            ['launch', 'Start an agent'],
            ['send', 'Message a session'],
            ['decide', 'Ask me first'],
          ])}
          <div className="field">
            <label htmlFor={`${ids}Name`}>Name</label>
            <input id={`${ids}Name`} value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="Nightly tests" maxLength={120} />
          </div>
        </fieldset>

        {d.kind === 'decide' && (
          <fieldset className="job-section">
            <legend>Your decision</legend>
            <div className="field">
              <label htmlFor={`${ids}What to ask you`}>What to ask you</label>
              <input id={`${ids}What to ask you`} value={d.title} onChange={(e) => set({ title: e.target.value })} placeholder="Deploy to staging?" />
            </div>
            <div className="field">
              <label htmlFor={`${ids}More about it`}>More about it</label>
              <textarea id={`${ids}More about it`} value={d.body} onChange={(e) => set({ body: e.target.value })} rows={2} placeholder="Optional" />
            </div>
            {choose('If you go ahead', d.followUp, (v) => set({ followUp: v as JobDraft['followUp'] }), [
              ['launch', 'Start an agent'],
              ['send', 'Message a session'],
              ['none', 'Nothing else'],
            ])}
            <p className="hint">It waits in your Inbox until you answer.</p>
          </fieldset>
        )}

        {needsLaunch && (
          <fieldset className="job-section">
            <legend>{d.kind === 'decide' ? 'Then start' : 'Start'}</legend>
            {(machines.length > 0 || !!d.machine) && (
              <div className="field">
                <label htmlFor={`${ids}Machine`}>Machine</label>
                <MachineSelect id={`${ids}Machine`} machines={machines} value={d.machine} onChange={(id) => void toMachine(id)} />
              </div>
            )}
            {choose('Agent', d.preset, (v) => set({ preset: v, model: null, effort: null, mode: null }), agents.map((p) => [p.id, p.name]))}
            <div className="field">
              <label htmlFor={`${ids}Folder`}>Folder</label>
              <input id={`${ids}Folder`} value={d.cwd} onChange={(e) => set({ cwd: e.target.value })} placeholder="~/code/project" autoCapitalize="off" spellCheck={false} />
            </div>
            <div className="field">
              <label htmlFor={`${ids}What to ask`}>What to ask</label>
              <textarea id={`${ids}What to ask`} value={d.prompt} onChange={(e) => set({ prompt: e.target.value })} rows={3} placeholder="Run the test suite and fix what fails." />
            </div>
            {!!preset?.models?.length && choose('Model', d.model ?? '', (v) => set({ model: v || null, effort: null }), [['', 'Default'], ...preset.models.map((m): [string, string] => [m.id, m.name])])}
            {efforts.length > 0 && choose('Effort', d.effort ?? '', (v) => set({ effort: v || null }), [['', 'Default'], ...efforts.map((e): [string, string] => [e, e[0].toUpperCase() + e.slice(1)])])}
            {!!preset?.modes?.length && choose('Permissions', d.mode ?? '', (v) => set({ mode: v || null }), [['', 'Default'], ...preset.modes.map((m): [string, string] => [m.id, m.name])])}
            {toggle('Its own worktree', d.worktree, (v) => set({ worktree: v }))}
          </fieldset>
        )}

        {needsSend && (
          <fieldset className="job-section">
            <legend>{d.kind === 'decide' ? 'Then send' : 'Send'}</legend>
            {choose('Session', d.target, (v) => set({ target: v }), sessionOptions(d.target))}
            <div className="field">
              <label htmlFor={`${ids}Message`}>Message</label>
              <textarea id={`${ids}Message`} value={d.text} onChange={(e) => set({ text: e.target.value })} rows={2} placeholder="Pull main and rerun the checks." />
            </div>
          </fieldset>
        )}

        <fieldset className="job-section">
          <legend>When</legend>
          {choose('When', d.when, (v) => set({ when: v as JobDraft['when'] }), WHEN.filter(([k]) => (k !== 'now' || !job) && (k !== 'after' || others.length > 0 || d.when === 'after') && (k !== 'session' || sessions.length > 0 || d.when === 'session')))}
          {d.when === 'at' && (
            <div className="field">
              <label htmlFor={`${ids}Date`}>Date</label>
              <input id={`${ids}Date`} type="datetime-local" value={d.at} onChange={(e) => set({ at: e.target.value })} />
            </div>
          )}
          {(d.when === 'daily' || d.when === 'weekdays') && (
            <div className="field">
              <label htmlFor={`${ids}Time`}>Time</label>
              <input id={`${ids}Time`} type="time" value={d.time} onChange={(e) => set({ time: e.target.value })} />
            </div>
          )}
          {d.when === 'cron' && (
            <div className="field">
              <label htmlFor={`${ids}Schedule`}>Schedule</label>
              <input id={`${ids}Schedule`} className="mono" value={d.cron} onChange={(e) => set({ cron: e.target.value })} placeholder="0 9 * * 1-5" autoCapitalize="off" spellCheck={false} />
              <small className="hint">Minute, hour, day, month, weekday ({d.tz}).</small>
            </div>
          )}
          {d.when === 'after' && (
            <>
              {choose('After', d.afterJob, (v) => set({ afterJob: v }), [['', 'Choose…'], ...others.map((j): [string, string] => [j.id, j.name])])}
              {choose('When it', d.afterOn, (v) => set({ afterOn: v as JobDraft['afterOn'] }), [
                ['success', 'Succeeds'],
                ['failure', 'Fails'],
                ['any', 'Ends either way'],
              ])}
            </>
          )}
          {d.when === 'session' && (
            <>
              {choose('Session it waits on', d.sessionUid, (v) => set({ sessionUid: v }), sessionOptions(d.sessionUid))}
              {choose('When it', d.sessionOn, (v) => set({ sessionOn: v as JobDraft['sessionOn'] }), [
                ['idle', 'Finishes a turn'],
                ['ended', 'Ends'],
                ...(d.sessionOn === 'waiting' ? [['waiting', 'Needs you'] as [string, string]] : []),
                ...(d.sessionOn === 'stalled' ? [['stalled', 'Stalls'] as [string, string]] : []),
              ])}
            </>
          )}
        </fieldset>

        <fieldset className="job-section">
          <legend>How it runs</legend>
          <div className="job-counts">
            {count('Retries', d.retries, 10, (n) => set({ retries: n }), d.retries ? `Tries again ${d.retries} time${d.retries === 1 ? '' : 's'}` : 'No retries')}
            {count('Time limit (min)', d.timeoutMinutes, 1440, (n) => set({ timeoutMinutes: n }), d.timeoutMinutes ? `Fails after ${d.timeoutMinutes} min` : 'No time limit')}
            {count('Stops after (runs)', d.maxRuns, 1000, (n) => set({ maxRuns: n }), d.maxRuns ? `Stops after ${d.maxRuns} run${d.maxRuns === 1 ? '' : 's'}` : 'Runs every time')}
          </div>
          {toggle('Done once the agent has the message', d.untilDelivered, (v) => set({ untilDelivered: v }))}
          {toggle('Tell my devices when it finishes', d.notify, (v) => set({ notify: v }))}
          {toggle('Keep the agent going through limits', d.autoRecover, (v) => set({ autoRecover: v }))}
          {dangerous && toggle('Allow a mode that skips permissions', d.allowDangerous, (v) => set({ allowDangerous: v }))}
        </fieldset>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <span className="hint job-missing" role="status">
            {lack ?? ''}
          </span>
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!!lack || saving}>
            {job ? 'Save' : d.when === 'now' ? 'Start' : 'Schedule'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
