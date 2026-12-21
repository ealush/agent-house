import type { Win } from './api.ts';
import { statusWord } from './status.ts';

type Member = Pick<Win, 'host' | 'uid' | 'key' | 'supervision' | 'status' | 'queued' | 'pinned' | 'limit' | 'agent' | 'unsent'>;

/** Scope first. A worker stays visible if its chief is elsewhere or the worker needs attention. */
export function inboxTeams<T extends Member>(windows: T[]) {
  const chiefs = new Map(windows.filter((w) => w.supervision?.role === 'chief' && w.status !== 'waiting').map((w) => [w.host + '/' + w.uid, w]));
  const workers = new Map<string, T[]>();
  const rows = windows.filter((w) => {
    if (w.supervision?.role !== 'worker' || !w.supervision.managedBy || w.pinned || w.queued || w.unsent || w.status === 'waiting' || statusWord(w) === 'limited') return true;
    const chief = chiefs.get(w.host + '/' + w.supervision.managedBy);
    if (!chief || (w.status === 'busy' && chief.status !== 'busy')) return true;
    const group = workers.get(chief.key) ?? [];
    group.push(w);
    workers.set(chief.key, group);
    return false;
  });
  return { rows, workers };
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
