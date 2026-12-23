import { useEffect, useMemo, useRef, useState } from 'react';
import type { HostApi, Subscription } from '../api.ts';
import { attachKey, STATUS_WORD, type Attachment, type DiffOut, type Finding, type Layer, type LayerChecksDetail, type LayerContext, type ReviewApi, type Stack } from '../reviewApi.ts';
import { askConfirm, askText, showError } from '../ask.tsx';
import { ConfirmButton } from '../ConfirmButton.tsx';
import { Glide } from '../Glide.tsx';
import { Popover } from '../ModelPicker.tsx';
import { Icon } from '../icons.tsx';
import { Markdown } from '../Markdown.tsx';
import { SubscriptionPicker } from '../SubscriptionPicker.tsx';
import { age, look } from '../agents.ts';
import { AgentLogo } from '../logos.tsx';
import { ReviewDiff } from './Diff.tsx';
import { FindingsList } from './Findings.tsx';
import { DispatchDialog } from './Dispatch.tsx';
import { RejectDialog, type Rejection } from './Reject.tsx';
import { ContextCard, Conversation, History } from './Context.tsx';
import { GitHubReviewDialog, type Verdict } from './GitHubReview.tsx';
import { ReadFailed, failed } from './ReadFailed.tsx';
import { LayerStrip } from './Spine.tsx';
import { FileInventory, FilesMenu, ViewedProgress, useViewed } from './Files.tsx';
import { parsePatch } from '../patch.ts';
import { ArchitectureSection } from './Architecture.tsx';
import type { Evidence } from './architecture.ts';
import { toast } from '../toast.tsx';

type Mode = 'this' | 'since' | 'cumulative';
type PhoneTab = 'diff' | 'findings' | 'talk' | 'history';
/** Under a layer's context on a desktop: what it changes, what was said on it, what happened to it. */
type View = 'changes' | 'talk' | 'history' | 'architecture';

const when = (t: number) => (age(t) === 'now' ? 'just now' : `${age(t)} ago`);

const CHECK_ORDER = { bad: 0, run: 1, ok: 2, muted: 3 };
function checkTone(conclusion: string | null) {
  const c = (conclusion ?? '').toLowerCase();
  if (['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'].includes(c)) return 'bad';
  if (['skipped', 'neutral'].includes(c)) return 'muted';
  return c === 'success' ? 'ok' : 'run';
}

/** A choice kept in this browser (a fold, a tab), read once. */
export function stored<T extends string>(key: string, fallback: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      return (localStorage.getItem(key) as T) || fallback;
    } catch {
      return fallback;
    }
  });
  return [
    v,
    (next: T) => {
      setV(next);
      try {
        localStorage.setItem(key, next);
      } catch {}
    },
  ];
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, React.ReactNode][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="tablist" aria-label={label}>
      <Glide match=".on" className="thumb" />
      {options.map(([k, text]) => (
        <button key={k} role="tab" aria-selected={value === k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** One thing to know right now about the layer, with the action that goes with it. */
function Banner({ stack, layer, findings, api, since, onChanged, onOpenSession, onRestack, onResend }: { stack: Stack; layer: Layer; findings: Finding[]; api: ReviewApi; since: { lines: number; files: number } | null; onChanged: (s?: Stack) => void; onOpenSession: (uid: string) => void; onRestack: () => void; onResend: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (fn: () => Promise<Stack | void>, what: string, label: string) => {
    setBusy(label);
    try {
      onChanged((await fn()) ?? undefined);
    } catch (e) {
      showError(e, what);
    } finally {
      setBusy(null);
    }
  };
  const d = layer.dispatch;
  const verdict = layer.current?.verdict;
  const who = d?.targetAgent ? look(d.targetAgent).name : (d?.targetTitle ?? 'The agent');
  if (layer.state !== 'open') return null;
  // Changes requested on GitHub: nobody to open, its author has them.
  if (d && d.kind === 'github' && (d.state === 'sent' || d.state === 'working'))
    return (
      <div className="layer-band busy">
        <span className="pulse" aria-hidden />
        <span className="grow">
          Changes requested on GitHub{d.findings.length ? ` · ${d.findings.length} finding${d.findings.length > 1 ? 's' : ''}` : ''} · {when(d.sentAt)} · back here when its author pushes
        </span>
        <a className="btn small" href={layer.url} target="_blank" rel="noreferrer">
          Open on GitHub
        </a>
      </div>
    );
  if (d && (d.state === 'sent' || d.state === 'working'))
    return (
      <div className="layer-band busy">
        <span className="pulse" aria-hidden />
        <span className="grow">
          {d.findings.length ? `${d.findings.length} finding${d.findings.length > 1 ? 's' : ''}` : 'Your message'} with {who} · {d.state === 'working' ? 'working on it' : 'queued'} · sent {when(d.sentAt)}
        </span>
        <button className="btn small" onClick={() => onOpenSession(d.targetUid)}>
          Open session
        </button>
      </div>
    );
  if (layer.status === 'rereview') {
    const delta = layer.current && layer.reviewed ? ` (${layer.reviewed.headSha.slice(0, 7)} → ${layer.current.headSha.slice(0, 7)})` : '';
    return (
      <div className="layer-band needs">
        <div className="band-line" title={delta ? `Head ${delta.trim().replace(/[()]/g, '')}` : undefined}>
          <Icon name="reload" size={16} />
          <span className="grow">
            {d ? `${who} pushed fixes` : 'Pushed'}
            {d?.doneAt ? ` ${when(d.doneAt)}` : ''} · {since ? `${since.lines} line${since.lines === 1 ? '' : 's'} in ${since.files} file${since.files === 1 ? '' : 's'} since your review` : 'changed since your review'}
          </span>
          {verdict && <span className="hint" title="A model read the fixes against each finding. It can be wrong: it has called a finding fixed with one of its cases still failing. Check before you accept.">The reviewer model's verdict: check before you accept</span>}
        </div>
        {verdict?.summary && <p className="band-note">{verdict.summary}</p>}
        {verdict && (verdict.items.length > 0 || verdict.unrequested.length > 0) && (
          <ul className="verdicts">
            {verdict.items.map((i) => (
              <li key={i.id} className={`v-${i.verdict}`}>
                <span className="v-mark" aria-hidden>
                  {i.verdict === 'addressed' ? '✓' : i.verdict === 'partly' ? '◐' : '✗'}
                </span>
                {findings.find((f) => f.id === i.id)?.title ?? 'A finding'}
                <span className="sr-only">: {i.verdict === 'addressed' ? 'addressed' : i.verdict === 'partly' ? 'partly addressed' : 'not addressed'}</span>
                {i.verdict !== 'addressed' && <span className="v-word"> · {i.verdict === 'partly' ? 'partly' : 'not fixed'}</span>}
                {i.evidence && <span className="v-evidence">{i.evidence}</span>}
              </li>
            ))}
            {verdict.unrequested.map((u, n) => (
              <li key={`u${n}`} className="v-extra" title={u.path ? `${u.path}${u.line ? `:${u.line}` : ''}` : undefined}>
                <span className="v-mark" aria-hidden>
                  !
                </span>
                Unrequested: {u.title}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  if (d?.state === 'no-push')
    return (
      <div className="layer-band needs">
        <span className="grow">
          {who} finished without pushing {layer.headRef}.
        </span>
        <button className="btn small" onClick={() => onOpenSession(d.targetUid)}>
          Open session
        </button>
        <button className="btn small" onClick={onResend}>
          Send again
        </button>
      </div>
    );
  if (layer.needs === 'merging' || layer.needs === 'queued')
    return (
      <div className="layer-band">
        <span className="grow">{layer.needs === 'queued' ? `In ${stack.trunk}'s merge queue. It merges when the queue gets to it.` : 'GitHub is merging it. ah sees it land.'}</span>
      </div>
    );
  if (layer.needs === 'retarget')
    return (
      <div className="layer-band needs">
        <span className="grow">
          The layer under it merged, but it still targets <span className="mono">{layer.baseRef}</span>.
        </span>
        <button className="btn small" disabled={!!busy} onClick={() => act(() => api.retarget(stack.id, layer.pr), "Couldn't retarget", 'Retargeting…')}>
          {busy === 'Retargeting…' ? 'Retargeting…' : `Target ${stack.trunk}`}
        </button>
      </div>
    );
  if (layer.needs === 'restack')
    return (
      <div className="layer-band needs">
        <span className="grow">
          {layer.ghStack !== null ? (
            <>
              It no longer sits on top of <span className="mono">{layer.baseRef}</span>, and GitHub merges a stack only when each branch is on the one under it.
            </>
          ) : (
            `It repeats the commits of the layer merged under it (${stack.mergeMethod}). Its own commits need moving onto ${stack.trunk}.`
          )}
        </span>
        <button className="btn small" onClick={onRestack}>
          Ask the agent to restack
        </button>
      </div>
    );
  if (layer.needs === 'conflict')
    return (
      <div className="layer-band needs">
        <span className="grow">Conflicts with {layer.baseRef}.</span>
        <button className="btn small" onClick={onResend}>
          Ask the agent to rebase
        </button>
      </div>
    );
  if (layer.draft)
    return (
      <div className="layer-band">
        <span className="grow">Draft on GitHub.</span>
        <button className="btn small" disabled={!!busy} onClick={() => act(() => api.ready(stack.id, layer.pr), "Couldn't mark it ready", 'Marking ready…')}>
          {busy === 'Marking ready…' ? 'Marking ready…' : 'Mark ready'}
        </button>
      </div>
    );
  return null;
}

/** What merging waits on, as a row of marks: green when it holds. */
function Gates({ layer }: { layer: Layer }) {
  if (!layer.gates.length) return null;
  return (
    <ul className="gates" aria-label="Before merging">
      {layer.gates.map((g) => (
        <li key={g.key} className={g.ok ? 'ok' : 'no'} title={g.detail ?? g.label}>
          <span className="g-mark" aria-hidden />
          <span>{g.detail ?? g.label}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One layer: what it is, what to know now, its patch, its findings and the
 * reviewer, and the one button that moves it forward.
 */
export function LayerView({
  client,
  api,
  stack,
  layer,
  findings,
  findingsRead,
  onRetryFindings,
  refresh,
  notice,
  narrow,
  menu,
  onBack,
  onStack,
  onRemoved,
  onFindings,
  onNavigate,
  onOpenSession,
  onReviewer,
  attached,
  onDiscuss,
}: {
  client: HostApi;
  api: ReviewApi;
  stack: Stack;
  layer: Layer;
  findings: Finding[];
  /** Whether the stack's findings were read yet, and why the last read failed. */
  findingsRead: { read: boolean; error: string | null };
  onRetryFindings: () => void;
  /** Bumped by Refresh from GitHub: what the layer read from GitHub is read again. */
  refresh: number;
  /** Over the layer: the stack's own news (a refresh that failed). */
  notice?: React.ReactNode;
  narrow: boolean;
  /** The layer's own menu items (label, order, skip, take out), from the stack page. */
  menu: (close: () => void) => React.ReactNode;
  onBack: () => void;
  onStack: (s?: Stack) => void;
  onRemoved?: () => void;
  onFindings: () => void;
  onNavigate: (pr: number | null) => void;
  onOpenSession: (uid: string) => void;
  /** On a phone: bring up the reviewer's sheet (on a desktop it sits beside the layer), and how much waits in it. */
  onReviewer: (from: HTMLElement) => void;
  attached: number;
  /** Bring something to the reviewer's conversation, with the start of a question. */
  onDiscuss: (a: Attachment, note?: string) => void;
}) {
  const [mode, setMode] = useState<Mode>(layer.status === 'rereview' && layer.reviewed ? 'since' : 'this');
  // Kept with what it's the diff of: moving to another layer (or mode, or revision) shows it
  // loading, never the last one's diff under the new one's name and line actions.
  const [loaded, setDiff] = useState<{ key: string; diff: DiffOut } | { key: string; error: string } | null>(null);
  const [findingsOpen, setFindingsOpen] = stored<'open' | 'closed'>('ah.review.findings', 'open');
  // A phone starts a first read on its overview, and a layer that came back on what changed.
  const firstTab = (): PhoneTab => (layer.status === 'rereview' ? 'diff' : 'findings');
  const [tab, setTab] = useState<PhoneTab>(firstTab);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [sending, setSending] = useState<{ ids: number[]; extra: string; kind?: 'restack' } | null>(null);
  const [rejecting, setRejecting] = useState(false);
  /** Review on GitHub: the verdict it opens on and the findings picked for it. */
  const [onGitHub, setOnGitHub] = useState<{ start: Verdict; ids: number[] } | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  /** Who writes briefings and re-checks: Settings → Subscriptions' choice, else the active one. */
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [summaryId, setSummaryId] = useState<string | null>(null);
  useEffect(() => {
    client.subscriptions().then(setSubs, () => {});
    api.settings().then((s) => setSummaryId(s.summaryId), () => {});
  }, []);
  const [importing, setImporting] = useState(false);
  // The briefing opens on a first read; on a re-review, what changed comes first. The description
  // is always on show, in the context card.
  const firstCard = (): 'briefing' | null => (layer.status === 'unreviewed' || layer.status === 'changes' ? 'briefing' : null);
  const [card, setCard] = useState(firstCard);
  const briefOpen = card === 'briefing';
  const [view, setView] = useState<View>('changes');
  // Who opened it, when and why, and what happened to it: read when the layer opens, kept per head.
  // A read that fails keeps the last one's answer on show (marked old), and says why.
  const [ctx, setCtx] = useState<{ key: string; data: LayerContext | null; error: string | null } | null>(null);
  const [ctxTry, setCtxTry] = useState(0);
  const context = ctx?.key.startsWith(`${layer.pr}:`) ? ctx.data : null;
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const busy = busyLabel !== null;
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffTry, setDiffTry] = useState(0);
  // A finding's line to bring into view in the diff (its Show in the diff).
  const [jump, setJump] = useState<{ path: string; line: number | null; removed?: boolean; n: number } | null>(null);
  const findingsRef = useRef<HTMLElement>(null);
  // The diff bar's height, for file headers to pin under it (--bar-h).
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [barH, setBarH] = useState(0);
  useEffect(() => {
    if (!bar || narrow) return;
    const ro = new ResizeObserver(() => setBarH(Math.round(bar.getBoundingClientRect().height)));
    ro.observe(bar);
    return () => ro.disconnect();
  }, [bar, narrow]);
  // Expandable CI checks detail tray (auto-opens when checks fail; loads on demand).
  const [checksOpen, setChecksOpen] = useState(layer.checks.fail > 0);
  const [checksDetail, setChecksDetail] = useState<{ key: string; data: LayerChecksDetail } | { key: string; error: string } | null>(null);
  const [checksLoading, setChecksLoading] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const layerBoxRef = useRef<HTMLDivElement>(null);
  const fileJumpRef = useRef(-1);
  const findingJumpRef = useRef(-1);
  // How much changed since your review, counted from the since-review patch once it's loaded.
  const [since, setSince] = useState<{ pr: number; lines: number; files: number } | null>(null);
  const label = layer.role || `#${layer.pr}`;
  const rev = layer.current;
  const linkedSession = stack.owner ?? stack.origin;
  const sessionDisplay = linkedSession?.title ?? (linkedSession?.agent ? look(linkedSession.agent).name : null);

  // A new layer starts on what matters for it; a re-review starts on what changed.
  useEffect(() => {
    setMode(layer.status === 'rereview' && layer.reviewed ? 'since' : 'this');
    setCard(firstCard());
    setView('changes');
    setSelected(new Set());
    setTab(firstTab());
    setJump(null);
    setChecksOpen(layer.checks.fail > 0);
    fileJumpRef.current = -1;
    findingJumpRef.current = -1;
  }, [layer.pr]);

  // Fetch detailed check runs & failure logs when the checks tray is open.
  const checksKey = `${layer.pr}:${rev?.headSha ?? layer.headSha}`;
  useEffect(() => {
    if (!checksOpen || checksDetail?.key === checksKey) return;
    let live = true;
    setChecksLoading(true);
    api.checks(stack.id, layer.pr).then(
      (data) => live && (setChecksDetail({ key: checksKey, data }), setChecksLoading(false)),
      (e) => live && (setChecksDetail({ key: checksKey, error: e instanceof Error ? e.message : String(e) }), setChecksLoading(false)),
    );
    return () => {
      live = false;
    };
  }, [checksOpen, checksKey, stack.id, layer.pr]);

  // ] / [ jump between files in the diff; f / F jump between findings on this layer.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"], dialog')) return;
      const root = layerBoxRef.current;
      if (!root) return;
      if (e.key === ']' || e.key === '[') {
        const blocks = Array.from(root.querySelectorAll<HTMLElement>('.diff-block'));
        if (!blocks.length) return;
        e.preventDefault();
        const delta = e.key === ']' ? 1 : -1;
        const nextIdx = (fileJumpRef.current + delta + blocks.length) % blocks.length;
        fileJumpRef.current = nextIdx;
        blocks[nextIdx].scrollIntoView({ behavior: 'smooth', block: 'start' });
        blocks[nextIdx].querySelector<HTMLElement>('.diff-file')?.focus({ preventScroll: true });
      } else if (e.key === 'f' || e.key === 'F') {
        const items = Array.from(root.querySelectorAll<HTMLElement>('.finding-inline, .finding-card'));
        if (!items.length) {
          if (findingsOpen !== 'open') setFindingsOpen('open');
          return;
        }
        e.preventDefault();
        const delta = e.key === 'f' ? 1 : -1;
        const nextIdx = (findingJumpRef.current + delta + items.length) % items.length;
        findingJumpRef.current = nextIdx;
        items[nextIdx].scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [findingsOpen]);

  useEffect(() => {
    if (layer.status === 'rereview' && layer.reviewed) setMode('since');
  }, [layer.status]);

  const [wrapLines, setWrapLines] = stored<'on' | 'off'>('ah.review.wrap', 'on');
  const diffMode = mode === 'since' && !layer.reviewed ? 'this' : mode;
  const diffKey = `${stack.id}:${layer.pr}:${diffMode}:${rev?.id}:${layer.reviewed?.id}`;
  const diff = loaded?.key === diffKey && 'diff' in loaded ? loaded.diff : null;
  const diffError = loaded?.key === diffKey && 'error' in loaded ? loaded.error : null;
  const files = useMemo(() => (diff?.kind === 'patch' ? parsePatch(diff.text) : []), [diff]);
  // Files you've marked viewed, for this layer at this head.
  const [viewed, setViewed] = useViewed(`${stack.id}:${layer.pr}:${rev?.headSha ?? layer.headSha}`);
  useEffect(() => {
    if (!rev) return;
    let live = true;
    setDiffLoading(true);
    const m = diffMode;
    api.diff(stack.id, layer.pr, m).then(
      (d) => {
        if (!live) return;
        setDiff({ key: diffKey, diff: d });
        setDiffLoading(false);
        if (m === 'since' && d.kind === 'patch') {
          const lines = d.text.split('\n');
          setSince({ pr: layer.pr, files: lines.filter((x) => x.startsWith('diff --git ')).length, lines: lines.filter((x) => /^[+-](?![+-]{2} )/.test(x)).length });
        }
      },
      (e) => {
        if (!live) return;
        setDiffLoading(false);
        setDiff({ key: diffKey, error: (e as Error).message });
      },
    );
    return () => {
      live = false;
    };
  }, [diffKey, diffTry]);

  // The briefing is made once per patch, in the background; the next layer's is prepared too.
  useEffect(() => {
    if (!rev || rev.summary || layer.state !== 'open') return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    api.summarize(stack.id, layer.pr).then((r) => {
      if (!live || !r.started) return;
      setSummarizing(true);
      const poll = () =>
        api.busy(stack.id, layer.pr).then((b) => {
          if (!live) return;
          if (b.summarizing) timer = setTimeout(poll, 2000);
          else {
            setSummarizing(false);
            onStack();
          }
        }, () => live && setSummarizing(false));
      timer = setTimeout(poll, 2000);
    }, () => {});
    const order = stack.layers.filter((l) => l.state === 'open').map((l) => l.pr);
    const next = order[order.indexOf(layer.pr) + 1];
    if (next) void api.summarize(stack.id, next).catch(() => {});
    return () => {
      live = false;
      clearTimeout(timer);
      // Its poll stops here, so it can't clear the flag; this run's answer (a briefing, another layer) does.
      setSummarizing(false);
    };
  }, [stack.id, layer.pr, rev?.id, !!rev?.summary]);

  // Findings left open on layers that merged are fixed on the next open one.
  const followups = useMemo(() => (layer.followups ? findings.filter((f) => f.state === 'open' && stack.layers.find((l) => l.pr === f.ownerPr)?.state === 'merged') : []), [findings, layer.followups, stack.layers]);
  const openIds = useMemo(() => new Set([...findings.filter((f) => f.ownerPr === layer.pr && f.state === 'open'), ...followups].map((f) => f.id)), [findings, followups, layer.pr]);
  const chosen = [...selected].filter((id) => openIds.has(id));
  const layerFindings = findings.filter((f) => f.ownerPr === layer.pr || f.foundOnPr === layer.pr);
  const proposed = layerFindings.filter((f) => f.state === 'proposed').length;
  const count = layer.open + proposed + followups.length;
  const above = stack.layers.filter((l) => l.baseRef === layer.headRef && l.state === 'open');
  const sentWithVerdict = layer.status === 'rereview' && !!rev?.verdict && findings.some((f) => f.ownerPr === layer.pr && f.state === 'sent');
  const gatesOk = layer.gates.length > 0 && layer.gates.every((g) => g.ok);
  const onlyNeedsReview = !!rev && layer.gates.length > 0 && !gatesOk && layer.gates.every((g) => g.ok || g.key === 'reviewed');
  const onlyOrder = layer.gates.length > 0 && layer.gates.every((g) => g.ok || g.key === 'order') && !gatesOk;
  // In a GitHub stack, GitHub merges the layers under it along with it.
  const under = layer.ghStack !== null ? stack.layers.filter((l) => l.ghStack === layer.ghStack && (l.ghPos ?? 0) < (layer.ghPos ?? 0) && l.state === 'open') : [];
  const names = (ls: Layer[]) => ls.map((l) => l.role || `#${l.pr}`).join(', ');
  const reviewedNow = layer.approved && layer.samePatch;

  const run = async (fn: () => Promise<void>, what: string, progressLabel: string) => {
    setBusyLabel(progressLabel);
    try {
      await fn();
    } catch (e) {
      showError(e, what);
    } finally {
      setBusyLabel(null);
    }
  };

  const approve = (on: boolean) =>
    run(
      async () => {
        onStack(await api.approve(stack.id, layer.pr, on, rev?.headSha));
        toast(on ? `Marked ${label} reviewed` : 'Review withdrawn');
      },
      "Couldn't update review state",
      on ? 'Marking reviewed…' : 'Withdrawing…',
    );
  const accept = () =>
    run(
      async () => {
        onStack(await api.accept(stack.id, layer.pr));
        onFindings();
        toast('Fixes accepted');
      },
      "Couldn't accept the fixes",
      'Accepting…',
    );
  const merge = (outOfOrder = false, approveHead = false) =>
    run(
      async () => {
        const how = stack.mergeMethod === 'merge' ? 'A merge commit' : stack.mergeMethod === 'squash' ? 'Squashed' : 'Rebased';
        const checksNote = layer.checks.pass > 0 ? `${layer.checks.pass} checks passing.` : 'No CI checks reported.';
        const ok = await askConfirm(
          layer.ghStack !== null
            ? {
                title: `${approveHead ? 'Approve & merge' : 'Merge'} ${label}${under.length ? ` and the ${under.length === 1 ? 'layer' : `${under.length} layers`} under it` : ''} into ${stack.trunk}?`,
                body: `${how}, through GitHub's stack merge, only if its head is still ${rev?.headSha.slice(0, 7)}. ${checksNote}${under.length ? ` ${names(under)} ${under.length === 1 ? 'lands' : 'land'} with it, all or none.` : ''} GitHub retargets and rebases the layers above it.`,
                confirm: under.length ? `${approveHead ? 'Approve & merge' : 'Merge'} ${under.length + 1}` : approveHead ? `Approve & merge to ${stack.trunk}` : `Merge to ${stack.trunk}`,
              }
            : {
                title: `${approveHead ? 'Approve & merge' : 'Merge'} ${label} into ${stack.trunk}?`,
                body: `${how}, through GitHub, only if its head is still ${rev?.headSha.slice(0, 7)}. ${checksNote} Layers on it will target ${stack.trunk}.${outOfOrder ? ' Out of merge order.' : ''}`,
                confirm: approveHead ? `Approve & merge to ${stack.trunk}` : `Merge to ${stack.trunk}`,
              },
        );
        if (!ok) return;
        const out = await api.merge(stack.id, layer.pr, { outOfOrder, expectedHead: rev?.headSha, approveHead });
        onStack(await api.stack(stack.id));
        const next = out.next ? stack.layers.find((l) => l.pr === out.next) : null;
        if (out.waiting) toast(out.waiting === 'queue' ? `${label} is in the merge queue` : `GitHub is merging ${label}`);
        else toast(`Merged ${out.merged.length > 1 ? `${out.merged.length} layers` : label} into ${stack.trunk}${out.restack.length ? ` · ${out.restack.length} to restack` : ''}${next ? ` · next: ${next.role || `#${next.pr}`}` : ''}`);
        onNavigate(out.next);
      },
      "Couldn't merge",
      approveHead ? 'Approving & merging…' : 'Merging…',
    );
  /** What you want for a layer you reject: changed (the send dialog, to say how), out of the stack, or closed on GitHub. */
  const reject = (r: Rejection) => {
    if (r.kind === 'changes') return setSending({ ids: [...openIds], extra: '' });
    if (r.kind === 'out')
      return run(
        async () => {
          const next = await api.removeLayer(stack.id, layer.pr);
          toast(`Took #${layer.pr} out of the stack; its PR is still open`);
          onStack(next);
          onNavigate(next.next);
        },
        "Couldn't take it out",
        'Taking it out…',
      );
    return run(
      async () => {
        const openCount = stack.layers.filter((l) => l.state === 'open').length;
        const res = await api.closeLayer(stack.id, layer.pr, { comment: r.note || undefined, removeIfDone: openCount <= 1 });
        toast(`Closed #${layer.pr}`);
        if (res.removed) {
          onRemoved?.();
        } else if (res.stack) {
          onStack(res.stack);
          onNavigate(res.stack.next);
        }
      },
      "Couldn't close the pull request",
      'Closing PR…',
    );
  };
  const readyOne = () =>
    run(
      async () => {
        onStack(await api.ready(stack.id, layer.pr));
        toast(`#${layer.pr} is ready for review`);
      },
      "Couldn't mark it ready",
      'Marking ready…',
    );
  const importThreads = async () => {
    setImporting(true);
    try {
      const r = await api.importThreads(stack.id, layer.pr);
      toast(r.added ? `${r.added} thread${r.added > 1 ? 's' : ''} from GitHub` : 'No new threads on GitHub');
      onFindings();
    } catch (e) {
      showError(e, "Couldn't read GitHub's threads");
    } finally {
      setImporting(false);
    }
  };
  const addFinding = async (f: { path: string; lineStart: number; lineEnd: number; title: string; body: string; severity: string }) => {
    try {
      await api.addFinding(stack.id, { ownerPr: layer.pr, title: f.title, body: f.body, severity: f.severity, path: f.path, lineStart: f.lineStart, lineEnd: f.lineEnd });
      toast('Comment queued');
      onFindings();
      onStack();
    } catch (e) {
      showError(e, "Couldn't add the comment");
      throw e;
    }
  };
  const sendLine = async (f: { path: string; lineStart: number; lineEnd: number; title: string; body: string; severity: string }) => {
    if (!linkedSession) {
      await addFinding(f);
      const span = f.lineEnd > f.lineStart ? `${f.lineStart}-${f.lineEnd}` : `${f.lineStart}`;
      setSending({ ids: [], extra: `${f.path}:${span} — ${f.title}${f.body ? `\n${f.body}` : ''}` });
      return;
    }
    try {
      const out = await api.dispatch(stack.id, layer.pr, {
        findingIds: [],
        comment: { title: f.title, body: f.body, severity: f.severity, path: f.path, lineStart: f.lineStart, lineEnd: f.lineEnd },
      });
      const who = out.dispatch.targetTitle || sessionDisplay || 'session';
      toast(out.outcome === 'queued' ? `Queued for ${who}` : `Sent to ${who}`);
      onFindings();
      onStack();
    } catch (e) {
      showError(e, "Couldn't send comment to session");
      throw e;
    }
  };
  /** Open the diff at a finding's line: its tab, its file unfolded. A scope that doesn't have the line falls back to This PR. */
  const showLocation = (f: Finding) => {
    if (!f.path || !f.lineStart) return;
    if (narrow) setTab('diff');
    else setView('changes');
    setJump({ path: f.path, line: f.lineStart, n: Date.now() });
  };
  /** Open the diff at a line an Architecture claim stands on: in This PR, the diff it was read from. */
  const showEvidence = (e: Evidence) => {
    if (narrow) setTab('diff');
    else setView('changes');
    if (mode !== 'this') setMode('this');
    setJump({ path: e.path, line: e.number, removed: e.side === 'removed', n: Date.now() });
  };
  /** Open the diff at a file's header (from What changed or the Files menu). */
  const openFile = (path: string) => {
    if (narrow) setTab('diff');
    else setView('changes');
    setJump({ path, line: null, n: Date.now() });
  };
  const jumpMissed = () => {
    if (diffMode !== 'this') return setMode('this');
    toast(jump?.line ? `${jump.path}:${jump.line} isn't in this diff any more` : `${jump?.path} isn't in this diff`);
    setJump(null);
  };
  /** The findings, brought up: unfolded, in view (the badges' destination). */
  const showFindings = () => {
    if (narrow) setTab('findings');
    else {
      setView('changes');
      setFindingsOpen('open');
    }
    requestAnimationFrame(() => findingsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  const discuss = (f: Finding) => {
    const ctx = { kind: 'finding' as const, id: f.id };
    onDiscuss({ ctx, label: f.title, key: attachKey(ctx) });
  };

  // The one button that moves the layer forward (⌘↵).
  const agent = sessionDisplay || (stack.owner?.agent ? look(stack.owner.agent).name : 'session');
  // On a button: the agent's name, short; its session's title (which can be a sentence) is the tooltip.
  const agentAgent = linkedSession?.agent ?? stack.owner?.agent ?? null;
  const agentShort = agentAgent ? look(agentAgent).name : agent;
  // Someone else's PR that no session here made or is fixing: your review goes to its author on
  // GitHub. Your own (or while nobody knows whose it is): an agent can fix it, as before.
  const own = !!context?.viewer && !!layer.author && context.viewer.toLowerCase() === layer.author.toLowerCase();
  const toAuthor = !linkedSession && !!context?.viewer && !own;
  const reviewOnGitHub = (ids: number[]) => setOnGitHub({ start: own ? 'COMMENT' : ids.length ? 'REQUEST_CHANGES' : 'APPROVE', ids });
  // The flow's next step sits in the header; sending the findings you picked sits under them.
  const send =
    chosen.length && layer.state === 'open'
      ? toAuthor
        ? { text: own ? `Comment ${chosen.length} on GitHub` : `Request changes (${chosen.length}) on GitHub`, act: () => reviewOnGitHub(chosen) }
        : { text: `Send ${chosen.length} to ${agentShort}`, act: () => setSending({ ids: chosen, extra: '' }) }
      : null;
  let main: { text: string; act: () => void } | null = null;
  if (layer.state === 'open') {
    if (sentWithVerdict) main = { text: 'Accept fixes', act: accept };
    else if (gatesOk) main = { text: `Merge to ${stack.trunk}`, act: () => void merge(false, false) };
    // Reviewing comes first, even when every other gate is green: approving and merging in one
    // step was the main action on a layer nobody had read yet. It's one below in the menu.
    else if (!reviewedNow && rev) main = { text: 'Mark reviewed', act: () => void approve(true) };
    else if (onlyNeedsReview) main = { text: `Approve & merge to ${stack.trunk}`, act: () => void merge(false, true) };
  }

  const order = stack.layers.filter((l) => l.state !== 'skipped' && l.state !== 'closed');
  const at = order.findIndex((l) => l.pr === layer.pr);
  const all = stack.layers.map((l) => l.pr);
  const prev = stack.layers[all.indexOf(layer.pr) - 1] ?? null;
  const next = stack.layers[all.indexOf(layer.pr) + 1] ?? null;

  // Second to the main action: on the bar beside it on a desktop, in the ··· menu on a phone.
  const secondaryItems = (close: () => void) => (
    <>
      {narrow && !chosen.length && layer.state === 'open' && (
        <button role="menuitem" disabled={busy} onClick={() => (close(), setSending({ ids: [...openIds], extra: '' }))}>
          {openIds.size ? `Send ${openIds.size} comment${openIds.size === 1 ? '' : 's'} to ${agent}` : `Send feedback to ${agent}`}
        </button>
      )}
      {rev && layer.state === 'open' && reviewedNow && (
        <button role="menuitem" disabled={busy} onClick={() => (close(), void approve(false))}>
          Take back the review
        </button>
      )}
      {rev && layer.state === 'open' && !reviewedNow && main?.text !== 'Mark reviewed' && (
        <button role="menuitem" disabled={busy} onClick={() => (close(), void approve(true))}>
          Mark reviewed (without merging)
        </button>
      )}
      {onlyNeedsReview && main?.text === 'Mark reviewed' && (
        <button role="menuitem" disabled={busy} onClick={() => (close(), void merge(false, true))}>
          Approve & merge to {stack.trunk}…
        </button>
      )}
      {onlyOrder && (
        <button role="menuitem" disabled={busy} onClick={() => (close(), void merge(true, false))}>
          {under.length ? `Merge with ${names(under)}` : 'Merge out of order'}
        </button>
      )}
      {layer.state === 'open' && layer.draft && (
        <button role="menuitem" disabled={busy} onClick={() => (close(), void readyOne())}>
          Ready for review
        </button>
      )}
      {layer.state === 'open' && (
        <button role="menuitem" className="danger" disabled={busy} onClick={() => (close(), setRejecting(true))}>
          Reject #{layer.pr}…
        </button>
      )}
      {layer.state === 'open' && rev && (
        <button role="menuitem" disabled={busy} onClick={() => (close(), reviewOnGitHub(chosen.length ? chosen : [...openIds]))}>
          Review on GitHub…
        </button>
      )}
      <a role="menuitem" href={layer.url} target="_blank" rel="noreferrer" onClick={close}>
        Open on GitHub
      </a>
    </>
  );
  const secondary =
    layer.state === 'open' &&
    !chosen.length &&
    (toAuthor ? (
      <button className="btn" disabled={busy || !rev} onClick={() => reviewOnGitHub([...openIds])} title={`No session here made #${layer.pr}: review it on GitHub, to its author`}>
        <Icon name="pull" size={14} />
        {own ? 'Comment on GitHub' : openIds.size ? `Request changes (${openIds.size})` : 'Review on GitHub'}
      </button>
    ) : (
      <button className="btn" disabled={busy} onClick={() => setSending({ ids: openIds.size ? [...openIds] : [], extra: '' })} title={`Send feedback directly to ${agent}`}>
        <Icon name="send" size={14} />
        {openIds.size ? `Send ${openIds.size} to ${agentShort}` : `Feedback to ${agentShort}`}
      </button>
    ));

  const nav = (l: Layer | null, dir: 'prev' | 'next', round = false) => (
    <button className={round ? 'icon-btn round' : `btn nav-btn ${dir}`} disabled={!l} onClick={() => onNavigate(l?.pr ?? null)} aria-label={l ? `${dir === 'prev' ? 'Previous' : 'Next'} layer, ${l.role || `#${l.pr}`}` : dir === 'prev' ? 'No earlier layer' : 'No later layer'} title={l ? `${l.role || `#${l.pr}`} · ${l.title} (${dir === 'prev' ? 'k' : 'j'})` : undefined}>
      <span className={dir === 'next' ? 'fwd' : ''} aria-hidden>
        <Icon name="back" size={16} />
      </span>
      {!round && l && <span className="mono">{l.role || `#${l.pr}`}</span>}
    </button>
  );

  const more = (close: () => void) => (
    <div className="review-menu">
      {secondaryItems(close)}
      {menu(close)}
    </div>
  );

  // Its own row on a desktop, under the actions, so they never squeeze it out.
  const title = (
    <div className="layer-title">
      {layer.role && <span className="role-chip">{layer.role}</span>}
      <h2 title={layer.title}>{layer.title}</h2>
      {narrow && (
        <a className="pr-link" href={layer.url} target="_blank" rel="noreferrer">
          Open on GitHub
        </a>
      )}
      {(layer.author || layer.headSha) && (
        <p className="layer-by">
          {layer.author ? `by ${layer.author}` : ''}
          {layer.author && layer.headSha ? ' · ' : ''}
          {layer.headSha ? (
            <>
              head <span className="mono">{(rev?.headSha ?? layer.headSha).slice(0, 7)}</span>
            </>
          ) : null}
        </p>
      )}
    </div>
  );
  const head = (
    <header className="layer-head">
      <button className="icon-btn round" onClick={onBack} aria-label="Stack overview" data-back>
        <Icon name="back" size={20} />
      </button>
      <div className="grow layer-id">
        <p className="crumb">
          {narrow ? (
            <span>
              {at >= 0 ? `${at + 1} of ${order.length} · ` : ''}#{layer.pr}
            </span>
          ) : (
            <>
              <span className="ellipsis">{stack.title}</span>
              {at >= 0 && <span className="faint">{` / ${at + 1} of ${order.length} · `}</span>}
              <a className="crumb-link mono" href={layer.url} target="_blank" rel="noreferrer" title="Open on GitHub">
                #{layer.pr} <Icon name="external" size={12} />
              </a>
            </>
          )}
        </p>
        {narrow && title}
      </div>
      {!narrow && (
        <>
          <div className="nav-pair">
            {nav(prev, 'prev')}
            {nav(next, 'next')}
          </div>
          <Popover label={<Icon name="more" size={18} />} className="icon-btn round" align="right" up={false} title="Layer" menu="Layer">
            {more}
          </Popover>
          <span className="head-sep" aria-hidden />
          {secondary}
          {main &&
            (send ? (
              <button className="btn primary" disabled={busy} onClick={main.act}>
                {busyLabel ?? main.text}
              </button>
            ) : (
              <ConfirmButton className="btn primary" disabled={busy} onClick={main.act}>
                {busyLabel ?? main.text}
              </ConfirmButton>
            ))}
        </>
      )}
      {!narrow && title}
    </header>
  );

  // At-a-glance verdict strip above the diff: linked session, CI checks, findings, merge readiness.
  // The checks and findings have their own chips; this one says what else holds it.
  const firstBlocker = layer.gates.find((g) => !g.ok && g.key !== 'reviewed' && g.key !== 'checks' && g.key !== 'findings');
  const verdictBar = (
    <div className="layer-verdict-bar" aria-label="Review status at a glance">
      {linkedSession && (
        <button type="button" className="session-link-chip" onClick={() => onOpenSession(linkedSession.uid)} title={`Jump to session "${linkedSession.title}"`}>
          <AgentLogo id={linkedSession.agent} size={13} />
          <span className="ellipsis">{linkedSession.title}</span>
          <span className={`dot-mini ${linkedSession.live ? 'live' : 'off'}`} aria-hidden />
        </button>
      )}
      {layer.checks.fail > 0 ? (
        <button type="button" className={`glance-pill bad clickable ${checksOpen ? 'on' : ''}`} aria-expanded={checksOpen} onClick={() => setChecksOpen((v) => !v)} title="Inspect failing CI checks and logs">
          {layer.checks.fail} check{layer.checks.fail === 1 ? '' : 's'} failing
        </button>
      ) : layer.checks.pending > 0 ? (
        <button type="button" className={`glance-pill run clickable ${checksOpen ? 'on' : ''}`} aria-expanded={checksOpen} onClick={() => setChecksOpen((v) => !v)} title="Inspect running CI checks">
          {layer.checks.pending} check{layer.checks.pending === 1 ? '' : 's'} running
        </button>
      ) : layer.checks.pass > 0 ? (
        <button type="button" className={`glance-pill ok clickable ${checksOpen ? 'on' : ''}`} aria-expanded={checksOpen} onClick={() => setChecksOpen((v) => !v)} title="Inspect CI checks">
          {layer.checks.pass} check{layer.checks.pass === 1 ? '' : 's'} pass
        </button>
      ) : (
        <span className="glance-pill">No CI checks</span>
      )}
      {layer.blocking > 0 ? (
        <button type="button" className="glance-pill bad clickable" onClick={showFindings} title="Show the findings">
          {layer.blocking} blocking
        </button>
      ) : layer.open > 0 ? (
        <button type="button" className="glance-pill warn clickable" onClick={showFindings} title="Show the findings">
          {layer.open} open finding{layer.open === 1 ? '' : 's'}
        </button>
      ) : (
        <span className="glance-pill">No open findings</span>
      )}
      {layer.state === 'open' &&
        (gatesOk ? (
          <span className="glance-pill ok">Ready for {stack.trunk}</span>
        ) : onlyNeedsReview ? (
          <span className="glance-pill ok">Clean · Needs your review</span>
        ) : firstBlocker ? (
          <span className="glance-pill warn">{firstBlocker.detail ?? firstBlocker.label}</span>
        ) : null)}
      {!narrow && rev && (
        <>
          <span className="spacer" />
          <span className="glance-stat mono">
            {rev.files} file{rev.files === 1 ? '' : 's'} <span className="add-n">+{rev.additions}</span> <span className="del-n">−{rev.deletions}</span>
          </span>
        </>
      )}
    </div>
  );

  const rerunFailedJobs = async () => {
    if (rerunning) return;
    setRerunning(true);
    try {
      const out = await api.rerunChecks(stack.id, layer.pr);
      toast(`Rerunning ${out.rerun.length} failed workflow${out.rerun.length === 1 ? '' : 's'}`);
      setChecksDetail(null);
      onStack();
    } catch (e) {
      showError(e, "Couldn't rerun failed jobs");
    } finally {
      setRerunning(false);
    }
  };

  const checksData = checksDetail && checksDetail.key === checksKey && 'data' in checksDetail ? checksDetail.data : null;
  const checksErr = checksDetail && checksDetail.key === checksKey && 'error' in checksDetail ? checksDetail.error : null;
  const hasRerunnable = !!checksData?.runs.some((r) => r.runId !== null && ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'].includes((r.conclusion ?? '').toLowerCase()));
  const checksTray = checksOpen && (
    <section className="checks-tray" aria-label="CI checks">
      <div className="checks-tray-head">
        <span className="card-label">CI checks</span>
        <span className="spacer" />
        {hasRerunnable && (
          <button type="button" className="btn small" disabled={rerunning} onClick={() => void rerunFailedJobs()}>
            <Icon name="reload" size={13} /> {rerunning ? 'Rerunning…' : 'Rerun failed jobs'}
          </button>
        )}
        <button type="button" className="icon-btn" aria-label="Hide CI checks" onClick={() => setChecksOpen(false)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {checksData?.passedAbove && (
        <p className="checks-above">
          <Icon name="check" size={14} />
          <span>
            Layer above (<b>{checksData.passedAbove.role || `#${checksData.passedAbove.pr}`}</b>), which contains this one, passed CI.
          </span>
        </p>
      )}
      {checksLoading && !checksData && <p className="hint">Reading check runs from GitHub…</p>}
      {checksErr && <p className="hint">Couldn't read check runs: {checksErr}</p>}
      {checksData && (
        <ul className="checks-runs">
          {checksData.runs.toSorted((a, b) => CHECK_ORDER[checkTone(a.conclusion)] - CHECK_ORDER[checkTone(b.conclusion)]).map((r) => {
            const tone = checkTone(r.conclusion);
            const failed = tone === 'bad';
            return (
              <li key={r.id} className={`check-run ${tone}`}>
                <div className="check-run-line">
                  <span className={`check-dot ${tone}`} aria-hidden />
                  <span className="check-name">{r.name}</span>
                  {r.flaky && <span className="glance-pill warn">Known flake</span>}
                  <span className="hint">{r.conclusion ?? r.status}</span>
                  {r.url && (
                    <a className="crumb-link" href={r.url} target="_blank" rel="noreferrer" title="Open job on GitHub">
                      <Icon name="external" size={12} />
                    </a>
                  )}
                </div>
                {r.failedTests && r.failedTests.length > 0 && (
                  <ul className="check-failed-tests">
                    {r.failedTests.map((t) => (
                      <li key={t} className="mono">
                        {t}
                      </li>
                    ))}
                  </ul>
                )}
                {r.excerpt && (
                  <details className="check-log" open={failed && !checksData.passedAbove}>
                    <summary className="hint">Failure log</summary>
                    <pre className="mono">{r.excerpt}</pre>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );

  const banner = (
    <Banner
      stack={stack}
      layer={layer}
      findings={findings}
      api={api}
      onChanged={(s) => onStack(s)}
      onOpenSession={onOpenSession}
      onRestack={() => setSending({ ids: [], extra: '', kind: 'restack' })}
      since={since?.pr === layer.pr ? since : null}
      onResend={() => setSending({ ids: [], extra: layer.needs === 'conflict' ? `Rebase ${layer.headRef} on ${layer.baseRef}, resolve the conflicts, run the tests, and push with --force-with-lease.` : '' })}
    />
  );

  /** Write the briefing again (another model, or a fresh read) and watch it finish. */
  const rewrite = () =>
    api.summarize(stack.id, layer.pr, true).then(() => {
      setSummarizing(true);
      const poll = () =>
        api.busy(stack.id, layer.pr).then(
          (b) => {
            if (b.summarizing) return void setTimeout(poll, 2000);
            setSummarizing(false);
            onStack();
          },
          () => setSummarizing(false),
        );
      setTimeout(poll, 2000);
    });

  const ctxKey = `${layer.pr}:${layer.headSha}:${refresh}:${ctxTry}`;
  const [ctxLoading, setCtxLoading] = useState(false);
  useEffect(() => {
    if (ctx?.key === ctxKey) return;
    let live = true;
    setCtxLoading(true);
    api.context(stack.id, layer.pr).then(
      (data) => live && (setCtx({ key: ctxKey, data, error: null }), setCtxLoading(false)),
      (e) => live && (setCtx((c) => ({ key: ctxKey, data: c?.key.startsWith(`${layer.pr}:`) ? c.data : null, error: failed(e) })), setCtxLoading(false)),
    );
    return () => {
      live = false;
    };
  }, [ctxKey, stack.id]);
  // The host couldn't be asked, or GitHub didn't answer it (the host says so beside its own record).
  const ctxError = ctx?.key === ctxKey ? (ctx.error ?? ctx.data?.githubError ?? null) : null;
  const ctxFailed = (what: string) => ctxError && <ReadFailed what={what} error={ctxError} stale={!!context?.github} busy={ctxLoading} onRetry={() => setCtxTry((n) => n + 1)} />;
  const image = (src: string) => api.imageUrl(stack.id, src);
  const viewsRef = useRef<HTMLDivElement>(null);
  // From the comment count in the context card: the conversation, brought up to read.
  const talk = () => {
    if (narrow) return setTab('talk');
    setView('talk');
    requestAnimationFrame(() => viewsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  const contextCard = (
    <ContextCard
      stack={stack}
      layer={layer}
      ctx={context}
      failure={ctxFailed("Couldn't read it on GitHub.")}
      image={image}
      narrow={narrow}
      onNavigate={onNavigate}
      onTalk={talk}
    />
  );
  const said = context?.github ? context.github.comments + context.github.threads.total : 0;

  const summary = briefOpen && (
    <section className="briefing" aria-label="Briefing">
      {rev?.summary ? (
        <>
          {summarizing && <p className="hint">Writing it again…</p>}
          <Markdown text={rev.summary} />
        </>
      ) : summarizing ? (
        <p className="hint">Reading the layer for a briefing…</p>
      ) : (
        <p className="hint">{rev ? 'No briefing yet. Add a model under Settings → Subscriptions for one.' : 'Fetching this layer…'}</p>
      )}
      {rev && subs.length > 0 && (
        <div className="briefing-foot">
          <SubscriptionPicker
            subs={subs}
            value={summaryId}
            up={false}
            title="Briefings and re-checks"
            note="For every stack; rewrites this one"
            disabled={summarizing}
            onPick={(id) =>
              api
                .setSummaryModel(id)
                .then((s) => setSummaryId(s.summaryId))
                .then(rewrite)
                .catch((e) => showError(e, "Couldn't switch the model"))
            }
          />
          {rev.summary && !summarizing && (
            <button className="btn ghost small" onClick={() => void rewrite().catch(() => {})} title="Write the briefing again">
              Write it again
            </button>
          )}
        </div>
      )}
    </section>
  );

  const toggles = (
    <span className="card-toggles">
      <button className={`btn ghost small brief-toggle ${briefOpen ? 'on' : ''}`} aria-pressed={briefOpen} title="What the layer does and where to look, written for this review" onClick={() => setCard(briefOpen ? null : 'briefing')}>
        <Icon name="sparkle" size={15} /> Briefing{summarizing && !rev?.summary ? '…' : ''}
      </button>
    </span>
  );

  // A phone opens a layer on what it changes: its size and branches, its description or briefing, then its findings.
  const about = (
    <section className="layer-about" aria-label="What this layer changes">
      {rev && (
        <p className="about-meta">
          {rev.files} file{rev.files === 1 ? '' : 's'} <span className="add-n">+{rev.additions}</span> <span className="del-n">−{rev.deletions}</span>
          <span className="mono faint branchline">
            {layer.headRef} → {layer.baseRef}
          </span>
        </p>
      )}
      {toggles}
      {summary}
      <FileInventory files={files} viewed={viewed} onOpen={openFile} />
    </section>
  );

  const architecture = (
    <ArchitectureSection
      files={diffMode === 'this' && diff ? files : null}
      head={diffMode === 'this' ? (diff?.to ?? null) : null}
      current={rev?.headSha ?? layer.headSha}
      readingWhole={diffMode === 'this'}
      onReadWhole={() => (diffMode === 'this' ? setDiffTry((n) => n + 1) : setMode('this'))}
      onShow={showEvidence}
    />
  );

  const findingsPane = (
    <FindingsList
      api={api}
      stackId={stack.id}
      layer={layer}
      layers={stack.layers}
      findings={findings}
      read={findingsRead.read}
      failure={findingsRead.error && <ReadFailed what="Couldn't read the findings." error={findingsRead.error} stale={findingsRead.read} onRetry={onRetryFindings} />}
      followups={followups}
      selected={selected}
      setSelected={setSelected}
      onChanged={() => {
        onFindings();
        onStack();
      }}
      onImport={importThreads}
      importing={importing}
      onDiscuss={discuss}
      onShowLocation={showLocation}
    />
  );

  // Above the diff on a desktop: the layer's findings, folded to a line when you want the room, and sending the ones you picked.
  const sendFoot = chosen.length > 0 && (
    <footer className="send-foot">
      <span className="side-why">
        <span className="grow hint">
          {chosen.length} selected{above.length ? ` · ${above.map((l) => l.role || `#${l.pr}`).join(', ')} restack${above.length === 1 ? 's' : ''} after the fix` : ''}
        </span>
        <button className="btn ghost small" onClick={() => setSelected(new Set())}>
          Clear
        </button>
      </span>
      {send && (
        <ConfirmButton className="btn send" disabled={busy} onClick={send.act}>
          {send.text}
        </ConfirmButton>
      )}
    </footer>
  );
  const findingsSection = (
    <section ref={findingsRef} className={`layer-findings ${findingsOpen === 'open' ? 'open' : ''}`} aria-label="Findings">
      <button className="findings-fold" aria-expanded={findingsOpen === 'open'} onClick={() => setFindingsOpen(findingsOpen === 'open' ? 'closed' : 'open')}>
        <span className="fold-mark" aria-hidden>
          <Icon name="back" size={14} />
        </span>
        <span className="findings-word">Comments & Findings</span>
        {count > 0 && <span className="count">{count}</span>}
        <span className="hint grow">{findingsOpen === 'open' ? '' : count ? (layer.open ? `${layer.open} open` : proposed ? `${proposed} proposed` : `${followups.length} follow-up${followups.length === 1 ? '' : 's'}`) : 'None yet'}</span>
      </button>
      {findingsOpen === 'open' && (
        <>
          {findingsPane}
          {sendFoot}
        </>
      )}
    </section>
  );

  const diffPane = (
    <div className={`layer-diff${diffLoading ? ' is-loading' : ''}${!narrow && wrapLines === 'off' ? ' no-wrap' : ''}`} style={barH ? ({ '--bar-h': `${barH}px` } as React.CSSProperties) : undefined}>
      {!narrow && findingsSection}
      <div className="diff-bar" ref={setBar}>
        <Seg<Mode>
          label="Diff"
          value={mode}
          onChange={setMode}
          options={[['since', 'Since review'], ['this', 'This PR'], ['cumulative', 'From trunk']]}
        />
        {diffLoading && <span className="diff-loading-note">Loading diff…</span>}
        {rev && !narrow && !diffLoading && (
          <span className="diff-meta">
            <span className="mono faint branchline" title={`${layer.headRef} into ${layer.baseRef}`}>
              {layer.headRef} → {layer.baseRef}
            </span>
          </span>
        )}
        <span className="spacer" />
        <ViewedProgress files={files} viewed={viewed} />
        <FilesMenu files={files} viewed={viewed} onOpen={openFile} />
        {!narrow && files.length > 0 && (
          <button className={`btn ghost small wrap-toggle${wrapLines === 'on' ? ' on' : ''}`} aria-pressed={wrapLines === 'on'} title="Wrap long lines, or scroll them sideways" onClick={() => setWrapLines(wrapLines === 'on' ? 'off' : 'on')}>
            Wrap
          </button>
        )}
        {diff?.truncated && <span className="hint">First 400 KB</span>}
        {!narrow && toggles}
      </div>
      {!narrow && summary}
      {diffError ? (
        <ReadFailed what="Couldn't read the diff." error={diffError} busy={diffLoading} onRetry={() => setDiffTry((n) => n + 1)} />
      ) : !diff ? (
        <p className="panel-msg">Loading diff…</p>
      ) : diff.kind === 'range' ? (
        <>
          <p className="hint range-note">Rebased since your review: git range-diff pairs the old and new commits and shows how each one's patch changed.</p>
          <pre className="range-diff">{diff.text || 'No changes.'}</pre>
        </>
      ) : mode === 'since' && !layer.reviewed ? (
        <p className="panel-msg">You haven't reviewed this layer yet, so there's no earlier review to compare with.</p>
      ) : mode === 'since' && !diff.text ? (
        <p className="panel-msg">Nothing changed since your review.</p>
      ) : (
        <ReviewDiff
          files={files}
          viewed={viewed}
          onViewed={setViewed}
          findings={layerFindings}
          onFile={mode === 'cumulative' ? undefined : addFinding}
          onSendLine={mode === 'cumulative' || layer.state !== 'open' ? undefined : sendLine}
          sessionName={sessionDisplay}
          touch={narrow}
          jump={jump}
          onJumpMissed={jumpMissed}
          onAsk={(x, note) => {
            const ctx = { kind: 'lines' as const, pr: layer.pr, path: x.path, start: x.start, end: x.end, text: x.text };
            const name = x.path.split('/').pop();
            onDiscuss({ ctx, label: `${name}:${x.start}${x.end > x.start ? `–${x.end}` : ''}${x.removed ? ' (removed)' : ''}`, key: attachKey(ctx) }, note);
          }}
          onAskFile={(path) => {
            const ctx = { kind: 'file' as const, pr: layer.pr, path };
            onDiscuss({ ctx, label: path.split('/').pop() ?? path, key: attachKey(ctx) });
          }}
        />
      )}
    </div>
  );

  const rejectDialog = rejecting && <RejectDialog stack={stack} layer={layer} agent={agent} onClose={() => setRejecting(false)} onChoose={reject} />;
  const githubDialog = onGitHub && (
    <GitHubReviewDialog
      api={api}
      stack={stack}
      layer={layer}
      findings={findings.filter((f) => openIds.has(f.id))}
      picked={onGitHub.ids}
      own={own}
      start={onGitHub.start}
      onClose={() => setOnGitHub(null)}
      onPosted={(s, url, verdict) => {
        setSelected(new Set());
        toast(verdict === 'APPROVE' ? 'Approved on GitHub' : verdict === 'REQUEST_CHANGES' ? 'Changes requested on GitHub' : url ? 'Posted on GitHub' : 'Posted');
        onStack(s);
        onFindings();
      }}
    />
  );

  const dialog = sending && (
    <DispatchDialog
      api={api}
      client={client}
      stack={stack}
      layer={layer}
      findingIds={sending.ids}
      extra={sending.extra}
      kind={sending.kind}
      onClose={() => setSending(null)}
      onSent={(outcome, to) => {
        setSelected(new Set());
        toast(outcome === 'queued' ? `Queued for ${to}` : `Sent to ${to}`);
        onStack();
        onFindings();
      }}
    />
  );

  if (narrow)
    return (
      <div ref={layerBoxRef} className="layer phone">
        {head}
        <LayerStrip stack={stack} layer={layer} onNavigate={onNavigate} />
        {notice}
        {verdictBar}
        {checksTray}
        <Seg<PhoneTab>
          label="Layer"
          value={tab}
          onChange={setTab}
          options={[
            ['findings', <>Overview{count ? <span className="count"> {count}</span> : null}</>],
            ['diff', 'Changes'],
            ['talk', <>Conversation{said ? <span className="count"> {said}</span> : null}</>],
            ['history', 'History'],
          ]}
        />
        <div className="layer-tab">
          {tab === 'findings' && (
            <>
              {banner}
              <div className="layer-actions">
                <button type="button" className="btn" onClick={(e) => onReviewer(e.currentTarget)}>
                  <Icon name="sparkle" size={14} /> Ask Reviewer{attached > 0 ? ` (${attached})` : ''}
                </button>
                {secondary}
              </div>
              {contextCard}
              {about}
              <h3 ref={(el) => void (findingsRef.current = el)} className="card-label">Comments & Findings{count ? ` · ${count}` : ''}</h3>
              {findingsPane}
              {architecture}
              <Gates layer={layer} />
            </>
          )}
          {tab === 'diff' && (
            <>
              {layer.status === 'rereview' && banner}
              {diffPane}
            </>
          )}
          {tab === 'talk' && <Conversation ctx={context} failure={ctxFailed("Couldn't read the conversation on GitHub.")} image={image} />}
          {tab === 'history' && <History ctx={context} failure={ctxFailed("Couldn't read its history.")} stack={stack} onNavigate={onNavigate} />}
        </div>
        <footer className="merge-bar layer-bar">
          {nav(prev, 'prev', true)}
          {send ?? main ? (
            <button className="btn primary" disabled={busy} onClick={(send ?? main)!.act}>
              {busyLabel ?? (send ?? main)!.text}
            </button>
          ) : (
            <span className="grow hint bar-why">{layer.state === 'open' ? (layer.gates.find((g) => !g.ok)?.detail ?? layer.gates.find((g) => !g.ok)?.label ?? '') : STATUS_WORD[layer.status]}</span>
          )}
          <button className="icon-btn round bar-reviewer" onClick={(e) => onReviewer(e.currentTarget)} aria-label={attached ? `Reviewer, ${attached} attached` : 'Reviewer'} title="Reviewer">
            <Icon name="sparkle" size={18} />
            {attached > 0 && <span className="badge">{attached}</span>}
          </button>
          <Popover label={<Icon name="more" size={18} />} className="icon-btn round" align="right" up title="More" menu="More">
            {more}
          </Popover>
          {nav(next, 'next', true)}
        </footer>
        {dialog}
        {rejectDialog}
        {githubDialog}
      </div>
    );

  return (
    <div ref={layerBoxRef} className="layer">
      {head}
      {notice}
      {verdictBar}
      {banner}
      <div className="layer-main">
        {checksTray}
        <div className="layer-scroll">
        {contextCard}
        <div className="layer-views" ref={viewsRef}>
          <Seg<View>
            label="Layer"
            value={view}
            onChange={setView}
            options={[
              ['changes', <>Changes{rev ? <span className="count"> {rev.files}</span> : null}</>],
              ['talk', <>Conversation{said ? <span className="count"> {said}</span> : null}</>],
              ['history', <>History{context ? <span className="count"> {context.events.length}</span> : null}</>],
              ['architecture', 'Architecture'],
            ]}
          />
        </div>
        {view === 'changes' && diffPane}
        {view === 'talk' && <Conversation ctx={context} failure={ctxFailed("Couldn't read the conversation on GitHub.")} image={image} />}
        {view === 'history' && <History ctx={context} failure={ctxFailed("Couldn't read its history.")} stack={stack} onNavigate={onNavigate} />}
        {view === 'architecture' && architecture}
        </div>
        {layer.state === 'open' && <Gates layer={layer} />}
      </div>
      {dialog}
        {rejectDialog}
        {githubDialog}
    </div>
  );
}
