import { isNetworkError } from './errors.ts';

// What a message that couldn't go keeps of its refusal, and whether it's worth copying:
// the one place a status and a code are checked for what they claim to be. Apart from
// errors.ts so the first load doesn't carry it: only later screens want it.

/** The refusal to keep with a failed send (outbox.ts), whatever it was. Never its words,
 *  and only a plain status and a plain-word code are taken for what they claim to be. */
export function refusalOf(e: unknown, at = Date.now()): { status?: number; code?: string; at: number } | undefined {
  if (isNetworkError(e)) return { at };
  const { status, code } = (e ?? {}) as { status?: unknown; code?: unknown };
  const kept = {
    ...(Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599 ? { status: status as number } : {}),
    ...(typeof code === 'string' && /^[a-z][a-z0-9_]*$/.test(code) ? { code } : {}),
  };
  return kept.status === undefined && !kept.code ? undefined : { ...kept, at };
}

/** Whether a kept refusal is one worth copying: no answer, or 500 and above. */
export const copyable = (r: { status?: number } | undefined): boolean => !!r && (r.status === undefined || (Number.isInteger(r.status) && r.status >= 500));
