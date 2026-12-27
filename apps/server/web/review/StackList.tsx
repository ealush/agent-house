import { useEffect, useRef, useState } from 'react';
import type { ReviewAlert, ReviewState, State } from '../api.ts';
import { atWork, reviewApi, type Candidates, type Stack, type StackSummary } from '../reviewApi.ts';
import { AhMenu, dangerApart, type MenuEntry } from '../AhMenu.tsx';
import { askConfirm, showError } from '../ask.tsx';
import { contextMenu } from '../contextMenu.ts';
import { Icon, type IconName } from '../icons.tsx';
import { ListRow } from '../ListRow.tsx';
import { NewButton, SectionLabel } from '../PageHead.tsx';
import { PageHead } from '../PageTitle.tsx';
import { usePullRefresh } from '../pull.ts';
import { shareReviewLink } from '../reviewLinks.ts';
import { copyReviewLink } from '../reviewLinkCopy.ts';
import { canShare } from '../share.ts';
import { Keycaps } from '../shortcuts.tsx';
import { EmptyState, Loading } from '../loadingStates.tsx';
import { Swipe, type SwipeAction } from '../Swipe.tsx';
import { toast } from '../toast.tsx';
import { rememberRoot } from './Compose.tsx';
import { forgetQuestions } from './questions.ts';
import { ReadFailed, failed } from './ReadFailed.tsx';
import { StackMergeDialog } from './StackMerge.tsx';

const api = reviewApi();

const ALERT_WORD: Record<ReviewAlert['kind'], string> = { rereview: 'came back', nopush: 'finished without a push', restack: 'needs a restack', ready: 'is ready to merge' };
const ALERT_RANK: ReviewAlert['kind'][] = ['rereview', 'nopush', 'restack', 'ready'];
export const byRank = (alerts: ReviewAlert[]) => [...alerts].sort((a, b) => ALERT_RANK.indexOf(a.kind) - ALERT_RANK.indexOf(b.kind));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// A project's open PRs, kept a minute: the list asks for every project at once.
const cands = new Map<string, { at: number; v: Promise<Candidates> }>();
function candidatesOf(root: string): Promise<Candidates> {
  const hit = cands.get(root);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  const v = api.candidates(root);
  cands.set(root, { at: Date.now(), v });
  v.catch(() => cands.delete(root));
  return v;
}

type Repo = { root: string; repo: string; trunk: string };

/** The pull requests a repository has open, and how they hang together. */
function repoFacts(c: Candidates): { open: number; said: string } {
  type Tree = Candidates['trees'][number];
  const all = (t: Tree): Tree[] => [t, ...t.children.flatMap(all)];
  const chains = c.trees.filter((t) => t.children.length).slice(0, 2);
  return { open: c.trees.flatMap(all).length, said: chains.map((t) => `${all(t).length} stacked on #${t.pr.number}`).join(' · ') };
}

/**
 * The repositories to start a review from, by name: only those with an open pull request, each as
 * GitHub answers for it. Several checkouts of one repository are one row.
 */
function Repositories({ repos, onPick }: { repos: Repo[]; onPick: (root: string) => void }) {
  const unique = repos.filter((r, i) => repos.findIndex((x) => x.repo === r.repo) === i);
  const [facts, setFacts] = useState<Record<string, ReturnType<typeof repoFacts> | 'failed'>>({});
  const key = unique.map((r) => r.root).join('\n');
  useEffect(() => {
    let live = true;
    for (const r of unique)
      candidatesOf(r.root).then(
        (c) => live && setFacts((f) => ({ ...f, [r.root]: repoFacts(c) })),
        () => live && setFacts((f) => ({ ...f, [r.root]: 'failed' })),
      );
    return () => {
      live = false;
    };
  }, [key]);
  const name = (r: Repo) => r.repo.split('/').pop() ?? r.repo;
  const waiting = unique.some((r) => !facts[r.root]);
  const rows = unique.filter((r) => {
    const f = facts[r.root];
    return f && (f === 'failed' || f.open > 0);
  });
  return (
    <section>
      <SectionLabel first>Open pull requests</SectionLabel>
      <ul className="list-rows" data-rove=".list-row-main">
        {rows.map((r) => {
          const f = facts[r.root];
          const twice = unique.filter((x) => name(x) === name(r)).length > 1;
          return <ListRow key={r.root} title={twice ? r.repo : name(r)} sub={f === 'failed' ? "Couldn't ask GitHub" : f.said} trail={f === 'failed' ? null : `${f.open} open`} onOpen={() => onPick(r.root)} />;
        })}
      </ul>
      {waiting ? <p className="hint">Asking GitHub…</p> : rows.length === 0 && <p className="hint">None in your repositories. New stack takes a link to any pull request.</p>}
    </section>
  );
}

/** The one thing a stack's row says before how far its review is: what it waits on, when that isn't you reading on. Only what needs you is filled. */
function stackState(s: StackSummary, alerts: ReviewAlert[], fixing: ReviewState['fixing']): { tone: string; text: string } | null {
  const a = byRank(alerts)[0];
  if (a) return { tone: 'needs', text: `${a.role || `#${a.pr}`} ${ALERT_WORD[a.kind]}` };
  const busy = s.spine.find((x) => x.status === 'fixing');
  if (busy) {
    const name = busy.role || `#${busy.pr}`;
    const at = fixing.find((f) => f.stackId === s.id && f.pr === busy.pr);
    if (at?.asks) return { tone: 'needs', text: `${name} waits for your answer` };
    return { tone: 'busy', text: !at || atWork(at) ? `Fixing ${name}` : `${name} ${at.phase === 'queued' ? 'queued' : 'sent'}` };
  }
  if (s.checks?.fail) return { tone: 'bad', text: `${plural(s.checks.fail, 'check')} failing` };
  if (s.blockingFindings) return { tone: 'bad', text: `${s.blockingFindings} blocking` };
  const reviewed = !s.spine.some((x) => x.status === 'unreviewed' || x.status === 'changes' || x.status === 'rereview');
  if (s.readyToMerge && reviewed) return { tone: 'ready', text: 'Ready to merge' };
  return null;
}

/** What can be done to a stack: the same list for its buttons, its menu, its keys and its swipe. */
type Verb = { id: string; label: string; icon: IconName; key?: string; name: string; danger?: boolean; quick?: boolean; disabled?: boolean; run: () => void };

function StackRow({ stack: s, alerts, fixing, verbs, narrow, removing, onOpen }: { stack: StackSummary; alerts: ReviewAlert[]; fixing: ReviewState['fixing']; verbs: Verb[]; narrow: boolean; removing: boolean; onOpen: () => void }) {
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const done = s.state !== 'open';
  const says = done ? null : stackState(s, alerts, fixing);
  const swipes: SwipeAction[] = verbs.filter((v) => (v.id === 'merge' || v.id === 'remove') && !v.disabled).map((v) => ({ label: v.id === 'merge' ? 'Merge' : 'Remove', icon: v.icon, tone: v.danger ? 'danger' : 'accent', run: v.run }));
  const items: MenuEntry[] = dangerApart(verbs.map((v) => ({ id: v.id, label: v.label, onAction: v.run, danger: v.danger, disabled: v.disabled, end: v.key ? <Keycaps keys={[v.key === 'Delete' ? 'Del' : v.key]} /> : undefined })));
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const verb = verbs.find((v) => v.key && !v.disabled && (v.key.toLowerCase() === e.key.toLowerCase() || (v.key === 'Delete' && e.key === 'Backspace')));
    if (!verb) return;
    e.preventDefault();
    verb.run();
  };
  const seen = s.spine.filter((x) => x.status === 'approved' || x.status === 'merged').length;
  const progress = done ? (s.merged === s.layers ? plural(s.merged, 'layer') : `${s.merged} of ${s.layers} merged`) : s.merged ? `${s.merged} of ${s.layers} merged${seen > s.merged ? `, ${seen - s.merged} more reviewed` : ''}` : `${seen} of ${s.layers} reviewed`;
  return (
    <li className={`stack-row${removing ? ' removing' : ''}`}>
      <Swipe actions={swipes}>
        <div className="list-row" {...contextMenu(() => setMenu(true))}>
          <button ref={main} type="button" className="list-row-main" disabled={removing} onClick={onOpen} onKeyDown={onKeyDown}>
            <span className="list-row-text">
              <span className="list-row-title" dir="auto">{s.title}</span>
              <span className="list-row-sub">
                {narrow && says && (
                  <>
                    <span className={`stack-says ${says.tone}`}>{says.text}</span>
                    {' · '}
                  </>
                )}
                {(done || narrow) && `${progress} · `}
                {s.repo.split('/').pop()}
              </span>
            </span>
            {!done && !narrow && (
              <span className="list-row-trail">
                {says && <span className={says.tone === 'needs' ? 'tone-pill needs' : `stack-says ${says.tone}`}>{says.text}</span>}
                <span className="stack-seen">{progress}</span>
              </span>
            )}
          </button>
          <span className="list-row-acts">
            {verbs.filter((v) => v.quick).map((v) => (
              <button key={v.id} type="button" className="icon-btn small" aria-label={v.name} data-tip={v.key ? `${v.label} (${v.key})` : v.label} disabled={v.disabled || removing} onClick={v.run}>
                <Icon name={v.icon} size={16} />
              </button>
            ))}
            <button ref={more} type="button" className="icon-btn small list-row-more" aria-label={`${s.title}: more`} aria-haspopup="menu" aria-expanded={menu} disabled={removing} onClick={() => setMenu(!menu)}>
              <Icon name="more" size={16} />
            </button>
            <AhMenu label={s.title} trigger={more} returnFocus={main} open={menu} onOpenChange={setMenu} sheet={narrow} items={items} />
          </span>
        </div>
      </Swipe>
    </li>
  );
}

/** Review's first page: the stacks in review; with none, the repositories to start one from. New stack has both ways in. */
export function StackList({ state, narrow, onOpen, onPick, onOpenSession }: { state: State; narrow: boolean; onOpen: (id: string, pr?: number | null) => void; onPick: () => void; onOpenSession: (uid: string) => void }) {
  const [stacks, setStacks] = useState<StackSummary[] | null>(null);
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [removing, setRemoving] = useState<Set<string>>(() => new Set());
  /** The stack whose merge dialog is up, read in full (its layers' gates) when its row's Merge was chosen. */
  const [merging, setMerging] = useState<Stack | null>(null);
  const [fetching, setFetching] = useState<string | null>(null);
  // What's done is there to look up, not to read past; with nothing in review, it's the page.
  const [showDone, setShowDone] = useState(false);
  // A read that failed is said as one, never as an empty list; what was read before stays.
  const [listError, setListError] = useState<{ stacks: string | null; repos: string | null }>({ stacks: null, repos: null });
  const [retrying, setRetrying] = useState(false);
  const readStacks = () =>
    api.stacks().then(
      (v) => (setStacks(v), setListError((x) => ({ ...x, stacks: null }))),
      (e) => setListError((x) => ({ ...x, stacks: failed(e) })),
    );
  const readRepos = () =>
    api.repos().then(
      (v) => (setRepos(v), setListError((x) => ({ ...x, repos: null }))),
      (e) => setListError((x) => ({ ...x, repos: failed(e) })),
    );
  const reviewKey = JSON.stringify(state.review?.alerts ?? []);
  useEffect(() => {
    void readStacks();
  }, [reviewKey]);
  useEffect(() => {
    void readRepos();
  }, []);
  const retryList = () => {
    setRetrying(true);
    void Promise.all([listError.stacks ? readStacks() : null, listError.repos ? readRepos() : null]).finally(() => setRetrying(false));
  };
  const listFailed = listError.stacks ?? listError.repos;
  // Pulled down from its top on a phone: the stacks and repositories, asked again (pull.ts).
  const listRef = useRef<HTMLDivElement>(null);
  usePullRefresh(listRef, () => Promise.all([readStacks(), readRepos()]));
  const removeStack = async (s: StackSummary) => {
    if (removing.has(s.id)) return;
    const ok = await askConfirm({
      title: `Remove "${s.title}" from Review?`,
      body: 'Its findings, threads and pinned revisions are removed from Review. Nothing changes on GitHub.',
      confirm: 'Remove',
      danger: true,
    });
    if (!ok) return;
    setRemoving((prev) => new Set([...prev, s.id]));
    try {
      await api.remove(s.id);
      forgetQuestions(s.id);
      setStacks((prev) => (prev ? prev.filter((x) => x.id !== s.id) : prev));
      toast(`Removed "${s.title}"`);
    } catch (e) {
      showError(e, "Couldn't remove from Review");
    } finally {
      setRemoving((prev) => {
        const next = new Set(prev);
        next.delete(s.id);
        return next;
      });
    }
  };
  const startMerge = async (s: StackSummary) => {
    if (fetching) return;
    setFetching(s.id);
    try {
      setMerging(await api.stack(s.id));
    } catch (e) {
      showError(e, "Couldn't read the stack");
    } finally {
      setFetching(null);
    }
  };
  const alerts = state.review?.alerts ?? [];
  const open = stacks?.filter((s) => s.state === 'open') ?? [];
  const done = stacks?.filter((s) => s.state !== 'open') ?? [];
  // No stacks and no GitHub repository to start one from.
  const nothing = !listFailed && stacks !== null && repos?.length === 0 && open.length === 0 && done.length === 0;
  const verbs = (s: StackSummary): Verb[] => {
    const session = s.origin ?? s.owner ?? null;
    return [
      ...(s.state === 'open' && s.merged < s.layers ? [{ id: 'merge', label: 'Merge…', name: `Merge ${s.title}`, icon: 'branch' as const, key: 'M', quick: true, disabled: fetching !== null, run: () => void startMerge(s) }] : []),
      { id: 'link', label: 'Copy link', name: `Copy a link to ${s.title}`, icon: 'copy', key: 'L', quick: true, run: () => copyReviewLink(s.id) },
      ...(canShare ? [{ id: 'share', label: 'Share…', name: `Share a link to ${s.title}`, icon: 'share' as const, run: () => shareReviewLink(s.id, s.title) }] : []),
      ...(session ? [{ id: 'session', label: `Open ${session.title}`, name: `Open ${session.title}`, icon: 'sessions' as const, run: () => onOpenSession(session.uid) }] : []),
      { id: 'remove', label: 'Remove from Review…', name: `Remove ${s.title} from Review`, icon: 'trash', key: 'Delete', danger: true, run: () => void removeStack(s) },
    ];
  };
  const row = (s: StackSummary) => {
    const mine = alerts.filter((a) => a.stackId === s.id);
    return <StackRow key={s.id} stack={s} alerts={mine} fixing={state.review?.fixing ?? []} verbs={verbs(s)} narrow={narrow} removing={removing.has(s.id)} onOpen={() => onOpen(s.id, byRank(mine)[0]?.pr ?? null)} />;
  };
  const doneOpen = showDone || open.length === 0;
  return (
    <div className="page review-list" data-title="Review" ref={listRef}>
      <PageHead title="Review">{!nothing && <NewButton label="New stack" round={narrow} onClick={onPick} />}</PageHead>
      {listFailed && <ReadFailed what={listError.stacks ? "Couldn't read your reviews." : "Couldn't read your repositories."} error={listFailed} stale={listError.stacks ? stacks !== null : repos !== null} busy={retrying} onRetry={retryList} />}
      {stacks === null && !listError.stacks && <Loading lines={3} label="Loading reviews" />}
      {nothing && <EmptyState icon="stack" title="Nothing to review yet" detail="Review reads your pull requests one at a time, in the order they merge. Those of your sessions' repositories show up here." action={<NewButton label="New stack" onClick={onPick} />} />}
      {open.length > 0 && (
        <section>
          <SectionLabel first count={open.length > 1 ? open.length : undefined}>
            In review
          </SectionLabel>
          <ul className="list-rows" data-rove=".list-row-main">
            {open.map(row)}
          </ul>
        </section>
      )}
      {stacks !== null && !open.length && !!repos?.length && <Repositories repos={repos} onPick={(root) => (rememberRoot(root), onPick())} />}
      {done.length > 0 && (
        <section>
          <button className="jobs-over" aria-expanded={doneOpen} disabled={open.length === 0} onClick={() => setShowDone(!showDone)}>
            Done <span className="count">{done.length}</span>
            {open.length > 0 && <Icon name={showDone ? 'chevron-down' : 'chevron-right'} size={14} />}
          </button>
          {doneOpen && (
            <ul className="list-rows" data-rove=".list-row-main">
              {done.map(row)}
            </ul>
          )}
        </section>
      )}
      {merging && (
        <StackMergeDialog
          api={api}
          stack={merging}
          onClose={() => setMerging(null)}
          onMerged={() => {
            api.stacks().then(setStacks, () => {});
          }}
          onRefused={() => api.stack(merging.id).then((s) => setMerging((m) => (m?.id === s.id ? s : m)))}
        />
      )}
    </div>
  );
}
