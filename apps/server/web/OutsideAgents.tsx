// A registered outside agent's page, and the card that lets one in. Loaded on first use
// only (outsideAgent.tsx): the conversation and the Inbox carry none of this in their
// first load. Both read the owner API (`/api/external/*`); the Inbox asks only where the
// host announces `externalAgents`, and the page says plainly beside the name and picture
// the message itself carried where a host answers 404.
import { useEffect, useState } from 'react';
import { ApiError, request } from './api.ts';
import { AhDialog } from './AhDialog.tsx';
import { ClaimedAvatar } from './claimedAvatar.tsx';
import { SectionLabel } from './PageHead.tsx';
import type { MessageFrom } from '../server/feed/schema.ts';
import {
  approveBody,
  approvePath,
  claimedWords,
  denyPath,
  outsideAvatar,
  pendingOutside,
  readOutsideAgents,
  type OutsideAgent,
  type OutsideAgents,
  type OutsideRequest,
} from './outsideAgents.ts';

const load = (base: string): Promise<OutsideAgents> =>
  request<unknown>('GET', `${base}/api/external/agents`).then(readOutsideAgents);

/** Its picture, or its emoji, or nothing: the name stands either way. */
function Mark({ type, icon, base, size = 28 }: { type?: string; icon?: string; base: string; size?: number }) {
  const src = outsideAvatar(type, base);
  const [failed, setFailed] = useState(false);
  if (src && !failed) return <img className="claimed-avatar" src={src} width={size} height={size} alt="" aria-hidden draggable={false} onError={() => setFailed(true)} />;
  return icon ? (
    <span aria-hidden style={{ fontSize: size - 6, lineHeight: 1 }}>
      {icon}
    </span>
  ) : null;
}

/**
 * One registration asking to be let in. The Spaces it asked for are marked, none pre-ticked:
 * approving with none ticked lets it message sessions outside any Space, and each tick adds
 * that Space. Sessions it messages may act on its words, which the card says before the yes.
 */
export function OutsideApprovalCard({ ask, spaces, claimed, base = '', onDecided }: { ask: OutsideRequest; spaces: OutsideAgents['spaces']; claimed?: OutsideAgents['claimed']; base?: string; onDecided: (id: string) => void }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = spaces.length ? spaces : ask.askedSpaceIds.map((id) => ({ id, name: id }));
  const decide = async (path: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      await request('POST', base + path, body);
      onDecided(ask.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t go through.');
      setBusy(false);
    }
  };
  return (
    <article className="card card-needs outside-ask" data-outside-ask={ask.id}>
      <div className="card-head">
        <Mark type={ask.avatarType} icon={ask.icon} base={base} />
        <span className="card-title">
          <b>{ask.name} wants to join Agent House</b> <span className="outside-quiet">outside agent</span>
        </span>
      </div>
      <p className="outside-words">
        {ask.name}{ask.avatarType ? ` (${ask.avatarType})` : ''} asks to communicate with Agent House{ask.source ? ` from ${ask.source}` : ''}. Until you approve, it cannot send anything. Approving registers its key under this name: messages signed with that key stand as {ask.name}, and unsigned words claiming the name are refused. Sessions it messages may act on what it says.
      </p>
      {ask.wasRevoked && (
        <p className="outside-words">
          An agent with this name was revoked here before. Approving starts a new agent under the name: it inherits none of the old agent’s threads, inbox or history, and the old key stays retired.
        </p>
      )}
      {ask.about && <p className="outside-words" dir="auto">{ask.about}</p>}
      {claimedWords(claimed) && <p className="outside-words outside-quiet">{claimedWords(claimed)}</p>}
      <p className="outside-words">Requested: {ask.permissions.length ? ask.permissions.join(', ') : 'message sessions in the Spaces you choose, and receive replies'}.</p>
      {ask.expiresAt && <p className="outside-words outside-quiet">This request expires {new Date(ask.expiresAt).toLocaleString()}.</p>}
      {ask.fingerprint && (
        <p className="outside-words outside-fingerprint">
          Key <code>{ask.fingerprint}</code>
        </p>
      )}
      {rows.length > 0 && (
        <fieldset className="outside-spaces">
          <legend>Spaces it may message in</legend>
          {rows.map((s) => (
            <label key={s.id}>
              <input
                type="checkbox"
                checked={ticked.has(s.id)}
                disabled={busy}
                onChange={(e) =>
                  setTicked((was) => {
                    const next = new Set(was);
                    if (e.target.checked) next.add(s.id);
                    else next.delete(s.id);
                    return next;
                  })
                }
              />{' '}
              {s.name}
              {ask.askedSpaceIds.includes(s.id) && <span className="outside-quiet"> · asked for</span>}
            </label>
          ))}
        </fieldset>
      )}
      {error && (
        <p className="outside-words" role="alert">
          {error}
        </p>
      )}
      <div className="outside-acts">
        <button className="btn primary" disabled={busy} onClick={() => void decide(approvePath(ask.id), approveBody(ticked))}>
          Approve
        </button>
        <button className="btn" disabled={busy} onClick={() => void decide(denyPath(ask.id))}>
          Deny
        </button>
      </div>
    </article>
  );
}

/**
 * Every registration waiting on you, in Needs you: asked for once when the Inbox opens
 * (only where the host announces `externalAgents`, so no host is asked what it would 404),
 * and nothing where none waits. How many wait is told up, for the count of what needs you;
 * where no session asks, this draws the section's label itself.
 */
export default function OutsideNeeds({ base, asks, onPending }: { base: string; asks: number; onPending: (n: number) => void }) {
  const [data, setData] = useState<OutsideAgents | null>(null);
  useEffect(() => {
    let live = true;
    pendingOutside(base).then(
      (d) => { if (live) { setData(d); onPending(d?.pending.length ?? 0); } },
      () => {},
    );
    return () => { live = false; };
    // onPending is the Inbox's setState: the same every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);
  if (!data?.pending.length) return null;
  return (
    <>
      {asks === 0 && <SectionLabel count={data.pending.length} first flip="h:waiting">Needs you</SectionLabel>}
      {data.pending.map((ask) => (
        <OutsideApprovalCard
          key={ask.id}
          ask={ask}
          spaces={data.spaces}
          claimed={data.claimed}
          base={base}
          onDecided={(id) => {
            const pending = data.pending.filter((p) => p.id !== id);
            onPending(pending.length);
            setData({ ...data, pending });
          }}
        />
      ))}
    </>
  );
}

/**
 * The agent's page, as far as this slice takes it: who it is on this host, where it's let
 * in, and when it was last seen. Its timeline of sent words and replies stands here once
 * the registry core serves it; until then the page says that instead of inventing rows.
 */
export function OutsideAgentPage({ from, base = '', onClose }: { from: MessageFrom; base?: string; onClose: () => void }) {
  const [agent, setAgent] = useState<OutsideAgent | null | 'missing'>(null);
  const [claimed, setClaimed] = useState<OutsideAgents['claimed']>(undefined);
  useEffect(() => {
    let live = true;
    load(base)
      .then((d) => {
        if (!live) return;
        setClaimed(d.claimed);
        setAgent(d.agents.find((a) => a.id === from.external) ?? 'missing');
      })
      .catch((e) => live && setAgent(e instanceof ApiError && e.status === 404 ? 'missing' : 'missing'));
    return () => {
      live = false;
    };
  }, [base, from.external]);
  const name = (agent && agent !== 'missing' ? agent.name : from.claims) ?? 'Outside agent';
  return (
    <AhDialog onClose={onClose} label={`${name}, outside agent`} className="outside-page">
      <div className="outside-head">
        {from.avatar || from.icon ? <ClaimedAvatar from={from} base={base} size={36} /> : agent && agent !== 'missing' ? <Mark type={agent.avatarType} icon={agent.icon} base={base} size={36} /> : null}
        <div>
          <h2>{name}</h2>
          <p className="outside-quiet">outside agent</p>
        </div>
      </div>
      {agent === null ? (
        <p className="outside-words">Asking this host…</p>
      ) : agent === 'missing' ? (
        <p className="outside-words">
          This host doesn’t list {name} yet, so there’s no page to show beyond the message itself. Its words stand as registered here; the timeline of what it sent, and
          replies to it, arrive with the registry.
        </p>
      ) : (
        <>
          {agent.about && (
            <p className="outside-words" dir="auto">
              {agent.about}
            </p>
          )}
          <dl className="outside-facts">
            <div>
              <dt>State</dt>
              <dd>{agent.state}</dd>
            </div>
            <div>
              <dt>Let into</dt>
              <dd>{agent.spaceIds.filter(Boolean).join(', ') || 'no Space'}</dd>
            </div>
            {agent.lastSeenAt !== undefined && (
              <div>
                <dt>Last seen</dt>
                <dd>{new Date(agent.lastSeenAt).toLocaleString()}</dd>
              </div>
            )}
            {agent.fingerprint && (
              <div>
                <dt>Key</dt>
                <dd>
                  <code>{agent.fingerprint}</code>
                </dd>
              </div>
            )}
          </dl>
          {claimedWords(claimed) && <p className="outside-words outside-quiet">{claimedWords(claimed)}</p>}
          <p className="outside-words">What it sent, and replies to it, stand here once the registry serves its timeline.</p>
        </>
      )}
      <div className="outside-acts">
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </AhDialog>
  );
}
