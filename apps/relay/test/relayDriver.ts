// The whole relay, with counters for Cloudflare's rate limiters, which only its network has.
// GET /asked: every key they were asked about.
import relay, { type Env } from '../src/index.ts';

const asked: string[] = [];
const limiter = (name: string, most: number) => {
  const counts = new Map<string, number>();
  return {
    async limit({ key }: { key: string }) {
      asked.push(`${name} ${key}`);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { success: counts.get(key)! <= most };
    },
  };
};
const limits = { PER_PHONE: limiter('phone', 5), PER_ADDRESS: limiter('address', 60) };

export default {
  async fetch(request: Request, env: Env & { NO_LIMITS?: string }): Promise<Response> {
    if (new URL(request.url).pathname === '/asked') return Response.json(asked);
    return relay.fetch(request, { ...env, ...(env.NO_LIMITS ? {} : limits) });
  },
};
