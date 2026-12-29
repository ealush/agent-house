// Apart from screenText.ts: only the setup's view reads it, so the first load goes without.
/**
 * Prose alone (GateView.tsx), never what an answer approves: two rows of a command are one only where the host says so (`detail`).
 * Join the lines the TUI broke only because the window was narrow. A line is a
 * wrapped one when it runs to (nearly) the block's full width and the next line
 * carries on in lowercase; anything shorter, or followed by a capital, a digit,
 * a symbol or indentation, is a line the agent meant. A break inside a token
 * longer than the window (a path) joins without a space.
 */
export function unwrap(lines: string[]): string[] {
  const width = Math.max(0, ...lines.map((l) => l.trimEnd().length));
  if (width < 40) return lines.map((l) => l.trim());
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const prev = lines[i - 1];
    const carries = i > 0 && prev.trimEnd().length >= width - 12 && /^\s?[a-z]/.test(lines[i]) && out.length > 0;
    if (!carries) {
      out.push(line);
      continue;
    }
    const last = out[out.length - 1];
    const token = last.slice(last.lastIndexOf(' ') + 1);
    out[out.length - 1] = last + (!last.includes(' ') || token.length > 24 ? '' : ' ') + line;
  }
  return out;
}
