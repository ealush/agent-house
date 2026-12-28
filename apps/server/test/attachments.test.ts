// Where a message's files are, as its session goes from machine to machine (web/attachments.tsx;
// docs/spec/20-one-house.md, HSE-9). The page's own modules, through Vite; the machines are files by path.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import type { Attachment } from '../web/attachmentText.ts';
import type { HostApi } from '../web/api.ts';
import { until } from './helpers.ts';

let vite: ViteDevServer;
let page: typeof import('../web/attachments.tsx') & typeof import('../web/findAttachments.ts');
let api: typeof import('../web/api.ts');
const fetched = globalThis.fetch;
before(async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  vite = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  page = { ...(await vite.ssrLoadModule('/web/attachments.tsx')), ...(await vite.ssrLoadModule('/web/findAttachments.ts')) } as typeof page;
  api = (await vite.ssrLoadModule('/web/api.ts')) as typeof api;
});
after(() => ((globalThis.fetch = fetched), vite?.close()));

/** What each machine has, by path; '' is the ah itself. */
let disks: Record<string, Map<string, string>>;
/** Reads that wait to be let go. */
let held: Array<() => void> | null;
let reads: string[];
let list: Attachment[];
const edit = (f: (l: Attachment[]) => Attachment[]) => void (list = f(list));
beforeEach(() => {
  disks = { '': new Map(), A: new Map(), B: new Map() };
  held = null;
  reads = [];
  list = [];
  globalThis.fetch = (async (url: string) => {
    const q = new URL(url, 'http://desk').searchParams;
    const at = q.get('host') ?? '';
    reads.push(`${at}:${q.get('path')}`);
    if (held) await new Promise<void>((go) => held!.push(go));
    if (!disks[at]) return Response.json({ error: 'away' }, { status: 503 });
    const body = disks[at].get(q.get('path')!);
    return body === undefined ? Response.json({ error: 'no such file' }, { status: 404 }) : new Response(body);
  }) as typeof fetch;
});
/** A client for a machine that takes uploads, each under a path of its own there. */
const on = (machine: string): HostApi => ({
  ...api.onHost(api.api, machine),
  upload: async (f: File) => {
    const path = `/${machine || 'hub'}/${f.name}`;
    disks[machine].set(path, await f.text());
    return path;
  },
});
const note = (): Attachment => ({ id: 900 + Math.floor(Math.random() * 1e6), name: 'plan.md', image: false, path: '/hub/plan.md', on: '', token: 'plan.md' });
const settled = () => until(async () => list.length && list.every((f) => f.path), 2000, 'settled');

test('moved on again before its files arrived, they come from where they are', async () => {
  disks[''].set('/hub/plan.md', 'the plan');
  list = [note()];
  held = [];
  page.moveAttachments(on('A'), list, edit);
  assert.deepEqual([list[0].on, list[0].path], ['A', undefined]);
  page.moveAttachments(on('B'), list, edit);
  for (const go of held) go();
  held = null;
  await settled();
  assert.deepEqual(reads, [':/hub/plan.md', ':/hub/plan.md']);
  assert.deepEqual([list[0].on, list[0].path, disks.B.get('/B/plan.md')], ['B', '/B/plan.md', 'the plan']);
  // From there on, it's that one it's on.
  page.moveAttachments(on('A'), list, edit);
  await settled();
  assert.deepEqual([reads.at(-1), list[0].path], ['B:/B/plan.md', '/A/plan.md']);
});

test('moved back before they arrived, they never left', async () => {
  disks[''].set('/hub/plan.md', 'the plan');
  list = [note()];
  held = [];
  page.moveAttachments(on('A'), list, edit);
  page.moveAttachments(on(''), list, edit);
  assert.deepEqual([list[0].on, list[0].path, list[0].progress], ['', '/hub/plan.md', undefined]);
  for (const go of held) go();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([list[0].on, list[0].path], ['', '/hub/plan.md'], 'what was on its way says nothing any more');
});

test('a draft written before its session moved: its files are found where they are, and put where it is', async () => {
  disks[''].set('/hub/plan.md', 'the plan');
  disks.B.set('/B/there.md', 'here already');
  const back = page.uploadedAttachments([{ path: '/hub/plan.md', name: 'plan.md', image: false }, { path: '/B/there.md', name: 'there.md', image: false }, { path: '/x/lost.md', name: 'lost.md', image: false }], on('B'), 'B');
  list = back;
  await page.findAttachments(on('B'), back, ['', 'A', 'B'], edit);
  await settled();
  assert.deepEqual(list.map((f) => [f.on, f.path]), [['B', '/B/plan.md'], ['B', '/B/there.md'], ['B', '/x/lost.md']]);
  assert.equal(disks.B.get('/B/plan.md'), 'the plan');
});

test('a machine that’s away says nothing of what it has: the files stay as they were', async () => {
  disks[''].set('/away/plan.md', 'another’s');
  const back = page.uploadedAttachments([{ path: '/away/plan.md', name: 'plan.md', image: false }], api.onHost(api.api, 'gone'), 'gone');
  list = back;
  await page.findAttachments(api.onHost(api.api, 'gone'), back, ['', 'A'], edit);
  assert.deepEqual(list.map((f) => [f.on, f.path]), [['gone', '/away/plan.md']]);
  assert.deepEqual(reads, ['gone:/away/plan.md']);
});

test('moved on again while they were looked for: where it went last is where they go', async () => {
  disks[''].set('/hub/plan.md', 'the plan');
  const back = page.uploadedAttachments([{ path: '/hub/plan.md', name: 'plan.md', image: false }], on('A'), 'A');
  list = back;
  held = [];
  const looked = page.findAttachments(on('A'), back, ['', 'A', 'B'], edit);
  list = list.map((f) => ({ ...f, on: 'B' }));
  for (const go of held) go();
  held = null;
  await looked;
  assert.deepEqual(list.map((f) => [f.on, f.path]), [['B', '/hub/plan.md']]);
});
