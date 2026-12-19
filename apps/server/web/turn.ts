// What a session is doing, as its conversation and its box both say it: one answer, so a Working
// row never stands over a box that says it's free, nor the other way round.
import { useEffect, useState } from 'react';
import type { Win } from './api.ts';
import { useOutbox, type Outgoing } from './outbox.ts';

/**
 * `working`: a turn runs; a message waits its turn, Stop stops it. `since`: ms.
 * `waiting`: it asks you something. `background`: its turn is over and agents it started still
 * work; a message goes in now, and there's no turn to stop. `idle`: nothing runs.
 */
export type Turn = { kind: 'idle' } | { kind: 'waiting' } | { kind: 'working'; since: number } | { kind: 'background'; agents: number };

/** How long after a send the host may still be about to say its turn runs (its own grace, Core.justSent). */
const LANDING_MS = 5000;

type Seen = Pick<Win, 'agent' | 'status' | 'turnSince' | 'busySince' | 'subagents'>;

/** Pure. `outbox`: what this device sent to it. */
export function turnOf(w: Seen, outbox: readonly Pick<Outgoing, 'state' | 'at'>[], now: number): Turn {
  if (w.status === 'waiting') return { kind: 'waiting' };
  const since = w.turnSince ?? w.busySince;
  if (w.status === 'busy') return { kind: 'working', since: since ? Math.min(since * 1000, now) : now };
  // From the moment you press send, not once the host's next word arrives.
  const sent = w.agent ? outbox.find((o) => o.state !== 'queued' && now - o.at < LANDING_MS) : undefined;
  if (sent) return { kind: 'working', since: Math.min(sent.at, now) };
  return w.subagents?.active ? { kind: 'background', agents: w.subagents.active } : { kind: 'idle' };
}

const NONE: Seen = { agent: null, status: 'idle', turnSince: null, busySince: null, subagents: null };

export function useTurn(w: Win | undefined, uid: string): Turn {
  const outbox = useOutbox(uid);
  const [, again] = useState(0);
  const now = Date.now();
  // Looked at again once the last send's moment is over, whatever else happens.
  const landing = Math.max(0, ...outbox.map((o) => o.at + LANDING_MS - now));
  useEffect(() => {
    if (!landing) return;
    const t = setTimeout(() => again((n) => n + 1), landing + 50);
    return () => clearTimeout(t);
  }, [landing > 0, outbox]);
  return turnOf(w ?? NONE, outbox, now);
}
