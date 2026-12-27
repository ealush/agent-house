// The stack a session is building, beside it: its branches bottom to top, each
// with its PR as it appears and its place in review, and the review itself (or
// a button that starts one, made by this session). Read from gh stack's own
// tracking, else from the PRs based on each other.
import { useContext, useEffect, useState } from 'react';
import { reviewApi, toneOf, type SessionStack, type Tone } from '../reviewApi.ts';
import { ReviewContext } from '../reviewContext.ts';
import { showError } from '../ask.tsx';
import { Dot } from './Spine.tsx';
import { PullAnchor } from '../PullAnchor.tsx';
import { GitHubLink } from '../GitHubLink.tsx';
import './review.css';
import { every } from '../poll.ts';
import { age } from '../agents.ts';
import { copyText } from '../selection.ts';
import { toast } from '../toast.tsx';
import { Icon } from '../icons.tsx';
import { ReadFailed } from './ReadFailed.tsx';
import { errorText } from '../errors.ts';

const api = reviewApi();
const SHORT: Record<string, string> = { unreviewed: 'To review', changes: 'To send', fixing: 'With the agent', rereview: 'Came back', approved: 'Reviewed', merged: 'Merged', closed: 'Closed', skipped: 'Skipped' };

type Row = SessionStack['branches'][number];

function tone(r: Row): Tone {
  if (r.layer) return toneOf(r.layer.status);
  if (!r.pr) return 'off';
  return r.pr.state === 'MERGED' ? 'merged' : r.pr.state === 'CLOSED' ? 'off' : 'todo';
}

function state(r: Row): string {
  if (!r.pr) return 'No PR yet';
  if (r.layer) return SHORT[r.layer.status] ?? r.layer.status;
  if (r.pr.state !== 'OPEN') return r.pr.state === 'MERGED' ? 'Merged' : 'Closed';
  return r.pr.draft ? 'Draft' : 'Open';
}

function checks(r: Row): { text: string; cls: string } | null {
  const c = r.pr?.checks;
  if (!c || r.pr?.state !== 'OPEN') return null;
  if (c.fail) return { text: `${c.fail} failing`, cls: 'bad' };
  if (c.pending) return { text: `${c.pending} running`, cls: 'run' };
  return c.pass ? { text: 'Checks pass', cls: '' } : null;
}

export default function SessionStackPanel({ uid }: { uid: string }) {
  const ctx = useContext(ReviewContext);
  const [data, setData] = useState<SessionStack | null>(null);
  // What this session committed (the app's Commits): newest first, each on its branch.
  const [commits, setCommits] = useState<Awaited<ReturnType<typeof api.sessionCommits>>['commits']>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reads, setReads] = useState(0);

  useEffect(() => {
    let live = true;
    const load = () => {
      void api.sessionCommits(uid).then((c) => live && setCommits(c.commits), () => {});
      return api.sessionStack(uid).then(
        (d) => live && (setData(d), setError(null)),
        (e) => live && setError(errorText(e)),
      );
    };
    void load();
    // PRs appear as the agent opens them.
    const stop = every(10_000, load);
    return () => {
      live = false;
      stop();
    };
  }, [uid, reads]);

  const start = async () => {
    if (!data?.start) return;
    const at = location.hash;
    setBusy(true);
    try {
      const root = data.root;
      const s = await api.create(root, data.start, undefined, uid);
      if (location.hash === at) ctx?.open(s.id, null);
    } catch (e) {
      showError(e, "Couldn't start the review");
    } finally {
      setBusy(false);
    }
  };

  const openMissing = async (branch?: string) => {
    const at = location.hash;
    setBusy(true);
    try {
      const opened = await api.openPulls(uid, branch);
      if (location.hash === at) ctx?.open(opened.stack.id, opened.pr);
    } catch (e) {
      showError(e, "Couldn't open the pull request");
    } finally {
      setBusy(false);
    }
  };

  // One look that failed (there's one every ten seconds) leaves what the last one found.
  const failed = error && <ReadFailed what="Couldn't look for this session's branches." error={error} stale={!!data} onRetry={() => setReads((n) => n + 1)} />;
  if (!data && failed) return <div className="panel-body">{failed}</div>;
  if (!data) return <div className="panel-body"><p className="panel-msg">Looking…</p></div>;
  if (!data.repo) return <div className="panel-body">{failed}<p className="panel-msg">Not a GitHub repository, or gh isn't signed in here.</p></div>;
  if (!data.branches.length && !commits.length)
    return (
      <div className="panel-body">
        {failed}
        <p className="panel-msg">No stacked branches yet.</p>
      </div>
    );

  const prs = data.branches.filter((b) => b.pr).length;
  return (
    <div className="panel-body session-stack">
      {failed}
      <header className="ss-head">
        <span className="section-label first">Stack</span>
        <span className="hint">
          {[`into ${data.trunk}`, data.ghStack !== null ? `GitHub stack #${data.ghStack}` : data.source === 'gh-stack' ? 'gh stack' : 'PRs based on each other', `${prs} of ${data.branches.length} with a PR`].join(' · ')}
        </span>
      </header>
      <ol className="ss-list">
        <li className="ss-trunk mono">
          <span className="ss-rail">
            <span className="sdot trunk sm" aria-hidden />
          </span>
          {data.trunk}
        </li>
        {data.branches.map((r, i) => {
          const c = checks(r);
          return (
            <li key={r.branch} className={`ss-row ${r.current ? 'here' : ''}`}>
              <span className="ss-rail">
                <Dot tone={tone(r)} size="sm" />
              </span>
              <span className="ss-body">
                <span className="ss-top">
                  <span className="mono faint">{r.layer?.role || i + 1}</span>
                  {r.pr ? (
                    <>
                      <PullAnchor className="ss-title" url={r.pr.url} number={r.pr.number} from={uid}>
                        <span className="mono faint">#{r.pr.number}</span> {r.pr.title}
                      </PullAnchor>
                      <GitHubLink url={r.pr.url} number={r.pr.number} />
                    </>
                  ) : (
                    <span className="ss-title">
                      <span className="faint">{r.branch}</span>
                      <button className="btn ghost small" disabled={busy} onClick={() => openMissing(r.branch)}>Create pull request</button>
                    </span>
                  )}
                </span>
                <span className="ss-sub">
                  <span className="mono">{r.branch}</span>
                  {r.current && <span className="ss-here">here</span>}
                  <span>{state(r)}</span>
                  {c && <span className={c.cls}>{c.text}</span>}
                  {r.pr && r.pr.state === 'OPEN' && (
                    <span className="mono">
                      <span className="add-n">+{r.pr.additions}</span> <span className="del-n">−{r.pr.deletions}</span>
                    </span>
                  )}
                </span>
              </span>
              {r.layer && data.review && (
                <button className="btn ghost small" onClick={() => ctx?.open(data.review!.id, r.pr!.number)} aria-label={`Open #${r.pr!.number} in Review`}>
                  Review
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {commits.length > 0 && (
        <section className="ss-commits" aria-label="Commits">
          <span className="section-label">Commits · {commits.length}</span>
          {[...new Set(commits.map((c) => c.branch))].map((branch) => {
            const row = data.branches.find((b) => b.branch === branch);
            // A commit opens its layer's review, or starts the review; with no PR there's none to open.
            const go = row?.layer && data.review ? () => ctx?.open(data.review!.id, row.pr?.number ?? null) : data.start && row?.pr ? () => void start() : null;
            return (
              <div key={branch} className="ss-branch">
                <span className="mono faint">{branch}{row?.pr ? ` · #${row.pr.number}` : ' · No pull request yet'}</span>
                <ul>
                  {commits
                    .filter((c) => c.branch === branch)
                    .map((c) => (
                      <li key={c.sha} className="ss-commit">
                        <button className="ss-commit-open" disabled={!go || busy} onClick={() => go?.()} title={go ? 'Open its review' : 'No pull request to review yet'}>
                          <span className="ss-commit-subject">{c.subject}</span>
                          <span className="ss-sub">
                            <span className="mono">{c.short}</span>
                            <span className="mono">
                              <span className="add-n">+{c.additions}</span> <span className="del-n">−{c.deletions}</span>
                            </span>
                            <span>{age(c.at * 1000)}</span>
                          </span>
                        </button>
                        <button className="icon-btn small" aria-label={`Copy commit hash ${c.short}`} title="Copy Commit Hash" onClick={() => void copyText(c.sha).then((ok) => toast(ok ? 'Copied the commit hash' : "Couldn't copy"))}>
                          <Icon name="copy" size={13} />
                        </button>
                      </li>
                    ))}
                </ul>
              </div>
            );
          })}
          <p className="hint">Committed since this session started, on its branches and not yet on {data.trunk}.</p>
        </section>
      )}
      <footer className="ss-foot">
        {data.review ? (
          <button className="btn" onClick={() => ctx?.open(data.review!.id, null)}>
            Open in Review
          </button>
        ) : data.start ? (
          <>
            <button className="btn primary" disabled={busy} onClick={start}>
              {busy ? 'Starting…' : 'Review this stack'}
            </button>
            <p className="hint">This session is recorded as where the stack was made: fixes come back here, and the reviewer reads this conversation.</p>
          </>
        ) : data.branches.some((b) => !b.pr) ? (
          <>
            <button className="btn primary" disabled={busy} onClick={() => openMissing()}>
              {busy ? 'Opening…' : 'Create pull requests'}
            </button>
            <p className="hint">Opens a pull request for each branch that doesn't have one, then the review of them.</p>
          </>
        ) : (
          <p className="hint">Once its branches have PRs, you can review the stack here.</p>
        )}
      </footer>
    </div>
  );
}
