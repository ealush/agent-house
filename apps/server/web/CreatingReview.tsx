import { memo, useContext, useEffect, useRef } from 'react';
import { Icon } from './icons.tsx';
import { dropCreation, leaveCreation, pullLabel, useCreation } from './pullLinks.ts';
import { ReviewContext } from './reviewContext.ts';

// A review being started from a pull request's link (web/pullLinks.ts): a dialog saying so while
// GitHub answers, with the way back to the session; gone back, a notice when it's ready.
// Memoized: what it shows is its own subscription (useCreation) and the review context.
export const CreatingReview = memo(function CreatingReview() {
  const c = useCreation();
  const review = useContext(ReviewContext);
  const dialog = useRef<HTMLDialogElement>(null);
  const shown = !!c?.shown;
  useEffect(() => {
    const d = dialog.current;
    if (shown && d && !d.open) d.showModal();
    if (!shown && d?.open) d.close();
  }, [shown]);
  // A notice goes by itself after a while; an error stays until it's closed.
  useEffect(() => {
    if (c && !c.shown && c.phase === 'ready') {
      const t = window.setTimeout(dropCreation, 12_000);
      return () => window.clearTimeout(t);
    }
  }, [c?.id, c?.shown, c?.phase]);
  if (!c) return null;
  const label = pullLabel(c.pull);
  const open = () => {
    if (c.route) review?.open(c.route.stack, c.route.pr);
    dropCreation();
  };
  if (!c.shown) {
    if (c.phase === 'creating') return null;
    return (
      <div className={`creating-notice ${c.phase}`} role="status">
        <Icon name={c.phase === 'ready' ? 'pull' : 'close'} size={14} />
        <span className="grow">{c.phase === 'ready' ? `Review of ${label} is ready` : `Couldn't create the review of ${label}`}</span>
        {c.phase === 'ready' ? (
          <button className="btn small primary" onClick={open}>Open</button>
        ) : (
          <a className="btn small" href={c.url} target="_blank" rel="noreferrer noopener" onClick={dropCreation}>Open on GitHub</a>
        )}
        <button className="icon-btn" aria-label="Dismiss" onClick={dropCreation}>
          <Icon name="close" size={12} />
        </button>
      </div>
    );
  }
  const failed = c.phase === 'failed';
  return (
    <dialog ref={dialog} className="dialog creating-review" aria-labelledby="creating-review-title" onClose={() => (failed ? dropCreation() : leaveCreation())}>
      {failed ? <Icon name="close" size={22} /> : <span className="spinner" aria-hidden />}
      <h2 id="creating-review-title">{failed ? "Couldn't create the review" : 'Creating review'}</h2>
      <p className="creating-pull">
        <Icon name="pull" size={14} /> {label}
      </p>
      <p className="hint">{failed ? c.error : "Getting it from GitHub. This can take a few seconds; we'll tell you when it's ready."}</p>
      <div className="actions">
        {failed ? (
          <>
            <a className="btn ghost" href={c.url} target="_blank" rel="noreferrer noopener" onClick={dropCreation}>Open on GitHub</a>
            <button className="btn primary" onClick={dropCreation}>Close</button>
          </>
        ) : (
          <button className="btn primary" autoFocus onClick={leaveCreation}>Back to session</button>
        )}
      </div>
    </dialog>
  );
});
