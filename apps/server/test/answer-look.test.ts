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
  const [id, pid] = ah.tmux('new-session', '-d', '-P', '-F', '#{window_id} #{pane_pid}', '-x', '100', '-y', '50', `exec ${process.execPath} ${at}.mjs`).trim().split(' ');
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
    await w.turns(part.map((_, i) => part[(i + 3) % part.length]));
    for (const row of part) if (await look.sendKeysWhile(w.id, seen, [row], 'y')) wrong.push(`taken for another: ${row}`);
    await sleep(200);
    assert.equal(w.keys(), 'x'.repeat(part.length));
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

test('a clock in a row goes on and the key goes in; another word in that row, and it does not', { timeout: 60_000 }, async () => {
  const { steady } = await import('../server/steady.ts');
  const notice = (at: string, to = 'to avoid') => [`⚠ Claude Code will automatically deny this request in ${at}, ${to}`, 'Yes'];
  const wrapped = (at: string, to = 'to avoid') => ['│ ⚠ Claude Code will automatically deny this', `│ request in ${at}, ${to}`, 'Yes'];
  const row = (glyph: string, t: string, words = 'Reading files') => ['rm -rf ./build \\', `${glyph} ${words}… (${t} · ↓ 3 tokens)`, 'Yes'];
  await Promise.all(([
    ['the countdown', notice('1:09'), notice('0:58'), true],
    ['the countdown, wrapped in a box', wrapped('1:09'), wrapped('0:58'), true],
    ['a progress row', row('✻', '9s'), row('·', '1m 2s'), true],
    ['two of them', [...row('✻', '9s'), ...row('✻', '9s')], [...row('✽', '10s'), ...row('✽', '10s')], true],
    ['a word behind the countdown', notice('1:09'), notice('0:58', '~/work'), false],
    ['the same, wrapped', wrapped('1:09'), wrapped('0:58', '~/work'), false],
    ['a word in the progress row', row('✻', '9s'), row('✻', '9s', '~/work'), false],
    ['no sign in front of it', row('·', '9s'), ['rm -rf ./build \\', '  Reading files… (9s · ↓ 3 tokens)', 'Yes'], false],
  ] as Array<[string, string[], string[], boolean]>).map(async ([what, was, then, sent]) => {
    const w = await shows(was);
    const seen = await look.captureAsking(w.id);
    await w.turns(then);
    assert.equal(steady(was.join('\n')) === steady(then.join('\n')), sent, `${what}: the id goes by the same rule`);
    assert.equal(await look.sendKeysWhile(w.id, seen, was, 'x'), sent, what);
    await sleep(200);
    assert.equal(w.keys(), sent ? 'x' : '', what);
  }));
});
