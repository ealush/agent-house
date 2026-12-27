import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { HostApi, ReviewAlert, State } from '../api.ts';
import { parseReviewHash, reviewApi, stillAt, STATUS_WORD, atWork, layerTone, type Attachment, type Finding, type Layer, type OwnerSuggestion, type Stack } from '../reviewApi.ts';
import { reviewHash } from '../reviewCalls.ts';
import { askConfirm, canUndoDelete, showError } from '../ask.tsx';
import { askText } from '../askMore.ts';
import { Icon } from '../icons.tsx';
import { ListRow } from '../ListRow.tsx';
import { SettingRow } from '../SettingRow.tsx';
import { Popover } from '../ModelPicker.tsx';
import { shareReviewLink } from '../reviewLinks.ts';
import { copyReviewLink } from '../reviewLinkCopy.ts';
import { canShare } from '../share.ts';
import { age, look } from '../agents.ts';
import { AgentLogo } from '../logos.tsx';
import { forgetQuestions, keepWriting, writingOf } from './questions.ts';
import { Thread } from './Thread.tsx';
import { LayerView, stored } from './Layer.tsx';
import { DispatchDialog, PlanDialog } from './Dispatch.tsx';
import { Compose } from './Compose.tsx';
import { Dot, StackRail, forkUnder, layerLine } from './Spine.tsx';
import { StackAbout } from './Context.tsx';
import { byRank, StackList } from './StackList.tsx';
import { StackMergeDialog } from './StackMerge.tsx';
import { ReviewerSheet } from './ReviewerSheet.tsx';
import { planStackMerge, type Method } from './stackMerge.ts';
import { ReadFailed, failed } from './ReadFailed.tsx';
import { FindingUndo } from './Findings.tsx';
import './review.css';
import { toast } from '../toast.tsx';
import { errorText } from '../errors.ts';
import { useStill } from '../still.ts';

const api = reviewApi();
const STATUS_WORDS: Record<string, string> = { busy: 'working', waiting: 'needs you', attention: 'done', idle: 'idle' };
const ago = (t: number) => (age(t) === 'now' ? 'just now' : `${age(t)} ago`);

function useRoute() {
  const [route, setRoute] = useState(() => parseReviewHash(location.hash));
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    const on = () => setRoute(parseReviewHash(location.hash));
    window.addEventListener('popstate', on);
    window.addEventListener('hashchange', on);
    return () => {
      shown.current = false;
      window.removeEventListener('popstate', on);
      window.removeEventListener('hashchange', on);
    };
  }, []);
  /** A new place is a history entry (Back walks back through layers); fixing up the current one replaces it. */
  const go = useCallback((stack: string | null, pr: number | null, opts: { replace?: boolean; pick?: boolean } = {}) => {
    const url = `#${reviewHash(stack, pr, opts.pick)}`;
    const entry = { ah: { page: 'review', selected: null }, back: { page: 'review', selected: null } };
    // Fixing up a place keeps what's behind it, which may be nothing (a link opened straight at it).
    if (opts.replace) history.replaceState({ ...history.state, ah: entry.ah }, '', url);
    else history.pushState(entry, '', url);
    if (shown.current) setRoute({ stack, pr, pick: !!opts.pick });
    // You went elsewhere and came back while the host was at it: Review is on screen anew, and goes where the address does.
    else window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, []);
  return { ...route, go };
}

// ---------- one stack

/**
 * A session the stack is tied to: the one fixes go to, or the one that made it
 * (whose conversation, live or ended, is the why behind the stack).
 */
/** What a session is to the stack, in a word or two: where it works, or that the review was opened from it. */
function ownerWhy(s: OwnerSuggestion, owner = true): string {
  return s.origin && owner ? 'the review was opened from it' : !s.live ? 'ended' : s.reason === 'branch' ? `on ${s.branch}` : 'in this repository';
}

/** The sessions a stack's fixes could go to, and what a menu says while there's none to pick: looking, none, or that they couldn't be read. */
function useOwners(stackId: string, key?: string) {
  const [opts, setOpts] = useState<OwnerSuggestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    api.owners(stackId).then(
      (found) => live && setOpts(found),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [stackId, key, reads]);
  const none = opts?.length ? null : error ? (
    <>
      <p className="hint pad" role="alert">Couldn't look for agents: {error}</p>
      <button role="menuitem" onClick={() => setReads((n) => n + 1)}>Try again</button>
    </>
  ) : (
    <p className="hint pad">{opts ? 'No agent works in this repository.' : 'Looking…'}</p>
  );
  return { opts, none };
}

/**
 * Who the stack's findings go to, chosen from the stack's menu as well as its card: on a layer
 * there's no card, and a review opened from a session that can't fix anything (one in plan
 * mode, say) had no way there to send its fixes elsewhere.
 */
function OwnerItems({ stack, close, onStack }: { stack: Stack; close: () => void; onStack: (s: Stack) => void }) {
  const { opts, none } = useOwners(stack.id);
  return (
    <div role="group" aria-label="Fixes go to">
      <p className="hint pad">Fixes go to</p>
      {none}
      {opts?.map((s) => (
        <button
          key={s.uid}
          aria-checked={stack.owner?.uid === s.uid}
          role="menuitemradio"
          onClick={async () => {
            close();
            try {
              onStack(await api.update(stack.id, { ownerUid: s.uid }));
              toast(`Fixes go to ${s.title}`);
            } catch (e) {
              showError(e, "Couldn't change who gets the fixes");
            }
          }}
        >
          <AgentLogo id={s.agent} size={14} />
          <span className="grow">{s.title}</span>
          <span className="hint">{ownerWhy(s)}</span>
          {stack.owner?.uid === s.uid && <Icon name="check" size={14} />}
        </button>
      ))}
    </div>
  );
}

function SessionRow({ kind, stack, onStack, onOpenSession }: { kind: 'owner' | 'origin'; stack: Stack; onStack: (s: Stack) => void; onOpenSession: (uid: string) => void }) {
  const { opts, none } = useOwners(stack.id, stack.origin?.key);
  const o = kind === 'owner' ? stack.owner : stack.origin;
  const agent = o && look(o.agent).name;
  const sub = o
    ? [o.title, agent !== o.title && agent, o.live ? (STATUS_WORDS[o.status] ?? o.status) : kind === 'owner' ? 'ended; sending resumes it' : 'ended', o.branch && `on ${o.branch}`].filter(Boolean).join(' · ')
    : kind === 'owner'
      ? 'No agent yet. The first findings you send choose it'
      : 'Not recorded. The reviewer reads the conversation of the session you pick';
  return (
    <SettingRow name={kind === 'owner' ? 'Fixes go to' : 'Made in'} sub={sub}>
      {o && (o.live || kind === 'origin') && (
        <button className="btn small" onClick={() => onOpenSession(o.uid)} title={o.live ? undefined : 'Its conversation, read-only; you can resume it there'}>
          {o.live ? 'Open session' : 'Read the conversation'}
        </button>
      )}
        <Popover label="Change…" className="btn small" align="right" up={false} menu={kind === 'owner' ? 'Change the owner' : 'Change where it came from'}>
          {(close) => (
            <div className="review-menu">
              {none}
              {opts?.map((s) => (
                <button
                  key={s.uid}
                  role="menuitemradio"
                  aria-checked={o?.uid === s.uid}
                  onClick={async () => {
                    close();
                    try {
                      onStack(await api.update(stack.id, kind === 'owner' ? { ownerUid: s.uid } : { originUid: s.uid }));
                    } catch (e) {
                      showError(e, kind === 'owner' ? "Couldn't change the owner" : "Couldn't change it");
                    }
                  }}
                >
                  <AgentLogo id={s.agent} size={14} />
                  <span className="grow">{s.title}</span>
                  <span className="hint">{ownerWhy(s, kind === 'owner')}</span>
                  {o?.uid === s.uid && <Icon name="check" size={14} />}
                </button>
              ))}
            </div>
          )}
        </Popover>
    </SettingRow>
  );
}

type Next = { /** Its title is only its size: the button says which. */ bare?: boolean; tone: 'needs' | 'busy' | 'ready' | 'todo' | 'done'; title: string; body: string; pr: number | null; action: string | null; merge?: boolean };

/** The one thing to do next on the stack, and the button that does it. */
function upNext(stack: Stack, alerts: ReviewAlert[]): Next {
  const name = (l: Layer) => l.role || `#${l.pr}`;
  const open = stack.layers.filter((l) => l.state === 'open');
  const agent = stack.owner?.agent ? look(stack.owner.agent).name : 'the agent';
  const who = (l: Layer) => (l.dispatch?.targetAgent ? look(l.dispatch.targetAgent).name : agent);
  // Review the stack through before merging any of it: a layer ready to merge waits while one above is unread.
  const unread = open.some((l) => l.status === 'unreviewed');
  const a = byRank(alerts).filter((x) => !(unread && x.kind === 'ready'))[0];
  const al = a && stack.layers.find((l) => l.pr === a.pr);
  if (a && al) {
    const v = al.current?.verdict;
    if (a.kind === 'rereview') {
      const fixed = v?.items.filter((i) => i.verdict === 'addressed').length ?? 0;
      const partly = v?.items.filter((i) => i.verdict !== 'addressed').length ?? 0;
      return {
        tone: 'needs',
        title: `${name(al)} came back from ${who(al)}`,
        body: v ? `The reviewer checked the push: ${v.summary || `${fixed} fixed${partly ? `, ${partly} not fully` : ''}.`}` : al.reviewed ? "It changed since your review. The diff shows what's new." : "You haven't reviewed this layer yet, so it opens whole.",
        pr: al.pr,
        action: `${al.reviewed ? 'Re-review' : 'Review'} ${name(al)}`,
      };
    }
    if (a.kind === 'nopush') return { tone: 'needs', title: `${who(al)} finished ${name(al)} without pushing`, body: 'Look at the session, or send the findings again.', pr: al.pr, action: `Open ${name(al)}` };
    if (a.kind === 'restack')
      return { tone: 'needs', title: `${name(al)} needs a restack`, body: al.ghStack !== null ? `It no longer sits on top of ${al.baseRef}. GitHub won't merge the stack until it does.` : `The layer under it merged. Its own commits need moving onto ${stack.trunk}.`, pr: al.pr, action: `Open ${name(al)}` };
    return { tone: 'ready', title: `${name(al)} is ready to merge`, body: '', pr: al.pr, action: `Open ${name(al)}` };
  }
  const changes = open.find((l) => l.status === 'changes');
  // Every layer reviewed and nothing holding any back: the stack goes in one go.
  const plan = planStackMerge(stack, stack.mergeMethod);
  if (open.length > 1 && !changes && plan.lands.length === open.length && !plan.review.length)
    return { tone: 'ready', title: 'The stack is ready to merge', body: `${open.length} layers into ${stack.trunk}, bottom up.`, pr: null, action: 'Merge the stack', merge: true };
  if (changes) return { tone: 'needs', title: `${name(changes)} has ${changes.open} finding${changes.open === 1 ? '' : 's'} to send`, body: '', pr: changes.pr, action: `Open ${name(changes)}` };
  const first = open.find((l) => l.status !== 'skipped');
  const todo = open.find((l) => l.status === 'unreviewed');
  if (todo) {
    const r = todo.current;
    const size = r ? `${r.files} file${r.files === 1 ? '' : 's'} +${r.additions} −${r.deletions}` : '';
    // The stack's title is over it already.
    const same = todo.title === stack.title && !!size;
    return { tone: 'todo', bare: same, title: same ? size : todo.title, body: same ? '' : size, pr: todo.pr, action: `Review ${name(todo)}` };
  }
  if (first?.status === 'approved' && first.gates.every((g) => g.ok)) return { tone: 'ready', title: `${name(first)} is ready to merge`, body: '', pr: first.pr, action: `Open ${name(first)}` };
  const fixing = open.find((l) => l.status === 'fixing');
  if (fixing?.dispatch?.kind === 'merge') return { tone: 'busy', title: `${who(fixing)} is merging the stack${fixing.pr === open.at(-1)?.pr ? '' : ` up to ${name(fixing)}`}`, body: 'The layers turn merged as GitHub lands them. You get a push if it stops short.', pr: fixing.pr, action: null };
  if (fixing?.dispatch?.kind === 'github') return { tone: 'busy', title: `Changes requested on ${name(fixing)}`, body: 'Its author has them on GitHub. It comes back here for a re-review when they push.', pr: fixing.pr, action: null };
  const d = fixing?.dispatch;
  if (fixing && d && !atWork(d))
    return d.asks
      ? { tone: 'needs', title: `${who(fixing)} needs your answer`, body: d.phase === 'queued' ? `What you sent about ${name(fixing)} waits until then.` : `It's fixing ${name(fixing)}.`, pr: fixing.pr, action: `Open ${name(fixing)}` }
      : { tone: 'busy', title: `${name(fixing)} is ${d.phase === 'queued' ? 'queued for' : 'sent to'} ${who(fixing)}`, body: 'You get a push and an Inbox card when it comes back.', pr: fixing.pr, action: null };
  if (fixing) return { tone: 'busy', title: `${who(fixing)} is fixing ${name(fixing)}`, body: 'You get a push and an Inbox card when it comes back.', pr: fixing.pr, action: null };
  if (first) return { tone: 'todo', title: `${name(first)}: ${STATUS_WORD[first.status].toLowerCase()}`, body: '', pr: first.pr, action: `Open ${name(first)}` };
  return { tone: 'done', title: 'Every layer is merged or closed', body: `${stack.layers.filter((l) => l.state === 'merged').length} merged into ${stack.trunk}.`, pr: null, action: null };
}

function UpNext({ next, onOpen, onMerge, onMergeAll }: { next: Next; onOpen: (pr: number) => void; onMerge: () => void; /** Merge the whole stack, beside what's next: on a wide page. */ onMergeAll?: () => void }) {
  const box = useRef<HTMLElement>(null);
  useStill(box);
  return (
    <section ref={box} className={`up-next ${next.tone}${next.bare ? ' bare' : ''}`} aria-label={next.tone === 'busy' ? 'Waiting' : next.tone === 'done' ? 'Done' : 'Up next'}>
      <div className="grow">
        <h2>{next.title}</h2>
        {next.body && <p>{next.body}</p>}
      </div>
      {((next.action && (next.pr !== null || next.merge)) || onMergeAll) && (
        <div className="up-next-do">
          {next.action && (next.pr !== null || next.merge) && (
            <button className={`btn primary ${next.tone === 'todo' ? 'calm' : ''}`} onClick={() => (next.merge ? onMerge() : onOpen(next.pr!))}>
              {next.action}
            </button>
          )}
          {onMergeAll && (
            <button type="button" className="btn ghost merge-all" onClick={onMergeAll}>
              Merge the stack…
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** The open layers still in draft on GitHub. */
const draftsOf = (stack: Stack) => stack.layers.filter((l) => l.state === 'open' && l.draft);

/** Take every draft in the stack out of draft on GitHub, once you've said so. */
async function readyDrafts(stack: Stack, onStack: (s: Stack) => void) {
  const drafts = draftsOf(stack);
  if (!drafts.length) return;
  const names = drafts.map((l) => l.role || `#${l.pr}`).join(', ');
  const ok = await askConfirm({
    title: drafts.length === 1 ? `Mark ${names} ready for review?` : `Mark all ${drafts.length} drafts ready for review?`,
    body: `${names} ${drafts.length === 1 ? 'comes' : 'come'} out of draft on GitHub, where reviewers and checks that skip drafts see ${drafts.length === 1 ? 'it' : 'them'}.`,
    confirm: drafts.length === 1 ? 'Ready for review' : `Ready all ${drafts.length}`,
  });
  if (!ok) return;
  try {
    const out = await api.readyAll(stack.id);
    onStack(out.stack);
    const name = (pr: number) => stack.layers.find((l) => l.pr === pr)?.role || `#${pr}`;
    if (out.failed.length) showError(new Error(out.failed.map((f) => `${name(f.pr)}: ${f.why}`).join('; ')), out.ready.length ? `${out.ready.length} ready; GitHub refused ${out.failed.length}` : "GitHub didn't take them out of draft");
    else toast(out.ready.length === 1 ? `${name(out.ready[0])} is ready for review` : `${out.ready.length} layers ready for review`);
  } catch (e) {
    showError(e, "Couldn't mark them ready");
  }
}

/** On a phone, where there's no rail: the stack's layers, top to trunk, a row each, with what it changes and what it waits on. */
function Layers({ stack, onOpen }: { stack: Stack; onOpen: (pr: number) => void }) {
  const name = (l: Layer) => l.role || `#${l.pr}`;
  return (
    <section aria-label="Layers in merge order">
      <ul className="list-rows layer-rows" data-rove=".list-row-main">
        {stack.layers.map((l, i) => ({ l, i })).reverse().map(({ l, i }) => {
          const tone = layerTone(l);
          const sent = l.dispatch && (l.dispatch.state === 'sent' || l.dispatch.state === 'working') ? l.dispatch.findings.length : 0;
          const fork = forkUnder(stack, i);
          const facts: ReactNode[] = [
            <span className="mono">{name(l)}</span>,
            l.status !== 'unreviewed' ? <span className={`stack-says ${tone}`}>{layerLine(l)}</span> : l.draft && 'Draft',
            l.role && `#${l.pr}`,
            fork && <span className="fork">on {name(fork)}, not {name(stack.layers[i - 1])}</span>,
            l.checks.fail > 0 ? <span className="bad">{l.checks.fail} check{l.checks.fail === 1 ? '' : 's'} failing</span> : l.checks.pending > 0 && `${l.checks.pending} check${l.checks.pending === 1 ? '' : 's'} running`,
            sent > 0 && !l.open && `${sent} finding${sent === 1 ? '' : 's'} sent`,
            l.current && `${l.current.files} file${l.current.files === 1 ? '' : 's'} +${l.current.additions} −${l.current.deletions}`,
          ].filter(Boolean);
          return (
            <ListRow
              key={l.pr}
              lead={<Dot tone={tone} size="sm" />}
              title={<span title={l.title}>{l.title}</span>}
              sub={facts.map((f, n) => (
                <Fragment key={n}>
                  {n > 0 && ' · '}
                  {f}
                </Fragment>
              ))}
              onOpen={() => onOpen(l.pr)}
            />
          );
        })}
        <li className="layer-trunk mono">
          <Icon name="branch" size={14} /> {stack.trunk}
        </li>
      </ul>
    </section>
  );
}

type Plan = { path: string | null; text: string | null };
/** What each stack is for, as last read: its page has it at once when you come back, and reads it again. */
const plans = new Map<string, Plan>();

function Cockpit({ stack, alerts, narrow, onStack, onOpen, onOpenSession, onMerge }: { stack: Stack; alerts: ReviewAlert[]; narrow: boolean; onStack: (s?: Stack) => void; onOpen: (pr: number | null) => void; onOpenSession: (uid: string) => void; onMerge: () => void }) {
  const [plan, setPlan] = useState<Plan | null>(() => plans.get(stack.id) ?? null);
  const [reading, setReading] = useState(false);
  const image = useCallback((src: string) => api.imageUrl(stack.id, src), [stack.id]);
  useEffect(() => {
    api.plan(stack.id).then(
      (read) => {
        plans.set(stack.id, read);
        setPlan(read);
      },
      () => setPlan((had) => (had?.path === stack.planPath ? had : { path: stack.planPath, text: null })),
    );
  }, [stack.id, stack.planPath]);
  const choosePlan = async () => {
    await askText({ title: 'Plan file', body: "A markdown file with the stack's plan. Its owner table labels the layers (H0, F1…); the reviewer reads the rest.", label: 'Path', placeholder: '~/code/feature-plan.md', value: stack.planPath ?? '', confirm: 'Use it', failed: "Couldn't use that plan", save: async (path) => onStack(await api.update(stack.id, { planPath: path })) });
  };
  const addDecision = async () => {
    await askText({ title: 'Pin a decision', body: 'Every reviewer answer and every message to the agent holds the code to it.', label: 'Decision', confirm: 'Pin', failed: "Couldn't pin it", save: async (text) => onStack(await api.addDecision(stack.id, text, null)) });
  };
  const next = upNext(stack, alerts);
  // Not beside its own button, when merging is what's next.
  const mergeAll = stack.layers.some((l) => l.state === 'open') && !next.merge ? onMerge : undefined;
  return (
    <div className="cockpit">
      {reading && <PlanDialog path={stack.planPath} text={plan?.text ?? null} image={image} onClose={() => setReading(false)} />}
      <StackAbout
        api={api}
        stack={stack}
        plan={plan?.text ?? null}
        image={image}
        onPlan={() => setReading(true)}
        narrow={narrow}
        onMerge={narrow ? mergeAll : undefined}
      >
        <UpNext next={next} onOpen={(pr) => onOpen(pr)} onMerge={onMerge} onMergeAll={narrow ? undefined : mergeAll} />
        {narrow && <Layers stack={stack} onOpen={(pr) => onOpen(pr)} />}
      </StackAbout>
      {/* After what the stack is for, which it stands under. */}
      {plan && (
        <details className="stack-details">
          <summary>Stack details</summary>
          <SessionRow kind="origin" stack={stack} onStack={(s) => onStack(s)} onOpenSession={onOpenSession} />
          <SessionRow kind="owner" stack={stack} onStack={(s) => onStack(s)} onOpenSession={onOpenSession} />
          <SettingRow name="Plan" sub={stack.planPath ? <span title={stack.planPath}>{stack.planPath.split('/').pop()}</span> : plan?.text ? "The first pull request's description" : 'None. A plan names the layers and gives the reviewer your contracts'}>
            {plan?.text && (
              <button className="btn small" onClick={() => setReading(true)}>
                Read
              </button>
            )}
            <button className="btn small" onClick={choosePlan}>
              {stack.planPath ? 'Change…' : 'Choose a file…'}
            </button>
          </SettingRow>
          <SettingRow name="Decisions" sub={stack.decisions.length ? undefined : 'None. The reviewer and the agent are held to what you pin here'}>
            <button className="btn small" onClick={addDecision}>
              Pin a decision…
            </button>
          </SettingRow>
          {stack.decisions.length > 0 && (
            <ul className="decisions">
              {stack.decisions.map((d) => (
                <li key={d.id}>
                  <span className="grow">
                    {d.text}
                    {d.from && <small className="dim">{d.from}. Not a rule until you pin it yourself.</small>}
                  </span>
                  <button
                    className="icon-btn small"
                    aria-label="Unpin decision"
                    data-tip="Unpin"
                    onClick={async () => {
                      if (!(await askConfirm({ title: 'Unpin this decision?', body: d.text, confirm: 'Unpin' }))) return;
                      try {
                        onStack(await api.removeDecision(stack.id, d.id));
                        toast('Decision unpinned');
                      } catch (e) {
                        showError(e, "Couldn't unpin decision");
                      }
                    }}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
    </div>
  );
}

function StackScreen({ client, state, id, pr, pick, narrow, go, onOpenSession }: { client: HostApi; state: State; id: string; pr: number | null; pick: boolean; narrow: boolean; go: (stack: string | null, pr: number | null, opts?: { replace?: boolean; pick?: boolean }) => void; onOpenSession: (uid: string) => void }) {
  const [stack, setStack] = useState<Stack | null>(null);
  const [findings, setFindings] = useState<Finding[]>([]);
  // Whether the findings were read yet, and why the last read failed: none read is not "no findings".
  const [findingsRead, setFindingsRead] = useState<{ read: boolean; error: string | null }>({ read: false, error: null });
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Bumped by Refresh from GitHub: the layer reads its context again too.
  const [fresh, setFresh] = useState(0);
  const [syncing, setSyncing] = useState(false);
  // On a phone the reviewer is a sheet on the overview and a tab on a layer; on a desktop it's a panel beside both.
  const [asking, setAsking] = useState(false);
  // The button that brought the reviewer's sheet up: focus goes back to it.
  const opener = useRef<HTMLElement | null>(null);
  const ask = (on: boolean, from?: HTMLElement | null) => {
    if (on) opener.current = from ?? (document.activeElement as HTMLElement | null);
    setAsking(on);
  };
  const [panel, setPanel] = stored<'open' | 'closed'>('ah.review.panel', 'closed');
  // Under 900px there's no room beside the page: the reviewer floats over it when asked for, and folds back.
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(1200);
  useEffect(() => {
    if (!box) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);
  const compact = !narrow && width < 900;
  const [floating, setFloating] = useState(false);
  const shown = compact ? floating : panel === 'open';
  const showPanel = (on: boolean) => (compact ? setFloating(on) : setPanel(on ? 'open' : 'closed'));
  // What you've brought to the reviewer and not asked about yet; it waits while you move between layers.
  const [attached, setAttached] = useState<Attachment[]>(() => writingOf(id).attached);
  useEffect(() => keepWriting(id, { attached }), [id, attached]);
  const [focus, setFocus] = useState({ n: 0, text: '' });
  // A reviewer answer you're sending to the agent, from the layer you're on.
  const [handing, setHanding] = useState<string | null>(null);
  const [mergingAll, setMergingAll] = useState(false);
  // Merging handed to the agent: up to which layer, and how.
  const [agentMerge, setAgentMerge] = useState<{ upTo: number; method: Method } | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const load = useCallback(
    () => api.stack(id).then((s) => void (live.current && (setStack(s), setError(null))), (e) => void (live.current && setError(failed(e)))),
    [id],
  );
  const loadFindings = useCallback(
    () =>
      api.findings(id).then(
        (f) => void (live.current && (setFindings(f), setFindingsRead({ read: true, error: null }))),
        (e) => void (live.current && setFindingsRead((x) => ({ read: x.read, error: failed(e) }))),
      ),
    [id],
  );

  // The host's watcher moves things on (a fix lands, a check passes): reload when its alerts change, and now and then.
  const reviewKey = JSON.stringify(state.review ?? null);
  useEffect(() => {
    load();
    loadFindings();
  }, [id, reviewKey]);
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 15_000);
    return () => clearInterval(t);
  }, [id]);
  // A stack just opened syncs in the background; pick up its result.
  useEffect(() => {
    if (!stack?.syncing) return;
    const t = setTimeout(load, 1500);
    return () => clearTimeout(t);
  }, [stack?.syncing, stack?.syncedAt]);

  const order = useMemo(() => stack?.layers.map((l) => l.pr) ?? [], [stack]);
  const layer = stack && pr !== null ? stack.layers.find((l) => l.pr === pr) : null;
  // On a phone a layer is a page over the stack's, so Back finds the stack; from layer to layer it stays one page.
  const open = (p: number | null) => go(id, p, { replace: !narrow || (p !== null && pr !== null) });

  // j / k are the next and previous layer. ⌘⌥↑ / ⌘⌥↓ (Ctrl+Alt off a Mac) go the way they point: the
  // trunk is at the bottom, so up is the next one. Not while typing.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const chord = (e.metaKey || e.ctrlKey) && e.altKey && !e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp');
      if (e.defaultPrevented || pick || (!chord && (e.metaKey || e.ctrlKey || e.altKey))) return;
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"], dialog')) return;
      const forward = chord ? e.key === 'ArrowUp' : e.key === 'j';
      if (!chord && e.key !== 'j' && e.key !== 'k') return;
      const i = pr === null ? -1 : order.indexOf(pr);
      const next = forward ? order[i + 1] : i <= 0 ? null : order[i - 1];
      if (next === undefined) return;
      e.preventDefault();
      go(id, next ?? null, { replace: true });
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [order, pr, id, pick]);

  if (error && !stack)
    return (
      <div className="page">
        <p className="panel-msg">{error}</p>
        <button className="btn" onClick={() => go(null, null)}>
          All stacks
        </button>
      </div>
    );
  if (!stack)
    return (
      <div className="page review-stack loading">
        <p className="panel-msg">Loading review…</p>
      </div>
    );

  if (pick)
    return (
      <Compose
        stack={stack}
        narrow={narrow}
        onBack={() => history.back()}
        onDone={(s) => {
          setStack(s);
          toast('Added to the stack');
          if (stillAt(s.id, 'add')) go(s.id, null, { replace: true });
        }}
      />
    );

  const sync = async () => {
    setSyncing(true);
    try {
      setStack(await api.sync(stack.id));
      setError(null);
      setFresh((n) => n + 1);
      void loadFindings();
      toast('Refreshed from GitHub');
    } catch (e) {
      showError(e, "Couldn't refresh from GitHub");
    } finally {
      setSyncing(false);
    }
  };
  const move = async (from: number, by: -1 | 1) => {
    const next = [...order];
    const i = next.indexOf(from);
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    try {
      setStack(await api.update(stack.id, { order: next }));
    } catch (e) {
      showError(e, "Can't go there");
    }
  };
  const merged = stack.layers.filter((l) => l.state === 'merged').length;
  const ghStacks = [...new Set(stack.layers.filter((l) => l.state === 'open' && l.ghStack !== null).map((l) => l.ghStack!))];
  const counted = stack.layers.filter((l) => l.state !== 'skipped' && l.state !== 'closed').length;
  const alerts = (state.review?.alerts ?? []).filter((a) => a.stackId === stack.id);
  const activeLayer = layer?.state === 'open' ? layer : stack.layers.find((l) => l.pr === stack.next && l.state === 'open') ?? stack.layers.find((l) => l.state === 'open') ?? null;
  const targetSession = stack.owner ?? stack.origin;

  const stackItems = (close: () => void) => (
    <>
      {stack.layers.some((l) => l.state === 'open') && <button role="menuitem" onClick={() => (close(), setMergingAll(true))}>Merge the stack…</button>}
      {draftsOf(stack).length > 0 && <button role="menuitem" onClick={() => (close(), void readyDrafts(stack, setStack))}>{draftsOf(stack).length === 1 ? 'Ready for review…' : `Ready for review (all ${draftsOf(stack).length})…`}</button>}
      <button role="menuitem" onClick={() => (close(), go(stack.id, null, { pick: true }))}>Add pull requests…</button>
      <button role="menuitem"
        onClick={async () => {
          close();
          await askText({
            title: 'Rename stack',
            label: 'Name',
            value: stack.title,
            confirm: 'Rename',
            failed: "Couldn't rename the stack",
            save: async (title) => {
              setStack(await api.update(stack.id, { title }));
              toast('Renamed');
            },
          });
        }}
      >
        Rename…
      </button>
      {stack.link && (
        <button role="menuitem"
          disabled={!stack.link.ok}
          title={stack.link.why ?? undefined}
          onClick={async () => {
            close();
            const l = stack.link!;
            const names = l.prs.map((n) => `#${n}`).join(', ');
            const ok = await askConfirm({
              title: l.onto === null ? 'Make these a stack on GitHub?' : `Add ${l.prs.length === 1 ? 'this' : 'these'} to stack #${l.onto} on GitHub?`,
              body: `${names} ${l.onto === null ? 'become a stack on GitHub, bottom to top' : `go on top of stack #${l.onto}`}. GitHub then merges a PR with the PRs under it, and rebases the rest itself. Unstack it on GitHub to undo.`,
              confirm: l.onto === null ? 'Make a stack' : 'Add to the stack',
            });
            if (!ok) return;
            try {
              setStack(await api.link(stack.id));
              toast('A stack on GitHub now');
            } catch (e) {
              showError(e, "Couldn't make the stack on GitHub");
            }
          }}
        >
          {stack.link.ok ? (stack.link.onto === null ? 'Make it a stack on GitHub…' : `Add to stack #${stack.link.onto} on GitHub…`) : `Not a stack on GitHub: ${stack.link.why}`}
        </button>
      )}
      {stack.methods.length > 1 &&
        stack.methods.map((m) => (
          <button role="menuitem"
            key={m}
            onClick={async () => {
              close();
              try {
                setStack(await api.update(stack.id, { mergeMethod: m }));
                toast(`Merge method: ${m}`);
              } catch (e) {
                showError(e, "Couldn't change merge method");
              }
            }}
          >
            <span className="grow">Merge with {m === 'merge' ? 'a merge commit' : m === 'squash' ? 'squash' : 'rebase'}</span>
            {stack.mergeMethod === m && <Icon name="check" size={14} />}
          </button>
        ))}
      <button role="menuitem"
        className="danger"
        onClick={async () => {
          close();
          if (!(await askConfirm({ title: `Remove "${stack.title}" from Review?`, body: 'Its findings, threads and pinned revisions are removed from Review. Nothing changes on GitHub.', confirm: 'Remove', danger: true }))) return;
          try {
            await api.remove(stack.id);
            forgetQuestions(stack.id);
            toast('Removed from Review');
            if (stillAt(stack.id)) go(null, null);
          } catch (e) {
            showError(e, "Couldn't remove from Review");
          }
        }}
      >
        Remove from Review
      </button>
    </>
  );

  const layerItems = (l: Layer) => (close: () => void) => (
    <>
      <button role="menuitem" onClick={() => (close(), copyReviewLink(stack.id, l.pr))}>Copy link to {l.role || `#${l.pr}`}</button>
      {canShare && <button role="menuitem" onClick={() => (close(), shareReviewLink(stack.id, `${stack.title} · ${l.role || `#${l.pr}`}`, l.pr))}>Share link to {l.role || `#${l.pr}`}…</button>}
      {l.state === 'open' && <button role="menuitem" onClick={() => (close(), setMergingAll(true))}>Merge the stack…</button>}
      {l.state === 'open' && (
        <>
          <button role="menuitem"
            onClick={async () => {
              close();
              await askText({ title: `Label #${l.pr}`, body: 'A short name for the layer (H0, F2, docs).', label: 'Label', value: l.role, confirm: 'Save', failed: "Couldn't label it", save: async (role) => setStack(await api.setLayer(stack.id, l.pr, { role })) });
            }}
          >
            Label this layer…
          </button>
          <button role="menuitem" onClick={() => (close(), move(l.pr, -1))}>Merge earlier</button>
          <button role="menuitem" onClick={() => (close(), move(l.pr, 1))}>Merge later</button>
          <button role="menuitem"
            onClick={async () => {
              close();
              try {
                setStack(await api.setLayer(stack.id, l.pr, { skipped: true }));
                toast(`Skipped #${l.pr}`);
              } catch (e) {
                showError(e, "Couldn't skip layer");
              }
            }}
          >
            Skip (won't merge)
          </button>
        </>
      )}
      {l.state === 'skipped' && (
        <button role="menuitem"
          onClick={async () => {
            close();
            try {
              setStack(await api.setLayer(stack.id, l.pr, { skipped: false }));
              toast(`Brought #${l.pr} back`);
            } catch (e) {
              showError(e, "Couldn't restore layer");
            }
          }}
        >
          Bring this layer back
        </button>
      )}
      {stack.layers.length > 1 && (
        <button role="menuitem"
          className="danger"
          onClick={async () => {
            close();
            if (!(await askConfirm({ title: `Take #${l.pr} out of the stack?`, body: `Its findings and threads go. Nothing changes on GitHub.${stack.source === 'tree' ? " New PRs on the stack's branches stop joining it." : stack.source === 'native' ? ` It stops following GitHub's stack #${stack.ghStack}.` : ''}`, confirm: 'Take out', danger: true }))) return;
            try {
              setStack(await api.removeLayer(stack.id, l.pr));
              toast(`Removed #${l.pr} from stack`);
              if (stillAt(stack.id, l.pr)) go(stack.id, null, { replace: true });
            } catch (e) {
              showError(e, "Couldn't take it out");
            }
          }}
        >
          Take out of the stack
        </button>
      )}
      {stack.state === 'open' && <OwnerItems stack={stack} close={close} onStack={setStack} />}
    </>
  );

  const discuss = (a: Attachment, note = '') => {
    setAttached((xs) => (xs.some((x) => x.key === a.key) ? xs : [...xs, a].slice(-8)));
    showPanel(true);
    if (narrow) ask(true);
    setFocus((f) => ({ n: f.n + 1, text: note }));
  };
  const pinDecision = async (seed: string) => {
    await askText({
      title: 'Pin a decision',
      body: 'Every reviewer answer and every message to the agent holds the code to it.',
      label: 'Decision',
      value: seed,
      confirm: 'Pin',
      failed: "Couldn't pin it",
      save: async (text) => {
        setStack(await api.addDecision(stack.id, text, layer?.pr ?? null));
        toast('Decision pinned');
      },
    });
  };

  // A refresh that failed leaves what was read on show, and says it's old.
  const stale = error && (
    <ReadFailed
      what="Couldn't refresh the stack."
      error={error}
      stale
      busy={retrying}
      onRetry={() => {
        setRetrying(true);
        void Promise.all([load(), loadFindings()]).finally(() => setRetrying(false));
      }}
    />
  );

  const reviewer = (
    <Thread
      client={client}
      api={api}
      stackId={stack.id}
      pr={layer?.pr ?? null}
      layers={stack.layers}
      attached={attached}
      onDetach={(key) => setAttached((xs) => (key === null ? [] : xs.filter((x) => x.key !== key)))}
      focus={focus}
      onHide={narrow ? () => setAsking(false) : () => showPanel(false)}
      sheet={narrow}
      sessionLabel={targetSession?.title ?? (targetSession?.agent ? look(targetSession.agent).name : null)}
      onSend={(text) => (activeLayer ? setHanding(text) : toast('No open pull request left to send to'))}
      onDecision={pinDecision}
      onChanged={() => {
        loadFindings();
        load();
      }}
    />
  );

  const mergeAll = mergingAll && (
    <StackMergeDialog
      api={api}
      stack={stack}
      onClose={() => setMergingAll(false)}
      onMerged={() => {
        load();
        loadFindings();
      }}
      onRefused={load}
      onAskAgent={(method, upTo) => setAgentMerge({ method, upTo })}
    />
  );
  const agentLayer = agentMerge && stack.layers.find((l) => l.pr === agentMerge.upTo);
  const askMerge = agentMerge && agentLayer && (
    <DispatchDialog
      api={api}
      client={client}
      stack={stack}
      layer={agentLayer}
      findingIds={[]}
      extra=""
      kind="merge"
      method={agentMerge.method}
      onClose={() => setAgentMerge(null)}
      onSent={(outcome, to) => {
        toast(outcome === 'queued' ? `Merge queued for ${to}` : `Asked ${to} to merge`);
        load();
      }}
    />
  );

  const handoff = handing !== null && activeLayer && (
    <DispatchDialog
      api={api}
      client={client}
      stack={stack}
      layer={activeLayer}
      findingIds={[]}
      extra={handing}
      onClose={() => setHanding(null)}
      onSent={(outcome, to) => {
        toast(outcome === 'queued' ? `Queued for ${to}` : `Sent to ${to}`);
        load();
        loadFindings();
      }}
    />
  );

  // The reviewer, beside the overview and every layer once you ask for it (over the page where there's no room).
  // Its button is in both headers, by the ···, with what you've brought it and not asked about yet.
  const reviewerButton = !narrow && (
    <button type="button" className="icon-btn reviewer-toggle" onClick={() => showPanel(!shown)} aria-label={attached.length ? `Reviewer, ${attached.length} to ask about` : 'Reviewer'} title={shown ? 'Hide the reviewer' : 'Ask the reviewer'} aria-expanded={shown}>
      <Icon name="sparkle" size={18} />
      {attached.length > 0 && <span className="badge" aria-hidden>{attached.length}</span>}
    </button>
  );
  const side = shown && (
    <aside className={`reviewer-panel ${compact ? 'floating' : ''}`} aria-label="Reviewer" onKeyDown={compact ? (e) => e.key === 'Escape' && !e.defaultPrevented && showPanel(false) : undefined}>
      {reviewer}
    </aside>
  );

  const head = (
    <header className="review-head">
      <button className={`icon-btn ${narrow ? 'round' : ''}`} onClick={() => go(null, null)} aria-label="All stacks" title="All stacks">
        <Icon name="back" size={20} />
      </button>
      <div className="grow">
        <h1 className="review-title">
          {stack.title}
          <span className="period">.</span>
        </h1>
        <p className="tagline" title={ghStacks.length ? `GitHub stack${ghStacks.length > 1 ? 's' : ''} ${ghStacks.map((n) => `#${n}`).join(', ')}` : undefined}>
          {narrow ? (
            // One line that fits: how far it is stands under the layers.
            <>
              {stack.repo} → {stack.trunk}
              {stack.syncError ? <span className="bad"> · {stack.syncError}</span> : syncing && ' · refreshing…'}
            </>
          ) : (
            <>
              {stack.repo} into {stack.trunk} · {merged} of {counted} merged · {stack.syncError ? <span className="bad">{stack.syncError}</span> : stack.syncing || syncing ? 'refreshing…' : `checked ${ago(stack.syncedAt)}`}
            </>
          )}
        </p>
      </div>
      {targetSession && !narrow && (
        <button className="btn ghost small session-jump" onClick={() => onOpenSession(targetSession.uid)} title="Jump back to the linked session">
          <AgentLogo id={targetSession.agent} size={14} />
          <span className="ellipsis">{targetSession.title}</span>
        </button>
      )}
      {narrow && (
        <button className={`btn ask ${asking ? 'on' : ''}`} onClick={(e) => ask(!asking, e.currentTarget)} aria-pressed={asking} aria-label="Ask the reviewer" title="Ask the reviewer about the whole stack">
          <Icon name="sparkle" size={16} />
        </button>
      )}
      {reviewerButton}
      <Popover label={<Icon name="more" size={18} />} className={`icon-btn ${narrow ? 'round' : ''}`} align="right" up={false} title="More for the stack" menu="More for the stack" sheet={narrow}>
        {(close) => (
          <div className="review-menu">
            <button role="menuitem" disabled={syncing} onClick={() => (close(), sync())}>
              {syncing ? 'Refreshing…' : 'Refresh from GitHub'}
            </button>
            <button role="menuitem" onClick={() => (close(), copyReviewLink(stack.id))}>Copy link</button>
            {canShare && <button role="menuitem" onClick={() => (close(), shareReviewLink(stack.id, stack.title))}>Share link…</button>}
            {stackItems(close)}
            {stack.state === 'open' && <OwnerItems stack={stack} close={close} onStack={setStack} />}
          </div>
        )}
      </Popover>
    </header>
  );

  const layerView = layer && (
    <LayerView
      client={client}
      api={api}
      stack={stack}
      layer={layer}
      findings={findings}
      findingsRead={findingsRead}
      onRetryFindings={() => loadFindings()}
      refresh={fresh}
      notice={stale}
      narrow={narrow}
      menu={layerItems(layer)}
      reviewerButton={reviewerButton}
      // A phone's Back is where you came from; opened by a link, with nothing behind, it's the stack's page.
      onBack={() => (!narrow ? open(null) : history.state?.back ? history.back() : go(stack.id, null, { replace: true }))}
      onStack={(s) => (s ? setStack(s) : load())}
      onRemoved={() => stillAt(stack.id) && go(null, null)}
      onFindings={loadFindings}
      onNavigate={(next) => go(stack.id, next, { replace: true })}
      onOpenSession={onOpenSession}
      onReviewer={(from) => ask(true, from)}
      attached={attached.length}
      onDiscuss={discuss}
    />
  );

  if (narrow)
    return layer ? (
      <div className="review-stack layer-mode page phone" data-title={`${layer.role || `#${layer.pr}`} · ${stack.title}`}>
        {/* The layer's place among the desktop's three columns: a change of width keeps it, with all it has read and shown. */}
        <div className="review-grid">
          {null}
          {layerView}
        </div>
        {asking && (
          <ReviewerSheet onClose={() => setAsking(false)} opener={opener.current}>
            {reviewer}
          </ReviewerSheet>
        )}
        {handoff}
        {mergeAll}
        {askMerge}
      </div>
    ) : (
      <div className="review-stack page phone" data-title={stack.title}>
        {head}
        {stale}
        <Cockpit stack={stack} alerts={alerts} narrow={narrow} onStack={(s) => (s ? setStack(s) : load())} onOpen={open} onOpenSession={onOpenSession} onMerge={() => setMergingAll(true)} />
        {asking && (
          <ReviewerSheet onClose={() => setAsking(false)} opener={opener.current}>
            {reviewer}
          </ReviewerSheet>
        )}
        {handoff}
        {mergeAll}
        {askMerge}
      </div>
    );

  // The same three columns on the overview and on a layer, so the reviewer stays put (and keeps your draft) as you move.
  return (
    <div ref={setBox} className={`review-stack ${layer ? 'layer-mode' : ''}`} data-title={layer ? `${layer.role || `#${layer.pr}`} · ${stack.title}` : stack.title}>
      <div className={`review-grid ${layer ? '' : 'overview'} panel-${shown && !compact ? 'open' : 'closed'}`}>
        <StackRail stack={stack} pr={pr} onPick={open} />
        {layer ? (
          layerView
        ) : (
          <div className="review-main">
            {head}
            {stale}
            <Cockpit stack={stack} alerts={alerts} narrow={narrow} onStack={(s) => (s ? setStack(s) : load())} onOpen={open} onOpenSession={onOpenSession} onMerge={() => setMergingAll(true)} />
          </div>
        )}
        {side}
      </div>
      {handoff}
      {mergeAll}
      {askMerge}
    </div>
  );
}

/** The Review page: stacks in review and how to start one; a stack, its layers, one layer. */
export default function ReviewPage({ client, state, narrow, onOpenSession }: { client: HostApi; state: State; narrow: boolean; onOpenSession: (uid: string) => void }) {
  const { stack, pr, pick, go } = useRoute();
  if (!stack && pick) return <Compose stack={null} narrow={narrow} onBack={() => go(null, null, { replace: true })} onDone={(s) => stillAt(null, 'add') && go(s.id, null, { replace: true })} />;
  if (!stack) return <StackList state={state} narrow={narrow} onOpen={(id, p) => go(id, p ?? null)} onPick={() => go(null, null, { pick: true })} onOpenSession={onOpenSession} />;
  return (
    <FindingUndo.Provider value={canUndoDelete(state.features)}>
      <StackScreen key={stack} client={client} state={state} id={stack} pr={pr} pick={pick} narrow={narrow} go={go} onOpenSession={onOpenSession} />
    </FindingUndo.Provider>
  );
}
