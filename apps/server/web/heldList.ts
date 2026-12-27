// A list that changes while you look at it, held where it stood (heldPick.ts holds what you chose in it).
import { useRef } from 'react';
import { stand } from './heldPick.ts';

/** These items where they first stood, for as long as `question` (what was typed) is the same. */
export function useStand<T>(items: T[], keyOf: (item: T) => string, question = ''): T[] {
  const was = useRef<{ question: string; keys: string[] }>({ question, keys: [] });
  const list = stand(was.current.question === question ? was.current.keys : [], items, keyOf);
  was.current = { question, keys: list.map(keyOf) };
  return list;
}

/**
 * These choices with the chosen one (`id`) still among them, where it stood, if it went while you
 * looked: an agent whose CLI is being updated is away for a moment, and what you start mustn't
 * become another. `where`: whose choices they are; other choices are another matter.
 */
export function useKeepChosen<T extends { id: string }>(items: T[], id: string, where: string): T[] {
  const was = useRef<{ where: string; item: T; at: number } | null>(null);
  const at = items.findIndex((x) => x.id === id);
  if (at >= 0) was.current = { where, item: items[at], at };
  const kept = was.current;
  if (at >= 0 || !items.length || kept?.where !== where || kept.item.id !== id) return items;
  return [...items.slice(0, kept.at), kept.item, ...items.slice(kept.at)];
}
