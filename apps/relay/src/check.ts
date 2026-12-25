// A Worker of its own, deployed for a minute before the relay is. Two questions for each way to
// Apple, which only a deployed one can answer:
//   "reaches": does Apple's test host answer? Asked with no key, it says "403 MissingProviderToken",
//     and nobody is sent anything.
//   "refuses bad certificates": is a server that can't prove its name refused? The app's signature and
//     phones' tokens go this way.
// See README.md.
import { knock, type Way } from './apple.ts';
import { NoAnswer, refusesBadCertificates } from './certificates.ts';
import { talksTo } from './tls.ts';

async function byFetch(host: string): Promise<void> {
  const ask = (scheme: 'https' | 'http') => fetch(`${scheme}://${host}/`, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
  let status: number;
  try {
    const r = await ask('https');
    await r.body?.cancel();
    status = r.status;
  } catch (err) {
    if ((err as Error).name === 'TimeoutError') throw new NoAnswer('no answer in time');
    // Refused, if it's there: it answers without TLS.
    await ask('http').then((r) => r.body?.cancel(), () => Promise.reject(new NoAnswer('not reached')));
    throw err;
  }
  // Cloudflare's own answers for a certificate it won't take, and for a server it can't reach.
  if (status === 525 || status === 526) throw new Error(`Cloudflare's ${status}`);
  if (status >= 520 && status <= 530) throw new NoAnswer(`Cloudflare's ${status}`);
}

export default {
  async fetch(request: Request, env: { APPLE_STAND_IN?: string }): Promise<Response> {
    if (new URL(request.url).pathname !== '/check') return new Response(null, { status: 404 });
    // With a stand-in, in tests: nothing leaves this machine.
    const port = Number(env.APPLE_STAND_IN?.split(':')[1]);
    const talks: Record<Way, (host: string) => Promise<unknown>> = {
      socket: (host) => (port ? talksTo('127.0.0.1', port) : talksTo(host)),
      fetch: (host) => byFetch(port ? `127.0.0.1:${port}` : host),
    };
    const tried = await Promise.all((['socket', 'fetch'] as Way[]).map(async (way) => {
      const apple = await knock({ way, standIn: env.APPLE_STAND_IN }).then((r) => `${r.status} ${r.reason ?? ''}`.trim(), (err: Error) => `failed: ${err.message}`);
      const certificates = await refusesBadCertificates(talks[way]);
      return [way, { reaches: apple === '403 MissingProviderToken', 'refuses bad certificates': certificates.refuses, said: { apple, ...certificates.said } }];
    }));
    return new Response(`${JSON.stringify(Object.fromEntries(tried), null, 2)}\n`, { headers: { 'content-type': 'application/json' } });
  },
};
