import type { SessionRecord } from './registry.ts';

/**
 * Where a session's conversation came from, when ah carried it over from another one
 * (`ah.continued` meta). `kind` says what transferred: `portable` a reconstructed
 * record, `fork` a native copy, `migration` the transcript from another host.
 */
export type Continued = { linkId: string; fromUid: string | null; fromHarness: string; fromTitle: string; fromHost?: string; kind: 'resume' | 'fork' | 'portable' | 'import' | 'migration'; strategy: string; at: number };

export function continuedOf(r: Pick<SessionRecord, 'meta'>): Continued | null {
  const c = r.meta['ah.continued'] as Partial<Continued> | undefined;
  if (!c || typeof c.linkId !== 'string' || typeof c.fromHarness !== 'string' || typeof c.kind !== 'string') return null;
  return {
    linkId: c.linkId,
    fromUid: typeof c.fromUid === 'string' ? c.fromUid : null,
    fromHarness: c.fromHarness,
    fromTitle: typeof c.fromTitle === 'string' ? c.fromTitle : '',
    ...(typeof c.fromHost === 'string' ? { fromHost: c.fromHost } : {}),
    kind: c.kind,
    strategy: typeof c.strategy === 'string' ? c.strategy : '',
    at: typeof c.at === 'number' ? c.at : 0,
  };
}
