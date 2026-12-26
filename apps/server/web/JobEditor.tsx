// New and Edit Job, read as a sentence: what to ask, in which project, when. Its
// name (from what it says unless you give one), the agent, how it runs and the rest wait in one Options row, which says
// only what differs from the defaults. It can also message a session, or ask you first and then
// do one of those (the choice beside the title).
import { useEffect, useId, useRef, useState } from 'react';
import type { ExecutionHost, HostApi, Job, State } from './api.ts';
import { catalogOf, effortsFor } from './presets.ts';
import { fitting } from './presetFitting.ts';
import { errorText } from './errors.ts';
import { Icon } from './icons.tsx';
import { cronWords } from './jobWords.ts';
import { knownProjects, projectName } from './spaceProjects.ts';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { MachineSelect } from './MachineSelect.tsx';
import { HOSTS_PAGE, JOBS_THERE, machinesOf } from './machines.ts';
import { folderOn, lastPlace, onMachine } from './newPlace.ts';
import { draftFromJob, draftRequest, emptyDraft, missing, shownName, type JobDraft } from './jobDraft.ts';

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
  // On what it asks: the first thing to say, not the choice beside the title.
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLElement>('form .job-line :is(textarea, input)')?.focus();
  }, []);
  const sessions = state.windows.filter((w) => w.agent && (!w.host || w.host === state.hostname));
  const others = jobs.filter((j) => j.id !== job?.id);
  const agentsOn = (m: ExecutionHost | undefined) => catalogOf(state, m).filter((p) => p.available && !p.hidden && p.command && p.id !== 'shell');
  const [d, setDraft] = useState<JobDraft>(() => (job && draftFromJob(job)) || emptyDraft(agentsOn(undefined)[0]?.id ?? '', state.windows.find((w) => w.agent && !w.runsOn)?.projectPath ?? '~'));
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
  /** The folder being found on the machine just picked: a job started meanwhile waits for it. */
  const finding = useRef<{ machine: string; from: string; folder: Promise<string> } | null>(null);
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
    const folder = lastPlace(client, d.cwd).then((p) => p.folders, () => ({})).then((folders) => folderOn(id || hub, from, folders, id ? onMachine(client, id) : client, to?.roots ?? []));
    const mine = { machine: id, from: from.cwd, folder };
    finding.current = mine;
    const cwd = await folder;
    if (finding.current === mine) finding.current = null;
    // Unless you've typed another, or picked another machine, meanwhile.
    setDraft((x) => (x.machine === id && x.cwd === from.cwd ? { ...x, cwd } : x));
  }
  /** Its folder typed, for one no session is in yet. */
  const [typing, setTyping] = useState(false);
  // The projects it can work in, by name: where sessions and other jobs are on that machine.
  const onIt = (id: string | undefined) => (id ?? '') === d.machine;
  const listed = knownProjects(
    [
      ...state.windows.filter((w) => onIt(w.runsOn?.id)).map((w) => w.projectPath),
      ...jobs.map((j) => (j.action.kind === 'launch' && onIt(j.action.hostId ?? undefined) ? j.action.cwd : null)),
    ],
    '/dev/null',
  );
  const here = d.cwd.trim();
  const projects = here && !typing && !listed.includes(here) ? [here, ...listed] : listed;
  // Two of one name say whose they are.
  const nameOf = (path: string) => {
    const name = path === '~' ? 'Home' : projectName(path);
    return projects.filter((x) => projectName(x) === projectName(path)).length > 1 ? `${name} (${path.split('/').filter(Boolean).at(-2) ?? path})` : name;
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preset = agents.find((p) => p.id === d.preset);
  const efforts = preset ? effortsFor(preset, preset.models?.find((m) => m.id === d.model)) : [];
  const dangerous = !!preset?.modes?.find((m) => m.id === d.mode)?.dangerous;
  const title = job ? 'Edit job' : 'New job';
  const needsLaunch = d.kind === 'launch' || (d.kind === 'decide' && d.followUp === 'launch');
  const gone = needsLaunch && d.machine && !machine ? 'Choose a machine: the one it started on isn’t in this House any more.' : null;
  const lack = gone ?? missing(d);
  const needsSend = d.kind === 'send' || (d.kind === 'decide' && d.followUp === 'send');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (lack) return;
    setSaving(true);
    setError(null);
    try {
      const f = finding.current;
      const cwd = f && f.machine === d.machine && f.from === d.cwd ? await f.folder : d.cwd;
      const body = draftRequest({ ...d, cwd: d.machine ? cwd : cwd.trim().replace(/^~(?=\/|$)/, state.home) });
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
  /** A choice inside a line of the sentence: its name for a screen reader alone. */
  const pick = (label: string, value: string, onChange: (v: string) => void, options: Array<[string, string]>) => (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
  const sessionOptions = (value: string): Array<[string, string]> => [['', 'Choose…'], ...sessions.map((w): [string, string] => [w.uid, w.title]), ...(value && !sessions.some((w) => w.uid === value) ? [[value, value] as [string, string]] : [])];
  const count = (label: string, value: number, max: number, onChange: (n: number) => void) => (
    <div className="field job-count">
      <label htmlFor={`${ids}${label}`}>{label}</label>
      <input id={`${ids}${label}`} type="number" inputMode="numeric" min={0} max={max} value={value || ''} placeholder="None" onChange={(e) => onChange(Math.max(0, Math.min(max, Math.floor(Number(e.target.value) || 0))))} />
    </div>
  );
  const toggle = (label: string, on: boolean, onChange: (v: boolean) => void) => (
    <label className="check">
      <input type="checkbox" switch="" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );

  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  // What isn't as it would be by itself, for the closed Options row.
  const chosen = [
    d.name.trim() && `“${d.name.trim()}”`,
    ...(needsLaunch
      ? [
          d.preset !== agents[0]?.id && preset?.name,
          d.model && (preset?.models?.find((m) => m.id === d.model)?.name ?? d.model),
          d.effort && `${d.effort[0].toUpperCase()}${d.effort.slice(1)} effort`,
          d.mode && (preset?.modes?.find((m) => m.id === d.mode)?.name ?? d.mode),
          d.worktree && 'Own worktree',
        ]
      : []),
    d.retries && plural(d.retries, 'retry').replace('retrys', 'retries'),
    d.timeoutMinutes && `${d.timeoutMinutes} min limit`,
    d.maxRuns && `Stops after ${plural(d.maxRuns, 'run')}`,
    d.untilDelivered && "Doesn't wait for the agent",
    d.notify && 'Tells you',
    d.autoRecover && 'Goes on through limits',
  ].filter(Boolean);
  const kinds: Array<[string, string]> = [
    ['launch', 'Starts an agent'],
    ['send', 'Messages a session'],
    ['decide', 'Asks me first'],
  ];

  return (
    <dialog ref={dialog} className="dialog new-session job-editor" aria-label={title} {...dialogProps}>
      <SheetBar onClose={dismiss} title={title} />
      <form onSubmit={(e) => void save(e)}>
        <header className="ns-head">
          <h2 className="in-bar">{title}</h2>
          <span className="job-kind">{pick('Does', d.kind, (v) => set({ kind: v as JobDraft['kind'] }), kinds)}</span>
        </header>

        {d.kind === 'decide' && (
          <>
            <div className="job-line">
              <span className="job-word">Question</span>
              <input aria-label="What to ask you" autoFocus value={d.title} onChange={(e) => set({ title: e.target.value })} placeholder="Deploy to staging?" />
            </div>
            <div className="job-line">
              <span className="job-word">Details</span>
              <textarea aria-label="More about it" value={d.body} onChange={(e) => set({ body: e.target.value })} rows={2} placeholder="Optional" />
            </div>
            <div className="job-line">
              <span className="job-word">Then</span>
              {pick('If you go ahead', d.followUp, (v) => set({ followUp: v as JobDraft['followUp'] }), [
                ['launch', 'start an agent'],
                ['send', 'message a session'],
                ['none', 'nothing else'],
              ])}
            </div>
          </>
        )}

        {needsLaunch && (
          <>
            <div className="job-line job-ask">
              <span className="job-word">Ask</span>
              <textarea aria-label="What to ask" value={d.prompt} onChange={(e) => set({ prompt: e.target.value })} rows={3} placeholder="Run the test suite and fix what fails." />
            </div>
            <div className="job-line">
              <span className="job-word">In</span>
              {pick('Project', typing ? '' : here, (v) => (v ? (setTyping(false), set({ cwd: v })) : setTyping(true)), [...projects.map((x): [string, string] => [x, nameOf(x)]), ['', 'Another folder…']])}
              {(machines.length > 0 || !!d.machine) && (
                <>
                  <span className="job-word">on</span>
                  <MachineSelect id={`${ids}Machine`} machines={machines} value={d.machine} onChange={(id) => void toMachine(id)} />
                </>
              )}
              {typing && <input aria-label="Folder" autoFocus value={d.cwd} onChange={(e) => set({ cwd: e.target.value })} placeholder="~/code/project" autoCapitalize="off" spellCheck={false} />}
            </div>
          </>
        )}

        {needsSend && (
          <>
            <div className="job-line">
              <span className="job-word">To</span>
              {pick('Session', d.target, (v) => set({ target: v }), sessionOptions(d.target))}
            </div>
            <div className="job-line">
              <span className="job-word">Say</span>
              <textarea aria-label="Message" value={d.text} onChange={(e) => set({ text: e.target.value })} rows={2} placeholder="Pull main and rerun the checks." />
            </div>
          </>
        )}

        <div className="job-line">
          <span className="job-word">Runs</span>
          {pick('When', d.when, (v) => set({ when: v as JobDraft['when'] }), WHEN.filter(([k]) => (k !== 'now' || !job) && (k !== 'after' || others.length > 0 || d.when === 'after') && (k !== 'session' || sessions.length > 0 || d.when === 'session')))}
          {d.when === 'at' && <input aria-label="Date" type="datetime-local" value={d.at} onChange={(e) => set({ at: e.target.value })} />}
          {(d.when === 'daily' || d.when === 'weekdays') && (
            <>
              <span className="job-word">at</span>
              <input aria-label="Time" type="time" value={d.time} onChange={(e) => set({ time: e.target.value })} />
            </>
          )}
          {d.when === 'cron' && (
            <>
              <input aria-label="Schedule" className="mono" value={d.cron} onChange={(e) => set({ cron: e.target.value })} placeholder="0 9 * * 1-5" autoCapitalize="off" spellCheck={false} />
              <small className="hint" aria-live="polite">{cronWords(d.cron) ?? 'Minute, hour, day, month, weekday'} ({d.tz.split('/').at(-1)!.replaceAll('_', ' ')} time)</small>
            </>
          )}
          {d.when === 'after' && (
            <>
              {pick('After', d.afterJob, (v) => set({ afterJob: v }), [['', 'Choose…'], ...others.map((j): [string, string] => [j.id, j.name])])}
              {pick('When it', d.afterOn, (v) => set({ afterOn: v as JobDraft['afterOn'] }), [
                ['success', 'succeeds'],
                ['failure', 'fails'],
                ['any', 'ends either way'],
              ])}
            </>
          )}
          {d.when === 'session' && (
            <>
              {pick('Session it waits on', d.sessionUid, (v) => set({ sessionUid: v }), sessionOptions(d.sessionUid))}
              {pick('When it', d.sessionOn, (v) => set({ sessionOn: v as JobDraft['sessionOn'] }), [
                ['idle', 'finishes a turn'],
                ['ended', 'ends'],
                ...(d.sessionOn === 'waiting' ? [['waiting', 'needs you'] as [string, string]] : []),
                ...(d.sessionOn === 'stalled' ? [['stalled', 'stalls'] as [string, string]] : []),
              ])}
            </>
          )}
        </div>

        <details className="job-more-options">
          <summary>
            <Icon name="chevron-right" size={14} /> Options
            {chosen.length > 0 && <span className="job-chosen">{chosen.join(' · ')}</span>}
          </summary>
          <fieldset className="job-section" aria-label="Options">
            {/* It names itself by what it says unless you do. */}
            <div className="field">
              <label htmlFor={`${ids}Name`}>Name</label>
              <input id={`${ids}Name`} value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={shownName(d) === 'Job' ? 'From what you ask' : shownName(d)} dir="auto" maxLength={120} />
            </div>
            {needsLaunch && (
              <>
                <div className="job-counts">
                  {choose('Agent', d.preset, (v) => set({ preset: v, model: null, effort: null, mode: null }), agents.map((p) => [p.id, p.name]))}
                  {!!preset?.models?.length && choose('Model', d.model ?? '', (v) => set({ model: v || null, effort: null }), [['', 'Default'], ...preset.models.map((m): [string, string] => [m.id, m.name])])}
                  {efforts.length > 0 && choose('Effort', d.effort ?? '', (v) => set({ effort: v || null }), [['', 'Default'], ...efforts.map((e): [string, string] => [e, e[0].toUpperCase() + e.slice(1)])])}
                  {!!preset?.modes?.length && choose('Permissions', d.mode ?? '', (v) => set({ mode: v || null }), [['', 'Default'], ...preset.modes.map((m): [string, string] => [m.id, m.name])])}
                </div>
                {dangerous && toggle('Allow a mode that skips permissions', d.allowDangerous, (v) => set({ allowDangerous: v }))}
                {toggle('Its own worktree', d.worktree, (v) => set({ worktree: v }))}
              </>
            )}
            {toggle('Tell my devices when it finishes', d.notify, (v) => set({ notify: v }))}
            {toggle('Keep the agent going through limits', d.autoRecover, (v) => set({ autoRecover: v }))}
            {toggle("Don't wait for the agent: the job is done once this is sent", d.untilDelivered, (v) => set({ untilDelivered: v }))}
            <div className="job-counts">
              {count('Retries', d.retries, 10, (n) => set({ retries: n }))}
              {count('Time limit (min)', d.timeoutMinutes, 1440, (n) => set({ timeoutMinutes: n }))}
              {count('Stops after (runs)', d.maxRuns, 1000, (n) => set({ maxRuns: n }))}
            </div>
          </fieldset>
        </details>

        {gone && <p className="hint">{gone}</p>}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {/* Why it can't start yet: on the button, and said to a screen reader; the empty field shows it. */}
          <span className="sr-only" role="status">
            {lack ?? ''}
          </span>
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <button type="submit" className="btn primary" title={lack ?? undefined} disabled={!!lack || saving}>
            {job ? 'Save' : d.when === 'now' ? 'Start' : 'Schedule'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
