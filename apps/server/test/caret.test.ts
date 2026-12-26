// The caret in a Hebrew line is at its left end, where the next letter goes (web/caretDir.ts). Safari
// put it at the right one; Chromium never did, so this asks WebKit itself where one exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { lineDirection } from '../web/caretDir.ts';

test('the direction a box takes is the line the caret is in', () => {
  assert.equal(lineDirection('שלום', 4), 'rtl');
  assert.equal(lineDirection('שלום\nhello', 3), 'rtl');
  assert.equal(lineDirection('שלום\nhello', 4), 'rtl', 'at the end of the first line');
  assert.equal(lineDirection('שלום\nhello', 5), 'ltr', 'at the start of the second');
  assert.equal(lineDirection('npm שלום', 8), 'ltr', 'its first letter decides');
  assert.equal(lineDirection('123 — שלום', 2), 'rtl', 'digits and punctuation do not');
  for (const [text, at] of [['', 0], ['שלום\n', 5], ['?!', 1]] as const) assert.equal(lineDirection(text, at), null);
});

const has = spawnSync('python3', ['-c', "import gi; gi.require_version('Gtk','3.0'); gi.require_version('WebKit2','4.1'); from gi.repository import WebKit2"]).status === 0 && spawnSync('broadwayd', ['--help']).status === 0;

const source = (file: string) => stripTypeScriptTypes(readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8')).replace(/^import .*$/gm, '').replace(/^export /gm, '');
// Two marks and two spaces: WebKit tells an input method about the first one only with the next letter, in English too.
const CASES = [['hebrew', 'שלום עולם', 0], ['punctuation', 'שלום עולם!!', 0], ['space', 'שלום  ', 0], ['mixed', 'שלום npm test', 0], ['second', 'שלום\nעוד', 0], ['english', 'hello', 0], ['english under hebrew', 'שלום\nhello', 0], ['hebrew in english', 'npm שלום', 0], ['at its start', 'שלום', 4], ['empty', '', 0]] as const;

/** Told to stop, and gone. */
async function stop(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const gone = once(child, 'exit');
  child.kill();
  await gone;
}

async function carets(script: string): Promise<Record<string, number>> {
  const port = await new Promise<number>((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });
  const display = `:${20 + (port % 400)}`;
  const screen = spawn('sh', ['-c', 'ulimit -c 0; exec broadwayd "$@"', 'sh', '-a', '127.0.0.1', '-p', String(port), display], { stdio: 'ignore' });
  let run: ChildProcess | undefined;
  let late: NodeJS.Timeout | undefined;
  try {
    await new Promise((r) => setTimeout(r, 600));
    const env: NodeJS.ProcessEnv = { ...process.env, GDK_BACKEND: 'broadway', BROADWAY_DISPLAY: display };
    delete env.WAYLAND_DISPLAY;
    delete env.DISPLAY;
    const asked = spawn('python3', ['-I', fileURLToPath(new URL('./fixtures/webkit-caret.py', import.meta.url)), script, JSON.stringify(CASES)], { env, stdio: 'pipe' });
    run = asked;
    let err = '';
    asked.stderr.on('data', (d) => (err += d));
    const lines = await new Promise<string[]>((ok, no) => {
      let out = '';
      const early = (why: string) => no(new Error(`${why}, with ${out.split('\n').length - 1} of ${CASES.length} cases in: ${err}`));
      asked.stdout.on('data', (d) => {
        out += d;
        const whole = out.split('\n').slice(0, -1);
        if (whole.length === CASES.length) ok(whole);
      });
      asked.on('error', no);
      asked.on('close', (code, signal) => early(`the script ended by itself (${signal ?? code})`));
      late = setTimeout(() => early('nothing more came in 50 s'), 50_000);
    });
    return Object.fromEntries(lines.map((l) => JSON.parse(l)).map((r) => [r.name, r.x]));
  } finally {
    clearTimeout(late);
    // The display first: GTK 3's broadwayd aborts, and dumps core, when a client leaves it.
    await stop(screen);
    if (run) await stop(run);
  }
}

test("WebKit: the caret after Hebrew is at the line's left end, after English at its right", { skip: has ? false : 'no WebKitGTK here', timeout: 60_000 }, async () => {
  const [bare, ours] = await Promise.all([carets('0'), carets(`(() => {${source('bidi.ts').split('// ---------- Markdown')[0]};${source('caretDir.ts')};installCaretDirection(document)})()`)]);
  // Its box's text runs from 10 to 390, with room for the field's own edges.
  const right = ours['at its start'];
  const left = ours.empty;
  assert.ok(right - left > 300, `the box's two sides: ${JSON.stringify(ours)}`);
  for (const name of ['hebrew', 'punctuation', 'space', 'mixed', 'second']) {
    assert.ok(ours[name] < right - 20, `${name}: the caret is left of its words: ${JSON.stringify(ours)}`);
  }
  assert.ok(ours.punctuation < ours.hebrew, 'past the mark that ends the sentence');
  for (const name of ['english', 'english under hebrew', 'hebrew in english']) assert.ok(ours[name] > left + 30, `${name}: ${JSON.stringify(ours)}`);
  // What this is for: without it WebKit stands at the beginning. Equal one day, caretDir.ts can go.
  assert.ok(bare.hebrew >= right - 2, `WebKit has fixed it: ${JSON.stringify(bare)}`);
});
