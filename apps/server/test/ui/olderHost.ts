import type { Page } from 'playwright-core';
import { overHttp } from './overHttp.ts';

/** The page as an older host (or a peer through one) has it: no `feature` among its features. */
export async function asOlderHost(page: Page, feature: string) {
  await overHttp(page);
  await page.addInitScript((feature) => {
    const strip = (data: string) => {
      try {
        const state = JSON.parse(data);
        if (state?.features) delete state.features[feature];
        return JSON.stringify(state);
      } catch {
        return data;
      }
    };
    const add = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function (type: string, listener: any, options?: any) {
      if (type !== 'state' && type !== 'patch') return add.call(this, type, listener, options);
      return add.call(this, type, (e: MessageEvent) => listener(new MessageEvent(e.type, { data: strip(e.data) })), options);
    } as typeof add;
  }, feature);
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    const state = await res.json();
    if (state?.features) delete state.features[feature];
    await route.fulfill({ response: res, json: state });
  });
}
