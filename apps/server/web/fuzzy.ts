// Subsequence match, scoring contiguous runs and word starts higher.
export function score(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let s = 0;
  let ti = 0;
  let run = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return 0;
    run = found === ti ? run + 1 : 1;
    s += run + (found === 0 || /[\s/·:_-]/.test(t[found - 1]) ? 3 : 0);
    ti = found + 1;
  }
  return s;
}

/**
 * How plainly something answers what was typed, before `score` weighs its letters: 2 with every word
 * in its name, 1 with them anywhere in `all` (its project, folder, branch …), 0 with the letters alone.
 * The app's CommandMatcher.closeness.
 */
export function closeness(query: string, name: string, all: string): 0 | 1 | 2 {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const holds = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  return holds(name) ? 2 : holds(all) ? 1 : 0;
}

/** Both, as the lists that find sessions sort: by `near`, then by `s`. */
export const rate = (query: string, name: string, all: string) => ({ near: closeness(query, name, all), s: score(query, all) });
