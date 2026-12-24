// The relay's own TLS call in Cloudflare's runtime, for tls.test.ts.
import { talksTo } from '../src/tls.ts';

export default {
  async fetch(request: Request): Promise<Response> {
    const port = Number(new URL(request.url).searchParams.get('port'));
    if (!port) return new Response(null, { status: 404 });
    return Response.json(await talksTo('localhost', port).then((said) => ({ said }), (err: Error) => ({ refused: err.message })));
  },
};
