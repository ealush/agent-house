// The relay's code in Cloudflare's runtime, a call at a time, for apple.test.ts.
import { push, signingToken, type AppleKey, type Kind, type Way } from '../src/apple.ts';

type Env = { APPLE_STAND_IN: string; KEY: string };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'POST') return new Response(null, { status: 404 });
    const q = (await request.json()) as { do: 'send' | 'token'; token: string; box: string; way: Way; kind?: Kind; now?: number; key?: string; standIn?: string };
    const apple: AppleKey = { teamId: 'TEAM000001', keyId: 'KEY0000001', topic: 'com.example.app', key: q.key ?? env.KEY };
    try {
      if (q.do === 'token') return Response.json({ token: await signingToken(apple, q.now) });
      return Response.json(await push(apple, { token: q.token, environment: 'sandbox' }, q.kind ?? 'alert', q.box, { way: q.way, standIn: q.standIn ?? env.APPLE_STAND_IN }));
    } catch (err) {
      return Response.json({ threw: (err as Error).message });
    }
  },
};
