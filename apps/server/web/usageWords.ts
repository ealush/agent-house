/** 1234567 → "1.2M": counts at a glance (Usage's table has the exact numbers). */
export function short(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}
/** An estimate in dollars; none ("—") when nothing in it has a price. */
export const usd = (n: number | null) => (n === null ? '—' : n < 0.01 && n > 0 ? '< $0.01' : `$${n.toFixed(2)}`);
