import { useMemo, useSyncExternalStore } from 'react';
import type { State, Win } from './api.ts';

// An answer you gave in the Inbox counts here as soon as the host took it. The host learns that a request is over by
// reading its agent's screen, and until it does it goes on saying "waiting": the card stood there answered, and once
// it went, no longer by your press, its place stayed empty (stay.ts). The app's rule too (AnswersHere.swift).

/** Still the same request this long after: the answer did nothing, and it shows again, to be answered again. */
export const PATIENCE_MS = 10_000;

/** The request an answer was for: the host's name for it, and which part of it. */
type Given = { id: string; part?: number; taken: boolean };
const given = new Map<string, Given>();
let version = 0;
const told = new Set<() => void>();
const listen = (f: () => void) => (told.add(f), () => void told.delete(f));
const tell = () => (version++, told.forEach((f) => f()));

const isFor = (g: Given, w: Win): boolean => w.status === 'waiting' && w.askId === g.id && w.ask?.dialog?.answered === g.part;
/** Taken, and the host still shows it. */
export const answeredHere = (key: string): boolean => !!given.get(key)?.taken;

/** You've sent an answer to what this session asks. Tell what comes back whether the host took it. (An older host doesn't say which request it is: that one goes when the host says so.) */
export function answerGiven(w: Win): (took: boolean) => void {
  if (!w.askId) return () => {};
  const mine: Given = { id: w.askId, part: w.ask?.dialog?.answered, taken: false };
  given.set(w.key, mine);
  const over = () => given.get(w.key) === mine && (given.delete(w.key), tell());
  return (took) => {
    // Gone from the list meanwhile, or asking something else: there's nothing to add.
    if (given.get(w.key) !== mine) return;
    if (!took) return void over();
    mine.taken = true;
    tell();
    setTimeout(over, PATIENCE_MS);
  };
}

/** The list with those answers in it: such a session is at work, until the host says where it went. */
export function withAnswers<S extends Pick<State, 'windows'>>(state: S, over: (w: Win) => boolean): S {
  if (!state.windows.some(over)) return state;
  return { ...state, windows: state.windows.map((w) => (over(w) ? { ...w, status: 'busy' as const, ask: null, askId: null, answerable: false, denies: undefined } : w)) };
}

/** For whatever lists or counts what needs you. */
export function useAnswersHere(state: State | null): State | null {
  const now = useSyncExternalStore(listen, () => version);
  return useMemo(() => {
    if (!state || !given.size) return state;
    // Done with once its session shows anything but the request it was for: asked again after that, in the same words or not, it's a new one.
    for (const w of state.windows) if (given.has(w.key) && !isFor(given.get(w.key)!, w)) given.delete(w.key);
    return withAnswers(state, (w) => answeredHere(w.key));
  }, [state, now]);
}
