// What counts as a part of the page gone missing (main.tsx reloads for the new build then).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMissingChunk } from '../web/errors.ts';

test('a part of the page that couldn’t load is told from an error in what ran after it', () => {
  for (const said of [
    'Failed to fetch dynamically imported module: https://host/assets/Settings-a1.js',
    'error loading dynamically imported module: https://host/assets/Settings-a1.js',
    'Importing a module script failed.',
    "'text/html' is not a valid JavaScript MIME type.",
    'Unable to preload CSS for /assets/Settings-a1.css',
  ]) assert.equal(isMissingChunk(new TypeError(said)), true, said);
  for (const other of [new DOMException('push service unavailable', 'AbortError'), new TypeError('Failed to fetch'), new Error('409 not signed in'), 'a string', undefined]) assert.equal(isMissingChunk(other), false, String(other));
});
