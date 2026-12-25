// Rejecting a layer says what you want for it: changed (it stays, and the agent gets your
// note), out of the stack (its PR stays open on GitHub), or closed on GitHub. The dialog waits for
// the last two, and stays with your comment and why when one fails.
import { useEffect, useRef, useState } from 'react';
import type { Layer, Stack } from '../reviewApi.ts';
import { ConfirmButton } from '../ConfirmButton.tsx';
import { SheetBar } from '../sheet.tsx';
import { useAhDialog } from '../dialog.tsx';
import { errorText } from '../errors.ts';
import { showError } from '../ask.tsx';

export type Rejection = { kind: 'changes' | 'out' | 'close'; note: string };

export function RejectDialog({ stack, layer, agent, onClose, onChoose }: { stack: Stack; layer: Layer; agent: string; onClose: () => void; onChoose: (r: Rejection) => Promise<void> | void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  const [kind, setKind] = useState<Rejection['kind']>('changes');
  const [note, setNote] = useState('');
  const [doing, setDoing] = useState(false);
  const [undone, setUndone] = useState<string | null>(null);
  /** Put away while it was still going: a failure is told as any other. */
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    dialog.current?.showModal();
    return () => void (gone.current = true);
  }, []);
  const name = layer.role || `#${layer.pr}`;
  const canOut = stack.layers.length > 1;
  const last = stack.layers.filter((l) => l.state === 'open').length <= 1;
  const choices: { kind: Rejection['kind']; title: string; hint: string; off?: boolean }[] = [
    { kind: 'changes', title: 'Request changes', hint: `It stays in the stack. You say what should change next, and ${agent === 'session' ? 'the agent' : agent} gets it with the layer and commit it's about.` },
    { kind: 'out', title: 'Take it out of the stack', hint: `Its PR stays open on GitHub; it leaves this review with its findings.`, off: !canOut },
    { kind: 'close', title: `Close #${layer.pr} on GitHub`, hint: `Out completely: the PR is closed, its branch stays.${last ? ' It is the last open layer, so the review goes too.' : ''}` },
  ];
  const confirm = kind === 'changes' ? 'Write the request…' : kind === 'out' ? 'Take it out' : `Close #${layer.pr}`;

  const choose = async () => {
    if (doing) return;
    setDoing(true);
    setUndone(null);
    try {
      await onChoose({ kind, note: note.trim() });
      if (!gone.current) onClose();
    } catch (e) {
      const what = kind === 'out' ? "Couldn't take it out" : "Couldn't close the pull request";
      if (gone.current) return void showError(e, what);
      setUndone(`${what}: ${errorText(e)}`);
      setDoing(false);
    }
  };

  return (
    <dialog ref={dialog} className="dialog review-reject" aria-labelledby="reject-title" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void choose();
        }}
      >
        <header className="ns-head">
          <h2 id="reject-title">Reject {name}</h2>
        </header>
        <p className="hint">{layer.title}</p>
        <div className="reject-choices" role="radiogroup" aria-label="What happens to it">
          {choices.map((c) => (
            <label key={c.kind} className={`reject-choice ${kind === c.kind ? 'on' : ''} ${c.off ? 'off' : ''}`}>
              <input type="radio" name="reject" value={c.kind} checked={kind === c.kind} disabled={c.off} onChange={() => setKind(c.kind)} />
              <span className="reject-text">
                <span className="reject-title">{c.title}</span>
                <span className="hint">{c.off ? 'It is the only layer in the stack.' : c.hint}</span>
              </span>
            </label>
          ))}
        </div>
        {kind === 'close' && (
          <label className="field">
            <span>A comment on the PR (optional)</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Why is this being closed?" />
          </label>
        )}
        {undone && <p className="form-error" role="alert">{undone}</p>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <span className="spacer" />
          <ConfirmButton type="submit" disabled={doing} className={`btn ${kind === 'changes' ? 'primary' : kind === 'close' ? 'danger-solid' : 'danger'}`}>
            {confirm}
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}
