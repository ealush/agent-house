import { useEffect, useRef, useState } from 'react';
import type { HostApi, ReviewState, Win } from './api.ts';
import type { Find } from './suggestions.ts';

// Composer autocomplete. "/" at the start of a message lists the agent's slash
// commands (yours and the project's included); "@" lists files in the session's
// project; "#" lists live sessions (the most recently active first) to
// insert a linkable session reference (`#<uid>`), and the reviews here (a stack or one of its
// layers) to insert a link to one (web/reviewRank.ts). Arrows move, Tab or Enter accepts,
// Escape closes. The text box keeps focus the whole time, so typing never stops.

export type Trigger = { kind: 'slash' | 'file' | 'session'; query: string; start: number; end: number };

/** What the caret is completing, if anything. */
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const slash = before.match(/^\/([\w:.-]*)$/);
  if (slash) return { kind: 'slash', query: slash[1], start: 0, end: caret };
  const at = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (at) return { kind: 'file', query: at[1], start: caret - at[1].length - 1, end: caret };
  const hash = before.match(/(?:^|\s)#([^\s#]*)$/);
  if (hash) return { kind: 'session', query: hash[1], start: caret - hash[1].length - 1, end: caret };
  return null;
}

export type Item = { value: string; label: string; detail?: string };

/**
 * Suggestions for the current trigger, as `find` has them (suggestions.ts): the message box gets that with the list that
 * draws them, not with the page. Null: neither is here yet, and nothing is suggested.
 * `dir`: files under that folder instead of the session's (a note, which has no session).
 */
export function useSuggestions(find: Find | null, client: HostApi, uid: string, trigger: Trigger | null, dir?: string, sessions?: Win[], currentSpace?: string, reviews?: { state: ReviewState | null; origin: string }): Item[] {
  const [items, setItems] = useState<Item[]>([]);
  const lastAsked = useRef(0);
  /** The # whose sessions are listed now. */
  const listed = useRef<string | null>(null);
  const live = useRef({ sessions, reviews });
  live.current = { sessions, reviews };
  const sessionTriggerTick = trigger?.kind === 'session' ? sessions : undefined;
  const reviewTriggerTick = trigger?.kind === 'session' ? reviews?.state : undefined;
  useEffect(() => {
    const again = trigger?.kind === 'session' && listed.current === trigger.query;
    listed.current = trigger?.kind === 'session' ? trigger.query : null;
    if (!trigger || !find) return setItems([]);
    let over = false;
    const end = find({ client, uid, trigger, dir, currentSpace, again, lastAsked, ...live.current }, (now) => over || setItems(now));
    return () => {
      over = true;
      end?.();
    };
  }, [find, client, uid, dir, trigger?.kind, trigger?.query, sessionTriggerTick, reviewTriggerTick, currentSpace]);
  return items;
}
