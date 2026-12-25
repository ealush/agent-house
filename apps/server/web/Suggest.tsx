import { useEffect, useRef, useState } from 'react';
import type { HostApi, SlashCommand, Win } from './api.ts';
import { rankSessions } from './sessionRank.ts';
import { rankReviews } from './reviewLinks.ts';
import { stand } from './heldPick.ts';
import type { ReviewState } from './api.ts';

// Composer autocomplete. "/" at the start of a message lists the agent's slash
// commands (yours and the project's included); "@" lists files in the session's
// project; "#" lists live sessions (the most recently active first) to
// insert a linkable session reference (`#<uid>`), and the reviews here (a stack or one of its
// layers) to insert a link to one (web/reviewLinks.ts). Arrows move, Tab or Enter accepts,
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

const commandCache = new Map<string, Promise<SlashCommand[]>>();

function rankCommands(list: SlashCommand[], q: string): Item[] {
  const query = q.toLowerCase();
  return list
    .map((c) => {
      const name = c.name.toLowerCase();
      const s = !query ? 1 : name.startsWith(query) ? 3 : name.includes(query) ? 2 : c.description.toLowerCase().includes(query) ? 1 : 0;
      return { c, s };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 40)
    .map(({ c }) => ({ value: `/${c.name} `, label: `/${c.name}`, detail: [c.description, c.source === 'built-in' ? '' : c.source].filter(Boolean).join(' · ') }));
}

/**
 * Suggestions for the current trigger. Files are fetched as you type; commands once per session;
 * sessions rank immediately from live state.
 * `dir`: files under that folder instead of the session's (a note, which has no session).
 */
/** Files the host listed for a query lately (per folder or session): shown at once when asked again. */
const fileAnswers = new Map<string, { at: number; items: Item[] }>();
const FILE_ANSWER_MS = 30_000;

export function useSuggestions(client: HostApi, uid: string, trigger: Trigger | null, dir?: string, sessions?: Win[], currentSpace?: string, reviews?: { state: ReviewState | null; origin: string }): Item[] {
  const [items, setItems] = useState<Item[]>([]);
  const seq = useRef(0);
  const lastAsked = useRef(0);
  /** The # whose sessions are listed now. */
  const listed = useRef<string | null>(null);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const reviewsRef = useRef(reviews);
  reviewsRef.current = reviews;
  const sessionTriggerTick = trigger?.kind === 'session' ? sessions : undefined;
  const reviewTriggerTick = trigger?.kind === 'session' ? reviews?.state : undefined;
  useEffect(() => {
    const mine = ++seq.current;
    const again = trigger?.kind === 'session' && listed.current === trigger.query;
    listed.current = trigger?.kind === 'session' ? trigger.query : null;
    if (!trigger) return setItems([]);
    if (trigger.kind === 'session') {
      const people = rankSessions(sessionsRef.current ?? [], trigger.query, uid, currentSpace);
      const r = reviewsRef.current;
      const stacks = r ? rankReviews(r.state, trigger.query, r.origin) : [];
      // "#1355" is a layer's number far more often than a session's id.
      const now = /^\d/.test(trigger.query) ? [...stacks, ...people] : [...people, ...stacks];
      // They work and finish while you choose: each stays where it was listed.
      setItems((shown) => (again ? stand(shown.map((it) => it.value), now, (it) => it.value) : now));
      return;
    }
    if (trigger.kind === 'slash') {
      const key = `${uid}\0${client.machine}`;
      if (!commandCache.has(key)) commandCache.set(key, client.commands(uid).catch(() => []));
      void commandCache.get(key)!.then((list) => mine === seq.current && setItems(rankCommands(list, trigger.query)));
      return;
    }
    // Files: an answer from the last half minute shows at once; else the list shown so far narrows
    // to what still matches while the host is asked. The first key of a burst asks at once, the
    // keys after it once typing pauses (90 ms).
    const key = `${client.base}\0${client.machine}\0${dir ?? uid}\0${trigger.query}`;
    const kept = fileAnswers.get(key);
    if (kept && Date.now() - kept.at < FILE_ANSWER_MS) return setItems(kept.items);
    const q = trigger.query.toLowerCase();
    setItems((shown) => shown.filter((it) => it.value.toLowerCase().includes(q)));
    const now = Date.now();
    const soon = now - lastAsked.current > 150;
    lastAsked.current = now;
    const t = setTimeout(
      () => {
        (dir === undefined ? client.files(uid, trigger.query) : client.fs.complete(dir, trigger.query))
          .then((files) => {
            const items = files.map((f) => ({ value: `@${f} `, label: f.slice(f.lastIndexOf('/') + 1), detail: f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '' }));
            fileAnswers.set(key, { at: Date.now(), items });
            if (fileAnswers.size > 100) fileAnswers.delete(fileAnswers.keys().next().value!);
            if (mine === seq.current) setItems(items);
          })
          .catch(() => mine === seq.current && setItems([]));
      },
      soon ? 0 : 90,
    );
    return () => clearTimeout(t);
  }, [client, uid, dir, trigger?.kind, trigger?.query, sessionTriggerTick, reviewTriggerTick, currentSpace]);
  return items;
}

/** The completion's choices. `id` and `optionId` come from useCompletionPicker (composerCore.tsx): the text box points at them. */
export function SuggestList({ items, index, onPick, kind, id, optionId }: { items: Item[]; index: number; onPick: (i: number) => void; kind: Trigger['kind']; id?: string; optionId?: (i: number) => string }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  if (!items.length) return null;
  return (
    <ul ref={list} id={id} className="suggest" role="listbox" aria-label={kind === 'slash' ? 'Commands' : kind === 'session' ? 'Sessions and reviews' : 'Files'}>
      {items.map((it, i) => (
        <li
          key={it.value}
          id={optionId?.(i)}
          role="option"
          aria-selected={i === index}
          className={i === index ? 'on' : ''}
          // Keep focus in the text box: a mousedown would steal it before the click.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(i)}
        >
          <span className={`suggest-label ${kind === 'slash' ? 'mono' : ''}`}>{it.label}</span>
          {it.detail && <span className="suggest-detail">{it.detail}</span>}
          {i === index && (
            <span className="suggest-enter" aria-hidden>
              ↵
            </span>
          )}
        </li>
      ))}
      <li className="suggest-hint" aria-hidden>
        ↑↓ move · Tab or Enter accept · Esc close
      </li>
    </ul>
  );
}
