// Claude Code's question about a Space's own folder (docs/spec/17-spaces.md, SPC-4) on a real host:
// yours once in a Space; after your yes ah answers it in that Space's later sessions, and there alone.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { asOwner, cleanup, http as request, signIn, sleep, startAh, until, type Ah } from './helpers.ts';
import { bedDir, fakePresets } from './fake-agents.ts';
import { identityOf } from './hosts-bed.ts';
import { DEFAULT_PRESETS } from '../server/config.ts';

const claude = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
const FIXTURE = fileURLToPath(new URL('./fixtures/added-folder.js', import.meta.url));
const adder = { id: 'adder', name: 'Adder', command: `${process.execPath} ${FIXTURE}`, resume: `${process.execPath} ${FIXTURE} --continue`, match: '^node$', questions: 'claude', trust: claude.trust, spaceContext: { addDirArgs: claude.spaceContext!.addDirArgs } };

const bed = bedDir();
const files = join(bed.dir, 'files');
let first: Ah;
let ah: Ah;
let you: string;
const host = () => startAh({ idleAfter: 1, spaces: { root: join(bed.dir, 'spaces') }, presets: [...fakePresets(bed.bin), adder] }, bed.dir);
const http = (method: string, path: string, o: { body?: unknown; headers?: Record<string, string>; token?: string } = {}) =>
  request(ah, method, path, o.headers ? { token: ah.localToken(), ...o } : o.token ? o : { cookie: you, ...o });

before(async () => {
  first = ah = await host();
  you = await signIn(ah);
});
after(() => cleanup(first));

type Session = { uid: string; id: string };
const space = async (name: string) => {
  const r = await http('POST', '/api/spaces', { body: { name } });
  assert.equal(r.status, 201, r.body);
  return join(bed.dir, 'spaces', name);
};
function project(name: string, asks?: string): string {
  const dir = join(files, name);
  mkdirSync(dir, { recursive: true });
  if (asks !== undefined) writeFileSync(join(dir, '.asks'), asks);
  return dir;
}
/** Started in a Space as New session does, the checkbox on unless said. */
async function start(name: string, o: Record<string, unknown> = {}, headers?: Record<string, string>): Promise<Session> {
  const r = await http('POST', '/api/windows', { body: { preset: 'adder', cwd: project('work'), worktree: false, trust: true, space: name, ...o }, headers });
  assert.equal(r.status, 201, r.body);
  return r.json();
}
const windows = async () => (await http('GET', '/api/state')).json().windows as any[];
const view = async (s: { uid: string }) => (await windows()).find((w) => w.uid === s.uid);
const screen = (s: Session) => ah.tmux('capture-pane', '-p', '-J', '-t', s.id);
const asking = (s: Session) => until(async () => { const w = await view(s); return w?.ask?.options?.some((o: any) => o.label === 'Yes, add it') && w; }, 20_000, 'asking');
const added = (s: Session, what: string) => until(() => screen(s).includes('ADDED'), 20_000, what);
/** The question is up, and a while later still is: nobody answered it. */
async function leftToYou(s: Session, what: string) {
  await asking(s);
  await sleep(2500);
  assert.doesNotMatch(screen(s), /ADDED|WITHOUT/, what);
  assert.match(screen(s), /Yes, add it/, what);
}
const choose = async (s: Session, label: string, o: { headers?: Record<string, string>; token?: string } = {}) => {
  const key = (await asking(s)).ask.options.find((x: any) => x.label === label).key;
  const r = await http('POST', `/api/sessions/${s.uid}/choose`, { body: { key }, ...o });
  assert.equal(r.status, 200, r.body);
};
const yes = async (s: Session) => {
  await choose(s, 'Yes, add it');
  await added(s, 'your yes');
};
async function chiefUp() {
  const r = await http('POST', '/api/windows', { body: { preset: 'claude', cwd: bed.project } });
  assert.equal(r.status, 201, r.body);
  const chief = await until(async () => (await windows()).find((w) => w.uid === r.json().uid && w.harnessId), 15_000, 'the Chief up');
  assert.equal((await http('PUT', `/api/sessions/${chief.uid}/supervision`, { body: { role: 'chief' } })).status, 200);
  return { chief, as: await identityOf(ah, chief.uid, you) };
}

test("a Space's folder is asked about once: your yes holds for its later sessions, workers too, and for no other Space", async () => {
  await space('Shop');
  await space('Yard');
  const one = await start('Shop');
  await leftToYou(one, 'a Space you never said yes in');
  const beside = await start('Shop');
  await asking(beside);
  await yes(one);
  await added(beside, 'the other one waiting there');
  const { chief, as } = await chiefUp();
  await Promise.all([
    added(await start('Shop', { cwd: project('other') }), 'in another project'),
    added(await start('Shop', { supervision: { role: 'worker', managedBy: chief.uid } }, as), 'a worker'),
    leftToYou(await start('Yard'), 'another Space'),
    leftToYou(await start('Shop', { trust: undefined }), 'the checkbox off'),
  ]);
  // The project it was said in isn't known by it: that question is another.
  const db = new DatabaseSync(join(bed.dir, 'state', 'ah', 'ah.db'), { readOnly: true, timeout: 5000 });
  try {
    assert.deepEqual(db.prepare('SELECT folder FROM "TrustedSpace"').all().map((r) => r.folder), [realpathSync(join(bed.dir, 'spaces', 'Shop'))]);
    assert.deepEqual(db.prepare('SELECT project FROM "TrustedProject"').all(), []);
  } finally {
    db.close();
  }
});

test('a no is no yes, and with the checkbox off your yes counts too', async () => {
  await space('Nay');
  const one = await start('Nay');
  await choose(one, 'No, start without it');
  await until(() => screen(one).includes('WITHOUT'), 10_000, 'your no');
  const two = await start('Nay', { trust: undefined });
  await leftToYou(await start('Nay'), 'after a no');
  await yes(two);
  await added(await start('Nay'), 'after your yes');
});

/** Each `way` answers a session in a Space of its own: that one goes on, and the Space's next session asks. */
const makesNothingKnown = (ways: Record<string, (s: Session) => Promise<unknown>>, o: Record<string, unknown> = {}, as?: Record<string, string>) =>
  Promise.all(Object.entries(ways).map(async ([how, answer]) => {
    await space(`By ${how}`);
    const one = await start(`By ${how}`, o, as);
    await asking(one);
    await answer(one);
    await added(one, `${how}: that one goes on`);
    await leftToYou(await start(`By ${how}`), how);
  }));
const send = (s: Session, o: object) => http('POST', `/api/sessions/${s.uid}/send`, { body: { text: '2' }, ...o }).then((r) => assert.equal(r.status, 200, r.body));

// (No Chief here: its wake-ups are jobs too, and with many workers waiting they'd hold up this one.)
test("a yes that doesn't say it's yours makes nothing known: the CLI's, an API token's, a job's, keys put in with tmux, plain Approve", async () => {
  const token = (await request(ah, 'POST', '/api/auth/tokens', { ...(await asOwner(ah)), body: { name: 'script' } })).json().token as string;
  assert.ok(token);
  await makesNothingKnown({
    cli: (s) => choose(s, 'Yes, add it', { token: ah.localToken() }),
    said: (s) => send(s, { token: ah.localToken() }),
    script: (s) => choose(s, 'Yes, add it', { token }),
    keys: async (s) => ah.tmux('send-keys', '-t', s.id, 'Down', 'Enter'),
    job: async (s) => {
      const made = await http('POST', '/api/jobs', { body: { name: 'Two', action: { kind: 'send', target: s.uid, text: '2' }, trigger: { kind: 'manual' } } });
      assert.equal(made.status, 201, made.body);
      assert.ok((await http('POST', `/api/jobs/${made.json().id}/run`, { body: {} })).status < 300);
    },
  });
  // A notification's, `ah approve`'s: refused, nothing typed.
  await space('Approved');
  const one = await start('Approved');
  assert.equal((await asking(one)).answerable, false);
  for (const o of [{}, { token: ah.localToken() }]) assert.equal((await http('POST', `/api/sessions/${one.uid}/answer`, { body: { answer: 'approve' }, ...o })).status, 400);
  await leftToYou(one, 'approve typed nothing');
});

test("another session's yes makes nothing known: on the request, as a message, in the terminal, by plain Approve", async () => {
  const { chief, as } = await chiefUp();
  let ws!: WebSocket;
  await makesNothingKnown({
    session: (s) => choose(s, 'Yes, add it', { headers: as }),
    words: (s) => send(s, { headers: as }),
    terminal: async (s) => {
      // As wide as the stand-in's screen was captured. A window opened while a terminal is gets its size, and in a wider
      // one the question's top edge doesn't reach across: ah can't tell that all of it is in sight, and offers no yes.
      ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${s.id}?cols=80&rows=24&device=test`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}`, authorization: `Bearer ${ah.localToken()}`, ...as } });
      await new Promise((ok, no) => ws.once('message', ok).once('error', no));
      ws.send(JSON.stringify({ t: 'i', d: '\x1b[B' }));
      ws.send(JSON.stringify({ t: 'i', d: '\r' }));
      await added(s, 'by its terminal');
    },
  }, { supervision: { role: 'worker', managedBy: chief.uid } }, as);
  // Open until here, so that a next session always starts beside it, not once in a while.
  ws.close();
  await space('Refused');
  const one = await start('Refused', { supervision: { role: 'worker', managedBy: chief.uid } }, as);
  await asking(one);
  assert.equal((await http('POST', `/api/sessions/${one.uid}/answer`, { body: { answer: 'approve' }, headers: as })).status, 400);
  await leftToYou(one, 'its approve typed nothing');
});

test("only the Space's own folder is answered for, and only a yes to it is kept: whatever else the question names is yours", async () => {
  const shop = await space('Known');
  const other = await space('Unknown');
  await yes(await start('Known'));
  const elsewhere = project('elsewhere');
  const asked: Record<string, string> = {
    above: join(shop, '..'), inside: join(shop, 'memory'), root: '/', longer: `${shop} 2`, cut: shop.slice(0, -1), 'on two lines': `${shop.slice(0, -2)}\n ${shop.slice(-2)}`,
    'and more': `${shop}\n ${elsewhere}`, project: elsewhere, 'another Space': other, short: '~/spaces/Known', 'a dot path out': `${shop}/../Unknown`,
  };
  mkdirSync(`${shop} 2`, { recursive: true });
  // Two halves, so that the machine isn't asked for eleven agents at once.
  const all = Object.entries(asked);
  for (const some of [all.slice(0, 6), all.slice(6)]) {
    await Promise.all(some.map(async ([how, path], i) => leftToYou(await start('Known', { cwd: project(`asks-${how.replaceAll(' ', '-')}-${i}`, path) }), how)));
  }
  // Your yes to another folder says nothing of this Space's.
  const odd = await start('Unknown', { cwd: project('asks-odd', elsewhere) });
  await yes(odd);
  await leftToYou(await start('Unknown'), 'after a yes to another folder');
});

test("only a session ah started in that Space: one that isn't in it, was moved into it, or runs what somebody typed, asks", async () => {
  const dir = await space('Mine');
  await space('Next');
  await yes(await start('Mine'));
  // In no Space, and in another: the screen says it's Mine's folder.
  await leftToYou(await start('', { cwd: project('says-mine', dir), space: '', extraArgs: `--add-dir ${JSON.stringify(dir)}` }), 'in no Space');
  await leftToYou(await start('Next', { cwd: project('says-mine-too', dir) }), 'in another');
  // Moved into Mine after it started: ah never gave it Mine's folder.
  const moved = await start('Next', { cwd: project('moved', dir) });
  await asking(moved);
  assert.ok((await http('PUT', `/api/sessions/${moved.uid}/space`, { body: { space: 'Mine' } })).status < 300);
  await leftToYou(moved, 'moved into it');
});

test('it holds through a rename and a restart; a Space deleted, or whose folder is another, is asked about again', async () => {
  await space('Kept');
  await space('Gone');
  const swapped = await space('Swapped');
  for (const name of ['Kept', 'Gone', 'Swapped']) await yes(await start(name));
  assert.equal((await http('PUT', '/api/spaces/Kept/name', { body: { name: 'Renamed' } })).status, 200);
  await added(await start('Renamed'), 'after a rename');
  // Another Space may take the name it had: its folder is its own.
  await space('Kept');
  await leftToYou(await start('Kept'), 'a new Space by the old name');

  assert.equal((await http('POST', '/api/spaces/remove', { body: { name: 'Gone' } })).status, 200);
  assert.equal((await http('POST', '/api/spaces/restore', { body: { name: 'Gone' } })).status, 200);
  await leftToYou(await start('Gone'), 'deleted and brought back');

  renameSync(swapped, `${swapped}-old`);
  mkdirSync(swapped);
  await leftToYou(await start('Swapped'), 'another folder in its place');

  // Its folder deleted by hand, and the Space made anew.
  const anew = await space('Anew');
  await yes(await start('Anew'));
  rmSync(anew, { recursive: true });
  await space('Anew');
  await leftToYou(await start('Anew'), 'a new Space on an old path');

  await ah.stop();
  first.next = ah = await host();
  await added(await start('Renamed'), 'after a restart');
  await leftToYou(await start('Gone'), 'still not');
});

test("a key lost while Claude Code starts is pressed again, and an Enter never lands on No", async () => {
  await space('Early');
  await yes(await start('Early'));
  // Of ah's arrow and Enter: the arrow lost, both, and more than one try's.
  await Promise.all([1, 2, 3].map(async (n) => {
    const cwd = project(`loses-${n}`);
    writeFileSync(join(cwd, '.loses'), String(n));
    const s = await start('Early', { cwd });
    await until(() => /ADDED|WITHOUT/.test(screen(s)), 20_000, `${n} lost: answered`);
    assert.match(screen(s), /ADDED/, `${n} lost`);
  }));
});

test('a session resumed asks again, and ah answers there too when the checkbox was on', async () => {
  await space('Back');
  await yes(await start('Back'));
  const on = await start('Back');
  await added(on, 'known');
  const off = await start('Back', { trust: undefined });
  await yes(off);
  for (const s of [on, off]) assert.ok((await http('DELETE', `/api/windows/${s.id}`)).status < 300);
  const again = async (s: Session) => {
    await until(async () => !(await view(s)), 10_000, 'ended');
    const r = await http('POST', `/api/sessions/${s.uid}/resume`, { body: {} });
    assert.ok(r.status < 300, r.body);
    return { uid: s.uid, id: (await until(() => view(s), 10_000, 'back')).id };
  };
  await added(await again(on), 'on');
  await leftToYou(await again(off), 'off');
});
