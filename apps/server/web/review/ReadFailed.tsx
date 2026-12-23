import { useEffect, useRef } from 'react';
import { errorText } from '../errors.ts';
import { Icon } from '../icons.tsx';
import { dismissToast, toast } from '../toast.tsx';
import './ReadFailed.css';

/** Why a read failed, from what it threw. */
export const failed = (e: unknown) => errorText(e);

/**
 * A read that failed, said as one: what didn't come and why, and Try again. With nothing read
 * before, that's what stands in its place (as the app's Banner). When what was read before is
 * still on show, the page goes on: a toast says what failed, with Try again (said once, as every
 * failure is), and a quiet line where the old answer is says it's old, so it's never taken for a
 * current one.
 */
export function ReadFailed({ what, error, stale = false, onRetry, busy = false }: { what: string; error: string; stale?: boolean; onRetry: () => void; busy?: boolean }) {
  const retry = useRef(onRetry);
  retry.current = onRetry;
  // Told again after a Try again that failed the same way (the words didn't change, the try did).
  const tries = useRef(0);
  const wasBusy = useRef(busy);
  if (wasBusy.current && !busy) tries.current++;
  wasBusy.current = busy;
  const attempt = tries.current;
  useEffect(() => {
    if (!stale) return;
    const id = toast({ text: what, detail: error, tone: 'error', action: { label: 'Try again', run: () => retry.current() } });
    return () => dismissToast(id);
  }, [stale, what, error, attempt]);

  if (stale)
    return (
      <p className="read-stale">
        <Icon name="reload" size={13} />
        <span className="grow">Showing what was read before.</span>
        <button type="button" className="linkish" disabled={busy} onClick={onRetry}>
          {busy ? 'Trying…' : 'Try again'}
        </button>
      </p>
    );
  return (
    <div className="read-failed" role="alert">
      <Icon name="reload" size={15} />
      <span className="grow">
        <b>{what}</b> <span className="why">{error}</span>
      </span>
      <button type="button" className="btn small" disabled={busy} onClick={onRetry}>
        {busy ? 'Trying…' : 'Try again'}
      </button>
    </div>
  );
}
