import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { guardFinds, SCREEN_KINDS } from './terminal-screen-guard.ts';

// Breakdown 2, step 1: every terminal-screen fixture is inventoried in
// fixtures-manifest.json, and no fixture carries a credential, address or
// real home path. The guard (terminal-screen-guard.ts, shared with the capture script) works by
// pattern only: it holds no real name, host or path to compare against,
// and a failure names the file and the rule, never the matched text.

const FIXTURES = join(import.meta.dirname, 'fixtures');
const MANIFEST = join(import.meta.dirname, 'fixtures-manifest.json');

type Screen = {
  file: string;
  agent: string;
  cliVersion: string;
  kind: string;
  width: number | null;
  height: number | null;
  readers: string[];
  legacy?: boolean;
};

const KINDS = SCREEN_KINDS;

function fixtureFiles(dir = FIXTURES): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...fixtureFiles(path));
    // The how-to is not a screen; everything else here is inventoried.
    else if (relative(FIXTURES, path) !== 'README.md') out.push(relative(FIXTURES, path));
  }
  return out.sort();
}

function manifestProblems(screens: Screen[], files: string[]): string[] {
  const problems: string[] = [];
  const listed = new Set(screens.map((s) => s.file));
  for (const file of files) if (!listed.has(file)) problems.push(`not in manifest: ${file}`);
  for (const screen of screens) {
    if (!files.includes(screen.file)) problems.push(`manifest entry has no file: ${screen.file}`);
    if (!screen.agent || screen.agent === 'unknown') problems.push(`no agent: ${screen.file}`);
    if (!KINDS.has(screen.kind)) problems.push(`unknown kind: ${screen.file}`);
    if (screen.cliVersion === 'unknown' && !screen.legacy) problems.push(`new screen without a CLI version: ${screen.file}`);
    if (!screen.readers.length) problems.push(`no reader row named: ${screen.file}`);
  }
  if (listed.size !== screens.length) problems.push('manifest lists a file twice');
  // legacy is for the screens already here without a version (145 of them);
  // the number only ever gets fewer, so a new screen cannot borrow it.
  const legacy = screens.filter((s) => s.legacy).length;
  if (legacy > 145) problems.push(`legacy screens: ${legacy}, at most 145`);
  return problems;
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { screens: Screen[] };

test('every fixture is in the manifest, and every entry has its file', () => {
  assert.deepEqual(manifestProblems(manifest.screens, fixtureFiles()), []);
});

test('no fixture carries a credential, address or real home path', () => {
  const failures: string[] = [];
  for (const screen of manifest.screens) {
    const text = readFileSync(join(FIXTURES, screen.file), 'utf8');
    for (const rule of guardFinds(text)) failures.push(`${screen.file}: ${rule}`);
  }
  assert.deepEqual(failures, []);
});

// Planted proofs: the rows above are only worth anything if they can go red.
// Planted strings are built, never written whole, so this file itself holds
// no credential-shaped text.
test('the guard goes red on planted identity and credential shapes', () => {
  const planted: [string, string][] = [
    ['token-shape', 'key ' + 'sk' + '-' + 'a'.repeat(24)],
    ['bearer', 'Authorization: ' + 'Bear' + 'er ' + 'b'.repeat(16)],
    ['key-assign', 'api' + '_key=' + 'c'.repeat(12)],
    ['email', 'write to some' + 'one@exam' + 'ple.org'],
    ['tailnet-host', 'host.tail' + '0123ab' + '.ts.net'],
    ['local-host', 'some' + 'box.local'],
    ['home-path', '/ho' + 'me/someone/code'],
    ['home-path', '/Us' + 'ers/someone/code'],
    ['device-code', 'code ' + 'AB12' + '-' + 'CD34'],
    ['url-code', 'https://example.org/cb?co' + 'de=' + 'd'.repeat(10)],
    ['long-hex', 'e'.repeat(40)],
    ['ipv4', 'at 100.' + '64.1.2'],
    // Broken over two rows, as a long token looks at 80 columns.
    ['token-shape', 'key sk' + '-' + 'a'.repeat(10) + '\n' + 'a'.repeat(10)],
  ];
  for (const [rule, text] of planted) {
    assert.ok(guardFinds(text).includes(rule), `planted ${rule} not caught`);
  }
  // Made-up homes stay green.
  assert.deepEqual(guardFinds('/home/me/code and /home/u/code and ~/code'), []);
  assert.deepEqual(guardFinds('at 192.0.2.1 and 127.0.0.1 and 0.0.0.0'), []);
  // Made-up codes stay green, exactly those shapes.
  assert.deepEqual(guardFinds('code XXXX-XXXX and https://example.org/cb?code=XXXX-XXXX and ' + '0'.repeat(47)), []);
  // A device-code shape inside a UUID is a UUID, not a code.
  assert.deepEqual(guardFinds('id 11111111-2222-4333-8444-555555555555'), []);
});

test('the manifest check goes red on a planted file and a versionless new screen', () => {
  const base: Screen = { file: 'a.txt', agent: 'claude', cliVersion: '1.2.3', kind: 'question', width: 80, height: 24, readers: ['server/choices.test.ts'] };
  assert.deepEqual(manifestProblems([base], ['a.txt']), []);
  assert.ok(manifestProblems([base], ['a.txt', 'planted.txt']).some((p) => p.includes('planted.txt')));
  assert.ok(manifestProblems([base], []).some((p) => p.includes('a.txt')));
  assert.ok(manifestProblems([{ ...base, cliVersion: 'unknown' }], ['a.txt']).length > 0);
  assert.deepEqual(manifestProblems([{ ...base, cliVersion: 'unknown', legacy: true }], ['a.txt']), []);
  const legacy = Array.from({ length: 146 }, (_, i) => ({ ...base, file: `old-${i}.txt`, cliVersion: 'unknown', legacy: true }));
  assert.ok(manifestProblems(legacy, legacy.map((s) => s.file)).some((p) => p.includes('legacy')));
});
