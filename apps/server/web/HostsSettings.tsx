import { useEffect, useRef, useState } from 'react';
import { age } from './agents.ts';
import { api, type HouseHost, type State } from './api.ts';
import { askConfirm, askText } from './ask.tsx';
import { authApi } from './auth.ts';
import { useAhDialog } from './dialog.tsx';
import { errorText } from './errors.ts';
import { CHECK_THERE, joinCommand, osName, sessionsOn } from './machines.ts';
import { copyText } from './selection.ts';
import { SheetBar } from './sheet.tsx';
import { Loading } from './states.tsx';

/** What GET /api/hosts leaves out for the ah itself, which never introduced itself to anyone. */
type Here = { version: string | null; roots: string[] };

// Settings → Hosts (docs/spec/20-one-house.md, HSE-7): the machines sessions run on, this one
// first, and adding another. Not peers, which are ahs of their own.
export function HostsPanel({ state }: { state: State }) {
  const [hosts, setHosts] = useState<HouseHost[] | null>(null);
  const [here, setHere] = useState<Here>({ version: null, roots: [] });
  const [summary, setSummary] = useState<{ attention: number; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = () =>
    api.houseHosts().then(
      (r) => {
        setHosts([...r.hosts].sort((a, b) => Number(b.kind === 'local') - Number(a.kind === 'local')));
        setSummary(r.summary ?? null);
        setError(null);
      },
      (e) => setError(errorText(e)),
    );
  // One that joins, goes away, or connects again (`connection`: maybe as another version) says so in the state.
  const said = JSON.stringify(state.executionHosts ?? null);
  useEffect(() => void load(), [said]);
  useEffect(() => {
    const keep = (part: Partial<Here>) => setHere((h) => ({ ...h, ...part }));
    api.hostVersion().then((v) => keep({ version: v.commit.slice(0, 8) }), () => {});
    api.dir('~').then((d) => keep({ roots: [d.root] }), () => {});
  }, []);

  return (
    <div className="system-panels">
      <section className="sec-card">
        <h2>Hosts</h2>
        <p className="hint">The machines sessions run on. All of them show up here, and New session asks which one to use.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        {!hosts && !error && <Loading />}
        {summary && (
          <p className={`house-summary ${summary.attention ? 'needs' : ''}`} role="status">
            {summary.text}
          </p>
        )}
        {hosts && (
          <ul className="rows house-hosts">
            {hosts.map((h) => (
              <HostRow key={h.id} h={h} here={here} state={state} onChanged={load} />
            ))}
          </ul>
        )}
      </section>
      <section className="sec-card">
        <h2>Add a machine</h2>
        <p className="hint">A Mac or Linux machine that joins this one runs sessions for it. They're listed, messaged and opened from here like the rest.</p>
        <button className="btn primary" onClick={() => setAdding(true)}>
          Add a machine…
        </button>
      </section>
      {adding && <AddMachine hosts={hosts} onClose={() => setAdding(false)} />}
    </div>
  );
}

function HostRow({ h, here, state, onChanged }: { h: HouseHost; here: Here; state: State; onChanged: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const local = h.kind === 'local';
  const agents = local ? state.presets.filter((p) => p.available && !p.hidden && p.id !== 'shell').map((p) => p.name) : h.agents.filter((a) => a.available && a.id !== 'shell').map((a) => a.name);
  const roots = (local ? here.roots : h.roots) ?? [];
  const version = local ? here.version : h.version;
  const running = sessionsOn(state.windows, state.hostname, h);

  async function act(fn: () => Promise<string | void>) {
    setBusy(true);
    setSaid(null);
    try {
      const text = await fn();
      if (text) setSaid({ text });
    } catch (e) {
      setSaid({ text: errorText(e), bad: true });
    } finally {
      setBusy(false);
    }
  }
  async function rename() {
    const name = (await askText({ title: `Rename ${h.name}`, body: 'What this House calls it. The machine keeps its own name.', label: 'Name', value: h.name, confirm: 'Rename' }))?.trim();
    if (name && name !== h.name) await act(async () => void (await api.changeHost(h.id, { name }), await onChanged()));
  }
  async function remove() {
    const ok = await askConfirm({
      title: `Remove ${h.name}?`,
      body: `${running ? `Its ${running === 1 ? 'session keeps' : `${running} sessions keep`} running there, but this House no longer sees ${running === 1 ? 'it' : 'them'}.` : 'Anything running there keeps running, but this House no longer sees it.'} It needs a new code to join again.`,
      confirm: 'Remove',
      danger: true,
    });
    if (ok) await act(async () => void (await api.removeHost(h.id), await onChanged()));
  }
  // That machine's own CLIs: what one says its version, models and modes are, it says here by itself.
  const checks = h.online && (h.features.hostPresets ?? 0) >= CHECK_THERE && (state.features?.hostPresets ?? 0) >= CHECK_THERE;
  const check = () =>
    act(async () => {
      setSaid({ text: `Asking each agent on ${h.name} its version…` });
      await api.checkHarnesses(h.id);
      await onChanged();
      return 'Agents checked.';
    });
  const pause = () => act(async () => void (await api.changeHost(h.id, { draining: !h.draining }), await onChanged()));
  const test = () =>
    act(async () => {
      setSaid({ text: 'Asking…' });
      return `Answered in ${(await api.testHost(h.id)).ms} ms.`;
    });

  return (
    <li className="sec-row" data-host={h.name}>
      <span className="stack">
        <span className="name">
          <bdi>{h.name}</bdi>
          {local && <span className="pill attention">this host</span>}
          {!h.online && <span className="pill">Unavailable</span>}
          {h.draining && <span className="pill waiting">Paused</span>}
        </span>
        <span className="sub">
          {[osName(h.os), h.online ? 'online' : h.lastSeenAt ? `last seen ${age(h.lastSeenAt)}` : 'never connected', running === 1 ? '1 session' : `${running} sessions`, version ? `ah ${version}` : null].filter(Boolean).join(' · ')}
        </span>
        {agents.length > 0 && <span className="sub">{agents.join(', ')}</span>}
        {roots.length > 0 && <span className="sub mono">{roots.join(', ')}</span>}
        {h.draining && <span className="sub">Takes no new sessions. The ones there go on.</span>}
        {!h.online && h.problem && <span className="sub">{h.problem}</span>}
        {!!h.attention?.length && (
          <ul className="host-attention" aria-label={`What needs attention on ${h.name}`}>
            {h.attention.map((a) => (
              <li key={a.text}>{a.text}</li>
            ))}
          </ul>
        )}
        {h.attention?.length === 0 && h.online && <span className="sub">All in step with this one.</span>}
        {said && (
          <span className={said.bad ? 'form-error' : 'sub'} role="status">
            {said.text}
          </span>
        )}
        {!local && (
          <span className="system-actions">
            <button className="btn ghost small" disabled={busy} onClick={() => void rename()}>
              Rename…
            </button>
            <button className="btn ghost small" disabled={busy} onClick={() => void pause()}>
              {h.draining ? 'Take sessions again' : 'Pause new sessions'}
            </button>
            <button className="btn ghost small" disabled={busy} onClick={() => void test()}>
              Test
            </button>
            {checks && (
              <button className="btn ghost small" disabled={busy} onClick={() => void check()}>
                Check agents
              </button>
            )}
            <button className="btn ghost small danger" disabled={busy} onClick={() => void remove()}>
              Remove…
            </button>
          </span>
        )}
      </span>
    </li>
  );
}

/** Where other machines reach this ah: its https name, or null while it has none. */
const addressOf = async () => (await authApi.overview()).address ?? (location.hostname.endsWith('.ts.net') ? location.origin : null);

/**
 * The command that joins another machine, with a code good for one join. The code lives in this
 * sheet alone: closing it, its time running out or a machine joining with it takes it away.
 */
function AddMachine({ hosts, onClose }: { hosts: HouseHost[] | null; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props } = useAhDialog(dialog, onClose);
  const [address, setAddress] = useState<string | null | undefined>(undefined);
  const [code, setCode] = useState<{ code: string; until: number } | null>(null);
  const [spent, setSpent] = useState(false);
  const [left, setLeft] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const before = useRef<Set<string> | null>(null);
  if (!before.current && hosts) before.current = new Set(hosts.map((h) => h.id));
  const joined = hosts?.find((h) => !before.current?.has(h.id)) ?? null;

  async function issue() {
    setError(null);
    setCopied(null);
    try {
      const at = address ?? (await addressOf());
      setAddress(at);
      if (!at) return;
      const c = await api.pairHost();
      setLeft(c.ttlMinutes);
      setCode({ code: c.code, until: Date.now() + c.ttlMinutes * 60_000 });
      setSpent(false);
    } catch (e) {
      setError(errorText(e));
    }
  }
  const asked = useRef(false);
  useEffect(() => {
    dialog.current?.showModal();
    if (asked.current) return;
    asked.current = true;
    void issue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!code) return;
    const tick = () => {
      const ms = code.until - Date.now();
      setLeft(Math.ceil(ms / 60_000));
      if (ms <= 0) {
        setCode(null);
        setSpent(true);
      }
    };
    const t = setInterval(tick, 5000);
    return () => clearInterval(t);
  }, [code]);
  useEffect(() => {
    if (joined) setCode(null);
  }, [joined?.id]);

  return (
    <dialog ref={dialog} className="dialog add-machine" {...props}>
      <SheetBar onClose={dismiss} />
      <div className="sheet-body">
        <h2>Add a machine</h2>
        {error && <p className="form-error" role="alert">{error}</p>}
        {joined ? (
          <p role="status">
            <strong>{joined.name}</strong> {joined.online ? 'joined, and takes sessions now.' : 'joined. Start ah there (ah serve) and it takes sessions.'}
          </p>
        ) : address === null ? (
          <p>
            Other machines can't reach ah yet. On this host, run <code>node bin/ah.js setup tailscale</code> once, then add the machine.
          </p>
        ) : code ? (
          <>
            <p>On the other machine, install ah and, before you start it, run:</p>
            <div className="new-token">
              <code className="token-secret">{joinCommand(address ?? '', code.code)}</code>
              <div className="actions">
                <button
                  className="btn"
                  onClick={() =>
                    void copyText(joinCommand(address ?? '', code.code)).then((ok) => {
                      setCopied(ok ? 'Copied' : "Couldn't copy");
                      setTimeout(() => setCopied(null), 2000);
                    })
                  }
                >
                  {copied ?? 'Copy'}
                </button>
              </div>
            </div>
            <p className="hint">
              It works once, for {left === 1 ? '1 more minute' : `${left} more minutes`}. Then start ah there with <code>ah serve</code>: it shows up here by itself.
            </p>
            <p className="hint">
              Sessions there start in the project folders its config names. To name others, add <code>--root ~/code</code>, once for each.
            </p>
          </>
        ) : spent ? (
          <>
            <p>That code ran out.</p>
            <button className="btn" onClick={() => void issue()}>
              New code
            </button>
          </>
        ) : (
          !error && <Loading />
        )}
        <div className="actions">
          <button type="button" className={joined ? 'btn primary' : 'btn ghost'} onClick={dismiss}>
            {joined ? 'Done' : 'Close'}
          </button>
        </div>
      </div>
    </dialog>
  );
}
