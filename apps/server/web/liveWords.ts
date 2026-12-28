// Words as You Speak, as the app's (DictationModel.swift's place/follow/replacing): each batch the
// host hears goes into the box as soon as it's heard, the first at the caret and the rest after it;
// what went in moves with text that changes before it; once you're done the tidied words take its
// place, unless you edited it, which makes it yours. Offsets are UTF-16, as JavaScript's and the
// app's are. Pure, so the rules are tested as the app's.

export type Box = { text: string; caret: number };

/** `snippet` in at the caret, a space before it unless the text there ends in one or a newline. */
export function insertAt(box: Box, snippet: string): Box & { at: number } {
  const at = Math.min(Math.max(0, box.caret), box.text.length);
  const head = box.text.slice(0, at);
  const spacer = !head || head.endsWith(' ') || head.endsWith('\n') ? '' : ' ';
  return { text: head + spacer + snippet + box.text.slice(at), caret: at + spacer.length + snippet.length, at: at + spacer.length };
}

/** Whether `inserted` is still at `offset` in `draft`. */
export const located = (inserted: string, offset: number | null, draft: string) =>
  !!inserted && offset !== null && offset >= 0 && offset + inserted.length <= draft.length && draft.slice(offset, offset + inserted.length) === inserted;

/** `draft` with `inserted` (where `located` finds it) replaced, and the caret just after; null when it can't be found for sure. */
export function replacing(inserted: string, offset: number | null, draft: string, replacement: string): Box | null {
  if (!located(inserted, offset, draft)) return null;
  return { text: draft.slice(0, offset!) + replacement + draft.slice(offset! + inserted.length), caret: offset! + replacement.length };
}

/**
 * Where `before` became `after`: the stretch of `before` that may have changed, its start and end,
 * and how much longer it got; null for no change. Two snapshots can't say which of two same words
 * was edited, so the stretch covers every place the change could have been.
 */
export function change(before: string, after: string): { start: number; oldEnd: number; delta: number } | null {
  if (before === after) return null;
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  let lateTail = 0;
  while (lateTail < shorter && before[before.length - 1 - lateTail] === after[after.length - 1 - lateTail]) lateTail++;
  let lateHead = 0;
  while (lateHead < shorter - lateTail && before[lateHead] === after[lateHead]) lateHead++;
  return { start: Math.min(head, lateHead), oldEnd: Math.max(before.length - tail, before.length - lateTail), delta: after.length - before.length };
}

/** What went into the box as you spoke: where it is, and whether you've made it yours. */
export class LiveSpan {
  placed = '';
  at: number | null = null;
  edited = false;
  /** The space put before it, when the text there didn't end in one: dictation's too. */
  private spacer = 0;

  /** `text` that stands at `at` already. */
  static standing(text: string, at: number): LiveSpan {
    return Object.assign(new LiveSpan(), { placed: text, at });
  }

  /** A heard batch in: after the ones before it, or (the first, or after an edit) at the caret. */
  place(box: Box, text: string): Box {
    const after = this.placed ? replacing(this.placed, this.at, box.text, `${this.placed} ${text}`) : null;
    if (after) {
      this.placed += ` ${text}`;
      return after;
    }
    // The first; or what went in before was edited, which makes it yours: this goes in at the caret.
    if (this.placed) this.edited = true;
    const put = insertAt(box, text);
    this.spacer = put.at - Math.min(Math.max(0, box.caret), box.text.length);
    this.at = put.at;
    this.placed = text;
    return { text: put.text, caret: put.caret };
  }

  /** A change to the box that wasn't ours: the span moves with text changed before it; touched, it's yours. */
  follow(before: string, after: string) {
    if (!this.placed || this.at === null) return;
    const c = change(before, after);
    if (!c) return;
    if (c.oldEnd <= this.at) this.at += c.delta;
    else if (c.start < this.at + this.placed.length) {
      this.at = null;
      this.edited = true;
    }
  }

  /** Once you're done: the box with `text` in place of what went in (nothing, and its space with it, for ''), or null when it's yours now (edited, or nowhere to be found). */
  finish(box: Box, text: string): Box | null {
    if (!this.placed) return text ? insertAt(box, text) : box;
    if (this.edited) return null;
    const after = replacing(this.placed, this.at, box.text, text);
    if (!after || text || !this.spacer || box.text.slice(this.at! - this.spacer, this.at!) !== ' ') return after;
    return { text: after.text.slice(0, this.at! - this.spacer) + after.text.slice(this.at!), caret: this.at! - this.spacer };
  }
}
