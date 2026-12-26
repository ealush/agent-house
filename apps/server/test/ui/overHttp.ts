import type { BrowserContext, Page } from 'playwright-core';

/**
 * The page with its streams as EventSources, for a test that stands in for one (`window.EventSource`,
 * `route('**\/api/events')`): a browser that won't open /ws/live, which is a way pages really run
 * (web/live.ts). Before the page opens.
 */
export const overHttp = (of: BrowserContext | Page) =>
  of.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        if (new URL(url, location.href).pathname === '/ws/live') throw new DOMException('not here', 'SecurityError');
        super(url, protocols);
      }
    };
  });
