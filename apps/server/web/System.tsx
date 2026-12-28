import { useEffect, useState, useSyncExternalStore } from 'react';
import { api, ApiError, deviceName, type DesktopStatus, type HooksStatus, type HostVersion, type HouseMachine, type LastUpdate, type LoggingStatus, type UpdateCheck } from './api.ts';
import { clientLog, type Window } from './clientLog.ts';
import { asJsonl, lastMinutes } from './clientLogBundle.ts';
import { copyText } from './selection.ts';
import { askConfirm, showError } from './ask.tsx';
import { restartServer } from './restartServer.ts';
import { clearUploads, rebuildServer } from './settingsNodes.ts';
import { age, look } from './agents.ts';
import { SettingRow } from './SettingRow.tsx';
import { RoomWait, useRoom } from './loadingStates.tsx';

// Settings → System: host-level actions. A restart bounces the daemon while
// tmux and the sessions keep running; this page reconnects on its own.
// Rebuild and restart also deletes dist and builds the UI from this checkout first.
export function SystemPanel() {
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<'restart' | 'rebuild' | null>(null);
  const [uploadsNote, setUploadsNote] = useState<string | null>(null);
  /** A rebuild's build that failed: its output, as the app shows it (the server wasn't restarted). */
  const [buildLog, setBuildLog] = useState<string | null>(null);

  async function restart() {
    setBusy(true);
    if (await restartServer()) setPhase('restart');
    setBusy(false);
  }

  async function rebuild() {
    setBusy(true);
    setBuildLog(null);
    const ok = await rebuildServer(() => setPhase('rebuild'), setBuildLog);
    setPhase(ok ? 'restart' : null);
    setBusy(false);
  }

  async function clear() {
    setBusy(true);
    setUploadsNote(null);
    const note = await clearUploads();
    if (note) setUploadsNote(note);
    setBusy(false);
  }

  return (
    <div className="system-panels">
      <VersionCard />
      <div className="sec-card">
        <h2>Server</h2>
        {phase === 'restart' && <p className="panel-msg">Restarting… this page reconnects when the server is back.</p>}
        {phase === 'rebuild' && <p className="panel-msg">Clearing the old build and rebuilding… the server restarts when the build finishes, and this page reconnects.</p>}
        {buildLog !== null && (
          <div className="build-failed" role="alert">
            <p className="form-error">The build failed; the server wasn't restarted.</p>
            <pre className="build-log" tabIndex={0} aria-label="The build's output">
              {buildLog}
            </pre>
          </div>
        )}
        <div className="system-actions">
          <button className="btn" disabled={busy || phase !== null} onClick={() => void restart()}>
            Restart server
          </button>
          <button className="btn" disabled={busy || phase !== null} onClick={() => void rebuild()}>
            Rebuild and restart
          </button>
          <button className="btn" title="Load the app again on this device" onClick={() => window.location.reload()}>
            Reload page
          </button>
        </div>
        <SettingRow name="Uploads folder" sub={uploadsNote ?? 'Pasted and dropped files, in ~/.cache/ah/uploads'}>
          <button className="btn" aria-label="Clear uploads folder" disabled={busy || phase !== null} onClick={() => void clear()}>
            Clear…
          </button>
        </SettingRow>
      </div>
      <HooksCard />
      <DesktopCard />
      <DeveloperCard />
    </div>
  );
}

/** Why a card stays away (useRoom): null while it's being read, 'none' when this host has no such thing, false when it couldn't be read. */
type Gone = null | 'none' | false;
const noSuch = (e: unknown): Gone => (e instanceof ApiError && e.status === 404 ? 'none' : false);

/** Is the last update's watchdog still deciding? */
const watching = (u: LastUpdate | null | undefined) => u?.phase === 'restarting' || u?.phase === 'failed';

/**
 * How the last update went, when it's worth saying: still being checked, or undone and why.
 * An update that took says nothing more than the version above it.
 */
function LastUpdateNote({ update }: { update: LastUpdate | null | undefined }) {
  if (!update || update.phase === 'updated') return null;
  const short = (sha: string) => sha.slice(0, 8);
  if (watching(update)) return <p className="panel-msg">Updating to {short(update.to)}: waiting for the new server to start…</p>;
  const said =
    update.phase === 'rolled_back'
      ? `The update to ${short(update.to)} didn't start, so ah went back to ${short(update.from)}, which runs again.`
      : update.phase === 'rollback_failed'
        ? `The update to ${short(update.to)} didn't start, and going back to ${short(update.from)} didn't finish either.`
        : `The update to ${short(update.to)} was interrupted before it said whether the new server started.`;
  // The reason's first line is the gist (Prisma's code, a timeout); the rest and ah's log are details.
  const [gist, ...more] = (update.reason ?? '').split('\n');
  return (
    <>
      <p className="warn" role="status">
        {said} {gist && <>Why: {gist}</>}
      </p>
      {update.phase === 'rollback_failed' && (
        <p className="hint">
          On the host, <code>journalctl --user -u ah</code> says what ah is doing.
        </p>
      )}
      {(more.join('').trim() || update.log) && (
        <details className="update-why">
          <summary>What it said</summary>
          <pre>{[more.join('\n').trim(), update.log].filter(Boolean).join('\n\n')}</pre>
        </details>
      )}
    </>
  );
}

/** Still on its way: the hub restarting, or a machine asked and not back to say how it went. */
const houseBusy = (v: HostVersion | null) =>
  !!v?.house && (v.house.hub === 'updating' || !!v.hosts?.some((h) => h.update && (h.update.phase === 'asked' || h.update.phase === 'updating' || (h.update.phase === 'waiting' && h.online))));

/** One joined machine: the commit it runs, against the hub's, and how its part of the last House update went. */
function MachineRow({ host, goal, house }: { host: HouseMachine; goal: string; house: HostVersion['house'] }) {
  const short = (sha: string) => sha.slice(0, 8);
  const runs = host.commit ? short(host.commit) : (host.version ?? 'an unknown version');
  const current = host.commit === goal;
  const u = house ? host.update : null;
  const hubFailed = house?.hub === 'failed';
  const said = !u || hubFailed
    ? current
      ? 'Up to date.'
      : `Behind.${host.online ? '' : ' Away: it updates when it’s back.'}`
    : {
        waiting: host.online ? 'Waiting for this machine to finish updating.' : 'Away: it updates when it’s back.',
        asked: 'Asked to update: installing and building…',
        updating: 'Restarting into the update…',
        updated: `Updated to ${short(house!.to)}.`,
        refused: `Refused: ${u.reason ?? 'it said no.'}`,
        failed: `Its update failed${u.code === 'build_failed' ? ' to build, so it runs what it ran' : ''}.`,
        rolled_back: `Its new server didn’t start, so it went back to ${runs}.`,
        by_hand: u.reason ?? 'Update it by hand there once.',
      }[u.phase];
  const bad = !!u && !hubFailed && (u.phase === 'failed' || u.phase === 'rolled_back' || u.phase === 'refused');
  const [gist, ...more] = bad && u!.phase !== 'refused' ? (u!.reason ?? '').split('\n') : [];
  return (
    <li className="house-machine" data-host={host.id}>
      <span className="house-machine-name">{host.name}</span> <span className="mono">{runs}</span>
      {!host.online && <span className="hint"> · away</span>}
      {host.updates === false && <span className="hint"> · updated by hand only</span>}
      <div className={bad ? 'warn' : 'hint'} role={bad ? 'status' : undefined}>
        {said} {gist && <>Why: {gist}</>}
      </div>
      {more.join('').trim() && (
        <details className="update-why">
          <summary>What it said</summary>
          <pre>{more.join('\n').trim()}</pre>
        </details>
      )}
    </li>
  );
}

/**
 * The checkout this host runs, and an update from GitHub (server/update.ts): its main, when
 * it still speaks this API, built and restarted into, and undone when it doesn't start
 * (serverUpdate 2, `lastUpdate`). Hosts before `serverUpdate` show nothing.
 */
function VersionCard() {
  const [version, setVersion] = useState<HostVersion | null>(null);
  const [gone, setGone] = useState<Gone>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [phase, setPhase] = useState<'checking' | 'updating' | 'restarting' | 'current' | null>(null);
  useEffect(() => {
    api.hostVersion().then(setVersion).catch((e) => setGone(noSuch(e)));
  }, []);
  // While an update's watchdog decides (this page may have reloaded into the new server, or
  // the old one again), read the version until it says how it went; on a hub, until every
  // machine here has said too.
  const deciding = phase === 'restarting' || watching(version?.lastUpdate) || houseBusy(version);
  useEffect(() => {
    if (!deciding) return;
    const id = setInterval(() => {
      api
        .hostVersion()
        .then((v) => {
          setVersion(v);
          if (!watching(v.lastUpdate) && !houseBusy(v) && (v.lastUpdate || v.house)) {
            setPhase(null);
            setCheck(null);
          }
        })
        .catch(() => {}); // restarting: not answering yet
    }, 2000);
    return () => clearInterval(id);
  }, [deciding]);
  const room = useRoom('system.version', version ?? gone, [140, 128]);
  if (!version)
    return room.height ? (
      <div className="sec-card" style={room.style}>
        <h2>Version</h2>
        <RoomWait />
      </div>
    ) : null;

  async function look() {
    setPhase('checking');
    try {
      setCheck(await api.checkUpdate());
    } catch (e) {
      showError(e, "Couldn't look for an update");
    } finally {
      setPhase(null);
    }
  }

  const others = version.hosts ?? [];
  async function update() {
    const body = others.length
      ? `This host updates first: its checkout moves to GitHub's main, it's built, and the server restarts. Once it's back, ${others.length === 1 ? 'the other machine updates' : `the ${others.length} other machines update`} to the same commit, each from its own GitHub, under its own watchdog. A machine whose update doesn't start goes back to what it ran and says why; one that's away updates when it's back. Sessions keep running everywhere.`
      : "This host's checkout moves to GitHub's main, its dependencies are installed and it's built, then the server restarts. If the build fails, the checkout goes back and nothing restarts; if the new server doesn't start, ah goes back to this version and starts it again. Sessions keep running.";
    if (!(await askConfirm({ title: others.length ? 'Update every machine from GitHub?' : 'Update from GitHub?', body, confirm: others.length ? 'Update every machine' : 'Update and restart', danger: true }))) return;
    setPhase('updating');
    try {
      const r = await api.update(others.length > 0);
      if (r.restarting) setVersion((v) => v && { ...v, lastUpdate: { phase: 'restarting', from: r.from, to: r.to, startedAt: Date.now(), at: Date.now(), reason: null, log: null } });
      if (others.length) {
        // The hub already ran it: the others are asked now. Read how each goes.
        if (!r.restarting) setVersion(await api.hostVersion());
        setPhase(r.restarting ? 'restarting' : null);
        if (!r.restarting) setCheck(null);
        return;
      }
      setPhase(r.restarting ? 'restarting' : 'current');
    } catch (e) {
      showError(e, "Couldn't update the server");
      setPhase(null);
    }
  }

  const short = (sha: string) => sha.slice(0, 8);
  const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const blocked = check?.blocked?.message ?? (check?.missing.length ? `GitHub's main doesn't speak what this page needs (${check.missing.join(', ')}).` : null);
  // What every machine goes to: main's newest when this one is behind, else what this one runs.
  const runs = version.running?.commit ?? version.commit;
  const goal = check?.behind ? check.target.commit : runs;
  const behindHere = others.filter((h) => h.commit !== goal).length;
  return (
    <div className="sec-card" ref={room.ref}>
      <h2>Version</h2>
      <div className="version-now">
        <span>
          <span className="mono">{short(version.commit)}</span>, {when(version.committedAt)}, on {version.branch ?? 'a detached commit'}
          {!version.clean && ', with local changes'}
        </span>
        <span className="hint">{version.subject}</span>
        {version.appReleases.length > 0 && <span className="hint">Has the app {version.appReleases.length === 1 ? 'release' : 'releases'} {version.appReleases.join(', ')}</span>}
      </div>
      {others.length > 0 && (
        <>
          <h3 className="house-machines-title">Other machines</h3>
          {version.house?.hub === 'failed' && <p className="warn">This machine’s update to {short(version.house.to)} didn’t start, so no other machine was asked.</p>}
          <ul className="hook-status house-machines">
            {others.map((h) => (
              <MachineRow key={h.id} host={h} goal={version.house && version.house.hub !== 'failed' ? version.house.to : goal} house={version.house} />
            ))}
          </ul>
        </>
      )}
      {check && !blocked && (
        <p className="hint">
          {check.behind
            ? `GitHub's main is ${check.behind} commit${check.behind === 1 ? '' : 's'} ahead: ${short(check.target.commit)}, ${when(check.target.committedAt)}, “${check.target.subject}”.`
            : behindHere
              ? `Up to date with GitHub; ${behindHere === 1 ? 'one other machine is' : `${behindHere} other machines are`} behind it.`
              : others.length
                ? 'Every machine is up to date with GitHub.'
                : 'Up to date with GitHub.'}
        </p>
      )}
      {blocked && <p className="hint">{blocked}</p>}
      {phase === 'updating' && <p className="panel-msg">Updating: installing and building the new server… it restarts when the build finishes, and this page reconnects.</p>}
      {phase !== 'updating' && <LastUpdateNote update={version.lastUpdate} />}
      {phase === 'current' && <p className="panel-msg">Already up to date; nothing restarted.</p>}
      <div className="system-actions">
        <button className="btn" disabled={phase !== null || watching(version.lastUpdate) || houseBusy(version)} onClick={() => void look()}>
          {phase === 'checking' ? 'Checking…' : 'Check for updates'}
        </button>
        {check && (check.behind > 0 || behindHere > 0) && !blocked && (
          <button className="btn primary" disabled={phase !== null || houseBusy(version)} onClick={() => void update()}>
            {others.length ? 'Update every machine' : 'Update and restart'}
          </button>
        )}
      </div>
    </div>
  );
}

/** Agent status hooks: exact working / needs-you / done, and Claude's questions in full. */
function HooksCard() {
  const [status, setStatus] = useState<HooksStatus | null>(null);
  const [gone, setGone] = useState<Gone>(null);
  const room = useRoom('system.hooks', status ?? gone, [201, 171]);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.hooks().then(setStatus).catch((e) => setGone(noSuch(e)));
  }, []);
  const on = !!status && status.claude.wired === status.claude.of;

  async function change(action: 'install' | 'uninstall') {
    if (
      action === 'uninstall' &&
      !(await askConfirm({ title: 'Remove the agent hooks?', body: 'ah falls back to reading the screen for status. Your other hooks stay.', confirm: 'Remove', danger: true }))
    )
      return;
    setBusy(true);
    try {
      const r = await api.setHooks(action);
      setStatus(r.status);
      setNotes(r.messages);
    } catch (e) {
      showError(e, "Couldn't change the hooks");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sec-card" ref={room.ref} style={room.style}>
      <h2>Agent hooks</h2>
      {room.waiting && <RoomWait />}
      {!!status?.claude.wired && !on && (
        <p className="hint">
          Some of Claude Code’s hooks are missing: this version of ah has new ones, for checking what a command’s request shows. Until you install the hooks again and restart your Claude Code sessions, only you can
          approve their commands, not another session.
        </p>
      )}
      {status && !status.claude.wired && <p className="hint">With these, Claude Code and Codex tell ah at once when they’re working, waiting for you or done. Your own hooks are kept.</p>}
      {status && (
        <ul className="hook-status">
          <li title={status.claude.file}>
            <span className={`dot ${on ? 'online' : 'offline'}`} /> Claude Code: {on ? 'on' : status.claude.wired ? `${status.claude.wired} of ${status.claude.of} events` : 'not installed'}
          </li>
          <li title={status.codex.file}>
            <span className={`dot ${status.codex.wired ? 'online' : 'offline'}`} /> Codex: {status.codex.wired ? 'on' : status.codex.otherNotify ? 'another notify program is set' : 'not installed'}
          </li>
        </ul>
      )}
      {notes.map((n) => (
        <p key={n} className="hint">
          {n}
        </p>
      ))}
      <ScreenRules audit={status?.audit} onReset={() => void api.resetScreenAudit().then(() => api.hooks().then(setStatus), (e) => showError(e, "Couldn't reset the check"))} />
      <div className="system-actions">
        <button className="btn" disabled={busy} onClick={() => void change('install')}>
          {on ? 'Reinstall hooks' : 'Install hooks'}
        </button>
        {(status?.claude.wired || status?.codex.wired) && (
          <button className="btn" disabled={busy} onClick={() => void change('uninstall')}>
            Remove hooks
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * How well the screen rules (what sessions without hooks rely on) kept up with
 * the prompts hooks reported. A miss means a hookless session would have read
 * "done" while it waited for you: the agent's TUI changed under the rules.
 */
function ScreenRules({ audit, onReset }: { audit: HooksStatus['audit']; onReset: () => void }) {
  const rows = Object.entries(audit ?? {}).filter(([, a]) => a.checked > 0);
  if (!rows.length) return null;
  return (
    <details className="screen-rules" open={rows.some(([, a]) => a.missed)}>
      <summary>Sessions without hooks</summary>
      <p className="hint">Each prompt a hook reports also checks that ah would have read it off the screen.</p>
      <ul className="hook-status">
        {rows.map(([id, a]) => (
          <li key={id}>
            <span className={`dot ${a.missed ? 'offline' : 'online'}`} /> {look(id).name}:{' '}
            {a.missed
              ? `missed ${a.missed} of ${a.checked} prompt${a.checked === 1 ? '' : 's'}, last ${age(a.last?.at ?? 0)} ago. Without hooks, these would have shown as done while waiting for you.`
              : `caught all ${a.checked} prompt${a.checked === 1 ? '' : 's'}`}
          </li>
        ))}
      </ul>
      {rows.map(([id, a]) =>
        a.last ? (
          <details key={id} className="screen-miss">
            <summary>The last {look(id).name} prompt the rules missed</summary>
            <pre>{a.last.screen}</pre>
          </details>
        ) : null,
      )}
      {rows.some(([, a]) => a.missed) && (
        <button className="btn" onClick={onReset}>
          Start counting again
        </button>
      )}
    </details>
  );
}

/** ah in the host's app launcher (an Omarchy web app), and a key for it. */
function DesktopCard() {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [gone, setGone] = useState<Gone>(null);
  const room = useRoom('system.desktop', status ?? gone, [200, 170]);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.desktop().then(setStatus).catch((e) => setGone(noSuch(e)));
  }, []);

  async function change(action: 'install' | 'uninstall') {
    setBusy(true);
    try {
      const r = await api.setDesktop(action);
      setStatus(r.status);
      setNotes(r.messages);
    } catch (e) {
      showError(e, "Couldn't change the launcher");
    } finally {
      setBusy(false);
    }
  }

  if (!status)
    return room.height ? (
      <div className="sec-card" style={room.style}>
        <h2>Desktop app</h2>
        <RoomWait />
      </div>
    ) : null;
  return (
    <div className="sec-card" ref={room.ref}>
      <h2>Desktop app</h2>
      <p className="hint">ah in a window of its own, from the app launcher{status.omarchy ? ' (Super+Space)' : ''}.</p>
      <ul className="hook-status">
        <li title={status.file}>
          <span className={`dot ${status.installed ? 'online' : 'offline'}`} /> {status.installed ? 'In the app launcher' : 'Not in the app launcher'}
        </li>
      </ul>
      {notes.map((n) => (
        <p key={n} className="hint">
          {n}
        </p>
      ))}
      <div className="system-actions">
        <button className="btn" disabled={busy} onClick={() => void change('install')}>
          {status.installed ? 'Update launcher' : 'Add to app launcher'}
        </button>
        {status.installed && (
          <button className="btn" disabled={busy} onClick={() => void change('uninstall')}>
            Remove
          </button>
        )}
      </div>
      <details className="give-key">
        <summary>Give it a key</summary>
        <p className="hint">Add this to ~/.config/hypr/bindings.conf:</p>
        <div className="bind-line">
          <code className="mono" tabIndex={0} aria-label="The binding to add">{status.bind}</code>
          <button className="btn small ghost" onClick={() => void copyText(status.bind)}>
            Copy
          </button>
        </div>
      </details>
    </div>
  );
}

const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** The bundle's time windows: the last n minutes, everything kept, or a range you pick. */
const SPANS: Array<{ id: string; label: string; name: string; minutes: number | null }> = [
  { id: '15m', label: '15m', name: 'Last 15 minutes', minutes: 15 },
  { id: '1h', label: '1h', name: 'Last hour', minutes: 60 },
  { id: '6h', label: '6h', name: 'Last 6 hours', minutes: 360 },
  { id: '24h', label: '24h', name: 'Last 24 hours', minutes: 1440 },
  { id: 'all', label: 'All', name: 'Everything kept', minutes: null },
  { id: 'range', label: 'Range', name: 'A range', minutes: null },
];

/** A datetime-local input's value for `t` (local time, to the minute). */
const localInput = (t: number) => {
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

/**
 * Settings → System → Developer: the host's log (server/devlog.ts) and this device's
 * (clientLog.ts), each off until turned on. This device's goes to the host as a bundle
 * for an agent to read, or downloads, for the time you pick.
 */
function DeveloperCard() {
  const [status, setStatus] = useState<LoggingStatus | null>(null);
  const [gone, setGone] = useState<Gone>(null);
  const room = useRoom('system.developer', status ?? gone, [0, 0]);
  const [busy, setBusy] = useState(false);
  const [span, setSpan] = useState('1h');
  const [from, setFrom] = useState(() => localInput(Date.now() - 30 * 60_000));
  const [to, setTo] = useState(() => localInput(Date.now()));
  const [note, setNote] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const mine = useSyncExternalStore(clientLog.subscribe, () => clientLog.on);
  // Re-read on every change: the count and the window's count follow the log.
  const count = useSyncExternalStore(clientLog.subscribe, () => clientLog.entries().length);
  useEffect(() => {
    api.logging().then(setStatus).catch((e) => setGone(noSuch(e)));
  }, []);

  const window = (): Window => {
    if (span !== 'range') return lastMinutes(SPANS.find((s) => s.id === span)!.minutes);
    return { from: Date.parse(from), to: Date.parse(to) + 59_999 };
  };
  const picked = clientLog.entries(window());
  const badRange = span === 'range' && !(Date.parse(from) <= Date.parse(to));

  async function setHost(on: boolean) {
    setBusy(true);
    try {
      setStatus(await api.setLogging(on));
    } catch (e) {
      showError(e, "Couldn't change the host's log");
    } finally {
      setBusy(false);
    }
  }

  const client = () => ({ app: 'web', device: deviceName(), version: '', build: '', os: navigator.userAgent.slice(0, 64) });

  async function sendBundle() {
    setBusy(true);
    setSent(null);
    try {
      const r = await api.sendClientLog({ client: client(), note: note.trim() || undefined, entries: picked });
      setSent(r.file);
      setNote('');
      setStatus(await api.logging().catch(() => status));
    } catch (e) {
      showError(e, "Couldn't send this device's log");
    } finally {
      setBusy(false);
    }
  }

  function download() {
    const w = window();
    const blob = new Blob([asJsonl(picked, { ...client(), note: note.trim() || undefined, from: w.from ? new Date(w.from).toISOString() : undefined, to: w.to ? new Date(w.to).toISOString() : undefined })], { type: 'application/x-ndjson' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ah-log-${deviceName().replace(/[^\w.-]+/g, '-')}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.jsonl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  async function clear() {
    if (!(await askConfirm({ title: "Clear this device's log?", body: 'Everything it kept is deleted from this browser. Bundles already sent stay on the host.', confirm: 'Clear', danger: true }))) return;
    clientLog.clear();
  }

  return (
    <div className="sec-card" ref={room.ref} style={room.style}>
      <h2>Developer</h2>
      <p className="hint">Logs for finding out what went wrong. Never passwords, tokens or cookies.</p>
      <label className="search-toggle">
        <input type="checkbox" switch="" checked={!!status?.server} disabled={busy || !status} onChange={(e) => void setHost(e.target.checked)} />
        <span>
          Keep a log on this host
          <small>Messages sent, requests, restarts and errors, for {status?.keepDays ?? 3} days.</small>
        </span>
      </label>
      {room.waiting && <RoomWait quiet />}
      {status && (status.server || !!status.days.length) && (
        <div className="bind-line">
          <code className="mono" tabIndex={0} aria-label="The folder">{status.dir}</code>
          <button className="btn small ghost" onClick={() => void copyText(status.dir)}>
            Copy
          </button>
        </div>
      )}
      {!!status?.days.length && (
        <ul className="hook-status">
          {status.days.map((d) => (
            <li key={d.day}>
              {d.day}: {d.files.length === 1 ? '1 file' : `${d.files.length} files`}, {kb(d.files.reduce((n, f) => n + f.bytes, 0))}
            </li>
          ))}
        </ul>
      )}
      <label className="search-toggle">
        <input type="checkbox" switch="" checked={mine} onChange={(e) => clientLog.set(e.target.checked)} />
        <span>
          Keep a log on this device
          <small>The same from this browser’s side, for 3 days.</small>
        </span>
      </label>
      {(mine || count > 0) && (
        <>
          <div className="seg" role="radiogroup" aria-label="Time to include">
            {SPANS.map((o) => (
              <button key={o.id} role="radio" aria-checked={span === o.id} aria-label={o.name} title={o.name} className={span === o.id ? 'on' : ''} onClick={() => setSpan(o.id)}>
                {o.label}
              </button>
            ))}
          </div>
          {span === 'range' && (
            <div className="log-range">
              <label className="field">
                <span>From</span>
                <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
              </label>
              <label className="field">
                <span>To</span>
                <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
              </label>
            </div>
          )}
          <p className="hint">
            {badRange ? 'The range ends before it starts.' : `${picked.length.toLocaleString()} of ${count.toLocaleString()} entries in this time.`}
          </p>
          <label className="field log-note">
            <span>Note</span>
            <textarea rows={2} placeholder="What went wrong? Optional; it goes with the bundle." value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {sent && (
            <>
              <p className="hint">Sent. An agent on this host can read it at:</p>
              <div className="bind-line">
                <code className="mono">{sent}</code>
                <button className="btn small ghost" onClick={() => void copyText(sent)}>
                  Copy
                </button>
              </div>
            </>
          )}
          <div className="system-actions">
            <button className="btn" disabled={busy || badRange || !picked.length} onClick={() => void sendBundle()}>
              Send to host
            </button>
            <button className="btn" disabled={badRange || !picked.length} onClick={download}>
              Download
            </button>
            <button className="btn" disabled={!count} onClick={() => void clear()}>
              Clear
            </button>
          </div>
        </>
      )}
    </div>
  );
}
