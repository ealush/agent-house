// What "/", "#" and "@" find (useSuggestions, Suggest.tsx). It comes with the list that draws it, once the page is idle
// (Composer.tsx), and is part of New session and the notes, which load later as a whole: the page's first script has none of it.
import type { HostApi, ReviewState, SlashCommand, Win } from './api.ts';
import { stand } from './heldPick.ts';
import { rankReviews } from './reviewRank.ts';
import { rankSessions } from './sessionRank.ts';
import type { Item, Trigger } from './Suggest.tsx';
import { rankCommands } from './suggestRank.ts';

const commandCache = new Map<string, Promise<SlashCommand[]>>();
/** Files the host listed for a query lately (per folder or session): shown at once when asked again. */
const fileAnswers = new Map<string, { at: number; items: Item[] }>();
const FILE_ANSWER_MS = 30_000;

/** `again`: the same "#" as before, whose sessions have changed. `lastAsked`: when this box last asked the host for files. */
type Asked = { client: HostApi; uid: string; trigger: Trigger; dir?: string; sessions?: Win[]; currentSpace?: string; reviews?: { state: ReviewState | null; origin: string }; again: boolean; lastAsked: { current: number } };
export type Find = (asked: Asked, show: (now: Item[] | ((shown: Item[]) => Item[])) => void) => void | (() => void);

/**
 * Files are fetched as you type; commands once per session; sessions rank immediately from live state. `show` is called with
 * each answer, and answers what ends this search.
 */
export const find: Find = ({ client, uid, trigger, dir, sessions, currentSpace, reviews, again, lastAsked }, show) => {
  if (trigger.kind === 'session') {
    const people = rankSessions(sessions ?? [], trigger.query, uid, currentSpace);
    const stacks = reviews ? rankReviews(reviews.state, trigger.query, reviews.origin) : [];
    // "#1355" is a layer's number far more often than a session's id.
    const now = /^\d/.test(trigger.query) ? [...stacks, ...people] : [...people, ...stacks];
    // They work and finish while you choose: each stays where it was listed.
    return show((shown) => (again ? stand(shown.map((it) => it.value), now, (it) => it.value) : now));
  }
  if (trigger.kind === 'slash') {
    const key = `${uid}\0${client.machine}`;
    // One that failed isn't kept: the next key asks again.
    if (!commandCache.has(key)) commandCache.set(key, client.commands(uid).catch(() => (commandCache.delete(key), [])));
    void commandCache.get(key)!.then((list) => show(rankCommands(list, trigger.query)));
    return;
  }
  // Files: an answer from the last half minute shows at once; else the list shown so far narrows
  // to what still matches while the host is asked. The first key of a burst asks at once, the
  // keys after it once typing pauses (90 ms).
  const key = `${client.base}\0${client.machine}\0${dir ?? uid}\0${trigger.query}`;
  const kept = fileAnswers.get(key);
  if (kept && Date.now() - kept.at < FILE_ANSWER_MS) return show(kept.items);
  const q = trigger.query.toLowerCase();
  show((shown) => shown.filter((it) => it.value.toLowerCase().includes(q)));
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
          show(items);
        })
        .catch(() => show([]));
    },
    soon ? 0 : 90,
  );
  return () => clearTimeout(t);
};
