import { useId, useState } from 'react';
import { age } from './agents.ts';
import type { DecisionAnswer, HostApi, JobsState } from './api.ts';
import { Icon } from './icons.tsx';
import { errorText } from './errors.ts';

const until = (at: number) => new Date(at * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * What waits on you (server/jobs): a scheduled workflow's go-ahead, or a question, one an agent
 * asked itself (`ask_user`) included. What it asks, what led here, and the answers it takes: its
 * options, your own words, or go ahead; and always a way to say no.
 */
export function DecisionCard({ d, client, onDone, onOpen }: { d: JobsState['waiting'][number]; client: HostApi; onDone?: () => void; /** To the session that asked, when it's there to open. */ onOpen?: () => void }) {
  const [busy, setBusy] = useState(false);
  // A long one is cut at first, and read in full on Show all (as the app's card).
  const [all, setAll] = useState(false);
  const long = d.body.length > 600;
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const field = useId();
  const question = !!d.options?.length || !!d.freeText;
  const answer = async (said: DecisionAnswer) => {
    setBusy(true);
    setError(null);
    try {
      await client.decideRun(d.runId, said);
      onDone?.();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const asker = d.from ? d.from.title || 'An agent' : null;
  return (
    <article className="card card-needs card-decision" data-flip={`decision:${d.runId}`}>
      <div className="card-head">
        <span className="glow">
          <span className="chip">
            <Icon name="flag" size={14} />
          </span>
        </span>
        <span className="card-title">{d.title}</span>
        {d.askedAt ? <span className="card-age">{age(d.askedAt)}</span> : null}
      </div>
      {d.body && <p className="decision-body">{long && !all ? `${d.body.slice(0, 600)}…` : d.body}</p>}
      {long && (
        <button className="linkish decision-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
      {!!d.options?.length && (
        <div className="decision-options" role="group" aria-label={d.title}>
          {d.options.map((o) => (
            <button key={o} className="btn" disabled={busy} onClick={() => void answer({ choice: o })}>
              <bdi>{o}</bdi>
            </button>
          ))}
        </div>
      )}
      {d.freeText && (
        <form
          className="decision-text"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim() && !busy) void answer({ text: text.trim() });
          }}
        >
          <div className="field">
            <label className="sr-only" htmlFor={field}>
              Your answer to “{d.title}”
            </label>
            <input id={field} dir="auto" maxLength={4000} value={text} placeholder={d.options?.length ? 'Or in your own words' : 'Your answer'} onChange={(e) => setText(e.target.value)} />
          </div>
          <button className="btn primary" type="submit" disabled={busy || !text.trim()}>
            Answer
          </button>
        </form>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="card-foot">
        {!question && (
          <button className="btn primary" disabled={busy} onClick={() => void answer({ approve: true })}>
            Go ahead
          </button>
        )}
        <button className="btn ghost" disabled={busy} title={question ? 'Close it without answering' : undefined} onClick={() => void answer({ approve: false })}>
          {question ? 'Dismiss' : 'Stop here'}
        </button>
        <span className="meta">
          {d.expiresAt ? <span className="tag">until {until(d.expiresAt)}</span> : null}
          {asker && onOpen ? (
            <button className="tag linkish" onClick={onOpen}>
              <bdi>{asker}</bdi>
            </button>
          ) : (
            <span className="tag">
              <bdi>{asker ?? d.name}</bdi>
            </span>
          )}
        </span>
      </div>
    </article>
  );
}
