import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BriefingChanges, BriefingDay } from '../server/briefing.ts';
import { request, type HostApi, type State } from './api.ts';
import { PageHead } from './PageTitle.tsx';
import { ListRow } from './ListRow.tsx';
import { SessionMark } from './SessionMark.tsx';
import { needsYou } from './status.ts';
import { errorText } from './errors.ts';
import './briefing.css';

// Calendar arithmetic, rather than subtracting 86400: a local day can span DST.
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const before = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
const after = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
const time = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const visible = (d: BriefingDay) => d.sessions
  .map((s) => ({ ...s, turns: s.turns.filter((t) => t.promptExcerpt.trim()) }))
  .filter((s) => s.turns.length > 0);
const ids = (d: BriefingDay) => new Set(visible(d).flatMap((s) => s.turns.map((t) => t.id)));
const changesText = (c: BriefingChanges) => {
  const diff = [c.insertions && `+${c.insertions}`, c.deletions && `−${c.deletions}`].filter(Boolean).join(' ');
  return `${c.files} ${c.files === 1 ? 'file' : 'files'}${diff ? ` ${diff}` : ''}`;
};

const REQUEST_TIMEOUT_MS = 15_000;

type Kept = { day: Date; onToday: boolean; expanded: Set<string>; shown: BriefingDay | null; scroll: number };
/** Remembered across unmount/Back per host: day, unfolded sessions, record and scroll place. */
const kept = new Map<string, Kept>();

/** Keep already-shown sessions and turns in their exact order, while filling in newly
 * arrived counts on turns that had none, plus a changed session title or Ended status. */
function mergeShown(prev: BriefingDay, next: BriefingDay): BriefingDay {
  const sessions = new Map(next.sessions.map((s) => [s.uid, s]));
  const turns = new Map(next.sessions.flatMap((s) => s.turns.map((t) => [t.id, t])));
  return {
    ...prev,
    retention: next.retention,
    sessions: prev.sessions.map((s) => {
      const ns = sessions.get(s.uid);
      return {
        ...s,
        title: ns ? ns.title : s.title,
        ended: ns ? ns.ended : s.ended,
        available: ns ? ns.available : s.available,
        turns: s.turns.map((t) => {
          const nt = turns.get(t.id);
          return !t.changes && nt?.changes ? { ...t, changes: nt.changes } : t;
        }),
      };
    }),
  };
}

/** One local calendar day of this host's turns, newest first. The page stays still
 * while read; newer turns wait behind a single "N new" line at the top. */
export function Briefing({ client, state }: { client: HostApi; state: State }) {
  const [nowDay, setNowDay] = useState(() => midnight(new Date()));
  const initial = (() => {
    const prior = kept.get(client.base);
    if (!prior) return { day: nowDay, onToday: true, expanded: new Set<string>(), shown: null as BriefingDay | null };
    if (prior.onToday && prior.day.getTime() !== nowDay.getTime()) return { day: nowDay, onToday: true, expanded: new Set<string>(), shown: null as BriefingDay | null };
    return { day: prior.day, onToday: prior.onToday, expanded: new Set(prior.expanded), shown: prior.shown };
  })();
  const [day, setDay] = useState(() => initial.day);
  const onToday = useRef(initial.onToday);
  const dayRef = useRef(day);
  dayRef.current = day;
  const [shown, setShown] = useState<BriefingDay | null>(() => initial.shown);
  const [incoming, setIncoming] = useState<BriefingDay | null>(() => initial.shown);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => initial.expanded);
  const [pointed, setPointed] = useState<number | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const readRef = useRef<(() => Promise<void>) | null>(null);
  const from = day.getTime() / 1000, to = after(day).getTime() / 1000;
  const supported = (state.features?.briefing ?? 0) > 0;

  const pickDay = (d: Date) => {
    const fresh = midnight(new Date());
    setNowDay(fresh);
    onToday.current = d.getTime() === fresh.getTime();
    setShown(null);
    setIncoming(null);
    setError(null);
    setExpanded(new Set());
    kept.set(client.base, { day: d, onToday: onToday.current, expanded: new Set(), shown: null, scroll: 0 });
    if (pageRef.current) pageRef.current.scrollTop = 0;
    setDay(d);
  };

  useEffect(() => {
    const prevScroll = kept.get(client.base)?.day.getTime() === day.getTime() ? (kept.get(client.base)?.scroll ?? 0) : 0;
    kept.set(client.base, { day, onToday: onToday.current, expanded, shown, scroll: prevScroll });
  }, [client.base, day, expanded, shown]);

  useEffect(() => {
    setError(null);
    if (!supported) return;
    const controller = new AbortController();
    let reading = false;
    const read = async () => {
      if (reading || document.hidden) return;
      reading = true;
      const reqAbort = new AbortController();
      const onParentAbort = () => reqAbort.abort();
      controller.signal.addEventListener('abort', onParentAbort, { once: true });
      let timedOut = false;
      const deadline = window.setTimeout(() => { timedOut = true; reqAbort.abort(); }, REQUEST_TIMEOUT_MS);
      try {
        const next = await request<BriefingDay>('GET', `${client.base}/api/briefing?from=${from}&to=${to}`, undefined, { signal: reqAbort.signal });
        if (!controller.signal.aborted) {
          setShown((prev) => (prev && prev.from === next.from && prev.to === next.to ? mergeShown(prev, next) : next));
          setIncoming(next);
          setError(null);
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(timedOut ? 'The host took too long to answer.' : errorText(e));
      } finally {
        clearTimeout(deadline);
        controller.signal.removeEventListener('abort', onParentAbort);
        reading = false;
      }
    };
    readRef.current = read;
    void read();
    const timer = window.setInterval(() => {
      const fresh = midnight(new Date());
      setNowDay((prev) => (prev.getTime() === fresh.getTime() ? prev : fresh));
      void read();
    }, 30_000);
    const wake = () => {
      if (document.hidden) return;
      const fresh = midnight(new Date());
      setNowDay((prev) => (prev.getTime() === fresh.getTime() ? prev : fresh));
      if (onToday.current && dayRef.current.getTime() !== fresh.getTime()) {
        pickDay(fresh);
        return;
      }
      void read();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      if (readRef.current === read) readRef.current = null;
    };
  }, [client.base, from, to, supported]);

  const record = shown?.from === from && shown.to === to ? shown : null;
  useLayoutEffect(() => {
    const saved = kept.get(client.base);
    if (saved && saved.day.getTime() === day.getTime() && saved.scroll > 0 && pageRef.current) {
      pageRef.current.scrollTop = saved.scroll;
    }
  }, [client.base, day, !!record]);

  const sessions = record ? visible(record) : null;
  const known = record && ids(record);
  const fresh = incoming && known ? [...ids(incoming)].filter((id) => !known.has(id)).length : 0;
  const today = day.getTime() === nowDay.getTime();
  const retention = record?.retention ?? { days: 7, turns: 50 };
  const retentionCutoff = new Date(nowDay.getFullYear(), nowDay.getMonth(), nowDay.getDate() - retention.days);
  const beforeRetention = day.getTime() < retentionCutoff.getTime();
  const needs = needsYou(state);
  // The day's lane scale: one for every session, from the full hour before its
  // first turn to the next full hour after now (today) or its last turn, and
  // never less than four hours.
  const lane = (() => {
    if (!sessions?.length) return null;
    const times = sessions.flatMap((s) => s.turns.map((t) => t.createdAt));
    const floorHour = (sec: number) => { const d = new Date(sec * 1000); d.setMinutes(0, 0, 0); return d.getTime() / 1000; };
    const start = floorHour(Math.min(...times));
    let end = floorHour(today ? Date.now() / 1000 : Math.max(...times)) + 3600;
    if (end - start < 4 * 3600) end = start + 4 * 3600;
    const hours: number[] = [];
    for (let h = start; h <= end; h += 3600) hours.push(h);
    return { start, end, hours, pct: (at: number) => Math.min(100, Math.max(0, ((at - start) / (end - start)) * 100)) };
  })();
  const working = new Set(state.windows.filter((w) => w.status === 'busy').map((w) => w.uid));

  return <div ref={pageRef} className="page briefing-page" data-rove=".briefing-session a.list-row-main, .briefing-more" onScroll={(e) => {
    const entry = kept.get(client.base);
    if (entry && entry.day.getTime() === day.getTime()) entry.scroll = e.currentTarget.scrollTop;
  }}>
    <PageHead title="Briefing" detail={today ? 'Today' : day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}>
      {!today && <button type="button" className="btn" onClick={() => pickDay(midnight(new Date()))}>Today</button>}
    </PageHead>
    {needs > 0 && <a className="briefing-needs" href="#all">{needs} need{needs === 1 ? 's' : ''} you</a>}
    {fresh > 0 && <button type="button" className="btn briefing-new" onClick={() => { setShown(incoming); }}>{fresh} new</button>}
    {!supported ? <p className="hint">Briefing is not available on this host.</p> : <>
      {error && <p role="alert" className="briefing-error">Couldn’t read Briefing. {error} <button type="button" className="btn" onClick={() => void readRef.current?.()}>Read again</button></p>}
      {!record && !error && <p role="status" className="hint">Reading the day…</p>}
      {sessions?.length === 0 && <p className="briefing-empty">{today ? 'Nothing yet today.' : 'Nothing recorded this day.'}</p>}
      {sessions && sessions.length > 0 && lane && <div className="briefing-list">
        <div className="briefing-hours" aria-hidden="true"><span className="briefing-hours-lane">
          {lane.hours.filter((h, i) => lane.hours.length - 1 < 13 || i % 2 === 0).map((h) => <span key={h} className="briefing-hour" style={{ left: `${lane.pct(h)}%` }}>{new Date(h * 1000).getHours()}</span>)}
        </span></div>
        {sessions.map((s) => <section key={s.uid} className="briefing-session" aria-label={s.title}>
          <ul className="list-rows">
            <ListRow lead={<SessionMark w={{ agent: s.agent, status: 'idle' }} />} title={s.title} sub={<>{s.project}{s.ended ? ' · Ended' : ''}</>} href={s.available ? `#${s.uid}` : undefined} trail={<span className="briefing-lane" aria-hidden="true">
              {today && working.has(s.uid) && <span className="briefing-working" style={{ left: `${lane.pct(Math.max(...s.turns.map((t) => t.createdAt)))}%`, width: `${Math.max(0, lane.pct(Date.now() / 1000) - lane.pct(Math.max(...s.turns.map((t) => t.createdAt))))}%` }} />}
              {s.turns.map((t) => <span key={t.id} data-turn={t.id} className={pointed === t.id ? 'briefing-mark lit' : 'briefing-mark'} style={{ left: `${lane.pct(t.createdAt)}%` }}
                onMouseEnter={() => setPointed(t.id)} onMouseLeave={() => setPointed(null)}><i /></span>)}
            </span>} />
          </ul>
          <ol className="briefing-turns">
            {(expanded.has(s.uid) ? s.turns : s.turns.slice(0, 5)).map((t) => {
              const muted = t.promptExcerpt.startsWith('Message from ');
              const content = <>
                <time dateTime={new Date(t.createdAt * 1000).toISOString()}>{time(t.createdAt)}</time>
                <span className="briefing-line">
                  <span className={muted ? 'briefing-prompt muted' : 'briefing-prompt'} dir="auto">{t.promptExcerpt}</span>
                  {t.changes && <span className="briefing-changes">· {changesText(t.changes)}</span>}
                </span>
              </>;
              const lit = pointed === t.id ? 'briefing-turn lit' : 'briefing-turn';
              const point = { onMouseEnter: () => setPointed(t.id), onMouseLeave: () => setPointed(null), onFocus: () => setPointed(t.id), onBlur: () => setPointed(null) };
              return <li key={t.id}>{s.available ? <a className={lit} href={`#${s.uid}?view=gui`} tabIndex={-1} {...point}>{content}</a> : <div className={lit} {...point}>{content}</div>}</li>;
            })}
          </ol>
          {s.turns.length > 5 && !expanded.has(s.uid) && <button type="button" className="briefing-more" onClick={() => setExpanded((prev) => new Set([...prev, s.uid]))}>{s.turns.length - 5} more</button>}
        </section>)}
      </div>}
      {record && <>
        {beforeRetention && <p className="briefing-note">Ended sessions are kept for {retention.days} days, and at most {retention.turns} turns a session.</p>}
        <button type="button" className="btn briefing-previous" onClick={() => pickDay(before(day))}>{today ? 'Yesterday' : 'Previous day'}</button>
      </>}
    </>}
  </div>;
}
