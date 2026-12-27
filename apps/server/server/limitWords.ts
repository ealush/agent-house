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
/** A time as the CLIs write it: "3pm", "11:33 AM", "Oct 16, 7am", "Jan 3, 2027, 3pm", "Oct 16th, 2026 7:00 AM", with or without its zone behind it. */
const TIME = String.raw`(?:[A-Z][a-z]{2} \d{1,2}(?:st|nd|rd|th)?,? (?:\d{4},? )?)?\d{1,2}(?::\d{2})? ?[ap]\.?m\b(?: ?\([^)]*\))?`;

type Wording = {
  /** Its notice, from its first word up to its time: `limit` (which one, when it says) and `when`. */
  says: RegExp;
  /** How such a line begins on its screen, where nothing it says, prints or quotes begins so. */
  own?: RegExp;
  /** How far off (seconds) a time without its day can be, or that it's always today's. A day less three minutes, when it isn't said. */
  dayless?: (limit: string) => number | 'today';
  /** The seconds it cuts off the time it names, where nothing else tells when it's really over: that minute counts to its end. */
  cuts?: number;
  /** What `says` reads, as the CLI words it: {time} is one of its times. */
  like: Record<string, string>;
};

/**
 * How each agent words its usage limit, from its own CLI. Which agent it is comes from the session, never from a word in
 * the notice. An agent that isn't here passes its provider's words on: any of these.
 */
export const WORDINGS: Record<string, Wording> = {
  // Built by 2.1.20's source from these pieces, which 2.1.358 holds too. It leaves the day out up to 24 hours ahead.
  // Fast mode has a limit of its own, which doesn't stop the agent.
  claude: {
    says: new RegExp(`^You['’](?:ve hit your (?!fast )(?:(?<limit>[^·.]{1,40}?) )?limit|re out of extra usage) ?· ?resets (?<when>${TIME})`, 'i'),
    dayless: (limit) => (/^session/i.test(limit) ? 6 * 3600 : DAY - 180), // a session's runs five hours
    like: {
      "You've hit your session limit · resets {time}": 'Session limit',
      "You've hit your weekly limit · resets {time}": 'Weekly limit',
      "You've hit your Opus limit · resets {time}": 'Opus limit',
      "You've hit your Sonnet limit · resets {time}": 'Sonnet limit',
      "You've hit your org's monthly usage limit · resets {time}": "Org's monthly usage limit",
      "You've hit your usage limit · resets {time}": 'Usage limit',
      "You've hit your limit · resets {time}": 'Usage limit',
      "You're out of extra usage · resets {time}": 'Usage limit',
    },
  },
  // 0.180.0 (protocol/src/error.rs, UsageLimitReachedError). It leaves the day out for today only, and keeps its errors out
  // of its conversation (rollout/src/policy.rs): its screen is all there is, where it begins them so (new_error_event).
  codex: {
    says: new RegExp(`^You['’]ve hit your usage limit\\b(?:(?!try again).)*try again at (?<when>${TIME})`, 'i'),
    own: /^■ (?=You['’]ve hit your)/,
    dayless: () => 'today',
    cuts: 60,
    like: {
      'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at {time}.': 'Usage limit',
      'You’ve hit your usage limit. To get more access now, send a request to your admin or try again at {time}.': 'Usage limit',
      'You’ve hit your usage limit for GPT-6 Spark. Switch to another model now, or try again at {time}.': 'Usage limit',
      'You’ve hit your usage limit. Try again at {time}.': 'Usage limit',
    },
  },
};

/** Where a notice may begin. */
const BEGINS = /(?=You['’](?:ve hit your (?!fast )|re out of extra usage))/gi;
/** Without the marks of bold and code, which a conversation holds and a screen doesn't, on one line. */
const plain = (text: string) => text.replace(/[*`]/g, '').replace(/\s+/g, ' ');

/**
 * When "12am", "3:40pm (Europe/Berlin)", "11:33 AM", "Oct 16, 7am" or "Oct 16th, 2026 7:00 AM" is, said
 * at `from` (epoch seconds): the first such moment after it, or the one before when that's further off than
 * `dayless`; with a day but no year the one nearest to it, on the clock of the time zone it names. Null when it
 * can't be read, or no such zone is known.
 */
export function resetTime(when: string, from: number, dayless: number | 'today' = DAY - 180): number | null {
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
    const day0 = (d: number) => on(y, said.getUTCMonth(), said.getUTCDate() + d);
    return dayless === 'today' ? day0(0) : [-1, 0, 1].map(day0).find((at) => at > from + dayless - DAY)!;
  } catch {
    return null; // no such time zone
  }
}

type Said = { limit: string; when: string } & Pick<Wording, 'cuts'> & { dayless?: number | 'today' };

/** The notice `text` begins with, in its agent's words. It ends with its time, whatever follows. */
function worded(agent: string, text: string): Said | null {
  const own = WORDINGS[agent];
  for (const w of own ? [own] : Object.values(WORDINGS)) {
    const m = plain(text).match(w.says)?.groups;
    if (!m) continue;
    const limit = m.limit ? `${m.limit[0].toUpperCase()}${m.limit.slice(1)} limit` : 'Usage limit';
    return { limit, when: m.when, cuts: own?.cuts, dayless: own?.dayless?.(limit) };
  }
  return null;
}

/** The latest notice in a text. */
const latest = (agent: string, text: string) => worded(agent, text.split(BEGINS).at(-1)!);

/** Its zone is named only where it isn't the host's time. */
function read(said: Said, at: number): LimitNotice {
  const here = said.when.replace(/ ?\([^)]*\)$/, '');
  const resetsAt = resetTime(said.when, at, said.dayless);
  return { label: `${said.limit} · resets ${resetsAt !== null && resetTime(here, at, said.dayless) === resetsAt ? here : said.when}`, resetsAt: resetsAt === null ? null : resetsAt + (said.cuts ?? 0) };
}

/** The latest usage-limit notice in `text`, said at `at` (epoch seconds) by or in the words of `agent`. */
export function limitNotice(agent: string, text: string, at: number): LimitNotice | null {
  const said = latest(agent, text);
  return said && read(said, at);
}

/** What refused an agent, by its own error: its notice, or in words not known here a limit, usage or credits and when they're back. */
export function refusalNotice(agent: string, text: string, at: number): LimitNotice | null {
  const when = /\b(?:limit|usage|credits?\b)/i.test(text) ? plain(text).match(new RegExp(`\\b(?:resets?|again|available)(?: at| on)? (${TIME})`, 'i'))?.[1] : undefined;
  return limitNotice(agent, text, at) ?? (when ? read({ limit: 'Usage limit', when }, at) : null);
}

/** The labels of every notice in what was said, printed or written: `value` is a text, or anything that holds some. */
export function noticesIn(agent: string, value: unknown, at: number): string[] {
  if (typeof value !== 'string') return value && typeof value === 'object' ? Object.values(value).flatMap((v) => noticesIn(agent, v, at)) : [];
  const each = new Set(value.split(BEGINS).map((s) => s.slice(0, 400)));
  return [...new Set([...each].slice(-50).flatMap((s) => limitNotice(agent, s, at)?.label ?? []))];
}

/** The notice on an agent's screen: in the lines at its bottom (one further up is a while ago), and its own where it can be told from a quote. */
function shown(agent: string, tail: string[]): Said | null {
  const low = tail.slice(-15);
  const own = WORDINGS[agent]?.own;
  if (!own) return latest(agent, low.join(' '));
  const at = low.findLastIndex((l) => own.test(l));
  return at < 0 ? null : worded(agent, low.slice(at).join(' ').replace(own, ''));
}

/** The notice on an agent's screen by its own words, to tell one from the next; '' when there's none. */
export function noticeOn(agent: string, tail: string[]): string {
  const said = shown(agent, tail);
  return said ? `${said.limit} ${said.when}` : agent === 'gemini' ? (agyQuota(tail) ?? '') : '';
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
 * An agent's usage-limit notice at the bottom of its screen, in its words (WORDINGS), or agy's
 * "Individual quota reached. … Resets in 1h8m36s." `at`: when ah first saw it (agy's countdown runs from
 * there); the notice stays on screen after the reset, so it counts only until then.
 */
export function screenLimit(agent: string, tail: string[], at: number, now: number): LimitNotice | null {
  const span = agent === 'gemini' && agyQuota(tail)?.match(/Resets in\s+((?:\d+d)?(?:\d+h)?(?:\d+m)?(?:\d+s)?)\b/i)?.[1];
  const agy = span ? clockAfter(at, span) : undefined;
  const said = shown(agent, tail);
  const notice = said ? read(said, at) : agy ? { label: `Quota reached · resets ${agy}`, resetsAt: resetTime(agy, at) } : null;
  return !notice || (notice.resetsAt !== null && now >= notice.resetsAt) ? null : notice;
}

/** What an agent's screen says of a limit at this look. `seen`: its notice and since when it stands there, to be kept for the next. */
export function limitSeen(agent: string, tail: string[], was: { text: string; at: number } | undefined, busy: boolean, now: number): { seen: { text: string; at: number } | undefined; notice: LimitNotice | null } {
  const seen = noticeSince(was, noticeOn(agent, tail), busy, now);
  return { seen, notice: screenLimit(agent, tail, seen?.at ?? now, now) };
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
