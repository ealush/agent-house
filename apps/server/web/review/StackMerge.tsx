// Merging the whole stack: what lands, in how many steps, what it marks
// reviewed on the way, and where it stops. The host checks every gate again.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewApi, Stack } from '../reviewApi.ts';
import { ConfirmButton } from '../ConfirmButton.tsx';
import { Glide } from '../Glide.tsx';
import { Icon } from '../icons.tsx';
import { SheetBar } from '../sheet.tsx';
import { useAhDialog } from '../dialog.tsx';
import { errorText } from '../errors.ts';
import { headsOf, mergeUpTo, planStackMerge, type Method, type MergeRow } from './stackMerge.ts';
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

export function StackMergeDialog({
  api,
  stack,
  onClose,
  onMerged,
  onRefused,
  onAskAgent,
}: {
  api: ReviewApi;
  stack: Stack;
  onClose: () => void;
  onMerged: (out: StackMergeOut) => void;
  /** The host said no (a head moved, a gate closed): read the stack again, so what's shown here is what is. */
  onRefused: () => void;
  /** Hand the merge to the agent instead: up to this layer, with this method. Without it, no *Ask the agent…*. */
  onAskAgent?: (method: Method, upTo: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  const [method, setMethod] = useState<Method>(stack.mergeMethod);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const [scope, setScope] = useState<'next' | 'all'>('all');
  // Merging stops at the first layer you haven't marked reviewed. Marking them as it merges is
  // yours to ask for, here, with each head it would mark named.
  const [marked, setMarked] = useState<string | null>(null);
  const held = useMemo(() => planStackMerge(stack, method), [stack, method]);
  const marking = useMemo(() => planStackMerge(stack, method, { markReviewed: true }), [stack, method]);
  // It's a yes to those heads: one that moves while this is open takes the tick off again.
  const asShown = JSON.stringify(headsOf(marking.review));
  const mark = marked === asShown;
  const full = mark ? marking : held;
  const plan = scope === 'next' && full.lands.length > 1 ? mergeUpTo(full, full.lands[0].pr) : full;
  // The heads marking would mark, as far as it would go.
  const marks = (scope === 'next' && marking.lands.length > 1 ? mergeUpTo(marking, marking.lands[0].pr) : marking).review;
  const name = (pr: number) => {
    const l = stack.layers.find((x) => x.pr === pr);
    return l ? l.role || `#${l.pr}` : `#${pr}`;
  };
  const all = plan.lands.length === plan.rows.length;
  const steps = new Set(plan.rows.filter((r) => r.state === 'ready' || r.state === 'review').map((r) => r.step)).size;
  const range = plan.lands.length > 1 ? `${name(plan.lands[0].pr)}–${name(plan.upTo!.pr)}` : plan.upTo ? name(plan.upTo.pr) : '';
  const verb = plan.review.length ? 'Mark reviewed & merge' : 'Merge';
  const button = all ? `${verb} ${plan.lands.length === 1 ? 'it' : `all ${plan.lands.length}`}` : `${verb} ${range}`;
  // The agent can do the restacks ah won't; it stops only where a gate holds a layer (whatever the method).
  // Nor does it merge what you haven't reviewed.
  const gated = useMemo(() => planStackMerge(stack, 'merge'), [stack]);
  const stops = gated.rows.findIndex((r) => r.state === 'held' || r.state === 'unreviewed');
  const agentUpTo = scope === 'next' && plan !== full ? plan.upTo : (stops < 0 ? gated.rows.at(-1) : gated.rows[stops - 1])?.layer ?? null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!plan.upTo) return;
    setBusy(true);
    setError(null);
    try {
      const out = await api.mergeStack(stack.id, { method, markReviewed: mark && plan.review.length > 0, upTo: plan.upTo.pr, heads: headsOf(plan.lands) });
      const landed = out.merged.length === 1 ? name(out.merged[0]) : `${out.merged.length} layers`;
      toast(
        out.waiting
          ? `${out.merged.length ? `Merged ${landed} · ` : ''}${out.waiting === 'queue' ? 'the rest is in the merge queue' : 'GitHub is still merging'}`
          : out.stopped
            ? `${out.merged.length ? `Merged ${landed} · ` : ''}stopped at ${name(out.stopped.pr)}: ${out.stopped.why}`
            : `Merged ${landed} into ${stack.trunk}`,
      );
      onMerged(out);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      onRefused();
    }
  }

  const note = (r: MergeRow) => {
    if (r.state === 'review') return `Marked reviewed at ${r.layer.current?.headSha.slice(0, 7) ?? 'its head'}`;
    if (r.state !== 'ready') return r.why;
    const with_ = plan.rows.filter((x) => x.step === r.step && x.layer !== r.layer && (x.state === 'ready' || x.state === 'review'));
    return with_.length && r.layer.ghStack !== null ? `One GitHub stack merge with ${with_.map((x) => name(x.layer.pr)).join(', ')}` : 'Ready';
  };

  return (
    <dialog ref={dialog} className="dialog wide review-merge-stack" aria-labelledby="merge-stack-title" {...dialogProps}>
      <SheetBar onClose={dismiss} title={`Merge into ${stack.trunk}`} />
      <form onSubmit={submit}>
        <header className="ns-head">
          <h2 id="merge-stack-title" className="in-bar">
            Merge <span className="wide-only">{stack.title} </span>into {stack.trunk}
          </h2>
        </header>
        <p className="hint">
          {!plan.upTo && plan.stop?.state === 'unreviewed'
            ? `Merging stops at the first layer you haven't marked reviewed: ${name(plan.stop.layer.pr)}. Review it first, or mark the layers below reviewed as it merges.`
            : null}
          {plan.upTo && <>Bottom up, {steps === 1 ? 'in one step' : `in ${steps} steps`}, each at the head you reviewed{plan.lands.some((l) => l.ghStack !== null) ? "; a run of layers in one GitHub stack lands through GitHub's stack merge, all or none" : ''}. It stops at the first step GitHub refuses.</>}
        </p>
        <MethodSwitch methods={stack.methods} method={method} onChange={setMethod} />
        {full.lands.length > 1 && <ScopeSwitch next={name(full.lands[0].pr)} all={full.lands.length} scope={scope} onChange={setScope} />}
        <ol className="stack-land">
          <li className="land-trunk mono">
            <Icon name="branch" size={14} /> {stack.trunk}
          </li>
          {plan.rows.map((r, i) => (
            <li key={r.layer.pr} className={`land-row ${r.state} ${i && plan.rows[i - 1].step === r.step ? 'same-step' : ''}`}>
              <span className="land-mark" aria-hidden>
                {(r.state === 'ready' || r.state === 'review') && <Icon name="check" size={13} />}
              </span>
              <span className="role-chip">{r.layer.role || `#${r.layer.pr}`}</span>
              <span className="land-text">
                <span className="land-title">{r.layer.title}</span>
                <span className="land-note">{note(r)}</span>
              </span>
              {steps > 1 && (r.state === 'ready' || r.state === 'review') && !(i && plan.rows[i - 1].step === r.step) && <span className="land-step">Step {r.step}</span>}
            </li>
          ))}
        </ol>
        {(held.unreviewed.length > 0 || mark) && (
          <div className={`merge-note mark-reviewed ${mark ? 'on' : ''}`}>
            <label className="mark-opt">
              <input type="checkbox" checked={mark} onChange={(e) => setMarked(e.target.checked ? asShown : null)} />
              <span>
                Mark these reviewed and merge them: you haven't marked {marks.length === 1 ? 'it' : 'them'} reviewed at {marks.length === 1 ? 'its' : 'their'} current head{marks.length === 1 ? '' : 's'}
              </span>
            </label>
            <ul className="mark-heads">
              {marks.map((l) => (
                <li key={l.pr}>
                  {l.role && <span className="role-chip">{l.role}</span>} <span className="mono">#{l.pr}</span> <span className="ellipsis">{l.title}</span> <span className="mono faint">at {l.current?.headSha.slice(0, 7) ?? 'its head'}</span>
                </li>
              ))}
            </ul>
          </div>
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
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <span className="spacer" />
          {onAskAgent && <button
            type="button"
            className="btn"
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
            {busy ? 'Merging…' : plan.upTo ? button : 'Nothing can land yet'}
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}
