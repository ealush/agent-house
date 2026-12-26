import { lazyPage } from './hostReach.ts';

/** An ended session's page (Ended.tsx): fetched once the page is idle (App.tsx), not in its first load, and drawn at once after that. */
export const EndedSession = lazyPage(() => import('./Ended.tsx').then((m) => ({ default: m.EndedSession })));
