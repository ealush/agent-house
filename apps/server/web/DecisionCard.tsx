import { useContext, useEffect, useId, useRef, useState } from 'react';
import { age } from './agents.ts';
import { useAnswerShape } from './answerShape.ts';
import type { DecisionAnswer, HostApi, JobsState } from './api.ts';
import { Coded } from './Coded.tsx';
import { cutText, uncoded } from './codeSpans.ts';
import { Icon } from './icons.tsx';
import { SENDER_UNKNOWN } from './senderUnknown.ts';
import { errorText } from './errors.ts';
import { stamp } from './dates.ts';
import { useKeptWords } from './useKeptWords.ts';
import { dropWords } from './words.ts';
import { useStill } from './still.ts';
import { JobsContext } from './asks.ts';
import { begin, letGo, sendAnswer, useLate, whoWasFirst, wordsFor, type Late } from './ownAnswers.ts';
import { copyText } from './selection.ts';
import { useBriefly } from './useBriefly.ts';

const until = (at: number) => stamp(at * 1000);

/**
 * What waits on you (server/jobs): a scheduled workflow's go-ahead, or a question, one an agent
 * asked itself (`ask_user`) included. What it asks, what led here, and the answers it takes: its
 * options, your own words, or go ahead; and always a way to say no.
 */
export function DecisionCard({ d, client, onDone, onOpen, here }: { d: JobsState['waiting'][number]; client: HostApi; onDone?: () => void; /** To the session that asked, when it's there to open. */ onOpen?: () => void; /** In the chat of the session that asks, which needn't say who does. */ here?: boolean }) {
  const [busy, setBusy] = useState(false);
  // A long one is cut at first, and read in full on Show all (as the app's card).
  const [all, setAll] = useState(false);
  const long = d.body.length > 600;
  const [error, setError] = useState<string | null>(null);
  const host = useContext(JobsContext)?.host;
  const late = useLate().find((l) => l.d.runId === d.runId);
  // Kept on this device (words.ts), and told to what says it was over before they got there (ownAnswers.ts).
  const [text, keep] = useKeptWords('answer', client.base, d.runId);
  const setText = (words: string) => {
    keep(words);
    begin(d, host, words);
  };
  useEffect(() => {
    if (text && !wordsFor(d.runId)) begin(d, host, text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  const field = useId();
  const card = useRef<HTMLElement>(null);
  useAnswerShape(card);
  useStill(card);
  const question = !!d.options?.length || !!d.freeText;
  const answer = async (said: DecisionAnswer) => {
    setBusy(true);
    setError(null);
    try {
      await sendAnswer(d, host, said, () => client.decideRun(d.runId, said));
      dropWords('answer', client.base, d.runId);
      onDone?.();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const asker = d.from ? d.from.title || 'An agent' : d.unknown ? SENDER_UNKNOWN : null;
  return (
    <article className="card card-needs card-decision" ref={card} data-flip={`decision:${d.runId}`}>
      <div className="card-head">
        <span className="glow">
          <span className="chip">
            <Icon name="flag" size={14} />
          </span>
        </span>
        <span className="card-title" tabIndex={-1}><Coded text={d.title} links /></span>
        {!here && <span className="meta card-from">
          {asker && onOpen ? (
            <button className="linkish" data-harmless onClick={onOpen}>
              <bdi>{asker}</bdi>
            </button>
          ) : (
            <bdi>{asker ?? d.name}</bdi>
          )}
        </span>}
        {d.askedAt ? <span className="card-age">{age(d.askedAt)}</span> : null}
      </div>
      {late ? <Overtaken late={late} onClose={() => (letGo(d.runId), dropWords('answer', client.base, d.runId))} /> : <>
      {d.body && <p className="decision-body"><Coded text={long && !all ? cutText(d.body, 600) : d.body} links /></p>}
      {long && (
        <button className="linkish decision-more" data-harmless aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
      {!!d.options?.length && (
        <div className="ask-options decision-options" role="group" aria-label={uncoded(d.title)}>
          {d.options.map((o) => (
            <button key={o} type="button" className="ask-option" disabled={busy} onClick={() => void answer({ choice: o })}>
              <bdi className="ask-label"><Coded text={o} /></bdi>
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
              Your answer to “{uncoded(d.title)}”
            </label>
            <input id={field} dir="auto" maxLength={4000} value={text} placeholder={d.options?.length ? 'Or in your own words' : 'Your answer'} onChange={(e) => setText(e.target.value)} />
          </div>
          {text.trim() && (
            <button className="btn primary" type="submit" disabled={busy}>
              Answer
            </button>
          )}
        </form>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="card-foot">
        {!question && (
          <button className="btn primary" disabled={busy} onClick={() => void answer({ approve: true })}>
            Go ahead
          </button>
        )}
        {/* "Stop here" is an answer; closing a question isn't one, so it doesn't look like one. */}
        <button className={question ? 'ask-way-out' : 'btn'} disabled={busy} title={question ? 'Close it without answering' : undefined} onClick={() => void answer({ approve: false })}>
          {question ? 'Dismiss' : 'Stop here'}
        </button>
        {d.expiresAt ? <span className="card-until">until {until(d.expiresAt)}</span> : null}
      </div>
      </>}
    </article>
  );
}

/** It was over before your answer got there: who was first, what counted, and your own words to keep. */
function Overtaken({ late, onClose }: { late: Late; onClose: () => void }) {
  const [copied, setCopied] = useBriefly<'Copied'>(1500);
  const { says, answer } = whoWasFirst(late.over);
  return (
    <>
      <p className="decision-body" role="alert">
        {says}{answer ? <> <bdi className="decision-counted">{answer}</bdi></> : null}
      </p>
      <p className="decision-body">
        {late.inBox ? 'Your answer didn’t count. It’s in this session’s message box, to send or delete.' : <>{late.sent ? 'Your answer didn’t count:' : 'You had begun:'} <bdi className="decision-yours">{late.words}</bdi></>}
      </p>
      <div className="card-foot">
        {!late.inBox && !late.picked && (
          <button className="btn" data-harmless data-room="Copied" onClick={async () => setCopied((await copyText(late.words)) ? 'Copied' : null)}>
            {copied ?? 'Copy'}
          </button>
        )}
        <button className="ask-way-out" data-harmless onClick={onClose}>
          Close
        </button>
      </div>
    </>
  );
}
