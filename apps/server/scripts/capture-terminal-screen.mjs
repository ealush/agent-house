#!/usr/bin/env node
// Capture one terminal screen as a test fixture, the same way every time.
//
// Breakdown 2, step 2. The screen must come from a disposable session driven
// with synthetic prompts only, never a real conversation: --synthetic is the
// caller saying so, and there is no way to capture without it. Paths, names
// and hosts are replaced with made-up text of the same length, so wrapping
// and layout stay as drawn. Anything credential-shaped is refused, never
// rewritten: a replaced token teaches the reader a shape that never occurs,
// and a refused capture forces a synthetic rerun, which is cheap. The same
// guard the fixture test runs (server/terminal-screen-guard.ts) must pass
// on the result before anything is written, and the manifest entry is
// written with the file. A second pair of eyes still reads the diff before
// it lands; this script is not that pair.
//
//   node apps/server/scripts/capture-terminal-screen.mjs --synthetic \
//     --tmux <disposable-pane> --tmux-socket <path-or-name> \
//     --agent claude --cli-version 2.1.999 --kind question \
//     --file question-dialog/claude-2.1.999-single-80x24.txt \
//     --reader server/questionDialog.test.ts \
//     [--replace RealName=MadeUpNa] [--dry-run]
//
// --tmux-socket is required with --tmux and names that disposable session's
// own tmux server (a path for -S, a name for -L): a capture can never come
// from the live server by accident, and TMUX is taken out of the child's
// environment so it cannot point back there either.
// --from-file <raw-capture> or --stdin take a screen captured elsewhere
// (ANSI is stripped either way); --width/--height then say the pane size,
// inferred from the text when left out. --force rewrites an existing
// fixture and its entry. --fixtures-dir/--manifest point elsewhere (tests).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { guardFinds, SCREEN_KINDS } from '../server/terminal-screen-guard.ts';

const SERVER = fileURLToPath(new URL('..', import.meta.url));
const REFUSE = ['token-shape', 'bearer', 'key-assign', 'url-code', 'device-code', 'long-hex'];

const chars = (s) => [...s].length;
const pad = (s, n) => s + 'x'.repeat(Math.max(0, n - chars(s)));

// /home/<name>/rest -> /home/me/xxx/rest, same length, same basename: the
// made-up root the guard allows, with the length the real name took kept as
// one more path segment. A name too short to pad out is refused by the
// guard afterwards rather than silently changing the layout.
function homeRoot(root, name) {
  const made = `${root}/me`;
  const extra = chars(`${root}/${name}`) - chars(made) - 1;
  return extra >= 0 ? `${made}/${'x'.repeat(extra)}` : made;
}

export function sanitizeScreen(raw, replacements = []) {
  if (raw.includes('\0')) throw new Error('refused: the capture holds NUL bytes, so it is not screen text');
  let text = raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // OSC
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '') // CSI
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.split('\r').at(-1).replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '\n');

  // Credential shapes refuse before anything is rewritten, so a token can
  // never be laundered into a made-up one. Made-up shapes (XXXX-XXXX, a run
  // of zeros) already pass the guard and stay.
  const credential = guardFinds(text).filter((rule) => REFUSE.includes(rule));
  if (credential.length) {
    throw new Error(`refused: credential-shaped text (${credential.join(', ')}); rerun the synthetic session without it`);
  }
  // An address or home path broken over two rows cannot be rewritten
  // same-length, and rewriting the first half would leave the rest of the
  // real name standing. Whole ones are rewritten below; split ones refuse.
  const drawn = guardFinds(text, { joinRows: false });
  const split = guardFinds(text).filter((rule) => !drawn.includes(rule));
  // A home name cut at the row end still reads as a home path drawn, so
  // compare the names themselves: a longer one joined than drawn is split.
  const homeNames = (t) => [...t.matchAll(/\/(?:home|Users)\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]);
  const lines = text.split('\n');
  const joinedNames = [lines.join(''), lines.map((l, i) => (i ? l.trimStart() : l)).join('')]
    .flatMap(homeNames);
  if (joinedNames.some((name) => name !== 'me' && name !== 'u' && !homeNames(text).includes(name))) {
    if (!split.includes('home-path')) split.push('home-path');
  }
  if (split.length) {
    throw new Error(`refused: ${split.join(', ')} broken over two rows; rerun the synthetic session wider or without it`);
  }

  replacements.forEach(([from, to], i) => {
    if (chars(from) !== chars(to)) throw new Error(`--replace pair ${i + 1}: the made-up text must be the same length`);
  });
  for (const [from, to] of [...replacements].sort((a, b) => chars(b[0]) - chars(a[0]))) {
    text = text.split(from).join(to);
  }
  const oneLetter = () => {
    throw new Error('refused: a one-letter home name cannot be made up at the same length; rerun synthetic');
  };
  text = text
    .replace(/\/(home|Users)\/([A-Za-z0-9._-]+)/g, (m, root, name) =>
      name === 'me' || name === 'u' ? m : chars(name) === 1 ? oneLetter() : homeRoot(`/${root}`, name))
    .replace(/([A-Za-z]:\\Users\\)([A-Za-z0-9._-]+)/g, (m, root, name) =>
      name === 'me' || name === 'u' ? m
        : chars(name) === 1 ? oneLetter()
        : chars(name) === 2 ? `${root}me`
        : `${root}me\\${'x'.repeat(chars(name) - 3)}`)
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m) =>
      pad('someone at example dot invalid'.slice(0, chars(m)), chars(m)))
    .replace(/\b[A-Za-z0-9-]+\.(?:tail[0-9a-f]+\.ts\.net|local)\b/g, (m) => pad('host', chars(m)));

  const left = guardFinds(text);
  if (left.length) throw new Error(`refused: still carries ${left.join(', ')} after sanitizing; name it with --replace or rerun synthetic`);
  if (!text.trim()) throw new Error('refused: the screen is empty');
  return text;
}

// The guard holds no real names, but the script can ask this machine at run
// time: its hostname (and first part), the username and git's user.name
// must not stand in the result as a word. Which one matched is not printed.
function refuseMachineNames(text) {
  const host = hostname();
  const names = [host, host.split('.')[0], userInfo().username];
  try {
    names.push(execFileSync('git', ['config', '--get', 'user.name'], { encoding: 'utf8' }).trim());
  } catch { /* no git name set */ }
  for (const name of names) {
    if (!name || chars(name) < 2) continue;
    const word = new RegExp(`(?<![A-Za-z0-9._-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9._-])`, 'i');
    if (word.test(text)) {
      throw new Error('refused: the screen carries this machine\'s own name; name it with --replace or rerun synthetic');
    }
  }
}

function parseArgs(argv) {
  const opts = { readers: [], replacements: [], synthetic: false, dryRun: false, force: false };
  const value = {
    '--tmux': 'tmux', '--tmux-socket': 'tmuxSocket', '--from-file': 'fromFile', '--agent': 'agent', '--cli-version': 'cliVersion',
    '--kind': 'kind', '--file': 'file', '--width': 'width', '--height': 'height',
    '--fixtures-dir': 'fixturesDir', '--manifest': 'manifest',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--synthetic') opts.synthetic = true;
    else if (arg === '--stdin') opts.stdin = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--force') opts.force = true;
    else if (arg === '--reader') opts.readers.push(...argv[++i].split(','));
    else if (arg === '--replace') {
      const pair = argv[++i];
      const at = pair.indexOf('=');
      if (at < 1) throw new Error(`--replace pair ${opts.replacements.length + 1}: write it as Real=MadeUp, same length`);
      opts.replacements.push([pair.slice(0, at), pair.slice(at + 1)]);
    } else if (value[arg]) opts[value[arg]] = argv[++i];
    else throw new Error(`unknown argument: ${arg} (see the head of this script)`);
  }
  return opts;
}

function capture(opts) {
  const sources = [opts.tmux, opts.fromFile, opts.stdin].filter(Boolean).length;
  if (sources !== 1) throw new Error('give exactly one source: --tmux <pane>, --from-file <raw>, or --stdin');
  if (opts.tmux) {
    if (opts.tmux.startsWith('-')) throw new Error('--tmux takes a pane target, not a flag');
    if (!opts.tmuxSocket) {
      throw new Error('--tmux-socket is required with --tmux: name the disposable session\'s own tmux server, never the live one');
    }
    const server = opts.tmuxSocket.includes('/') ? ['-S', opts.tmuxSocket] : ['-L', opts.tmuxSocket];
    const env = { ...process.env };
    delete env.TMUX;
    const size = execFileSync('tmux', [...server, 'display-message', '-p', '-t', opts.tmux, '#{pane_width} #{pane_height}'], { encoding: 'utf8', env });
    const [width, height] = size.trim().split(/\s+/).map(Number);
    // No -e (cleaned text, as the readers consume it) and no -J (rows as drawn).
    const raw = execFileSync('tmux', [...server, 'capture-pane', '-p', '-t', opts.tmux], { encoding: 'utf8', env, maxBuffer: 1 << 24 });
    return { raw, width, height };
  }
  if (opts.tmuxSocket) throw new Error('--tmux-socket goes with --tmux');
  const raw = opts.fromFile ? readFileSync(opts.fromFile, 'utf8') : readFileSync(0, 'utf8');
  return { raw, width: opts.width && Number(opts.width), height: opts.height && Number(opts.height) };
}

export function manifestText(manifest) {
  const screens = [...manifest.screens].sort((a, b) => a.file.localeCompare(b.file));
  return '{\n'
    + ` "version": ${manifest.version},\n`
    + ` "note": ${JSON.stringify(manifest.note)},\n`
    + ' "screens": [\n'
    + screens.map((s) => `  ${JSON.stringify(s)}`).join(',\n')
    + '\n ]\n}\n';
}

export function run(argv) {
  const opts = parseArgs(argv);
  if (!opts.synthetic) throw new Error('refused: --synthetic is required; capture only a disposable session driven with synthetic prompts');
  for (const key of ['agent', 'cliVersion', 'kind', 'file']) {
    if (!opts[key]) throw new Error(`--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} is required`);
  }
  if (opts.cliVersion === 'unknown') throw new Error('a new capture names its CLI version; unknown is for the legacy screens only');
  if (!SCREEN_KINDS.has(opts.kind)) throw new Error(`--kind ${opts.kind}: one of ${[...SCREEN_KINDS].join(', ')}`);
  if (!opts.readers.length) throw new Error('--reader names the test file that will consume the screen');
  for (const reader of opts.readers) {
    if (!existsSync(join(SERVER, reader))) throw new Error(`--reader ${reader}: no such file under apps/server`);
  }
  if (!/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[\w./-]+\.txt$/.test(opts.file)) {
    throw new Error(`--file ${opts.file}: a relative .txt path inside fixtures/`);
  }
  const base = opts.file.split('/').at(-1);
  if (!base.includes(opts.agent) || !base.includes(opts.cliVersion)) {
    throw new Error(`--file ${opts.file}: a new capture's name carries its agent and CLI version`);
  }

  const { raw, width: paneWidth, height: paneHeight } = capture(opts);
  const text = sanitizeScreen(raw, opts.replacements);
  refuseMachineNames(text);
  const lines = text.replace(/\n$/, '').split('\n');
  const width = paneWidth || Math.max(...lines.map(chars));
  const height = paneHeight || lines.length;
  if (opts.width && Number(opts.width) !== width) throw new Error(`--width ${opts.width}, but the pane is ${width} wide`);
  if (opts.height && Number(opts.height) !== height) throw new Error(`--height ${opts.height}, but the pane is ${height} high`);
  if (!base.endsWith(`-${width}x${height}.txt`)) {
    throw new Error(`--file ${opts.file}: the name ends with the pane size, -${width}x${height}.txt`);
  }

  const fixturesDir = resolve(opts.fixturesDir ?? join(SERVER, 'server', 'fixtures'));
  const manifestPath = resolve(opts.manifest ?? join(SERVER, 'server', 'fixtures-manifest.json'));
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const entry = {
    file: opts.file, agent: opts.agent, cliVersion: opts.cliVersion, kind: opts.kind,
    width, height, readers: opts.readers,
  };
  const at = manifest.screens.findIndex((s) => s.file === opts.file);
  const target = join(fixturesDir, opts.file);
  if ((at >= 0 || existsSync(target)) && !opts.force) {
    throw new Error(`${opts.file} already exists; --force rewrites the fixture and its entry`);
  }
  if (at >= 0) manifest.screens[at] = entry; else manifest.screens.push(entry);

  if (opts.dryRun) {
    console.log(text);
    console.log(JSON.stringify(entry));
    console.log('dry run: nothing written');
    return entry;
  }
  mkdirSync(dirname(target), { recursive: true });
  const wrote = !existsSync(target);
  writeFileSync(target, text);
  try {
    const tmp = `${manifestPath}.tmp`;
    writeFileSync(tmp, manifestText(manifest));
    renameSync(tmp, manifestPath);
  } catch (error) {
    if (wrote) rmSync(target, { force: true });
    throw error;
  }
  console.log(`wrote fixtures/${opts.file} (${width}x${height}) and its manifest entry`);
  console.log('read the diff with a second pair of eyes before it lands');
  return entry;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
