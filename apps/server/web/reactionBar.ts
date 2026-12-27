import type { Reaction } from './reactions.ts';

/** The reactions, in the order they're offered. The app offers the same, in the same order. */
export const REACTIONS: readonly Reaction[] = [
  { emoji: '👍', label: 'Agree' },
  { emoji: '👎', label: 'Disagree' },
  { emoji: '❓', label: 'Explain' },
  { emoji: '✅', label: 'Do it' },
  { emoji: '🚢', label: 'Ship it' },
];

/** Asks the session's box to send a reaction to a block (Composer's `ah:react`). */
export const react = (uid: string, quote: string, reaction: Reaction) =>
  window.dispatchEvent(new CustomEvent('ah:react', { detail: { uid, quote, reaction } }));
