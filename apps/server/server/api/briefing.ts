import { briefingRange, type Briefing } from '../briefing.ts';
import { HttpError, send } from '../http.ts';
import { route, type Route } from './router.ts';

export type BriefingRouteDeps = { briefing: Briefing };

export function briefingRoutes({ briefing }: BriefingRouteDeps): Route[] {
  return [route('GET', /^\/api\/briefing$/, async ({ res, url }) => {
    const range = briefingRange(url.searchParams.get('from'), url.searchParams.get('to'));
    if (!range) throw new HttpError(400, 'from and to are epoch seconds, at most 25 hours apart', 'invalid_range');
    return send(res, 200, await briefing.day(range.from, range.to));
  })];
}
