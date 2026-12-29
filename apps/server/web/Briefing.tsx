import { useEffect, useState } from 'react';
import type { BriefingDay } from '../server/briefing.ts';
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
const ids = (d: BriefingDay) => new Set(d.sessions.flatMap((s) => s.turns.map((t) => t.id)));

/** Retained snapshots say when a turn started. They don't say when it ended or
 * which transcript message it was. Links open the conversation; counts are
 * explicitly the changes captured before that start, never an attributed result. */
export function Briefing({ client, state }: { client: HostApi; state: State }) {
  const [day, setDay] = useState(() => midnight(new Date()));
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
          setShown((prev) => prev ?? next);
          setIncoming(next);
          setError(null);
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(errorText(e));
      } finally { reading = false; }
    };
    void read();
    const timer = window.setInterval(() => void read(), 30_000);
    const wake = () => { if (!document.hidden) void read(); };
    document.addEventListener('visibilitychange', wake);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', wake); };
  }, [client.base, from, to, supported, again]);
  const record = shown?.from === from && shown.to === to ? shown : null;
  const known = record && ids(record);
  const fresh = incoming && known ? [...ids(incoming)].filter((id) => !known.has(id)).length : 0;
  const today = day.getTime() === midnight(new Date()).getTime();
  const needs = needsYou(state);

  return <div className="page briefing" data-rove=".briefing-session a, .briefing-more">
    <PageHead title="Briefing" detail={today ? 'Today' : day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}>
      {!today && <button className="btn" onClick={() => setDay(midnight(new Date()))}>Today</button>}
    </PageHead>
    {needs > 0 && <a className="briefing-needs" href="#all">{needs} need{needs === 1 ? 's' : ''} you</a>}
    {fresh > 0 && <button className="btn briefing-new" onClick={() => { setShown(incoming); }}>{fresh} new</button>}
    {!supported ? <p className="hint">Briefing is not available on this host.</p> : <>
      {error && <p role="alert" className="briefing-error">Couldn’t read Briefing. {error} <button className="btn" onClick={() => setAgain((n) => n + 1)}>Read again</button></p>}
      {!record && !error && <p role="status" className="hint">Reading the day…</p>}
      {record?.sessions.length === 0 && <p className="briefing-empty">{today ? 'Nothing yet today.' : 'Nothing recorded this day.'}</p>}
      {!!record?.sessions.length && <p className="briefing-note">Recorded turn starts. Changes shown are before each start.</p>}
      <div className="briefing-list">
        {record?.sessions.map((s) => <section key={s.uid} className="briefing-session" aria-label={s.title}>
          <ul className="list-rows">
            <ListRow lead={<SessionMark w={{ agent: s.agent, status: 'idle' }} />} title={s.title} sub={<>{s.project}{s.ended ? ' · Ended' : ''}</>} href={s.available ? `#${s.uid}` : undefined} />
          </ul>
          <ol className="briefing-turns">
            {(expanded.has(s.uid) ? s.turns : s.turns.slice(0, 5)).map((t) => {
              const content = <>
                <time dateTime={new Date(t.createdAt * 1000).toISOString()}>{time(t.createdAt)}</time>
                <span className="briefing-prompt" dir="auto">{t.promptExcerpt || 'Prompt not recorded'}</span>
                {t.changesBefore && <span className="briefing-changes" title="Changes since the preceding snapshot, captured before this turn started. They are not this turn’s work.">{t.changesBefore.files} {t.changesBefore.files === 1 ? 'file' : 'files'}, +{t.changesBefore.insertions} −{t.changesBefore.deletions} <span>before start</span></span>}
              </>;
              return <li key={t.id}>{s.available ? <a className="briefing-turn" href={`#${s.uid}?view=gui`} title="Open conversation; the exact message is not recorded with this snapshot">{content}</a> : <div className="briefing-turn">{content}</div>}</li>;
            })}
          </ol>
          {s.turns.length > 5 && !expanded.has(s.uid) && <button className="briefing-more" onClick={() => setExpanded((prev) => new Set([...prev, s.uid]))}>{s.turns.length - 5} more</button>}
        </section>)}
      </div>
      {record && <>
        <button className="btn briefing-previous" onClick={() => setDay(before(day))}>{today ? 'Yesterday' : 'Previous day'}</button>
        <p className="briefing-note briefing-limits">Only retained snapshots appear. Prompts keep up to 120 characters; some are not recorded. Links open the conversation.</p>
      </>}
    </>}
  </div>;
}
