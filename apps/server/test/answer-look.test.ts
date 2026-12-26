// tmux's own look as a key goes in (sendKeysWhile): every sign to the letter, and the hook's report with it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, sleep, startAh, until, type Ah } from './helpers.ts';

let ah: Ah;
let dir: string;
let look: typeof import('../server/tmux.ts');
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  ah = await startAh({ auth: { mode: 'off' } }, dir);
  process.env.TMUX_TMPDIR = join(dir, 'tmux');
  look = await import('../server/tmux.ts');
});
after(() => cleanup(ah));

/** A window that draws `screen`, draws another on SIGUSR2 (the file read again), and writes down the keys it gets. */
let n = 0;
async function shows(screen: string[]) {
  const at = join(dir, `look${++n}`);
  const draw = (rows: string[]) => writeFileSync(`${at}.txt`, rows.join('\r\n'));
  draw(screen);
  writeFileSync(`${at}.mjs`, `import { appendFileSync, readFileSync } from 'node:fs';
const draw = () => process.stdout.write('\\x1b[2J\\x1b[H' + readFileSync(${JSON.stringify(`${at}.txt`)}, 'utf8'));
process.stdin.setRawMode(true); process.stdin.on('data', (d) => appendFileSync(${JSON.stringify(`${at}.log`)}, d)); process.on('SIGUSR2', draw); draw();
`);
  const [id, pid] = ah.tmux('new-session', '-d', '-P', '-F', '#{window_id} #{pane_pid}', '-x', '100', '-y', String(Math.max(50, screen.length + 5)), `exec ${process.execPath} ${at}.mjs`).trim().split(' ');
  const drawn = (rows: string[]) => until(async () => { const { drawn } = await look.captureAsking(id); return rows.every((r, i) => drawn[i].trimEnd() === r.trimEnd()) || null; }, 10_000, 'drawn');
  await drawn(screen);
  return { id, keys: () => (existsSync(`${at}.log`) ? readFileSync(`${at}.log`, 'utf8') : ''), turns: async (rows: string[]) => { draw(rows); process.kill(Number(pid), 'SIGUSR2'); await drawn(rows); } };
}

const SIGNS = [...Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).filter((c) => !/[a-z0-9]/i.test(c)),
  '&&', '||', '##', '#{', '#[', '#}', '#,', '#(', '#{pane_id}', '#H', '%H', '::', '\\\\', ';;', '$HOME', '\u00a0', 'é', '…', '❯', '✔', '→', '日本', '😀'];

test(`each of ${SIGNS.length} signs is found where it stands, and none is taken for another`, { timeout: 60_000 }, async () => {
  const wrong: string[] = [];
  // In a row, at its start and at its end; as many rows at once as a window has.
  const rows = SIGNS.flatMap((s) => [`make ${s} rm`, `make${s}`, `${s}make`]);
  const parts = Array.from({ length: Math.ceil(rows.length / 48) }, (_, i) => rows.slice(i * 48, i * 48 + 48));
  await Promise.all(parts.map(async (part) => {
    const w = await shows(part);
    const seen = await look.captureAsking(w.id);
    for (const row of part) if (!(await look.sendKeysWhile(w.id, seen, [row], 'x'))) wrong.push(`not found: ${row}`);
    const whole = { from: 0, to: part.length - 1 };
    if (!(await look.sendKeysWhile(w.id, seen, whole, 'x'))) wrong.push('not found: all of them');
    await w.turns(part.map((_, i) => part[(i + 3) % part.length]));
    for (const row of part) if (await look.sendKeysWhile(w.id, seen, [row], 'y')) wrong.push(`taken for another: ${row}`);
    if (await look.sendKeysWhile(w.id, seen, whole, 'y')) wrong.push('taken for others: all of them');
    await sleep(200);
    assert.equal(w.keys(), 'x'.repeat(part.length + 1));
  }));
  assert.deepEqual(wrong, []);
});

test('the same rows, and the hook has reported since: no key', { timeout: 30_000 }, async () => {
  const w = await shows(['Do you want to proceed?', '1. Yes']);
  const report = (at: string, ask: string) => { ah.tmux('set-option', '-w', '-t', w.id, '@ah-state', 'waiting', ';', 'set-option', '-w', '-t', w.id, '@ah-state-at', at, ';', 'set-option', '-w', '-t', w.id, '@ah-ask', ask); return look.captureAsking(w.id); };
  const command = (text: string) => JSON.stringify({ kind: 'command', text });
  const send = (seen: Awaited<ReturnType<typeof look.captureAsking>>) => look.sendKeysWhile(w.id, seen, ['1. Yes'], '1');
  const odd = command(`echo "#{pane_id}, #H, 100%" '}' \\ ; é 😀 \t#(date) | cat && true`);
  for (const [what, before, since, sent] of [
    ['nothing new', ['100', odd], null, true],
    ['another second', ['200', odd], ['201', odd], false],
    ['the same second, other words', ['300', command('make test && rm -rf data')], ['300', command('make test || rm -rf data')], false],
    ['a long report, as it was', ['400', command('é#,}'.repeat(1500))], null, true],
    ['a long report, and a longer one', ['500', command('a'.repeat(5000))], ['500', command('a'.repeat(5001))], false],
  ] as Array<[string, [string, string], [string, string] | null, boolean]>) {
    const seen = await report(...before);
    if (since) await report(...since);
    assert.equal(await send(seen), sent, what);
  }
  await sleep(200);
  assert.equal(w.keys(), '11');
});

test('a row that was never there, or none to look at: no key', { timeout: 30_000 }, async () => {
  const w = await shows(['1. Yes']);
  const seen = await look.captureAsking(w.id);
  assert.deepEqual([await look.sendKeysWhile(w.id, seen, [], 'x'), await look.sendKeysWhile(w.id, seen, ['2. No'], 'x')], [false, false]);
  await sleep(200);
  assert.equal(w.keys(), '');
});

for (const [how, held] of [['read at once', 0], ["read one by one, where the user's own pastes leave no room", 50]] as const) test(`the look compares every row of the request, in its place and to the letter; rows outside it may move (${how})`, { timeout: 60_000 }, async () => {
  for (let i = 0; i < held; i++) ah.tmux('set-buffer', `paste ${i}`);
  const pastes = () => (held ? ah.tmux('list-buffers', '-F', '#{buffer_sample}') : ah.tmux('list-buffers'));
  const before = pastes();
  const progress = (glyph: string, t: string) => `${glyph} Reading files… (${t} · ↓ 3 tokens)`;
  const notice = (at: string) => ['⚠ Claude Code will automatically deny this', `request in ${at}, to avoid`];
  const long = Array.from({ length: 40 }, (_, i) => `${i} ${'word; #{pane_id} '.repeat(5)}`);
  const tall = Array.from({ length: 100 }, (_, i) => ` │ cp -r build/part-${i} ./release/part-${i} && echo "done; #${i}"`);
  // The request stands between a row over it and one under it.
  const all = (rows: string[], over = 'over', under = 'under') => [over, ...rows, under];
  await Promise.all(([
    ['nothing changed', all(['rm -rf a', '', '1. Yes']), all(['rm -rf a', '', '1. Yes']), true],
    ['a row over it and one under it move', all(['ls', '1. Yes'], progress('✻', '9s'), progress('✻', '9s')), all(['ls', '1. Yes'], progress('·', '1m 2s'), progress('·', '10s')), true],
    ['a large one', all(long), all(long), true],
    ['a tall one', all(tall), all(tall), true],
    ['a row in a tall one', all(tall), all(tall.map((l, i) => (i === 70 ? l.replace('&&', '||') : l))), false],
    ['a letter in a large one', all(long), all(long.map((l, i) => (i === 39 ? l.replace('word', 'ward') : l))), false],
    ['a row in it that looks like one that moves', all([progress('✻', '9s'), '1. Yes']), all([progress('·', '10s'), '1. Yes']), false],
    ['a row in it that looks like a countdown', all([...notice('1:09'), '1. Yes']), all([...notice('0:58'), '1. Yes']), false],
    ['an empty row now says something', all(['cd build', '', '1. Yes']), all(['cd build', 'rm -rf data', '1. Yes']), false],
    ['one of two rows alike', all(['sleep 1', 'ls', 'sleep 1']), all(['sleep 1', 'ls', 'rm -rf data']), false],
    ['a row of one character', all(['rm -rf \\', '1']), all(['rm -rf \\', '/']), false],
    ['a row that also stands over it', all(['ls', '1. Yes'], 'ls'), all(['rm -rf data', '1. Yes'], 'ls'), false],
    ['two rows in another order', all(['cp a b', 'rm a']), all(['rm a', 'cp a b']), false],
  ] as Array<[string, string[], string[], boolean]>).map(async ([what, was, then, sent]) => {
    const w = await shows(was);
    const seen = await look.captureAsking(w.id);
    await w.turns(then);
    assert.equal(await look.sendKeysWhile(w.id, seen, { from: 1, to: was.length - 2 }, 'x'), sent, what);
    await sleep(200);
    assert.equal(w.keys(), sent ? 'x' : '', what);
    // The screen and the pane are left as they were.
    assert.equal(ah.tmux('display-message', '-p', '-t', w.id, '#{pane_in_mode}').trim(), '0', what);
    assert.doesNotMatch(ah.tmux('show-options', '-p', '-t', w.id), /@ah-(?:now|was)/, what);
  }));
  assert.equal(pastes(), before);
});

test('rows are read at once from tmux 3.6 on, and never at the cost of something the user copied', () => {
  for (const [said, at] of [['3.8 50', true], ['3.8 50\nbuffer1', true], ['3.6a 50', true], ['next-3.7 50', true], ['4.0 50', true], ['3.5a 50', false], ['3.4 50', false], ['openbsd-7.8 50', false], ['', false], ['3.8 2\nbuffer1\nbuffer0', false]] as const) assert.equal(look.readsAtOnce(`${said}\n`), at, said);
});
