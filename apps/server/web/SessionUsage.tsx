// One conversation's usage, per model (GET /api/sessions/:uid/usage), as the app's sheet from a
// session's menu: its tokens and estimate, each model's in, out, cache reads and messages. An
// agent that keeps no usage record says so instead of a zero. Loaded when it's asked for.
import { useEffect, useState } from 'react';
import type { HostApi, SessionUsage as Usage } from './api.ts';
import { errorText } from './errors.ts';
import { Sheet } from './sheet.tsx';
import { modelName, short, usd } from './usageWords.ts';

export function SessionUsage({ client, uid, title, onClose, onOpen }: { client: HostApi; uid: string; title: string; onClose: () => void; /** Its session, when it's there to open. */ onOpen?: () => void }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    client.sessionUsage(uid).then(setUsage, (e) => setError(errorText(e)));
  }, [client, uid]);
  const total = usage?.models.reduce((n, m) => n + m.input + m.output + m.cacheRead + m.cacheWrite, 0) ?? 0;
  const priced = usage?.models.filter((m) => m.cost.estimateUsd !== null) ?? [];
  const cost = priced.length ? priced.reduce((n, m) => n + (m.cost.estimateUsd ?? 0), 0) : null;
  return (
    <Sheet label={`Usage of ${title}`} title="Usage" className="session-usage" onClose={onClose}>
      <div className="sheet-body">
        <h2>{title}</h2>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {!usage && !error && (
          <p className="hint" role="status">
            Reading its usage…
          </p>
        )}
        {usage && !usage.metered && <Empty title="Usage unknown" detail="This agent doesn't record its usage where the host can read it. Claude Code and Codex do." />}
        {usage?.metered && usage.models.length === 0 && <Empty title="Nothing recorded yet" detail="Its usage shows up within a minute of its next reply." />}
        {usage?.metered && usage.models.length > 0 && (
          <>
            <dl className="session-usage-sum">
              <div>
                <dt>Tokens</dt>
                <dd>{short(total)}</dd>
              </div>
              <div>
                <dt>Estimated cost</dt>
                <dd>{usd(cost)}</dd>
              </div>
            </dl>
            <h3 className="section-label">By model</h3>
            <ul className="session-usage-models">
              {usage.models.map((m) => (
                <li key={m.model} className="session-usage-model">
                  <span className="name" title={m.model}>{modelName(m.model)}</span>
                  <span className="cost">{m.cost.estimateUsd === null ? 'No price' : usd(m.cost.estimateUsd)}</span>
                  <span className="sub">
                    in {short(m.input + m.cacheWrite)} · out {short(m.output)} · cache reads {short(m.cacheRead)} · {m.messages} message{m.messages === 1 ? '' : 's'}
                  </span>
                </li>
              ))}
            </ul>
            {usage.notes && <p className="hint">{`${usage.notes.tokens} ${usage.notes.cost}`}</p>}
          </>
        )}
        {onOpen && (
          <div className="actions">
            <button className="btn" onClick={onOpen}>
              Open session
            </button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

/** What there is to say when there are no numbers (the page's empty-state look). */
function Empty({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="empty-state">
      <p className="empty-state-title">{title}</p>
      <p className="empty-state-detail">{detail}</p>
    </div>
  );
}
