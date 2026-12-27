// An agent's usage-limit notice, in its own words: which limit it is at, and when that resets. Pure.
// The same words stand on its screen and in its conversation, where the line's own time tells which
// "3pm" they mean. What can't be read for certain has no time, and so holds nothing.

export type LimitNotice = {
  /** "Session limit · resets 3pm": the same for the same notice, wherever it's read. */
  label: string;
  /** Epoch seconds; null when its time can't be read. */
  resetsAt: number | null;
};

const MONTHS = 'JanFebMarAprMayJunJulAugSepOctNovDec';

/** What clocks in `zone` (the host's own without one) read at `ms`, as if they were UTC's. */
function clockIn(ms: number, zone?: string): number {
  const read = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(ms);
  const of = (type: string) => Number(read.find((p) => p.type === type)!.value);
  return Date.UTC(of('year'), of('month') - 1, of('day'), of('hour'), of('minute'));
}

/** When clocks in `zone` read `clock` (as clockIn has it). Twice, for a change of their offset in between. */
function whenIn(clock: number, zone?: string): number {
  let at = clock;
  for (let i = 0; i < 2; i++) at += clock - clockIn(at, zone);
  return at;
}

const DAY = 86_400;
/**
 * How far off (seconds) a time without its day can be: Claude Code leaves the day out up to 24 hours ahead,
 * a session's limit runs five. One that would be further has passed: a CLI cuts the seconds off, clocks differ.
 */
const furthest = (limit: string) => (/^session/i.test(limit) ? 6 * 3600 : DAY - 300);

/**
 * When "12am", "3:40pm (Europe/Berlin)", "11:33 AM", "Oct 16, 7am" or "Oct 16th, 2026 7:00 AM" is, said
 * at `from` (epoch seconds), of `limit` ("Session limit"): the first such moment after it, or the one before
 * when that's further than such a limit runs; with a day but no year the one nearest to it, on the clock of
 * the time zone it names. Null when it can't be read, or no such zone is known.
 */
export function resetTime(when: string, from: number, limit = ''): number | null {
  const clock = when.match(/(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b/i);
  if (!clock) return null;
  const zone = when.match(/\(([^)]+)\)/)?.[1].trim();
  const h = (Number(clock[1]) % 12) + (clock[3].toLowerCase() === 'p' ? 12 : 0);
  const m = Number(clock[2] ?? 0);
  const day = when.match(/\b([A-Z][a-z]{2})\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4})\b)?/);
  const month = day ? MONTHS.indexOf(day[1]) / 3 : -1;
  try {
    const said = new Date(clockIn(from * 1000, zone));
    const on = (y: number, mo: number, d: number) => whenIn(Date.UTC(y, mo, d, h, m), zone) / 1000;
    const y = said.getUTCFullYear();
    if (day && month >= 0 && Number.isInteger(month)) {
      if (day[3]) return on(Number(day[3]), month, Number(day[2]));
      return [y - 1, y, y + 1].map((year) => on(year, month, Number(day[2]))).reduce((a, b) => (Math.abs(b - from) < Math.abs(a - from) ? b : a));
    }
    // Codex ("Usage limit") leaves the day out only for today.
    const days = /^usage/i.test(limit) ? [0] : [-1, 0, 1];
    return days.map((d) => on(y, said.getUTCMonth(), said.getUTCDate() + d)).find((at) => days.length === 1 || at > from + furthest(limit) - DAY)!;
  } catch {
    return null; // no such time zone
  }
}

/**
 * The latest notice in `text`, as Claude Code ("You've hit your session limit · resets 12am
 * (Asia/Jerusalem)") and Codex ("You've hit your usage limit. … try again at 11:33 AM.", or for another
 * day "… at Oct 16th, 2026 7:00 AM.") word it. It ends with its time and zone, whatever follows, and is the
 * same with the marks of bold and code, which a conversation holds and a screen doesn't.
 */
function worded(text: string): { kind: string; when: string } | null {
  const last = text.slice([...text.matchAll(/You['’]ve hit your/gi)].at(-1)?.index ?? 0).replace(/[*`]/g, '').replace(/\s+/g, ' ');
  const claude = last.match(/^You['’]ve hit your (\w+) limit ?· ?resets (?:((?:[A-Z][a-z]{2} \d{1,2},? (?:\d{4},? )?)?\d{1,2}(?::\d{2})? ?[ap]m)\b(?: ?(\([^)]*\)))?|([^(·]+?) ?(?:\(|·|$))/i);
  if (claude) return { kind: `${claude[1][0].toUpperCase()}${claude[1].slice(1).toLowerCase()} limit`, when: claude[3] ? `${claude[2]} ${claude[3]}` : (claude[2] ?? claude[4]) };
  const codex = last.match(/^You['’]ve hit your usage limit\b(?:(?!try again).)*try again at ((?:[A-Z][a-z]{2} \d{1,2}(?:st|nd|rd|th)?,? (?:\d{4} )?)?\d{1,2}(?::\d{2})? ?[ap]\.?m)/i);
  return codex ? { kind: 'Usage limit', when: codex[1] } : null;
}

/** The latest usage-limit notice in `text`, said at `at` (epoch seconds). Its zone is named only where it isn't the host's time. */
export function limitNotice(text: string, at: number): LimitNotice | null {
  const said = worded(text);
  if (!said) return null;
  const here = said.when.replace(/ \([^)]*\)$/, '');
  const resetsAt = resetTime(said.when, at, said.kind);
  return { label: `${said.kind} · resets ${resetsAt !== null && resetTime(here, at, said.kind) === resetsAt ? here : said.when}`, resetsAt };
}

/** The labels of every notice in what was said, printed or written: `value` is a text, or anything that holds some. */
export function noticesIn(value: unknown, at: number): string[] {
  if (typeof value !== 'string') return value && typeof value === 'object' ? Object.values(value).flatMap((v) => noticesIn(v, at)) : [];
  const each = new Set(value.split(/(?=You['’]ve hit your)/i).map((s) => s.slice(0, 400)));
  return [...new Set([...each].slice(-50).flatMap((s) => limitNotice(s, at)?.label ?? []))];
}

/** The lines of a screen a notice counts in: one further up is a while ago. */
const lowest = (tail: string[]) => tail.slice(-15).join(' ');

/** The notice on an agent's screen by its own words, to tell one from the next; '' when there's none. */
export function noticeOn(tail: string[]): string {
  const said = worded(lowest(tail));
  return said ? `${said.kind} ${said.when}` : (agyQuota(tail) ?? '');
}

/**
 * Since when the notice on the screen (`noticeOn`) stands there. It's kept through what covers it for a
 * while (a panel, a dialog) and through a restart of ah: "resets 3pm" read anew at 4pm would be
 * tomorrow's. Once a turn has run without it, the same words are a new notice.
 */
export function noticeSince(was: { text: string; at: number } | undefined, notice: string, busy: boolean, now: number): { text: string; at: number } | undefined {
  if (notice) return was?.text === notice ? was : { text: notice, at: now };
  return busy ? undefined : was;
}

/**
 * An agent's usage-limit notice at the bottom of its screen, as the CLIs word it (`worded`), or agy's
 * "Individual quota reached. … Resets in 1h8m36s." `at`: when ah first saw it (agy's countdown runs from
 * there); the notice stays on screen after the reset, so it counts only until then.
 */
export function screenLimit(tail: string[], at: number, now: number): string | null {
  const span = agyQuota(tail)?.match(/Resets in\s+((?:\d+d)?(?:\d+h)?(?:\d+m)?(?:\d+s)?)\b/i)?.[1];
  const agy = span ? clockAfter(at, span) : undefined;
  const notice = limitNotice(lowest(tail), at) ?? (agy ? { label: `Quota reached · resets ${agy}`, resetsAt: resetTime(agy, at) } : null);
  return !notice || (notice.resetsAt !== null && now >= notice.resetsAt) ? null : notice.label;
}

/**
 * agy's "⚠ Individual quota reached. … Resets in 1h8m36s. Error ID: …", as one line, while
 * it's the last thing agy printed: just above its prompt box (the last two rules). One
 * scrolled up past a later turn is over. Its Error ID makes each notice's text its own.
 */
export function agyQuota(tail: string[]): string | null {
  const rules = tail.flatMap((l, i) => (/^─{8,}$/.test(l.trim()) ? [i] : []));
  if (rules.length < 2) return null;
  const box = rules[rules.length - 2];
  const start = tail.slice(0, box).findLastIndex((l) => /\bquota reached\b/i.test(l));
  return start >= 0 && box - start <= 6 ? tail.slice(start, box).map((l) => l.trim()).join(' ') : null;
}

/** "1h8m36s" after `at` (epoch seconds), up to the next minute, as "9:24am", with its day ("Nov 25, 9:24am") when that's not within the day. */
function clockAfter(at: number, span: string): string | undefined {
  const unit = { d: 86_400, h: 3600, m: 60, s: 1 } as Record<string, number>;
  const secs = [...span.matchAll(/(\d+)([dhms])/gi)].reduce((n, m) => n + Number(m[1]) * unit[m[2].toLowerCase()], 0);
  if (!secs) return undefined;
  const t = new Date(Math.ceil((at + secs) / 60) * 60_000);
  const h = t.getHours() % 12 || 12;
  const clock = `${h}${t.getMinutes() ? `:${String(t.getMinutes()).padStart(2, '0')}` : ''}${t.getHours() < 12 ? 'am' : 'pm'}`;
  return secs >= 20 * 3600 ? `${t.toLocaleString('en-US', { month: 'short' })} ${t.getDate()}, ${clock}` : clock;
}
