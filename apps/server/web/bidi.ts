// Right-to-left text (Hebrew, Arabic, Persian, Urdu, Syriac, Thaana, N'Ko …) reads as it's written.
// Each block takes its direction from its first strong letter, as HTML's dir="auto" (Unicode's P2
// and P3) and every chat app do: a Hebrew paragraph is right-aligned with its list markers and its
// quote's bar on the right, an English one under it stays left. The page's own chrome keeps its
// direction; only what people and agents wrote turns. The app does the same (TextDirection.swift).
//
// Code is left-to-right, whatever language its strings and comments are in: a fence stays LTR
// unless it's plain text (no language) that starts in an RTL script. Inline code and links are
// isolated runs inside their sentence, each in its own direction, and don't decide the sentence's:
// "`npm test` מריץ את הבדיקות" is a Hebrew sentence that starts with code.

export type Direction = 'ltr' | 'rtl';

// The blocks Unicode gives to the scripts written right to left (their letters are bidi class R or
// AL): Hebrew, Arabic (its tatweel too), Syriac, Thaana, N'Ko, Samaritan, Mandaic, their presentation
// forms, and the historic and newer ones (Old Hungarian, Old Turkic, Adlam, Hanifi Rohingya, Yezidi …).
// A letter in one is strong RTL; any other letter strong LTR. The same ranges as the app's
// TextDirection.swift.
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
const LETTER = /\p{L}/u;

/** The direction of `text`'s first strong letter; null when it has none (digits, punctuation, emoji). */
export function firstStrong(text: string): Direction | null {
  for (const ch of text) {
    if (ch === '‏' || ch === '؜') return 'rtl'; // RLM, ALM
    if (ch === '‎') return 'ltr'; // LRM
    if (LETTER.test(ch)) return RTL.test(ch) ? 'rtl' : 'ltr';
  }
  return null;
}

/** Whether `text` has a letter of a right-to-left script anywhere. */
export const hasRtl = (text: string) => RTL.test(text);

// ---------- Markdown (rehype): a direction on every block, isolates on every inline run.

export type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };
