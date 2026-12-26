// A command for a session's terminal is typed only where its shell takes it as one: whole, however long
// the shell takes to start, and never as the answer to what its profile asks. The attached terminal's
// shell starts in its session's folder, so each case here has a folder with a start of its own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, startAh, until, type Ah } from './helpers.ts';

const WORDS = 'x'.repeat(5000);
let ah: Ah;

/** A host whose shells start as the folder they're in says. */
async function host(shell?: string): Promise<Ah> {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  mkdirSync(join(dir, 'home'), { recursive: true });
  for (const f of ['.bashrc', '.bash_profile', '.profile']) writeFileSync(join(dir, 'home', f), "PS1='$ '\n[ ! -f ./start ] || . ./start\n");
  const was = process.env.SHELL;
  if (shell) process.env.SHELL = shell;
  try {
    return await startAh({ auth: { mode: 'off' } }, dir);
  } finally {
    if (was === undefined) delete process.env.SHELL;
    else process.env.SHELL = was;
  }
}
before(async () => { ah = await host(); });
after(async () => { if (ah) await cleanup(ah); });

async function session(on: Ah, name: string, start: string) {
  const cwd = join(on.dir, 'files', name);
  mkdirSync(cwd);
  const made = await http(on, 'POST', '/api/windows', { body: { preset: 'shell', cwd } });
  assert.equal(made.status, 201, made.body);
  // Only the attached terminal starts so: the session's own shell is up.
  await until(async () => on.tmux('capture-pane', '-p', '-t', (await http(on, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === made.json().uid).id).trim() === '$', 10_000, 'the session’s own prompt');
  writeFileSync(join(cwd, 'start'), start);
  const route = `/api/sessions/${made.json().uid}/terminal`;
  const said = (f: string) => (existsSync(join(cwd, f)) ? readFileSync(join(cwd, f), 'utf8') : null);
  return {
    cwd, said,
    run: (command: string, o: { run?: boolean } = {}) => http(on, 'POST', route, { body: { command, ...o } }),
    ran: (f: string) => until(() => said(f), 10_000, `${f}, written by the command`),
    id: async () => (await http(on, 'GET', route)).json().terminal.id as string,
    last: async () => (await http(on, 'GET', `${route}/text`)).json().last,
  };
}
const refused = (r: Awaited<ReturnType<typeof http>>) => {
  assert.equal(r.status, 409, r.body);
  assert.equal(r.json().code, 'terminal_not_ready');
  assert.match(r.json().error, /Nothing was typed/);
};
/** Its shell is starting until there is a file `go`. */
const HELD = 'until [ -e go ]; do read -t 0.1 nothing < <(sleep 1); done\n';

test('commands wait for their shell', { concurrency: true, timeout: 90_000 }, async (t) => {
  const it = [
    t.test('a quick shell: 5,000 characters run whole', async () => {
      const s = await session(ah, 'quick', '');
      assert.equal((await s.run(`printf %s ${WORDS} > out`)).status, 200);
      assert.equal(await s.ran('out'), WORDS);
    }),
    t.test('a shell over 5 s in starting: 5,000 characters run whole', async () => {
      const s = await session(ah, 'slow', HELD);
      const asked = s.run(`printf %s ${WORDS} > out`);
      await new Promise((r) => setTimeout(r, 6500));
      writeFileSync(join(s.cwd, 'go'), '');
      assert.equal((await asked).status, 200);
      assert.equal(await s.ran('out'), WORDS);
    }),
    t.test('a shell that doesn’t come up: refused, nothing typed; the same words run once it has', async () => {
      const s = await session(ah, 'held', HELD);
      refused(await s.run('echo ran >> out'));
      assert.equal(ah.tmux('capture-pane', '-p', '-t', await s.id()).trim(), '');
      writeFileSync(join(s.cwd, 'go'), '');
      assert.equal((await s.run('echo ran >> out')).status, 200);
      assert.equal(await s.ran('out'), 'ran\n');
      assert.equal((await s.last()).command, 'echo ran >> out');
    }),
    // One that takes a line, one that takes a key, and the two whose terminal is set as at a prompt.
    ...[['read', 'Update now? [y/N]'], ['read -n 1', 'Any key to go on'], ['read -s -n 1', 'Update now? [y/N]'], ['read -e', 'Update now? [y/N]']].map(([read, asks], i) =>
      t.test(`a question at the start (${read}): the command isn’t its answer`, async () => {
        const s = await session(ah, `asks-${i}`, `${read} -p '${asks} ' a\necho "$a" > answered\n`);
        refused(await s.run('yes-this > out', { run: i !== 1 }));
        assert.equal(ah.tmux('capture-pane', '-p', '-t', await s.id()).trim(), asks);
        assert.equal(s.said('answered'), null);
        ah.tmux('send-keys', '-t', await s.id(), 'n', ...(/-n/.test(read) ? [] : ['Enter']));
        assert.equal(await s.ran('answered'), 'n\n');
        assert.equal((await s.run('echo ran > out')).status, 200);
        assert.equal(await s.ran('out'), 'ran\n');
      })),
  ];
  await Promise.all(it);
});

test('a plain sh, with no line editor: a command runs, and one its terminal could cut is refused', { timeout: 60_000 }, async () => {
  const plain = await host('/bin/sh');
  try {
    const s = await session(plain, 'plain', 'set +o emacs; set +o vi\n');
    assert.equal((await s.run('echo ran > out')).status, 200);
    assert.equal(await s.ran('out'), 'ran\n');
    refused(await s.run(`printf %s ${WORDS} > out`));
    assert.equal(s.said('out'), 'ran\n');
  } finally {
    await cleanup(plain);
  }
});
