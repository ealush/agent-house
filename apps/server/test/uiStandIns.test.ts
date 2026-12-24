// A browser test that stands in answers (`page.route`) opens its pages without ah's service
// worker, or says by name that it needs it (test/ui/withoutWorker.ts says why).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dirname, 'ui');
const LAUNCH = /\b(?:chromium|webkit|firefox)\.launch\(/;

/** Whether a file of browser tests starts a browser a stand-in can't be trusted in. */
const unsafe = (file: string, src: string) =>
  // A host other files open pages through (reviewHost.ts, voiceHost.ts) stands in for all of them.
  (/\.route\(/.test(src) || !file.endsWith('.test.ts')) && src.split('\n').some((line) => LAUNCH.test(line) && !line.includes('withoutWorker('));

test('every browser test that stands in answers has a browser without the service worker', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'withoutWorker.ts');
  const found = files.filter((f) => unsafe(f, readFileSync(join(dir, f), 'utf8')));
  assert.deepEqual(found, [], `wrap the browser they launch: withoutWorker(await chromium.launch(…))`);
});

test('the search finds one that has not, and leaves alone what stands in nothing', () => {
  const bare = 'browser = await chromium.launch({});\n';
  assert.equal(unsafe('a.test.ts', bare + "await page.route('**/api/x', f);"), true);
  assert.equal(unsafe('aHost.ts', bare), true);
  assert.equal(unsafe('a.test.ts', bare), false);
  assert.equal(unsafe('a.test.ts', "browser = withoutWorker(await chromium.launch({}));\nawait page.route('**/api/x', f);"), false);
});
