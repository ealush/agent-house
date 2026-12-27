// A review straight to a PR's author on GitHub, for a PR no agent here is fixing: Request
// changes, Approve or Comment, with the findings you pick and your words.
import { useEffect, useRef, useState } from 'react';
import type { Finding, Layer, ReviewApi, Stack } from '../reviewApi.ts';
import { SheetBar } from '../sheet.tsx';
import { ConfirmButton } from '../ConfirmButton.tsx';
import { useAhDialog } from '../dialog.tsx';
import { errorText } from '../errors.ts';

export type Verdict = 'REQUEST_CHANGES' | 'APPROVE' | 'COMMENT';

const WORDS: Record<Verdict, { name: string; hint: string; button: string }> = {
  REQUEST_CHANGES: { name: 'Request changes', hint: 'The author has to answer before it merges. The layer waits on them and comes back when they push.', button: 'Request changes' },
  APPROVE: { name: 'Approve', hint: 'Approved on GitHub, and marked reviewed here.', button: 'Approve' },
  COMMENT: { name: 'Comment', hint: 'Your findings and words, without a verdict.', button: 'Post comment' },
};

export function GitHubReviewDialog({
  api,
  stack,
  layer,
  findings,
  picked,
  own,
  behind,
  whole,
  start,
  onRefused,
  onClose,
  onPosted,
}: {
  api: ReviewApi;
  stack: Stack;
  layer: Layer;
  /** The layer's open findings, to pick from. */
  findings: Finding[];
  picked: number[];
  /** Your own PR: GitHub takes only comments. */
  own: boolean;
  /** Why there can be no verdict now (a newer push than the code shown): only a comment. */
  behind: string | null;
  /** Every file of the diff could be read: without that there's nothing to approve yet. */
  whole: boolean;
  start: Verdict;
  onRefused: () => void;
  onClose: () => void;
  onPosted: (s: Stack, url: string | null, verdict: Verdict) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  useEffect(() => dialog.current?.showModal(), []);
  const [verdict, setVerdict] = useState<Verdict>(own || behind || (start === 'APPROVE' && !whole) ? 'COMMENT' : start);
  const [ids, setIds] = useState<Set<number>>(() => new Set(picked));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The head you opened this on: one that arrives while you write isn't what your verdict is about.
  const [head] = useState(layer.current?.headSha ?? layer.headSha);
  const label = layer.role || `#${layer.pr}`;
  const off = (v: Verdict) => ((own || !!behind) && v !== 'COMMENT') || (!whole && v === 'APPROVE');
  const empty = verdict !== 'APPROVE' && !ids.size && !text.trim();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || empty || off(verdict)) return;
    setBusy(true);
    setError(null);
    try {
      const out = await api.githubReview(stack.id, layer.pr, { event: verdict, body: text, findingIds: [...ids], head });
      if (!out.github.posted) throw new Error(out.github.error ?? 'GitHub did not take the review');
      onPosted(out.stack, out.github.url, verdict);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      onRefused();
    }
  }

  return (
    <dialog ref={dialog} className="dialog wide send-to gh-review" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <form onSubmit={submit}>
        <header className="ns-head">
          <h2>Review {label} on GitHub</h2>
        </header>
        <p className="hint">
          Straight to its author, on #{layer.pr} at {head.slice(0, 7)}: findings with a line go on that line.
          {own ? ' It’s your own pull request, so GitHub takes only a comment.' : ''}
        </p>
        <div className="verdicts" role="radiogroup" aria-label="Verdict">
          {(['REQUEST_CHANGES', 'APPROVE', 'COMMENT'] as Verdict[]).map((v) => (
            <label key={v} className={`verdict ${verdict === v ? 'on' : ''} ${off(v) ? 'off' : ''}`}>
              <input type="radio" name="verdict" value={v} checked={verdict === v} disabled={off(v)} onChange={() => setVerdict(v)} />
              <span className="verdict-name">{WORDS[v].name}</span>
              <span className="hint">{behind && !own && v !== 'COMMENT' ? behind : v === 'APPROVE' && !whole ? 'Once every file of the diff is loaded.' : WORDS[v].hint}</span>
            </label>
          ))}
        </div>
        {findings.length > 0 && (
          <fieldset className="gh-findings">
            <legend className="card-label">Findings to include</legend>
            {findings.map((f) => (
              <label key={f.id} className="gh-finding">
                <input
                  type="checkbox"
                  checked={ids.has(f.id)}
                  onChange={(e) => {
                    const next = new Set(ids);
                    if (e.target.checked) next.add(f.id);
                    else next.delete(f.id);
                    setIds(next);
                  }}
                />
                <span className={`sev ${f.severity}`}>{f.severity}</span>
                <span className="t">{f.title}</span>
                {f.path && <span className="mono faint">{f.path.split('/').pop()}{f.lineStart ? `:${f.lineStart}` : ''}</span>}
              </label>
            ))}
          </fieldset>
        )}
        <label className="field">
          <span>Your words</span>
          <textarea aria-label="What to say on GitHub" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={verdict === 'APPROVE' ? 'Optional' : 'What to change, and why'} />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <ConfirmButton type="submit" className={`btn ${verdict === 'REQUEST_CHANGES' ? 'danger' : 'primary'}`} disabled={busy || empty || off(verdict)} title={(off(verdict) && behind) || undefined}>
            {busy ? 'Posting…' : WORDS[verdict].button}
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}
