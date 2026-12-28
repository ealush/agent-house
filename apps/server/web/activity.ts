import type { Win } from './api.ts';

/** 12s, 1:12, 1:02:09. */
export function elapsed(s: number) {
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, String(s % 60).padStart(2, '0')];
  return s < 60 ? `${s}s` : h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** How long, for a list: "now", 4m, 2h. No seconds, which would have every row that works change all the time. */
export const lasted = (s: number) => (s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`);

/**
 * Host clocks are in seconds. Tool activity may change busySince during one turn. None while its
 * machine is away: it's "unavailable" (status.ts), and a clock beside that would say it's still at work.
 */
export function workingSince(w: Pick<Win, 'turnSince' | 'busySince' | 'status' | 'runsOn'>) {
  return w.status === 'busy' && w.runsOn?.online !== false ? w.turnSince ?? w.busySince : null;
}
