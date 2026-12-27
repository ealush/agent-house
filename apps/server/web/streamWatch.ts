import type { HostStream } from './live.ts';

// A connection can die without either end hearing of it (a laptop that slept, a phone that changed
// networks, a tunnel that went away): the stream stays "open" and nothing comes, and a page shows
// the last thing it heard for ever. The host pings each stream; one that has pinged and then says
// nothing for longer than it should is taken for dead, and opened again.

/** Calls `onDead` once when `es` goes silent. `every` comes with the pings; a host that sends none is never judged. */
export function watchStream(es: HostStream, events: string[], onDead: () => void): () => void {
  let heard = Date.now();
  let every = 0;
  const hear = () => void (heard = Date.now());
  const ping = (e: Event) => {
    hear();
    try {
      every = Number(JSON.parse((e as MessageEvent).data).every) || 0;
    } catch {}
  };
  for (const name of [...events, 'open']) es.addEventListener(name, hear);
  es.addEventListener('ping', ping);
  const stop = () => {
    clearInterval(t);
    for (const name of [...events, 'open']) es.removeEventListener(name, hear);
    es.removeEventListener('ping', ping);
  };
  const t = setInterval(() => {
    if (es.readyState === EventSource.CLOSED) return stop();
    if (!every || es.readyState !== EventSource.OPEN || Date.now() - heard < every * 2.5) return;
    stop();
    onDead();
  }, 1000);
  return stop;
}
