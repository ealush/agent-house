import { useEffect, useRef, useState } from 'react';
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
  const [day, setDay] = useState(() => nowDay);
  const onToday = useRef(true);
  const dayRef = useRef(day);
  dayRef.current = day;
  const pickDay = (d: Date) => {
    const fresh = midnight(new Date());
    setNowDay(fresh);
    onToday.current = d.getTime() === fresh.getTime();
    setDay(d);
  };
  const [shown, setShown] = useState<BriefingDay | null>(null);
  const [incoming, setIncoming] = useState<BriefingDay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const from = day.getTime() / 1000, to = after(day).getTime() / 1000;
  const supported = (state.features?.briefing ?? 0) > 0;
  useEffect(() => {
    setShown(null); setIncoming(null); setError(null); setExpanded(new Set());
    if (!supported) return;
    const controller = new AbortController();
    let reading = false;
    const read = async () => {
      if (reading || document.hidden) return;
      reading = true;
      try {
        const next = await request<BriefingDay>('GET', `${client.base}/api/briefing?from=${from}&to=${to}`, undefined, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setShown((prev) => (prev && prev.from === next.from && prev.to === next.to ? mergeShown(prev, next) : prev ?? next));
          setIncoming(next);
          setError(null);
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(errorText(e));
      } finally { reading = false; }
    };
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
        setDay(fresh);
        return;
      }
      void read();
    };
    document.addEventListener('visibilitychange', wake);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', wake); };
  }, [client.base, from, to, supported, again]);
  const record = shown?.from === from && shown.to === to ? shown : null;
  const sessions = record ? visible(record) : null;
  const known = record && ids(record);
  const fresh = incoming && known ? [...ids(incoming)].filter((id) => !known.has(id)).length : 0;
  const today = day.getTime() === nowDay.getTime();
  const retention = record?.retention ?? { days: 7, turns: 50 };
  const retentionCutoff = new Date(nowDay.getFullYear(), nowDay.getMonth(), nowDay.getDate() - retention.days);
  const beforeRetention = day.getTime() < retentionCutoff.getTime();
  const needs = needsYou(state);

  return <div className="page briefing-page" data-rove=".briefing-session a, .briefing-more">
    <PageHead title="Briefing" detail={today ? 'Today' : day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}>
      {!today && <button type="button" className="btn" onClick={() => pickDay(midnight(new Date()))}>Today</button>}
    </PageHead>
    {needs > 0 && <a className="briefing-needs" href="#all">{needs} need{needs === 1 ? 's' : ''} you</a>}
    {fresh > 0 && <button type="button" className="btn briefing-new" onClick={() => { setShown(incoming); }}>{fresh} new</button>}
    {!supported ? <p className="hint">Briefing is not available on this host.</p> : <>
      {error && <p role="alert" className="briefing-error">Couldn’t read Briefing. {error} <button type="button" className="btn" onClick={() => setAgain((n) => n + 1)}>Read again</button></p>}
      {!record && !error && <p role="status" className="hint">Reading the day…</p>}
      {sessions?.length === 0 && <p className="briefing-empty">{today ? 'Nothing yet today.' : 'Nothing recorded this day.'}</p>}
      {sessions && sessions.length > 0 && <div className="briefing-list">
        {sessions.map((s) => <section key={s.uid} className="briefing-session" aria-label={s.title}>
          <ul className="list-rows">
            <ListRow lead={<SessionMark w={{ agent: s.agent, status: 'idle' }} />} title={s.title} sub={<>{s.project}{s.ended ? ' · Ended' : ''}</>} href={s.available ? `#${s.uid}` : undefined} />
          </ul>
          <ol className="briefing-turns">
            {(expanded.has(s.uid) ? s.turns : s.turns.slice(0, 5)).map((t) => {
              const content = <>
                <time dateTime={new Date(t.createdAt * 1000).toISOString()}>{time(t.createdAt)}</time>
                <span className="briefing-prompt" dir="auto">{t.promptExcerpt}</span>
                {t.changes && <span className="briefing-changes">{changesText(t.changes)}</span>}
              </>;
              return <li key={t.id}>{s.available ? <a className="briefing-turn" href={`#${s.uid}?view=gui`}>{content}</a> : <div className="briefing-turn">{content}</div>}</li>;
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
