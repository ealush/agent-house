// When a session's turn began (`WindowView.turnSince`): from the message that started it to when
// it's over, through its tool calls, its waits and its questions to you. Kept by the host, so it
// counts on whoever is looking, from a page just opened too; and in the session's record, so ah
// restarting doesn't start it over.

/** `idleAt`: when it last looked over, while that may still be a pause between two steps. Seconds. */
export type TurnClock = { since: number; idleAt?: number };

/**
 * How long a session with no hook to say its turn ended may look idle and still be in it: an agent
 * read from its screen's movement alone goes quiet between steps.
 */
const PAUSE = 15;

/** The clock after a pass. `working`: busy, or waiting for you; `ended`: its hook says the turn is over. Pure. */
export function tickClock(prev: TurnClock | null, working: boolean, ended: boolean, now: number): TurnClock | null {
  if (working) return { since: prev?.since ?? now };
  if (!prev || ended) return null;
  const idleAt = prev.idleAt ?? now;
  return now - idleAt < PAUSE ? { since: prev.since, idleAt } : null;
}

/** How long after a hook said a turn began a pass over the sessions may still not have seen it. Seconds. */
const BEGUN = 10;

/**
 * What the agent's own hook says of the turn for the last message typed in, at `typed` (ms; null: it
 * wasn't). `ended`: a turn ended since. The hook keeps whole seconds, so an answer within the second it
 * was asked in counts; the end of the turn before may fall in that second too, and then a turn that has
 * begun just now `waits` for its own. Null where it says neither. Pure.
 */
export function turnSaid(hook: { state: string; at: number; doneAt: number }, typed: number | null, now: number): 'waits' | 'ended' | null {
  if (hook.state === 'working' || hook.state === 'waiting') return now / 1000 - hook.at < BEGUN ? 'waits' : null;
  return typed !== null && hook.doneAt > 0 && hook.doneAt >= Math.floor(typed / 1000) ? 'ended' : null;
}

type Meta = { get(id: string): { meta: Record<string, unknown> } | null | undefined; setMeta(id: string, key: string, value: unknown): void };

export class TurnClocks {
  private clocks = new Map<string, TurnClock | null>();
  private registry: Meta;
  constructor(registry: Meta) {
    this.registry = registry;
  }

  /** A message starts a turn now. */
  begin(uid: string, now = Math.floor(Date.now() / 1000)): void {
    this.set(uid, { since: now });
  }

  /** The turn's start, or null between turns. */
  tick(uid: string, working: boolean, ended: boolean, now = Math.floor(Date.now() / 1000)): number | null {
    const saved = this.registry.get(uid)?.meta['ah.turnSince'];
    const prev = this.clocks.get(uid) ?? (this.clocks.has(uid) || typeof saved !== 'number' ? null : { since: saved });
    const next = tickClock(prev, working, ended, now);
    this.set(uid, next);
    return working ? next!.since : null;
  }

  keep(alive: ReadonlySet<string>): void {
    for (const uid of this.clocks.keys()) if (!alive.has(uid)) this.clocks.delete(uid);
  }

  private set(uid: string, clock: TurnClock | null): void {
    this.clocks.set(uid, clock);
    const rec = this.registry.get(uid);
    if (rec && rec.meta['ah.turnSince'] !== clock?.since) this.registry.setMeta(uid, 'ah.turnSince', clock?.since);
  }
}
