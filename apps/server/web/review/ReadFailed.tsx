import { errorText } from '../errors.ts';
import { Icon } from '../icons.tsx';

/** Why a read failed, from what it threw. */
export const failed = (e: unknown) => errorText(e);

/**
 * A read that failed, said as one: what didn't come and why, and Try again. When what was read
 * before is still on show, it says that too, so an old list is never taken for a current one.
 */
export function ReadFailed({ what, error, stale = false, onRetry, busy = false }: { what: string; error: string; stale?: boolean; onRetry: () => void; busy?: boolean }) {
  return (
    <div className="read-failed" role="alert">
      <Icon name="reload" size={15} />
      <span className="grow">
        <b>{what}</b>
        {stale ? ' Showing what was read before. ' : ' '}
        <span className="why">{error}</span>
      </span>
      <button type="button" className="btn small" disabled={busy} onClick={onRetry}>
        {busy ? 'Trying…' : 'Try again'}
      </button>
    </div>
  );
}
