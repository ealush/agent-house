import type { Browser } from 'playwright-core';

/**
 * A browser whose pages go without ah's service worker, for a test that stands in answers
 * (`page.route`). The page installs its worker once it's idle, and the worker takes it over at
 * once. When that fell within a millisecond of page.route being set up, Chromium sent all the
 * page asked from then on past the stand-in, for good: the page showed the host's own answer,
 * right but not the one under test, now and then. A send meant to be cut off reached the host.
 *
 * A test that needs the worker says so: `newContext({ serviceWorkers: 'allow' })`, and sets
 * its stand-ins on the context before it opens the page. test/uiStandIns.test.ts holds the
 * suite to this.
 */
export function withoutWorker(browser: Browser): Browser {
  const context = browser.newContext.bind(browser);
  const page = browser.newPage.bind(browser);
  browser.newContext = (options) => context({ serviceWorkers: 'block', ...options });
  browser.newPage = (options) => page({ serviceWorkers: 'block', ...options });
  return browser;
}
