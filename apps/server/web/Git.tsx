import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ConfirmButton } from './ConfirmButton.tsx';
import { onHost, type BranchList, type Changes, type CheckoutsOverview, type CheckoutView, type ExecutionHost, type HostApi, type PullInfo, type WorktreeInfo } from './api.ts';
import { MachineSelect } from './MachineSelect.tsx';
import { EmptyState, Loading } from './loadingStates.tsx';
import { AhMenu, type MenuEntry } from './AhMenu.tsx';
import { ListRow } from './ListRow.tsx';
import { SectionLabel } from './PageHead.tsx';
import { askConfirm, showError } from './ask.tsx';
import { Icon } from './icons.tsx';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { errorText } from './errors.ts';
import { PullAnchor } from './PullAnchor.tsx';
import { GitHubLink } from './GitHubLink.tsx';

// The diff parser is its own module (web/patch.ts): plain TypeScript, so tests can load it.
export { parsePatch } from './patch.ts';
import { parsePatch, type FileDiff, type Line } from './patch.ts';
import { alsoUnsent } from './unsent.ts';
import { every } from './poll.ts';
import { oneAtATime } from './oneAtATime.ts';
import { age } from './agents.ts';

type At = { file: string; i: number };
/**
 * A comment you were writing, by session, with its line as it read: gone to look at something else, you
 * find it as you left it. Until it's sent or cancelled, or the page is loaded again (which waits for it).
 */
const kept = new Map<string, { draft: string; at: (At & { line: Line }) | null }>();
alsoUnsent(() => kept.size > 0);
/** Where that line is now: only if it still says the same, and no other in its file does. */
function stillAt(files: FileDiff[], { file, i, line }: At & { line: Line }): At | null {
  const lines = files.find((f) => f.path === file)?.lines ?? [];
  const same = (l: Line | undefined) => !!l && l.kind === line.kind && l.text === line.text;
  if (same(lines[i]) && lines[i].n === line.n) return { file, i };
  const all = lines.flatMap((l, k) => (same(l) ? [k] : []));
  return all.length === 1 ? { file, i: all[0] } : null;
}

/**
 * Working changes beside the session (F34), and click-a-line to comment (F35):
 * the comment goes to the agent with the file, line and code attached.
 */
export function ChangesPanel({ client, uid, onComment }: { client: HostApi; uid: string; onComment?: (text: string) => Promise<void> }) {
  const [data, setData] = useState<Changes | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<At | null>(null);
  const [draft, setDraft] = useState(() => kept.get(uid)?.draft ?? '');
  /** The comment as you left it: it doesn't take the focus. */
  const [found, setFound] = useState<At | null>(null);
  const [sending, setSending] = useState(false);
  /** Why the comment didn't reach the agent: its words stay in the box. */
  const [unsent, setUnsent] = useState<string | null>(null);
  useEffect(() => setUnsent(null), [open]);

  // While you write, the lines stay as you see them: an agent at work moves them, and the comment would
  // stand under another, and quote it. Read again as soon as it's sent or closed.
  const writing = useRef(false);
  const load = () => {
    if (writing.current) return;
    setError(null);
    // An unchanged answer keeps the old object: no re-parse, no diff re-render every 10 s.
    client
      .changes(uid)
      .then((next) => !writing.current && setData((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next)))
      .catch((e) => !writing.current && setError(e.message));
  };
  useEffect(() => {
    load();
    return every(10_000, load);
  }, [uid, client]);

  const files = useMemo(() => (data ? parsePatch(data.patch) : []), [data]);
  /** The comment's line and words, here and kept for when you come back. None of either: it's done with. */
  const comment = (at: At | null, words: string) => {
    const was = writing.current;
    writing.current = !!at;
    setOpen(at);
    setDraft(words);
    const line = at && files.find((f) => f.path === at.file)?.lines[at.i];
    if (words.trim()) kept.set(uid, { draft: words, at: at && line ? { ...at, line } : null });
    else kept.delete(uid);
    if (was && !at) load();
  };
  // The first time the changes are here: the comment you left, on its line. That line gone, its words
  // are in the box of the next one you open.
  const looked = useRef(false);
  useLayoutEffect(() => {
    if (!data || looked.current) return;
    looked.current = true;
    const left = kept.get(uid);
    const at = left?.at ? stillAt(files, left.at) : null;
    if (!left || !at) return;
    comment(at, left.draft);
    setFound(at);
  }, [data]);
  const untracked = data?.files.filter((f) => f.code === '??' || f.code === '?') ?? [];
  const copied = data?.files.filter((f) => f.copied) ?? [];
  // A long patch is cut, so what it holds isn't the whole change: git's own summary counts that.
  const whole = (word: string) => Number(data?.stat.match(new RegExp(`(\\d+) ${word}`))?.[1] ?? 0);
  const totals = data?.truncated
    ? { files: data.files.length, add: whole('insertion'), del: whole('deletion') }
    : files.reduce((t, f) => ({ ...t, add: t.add + f.add, del: t.del + f.del }), { files: files.length + untracked.length + copied.length, add: 0, del: 0 });

  async function submit(file: string, line: Line) {
    if (!draft.trim() || !onComment || sending) return;
    const where = line.n ? `${file}:${line.n}` : file;
    setSending(true);
    setUnsent(null);
    try {
      await onComment(`Comment on ${where}${line.kind === 'del' ? ' (removed line)' : ''}:\n> ${line.text.trim()}\n\n${draft.trim()}`);
      kept.delete(uid);
      comment(null, '');
    } catch (e) {
      setUnsent(`Couldn't send it: ${errorText(e)}`);
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <div className="panel-body">
        {error && <p className="panel-msg">{error}</p>}
        {!data && !error && <p className="panel-msg">Loading changes…</p>}
        {data && !files.length && !untracked.length && !copied.length && <p className="panel-msg">Working tree clean on {data.branch}.</p>}
        {/* ↑↓ walk the commentable lines; Enter opens a comment on one. */}
        <div className="diff" data-rove=".dl[tabindex='0']">
          {files.map((f) => (
            <section key={f.path}>
              <div className="diff-file">
                <span className="grow">{f.path}</span>
                <span className="add-n">+{f.add.toLocaleString()}</span>
                <span className="del-n">-{f.del.toLocaleString()}</span>
              </div>
              {f.lines.map((l, i) => (
                <div key={i}>
                  <div
                    className={`dl ${l.kind}`}
                    tabIndex={l.kind !== 'hunk' && onComment ? 0 : undefined}
                    role={l.kind !== 'hunk' && onComment ? 'button' : undefined}
                    aria-label={l.kind !== 'hunk' && onComment ? `Comment on ${f.path} line ${l.n ?? ''}` : undefined}
                    onClick={() => {
                      if (l.kind === 'hunk' || !onComment) return;
                      comment(open?.file === f.path && open.i === i ? null : { file: f.path, i }, draft);
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                        e.preventDefault();
                        e.currentTarget.click();
                      }
                    }}
                  >
                    <span className="ln">{l.n ?? '…'}</span>
                    <span className="code">{l.text || ' '}</span>
                  </div>
                  {open?.file === f.path && open.i === i && (
                    <div className="comment-box" data-confirm>
                      <textarea
                        autoFocus={open !== found}
                        value={draft}
                        onChange={(e) => comment(open, e.target.value)}
                        placeholder="Comment for the agent… (Ctrl+Enter sends, Esc cancels)"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && draft.trim()) {
                            e.preventDefault();
                            submit(f.path, l);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            const line = e.currentTarget.closest('.comment-box')?.previousElementSibling as HTMLElement | null;
                            comment(null, '');
                            line?.focus();
                          }
                        }}
                      />
                      {unsent && <p className="form-error" role="alert">{unsent}</p>}
                      <div className="actions">
                        <button className="btn ghost small" onClick={() => comment(null, '')}>
                          Cancel
                        </button>
                        <ConfirmButton className="btn primary small" disabled={!draft.trim() || sending} onClick={() => submit(f.path, l)}>
                          {sending ? 'Sending…' : 'Send to agent'}
                        </ConfirmButton>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </section>
          ))}
          {copied.length > 0 && (
            <section>
              <div className="diff-file diff-warn">
                <span className="grow">Copied files about to be committed</span>
                <span className="add-n">{copied.length.toLocaleString()}</span>
              </div>
              <p className="diff-note">ah copied these into the checkout. They may hold secrets, so their contents aren’t shown.</p>
              {copied.map((c) => (
                <div key={c.path} className="dl ctx">
                  <span className="ln">!</span>
                  <span className="code">{c.path}</span>
                </div>
              ))}
            </section>
          )}
          {untracked.length > 0 && (
            <section>
              <div className="diff-file">
                <span className="grow">untracked</span>
                <span className="add-n">{untracked.length.toLocaleString()}</span>
              </div>
              {untracked.map((u) => (
                <div key={u.path} className="dl ctx">
                  <span className="ln">?</span>
                  <span className="code">{u.path}</span>
                </div>
              ))}
            </section>
          )}
          {data?.truncated && <p className="panel-msg">Patch truncated; open a shell for the rest.</p>}
        </div>
      </div>
      <div className="panel-foot">
        {data ? (
          <>
            ⎇ {data.branch} · {totals.files.toLocaleString()} file{totals.files === 1 ? '' : 's'}{untracked.length ? ` (${untracked.length.toLocaleString()} new)` : ''} <span className="add-n">+{totals.add.toLocaleString()}</span> <span className="del-n">-{totals.del.toLocaleString()}</span>
            {data.truncated && ` · the first ${files.length.toLocaleString()} shown`}
            {onComment ? ' · click a line to comment for the agent' : ''}
          </>
        ) : (
          ' '
        )}
      </div>
    </>
  );
}

// ---------- branch picker: the header pill (Branch.tsx) opens a dropdown of recent local
// branches plus remote-tracking ones; typing filters them, and a name that
// matches nothing is offered as a new branch to create.

export function BranchMenu({ client, uid, close, onSwitched }: { client: HostApi; uid: string; close: () => void; onSwitched: () => void }) {
  const [list, setList] = useState<BranchList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    client.branches(uid).then(setList).catch((e) => setLoadError(errorText(e)));
  }, [client, uid]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const all = list?.branches ?? [];
    const kept = needle ? all.filter((b) => b.name.toLowerCase().includes(needle)) : all;
    return [...kept].sort((a, b) => Number(b.current) - Number(a.current));
  }, [list, q]);

  const name = q.trim();
  const create = name && !rows.some((b) => b.name === name) ? name : null;
  const count = rows.length + (create ? 1 : 0);
  const at = Math.min(active, Math.max(count - 1, 0));

  async function choose(branch: string) {
    if (busy) return;
    // A branch checked out in another worktree can never switch here — git
    // refuses even after its session is terminated, because the managed
    // worktree is kept so the ended session can resume. Fail inline with the
    // same actionable message the server returns, without a round trip.
    const held = rows.find((b) => b.name === branch)?.worktree;
    if (held) {
      setError(`branch '${branch}' is already checked out in worktree at '${held}' — open that worktree, or remove it (the branch itself is kept) to free the name`);
      return;
    }
    setBusy(branch);
    setError(null);
    try {
      await client.switchBranch(uid, branch);
      close();
      onSwitched();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="picker branch-picker" aria-label="Switch branch">
      <div className="picker-title">Switch branch</div>
      <label className="field branch-search">
        <input data-unsent="search"
          data-ahead
          autoFocus
          value={q}
          placeholder="Search or create a branch…"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={200}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setActive((i) => Math.min(count - 1, i + 1));
            else if (e.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
            else if (e.key === 'Enter') {
              const pick = at < rows.length ? rows[at].name : create;
              if (pick) choose(pick);
            } else return;
            e.preventDefault();
          }}
        />
      </label>
      {loadError && <p className="panel-msg">{loadError}</p>}
      {!list && !loadError && <p className="panel-msg">Loading branches…</p>}
      {list && (
        <div className="branch-rows">
          {rows.map((b, i) => {
            const held = !b.current && !!b.worktree;
            return (
            <div key={b.name} className={`picker-row ${i === at ? 'on' : ''}`}>
              <button type="button" className="picker-name" disabled={!!busy || held} onMouseMove={() => i !== at && setActive(i)} onClick={() => choose(b.name)}
                title={held ? `Already checked out in worktree at ${b.worktree} — open that worktree or remove it (the branch is kept)` : b.remote ? 'Remote branch — checks out with tracking' : b.current ? ((list?.dirty ?? 0) > 0 ? `Current branch · ${list!.dirty.toLocaleString()} uncommitted change${list!.dirty === 1 ? '' : 's'}` : 'Current branch') : `Switch to ${b.name}`}>
                <Icon name="branch" size={13} />
                <span className="branch-name">{b.name}{b.current && (list?.dirty ?? 0) > 0 && <span className="dirty-marker" aria-hidden="true">*</span>}</span>
                {b.current && <span className="check">✓</span>}
                {held && !b.current && <span className="hint">in worktree</span>}
                {!held && b.remote && !b.current && <span className="hint">remote</span>}
                {busy === b.name && <span className="hint">switching…</span>}
              </button>
            </div>
            );
          })}
          {create && (
            <div className={`picker-row ${rows.length === at ? 'on' : ''}`}>
              <button type="button" className="picker-name" disabled={!!busy} onMouseMove={() => rows.length !== at && setActive(rows.length)} onClick={() => choose(create)}
                title={`Create a new branch ${create}`}>
                <Icon name="plus" size={13} />
                <span className="branch-name">Create “{create}”</span>
                {busy === create && <span className="hint">switching…</span>}
              </button>
            </div>
          )}
          {!count && <p className="panel-msg">No branches yet — type a name to create one.</p>}
        </div>
      )}
      {error && <div className="picker-foot"><span>{error}</span></div>}
    </div>
  );
}

/**
 * A phone's way to the branch: its header has no room for the pill, so the session's
 * ··· menu opens this sheet, the same switcher, with the pull request when there is one.
 */
export function BranchSheet({ client, uid, branch, onSwitched, onClose }: { client: HostApi; uid: string; branch: string; onSwitched: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(ref, onClose);
  const [pr, setPr] = useState<PullInfo | null>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    client
      .pull(uid)
      .then((p) => setPr(p.number && p.url ? p : null))
      .catch(() => {});
  }, [client, uid, branch]);
  return (
    <dialog ref={ref} className="dialog branch-sheet" aria-label="Branch" {...dialogProps}>
      <SheetBar onClose={dismiss} title="Branch" />
      <p className="branch-now">
        <Icon name="branch" size={14} /> <span className="mono">{branch}</span>
        {pr?.url && (
          <>
            <PullAnchor className="btn small primary" url={pr.url} number={pr.number!} label={`Open #${pr.number} in Review`} from={uid}>
              Review #{pr.number}
            </PullAnchor>
            <GitHubLink className="btn small" url={pr.url} number={pr.number!}>
              GitHub <Icon name="external" size={12} />
            </GitHubLink>
          </>
        )}
      </p>
      <BranchMenu client={client} uid={uid} close={dismiss} onSwitched={onSwitched} />
    </dialog>
  );
}

// ---------- managed worktrees (F30)

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}

function fmtAge(atSeconds: number): string {
  if (!atSeconds) return '';
  const days = Math.floor((Date.now() / 1000 - atSeconds) / 86400);
  if (days >= 1) return `idle ${days}d`;
  const hours = Math.floor((Date.now() / 1000 - atSeconds) / 3600);
  if (hours >= 1) return `idle ${hours}h`;
  return 'active just now';
}

/** Size cell: allocated bytes when measured, a state note otherwise. Measured sizes keep the state in the tooltip. */
function sizeLabel(wt: WorktreeInfo): { text: string; title: string } {
  if (wt.sizeTooLarge) return { text: 'too large to measure', title: 'This worktree has too many files to size in the background.' };
  if (wt.sizeBytes === null) return { text: 'measuring…', title: 'Size is being measured in the background.' };
  const exact = `${wt.sizeBytes.toLocaleString()} bytes on disk${wt.logicalBytes !== null ? `, ${wt.logicalBytes.toLocaleString()} bytes of files` : ''}`;
  return { text: `${wt.sizePartial ? '~' : ''}${fmtSize(wt.sizeBytes)} on disk`, title: exact };
}

export function WorktreesDialog({
  client: hub,
  machines = [],
  onClose,
  onShell,
  onOpenSession,
  onNewSession,
  supportsCheckouts = false,
}: {
  client: HostApi;
  /** The machines of this ah's House, each with checkouts of its own (HSE-7); none before one joins. */
  machines?: ExecutionHost[];
  onClose: () => void;
  /** `machine`: the joined host it's on; '' for the ah itself. */
  onShell: (path: string, machine: string) => void;
  onOpenSession?: (uid: string) => void;
  onNewSession?: (cwd: string, machine: string) => void;
  supportsCheckouts?: boolean;
}) {
  const [machine, setMachine] = useState('');
  const client = onHost(hub, machine);
  const pick = (machines.length > 0 || !!machine) && <MachineSelect machines={machines} value={machine} onChange={setMachine} className="space-select" />;
  const shell = (path: string) => onShell(path, machine);
  if (supportsCheckouts) {
    return <CheckoutsDialog client={client} machine={machine} pick={pick} onClose={onClose} onShell={shell} onOpenSession={onOpenSession} onNewSession={onNewSession && ((cwd) => onNewSession(cwd, machine))} />;
  }
  return <LegacyWorktreesDialog client={client} pick={pick} onClose={onClose} onShell={shell} />;
}

function CheckoutsDialog({
  client,
  machine,
  pick,
  onClose,
  onShell,
  onOpenSession,
  onNewSession,
}: {
  client: HostApi;
  machine: string;
  pick: ReactNode;
  onClose: () => void;
  onShell: (path: string) => void;
  onOpenSession?: (uid: string) => void;
  onNewSession?: (cwd: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(ref, onClose);
  const [data, setData] = useState<CheckoutsOverview | null>(() => lastSeen.get(machine) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [gcBusy, setGcBusy] = useState(false);

  // An answer about the machine chosen before is not this one's.
  const asked = useRef(client);
  asked.current = client;
  // One question at a time: with many worktrees an answer takes the host longer than the time
  // between two, and asking on top of it made every answer slower still.
  const list = useMemo(
    () =>
      oneAtATime(() =>
        client.checkouts().then(
          (next) => {
            lastSeen.set(machine, next);
            if (asked.current !== client) return;
            setData(next);
            setError(null);
          },
          (e) => {
            if (asked.current === client) setError(errorText(e));
          },
        ),
      ),
    [client, machine],
  );
  const load = list.ask;
  useEffect(() => ref.current?.showModal(), []);
  useEffect(() => {
    setData(lastSeen.get(machine) ?? null);
    setSummary(null);
    setError(null);
    load();
    return every(3000, list.tick);
  }, [client]);

  async function runGcNow() {
    if (gcBusy) return;
    setGcBusy(true);
    setSummary(null);
    try {
      const res = await client.runCheckoutsGc(false);
      setSummary(
        res.reclaimed.length
          ? `Reclaimed ${res.reclaimed.length} checkout${res.reclaimed.length === 1 ? '' : 's'} (${fmtSize(res.reclaimedBytes)}). Branches preserved.`
          : 'No eligible clean checkouts to reclaim right now.',
      );
      load();
    } catch (e) {
      showError(e, "Couldn't run cleanup");
    } finally {
      setGcBusy(false);
    }
  }

  async function togglePin(c: CheckoutView) {
    setBusyId(c.id);
    try {
      await client.pinCheckout(c.id, !c.pinned);
      load();
    } catch (e) {
      showError(e, "Couldn't update pin");
    } finally {
      setBusyId(null);
    }
  }

  async function runCheck(c: CheckoutView) {
    setBusyId(c.id);
    try {
      const updated = await client.checkCheckout(c.id);
      setSummary(
        updated.integration?.clean
          ? `${c.branch ?? c.id} merges cleanly into ${updated.integration.trunk}.`
          : updated.integration?.conflicts.length
            ? `${c.branch ?? c.id} conflicts with ${updated.integration.trunk} in ${updated.integration.conflicts.join(', ')}.`
            : updated.integration?.error ?? 'Compatibility check complete.',
      );
      load();
    } catch (e) {
      showError(e, "Couldn't check compatibility");
    } finally {
      setBusyId(null);
    }
  }

  async function recreate(c: CheckoutView) {
    setBusyId(c.id);
    try {
      await client.recreateCheckout(c.id);
      setSummary(`Recreated checkout ${c.branch ?? c.id}.`);
      load();
    } catch (e) {
      showError(e, "Couldn't recreate checkout");
    } finally {
      setBusyId(null);
    }
  }

  async function remove(c: CheckoutView) {
    const dirty = c.dirty > 0;
    const ok = await askConfirm({
      title: `Remove ${c.branch ?? c.id}?`,
      body: dirty
        ? `${c.dirty.toLocaleString()} uncommitted change${c.dirty === 1 ? '' : 's'} will be deleted. The branch itself is kept.`
        : 'The worktree checkout will be reclaimed. The branch itself is kept so the session can resume.',
      confirm: 'Remove',
      danger: true,
    });
    if (!ok) return;
    setBusyId(c.id);
    try {
      await client.removeCheckout(c.id, dirty || c.pinned);
      load();
    } catch (e) {
      showError(e, "Couldn't remove checkout");
    } finally {
      setBusyId(null);
    }
  }

  const s = data?.storage;
  const repos = data?.repositories.filter((r) => r.checkouts.length > 0) ?? [];
  const warn = s && (s.underPressure ? 'Low on disk' : s.overBudget ? 'Over the disk budget' : !s.gcEnabled ? 'Not cleaned up automatically' : null);
  return (
    <dialog ref={ref} className="dialog wide worktrees-dialog" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <div className="capture-head">
        <h2>Worktrees</h2>
        {pick}
        <button className="btn ghost small desk-close" onClick={dismiss}>
          Close
        </button>
      </div>
      <div className="wt-body">
        {s && s.counts.total > 0 && (
          <div className="wt-disk">
            <span
              title={`In use ${fmtSize(s.activeBytes)}, kept ${fmtSize(s.retainedBytes)}. ${s.gcEnabled ? `A merged one with nothing uncommitted is cleaned up after ${data.policy.mergedRetentionHours} hours, an unmerged one after ${data.policy.unmergedRetentionDays} days. Branches are kept.` : ''}`}
            >
              {fmtSize(s.totalBytes)} on disk{s.diskFreeBytes !== null && s.underPressure && <>, {fmtSize(s.diskFreeBytes)} free</>}
              {warn && <span className="wt-warn"> · {warn}</span>}
            </span>
            {s.counts.reclaimable > 0 && (
              <button className="btn small" disabled={gcBusy} onClick={runGcNow}>
                {gcBusy ? 'Cleaning up…' : `Clean up ${fmtSize(s.reclaimableBytes)}`}
              </button>
            )}
          </div>
        )}
        {summary && (
          <p className="hint" role="status">
            {summary}
          </p>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        {!data && !error && <Loading label="Loading worktrees" />}
        {data && repos.length === 0 && <EmptyState icon="branch" title="No worktrees" detail="A coding agent started in a Git repository gets a folder and a branch of its own, and they're listed here." />}
        {repos.map((repo, i) => {
          const here = repo.checkouts.filter((c) => c.exists);
          const gone = repo.checkouts.filter((c) => !c.exists);
          const row = (c: CheckoutView) => (
            <CheckoutRow
              key={c.id}
              c={c}
              busy={busyId === c.id}
              onOpen={
                onOpenSession && c.owner?.live
                  ? () => {
                      onClose();
                      onOpenSession(c.owner!.uid);
                    }
                  : undefined
              }
              onShell={() => onShell(c.path)}
              onCheck={() => runCheck(c)}
              onPin={() => togglePin(c)}
              onRecreate={() => recreate(c)}
              onRemove={() => remove(c)}
            />
          );
          return (
            <section key={repo.repoRoot} aria-label={repo.name}>
              <SectionLabel
                first={i === 0}
                action={
                  onNewSession && (
                    <button
                      className="btn ghost small"
                      aria-label={`New session in ${repo.name}`}
                      onClick={() => {
                        onClose();
                        onNewSession(repo.repoRoot);
                      }}
                    >
                      New session
                    </button>
                  )
                }
              >
                {repo.name}
              </SectionLabel>
              <ul className="list-rows">{here.map(row)}</ul>
              {gone.length > 0 && (
                <details className="wt-gone">
                  <summary>{gone.length} cleaned up, branch kept</summary>
                  <ul className="list-rows">{gone.map(row)}</ul>
                </details>
              )}
            </section>
          );
        })}
      </div>
    </dialog>
  );
}

/** What the dialog last heard from each machine: opened again, it has its rows at once. */
const lastSeen = new Map<string, CheckoutsOverview>();

/**
 * One worktree: its branch, whose it is, and only what's out of the ordinary about it (uncommitted
 * work, commits of its own, files another one changes too, a conflict). The row opens its session;
 * the rest is on hover, a right click or its ···.
 */
function CheckoutRow({ c, busy, onOpen, onShell, onCheck, onPin, onRecreate, onRemove }: { c: CheckoutView; busy: boolean; onOpen?: () => void; onShell: () => void; onCheck: () => void; onPin: () => void; onRecreate: () => void; onRemove: () => void }) {
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const tree = c.kind === 'worktree';
  const name = c.branch ?? 'No branch';
  const bad = c.integration && !c.integration.clean ? (c.integration.conflicts.length ? `Conflicts with ${c.integration.trunk}` : 'Merge check failed') : null;
  const facts = [
    c.owner?.title,
    !tree && 'main folder',
    c.dirty > 0 && `${c.dirty.toLocaleString()} uncommitted`,
    c.ahead > 0 && `${c.ahead} ahead`,
    c.exists && tree && c.merged && c.ahead > 0 && 'merged',
    c.integration?.clean && 'merges cleanly',
    c.pinned && 'pinned',
  ].filter(Boolean);
  const when = [c.sizeBytes !== null && fmtSize(c.sizeBytes), c.lastActivityAt && age(c.lastActivityAt)].filter(Boolean).join(' · ');
  const items: MenuEntry[] = [
    ...(onOpen ? [{ id: 'open', label: 'Open session', onAction: onOpen }] : []),
    ...(c.exists ? [{ id: 'shell', label: 'Open a shell', onAction: onShell }] : []),
    ...(tree && !c.exists ? [{ id: 'recreate', label: 'Recreate', disabled: busy, onAction: onRecreate }] : []),
    ...(tree && c.exists && c.branch ? [{ id: 'check', label: 'Check that it merges', disabled: busy, onAction: onCheck }] : []),
    ...(tree ? [{ id: 'pin', label: c.pinned ? 'Allow automatic cleanup' : 'Keep from cleanup', disabled: busy, onAction: onPin }] : []),
    ...(tree && c.exists ? [{ separator: true as const }, { id: 'remove', label: c.lifecycle === 'active' ? 'Remove (in use)' : 'Remove…', danger: true, disabled: busy || c.lifecycle === 'active', onAction: onRemove }] : []),
  ];
  return (
    <ListRow
      title={
        <span dir="auto" title={c.path}>
          {name}
        </span>
      }
      sub={
        <>
          {bad && (
            <span className="wt-bad" title={c.integration!.conflicts.join('\n') || c.integration!.error || undefined}>
              {bad}
            </span>
          )}
          {c.overlaps.length > 0 && (
            <span className="wt-warn" title={c.overlaps.map((o) => `${o.branch ?? o.checkoutId}: ${o.files.slice(0, 5).join(', ')}${o.files.length > 5 ? ` and ${o.files.length - 5} more` : ''}`).join('\n')}>
              {bad && <span className="wt-sep"> · </span>}
              {c.overlaps.length === 1 ? `Same files as ${c.overlaps[0].branch ?? 'another'}` : `Same files as ${c.overlaps.length} others`}
            </span>
          )}
          {(bad || c.overlaps.length > 0) && facts.length > 0 && <span className="wt-sep"> · </span>}
          {facts.join(' · ')}
          {when && <span className="wt-when">{facts.length > 0 && ' · '}{when}</span>}
        </>
      }
      trail={when}
      onOpen={onOpen}
      onMenu={() => setOpen(true)}
      actions={
        <>
          {c.exists ? (
            <button className="btn ghost small" onClick={onShell}>
              Shell
            </button>
          ) : (
            tree && (
              <button className="btn ghost small" disabled={busy} onClick={onRecreate}>
                Recreate
              </button>
            )
          )}
          <button ref={more} type="button" className="icon-btn small list-row-more" aria-label={`${name}: more`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name="more" size={16} />
          </button>
          <AhMenu label={name} trigger={more} open={open} onOpenChange={setOpen} items={items} />
        </>
      }
    />
  );
}

function LegacyWorktreesDialog({ client, pick, onClose, onShell }: { client: HostApi; pick: ReactNode; onClose: () => void; onShell: (path: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(ref, onClose);
  const [list, setList] = useState<WorktreeInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bySize, setBySize] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const asked = useRef(client);
  asked.current = client;
  const load = () => client.worktrees().then((rows) => { if (asked.current === client) { setList(rows); setError(null); } }).catch((e) => asked.current === client && setError(e.message));
  useEffect(() => ref.current?.showModal(), []);
  useEffect(() => {
    setList(null);
    setSummary(null);
    setError(null);
    setSelecting(false);
    load();
    return every(2000, load);
  }, [client]);

  const orphans = useMemo(() => (list ?? []).filter((wt) => wt.orphan), [list]);
  const totalBytes = (list ?? []).reduce((n, wt) => n + (wt.sizeBytes ?? 0), 0);
  const orphanBytes = orphans.reduce((n, wt) => n + (wt.sizeBytes ?? 0), 0);
  const anyMeasured = (list ?? []).some((wt) => wt.sizeBytes !== null);
  const rows = useMemo(() => {
    const all = [...(list ?? [])];
    // Unmeasured and partial rows sort last: their true place is unknown.
    if (bySize) all.sort((a, b) => Number(a.sizePartial || a.sizeBytes === null) - Number(b.sizePartial || b.sizeBytes === null) || (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1));
    return all;
  }, [list, bySize]);
  const picked = orphans.filter((wt) => selected.has(wt.path));
  const pickedBytes = picked.reduce((n, wt) => n + (wt.sizeBytes ?? 0), 0);

  async function remove(wt: WorktreeInfo) {
    const dirty = wt.dirty > 0;
    const ok = await askConfirm({
      title: `Remove ${wt.branch}?`,
      body: dirty
        ? `${wt.dirty.toLocaleString()} uncommitted change${wt.dirty === 1 ? '' : 's'} will be deleted. The branch itself is kept.`
        : 'The worktree will be removed. The branch itself is kept.',
      confirm: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await client.removeWorktree(wt.path, dirty);
      load();
    } catch (e) {
      showError(e, "Couldn't remove the worktree");
    }
  }

  function startCleanup() {
    // Clean orphans start checked; dirty ones are listed unchecked, and
    // checking one opts that item into the force path only.
    setSelected(new Set(orphans.filter((wt) => wt.dirty === 0).map((wt) => wt.path)));
    setSummary(null);
    setSelecting(true);
  }

  function toggle(path: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  async function removeSelected() {
    if (!picked.length || busy) return;
    const lines = picked.map((wt) => `⎇ ${wt.branch} · ${sizeLabel(wt).text}${wt.dirty ? ` · ${wt.dirty.toLocaleString()} uncommitted (will be force-removed)` : ''}`);
    const ok = await askConfirm({
      title: `Remove ${picked.length} worktree${picked.length === 1 ? '' : 's'}?`,
      body: `${lines.join('\n')}\n\nAbout ${fmtSize(pickedBytes)} will be reclaimed. Branches are kept. Every item is re-checked before removal: one that came back into use or changed state is skipped and reported.`,
      confirm: 'Remove selected',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const { results } = await client.removeWorktreesBulk(
        picked.map((wt) => wt.path),
        picked.filter((wt) => wt.dirty > 0).map((wt) => wt.path),
      );
      const done = results.filter((r) => r.ok);
      const failed = results.filter((r) => !r.ok);
      const reclaimed = done.reduce((n, r) => n + r.reclaimedBytes, 0);
      setSummary(
        `Removed ${done.length} worktree${done.length === 1 ? '' : 's'}, reclaimed about ${fmtSize(reclaimed)}.` +
          (failed.length ? ` ${failed.length} skipped: ${failed.map((r) => `${r.path.split('/').pop()} (${r.error ?? 'failed'})`).join('; ')}` : ''),
      );
      setSelecting(false);
      setSelected(new Set());
      load();
    } catch (e) {
      showError(e, "Couldn't remove the worktrees");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="dialog wide" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <div className="capture-head">
        <h2>Worktrees</h2>
        {pick}
        <button className="btn ghost small desk-close" onClick={dismiss}>
          Close
        </button>
      </div>
      {list && list.length > 0 && (
        <p className="panel-msg">
          {list.length} worktree{list.length === 1 ? '' : 's'}
          {anyMeasured ? `, using ${fmtSize(totalBytes)}` : ', measuring sizes…'} · {orphans.length} orphaned
          {orphans.length && anyMeasured ? ` (${fmtSize(orphanBytes)})` : ''}
        </p>
      )}
      {summary && <p className="panel-msg">{summary}</p>}
      {error && <p className="panel-msg">{error}</p>}
      {list?.length === 0 && <p className="panel-msg">No ah-managed worktrees yet. Tick “Isolated git worktree” when starting a session.</p>}
      {list && list.length > 0 && (
        <div className="actions">
          <button className="btn ghost small" onClick={() => setBySize((v) => !v)}>
            {bySize ? 'Default order' : 'Sort by size'}
          </button>
          {!selecting && orphans.length > 0 && (
            <button className="btn small" onClick={startCleanup}>
              Clean up orphans
            </button>
          )}
          {selecting && (
            <>
              <button className="btn ghost small" disabled={busy} onClick={() => setSelecting(false)}>
                Cancel
              </button>
              <button className="btn small danger" disabled={busy || !picked.length} onClick={() => removeSelected()}>
                {busy ? 'Removing…' : `Remove ${picked.length} selected (about ${fmtSize(pickedBytes)})`}
              </button>
            </>
          )}
        </div>
      )}
      <p className="panel-msg hint">Removing a worktree deletes its checkout. The branch itself is kept.</p>
      {(() => {
        const live = rows.filter((wt) => wt.live.length > 0);
        const rest = rows.filter((wt) => wt.live.length === 0);
        const restHead = rest.length > 0 && rest.every((wt) => wt.orphan) ? 'Orphaned' : 'Not in use';
        const renderRow = (wt: WorktreeInfo) => {
          const size = sizeLabel(wt);
          const inUse = wt.live.length > 0;
          return (
            <li key={wt.path} className={selecting && !wt.orphan ? 'dim' : undefined}>
              {selecting && (
                <input
                  type="checkbox"
                  className="wt-check"
                  disabled={!wt.orphan}
                  checked={selected.has(wt.path)}
                  onChange={() => toggle(wt.path)}
                  title={!wt.orphan ? 'Live or resumable session; cannot be removed in bulk' : wt.dirty ? 'Uncommitted changes; checking opts into force removal' : 'Remove this orphan'}
                />
              )}
              <div className="stack">
                <span>⎇ {wt.branch}</span>
                <span className="sub">
                  {wt.repo.split('/').pop()} · {wt.dirty ? `${wt.dirty.toLocaleString()} uncommitted` : 'clean'} · {wt.ahead} ahead
                  {inUse ? ` · in use by ${wt.live.map((l) => l.name).join(', ')}` : wt.orphan ? ' · orphaned' : ' · saved session'}
                  {wt.lastActivityAt ? ` · ${fmtAge(wt.lastActivityAt)}` : ''}
                </span>
                <span className="sub" title={size.title}>
                  {size.text}
                </span>
              </div>
              {!selecting && (
                <>
                  <button className="btn small" onClick={() => onShell(wt.path)}>
                    Open shell
                  </button>
                  <button className="btn ghost small danger" disabled={inUse} onClick={() => remove(wt)} title={inUse ? 'In use' : 'Remove'}>
                    Remove
                  </button>
                </>
              )}
            </li>
          );
        };
        return (
          <>
            {live.length > 0 && (
              <>
                <h3 className="section-label">In use</h3>
                <ul className="worktrees">{live.map(renderRow)}</ul>
              </>
            )}
            {rest.length > 0 && (
              <>
                <h3 className="section-label">{restHead}</h3>
                {restHead === 'Orphaned' && <p className="panel-msg hint">No session uses these any more.</p>}
                <ul className="worktrees">{rest.map(renderRow)}</ul>
              </>
            )}
          </>
        );
      })()}
    </dialog>
  );
}
