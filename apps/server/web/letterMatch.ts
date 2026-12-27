/** Subsequence score. Contiguous runs and word starts count more. Zero when a character is missing. */
export function fuzzy(query: string, text: string): number {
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
    s += run + (found === 0 || /[\s/+·:_-]/.test(t[found - 1] ?? '') ? 3 : 0);
    ti = found + 1;
  }
  return s;
}
