// Merging the whole stack: what lands, in how many steps, what it marks
// reviewed on the way, and where it stops. The host checks every gate again.
import { useEffect, useMemo, useRef, useState } from 'react';
import { fromFork, type ReviewApi, type Stack } from '../reviewApi.ts';
import { reviewHash } from '../reviewCalls.ts';
import { ConfirmButton } from '../ConfirmButton.tsx';
import { Glide } from '../Glide.tsx';
import { Icon } from '../icons.tsx';
import { SheetBar } from '../sheet.tsx';
import { useAhDialog } from '../dialog.tsx';
import { ApiError } from '../api.ts';
import { errorText } from '../errors.ts';
import { headsOf, mergeUpTo, planOf, planStackMerge, type Method, type MergeRow } from './stackMerge.ts';
import { toast } from '../toast.tsx';

const METHOD: Record<Method, string> = { merge: 'Merge commits', squash: 'Squash', rebase: 'Rebase' };
/** The switch's words: short enough for three across a phone. */
const SHORT_METHOD: Record<Method, string> = { merge: 'Merge', squash: 'Squash', rebase: 'Rebase' };

/** How each layer lands, where the repo allows more than one way. The agent's merge message has it too. */
export function MethodSwitch({ methods, method, onChange }: { methods: Method[]; method: Method; onChange: (m: Method) => void }) {
  if (methods.length < 2) return null;
  return (
    <div className="merge-how">
      <span className="hint">Each layer lands as</span>
      <div className="seg" role="radiogroup" aria-label="Merge method">
        <Glide match=".on" className="thumb" />
        {methods.map((m) => (
          <button key={m} type="button" role="radio" aria-checked={method === m} className={method === m ? 'on' : ''} onClick={() => onChange(m)}>
            {SHORT_METHOD[m]}
          </button>
        ))}
      </div>
    </div>
  );
}

/** How far it goes, where more than one layer could land: the next layer alone, or all of them. */
function ScopeSwitch({ next, all, scope, onChange }: { next: string; all: number; scope: 'next' | 'all'; onChange: (s: 'next' | 'all') => void }) {
  return (
    <div className="merge-how">
      <span className="hint">What lands</span>
      <div className="seg" role="radiogroup" aria-label="What lands">
        <Glide match=".on" className="thumb" />
        <button type="button" role="radio" aria-checked={scope === 'next'} className={scope === 'next' ? 'on' : ''} onClick={() => onChange('next')}>
          Just {next}
        </button>
        <button type="button" role="radio" aria-checked={scope === 'all'} className={scope === 'all' ? 'on' : ''} onClick={() => onChange('all')}>
          All {all}
        </button>
      </div>
    </div>
  );
}

export type StackMergeOut = Awaited<ReturnType<ReviewApi['mergeStack']>>;

/** "H0, F1 and F2". */
const words = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

export function StackMergeDialog({
  api,
  stack: now,
  onClose,
  onMerged,
  onRefused,
  onAskAgent,
}: {
  api: ReviewApi;
  stack: Stack;
  onClose: () => void;
  onMerged: (out: StackMergeOut) => void;
  /** The host said no (the stack changed, a gate closed): read the stack again, so what's shown here is what is. */
  onRefused: () => Promise<unknown>;
  /** Hand the merge to the agent instead: up to this layer, with this method. Without it, no *Ask the agent…*. */
  onAskAgent?: (method: Method, upTo: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  // While it merges, the stack you said yes to: the merge marks and lands its layers one after another,
  // and the list under *Merging…* isn't to turn into another question.
  const [confirmed, setConfirmed] = useState<Stack | null>(null);
  const stack = confirmed ?? now;
  const busy = !!confirmed;
  const [method, setMethod] = useState<Method>(stack.mergeMethod);
  const [error, setError] = useState<string | null>(null);
  /** What was confirmed when the host said the stack had changed: what's new since is marked in the list. */
  const [refused, setRefused] = useState<number[] | null>(null);
  /** A merge that stopped partway, said here until it's put away: what is merged, where it stopped, what isn't. */
  const [partly, setPartly] = useState<{ merged: string[]; at: string; why: string; left: string[] } | null>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const [scope, setScope] = useState<'next' | 'all'>('all');
  // Merging stops at the first layer you haven't marked reviewed. Marking them as it merges is
  // yours to ask for, here, with each head it would mark named.
  const [marked, setMarked] = useState<string | null>(null);
  const held = useMemo(() => planStackMerge(stack, method), [stack, method]);
  const marking = useMemo(() => planStackMerge(stack, method, { markReviewed: true }), [stack, method]);
  // It's a yes to all that lands with it, at those heads, in that order: any change while this is open takes the tick off again.
  const asShown = JSON.stringify([planOf(marking.review), planOf(marking.lands)]);
  const mark = marked === asShown;
  const full = mark ? marking : held;
  const plan = scope === 'next' && full.lands.length > 1 ? mergeUpTo(full, full.lands[0].pr) : full;
  // The heads marking would mark, as far as it would go.
  const inScope = (scope === 'next' && marking.lands.length > 1 ? mergeUpTo(marking, marking.lands[0].pr) : marking).review;
  // The next one is reviewed already: the tick is for those above it, and takes them in.
  const marks = inScope.length || mark ? inScope : marking.review;
  const name = (pr: number) => {
    const l = stack.layers.find((x) => x.pr === pr);
    return l ? l.role || `#${l.pr}` : `#${pr}`;
  };
  /** The heads the tick is for, each named on its own row. */
  const asks = marks.length > 0 && (held.unreviewed.length > 0 || mark);
  const headOf = new Map(asks ? marks.map((l) => [l.pr, l.current?.headSha.slice(0, 7) ?? 'its head']) : []);
  const listed = words(marks.map((l) => name(l.pr)));
  const unread = !plan.upTo && plan.stop?.state === 'unreviewed' ? plan.stop.layer.pr : null;
  const all = plan.lands.length === plan.rows.length;
  const steps = new Set(plan.rows.filter((r) => r.state === 'ready' || r.state === 'review').map((r) => r.step)).size;
  const range = plan.lands.length === 2 ? `${name(plan.lands[0].pr)} and ${name(plan.upTo!.pr)}` : plan.lands.length > 1 ? `${name(plan.lands[0].pr)}–${name(plan.upTo!.pr)}` : plan.upTo ? name(plan.upTo.pr) : '';
  const verb = plan.review.length ? 'Mark reviewed & merge' : 'Merge';
  const button = all ? `${verb} ${plan.lands.length === 1 ? 'it' : `all ${plan.lands.length}`}` : `${verb} ${range}`;
  // The agent can do the restacks ah won't; it stops only where a gate holds a layer (whatever the method).
  // Nor does it merge what you haven't reviewed.
  const gated = useMemo(() => planStackMerge(stack, 'merge'), [stack]);
  const stops = gated.rows.findIndex((r) => r.state === 'held' || r.state === 'unreviewed');
  // A fork is yours to merge, not the agent's: up to the last of your own.
  const agentUpTo = (scope === 'next' && plan !== full ? [plan.upTo] : gated.rows.slice(0, stops < 0 ? undefined : stops).map((r) => r.layer)).filter((l) => l && !fromFork(l)).at(-1) ?? null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!plan.upTo) return;
    setConfirmed(stack);
    setError(null);
    setPartly(null);
    try {
      const out = await api.mergeStack(stack.id, { method, markReviewed: mark && plan.review.length > 0, upTo: plan.upTo.pr, heads: headsOf(plan.lands), plan: planOf(plan.lands) });
      if (out.stopped) {
        onMerged(out);
        // What's left comes first, then what stopped it: both at once, and it can be asked for again from here.
        await onRefused().catch(() => {});
        setPartly({ merged: out.merged.map(name), at: name(out.stopped.pr), why: out.stopped.why, left: plan.lands.filter((l) => !out.merged.includes(l.pr)).map((l) => name(l.pr)) });
        setRefused(null);
        setConfirmed(null);
        return;
      }
      const landed = out.merged.length === 1 ? name(out.merged[0]) : `${out.merged.length} layers`;
      toast(
        out.waiting
          ? `${out.merged.length ? `Merged ${landed} · ` : ''}${out.waiting === 'queue' ? 'the rest is in the merge queue' : 'GitHub is still merging'}`
          : `Merged ${landed} into ${stack.trunk}`,
      );
      onMerged(out);
      onClose();
    } catch (err) {
      const changed = err instanceof ApiError && err.code === 'stack_changed';
      const why = errorText(err);
      // The list as it is now comes first: only what's shown can be asked for again.
      await onRefused().catch(() => {});
      setRefused(changed ? plan.lands.map((l) => l.pr) : null);
      setError(changed ? `Nothing merged: ${why}. This is the stack as it is now. Check it, then merge again.` : why);
      setConfirmed(null);
    }
  }

  const isNew = (r: MergeRow) => !!refused && !refused.includes(r.layer.pr) && (r.state === 'ready' || r.state === 'review');
  const note = (r: MergeRow) => {
    if (isNew(r)) return "Wasn't in the list you confirmed";
    if (r.state === 'review') return 'Marked reviewed as it merges';
    // Its head is beside it: said once.
    if (r.state === 'waits' || r.state === 'stays') {
      // What would keep it even once the one under it lands.
      const { fail } = r.layer.checks;
      return (
        <>
          {[r.layer.draft && 'Draft', r.why].filter(Boolean).join(' · ')}
          {fail > 0 && <span className="bad"> · {fail} check{fail === 1 ? '' : 's'} failing</span>}
        </>
      );
    }
    if (r.state !== 'ready') return headOf.has(r.layer.pr) ? r.why?.replace(/ at [0-9a-f]{7}$/, '') : r.why;
    const with_ = plan.rows.filter((x) => x.step === r.step && x.layer !== r.layer && (x.state === 'ready' || x.state === 'review'));
    return with_.length && r.layer.ghStack !== null ? `One GitHub stack merge with ${with_.map((x) => name(x.layer.pr)).join(', ')}` : 'Ready';
  };

  return (
    <dialog ref={dialog} className="dialog wide review-merge-stack" aria-labelledby="merge-stack-title" {...dialogProps}>
      <SheetBar onClose={dismiss} title={`Merge into ${stack.trunk}`} />
      <form onSubmit={submit}>
        <header className="ns-head">
          <h2 id="merge-stack-title" className="in-bar">
            Merge into {stack.trunk}
          </h2>
        </header>
        <p className={unread !== null ? 'merge-first' : 'hint'}>
          {unread !== null && `Review ${name(unread)} to continue`}
          {plan.upTo && <>Bottom up, {steps === 1 ? 'in one step' : `in ${steps} steps`}, each at the head you reviewed{plan.lands.some((l) => l.ghStack !== null) ? "; a run of layers in one GitHub stack lands through GitHub's stack merge, all or none" : ''}. It stops at the first step GitHub refuses.</>}
        </p>
        <MethodSwitch methods={stack.methods} method={method} onChange={setMethod} />
        {full.lands.length > 1 && <ScopeSwitch next={name(full.lands[0].pr)} all={full.lands.length} scope={scope} onChange={setScope} />}
        {/* The rail, as beside a layer: the trunk at the foot, the next to land above it. */}
        <ol className="stack-land" reversed>
          {[...plan.rows].reverse().map((r, i, up) => {
            const lands = r.state === 'ready' || r.state === 'review';
            return (
              <li key={r.layer.pr} className={`land-row ${r.state}`}>
                <span className="land-mark" aria-hidden>
                  {lands && <Icon name="check" size={12} />}
                </span>
                <span className="land-text">
                  <span className="land-title">{r.layer.title}</span>
                  <span className="land-note">
                    <span className="mono">{r.layer.role || `#${r.layer.pr}`}</span>
                    <span className={`land-why${isNew(r) ? ' new' : ''}`}>{note(r)}</span>
                    {headOf.has(r.layer.pr) && <span className="mono land-head">{headOf.get(r.layer.pr)}</span>}
                  </span>
                </span>
                {r.layer.pr === unread && (
                  <button
                    type="button"
                    className="merge-review"
                    aria-label={`Review ${name(unread)}`}
                    onClick={() => {
                      onClose();
                      location.hash = reviewHash(stack.id, unread);
                    }}
                  >
                    Review
                  </button>
                )}
                {steps > 1 && lands && up[i - 1]?.step !== r.step && <span className="land-step">Step {r.step}</span>}
              </li>
            );
          })}
          <li className="land-trunk mono">
            <Icon name="branch" size={14} /> {stack.trunk}
          </li>
        </ol>
        {asks && (
          <label className="mark-opt">
            <input
              type="checkbox"
              checked={mark}
              onChange={(e) => {
                setMarked(e.target.checked ? asShown : null);
                if (e.target.checked && !inScope.length) setScope('all');
              }}
            />
            <span>
              Mark {listed} reviewed at the version{marks.length === 1 ? '' : 's'} shown, and merge {marks.length === 1 ? 'it' : 'them'}
            </span>
          </label>
        )}
        {plan.stop && (plan.stop.state !== 'unreviewed' || plan.upTo) && (
          <p className="merge-note held">
            <Icon name="ban" size={16} />
            <span>
              {plan.stop.state === 'restack'
                ? `${METHOD[method]} rewrites what ${name(plan.stop.layer.pr)} sits on, so it needs a restack before it can land, and ah doesn't rewrite branches. Ask the agent, which restacks as it goes${stack.link?.ok ? ', make it a stack on GitHub (··· menu) so GitHub restacks it' : ''}, or merge with merge commits.`
                : plan.stop.state === 'unreviewed'
                  ? `You haven't marked ${name(plan.stop.layer.pr)} reviewed at its current head. ${range} can land now; the rest waits.`
                  : `${name(plan.stop.layer.pr)} is held: ${plan.stop.why}.${plan.upTo ? ` ${range} can land now; the rest waits.` : ''}`}
            </span>
          </p>
        )}
        {partly && (
          <p className="form-error" role="alert">
            {partly.merged.length ? `Merged ${words(partly.merged)} into ${stack.trunk}, then stopped at ${partly.at}` : `Nothing merged: it stopped at ${partly.at}`}: {partly.why.replace(/\.$/, '')}. {words(partly.left)} {partly.left.length === 1 ? "isn't" : "aren't"} merged.
          </p>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={dismiss}>
            {partly ? 'Close' : 'Cancel'}
          </button>
          <span className="spacer" />
          {onAskAgent && <button
            type="button"
            className="btn ask-agent"
            disabled={busy || !agentUpTo}
            title={agentUpTo ? 'Draft a message asking the agent that owns the stack to merge it; you edit it before it goes' : undefined}
            onClick={() => {
              onAskAgent(method, agentUpTo!.pr);
              onClose();
            }}
          >
            Ask the agent…
          </button>}
          <ConfirmButton type="submit" className="btn primary" disabled={busy || !plan.upTo}>
            {busy ? 'Merging…' : plan.upTo ? button : 'Merge'}
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}
