import { useContext, useMemo, useSyncExternalStore } from 'react';
import type { DecisionAnswer, JobsState } from './api.ts';
import { ApiError } from './api.ts';
import { answered } from './askGuard.ts';
import { JobsContext } from './asks.ts';

// Your own side of a question an agent asked you (DecisionCard.tsx): the words you've begun, and the answer on its way. It can be
// over before yours gets there: answered on another device, dismissed, taken back, out of time. Then neither the card nor your
// words just go: they stay until you close them, with what counted instead. Kept while this page is open, for its Inbox and its chats.

type Question = JobsState['waiting'][number];
type Over = NonNullable<JobsState['over']>[number];
type Own = { d: Question; host?: string; words: string; /** The option you pressed. */ picked?: string; sending?: boolean; /** The host said it was over. */ late?: boolean; /** Your words were offered to the session's box; `inBox`: it took them. */ offered?: boolean; inBox?: boolean };
export type Late = { d: Question; words: string; picked: boolean; /** Sent, not only begun. */ sent: boolean; offered: boolean; inBox: boolean; over?: Over };

const own = new Map<string, Own>();
let version = 0;
const told = new Set<() => void>();
const listen = (f: () => void) => (told.add(f), () => void told.delete(f));
function put(runId: string, to: Own | null): void {
  if (to) own.set(runId, to);
  else if (!own.delete(runId)) return;
  version++;
  for (const f of told) f();
}
const change = (runId: string, to: Partial<Own>): void => void (own.has(runId) && put(runId, { ...own.get(runId)!, ...to }));

export const wordsFor = (runId: string): string => own.get(runId)?.words ?? '';
export const begin = (d: Question, host: string | undefined, words: string): void => put(d.runId, words ? { d, host, words } : null);
/** Closed, or answered: nothing of yours is left. */
export const letGo = (runId: string): void => put(runId, null);
export const offered = (runId: string, inBox: boolean): void => change(runId, { offered: true, inBox });

/** Sends it, and keeps what you said if somebody was first. */
export async function sendAnswer(d: Question, host: string | undefined, said: DecisionAnswer, send: () => Promise<unknown>): Promise<void> {
  const mine = 'choice' in said ? { picked: said.choice } : 'text' in said ? { words: said.text } : null;
  if (d.from) answered({ uid: d.from.uid });
  if (mine || own.has(d.runId)) put(d.runId, { d, host, words: wordsFor(d.runId), ...mine, sending: true });
  try {
    await send();
    letGo(d.runId);
  } catch (e) {
    const late = !!mine && e instanceof ApiError && e.code === 'not_waiting';
    if (late || wordsFor(d.runId)) change(d.runId, { sending: false, late, ...(late ? {} : { picked: undefined }) });
    else letGo(d.runId);
    throw e;
  }
}

/** The questions that were over before what you have for them got there. What counted is yours word for word: nothing is lost. */
export function useLate(): Late[] {
  const at = useContext(JobsContext);
  const now = useSyncExternalStore(listen, () => version);
  return useMemo(
    () =>
      [...own.values()].flatMap((o) => {
        const over = at && at.host === o.host ? at.jobs?.over?.find((x) => x.runId === o.d.runId) : undefined;
        const words = o.picked ?? o.words.trim();
        if (o.sending || !words || !(o.late || over) || (at && o.host !== at.host)) return [];
        if (over?.from.kind === 'answer' && over.text === words) return [];
        return [{ d: o.d, words, picked: !!o.picked, sent: !!o.late, offered: !!o.offered, inBox: !!o.inBox, over }];
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [at, now],
  );
}

/** Those that wait, and in their place those that no longer do: the late ones, and any whose answer is still on its way, which may be. */
export function withLate(waiting: Question[], late: Late[]): Question[] {
  const more = [...late.map((l) => l.d), ...[...own.values()].filter((o) => o.sending).map((o) => o.d)];
  return [...waiting, ...more.filter((d) => !waiting.some((o) => o.runId === d.runId))];
}

/** Who was first, and with what. Only the person's own answer is "you" (the host says which it was). */
export function whoWasFirst(over?: Pick<Over, 'from' | 'text'>): { says: string; answer?: string } {
  if (over?.from.kind === 'answer') return { says: 'You answered it first, somewhere else:', answer: over.text };
  switch (over?.from.event) {
    case 'answered':
      return { says: 'It was answered first, not by you:', answer: over.text };
    case 'closed':
      return { says: 'It was dismissed first, without an answer.' };
    case 'expired':
      return { says: 'Its time ran out first, without an answer.' };
    case 'withdrawn':
      return { says: 'The question was taken back first.' };
    default:
      return { says: 'It was answered or closed first.' };
  }
}
