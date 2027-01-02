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
  changePath,
  claimedWords,
  codePath,
  denyPath,
  grantsPath,
  letInto,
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
  const [allSpaces, setAllSpaces] = useState(false);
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
      <fieldset className="outside-spaces">
          <legend>Spaces it may message in</legend>
          <label className="outside-all">
            <input type="checkbox" checked={allSpaces} disabled={busy} onChange={(e) => setAllSpaces(e.target.checked)} />{' '}
            <b>All spaces (including future)</b>
          </label>
          {allSpaces && <p className="outside-words outside-quiet">Every Space on this host, any Space made later, and sessions outside any Space, until you take it back in Settings.</p>}
          {rows.map((s) => (
            <label key={s.id}>
              <input
                type="checkbox"
                checked={ticked.has(s.id)}
                disabled={busy || allSpaces}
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
      {error && (
        <p className="outside-words" role="alert">
          {error}
        </p>
      )}
      <div className="outside-acts">
        <button className="btn primary" disabled={busy} onClick={() => void decide(approvePath(ask.id), approveBody(ticked, allSpaces))}>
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
  const [spaces, setSpaces] = useState<OutsideAgents['spaces']>([]);
  useEffect(() => {
    let live = true;
    load(base)
      .then((d) => {
        if (!live) return;
        setClaimed(d.claimed);
        setSpaces(d.spaces);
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
              <dd>{letInto(agent, spaces)}</dd>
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
        <button className="btn" onClick={() => { onClose(); location.hash = 'settings/outside-agents'; }}>
          Settings
        </button>
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </AhDialog>
  );
}


/** Settings → Outside agents: everyone registered here, where each is let in, and the
 * controls that change it. Editing Spaces saves the whole grant (All spaces stands
 * alone); pause stops sends now, revoke retires the key for good. A revoked name
 * rejoins only as a new agent with a new key: the code below starts that rekey, and
 * the approval card says the name was revoked before. */
export function OutsideAgentsPanel({ base = '' }: { base?: string }) {
  const [data, setData] = useState<OutsideAgents | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const reload = () => load(base).then(setData, (e) => setError(e instanceof Error ? e.message : 'Outside agents didn’t load.'));
  useEffect(() => { void reload(); }, [base]);
  const makeCode = async () => {
    setError(null);
    try {
      const out = await request<{ code: string; expiresAt: number }>('POST', base + codePath);
      setCode(out);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That code didn’t come.');
    }
  };
  if (!data) return <section className="sec-card"><h2>Outside agents</h2><p className="outside-words">{error ?? 'Asking this host…'}</p></section>;
  return (
    <section className="sec-card outside-settings">
      <h2>Outside agents</h2>
      <p className="outside-words">
        Agents outside this host that registered a key here and were approved by you. Each may message sessions only in the Spaces it is let into, and replies come back to its inbox.
      </p>
      {claimedWords(data.claimed) && <p className="outside-words outside-quiet">{claimedWords(data.claimed)}</p>}
      {error && <p className="outside-words" role="alert">{error}</p>}
      {data.pending.map((ask) => (
        <OutsideApprovalCard key={ask.id} ask={ask} spaces={data.spaces} claimed={data.claimed} base={base} onDecided={() => void reload()} />
      ))}
      {data.agents.length === 0 && data.pending.length === 0 && (
        <p className="outside-words">No outside agent has joined this host yet. One joins by registering from its own machine; its request waits here and in Needs you until you approve it.</p>
      )}
      {data.agents.map((agent) => (
        <OutsideAgentSettings key={agent.id} agent={agent} spaces={data.spaces} base={base} onChanged={() => void reload()} />
      ))}
      <div className="outside-acts">
        <button className="btn" onClick={() => void makeCode()}>New registration code</button>
      </div>
      {code && (
        <p className="outside-words">
          One-time code, expires {new Date(code.expiresAt < 1e12 ? code.expiresAt * 1000 : code.expiresAt).toLocaleTimeString()}: <code>{code.code}</code>{' '}
          <button className="btn small" onClick={() => void navigator.clipboard?.writeText(code.code)}>Copy</button>
        </p>
      )}
      <p className="outside-words outside-quiet">
        A lost or revoked key is never reapproved: revoke the agent, then it registers again with a new key (a code above, or a local token) and you approve the new request. The new agent inherits none of the old one’s threads or history.
      </p>
    </section>
  );
}

function OutsideAgentSettings({ agent, spaces, base, onChanged }: { agent: OutsideAgent; spaces: OutsideAgents['spaces']; base: string; onChanged: () => void }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(agent.spaceIds.filter(Boolean)));
  const [allSpaces, setAllSpaces] = useState(agent.allSpaces);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const revoked = agent.state === 'revoked';
  const dirty = allSpaces !== agent.allSpaces || [...ticked].sort().join() !== agent.spaceIds.filter(Boolean).sort().join();
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
      onChanged();
      setBusy(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t go through.');
      setBusy(false);
    }
  };
  return (
    <article className="outside-agent-settings" data-outside-agent={agent.id}>
      <div className="card-head">
        <Mark type={agent.avatarType} icon={agent.icon} base={base} />
        <span className="card-title"><b>{agent.name}</b> <span className="outside-quiet">outside agent · {agent.state}</span></span>
      </div>
      {agent.about && <p className="outside-words" dir="auto">{agent.about}</p>}
      <dl className="outside-facts">
        <div><dt>Let into</dt><dd>{letInto(agent, spaces)}</dd></div>
        {agent.lastSeenAt !== undefined && <div><dt>Last seen</dt><dd>{new Date(agent.lastSeenAt).toLocaleString()}</dd></div>}
        {agent.fingerprint && <div><dt>Key</dt><dd><code>{agent.fingerprint}</code></dd></div>}
      </dl>
      {revoked ? (
        <p className="outside-words">
          Revoked: its key is retired and it can send nothing. To let {agent.name} back in, it registers again with a new key and you approve that request; the new agent starts with no threads or history from this one.
        </p>
      ) : (
        <>
          <fieldset className="outside-spaces">
            <legend>Spaces it may message in</legend>
            <label className="outside-all">
              <input type="checkbox" checked={allSpaces} disabled={busy} onChange={(e) => setAllSpaces(e.target.checked)} />{' '}
              <b>All spaces (including future)</b>
            </label>
            {spaces.map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={ticked.has(s.id)}
                  disabled={busy || allSpaces}
                  onChange={(e) => setTicked((was) => {
                    const next = new Set(was);
                    if (e.target.checked) next.add(s.id);
                    else next.delete(s.id);
                    return next;
                  })}
                />{' '}
                {s.name}
              </label>
            ))}
          </fieldset>
          {error && <p className="outside-words" role="alert">{error}</p>}
          <div className="outside-acts">
            <button className="btn primary" disabled={busy || !dirty} onClick={() => void act(() => request('PUT', base + grantsPath(agent.id), approveBody(ticked, allSpaces)))}>
              Save Spaces
            </button>
            {agent.state === 'paused' ? (
              <button className="btn" disabled={busy} onClick={() => void act(() => request('POST', base + changePath(agent.id, 'resume')))}>Resume</button>
            ) : (
              <button className="btn" disabled={busy} onClick={() => void act(() => request('POST', base + changePath(agent.id, 'pause')))}>Pause</button>
            )}
            {confirming ? (
              <>
                <button className="btn danger" disabled={busy} onClick={() => void act(() => request('POST', base + changePath(agent.id, 'revoke')))}>
                  Revoke {agent.name} for good
                </button>
                <button className="btn" disabled={busy} onClick={() => setConfirming(false)}>Keep it</button>
              </>
            ) : (
              <button className="btn" disabled={busy} onClick={() => setConfirming(true)}>Revoke access…</button>
            )}
          </div>
          {confirming && <p className="outside-words">Revoking retires its key at once and refuses anything still queued. It can only come back by registering a new key and being approved again.</p>}
        </>
      )}
    </article>
  );
}
