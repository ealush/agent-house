import { copyFailure, failureOf } from './copyDetails.ts';
import type { Failure, FailureWhere } from './errors.ts';
import { updateToasts } from './toast.tsx';
import { useBriefly } from './useBriefly.ts';

/**
 * "Copy details" on a failure that stands somewhere (a message that couldn't go, a long
 * reason's notice): it copies in its own place and says so there, briefly, as wide while
 * it says Copied as while it says Copy details (styles.css `data-room`). No toast on top
 * of a failure. Only drawn where the failure is one worth copying (copyDetails.ts
 * `failureOf`), and its time is the failure's, taken where it was first seen.
 */
export default function CopyDetailsButton({ failure: given, className = 'btn ghost' }: { failure: Failure | { error: unknown; where: FailureWhere; at: number }; className?: string }) {
  const [said, setSaid] = useBriefly<'Copied'>(2000);
  const failure = 'error' in given ? failureOf(given.error, given.where, given.at) : given;
  if (!failure) return null;
  return (
    <>
      <button
        type="button"
        className={className}
        data-room="Copy details"
        onClick={() => void copyFailure(failure).then((ok) => setSaid(ok ? 'Copied' : null))}
      >
        {said ?? 'Copy details'}
      </button>
      <span className="sr-only" role="status">
        {said}
      </span>
    </>
  );
}

/**
 * "Copy details" on an error toast, attached once this loads: the toast itself stands
 * at once, its button a moment later, and the first load carries neither this nor the
 * builder (copyDetails.ts). The copy happens in the press; the toast stays and says so,
 * its button as wide saying Copied as saying Copy details, so nothing beside it rewraps.
 */
export function attachCopy(toastId: number, copy: { error: unknown; where: FailureWhere; at: number }) {
  const failure = failureOf(copy.error, copy.where, copy.at);
  if (!failure) return;
  const say = (label: string) => updateToasts((items) => items.map((i) => (i.id === toastId ? { ...i, action: { label, keep: true, run } } : i)));
  const run = async () => {
    const ok = await copyFailure(failure);
    if (ok) {
      say('Copied');
      setTimeout(() => say('Copy details'), 2000);
    }
    return ok;
  };
  say('Copy details');
}
