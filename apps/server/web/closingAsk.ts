// A question a finished reply ends in, with its answers in it: "Should I merge it now?" (yes or no), "Postgres or
// Redis?". It gets buttons under it (gui/ClosingAsk.tsx) that write the answer into the message box; nothing is sent.
// Where the answers aren't plain, it stays words: a wrong button is worse than none. The app goes by the same cases,
// packages/protocol/closing-ask-cases.json. Loaded with conversations.
import { words, type MdNode } from './points.ts';

/** `question`: its words as the reply has them. `answers`: two to four, the first the one it names first. */
export type ClosingAsk = { question: string; answers: string[] };

const YES_NO = ['Yes', 'No'];
/** A question longer than this isn't one you answer at a glance. */
const LONGEST = 220;
/** An answer's length: a button, not a sentence. */
const ANSWER_WORDS = 5;
const ANSWER_MAX = 34;

/** What a question may start with before it begins. */
const OPENING = /^(?:(?:so|and|then|ok|okay|also|first|last|finally|otherwise|or)\b[,:]?\s+)+/i;
/** It asks for a yes or a no: its verb comes first, or it's an offer without one. */
const YES_FIRST = /^(?:should|shall|can|could|may|do|does|did|is|are|was|were|will|would|has|have|had|want(?: me)?|ok(?:ay)? (?:to|if|with)|ready (?:to|for)|good to|fine (?:to|if|with)|safe to|happy (?:to|with|for)|agreed?|merge|ship|proceed|go ahead|sounds? (?:good|right|ok))\b(?!['’])/i;
/** A yes could mean either: "Should I not merge it?", "Do you mind if I do?". */
const EITHER = /\bnot\b|n['’]t\b|\bmind\b/i;
/** It asks you to do something, or for what you know or have. */
const OF_YOU = /^(?:(?:can|could|will) you\b|would you (?!like|want|prefer|rather)|(?:do|did) you (?:know|remember|recall|have)\b)/i;
/** ", right?" */
const TAG = /,\s*(?:right|ok|okay|yes|correct|agreed?)\?$/i;
const WH = /^(?:which|what|who|whom|whose|where|when|why|how)\b/i;
/** It wants something told, not a yes: "Can you tell me which…", "Is there anything else?". */
const TOLD = /\b(?:tell me|let me know|say (?:which|what|how|where|when)|share|paste|send me|give me|point me|walk me|anything|something|someone|versus|vs|any (?:questions|thoughts|preferences?|other)|what|which|why|how|where|who)\b/i;
/** A second question in the same sentence: a yes would be to which? */
const TWO = /\band (?:also )?(?:should|shall|do|does|may|can|could|will|would|is|are) (?:i|we|you|it|they|this|that|the)\b/i;
/** Words that stand on both sides of "or" as two answers, though the sentence goes on after them. */
const PAIRS = [['before', 'after'], ['now', 'later'], ['on', 'off'], ['left', 'right'], ['light', 'dark'], ['above', 'below'], ['keep', 'remove'], ['keep', 'delete'], ['keep', 'drop'], ['public', 'private'], ['with', 'without']];
/** What stands before the first of two things it could do. */
const MAY_I = /^(?:should|shall|can|could|may) (?:i|we)\s+/i;
const LEAD = /^(?:(?:should|shall|can|could|may) (?:i|we)|(?:do you |would you )?(?:want|like|prefer|rather)(?: me| us)?(?: to)?|(?:would|do) you (?:like|want|prefer|rather)(?: me| us)?(?: to)?)\s+/i;
/** Not an answer: a question of its own, a clause, or what says nothing. */
const NO_ANSWER = /^(?:(?:should|shall|can|could|may|will|would|is|are|was|were|does|did|has|am)\b|(?:do|have) (?:i|you|we|they)\b|\w+n['’]t\b|(?:and|but|because|since|if|when|now that|once (?:it|the|i|you|we|they))\b|(?:to|no)$|(?:any|some|no) ?(?:thing|one)\b|(?:any |more |further )?(?:questions?|thoughts?|concerns?|comments?|feedback|objections?)$)/i;

const count = (s: string) => s.split(/\s+/).filter(Boolean).length;
/** A name keeps its letters: "a.ts", "iPhone". */
const upper = (s: string) => (/^\S*[\p{Lu}\d./_]/u.test(s) ? s : s.charAt(0).toUpperCase() + s.slice(1));

/** Answers as buttons say them; null when one is too long for that, or two are the same. */
function buttons(list: string[]): string[] | null {
  const out = list.map((s, i) => upper(s.replace(i ? MAY_I : LEAD, '').replace(/^(?:just|instead)\s+/i, '').replace(/[\s,.;:]+$/, '').trim()));
  if (out.length < 2 || out.length > 4 || out.some((s) => !s || s.length > ANSWER_MAX || count(s) > ANSWER_WORDS || /[?!,:;()—–]/.test(s) || NO_ANSWER.test(s) || TOLD.test(s))) return null;
  return new Set(out.map((s) => s.toLowerCase())).size === out.length ? out : null;
}

/** The answers one question names; null when they aren't plain. */
export function answersOf(sentence: string): string[] | null {
  const s = sentence.replace(/\s+/g, ' ').trim();
  if (s.length > LONGEST || !s.endsWith('?') || s.indexOf('?') !== s.length - 1 || TWO.test(s)) return null;
  const q = s.replace(OPENING, '').slice(0, -1).trim();
  const yes = (said: string) => (WH.test(said) || EITHER.test(said) ? null : YES_NO);
  const closed = q.match(/^(.*?)[,:]?\s*\b(?:or not|yes or no)$/i);
  if (closed) return yes(closed[1]);
  if (TAG.test(s)) return yes(q);
  const ors = q.match(/\bor\b/gi)?.length ?? 0;
  if (ors) {
    // "Which first: the tests, the docs or the app?"
    const marks = q.match(/:(?=\s)|—|\s–(?=\s)/g)?.length ?? 0;
    if (marks > 1) return null;
    const listed = marks ? q.match(/^.*?(?::(?=\s)|—|\s–(?=\s))\s*(.+)$/)![1] : (WH.test(q) ? q.match(/^[^,]*,\s*(.+)$/)?.[1] : undefined);
    if (listed && ors === 1) return buttons(listed.split(/,\s*(?:or\s+)?|\s+or\s+/i));
    if (ors > 1 || WH.test(q)) return null;
    // "Postgres or Redis?"
    const short = q.split(/,?\s+or\s+/i);
    if (short.every((x) => count(x) <= 3) && !YES_FIRST.test(q)) return buttons(short);
    // "Should it ship before or after the sale?"
    const pair = q.toLowerCase().match(/\b(\w+) or (\w+)\b/);
    if (pair && PAIRS.some(([a, b]) => (a === pair[1] && b === pair[2]) || (b === pair[1] && a === pair[2]))) return buttons([pair[1], pair[2]]);
    // "Should I merge it now, or wait for the review?" The comma says where one ends; without it the two may share a word.
    const two = q.match(/^(.+?),\s+or\s+(.+)$/i);
    return two && LEAD.test(two[1]) && !two[1].includes(',') ? buttons([two[1], two[2]]) : null;
  }
  return YES_FIRST.test(q) && !TOLD.test(q) && !OF_YOU.test(q) ? yes(q) : null;
}

/** The question a run of words ends in, and what stands before it. "I'd keep it a week. Agree?" is one question. */
function lastQuestion(text: string): string | null {
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s.endsWith('?')) return null;
  const parts = s.split(/(?<=[.!?…])\s+(?=["“'(]?[A-Z0-9#`])/);
  const last = parts.at(-1)!;
  return count(last) <= 2 && parts.length > 1 && !parts.at(-2)!.endsWith('?') ? `${parts.at(-2)} ${last}` : last;
}

const askOf = (p: MdNode | undefined): ClosingAsk | null => {
  const question = p?.type === 'paragraph' ? lastQuestion(words(p)) : null;
  if (!question) return null;
  const parts = question.split(/(?<=[.!?…])\s+/);
  const answers = answersOf(parts.length > 1 && count(parts.at(-1)!) <= 2 ? parts.at(-1)! : question);
  return answers && { question, answers };
};

/** Where a reply's questions stand: `block` of its top-level blocks, and `item` in that one when it's a list. */
export type PlacedAsk = ClosingAsk & { block: number; item?: number };

/** The questions at a reply's end that have their answers in them: its last paragraph's, or those of the numbered list it ends in. */
export function closingAsks(tree: MdNode): PlacedAsk[] {
  const blocks = tree.children ?? [];
  const block = blocks.length - 1;
  const last = blocks[block];
  if (last?.type === 'paragraph') {
    const ask = askOf(last);
    // Two questions in one paragraph: a yes would be to which?
    return ask && (words(last).match(/\?/g)?.length ?? 0) === 1 ? [{ ...ask, block }] : [];
  }
  if (last?.type !== 'list' || !last.ordered || (last.children?.length ?? 0) < 2) return [];
  const asks = last.children!.map((item, i) => {
    const ask = item.children?.length === 1 && typeof item.checked !== 'boolean' ? askOf(item.children[0]) : null;
    return ask && { ...ask, block, item: i };
  });
  return asks.every((a) => !!a) ? (asks as PlacedAsk[]) : [];
}
