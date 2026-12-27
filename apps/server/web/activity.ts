import type { Win } from './api.ts';
import { statusWord } from './status.ts';

type Member = Pick<Win, 'host' | 'uid' | 'key' | 'supervision' | 'status' | 'queued' | 'pinned' | 'limit' | 'agent' | 'unsent'>;

/**
 * The Inbox's own rows. A worker folds into its Chief's row, unless its Chief is elsewhere or it has
 * something to show there: only where it's listed, never how many the Chief has (`workersOf`, `teamLine`).
 */
export function inboxRows<T extends Member>(windows: T[]): T[] {
  const chiefs = new Map(windows.filter((w) => w.supervision?.role === 'chief' && w.status !== 'waiting').map((w) => [w.host + '/' + w.uid, w]));
  return windows.filter((w) => {
    if (w.supervision?.role !== 'worker' || !w.supervision.managedBy || w.pinned || w.queued || w.unsent || w.status === 'waiting' || statusWord(w) === 'limited') return true;
    const chief = chiefs.get(w.host + '/' + w.supervision.managedBy);
    return !chief || (w.status === 'busy' && chief.status !== 'busy');
  });
}

/** "6 workers · 2 working": all of them (`workersOf`), wherever each is listed. */
export function teamLine(workers: Pick<Win, 'status' | 'agent' | 'limit' | 'runsOn'>[]): string {
  return `${workers.length} worker${workers.length === 1 ? '' : 's'} · ${workers.filter((w) => statusWord(w) === 'working').length} working`;
}

/** 12s, 1:12, 1:02:09. */
export function elapsed(s: number) {
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, String(s % 60).padStart(2, '0')];
  return s < 60 ? `${s}s` : h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/**
 * Host clocks are in seconds. Tool activity may change busySince during one turn. None while its
 * machine is away: it's "unavailable" (status.ts), and a clock beside that would say it's still at work.
 */
export function workingSince(w: Pick<Win, 'turnSince' | 'busySince' | 'status' | 'runsOn'>) {
  return w.status === 'busy' && w.runsOn?.online !== false ? w.turnSince ?? w.busySince : null;
}
