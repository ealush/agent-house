/**
 * Return in a list: the next line starts with the same marker (a number one on, a task
 * unticked). Return on an empty item ends the list. Null when the line isn't a list item.
 */
export function continueList(text: string, start: number, end: number): { text: string; caret: number } | null {
  if (start !== end) return null;
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const line = text.slice(lineStart, start);
  const m = /^(\s*)(?:([-*+]) \[[ xX]\] |([-*+]) |(\d{1,9})([.)]) |> )/.exec(line);
  if (!m) return null;
  const [marker, indent] = [m[0], m[1]];
  const rest = text.slice(start);
  if (line.trim() === marker.trim() && !rest.split('\n')[0].trim()) {
    // An empty item: the list ends here.
    return { text: text.slice(0, lineStart) + text.slice(start), caret: lineStart };
  }
  const next = m[2] ? `${indent}${m[2]} [ ] ` : m[3] ? `${indent}${m[3]} ` : m[4] ? `${indent}${Number(m[4]) + 1}${m[5]} ` : `${indent}> `;
  const insert = `\n${next}`;
  return { text: text.slice(0, start) + insert + rest, caret: start + insert.length };
}
