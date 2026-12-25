import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfirmButton } from './ConfirmButton.tsx';
import { ApiError, request, type ExecutionHost, type HostApi, type Migration, type MovePreview, type MoveRequirement } from './api.ts';
import { showError } from './ask.tsx';
import { cantStart } from './machines.ts';
import { toast } from './toast.tsx';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { errorText } from './errors.ts';

/** `live`: it's running. `on`: the joined host it runs on, if it's on one. */
export type MoveTarget = { ref: string; host: string; title: string; live?: boolean; on?: string };

type Props = {
  /** The API of the host the session is on: the source drives the move. */
  client: HostApi;
  target: MoveTarget;
  /** Peers it can be copied to (online, not its own). */
  hosts: string[];
  /** The machines of its House (docs/spec/20-one-house.md), its own among them: it can go to any other. */
  machines?: ExecutionHost[];
  onClose: () => void;
  /** Done: the session is on `host` as `uid`, ended and resumable there. */
  onMoved: (host: string, uid: string) => void;
  /** Done: the same session, now on the machine of that name. `problem`: it didn't start there. */
  onArrived?: (name: string, problem?: string) => void;
};

/**
 * Moves a session to another machine of its House, which takes it with its conversation, or copies
 * a stopped one to a peer. Each says first what it would find there.
 */
export function MoveDialog(props: Props) {
  const { target, hosts, machines = [], onClose } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  const others = machines.filter((m) => (target.on ? m.id !== target.on : m.kind !== 'local'));
  const [to, setTo] = useState(() => {
    const first = others.find((m) => !cantStart(m)) ?? (hosts.length ? undefined : others[0]);
    return first ? `machine:${first.id}` : `peer:${hosts[0] ?? ''}`;
  });
  const [moving, setMoving] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  const machine = others.find((m) => `machine:${m.id}` === to);
  const peer = to.replace(/^peer:/, '');
  const pick = others.length + hosts.length > 1 && !moving && (
    <label className="field">
      <span>To</span>
      <select value={to} onChange={(e) => setTo(e.target.value)}>
        {others.map((m) => (
          <option key={m.id} value={`machine:${m.id}`} disabled={!!cantStart(m)}>
            {m.name}
            {cantStart(m) ? ` (${cantStart(m)!.toLowerCase()})` : ''}
          </option>
        ))}
        {hosts.map((h) => (
          <option key={h} value={`peer:${h}`}>
            {h}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <dialog ref={dialog} className="dialog new-session" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      {machine ? <ToMachine key={to} {...props} to={machine} from={machines.find((m) => (target.on ? m.id === target.on : m.kind === 'local'))?.name ?? target.host} pick={pick} onMoving={setMoving} /> : <ToPeer key={to} {...props} to={peer} pick={pick} onMoving={setMoving} />}
    </dialog>
  );
}

/** What the other side said about it: what stops the move first, then what to know. */
function Requirements({ list }: { list: MoveRequirement[] }) {
  if (!list.length) return null;
  return (
    <ul className="continue-list">
      {[...list].sort((a, b) => Number(b.blocking) - Number(a.blocking)).map((r) => (
        <li key={r.code} className={r.blocking ? 'form-error' : undefined}>
          {r.message}
        </li>
      ))}
    </ul>
  );
}

/** What's only said, with nothing to agree to. */
function Notes({ list = [] }: { list?: string[] }) {
  return list.map((n) => (
    <p key={n} className="hint">
      {n}
    </p>
  ));
}

/** `prepare`: what the other machine makes for it first, having no folder for it (`movePrepare`; absent from hubs before it). */
type MachinePlan = { cwd: string | null; requirements: MoveRequirement[]; notes?: string[]; prepare?: { kind: 'clone' | 'worktree' | 'folder'; cwd: string; message: string } | null };

/** To a machine of the same House: the same session, stopped here if it runs, going on there. */
function ToMachine({ client, target, to, from, pick, onMoving, onClose, onArrived }: Props & { to: ExecutionHost; from: string; pick: ReactNode; onMoving: (on: boolean) => void }) {
  const [plan, setPlan] = useState<(MachinePlan & { asked: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [moving, setMoving] = useState(false);
  // '' until you type one: the machine picks the project's folder there.
  const [folder, setFolder] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  // The try that was refused because something new turned up: what it said stays over the new list.
  const refused = useRef(false);
  const asked = (folder ?? '').trim();
  // No folder named: the other machine makes the one it has none for (its checkout, its worktree), as
  // the plan says. A hub from before that doesn't read `prepare`.
  const move = <T,>(body: Record<string, unknown>) => request<T>('POST', `${client.base}/api/sessions/${encodeURIComponent(target.ref)}/move`, { hostId: to.id, ...(asked ? { cwd: asked } : { prepare: true }), ...body });
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);

  useEffect(() => {
    let live = true;
    const t = window.setTimeout(
      () => {
        if (!refused.current) setError(null);
        refused.current = false;
        setConfirmed(false);
        move<MachinePlan>({ preview: true }).then(
          (p) => live && setPlan({ cwd: p.cwd, requirements: p.requirements ?? [], notes: p.notes, prepare: p.prepare ?? null, asked }),
          (e) => live && (setPlan(null), setError(errorText(e))),
        );
      },
      folder === null ? 0 : 400,
    );
    return () => {
      live = false;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, again]);

  const ready = plan && plan.asked === asked ? plan : null;
  const blocked = plan?.requirements.some((r) => r.blocking) ?? false;
  const warned = plan?.requirements.some((r) => !r.blocking) ?? false;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (moving) return;
    setError(null);
    setMoving(true);
    onMoving(true);
    // Agreed to is what's on screen: the host stops at anything else it finds on the way.
    const shown = plan?.requirements.flatMap((r) => (r.blocking ? [] : (r.state ?? []))) ?? [];
    try {
      const { problem } = await move<{ problem?: string }>({ ...(confirmed ? { acceptWarnings: true, ...(shown.length ? { accepted: shown } : {}) } : {}) });
      if (open.current) onArrived?.(to.name, problem);
      else if (problem) void showError(new Error(problem), `“${target.title}” moved to ${to.name}`);
      else toast(`“${target.title}” moved to ${to.name}`);
    } catch (err) {
      // Closed while it went: said over whatever is open now.
      if (!open.current) return void showError(err, `“${target.title}” didn't move`);
      setMoving(false);
      onMoving(false);
      setError(errorText(err));
      // Something to know since it was asked: shown, to be agreed to.
      if (err instanceof ApiError && err.code === 'needs_confirmation') {
        refused.current = true;
        setConfirmed(false);
        setAgain((n) => n + 1);
      }
    }
  }

  return (
    <form onSubmit={submit}>
      <header className="ns-head">
        <h2>Move to another machine</h2>
      </header>
      <p className="hint">
        {target.live
          ? `“${target.title}” stops on ${from} and goes on in the same conversation on ${to.name}.`
          : `“${target.title}” goes to ${to.name} with its conversation. It stays ended until you resume it.`}
      </p>
      {pick}
      {!moving && !plan && !error && <p className="hint">Asking {to.name}…</p>}
      {!moving && (plan || folder !== null) && (
        <label className="field">
          <span>Folder on {to.name}</span>
          <input className="mono" value={folder ?? plan?.cwd ?? ''} onChange={(e) => setFolder(e.target.value)} placeholder="~/code/project" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </label>
      )}
      {!moving && plan && (
        <>
          <Requirements list={plan.requirements} />
          <Notes list={plan.notes} />
          {plan.prepare && !blocked && <p className="hint">Nothing is made on {to.name} until you move it, and what's made is taken back if the move doesn't go through. Name a folder to use one that's there.</p>}
          {warned && !blocked && (
            <label className="check">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              <span>Move it anyway</span>
            </label>
          )}
        </>
      )}
      {moving && (
        <p className="hint" role="status">
          Moving it to {to.name}… This can take a minute.
        </p>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          {moving ? 'Close' : 'Cancel'}
        </button>
        <ConfirmButton type="submit" className="btn primary" disabled={moving || !ready || !ready.cwd || blocked || (warned && !confirmed)}>
          {moving ? 'Moving…' : `Move to ${to.name}`}
        </ConfirmButton>
      </div>
    </form>
  );
}

const STEP: Record<string, string> = {
  planned: 'Starting…',
  transferring: 'Sending the conversation…',
  committing: 'Restoring it there…',
  verifying: 'Checking it resumes there…',
};

/**
 * Move to another host (server/migrate): the destination says first where the session
 * would work and what it lacks; only a stopped session moves, and the original stays.
 */
function ToPeer({ client, target, to, pick, onMoving, onClose, onMoved }: Props & { to: string; pick: ReactNode; onMoving: (on: boolean) => void }) {
  const [plan, setPlan] = useState<MovePreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [moving, setMoving] = useState<Migration | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(`web:${crypto.randomUUID()}`);

  useEffect(() => {
    if (!to) return;
    let live = true;
    setPlan(null);
    setLoadError(null);
    setConfirmed(false);
    client
      .movePreview(target.ref, to)
      .then((p) => live && setPlan(p))
      .catch((e) => live && setLoadError(errorText(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.ref, to]);

  // Follow the move until it lands or stops.
  useEffect(() => {
    if (!moving || ['completed', 'failed', 'cancelled'].includes(moving.state)) return;
    const t = window.setTimeout(() => void client.migration(moving.id).then(setMoving, (e) => setError(errorText(e))), 600);
    return () => window.clearTimeout(t);
  }, [client, moving]);

  const warnings = plan?.preflight.requirements.filter((r) => !r.blocking) ?? [];
  const blocking = plan?.preflight.requirements.filter((r) => r.blocking) ?? [];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const out = await client.moveStart(target.ref, to, { acceptWarnings: confirmed, idempotencyKey: key.current });
      setMoving(out.migration);
      onMoving(true);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <form onSubmit={submit}>
      <header className="ns-head">
        <h2>Move to another host</h2>
      </header>
      <p className="hint">“{target.title}” goes on on another host: its conversation is copied there and resumes there. The original stays on {target.host} as it was.</p>
      {pick}
      {!moving && loadError && <p className="form-error" role="alert">{loadError}</p>}
      {!moving && !plan && !loadError && <p className="hint">Asking {to}…</p>}
      {!moving && plan && (
        <>
          {plan.preflight.destCwd && (
            <p className="note">
              <span>
                On {plan.preflight.host} it works in <code>{plan.preflight.destCwd}</code>
                {plan.preflight.resolvedBy === 'git_remote' ? ', a checkout of the same repository' : plan.preflight.resolvedBy === 'path_map' ? ', by your path map' : ''}.
              </span>
            </p>
          )}
          <Requirements list={plan.preflight.requirements} />
          <Notes list={plan.preflight.notes} />
          {warnings.length > 0 && blocking.length === 0 && (
            <label className="check">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              <span>Move it anyway</span>
            </label>
          )}
        </>
      )}
      {moving && (
        <p className={moving.state === 'failed' ? 'form-error' : 'hint'} role="status">
          {moving.state === 'completed' ? `Moved to ${moving.peer}. It's in History there, ready to resume.` : moving.state === 'failed' ? `It stopped: ${moving.error ?? 'unknown error'}` : moving.state === 'cancelled' ? 'Cancelled; nothing stays on the other host.' : (STEP[moving.state] ?? moving.state)}
        </p>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="actions">
        {moving?.state === 'failed' && (
          <>
            <button type="button" className="btn ghost" onClick={() => void client.moveCancel(moving.id).then(setMoving, (e) => setError(errorText(e)))}>
              Cancel the move
            </button>
            <button type="button" className="btn primary" onClick={() => void client.moveRetry(moving.id).then(setMoving, (e) => setError(errorText(e)))}>
              Retry
            </button>
          </>
        )}
        {moving?.state === 'completed' ? (
          <button type="button" className="btn primary" onClick={() => onMoved(moving.peer, moving.destUid!)}>
            Resume on {moving.peer}
          </button>
        ) : !moving ? (
          <>
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <ConfirmButton type="submit" className="btn primary" disabled={!plan || blocking.length > 0 || (warnings.length > 0 && !confirmed)}>
              Move to {to}
            </ConfirmButton>
          </>
        ) : null}
      </div>
    </form>
  );
}
