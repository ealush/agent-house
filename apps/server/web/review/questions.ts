import { alsoUnsent } from '../unsent.ts';
import type { Snippet } from '../snippets.ts';
import type { Attachment, ReviewApi } from '../reviewApi.ts';

// Your questions to a stack's reviewer: the one you're writing, and those asked that the host hasn't written
// down. It does so only with the answer, which can take minutes, so till then they're here alone. By stack, not
// by panel: fold it, leave the page, or have the phone's layout in place of the desktop's, and they're as you
// left them. ah doesn't load the page again over their words.

/** A question as it was asked: its words, the layer it was about and what was attached. A retry sends exactly this. */
export type Question = { text: string; pr: number | null; attached: Attachment[] };

/** `whole`: the layer whose chip you took off, to ask about the whole stack. */
export type Writing = { draft: string; snippets: Snippet[]; attached: Attachment[]; whole: number | null };
const NOTHING: Writing = { draft: '', snippets: [], attached: [], whole: null };
const writing = new Map<string, Writing>();
export const writingOf = (stackId: string) => writing.get(stackId) ?? NOTHING;
export const keepWriting = (stackId: string, now: Partial<Writing>) => void writing.set(stackId, { ...writingOf(stackId), ...now });

/** On its way, or `failed` and there to be asked again. */
export type Asked = Question & { key: string; at: number; failed?: string };
export type Answer = Awaited<ReturnType<ReviewApi['ask']>>;
const NONE: readonly Asked[] = [];
const asked = new Map<string, readonly Asked[]>();
export const askedOf = (stackId: string) => asked.get(stackId) ?? NONE;
export const isAsking = (stackId: string) => askedOf(stackId).some((q) => !q.failed);

type Heard = (stackId: string, answer: Answer | null) => void;
const listeners = new Set<Heard>();
/** Told when a stack's asked questions change, with the answer when that's why. */
export function onAsked(heard: Heard) {
  listeners.add(heard);
  return () => void listeners.delete(heard);
}
function setAsked(stackId: string, list: readonly Asked[], answer: Answer | null = null) {
  if (list.length) asked.set(stackId, list);
  else asked.delete(stackId);
  for (const heard of [...listeners]) heard(stackId, answer);
}

alsoUnsent(() => asked.size > 0 || [...writing.values()].some((w) => !!w.draft.trim() || w.snippets.length > 0));

/** One at a time. */
export async function askReviewer(api: ReviewApi, stackId: string, q: Question, subscriptionId?: string) {
  if (isAsking(stackId)) return;
  // Its own parts alone: asked again, `q` is the one that failed.
  const one: Asked = { text: q.text, pr: q.pr, attached: q.attached, key: `u${Date.now()}`, at: Math.floor(Date.now() / 1000) };
  const others = () => askedOf(stackId).filter((x) => x !== one);
  setAsked(stackId, [...askedOf(stackId), one]);
  try {
    const answer = await api.ask(stackId, q.pr, q.text, subscriptionId, q.attached.map((a) => a.ctx));
    if (askedOf(stackId).includes(one)) setAsked(stackId, others(), answer);
  } catch (e) {
    if (askedOf(stackId).includes(one)) setAsked(stackId, [...others(), { ...one, failed: (e as Error).message }]);
  }
}

/** One that failed is being asked again, or (without a key) the conversation is cleared. */
export const dropAsked = (stackId: string, key?: string) => setAsked(stackId, key ? askedOf(stackId).filter((q) => q.key !== key) : NONE);

/** The stack is out of Review: what you were writing about it goes too. */
export function forgetQuestions(stackId: string) {
  writing.delete(stackId);
  setAsked(stackId, NONE);
}
