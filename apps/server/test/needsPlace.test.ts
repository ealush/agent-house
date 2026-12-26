// Where what needs you belongs (web/needsPlace.ts): all of it in the main Inbox, a Space only its own, and what can't be placed in none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ReviewAlert, State } from '../web/api.ts';
import { incidentIn, needsBy, reviewIn, saidIn } from '../web/needsPlace.ts';
import { placedSpace } from '../web/inboxProject.ts';
import { needsYou } from '../web/status.ts';

const spaced = new Set(['desk']);
const [orbit, atlas, none] = ['Orbit', 'Atlas', ''].map((name) => ({ name, host: 'desk' }));
const win = (uid: string, space: string | null, more = {}) => ({ uid, host: 'desk', project: 'api', status: 'busy', ...(space ? { space } : {}), ...more });
const past = (ref: string, space: string | null, more = {}) => ({ ref, host: 'desk', project: 'api', at: 1, ...(space ? { space } : {}), ...more });
const cut = (incident: string, midTurn: boolean) => ({ interrupted: { cause: 'host_restart', at: 1, lastSeenAt: 1, incident, lastStatus: 'busy', midTurn } });
const alert = (more = {}) => ({ kind: 'ready', stackId: 's', stackTitle: 'S', pr: 1, role: '', title: 'A layer', at: 1, ...more }) as ReviewAlert;
const asks = (uid?: string) => ({ id: 'j', name: 'n', runId: `r-${uid}`, title: 't', body: '', ...(uid ? { from: { uid, title: 'x', agent: null } } : {}) });
const state = (more = {}) => ({ hostname: 'desk', windows: [win('o1', 'Orbit'), win('a1', 'Atlas'), win('n1', null), win('far', 'Orbit', { host: 'mac' })], history: [past('a2', 'Atlas')], ...more }) as unknown as State;

test('what a session asked or told is where that session is, running or past', () => {
  const s = state();
  const at = (uid?: string) => [orbit, atlas, none].filter((p) => saidIn(s, uid, p, spaced)).map((p) => p.name);
  assert.deepEqual(at('o1'), ['Orbit']);
  assert.deepEqual(at('a2'), ['Atlas'], 'found in History');
  assert.deepEqual(at('n1'), [''], 'a session in no Space');
  for (const uid of [undefined, 'gone']) assert.deepEqual(at(uid), [], "one that can't be placed is in none, not even Not in a Space");
  assert.deepEqual(at('far'), [], "another machine's session with that id didn't ask it");
  for (const uid of ['o1', 'a2', 'n1', undefined, 'gone', 'far']) assert.equal(saidIn(s, uid, null, spaced), true, 'the main Inbox has everything');
});

test("on an older host, which has no Spaces to say, a session's project is its place", () => {
  assert.equal(saidIn(state(), 'n1', { name: 'api', host: 'desk' }, new Set()), true);
});

test("a review is where its repository's sessions are; one from an older host only in the main Inbox", () => {
  const at = (r: ReviewAlert) => [null, orbit, atlas, none].filter((p) => reviewIn(r, 'desk', p, spaced)).map((p) => (p ? p.name : 'Inbox'));
  assert.deepEqual(at(alert({ project: 'api', space: 'Atlas' })), ['Inbox', 'Atlas']);
  assert.deepEqual(at(alert({ project: 'loose' })), ['Inbox', '']);
  assert.deepEqual(at(alert()), ['Inbox']);
});

test('sessions cut off together: a Space has its own of them, counted as such', () => {
  const i = { id: 'i', cause: 'host_restart' as const, at: 1, count: 4, midTurn: 3 };
  const s = state({ history: [past('1', 'Orbit', cut('i', true)), past('2', 'Orbit', cut('i', false)), past('3', 'Atlas', cut('i', true)), past('4', 'Orbit', cut('other', true))] });
  assert.equal(incidentIn(i, s, null, spaced), i);
  assert.deepEqual(incidentIn(i, s, orbit, spaced), { ...i, count: 2, midTurn: 1 });
  assert.deepEqual(incidentIn(i, s, atlas, spaced), { ...i, count: 1, midTurn: 1 });
  assert.equal(incidentIn(i, s, none, spaced), null);
});

test('how many need you in each Space: questions, reviews and sessions cut off too; the badge still counts all', () => {
  const s = state({
    windows: [win('o1', 'Orbit', { status: 'waiting' }), win('a1', 'Atlas')],
    history: [past('a2', 'Atlas', cut('i', true)), past('a3', 'Atlas', cut('i', true)), past('o2', 'Orbit', cut('i', true))],
    jobs: { next: [], running: [], uncertain: [], waiting: [asks('a1'), asks('a2'), asks(), asks('gone')] },
    review: { alerts: [alert({ project: 'api', space: 'Atlas' }), alert()], fixing: [], branches: [] },
    interruptions: { count: 3, midTurn: 3, incidents: [{ id: 'i', cause: 'host_restart', at: 1, count: 3, midTurn: 3 }] },
  });
  assert.deepEqual([...needsBy(s, (x) => placedSpace(x, spaced))].sort(), [['Atlas', 4], ['Orbit', 2]], 'two questions, a review and the card of sessions cut off; a request and that card');
  assert.equal(needsYou(s), 8, "with what can't be placed");
});
