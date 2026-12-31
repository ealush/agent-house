import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

// Breakdown 2, step 2: the capture script sanitizes a synthetic screen,
// refuses credential shapes outright, and writes the fixture with its
// manifest entry. Planted strings are built, never written whole.

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'capture-terminal-screen.mjs');

function scratch(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-capture-screen-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixtures = join(dir, 'fixtures');
  const manifest = join(dir, 'fixtures-manifest.json');
  writeFileSync(manifest, JSON.stringify({ version: 1, note: 'test', screens: [] }));
  return { dir, fixtures, manifest };
}

function capture(args: string[], input?: string) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', input });
}

const base = (s: ReturnType<typeof scratch>) => [
  '--synthetic', '--agent', 'claude', '--cli-version', '2.1.999', '--kind', 'question',
  '--file', 'question-dialog/claude-2.1.999-single-40x3.txt',
  '--reader', 'server/questionDialog.test.ts',
  '--fixtures-dir', s.fixtures, '--manifest', s.manifest,
];

test('a synthetic screen is sanitized same-length and lands with its manifest entry', (t) => {
  const s = scratch(t);
  const raw = '\x1b[1mWhich harbor?\x1b[0m\n'
    + '  /home/someone/code/app and someone@example.org\n'
    + '  host somebox.local, name RealName\n';
  const out = capture([...base(s), '--stdin', '--width', '40', '--height', '3', '--replace', 'RealName=MadeUpNa'], raw);
  assert.equal(out.status, 0, out.stderr);
  const file = join(s.fixtures, 'question-dialog/claude-2.1.999-single-40x3.txt');
  const text = readFileSync(file, 'utf8');
  assert.ok(!text.includes('\x1b'), 'ANSI stripped');
  assert.ok(!text.includes('/home/someone') && !text.includes('example.org'), 'home name and address replaced');
  assert.ok(text.includes('/home/me/'), 'made-up home root');
  assert.ok(text.includes('someone at example'));
  assert.ok(!text.includes('somebox.local') && !text.includes('RealName'));
  const rawLines = raw.replace(/\x1b\[[0-9;]*m/g, '').trimEnd().split('\n');
  text.trimEnd().split('\n').forEach((line, i) => assert.equal([...line].length, [...rawLines[i]].length, `line ${i} keeps its length`));
  const manifest = JSON.parse(readFileSync(s.manifest, 'utf8'));
  assert.deepEqual(manifest.screens, [{
    file: 'question-dialog/claude-2.1.999-single-40x3.txt', agent: 'claude', cliVersion: '2.1.999',
    kind: 'question', width: 40, height: 3, readers: ['server/questionDialog.test.ts'],
  }]);
  // Again without --force refuses, and writes nothing new.
  const again = capture([...base(s), '--stdin', '--width', '40', '--height', '3'], 'Which?\n');
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);
});

test('credential shapes are refused, never rewritten, and nothing is written', (t) => {
  const s = scratch(t);
  const planted = [
    'key ' + 'sk' + '-' + 'a'.repeat(24),
    'Authorization: ' + 'Bear' + 'er ' + 'b'.repeat(16),
    'api' + '_key=' + 'c'.repeat(12),
    'code ' + 'AB12' + '-' + 'CD34',
    'https://example.org/cb?co' + 'de=' + 'd'.repeat(10),
    'e'.repeat(40),
  ];
  for (const line of planted) {
    const out = capture([...base(s), '--stdin', '--width', '40', '--height', '3'], `${line}\n`);
    assert.equal(out.status, 1, line.slice(0, 12));
    assert.match(out.stderr, /refused: credential-shaped/);
    assert.ok(!out.stderr.includes(line), 'the refusal never quotes the matched text');
  }
  assert.ok(!existsSync(join(s.fixtures, 'question-dialog/claude-2.1.999-single-40x3.txt')));
  assert.deepEqual(JSON.parse(readFileSync(s.manifest, 'utf8')).screens, []);
  // A made-up code stays, exactly that shape.
  const ok = capture([...base(s), '--stdin', '--width', '40', '--height', '3', '--dry-run'], 'code XXXX-XXXX\n');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /dry run: nothing written/);
  assert.deepEqual(JSON.parse(readFileSync(s.manifest, 'utf8')).screens, []);
});

test('without --synthetic, a version, or a sized name, nothing is captured', (t) => {
  const s = scratch(t);
  const noSynthetic = capture(base(s).filter((a) => a !== '--synthetic').concat('--stdin'), 'Which?\n');
  assert.equal(noSynthetic.status, 1);
  assert.match(noSynthetic.stderr, /--synthetic is required/);
  const noVersion = capture([...base(s), '--stdin'].map((a) => a === '2.1.999' ? 'unknown' : a), 'Which?\n');
  assert.equal(noVersion.status, 1);
  assert.match(noVersion.stderr, /names its CLI version/);
  const wrongSize = capture([...base(s), '--stdin', '--width', '80', '--height', '3'], 'Which?\n');
  assert.equal(wrongSize.status, 1);
  assert.match(wrongSize.stderr, /-80x3\.txt/);
});

test('a disposable tmux pane is captured at its own size, from its own server', (t) => {
  const s = scratch(t);
  const session = `ah-capture-test-${process.pid}`;
  // Its own server, TMUX out of the environment: this row must never start
  // or end a session in the live server, and tmux is in this suite, so a
  // failure to start is a failure, not a skip.
  const server = ['-L', `ah-capture-${process.pid}`];
  const env = { ...process.env };
  delete env.TMUX;
  execFileSync('tmux', [...server, 'new-session', '-d', '-s', session, '-x', '40', '-y', '3',
    'printf "Which harbor?\\n  /home/someone/code\\n"; sleep 30'], { env });
  t.after(() => { try { execFileSync('tmux', [...server, 'kill-server'], { env }); } catch { /* gone */ } });
  const noSocket = capture([...base(s), '--tmux', session]);
  assert.equal(noSocket.status, 1);
  assert.match(noSocket.stderr, /--tmux-socket is required/);
  const out = capture([...base(s), '--tmux', session, '--tmux-socket', `ah-capture-${process.pid}`]);
  assert.equal(out.status, 0, out.stderr);
  const text = readFileSync(join(s.fixtures, 'question-dialog/claude-2.1.999-single-40x3.txt'), 'utf8');
  assert.match(text, /Which harbor\?/);
  assert.ok(!text.includes('someone'));
});

test('a credential, address or home path broken over two rows at column 80 is refused', (t) => {
  const s = scratch(t);
  const cut = (tail: string, rest: string) => `${'word '.repeat(20).slice(0, 79 - tail.length) + ' '}${tail}\n${rest}\n`;
  const planted = [
    cut('sk' + '-' + 'a'.repeat(10), 'a'.repeat(10)),
    cut('Bear' + 'er ' + 'b'.repeat(4), 'b'.repeat(8)),
    cut('e'.repeat(20), 'e'.repeat(20)),
    cut('some' + 'one@exa', 'mple.org'),
    cut('/ho' + 'me/some', 'one/code'),
  ];
  for (const raw of planted) {
    assert.equal(raw.split('\n')[0].length, 80);
    const out = capture([...base(s), '--stdin', '--width', '80', '--height', '2'], raw);
    assert.equal(out.status, 1, raw.slice(70, 80));
    assert.match(out.stderr, /refused:/);
  }
  assert.deepEqual(JSON.parse(readFileSync(s.manifest, 'utf8')).screens, []);
});

test('this machine\'s own name and a real IPv4 are refused, documentation addresses stay', (t) => {
  const s = scratch(t);
  const host = hostname().split('.')[0];
  const named = capture([...base(s), '--stdin', '--width', '40', '--height', '3', '--dry-run'],
    `on ${host} now\n`);
  assert.equal(named.status, 1);
  assert.match(named.stderr, /this machine's own name/);
  assert.ok(!named.stderr.includes(host), 'the refusal does not print which name matched');
  const tailnet = capture([...base(s), '--stdin', '--width', '40', '--height', '3', '--dry-run'],
    'at 100.' + '64.1.2 now\n');
  assert.equal(tailnet.status, 1);
  assert.match(tailnet.stderr, /ipv4/);
  const doc = capture([...base(s), '--stdin', '--width', '40', '--height', '3', '--dry-run'],
    'at 192.0.2.1 and 127.0.0.1\n');
  assert.equal(doc.status, 0, doc.stderr);
});

test('short home names keep their length, a one-letter name refuses, --replace errors name the pair', (t) => {
  const s = scratch(t);
  const three = capture([...base(s), '--stdin', '--width', '40', '--height', '3', '--dry-run'],
    '  /home/abc/code\n');
  assert.equal(three.status, 0, three.stderr);
  assert.ok(three.stdout.includes('/home/me//code'), three.stdout);
  const one = capture([...base(s), '--stdin', '--width', '40', '--height', '3', '--dry-run'],
    '  /home/q/code\n');
  assert.equal(one.status, 1);
  assert.match(one.stderr, /one-letter home name/);
  const badLength = capture([...base(s), '--stdin', '--replace', 'RealName=Short'], 'Which?\n');
  assert.equal(badLength.status, 1);
  assert.match(badLength.stderr, /--replace pair 1/);
  assert.ok(!badLength.stderr.includes('RealName'));
  const noEquals = capture([...base(s), '--stdin', '--replace', 'RealName'], 'Which?\n');
  assert.equal(noEquals.status, 1);
  assert.match(noEquals.stderr, /--replace pair 1/);
  assert.ok(!noEquals.stderr.includes('RealName'));
});
