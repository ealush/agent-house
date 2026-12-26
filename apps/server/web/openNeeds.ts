import type { Win } from './api.ts';

/** A card that goes this soon after went by your answer. */
export const ANSWERED_MS = 5000;
/** For this long after the last open card went, there may be a press on its way to it, and the next one to come keeps clear of its place. */
export const BARE_MS = 5000;

/** Where a card opened that isn't at its list's top for that: where its own line stood, or `under` a card that went. `n`: a new one each time. */
export type Place = { key: string; n: number; line?: true; under?: string; title?: string };

/** `asks`: the session that asks, if it's one: it can ask again in the same card. */
export type Asked = { key: string; title: string; asks?: Win };

/** What stood on the page last. It's the only record of what's open: a second one would differ from it for a drawing, and open a card in a gone one's place. */
export type Open = {
  /** Whose requests these are. */
  page: string;
  keys: string[];
  titles: string[];
  shown: string[];
  place: Place | null;
  /** None is open, and a line of yours to press is why. */
  closed: boolean;
  /** The last open card that went, until another opens. `yours`: by your answer. */
  went: { key: string; title: string; at: number; yours: boolean } | null;
  /** What each open card asked last: a session works for a moment between two parts of a question, and its card goes and comes back. */
  stood: ReadonlyMap<string, Win | undefined>;
  /** Your answer that has had its card go, or ask on: what goes later didn't go by it. */
  spent: number;
};

export const nothingOpen = (page: string): Open => ({ page, keys: [], titles: [], shown: [], place: null, closed: false, went: null, stood: new Map(), spent: -Infinity });

export type Now = {
  at: number;
  /** The lines you've pressed since. */
  pressed: readonly string[];
  /** The request you last sent an answer to from its card here, and when. */
  answered: { key: string; at: number };
  /** Is that the next part of a question you're answering (`yourNextPart`, askGuard.ts)? */
  yourNextPart: (was?: Win, now?: Win) => boolean;
  /** Does it stand in the place of one that a refused yes of yours was for, and take none itself (`restsUntil`, askGuard.ts)? */
  rests: (w?: Win) => boolean;
};

/**
 * Which cards are open: the ones you opened, and always at least one. An open card stays open
 * until it's answered, whatever arrives. Answered by you, here, the first of the others opens in its place. Gone
 * by itself, there may be a finger on its way to it: the next one opens where its line stands (`inPlace`, stay.ts), and
 * one over it, which would open down to where that finger lands, stays a line. One that wasn't there yet, coming with that
 * or soon after, opens under the place the gone one had, and so does what the same session asks next.
 * Drawn again with nothing new, it says the same. `lead`: the one that opens by itself. `after`: in the place of one you've just answered.
 */
export function openNext(was: Open, items: readonly Asked[], page: string, now: Now): { next: Open; lead: string | null; after: boolean } {
  const keys = items.map((n) => n.key);
  const item = (key: string) => items[keys.indexOf(key)]!;
  const before = was.page === page ? was : null;
  const kept = was.shown.filter((k) => keys.includes(k));
  const pressed = now.pressed.filter((k) => keys.includes(k) && !kept.includes(k));
  const askId = (w?: Win) => w?.askId;
  const other = (k: string) => !!askId(was.stood.get(k)) && !!askId(item(k).asks) && askId(was.stood.get(k)) !== askId(item(k).asks);
  const { answered } = now;
  const youAnswered = (all: string[]) => all.includes(answered.key) && answered.at !== was.spent && now.at - answered.at < ANSWERED_MS;
  // Its session asks something else in the same moment. Alone, the card goes under its own place; with others open, which stay where they are, it's a line.
  // Not after a yes of yours the host refused: there the new one stands in its place, says so and rests.
  const again = kept.filter((k) => other(k) && !youAnswered([k]) && !now.yourNextPart(was.stood.get(k), item(k).asks) && !now.rests(item(k).asks));
  const others = [...kept.filter((k) => !again.includes(k)), ...pressed];
  const still = others.length ? others : again.slice(0, 1);
  const gone = before?.shown.filter((k) => !keys.includes(k)) ?? [];
  const byItself = !still.length && gone.length > 0 && !youAnswered(gone);
  const next = byItself ? (was.keys.slice(was.keys.indexOf(gone[0]!) + 1).find((k) => keys.includes(k)) ?? null) : null;
  // (One that only comes now was no line there: it opens, as on an empty page.)
  const closed = !still.length && keys.some((k) => before?.keys.includes(k)) && (byItself ? !next : !gone.length && !!before?.closed);
  const lead = still.length || !keys.length || closed ? null : (next ?? keys[0]!);
  const shown = lead ? [lead] : still;
  const last = !still.length && was.keys.filter((k) => gone.includes(k)).at(-1);
  const went = last ? { key: last, title: was.titles[was.keys.indexOf(last)]!, at: now.at, yours: !byItself } : (before?.went ?? null);
  const bare = lead && went && now.at - went.at < BARE_MS && !now.yourNextPart(was.stood.get(lead), item(lead).asks) ? went : null;
  const n = (before?.place?.n ?? 0) + 1;
  const place: Place | null = next ? { key: next, n, line: true }
    : bare && !bare.yours ? { key: lead!, n, under: bare.key, title: bare.title }
    : again.length && !others.length ? { key: again[0]!, n, under: again.at(-1)!, title: item(again.at(-1)!).title }
    : before?.place && shown.includes(before.place.key) ? before.place : null;
  const spent = youAnswered([...gone, ...kept.filter(other)]) ? answered.at : was.spent;
  const stood = new Map(was.stood);
  for (const k of shown) stood.set(k, item(k).asks);
  return { next: { page, keys, titles: items.map((i) => i.title), shown, place, closed, went: shown.length ? null : went, stood, spent }, lead, after: !!bare?.yours };
}
