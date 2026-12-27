// A standing yes is seen when ah uses it, and can be taken back (docs/spec/02-sessions.md, SES-2):
// the line in the conversation, the list, `ah trust` and what a removal does, on a real host.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http as request, signIn, sleep, startAh, until, type Ah } from './helpers.ts';
import { bedDir } from './fake-agents.ts';
import { startHouse } from './hosts-bed.ts';
import { DEFAULT_PRESETS } from '../server/config.ts';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));
const command = `${process.execPath} ${fileURLToPath(new URL('./fixtures/asks-then-writes.js', import.meta.url))}`;
const claude = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
// Named Claude Code, whose conversations ah finds by that name; it asks either question.
const asker = {
  id: 'claude', name: 'Asker', command, match: '^node$', feed: 'claude',
  trust: { pattern: `${claude.trust!.pattern}|Trust this folder\\? Codex can`, accept: `${claude.trust!.accept}|^Trust and continue` },
  spaceContext: { addDirArgs: claude.spaceContext!.addDirArgs },
};

const bed = bedDir();
let first: Ah;
let ah: Ah;
let you: string;
const host = () => startAh({ idleAfter: 1, spaces: { root: join(bed.dir, 'spaces') }, presets: [asker] }, bed.dir);
type As = { body?: unknown; token?: string; cookie?: string };
// (Node sends a DELETE's body with no length of its own, which no server reads.)
const sized = (o: As) => (o.body === undefined ? {} : { headers: { 'content-length': String(Buffer.byteLength(JSON.stringify(o.body))) } });
const http = (method: string, path: string, o: As = {}) => request(ah, method, path, { ...sized(o), ...(o.token ? o : { cookie: you, ...o }) });
const cli = (...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((done) =>
    execFile(process.execPath, [CLI, ...args], { env: { ...ah.env, AH_PORT: String(ah.port) } }, (e, out, err) => done({ code: e ? Number(e.code ?? 1) : 0, out, err })));

before(async () => {
  first = ah = await host();
  you = await signIn(ah, 'Your laptop');
});
after(() => cleanup(first));

type Session = { uid: string; id: string };
function repo(name: string): string {
  const dir = join(bed.dir, 'files', name);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { stdio: 'pipe' });
  return realpathSync(dir);
}
async function start(cwd: string, o: Record<string, unknown> = {}): Promise<Session> {
  const r = await http('POST', '/api/windows', { body: { preset: 'claude', cwd, worktree: false, trust: true, ...o } });
  assert.equal(r.status, 201, r.body);
  return r.json();
}
const view = async (s: Session) => (await http('GET', '/api/state')).json().windows.find((w: any) => w.uid === s.uid);
const screen = (s: Session) => ah.tmux('capture-pane', '-p', '-J', '-t', s.id);
const asking = (s: Session) => until(async () => (await view(s))?.ask?.options?.length && view(s), 20_000, 'asking');
async function leftToYou(s: Session, what: string) {
  await asking(s);
  await sleep(2500);
  assert.doesNotMatch(screen(s), /READY/, what);
}
async function yes(s: Session, label = 'Trust and continue') {
  const key = (await asking(s)).ask.options.find((o: any) => o.label === label).key;
  const r = await http('POST', `/api/sessions/${s.uid}/choose`, { body: { key } });
  assert.equal(r.status, 200, r.body);
  await until(() => screen(s).includes('READY'), 20_000, 'your yes');
}
const talking = (s: Session) => until(async () => (await view(s))?.harnessId && view(s), 20_000, 'its conversation');
const feed = async (s: Session) => (await http('GET', `/api/sessions/${s.uid}/feed`)).json().entries as any[];
const lines = (entries: any[]) => entries.flatMap((e) => e.parts.filter((p: any) => p.type === 'notice').map((p: any) => p.text));
const list = async () => (await http('GET', '/api/trust')).json() as { host: string; trusted: any[] };

const LINE = 'Agent House trusted this folder: you’ve trusted it before.';

test("the conversation says it once where ah gave your yes, first of all, and it's no message, unread or notification", async () => {
  const app = repo('seen');
  const one = await start(app);
  await yes(one);
  await talking(one);
  assert.deepEqual(lines(await feed(one)), [], 'your own yes needs no line');

  const two = await start(app);
  const w = await talking(two);
  const entries = await until(async () => { const e = await feed(two); return e.length >= 2 && e; }, 10_000, 'its first words');
  assert.deepEqual(entries[0].parts.map((p: any) => [p.type, p.kind, p.text]), [['notice', 'info', LINE], ['text', undefined, 'Start the fixture']]);
  assert.deepEqual(lines(entries), [LINE]);
  assert.deepEqual((await http('GET', `/api/sessions/${two.uid}/feed/prompts`)).json().prompts.map((p: any) => p.text), ['Start the fixture']);
  assert.deepEqual((await http('GET', '/api/state')).json().notices?.items ?? [], []);
  const kept = await view(two);
  assert.equal(kept.unread ?? false, (await view(one)).unread ?? false);
  // Nothing of it is the agent's.
  const dir = join(ah.env.CLAUDE_CONFIG_DIR!, 'projects');
  const all = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith(`${w.harnessId}.jsonl`));
  assert.equal(all.length, 1);
  assert.doesNotMatch(readFileSync(join(dir, all[0]), 'utf8'), /Agent House/);
});

test("a Space's folder says which Space; the list has both, from which device, and Remove makes the next session ask", async () => {
  assert.equal((await http('POST', '/api/spaces', { body: { name: 'Shop' } })).status, 201);
  const app = repo('listed');
  const inShop = { space: 'Shop' };
  // Each one's conversation found before the next starts in the same folder: which is whose is told by when.
  for (const [o, label] of [[{}, undefined], [inShop, 'Yes, add it']] as const) {
    const s = await start(app, o);
    await yes(s, label);
    await talking(s);
  }
  const running = await start(app, inShop);
  await talking(running);
  await until(async () => (await feed(running)).length >= 2, 10_000, 'its first words');
  assert.deepEqual(lines(await feed(running)), ['Agent House trusted the folder of the Space Shop: you’ve trusted it before.']);

  const now = Date.now() / 1000;
  const shop = realpathSync(join(bed.dir, 'spaces', 'Shop'));
  const mine = (await list()).trusted.filter((t) => [app, shop].includes(t.path));
  assert.deepEqual(mine.map((t) => [t.kind, t.name, t.path, t.how, t.by]).sort(), [['project', 'listed', app, 'yes', 'Your laptop'], ['space', 'Shop', shop, 'yes', 'Your laptop']]);
  for (const t of mine) assert.ok(Math.abs(now - t.at) < 120, `${t.at}`);

  const taken = await http('DELETE', '/api/trust', { body: { path: shop } });
  assert.equal(taken.status, 200, taken.body);
  assert.deepEqual(taken.json().forgotten.map((t: any) => t.kind), ['space']);
  assert.match(screen(running), /READY/);
  assert.equal((await view(running)).agent, 'claude', 'the one running goes on');
  await leftToYou(await start(app, inShop), 'the Space taken back');
  const again = await start(app);
  await until(() => screen(again).includes('READY'), 20_000, 'the project still known');
  assert.equal((await http('DELETE', '/api/trust', { body: { path: shop } })).status, 404);
});

test('ah trust lists and forgets, by a folder inside too; nothing adds one, and it stays forgotten after a restart', async () => {
  const app = repo('by-cli');
  await yes(await start(app));
  mkdirSync(join(app, 'web'));
  const listed = await cli('trust');
  assert.equal(listed.code, 0, listed.err);
  assert.match(listed.out, /^project .*by-cli {2}since .* on Your laptop$/m);
  assert.ok(JSON.parse((await cli('trust', '--json')).out).some((t: any) => t.path === app));

  // No way in: not a command, a method, nor words that look like one.
  const before = (await list()).trusted.length;
  for (const sub of ['add', 'yes', app]) assert.equal((await cli('trust', sub, app)).code, 1, sub);
  for (const method of ['POST', 'PUT', 'PATCH']) assert.ok((await http(method, '/api/trust', { body: { path: app, kind: 'project' } })).status >= 400, method);
  assert.equal((await list()).trusted.length, before);
  assert.equal((await http('DELETE', '/api/trust', { body: { path: 'by-cli' } })).json().code, 'invalid_path');

  const wrong = await cli('trust', 'forget', app, '--space');
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /haven’t trusted/);
  const gone = await cli('trust', 'forget', join(app, 'web'));
  assert.equal(gone.code, 0, gone.err);
  assert.match(gone.out, /by-cli \(project\) isn't trusted any more/);
  await leftToYou(await start(app), 'taken back');
  await ah.stop();
  first.next = ah = await host();
  assert.ok(!(await list()).trusted.some((t) => t.path === app));
  await leftToYou(await start(app), 'and after a restart');
});

test('another project at the path of one you trust asks, and says why; the first one is listed, and yours to take back', async () => {
  const app = repo('moved');
  await yes(await start(app));
  const listed = async () => (await list()).trusted.filter((t) => t.path === app);
  assert.deepEqual((await listed()).map((t) => t.away), [undefined]);
  renameSync(app, `${app}-first`);
  repo('moved');
  const second = await start(app);
  assert.equal((await asking(second)).ask.gate.another, true);
  assert.deepEqual((await listed()).map((t) => t.away), [true]);
  assert.match((await cli('trust')).out, /moved \(not at this path now\)/);
  // The first is back: known, nothing asked.
  renameSync(app, `${app}-second`);
  renameSync(`${app}-first`, app);
  const back = await start(app);
  await until(() => screen(back).includes('READY'), 20_000, 'back at its path');
  renameSync(app, `${app}-first`);
  renameSync(`${app}-second`, app);
  assert.equal((await http('DELETE', '/api/trust', { body: { path: app } })).status, 200);
  assert.deepEqual(await listed(), []);
  const third = await asking(await start(app));
  assert.equal(third.ask.gate.another, undefined, 'nothing is known of that path any more');
});

test('on another machine of the House it is that machine’s own list, with your device there, and its conversation says it here', async () => {
  const house = await startHouse({ farPresets: () => [asker], auth: true });
  try {
    const { hub, far, farId, farProject } = house;
    const cookie = await signIn(hub, 'Your phone · Safari');
    const at = async (path: string) => (await request(hub, 'GET', path, { cookie })).json();
    const there = async () => {
      const r = await request(hub, 'POST', '/api/windows', { cookie, body: { preset: 'claude', cwd: farProject, trust: true, worktree: false, placement: { hostId: farId } } });
      assert.equal(r.status, 201, r.body);
      return r.json().uid as string;
    };
    const seen = async (uid: string) => (await at('/api/state')).windows.find((w: any) => w.uid === uid);
    const one = await there();
    await until(async () => (await seen(one))?.ask?.gate?.kind === 'trust', 20_000, 'asking');
    assert.equal((await request(hub, 'POST', `/api/sessions/${one}/choose`, { cookie, body: { key: '1' } })).status, 200);
    await until(async () => (await seen(one))?.harnessId, 20_000, 'your yes');
    const two = await there();
    await until(async () => (await seen(two))?.harnessId, 20_000, 'ah’s');
    const entries = await until(async () => { const e = (await at(`/api/sessions/${two}/feed`)).entries; return e?.length && e; }, 10_000, 'its conversation');
    assert.deepEqual(lines(entries), [LINE]);
    const own = (await request(far, 'GET', '/api/trust')).json().trusted;
    assert.deepEqual(own.map((t: any) => [t.path, t.by]), [[realpathSync(farProject), 'Your phone · Safari']]);
    assert.deepEqual((await at('/api/trust')).trusted, []);
  } finally {
    await house.close();
  }
});
