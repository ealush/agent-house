// The words of a session's own setup (web/setupSays.ts; docs/spec/18-checkouts.md, CHK-7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RowSetup } from '../web/api.ts';
import { reason, setupOf } from '../web/setupSays.ts';

test('why a setup failed is the line that says it, not the one its output ends with', () => {
  // As the tools print them.
  const pnpm = 'Error: ERR_PNPM_FETCH_404\n\n  × installing dependencies\n  ╰─▶ Failed to resolve dependency tree: GET https://registry.example/harbor-tariffs: Not Found - 404\n      \n      Failed to resolve harbor-tariffs@^2.1.0\n  help: harbor-tariffs is not in the npm registry, or you have no permission to fetch it.\n\n        No authorization header was set for the request.\n';
  const npm = 'npm warn deprecated inflight@1.0.6: This module is not supported, and leaks memory: error-prone\nnpm error code E404\nnpm error 404 Not Found - GET https://registry.example/harbor-tariffs - Not found\nnpm error 404\nnpm error A complete log of this run can be found in: /home/me/.npm/_logs/debug-0.log\n';
  const cargo = '   Compiling harbor v0.1.0\nwarning: unused import: `std::fs`\nerror[E0432]: unresolved import `tariffs`\n --> src/main.rs:1:5\nerror: could not compile `harbor` (bin "harbor") due to 1 previous error\n';
  const python = 'Traceback (most recent call last):\n  File "setup.py", line 1, in <module>\n    import tariffs\nModuleNotFoundError: No module named \'tariffs\'\n';
  for (const [said, why] of [
    [pnpm, 'Failed to resolve dependency tree: GET https://registry.example/harbor-tariffs: Not Found - 404'],
    [npm, 'npm error 404 Not Found - GET https://registry.example/harbor-tariffs - Not found'],
    [cargo, 'error[E0432]: unresolved import `tariffs`'],
    [python, "ModuleNotFoundError: No module named 'tariffs'"],
    ['bash: pnpm: command not found\n', 'bash: pnpm: command not found'],
    ['Found 0 errors.\nsrc/error.ts done\nleft with work to do\n', 'left with work to do'],
    ['Error: ERR_SOMETHING\nbye\n', 'Error: ERR_SOMETHING'],
    ['took it all away\n\n', 'took it all away'],
    ['\n \n', ''],
  ]) assert.equal(reason(said), why);
});

test('a session says how its setup went, and nothing when it went well', () => {
  const of = (is: Partial<RowSetup>) => setupOf({ state: 'done', command: 'make', at: 5, exit: null, why: null, left: [], again: null, ...is } as RowSetup);
  assert.equal(of({}), null);
  const missing = 'The agent started without it, so what it installs or makes may be missing here.';
  assert.deepEqual([of({ state: 'failed', exit: 2 })?.says, of({ state: 'failed', exit: 2 })?.note, of({ state: 'failed', exit: 2 })?.title], ['Setup failed', missing, `Ended with exit code 2: make. ${missing}`]);
  assert.deepEqual([of({ state: 'failed', exit: 130 })?.says, of({ state: 'failed', exit: 130 })?.failed], ['Setup stopped', undefined], 'you stopped it');
  assert.equal(of({ state: 'unknown' })?.says, 'Setup may be unfinished');
  assert.match(of({ state: 'unknown' })!.note, /^It ran .+\. How it ended wasn’t seen, so what it installs or makes may be missing here\.$/);
  assert.deepEqual([of({ state: 'running' })?.says, of({ state: 'running' })?.since], ['Setting up', 5]);
  assert.equal(of({ state: 'running', why: 'Nothing of it has run. To run it, enter this: source /home/me/go' }), null, 'one that waits for you is a request, which says it');
  assert.equal(of({ state: 'done', left: [{ path: '.env', why: 'isn’t there' }] })?.says, '1 file not copied');
});
