import { briefingRange, type Briefing, type BriefingHouse } from '../briefing.ts';
import { HttpError, send } from '../http.ts';
import { route, type Route } from './router.ts';

export type BriefingRouteDeps = {
  briefing: Briefing;
  briefingHouse: () => BriefingHouse | null;
};

export function briefingRoutes({ briefing, briefingHouse }: BriefingRouteDeps): Route[] {
  return [route('GET', /^\/api\/briefing$/, async ({ res, url }) => {
    const range = briefingRange(url.searchParams.get('from'), url.searchParams.get('to'));
    if (!range) throw new HttpError(400, 'from and to are epoch seconds, at most 25 hours apart', 'invalid_range');
    const house = url.searchParams.get('house') === '1' ? briefingHouse() : null;
    return send(res, 200, house ? await briefing.houseDay(range.from, range.to, house) : await briefing.day(range.from, range.to));
  })];
}
