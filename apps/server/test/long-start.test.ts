// A start command longer than a terminal keeps for a shell that isn't reading yet (macOS: 1,024
// bytes, Linux: 4,096) arrives whole, however long the shell takes to start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bedDir, fakePresets, launch, windows } from './fake-agents.ts';
import { cleanup, http, startAh, until } from './helpers.ts';

test('a long start command reaches a shell that is slow to start, whole', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  mkdirSync(join(dir, 'home'), { recursive: true });
  for (const f of ['.bashrc', '.bash_profile', '.zshrc']) writeFileSync(join(dir, 'home', f), "sleep 2\nPS1='$ '\n");
  const out = join(dir, 'said');
  const save = join(dir, 'save.sh');
  writeFileSync(save, `printf %s "$1" > ${out}\n`);
  const said = 'x'.repeat(6000);
  const ah = await startAh({ auth: { mode: 'off' }, presets: [{ id: 'long', name: 'Long', command: `sh ${save} ${said}` }] }, dir);
  try {
    const r = await http(ah, 'POST', '/api/windows', { body: { preset: 'long', cwd: join(dir, 'home') } });
    assert.equal(r.status, 201, r.body);
    await until(() => existsSync(out) && readFileSync(out, 'utf8').length > 0, 10_000, 'it ran');
    assert.equal(readFileSync(out, 'utf8'), said);
  } finally {
    await cleanup(ah);
  }
});

/** Shells here are starting until there is a file `go` in their home; answers its path. */
function held(dir: string): string {
  mkdirSync(join(dir, 'home'), { recursive: true });
  for (const f of ['.bashrc', '.bash_profile']) writeFileSync(join(dir, 'home', f), "until [ -e ~/go ]; do read -t 0.1 nothing < <(sleep 1); done\nPS1='$ '\n");
  return join(dir, 'home', 'go');
}

test('into a shell that doesn’t come up: a line it would cut starts nothing, any other is typed as ever', { timeout: 90_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const go = held(dir);
  const save = join(dir, 'save.sh');
  writeFileSync(save, `printf %s "$2" > ${dir}/"$1"\n`);
  const words = { short: 'x'.repeat(100), kept: 'x'.repeat(3000), long: 'x'.repeat(6000) };
  const ah = await startAh({ auth: { mode: 'off' }, presets: Object.entries(words).map(([id, w]) => ({ id, name: id, command: `sh ${save} ${id} ${w}` })) }, dir);
  const start = async (preset: string) => {
    const at = Date.now();
    const r = await http(ah, 'POST', '/api/windows', { body: { preset, cwd: join(dir, 'home') } });
    return { r, took: Date.now() - at };
  };
  const said = (id: string) => (existsSync(join(dir, id)) ? readFileSync(join(dir, id), 'utf8') : null);
  try {
    const [short, kept, long] = await Promise.all(['short', 'kept', 'long'].map(start));
    assert.equal(short.r.status, 201, short.r.body);
    assert.ok(short.took < 8000, `a short line waits for nothing (${short.took} ms)`);
    assert.equal(long.r.status, 409, long.r.body);
    assert.equal(long.r.json().code, 'shell_not_ready');
    assert.match(long.r.json().error, /nothing was started/);
    // Of the one refused there's nothing left: no window, no record.
    const state = (await http(ah, 'GET', '/api/state')).json();
    assert.equal(state.windows.filter((w: { launch: string }) => w.launch === 'long').length, 0);
    assert.ok(!JSON.stringify(state.history).includes('long'), 'nothing of it in History');
    writeFileSync(go, '');
    await until(() => said('short'), 10_000, 'the short one ran');
    assert.equal(said('short'), words.short);
    // Linux keeps this one whole; macOS doesn't, so there it was refused too.
    if (process.platform === 'linux') {
      assert.equal(kept.r.status, 201, kept.r.body);
      await until(() => said('kept'), 10_000, 'the kept one ran');
      assert.equal(said('kept'), words.kept);
    } else assert.equal(kept.r.json().code, 'shell_not_ready');
    assert.equal(said('long'), null, 'nothing of the refused line ran');
    assert.equal((await start('long')).r.status, 201);
    await until(() => said('long'), 10_000, 'tried again, it ran');
    assert.equal(said('long'), words.long);
  } finally {
    writeFileSync(go, '');
    await cleanup(ah);
  }
});

test('a relaunch whose line is refused leaves the agent it was to replace running', { timeout: 90_000 }, async () => {
  const { dir, bin, project } = bedDir();
  const go = held(dir);
  writeFileSync(go, '');
  const presets = fakePresets(bin).map((p) => (p.id === 'claude' ? { ...p, resumeId: `PAD=${'x'.repeat(6000)} ${bin}/claude --resume {id}` } : p));
  const ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets }, dir);
  try {
    const w = await launch(Object.assign(ah, { project }), 'claude', project, 'stays');
    // Started, it's working until it says itself that it's up; only then may it be relaunched.
    await until(async () => (await windows(ah)).find((x) => x.uid === w.uid)?.status === 'idle', 15_000, 'at rest');
    const relaunch = () => http(ah, 'POST', `/api/sessions/${w.uid}/relaunch`, { body: {} });
    rmSync(go);
    const r = await relaunch();
    assert.equal(r.status, 409, r.body);
    assert.equal(r.json().code, 'shell_not_ready');
    const agents = (await windows(ah)).filter((x) => x.agent === 'claude');
    assert.deepEqual(agents.map((x) => [x.uid, x.id]), [[w.uid, w.id]], 'the one that ran, in its own window');
    writeFileSync(go, '');
    const again = await relaunch();
    assert.equal(again.status, 200, again.body);
    await until(async () => (await windows(ah)).find((x) => x.uid === again.json().uid && x.agent === 'claude'), 15_000, 'relaunched, once shells come up');
  } finally {
    writeFileSync(go, '');
    await cleanup(ah);
  }
});
