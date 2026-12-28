// What a job is in words (web/JobsView.tsx): when it runs, when it runs next, and what it starts.
// A schedule reads as you'd say it ("Mondays at 10:00"), never as cron; its zone is named only
// when it isn't this device's.
import type { Job, JobTrigger } from './api.ts';

type Opts = { tz?: string; locale?: string; now?: number };

const DAYS = [0, 1, 2, 3, 4, 5, 6];
const NAMES: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A time as this device writes one: "9:00 AM", or "09:00" on a 24-hour clock. */
const clock = (d: Date, locale?: string, timeZone?: string) => {
  const day24 = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle === 'h23';
  return new Intl.DateTimeFormat(locale, { hour: day24 ? '2-digit' : 'numeric', minute: '2-digit', timeZone }).format(d);
};
const timeOfDay = (hour: number, minute: number, locale?: string) => clock(new Date(Date.UTC(2026, 0, 1, hour, minute)), locale, 'UTC');

/** 4 January 2026 was a Sunday. */
const weekday = (d: number, style: 'long' | 'short', locale?: string) => new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 4 + d)));

/** The weekdays a cron field names ("1-5", "mon,wed", "0,6", 7 for Sunday), or null for one this can't say. */
function weekdays(field: string): number[] | null {
  const one = (s: string) => {
    const n = NAMES[s.toLowerCase()] ?? (/^[0-7]$/.test(s) ? Number(s) : NaN);
    return Number.isNaN(n) ? null : n;
  };
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const [a, b, more] = part.split('-');
    const from = one(a);
    const to = b === undefined ? from : one(b);
    if (from === null || to === null || more !== undefined || to < from) return null;
    for (let d = from; d <= to; d++) out.add(d % 7);
  }
  return DAYS.filter((d) => out.has(d));
}

const list = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const every = (n: number, unit: string) => (n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`);
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

/** A cron schedule as you'd say it; null for one too particular to say in a line. */
export function cronWords(expr: string, locale?: string): string | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, month, dow] = f;
  if (month !== '*') return null;
  const number = (s: string, max: number) => (/^\d{1,2}$/.test(s) && Number(s) <= max ? Number(s) : null);
  // Only a step that divides its hour or day evenly is "every N": */45 runs at :00 and :45.
  const step = (s: string, of: number) => {
    const n = s === '*' ? 1 : Number(/^\*\/(\d{1,2})$/.exec(s)?.[1] ?? 0);
    return n > 0 && of % n === 0 ? n : null;
  };
  const anyDay = dom === '*' && dow === '*';
  const m = number(min, 59);
  if (m === null) {
    const n = step(min, 60);
    return n && hour === '*' && anyDay ? every(n, 'minute') : null;
  }
  const h = number(hour, 23);
  if (h === null) {
    const n = step(hour, 24);
    return n && anyDay ? `${every(n, 'hour')}${m ? ` at :${String(m).padStart(2, '0')}` : ''}` : null;
  }
  const at = ` at ${timeOfDay(h, m, locale)}`;
  if (anyDay) return `Every day${at}`;
  if (dow === '*') {
    const d = number(dom, 31);
    return d ? `Monthly on the ${ordinal(d)}${at}` : null;
  }
  if (dom !== '*') return null;
  const days = weekdays(dow);
  if (!days?.length) return null;
  if (days.length === 7) return `Every day${at}`;
  if (days.join() === '1,2,3,4,5') return `Weekdays${at}`;
  if (days.join() === '0,6') return `Weekends${at}`;
  if (days.length === 1) return `Every ${weekday(days[0], 'long', locale)}${at}`;
  return `${list(days.map((d) => weekday(d, 'short', locale)))}${at}`;
}

/** The day of a moment, as near as it is: "today", "tomorrow", "Mon", "Jan 4". */
export function dayWords(at: number, { locale, now = Date.now() }: Opts = {}): string {
  const d = new Date(at * 1000);
  const start = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  const days = Math.round((start(d) - start(new Date(now))) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days > 1 && days < 7) return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(d);
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) }).format(d);
}

/** A moment, as near as it is: "today at 14:00", "tomorrow at 02:30", "Mon at 10:00", "Jan 4 at 10:00". */
export const whenWords = (at: number, o: Opts = {}) => `${dayWords(at, o)} at ${clock(new Date(at * 1000), o.locale)}`;

/** A trigger as you'd say it. */
export function triggerWords(t: JobTrigger, jobs: Array<Pick<Job, 'id' | 'name'>>, { tz = here(), locale, now }: Opts = {}): string {
  switch (t.kind) {
    case 'at':
      return `Once, ${whenWords(t.at, { locale, now })}`;
    case 'every': {
      const s = t.seconds;
      return s % 86400 === 0 ? every(s / 86400, 'day') : s % 3600 === 0 ? every(s / 3600, 'hour') : s % 60 === 0 ? every(s / 60, 'minute') : every(s, 'second');
    }
    case 'cron':
      return `${cronWords(t.expr, locale) ?? 'On a custom schedule'}${t.tz === tz ? '' : ` (${t.tz.split('/').at(-1)!.replaceAll('_', ' ')} time)`}`;
    case 'after': {
      const name = jobs.find((j) => j.id === t.job)?.name ?? t.job;
      return t.on === 'any' ? `After ${name}` : `After ${name} ${t.on === 'success' ? 'succeeds' : 'fails'}`;
    }
    case 'session': {
      const who = t.uid === '*' ? 'any session' : 'its session';
      const what = t.on === 'waiting' ? 'needs you' : t.on === 'stalled' ? 'stalls' : t.on === 'idle' ? 'finishes a turn' : 'ends';
      return `${t.repeat ? 'Whenever' : 'When'} ${who} ${what}`;
    }
    case 'overlap':
      return `${t.repeat ? 'Whenever' : 'When'} checkouts overlap${t.repo ? ` in ${t.repo}` : ''}`;
    default:
      return 'When you run it';
  }
}

export const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

/**
 * When a job runs next, beside its schedule: only what the schedule doesn't already say. "Every
 * day at 02:30" leaves the day ("Tomorrow"); a moment that is the whole schedule leaves nothing.
 */
export function nextWords(j: Pick<Job, 'trigger' | 'nextRunAt'>, o: Opts = {}): string | null {
  if (!j.nextRunAt || j.trigger.kind === 'at') return null;
  const said = triggerWords(j.trigger, [], o).endsWith(` at ${clock(new Date(j.nextRunAt * 1000), o.locale)}`);
  return capital(said ? dayWords(j.nextRunAt, o) : whenWords(j.nextRunAt, o));
}

const OVER = new Set(['done', 'cancelled']);
export const isOver = (j: Pick<Job, 'state'>) => OVER.has(j.state);

/** The jobs to come, the soonest first and those with no time after them; then what's over, the latest first. */
export function jobGroups(jobs: Job[]): { live: Job[]; over: Job[] } {
  return {
    live: jobs.filter((j) => !isOver(j)).sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.name.localeCompare(b.name)),
    over: jobs.filter(isOver).sort((a, b) => b.updatedAt - a.updatedAt),
  };
}
