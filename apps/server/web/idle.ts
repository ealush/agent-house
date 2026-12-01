/**
 * Runs `fn` once the page has painted and has nothing better to do (or after `timeout` ms
 * anyway): for code the first screen doesn't need, so it doesn't compete with what it does.
 * Safari has no requestIdleCallback: there, a little after load.
 */
export function whenIdle(fn: () => void, timeout = 3000) {
  const run = () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => fn(), { timeout });
    else setTimeout(fn, 1000);
  };
  if (document.readyState === 'complete') run();
  else addEventListener('load', run, { once: true });
}
