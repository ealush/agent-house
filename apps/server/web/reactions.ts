import { snippet, type Snippet } from './snippets.ts';

// Reactions to a reply (VIEW-5), as the app's Reaction: a few common answers to one block of what
// the agent said, sent at once. The block goes quoted, the reaction under it in words the agent
// reads as an answer, so it knows what you mean and what about:
//
//   > the paragraph you reacted to
//
//   👍 Agree

export type Reaction = { emoji: string; label: string };

/** The reactions, in the order they're offered. The app offers the same, in the same order. */
export const REACTIONS: readonly Reaction[] = [
  { emoji: '👍', label: 'Agree' },
  { emoji: '👎', label: 'Disagree' },
  { emoji: '❓', label: 'Explain' },
  { emoji: '✅', label: 'Do it' },
  { emoji: '🚢', label: 'Ship it' },
];

/** What a reaction says under its quote. */
export const reactionWords = (r: Reaction) => `${r.emoji} ${r.label}`;

/** A reaction to a block, as the box would send it: the block as a quote, then the reaction. */
export const reactionMessage = (quote: string, r: Reaction): { snippets: Snippet[]; words: string } => ({
  snippets: [snippet('quote', quote.trim())],
  words: reactionWords(r),
});

/** Asks the session's box to send a reaction to a block (Composer's `ah:react`). */
export const react = (uid: string, quote: string, reaction: Reaction) =>
  window.dispatchEvent(new CustomEvent('ah:react', { detail: { uid, quote, reaction } }));
