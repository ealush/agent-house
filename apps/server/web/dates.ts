// Dates and times as the app shows them, each from one formatter made once. Building an
// Intl formatter is the costly part (toLocaleTimeString with options builds one per
// call): a conversation's timestamps cost ~18 ms of an open at 4x CPU that way.

const memo = <T>(make: () => T) => {
  let v: T | undefined;
  return () => (v ??= make());
};

/** An hour as its clock writes it: 9 with AM or PM after it, 09 on a 24-hour one. */
const hourOf = (locale?: string) => (new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle === 'h23' ? '2-digit' : 'numeric');
/** A formatter for a time, with what else it says ("Fri", "Nov 10"). Write times with this, so they agree. */
export const timeFmt = (more: Intl.DateTimeFormatOptions = {}, locale?: string) => new Intl.DateTimeFormat(locale, { ...more, hour: hourOf(locale), minute: '2-digit' });
const clockFmt = memo(() => timeFmt());
const dayFmt = memo(() => new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }));
const dayYearFmt = memo(() => new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', year: 'numeric' }));
const stampFmt = memo(() => timeFmt({ month: 'short', day: 'numeric' }));

/** "14:05" (or "2:05 PM"). */
export const clock = (d: Date | number) => clockFmt().format(d);
/** "Nov 10". */
export const day = (d: Date | number) => dayFmt().format(d);
/** "Nov 10, 2026". */
export const dayYear = (d: Date | number) => dayYearFmt().format(d);
/** "Nov 10, 14:05". */
export const stamp = (d: Date | number) => stampFmt().format(d);
