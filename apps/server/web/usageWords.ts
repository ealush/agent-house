/** 1234567 → "1.2M": counts at a glance (Usage's table has the exact numbers). */
export function short(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}
/** An estimate in dollars; none ("—") when nothing in it has a price. */
export const usd = (n: number | null) => (n === null ? '—' : n < 0.01 && n > 0 ? '< $0.01' : `$${n.toFixed(2)}`);

/**
 * A model's id as its maker writes its name: "claude-sonnet-5-5" is Claude Sonnet 5.5, "gpt-5.5-codex"
 * GPT-5.5 Codex. A provider's prefix and a release date go; an id of no known shape stays as it is.
 */
export function modelName(id: string): string {
  const bare = id.slice(id.lastIndexOf('/') + 1);
  const claude = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(bare);
  if (claude) return `Claude ${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`;
  const gpt = /^gpt-(\d+(?:\.\d+)?)((?:-[a-z]+)*)$/.exec(bare);
  if (gpt) return `GPT-${gpt[1]}${gpt[2].split('-').filter(Boolean).map((w) => ` ${w[0].toUpperCase()}${w.slice(1)}`).join('')}`;
  return id;
}

/** A shared Codex window keeps its familiar duration. Named windows
 * distinguish allowances even when several reset on the same day. */
export function windowName(harness: string, window: string, minutes: number | null): string {
  if (harness !== 'codex' || !minutes) return window;
  const [n, unit] = minutes % 1440 === 0 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  const span = `${n} ${unit}${n === 1 ? '' : 's'}`;
  return window === 'primary' || window === 'secondary' ? span : `${window.replace(/ (primary|secondary)$/, '')} · ${span}`;
}

export function limitWarning(used: number | null) {
  return used === null || used < 80 ? '' : used >= 100 ? 'Limit reached' : 'Near limit';
}
