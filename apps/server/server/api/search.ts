// Full-text search over transcripts and side chats (search.ts), on this host or every
// host at once (peers answer for themselves; their results are merged here).
import type { ServerResponse } from 'node:http';
import { hostName } from '../host.ts';
import { HttpError, readJson, send } from '../http.ts';
import type { Peers } from '../peers.ts';
import { peerUrlAllowed } from '../peerUrl.ts';
import { type SearchParams, combineResponses } from '../search.ts';
import { TOOK_TOO_LONG, type Elsewhere } from '../hosts/elsewhere.ts';
import type { PortableService } from '../portable/service.ts';
import type { SearchIndexer } from '../search.ts';
import { route, type Audit, type Ctx, type Route } from './router.ts';

/** Query params for /api/search and /api/search/all. Values are only ever bound parameters downstream. */
function searchParams(url: URL): SearchParams {
  const scope = url.searchParams.get('in');
  const num = (k: string) => {
    const n = Number(url.searchParams.get(k));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  return {
    q: (url.searchParams.get('q') ?? '').slice(0, 500),
    scope: scope === 'transcripts' || scope === 'chats' ? scope : 'all',
    role: url.searchParams.get('role') ?? undefined,
    project: url.searchParams.get('p') ?? undefined,
    host: url.searchParams.get('h') ?? undefined,
    model: url.searchParams.get('m') ?? undefined,
    limit: num('limit'),
    offset: num('offset'),
    from: num('from'),
    to: num('to'),
    order: url.searchParams.get('sort') === 'recent' ? 'recent' : undefined,
  };
}

export type SearchRouteDeps = {
  audit: Audit;
  portable: PortableService;
  search: SearchIndexer;
  peers: Peers;
  elsewhere?: Pick<Elsewhere, 'search'>;
};

/** Aborted when whoever asked is gone before the answer: the page closed, or asked for something else. */
function gone(res: ServerResponse): AbortSignal {
  const asker = new AbortController();
  const left = () => res.writableFinished || asker.abort();
  if (res.destroyed) left();
  else res.once('close', left);
  return asker.signal;
}

/** Runs a search for this request; without an answer when nobody is there to get it. */
const searching = (run: (c: Ctx, signal: AbortSignal) => Promise<unknown>) => async (c: Ctx) => {
  const signal = gone(c.res);
  try {
    return await run(c, signal);
  } catch (err) {
    if (!signal.aborted) throw err;
  }
};

type Found = Awaited<ReturnType<SearchIndexer['search']>>;
type Part = { host: string; body?: Found; error?: string };

/**
 * The first `needed` results of one source, whatever it gives at once. Every source supplies the
 * ordered prefix the global page needs: the global offset on each would lose or repeat sessions.
 */
async function prefix(needed: number, get: (page: { limit: number; offset: number }) => Promise<Found>): Promise<Found> {
  let body: Found | undefined;
  const results: Found['results'] = [];
  do {
    body = await get({ limit: Math.min(50, needed - results.length), offset: results.length });
    results.push(...body.results);
    if (!body.results.length || results.length >= body.total) break;
  } while (results.length < needed);
  return { ...body, results };
}

const pageOf = (params: SearchParams) => {
  const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 20)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  return { limit, offset, needed: offset + limit };
};

export function searchRoutes({ audit, portable, search, peers, elsewhere }: SearchRouteDeps): Route[] {
  /** The sessions on this House's other hosts, each host's own answer. Their side chats are kept here. */
  const there = async (params: SearchParams, needed: number, lineage: string | null): Promise<Part[]> => {
    if (params.scope === 'chats' || !elsewhere) return [];
    const first = await elsewhere.search({ ...params, limit: Math.min(50, needed), offset: 0 }, lineage);
    return Promise.all(
      first.map(async (part) => {
        if (!part.body || part.body.results.length >= needed || part.body.results.length >= part.body.total) return part;
        const rest = await prefix(needed, async (page) => {
          if (!page.offset) return part.body!;
          const next = (await elsewhere.search({ ...params, ...page, host: part.host }, lineage)).find((p) => p.host === part.host);
          return next?.body ?? { ...part.body!, results: [] };
        });
        return { host: part.host, body: rest };
      }),
    );
  };
  return [
    route('GET', /^\/api\/search\/status$/, async ({ res }) => send(res, 200, await search.status())),
    route('GET', /^\/api\/search$/, searching(async ({ res, url }, signal) => {
      // ?lineage=<ref>: across every conversation that ref's lineage holds (forks, continuations in other agents).
      const lineage = url.searchParams.get('lineage');
      if (lineage && !/^[\w:.-]{1,80}$/.test(lineage)) throw new HttpError(400, 'invalid lineage');
      const params = searchParams(url);
      const refs = lineage ? { refs: await portable.lineageKeys(lineage) } : {};
      const { limit, offset, needed } = pageOf(params);
      const far = await there({ ...params, scored: true }, needed, lineage);
      if (!far.length) return send(res, 200, await search.search({ ...params, ...refs }, signal));
      const here = await prefix(needed, (page) => search.search({ ...params, ...refs, ...page, scored: true }, signal));
      return send(res, 200, combineResponses([{ host: hostName(), body: here }, ...far], { offset, limit, order: params.order ?? 'best' }));
    })),
    route('GET', /^\/api\/search\/all$/, searching(async ({ res, url }, signal) => {
      // Hub fan-out: our own results plus every peer's, merged. A peer that is
      // offline or errors becomes a note in the response, never a failed search.
      const params = searchParams(url);
      const { limit, offset, needed } = pageOf(params);
      const selected = (host: string) => !params.host || host.toLowerCase().includes(params.host.toLowerCase());
      const recent = (page: { limit: number; offset: number }): SearchParams => ({ ...params, ...page, host: undefined, order: 'recent' });
      const far = there({ ...params, order: 'recent' }, needed, null);
      const parts: Part[] = await Promise.all([
        ...(selected(hostName()) ? [prefix(needed, (page) => search.search(recent(page), signal)).then((body) => ({ host: hostName(), body }))] : []),
        ...peers.list().filter((peer) => selected(peer.name)).map(async (peer) => {
          if (!peer.online || !peerUrlAllowed(peer.url)) return { host: peer.name, error: 'offline' };
          try {
            const body = await prefix(needed, async (page) => {
              const p = recent(page);
              const qs = new URLSearchParams();
              for (const [k, v] of Object.entries({ q: p.q, in: p.scope, role: p.role, p: p.project, m: p.model, limit: p.limit, offset: p.offset, from: p.from, to: p.to, sort: 'recent' })) {
                if (v !== undefined && v !== 'all') qs.set(k, String(v));
              }
              const r = await fetch(`${peer.url}/api/search?${qs}`, {
                headers: peer.token ? { authorization: `Bearer ${peer.token}` } : {},
                signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
                redirect: 'manual',
              });
              if (!r.ok) throw new Error(`http ${r.status}`);
              return await r.json();
            });
            return { host: peer.name, body };
          } catch (err) { return { host: peer.name, error: (err as Error)?.name === 'TimeoutError' ? TOOK_TOO_LONG : 'unreachable' }; }
        }),
      ]);
      return send(res, 200, combineResponses([...parts, ...(await far)], { offset, limit }));
    })),
    route('POST', /^\/api\/search\/rebuild$/, async ({ req, res }) => {
      void search.rebuild().catch((err) => console.error('search rebuild failed:', err));
      audit(req, 'search.rebuild');
      return send(res, 200, await search.status());
    }),
    route('POST', /^\/api\/search\/enabled$/, async ({ req, res }) => {
      const on = (await readJson(req)).enabled === true;
      await search.setEnabled(on);
      audit(req, on ? 'search.enable' : 'search.disable');
      return send(res, 200, await search.status());
    }),
  ];
}
