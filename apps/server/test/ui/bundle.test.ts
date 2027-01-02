// What a cold load of the page has to fetch before it can run: the scripts index.html names
// (the entry and its preloads), in brotli as the host serves them. The markdown renderer, the
// Space page and dialogs, New session and the terminal load later; a change that pulls one of them back
// into the entry shows up here. And the page's font is asked for with the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../..', import.meta.url));
/**
 * KiB of brotli script on the critical path. 226 before the markdown renderer and dialogs left
 * it (190 then). 195 for the design system's shared pieces (web parity stack 3: one physics for
 * every drag and the springs, toasts, which must show offline, the press, dialogs, the status
 * dot); React Aria loads apart, never here. 184 once what only later screens use had left it,
 * the notes on this device with them: the limit stays, the room is for what the first screen needs.
 * 196 once the composer ranks a session's slash commands there (36 bytes over 195).
 */
const ENTRY_BUDGET = 196;

/**
 * The first script names every later file, each with eight characters of its contents' hash, and those compress a little
 * better or worse by chance: the same code weighed 170 bytes more in one folder than in another. Here each has eight made
 * from its name: as random, and the same in every build.
 */
const steady = (script: string) =>
  script.replace(/([\w-]+?)-[\w-]{8}(\.(?:js|css)\b)/g, (_, name: string, ext: string) => `${name}-${createHash('sha256').update(name).digest('base64url').slice(0, 8)}${ext}`);

test('the critical path stays under its budget, and the font is preloaded', { timeout: 300_000 }, () => {
  let dist = process.env.AH_UI_DIST;
  let scratch: string | null = null;
  if (!dist) {
    scratch = mkdtempSync(join(tmpdir(), 'ah-bundle-'));
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  }
  try {
    const html = readFileSync(join(dist, 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]);
    assert.ok(scripts.some((f) => /^assets\/index-/.test(f)), 'the entry');
    const kib = scripts.reduce((n, f) => n + brotliCompressSync(steady(readFileSync(join(dist!, f), 'utf8'))).length, 0) / 1024;
    console.log(`critical path: ${scripts.length} scripts, ${kib.toFixed(1)} KiB brotli (budget ${ENTRY_BUDGET})`);
    assert.ok(kib <= ENTRY_BUDGET, `${kib.toFixed(1)} KiB of script before the page runs, over ${ENTRY_BUDGET}`);
    assert.ok(!scripts.some((f) => /MarkdownView|SpaceDialogs|SpacePortal|TerminalSurface|GuiSurface|NewDialog|CommandPalette|GateView|InterruptedCard|clientLog|launchChange|fittedTones|readingTones/.test(f)), `loaded on demand, not with the page: ${scripts.join(', ')}`);
    // What builds a "Copy details" block loads late, as the failure shows (web/copyDetails.ts):
    // its own file, and none of its words in the first load.
    assert.ok(readdirSync(join(dist, 'assets')).some((f) => /^CopyDetails-[\w-]+\.js$/.test(f)), 'the copy-details builder is a file of its own');
    assert.ok(!scripts.some((f) => /CopyDetails/.test(f)), `the copy-details builder loads with the page: ${scripts.join(', ')}`);
    // The host answers an empty script or style as missing (main.ts): one in a build would load the page again and again.
    assert.deepEqual(readdirSync(join(dist, 'assets')).filter((f) => !readFileSync(join(dist!, 'assets', f)).length), [], 'no file of the build is empty');
    // New session is fetched once the page is idle, or when it opens: not part of the entry (its own words aren't there).
    const critical = scripts.map((f) => readFileSync(join(dist!, f), 'utf8')).join('\n');
    assert.ok(!critical.includes('Session started. The first message did not send.'), 'New session is in the entry');
    // What each command does is read in the palette and the shortcut table, which load it themselves.
    const described = scripts.filter((f) => readFileSync(join(dist!, f), 'utf8').includes('Search the actions you can run right now'));
    assert.deepEqual(described, [], "the commands' sentences load with the palette, not the page");
    // A conversation's styles come with the first conversation (web/gui/styles.ts); the page names them, so an idle browser and the service worker have them.
    const sheets = [...html.matchAll(/<link rel="stylesheet"[^>]*href="\/(assets\/[^"]+)"/g)].map((m) => readFileSync(join(dist!, m[1]), 'utf8')).join('\n');
    assert.ok(sheets.includes('.side-session'), "the page's own styles");
    assert.ok(!sheets.includes('.gui-feed'), "the conversation's styles are in the page's first load");
    const ahead = /<link rel="prefetch" as="style" href="\/(assets\/gui-[^"]+\.css)">/.exec(html);
    assert.ok(ahead && readFileSync(join(dist, ahead[1]), 'utf8').includes('.gui-feed'), 'named to be fetched ahead');
    assert.match(html, /<link rel="preload" as="font" type="font\/woff2" crossorigin(="")? href="\/assets\/rubik-latin-wght-normal-[\w-]+\.woff2">/);
    // The commit the page was built from is named in it only from a clean checkout
    // (cleanCommit.ts, tested by itself): "Copy details" names it as the page's version,
    // or says nothing. Here only that a commit, if named, is one: this page may have
    // been built earlier (AH_UI_DIST) than the checkout as it stands now.
    const named = /<meta name="ah-commit" content="([^"]+)">/.exec(html)?.[1];
    assert.ok(named === undefined || /^[0-9a-f]{40}$/.test(named), `a page names a commit or nothing, not ${named}`);
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
});
