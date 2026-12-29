// What Settings says before and after clearing the uploads folder (web/clearWords.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearedWords, clearQuestion, heldWords } from '../web/clearWords.ts';

test('the question says what stays only to a host that keeps it (uploads 3); an older one is asked as ever', () => {
  const keeps = 'Pasted and dropped files are deleted, also ones your conversations still show. Files a waiting message, draft, job, note or your recent prompts still need stay, and so does everything from the last day.';
  const all = 'Everything in ~/.cache/ah/uploads is deleted.';
  assert.equal(clearQuestion({ uploads: 3 }), keeps);
  assert.equal(clearQuestion({ uploads: 4 }), keeps);
  assert.equal(clearQuestion({ uploads: 2 }), all);
  assert.equal(clearQuestion({}), all);
  assert.equal(clearQuestion(undefined), all, 'a host that hasn’t said: nothing is promised');
});

test('what was done: how many went, and that the rest stay because they are needed or new', () => {
  assert.equal(clearedWords({ removed: 12, kept: 5 }), 'Deleted 12 files. 5 stay: still needed, or newer than a day.');
  assert.equal(clearedWords({ removed: 1, kept: 1 }), 'Deleted 1 file. 1 stays: still needed, or newer than a day.');
  assert.equal(clearedWords({ removed: 0, kept: 2 }), 'Nothing deleted. 2 stay: still needed, or newer than a day.');
  assert.equal(clearedWords({ removed: 3, kept: 0 }), 'Deleted 3 files.');
  assert.equal(clearedWords({ removed: 0, kept: 0 }), 'Uploads folder is already empty.');
});

test('an older host says only how many went, and is worded as it always was', () => {
  assert.equal(clearedWords({ removed: 0 }), 'Uploads folder is already empty.');
  assert.equal(clearedWords({ removed: 1 }), 'Cleared 1 file from the uploads folder.');
  assert.equal(clearedWords({ removed: 4 }), 'Cleared 4 files from the uploads folder.');
});

test('when words still to run are about the whole folder, the page says whose, by title', () => {
  assert.equal(clearedWords({ removed: 0, kept: 2, held: { kind: 'job', title: 'Sort pictures' } }), 'Nothing deleted: the job “Sort pictures” works on the whole folder.');
  assert.equal(clearedWords({ removed: 3, kept: 9, held: { kind: 'draft', title: 'Atlas' } }), 'Deleted 3 files. The rest stay: a draft for “Atlas” is about the whole folder.');
  assert.equal(heldWords({ kind: 'message', title: 'Orbit' }), 'a message waiting for “Orbit” is about the whole folder');
  assert.equal(heldWords({ kind: 'move', title: 'Orbit' }), 'the move of “Orbit” still needs the whole folder');
  assert.equal(heldWords({ kind: 'copy', title: '' }), 'a conversation is still being copied to another agent, and its attachments aren’t all known yet');
  // One seen only as it was saved has no title yet.
  assert.equal(heldWords({ kind: 'job', title: '' }), 'a job works on the whole folder');
  assert.equal(heldWords({ kind: 'message', title: '' }), 'a waiting message is about the whole folder');
  assert.equal(heldWords({ kind: 'draft', title: '' }), 'a draft is about the whole folder');
  assert.equal(heldWords({ kind: 'move', title: '' }), 'the move of a session still needs the whole folder');
  assert.equal(heldWords({ kind: 'of a newer host', title: 'x' }), 'something still to run needs the whole folder');
});
