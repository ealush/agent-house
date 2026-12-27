import { useEffect, useState } from 'react';
import { api, type Harnesses } from './api.ts';
import { askConfirm, showError } from './ask.tsx';
import { age, look } from './agents.ts';
import { errorText } from './errors.ts';
import { AgentLogo } from './logos.tsx';
import { Loading } from './loadingStates.tsx';

const ANOTHER = '';

// Settings → Agents (server/harnesses.ts): every agent this host knows, which of them
// New session offers, and what each CLI's installed version said when last asked. A
// CLI that updates is read again (its --help), so new permission modes and effort
// levels show up without waiting for ah to learn them. Any other agent CLI on this
// host can be added by its command.
export function AgentsPanel() {
  const [data, setData] = useState<Harnesses | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pick, setPick] = useState(ANOTHER);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    api
      .harnesses()
      .then(setData)
      .catch((e) => setError(errorText(e)));
  }, []);

  async function act(what: string, fn: () => Promise<Harnesses>, fail: string) {
    setBusy(what);
    try {
      setData(await fn());
      setError(null);
      return true;
    } catch (e) {
      showError(e, fail);
      return false;
    } finally {
      setBusy(null);
    }
  }

  // The switch moves at once; the host's answer (or the error, and the old state) follows.
  async function show(id: string, on: boolean) {
    const before = data;
    setData((d) => d && { ...d, agents: d.agents.map((x) => (x.id === id ? { ...x, hidden: !on } : x)) });
    if (!(await act(id, () => api.setHarnessHidden(id, !on), "Couldn't change it"))) setData(before);
  }

  const choose = (value: string) => {
    setPick(value);
    const s = data?.suggestions.find((x) => x.command === value);
    setName(s?.name ?? '');
    setCommand(s?.command ?? '');
  };

  async function add() {
    if (await act('add', () => api.addHarness({ name: name.trim(), command: command.trim() }), "Couldn't add the agent")) {
      choose(ANOTHER);
      setAdding(false);
    }
  }

  const agents = data?.agents ?? [];
  const installed = agents.filter((a) => a.installed);
  const missing = agents.filter((a) => !a.installed);
  const checked = agents.map((a) => a.checkedAt ?? 0).reduce((a, b) => Math.max(a, b), 0);

  return (
    <div className="system-panels">
      <section className="sec-card">
        <h2 className="sr-only">Agents</h2>
        {error && <p className="form-error" role="alert">{error}</p>}
        {!data && !error && <Loading />}
        {installed.length > 0 && (
          <>
            <p className="hint">New session offers the ones switched on.</p>
            <ul className="rows agent-rows">
              {installed.map((a) => (
                <li key={a.id} className="sec-row">
                  <span className="chip" style={{ '--agent': look(a.id).color } as React.CSSProperties}>
                    <AgentLogo id={a.id} size={16} />
                  </span>
                  <span className="stack">
                    <span className="name" title={a.command}>{a.name}</span>
                    {a.changes.length > 0 && <span className="sub changes">{a.changes.join(' · ')}</span>}
                  </span>
                  {a.custom && <Remove a={a} busy={!!busy} onRemove={() => act(a.id, () => api.removeHarness(a.id), "Couldn't remove it")} />}
                  {a.version && <span className="sub">{a.version}</span>}
                  <label className="switch-reach">
                    <input
                      type="checkbox"
                      switch=""
                      aria-label={`New session offers ${a.name}`}
                      checked={!a.hidden}
                      disabled={busy === 'check' || busy === 'add'}
                      onChange={(e) => void show(a.id, e.target.checked)}
                    />
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
        {missing.length > 0 && (
          <details className="agents-missing">
            <summary>{missing.length === 1 ? '1 more not installed' : `${missing.length} more not installed`}</summary>
            <ul className="rows agent-rows">
              {missing.map((a) => (
                <li key={a.id} className="sec-row absent">
                  <span className="chip" style={{ '--agent': look(a.id).color } as React.CSSProperties}>
                    <AgentLogo id={a.id} size={16} />
                  </span>
                  <span className="stack">
                    <span className="name">{a.name}</span>
                  </span>
                  {a.custom && <Remove a={a} busy={!!busy} onRemove={() => act(a.id, () => api.removeHarness(a.id), "Couldn't remove it")} />}
                  <span className="sub mono">{a.command.split(/\s+/)[0]}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {data && !adding && (
          <div className="system-actions agents-check">
            <button className="btn" disabled={!!busy} onClick={() => void act('check', () => api.checkHarnesses(), "Couldn't check the agents")}>
              {busy === 'check' ? 'Checking…' : 'Check for updates'}
            </button>
            <button className="btn ghost" onClick={() => setAdding(true)}>
              Add an agent…
            </button>
            {checked > 0 && <span className="hint">Checked {age(checked / 1000)}</span>}
          </div>
        )}
      </section>

      {adding && (
        <section className="sec-card">
          <h2>Add an agent</h2>
          <p className="hint">Any agent CLI on this host. It runs in a terminal, without the conversation view.</p>
          <form
            className="add-agent"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <label className="field">
              <span>Agent</span>
              <select autoFocus value={pick} onChange={(e) => choose(e.target.value)}>
                {data?.suggestions.map((s) => (
                  <option key={s.command} value={s.command}>
                    {s.name} (on this host)
                  </option>
                ))}
                <option value={ANOTHER}>Another command…</option>
              </select>
            </label>
            <label className="field">
              <span>Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Aider" maxLength={40} />
            </label>
            <label className="field">
              <span>Command</span>
              <input className="mono" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="aider --no-auto-commits" maxLength={200} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            </label>
            <div className="actions">
              <button type="button" className="btn ghost" onClick={() => setAdding(false)}>
                Cancel
              </button>
              <button className="btn primary" disabled={!!busy || !name.trim() || !command.trim()}>
                {busy === 'add' ? 'Adding…' : 'Add agent'}
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}

/** One you added can go again: shown on its row under the pointer or the keyboard. */
function Remove({ a, busy, onRemove }: { a: Harnesses['agents'][number]; busy: boolean; onRemove: () => Promise<unknown> }) {
  return (
    <button
      className="btn ghost small danger quiet-act"
      disabled={busy}
      onClick={() =>
        void askConfirm({ title: `Remove ${a.name}?`, body: 'New session stops offering it. Sessions already running keep running.', confirm: 'Remove', danger: true }).then((ok) => ok && void onRemove())
      }
    >
      Remove
    </button>
  );
}
