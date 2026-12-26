// What a session's box says of words it was given: whose they are as the host knows it
// (server/drafts.ts `by`), whatever device the one who wrote them claims to be.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceName } from '../web/api.ts';
import { ahLabel, fromLine, fromWhat } from '../web/messageFrom.ts';
import { draftLine } from '../web/useDraftSync.ts';

const draft = (device: string, by?: object) => draftLine({ text: 'Push it', at: 1, device, client: 'c', ...(by ? { by } : {}) } as Parameters<typeof draftLine>[0]);

test('the box says who wrote its words, also under this device’s own name', () => {
  const here = deviceName();
  assert.equal(draft(here, { kind: 'unknown' }), 'Sender unknown · read it before you send');
  assert.equal(draft(here, { kind: 'you' }), `Continued from ${here}`, 'another of yours by the same name');
  assert.equal(draft(here, { kind: 'you', here: true }), null, 'this one’s own');
  assert.equal(draft('iPhone', { kind: 'later' }), 'Sender unknown · read it before you send', 'a kind from a later host is nobody this page can name');
  // A host from before says a device's name and no more.
  assert.deepEqual([draft('iPhone'), draft(here)], ['Continued from iPhone', null]);
});

test('a message nobody can be named for is never said to be from a session, or from Agent House', () => {
  const from = { kind: 'message', event: 'unknown', session: 'a1', title: 'Sender unknown' } as const;
  assert.deepEqual([fromLine(from), fromWhat(from)], ['Sender unknown', '']);
  assert.equal(fromLine({ kind: 'message', session: 'a1', title: 'Tests' }), 'Message from Tests');
  assert.equal(ahLabel({ kind: 'event', event: 'mail', session: 'a1', by: 'ah' }), 'Mail');
});
