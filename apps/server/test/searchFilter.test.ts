// Search's chips (web/searchFilter.ts), read as the app reads them: the cases are
// SwitcherTests.searchsStatusChipKeepsTheSessionsInAnyOfThePickedStates (apps/ios, #213), plus
// the when and host chips the lists share with what was said, and notes found by their words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeness, rate, score } from '../web/fuzzy.ts';
import { filterLive, filterPast, rangeOf, searchNotes, sinceFrom, statusLabel, type SearchFilters } from '../web/searchFilter.ts';

const none: SearchFilters = { statuses: [], scope: 'all', role: '', since: 'any', from: '', to: '', host: null };
const live = (uid: string, status: string, o: { host?: string; activity?: number } = {}) => ({ uid, key: uid, title: uid, status, host: o.host ?? 'desk', activity: o.activity ?? 1_000, createdAt: 1, reply: null }) as never;
const past = (ref: string, interrupted: boolean, o: { host?: string; at?: number } = {}) => ({ ref, title: ref, host: o.host ?? 'desk', at: o.at ?? 1, interrupted: interrupted ? { cause: 'tmux_server', at: 1, lastSeenAt: 1, incident: 'tmux_server-1', lastStatus: 'busy', midTurn: true } : null }) as never;
const keys = (rows: Array<{ uid?: string; ref?: string }>) => rows.map((r) => r.uid ?? r.ref).sort();

test("the status chip keeps the sessions in any of the picked states, as the app's", () => {
  const rows = [live('asks', 'waiting'), live('runs', 'busy'), live('rests', 'idle'), live('done', 'attention')];
  const history = [past('cut', true), past('over', false)];
  assert.deepEqual(keys(filterLive(rows, none)), ['asks', 'done', 'rests', 'runs'], 'none picked: every one');
  assert.deepEqual(keys(filterLive(rows, { ...none, statuses: ['needsYou'] })), ['asks']);
  assert.deepEqual(keys(filterLive(rows, { ...none, statuses: ['working', 'idle'] })), ['done', 'rests', 'runs'], 'idle and done, as the Inbox has them');
  assert.deepEqual(filterLive(rows, { ...none, statuses: ['interrupted'] }), []);
  assert.deepEqual(keys(filterPast(history, { ...none, statuses: ['interrupted'] })), ['cut']);
  assert.deepEqual(keys(filterPast(history, { ...none, statuses: ['ended'] })), ['over']);
  assert.equal(statusLabel([]), 'Any status');
  assert.equal(statusLabel(['interrupted', 'working']), 'Working, Interrupted');
  assert.equal(statusLabel(['idle', 'ended', 'working']), '3 statuses');
});

test('when and host narrow the lists too; look-in and who said it only what was said', () => {
  const now = 100 * 86_400_000;
  const day = 86_400;
  const rows = [live('today', 'idle', { activity: now / 1000 - 3600 }), live('lastweek', 'idle', { activity: now / 1000 - 5 * day }), live('away', 'idle', { host: 'laptop', activity: now / 1000 - 60 })];
  const history = [past('fresh', false, { at: now / 1000 - 3600 }), past('old', false, { at: now / 1000 - 40 * day })];
  assert.equal(sinceFrom('any', now), null);
  assert.equal(sinceFrom('day', now), now - 86_400_000);
  assert.deepEqual(keys(filterLive(rows, { ...none, since: 'day' }, now)), ['away', 'today']);
  assert.deepEqual(keys(filterLive(rows, { ...none, since: 'week' }, now)), ['away', 'lastweek', 'today']);
  assert.deepEqual(keys(filterPast(history, { ...none, since: 'month' }, now)), ['fresh']);
  assert.deepEqual(keys(filterLive(rows, { ...none, host: 'laptop' })), ['away']);
  assert.deepEqual(keys(filterLive(rows, { ...none, scope: 'chats', role: 'user' })), ['away', 'lastweek', 'today']);
});

test('notes are found by every word, in the title, the text or the Space, title matches first', () => {
  const notes = [
    { id: 'a', title: 'Groceries', markdown: 'milk and the release checklist', project: null, createdAt: 3 },
    { id: 'b', title: 'Release plan', markdown: '- cut the branch', project: { host: 'desk', path: '/code/vest' }, createdAt: 1 },
    { id: 'c', title: '', markdown: 'nothing here', project: null, createdAt: 2 },
  ] as never;
  assert.deepEqual(searchNotes(notes, 'release').map((n) => n.id), ['b', 'a'], 'the title match first');
  assert.deepEqual(searchNotes(notes, 'release vest').map((n) => n.id), ['b'], 'every word, the Space included');
  assert.deepEqual(searchNotes(notes, '   '), [], 'nothing typed, nothing found');
  assert.deepEqual(searchNotes(notes, 'e', 1).length, 1, 'at most the limit');
});

test('a custom range keeps what was active from its first day through its last, both ends optional', () => {
  const at = (d: string) => Date.parse(`${d}T12:00:00Z`) / 1000;
  const rows = [live('nov', 'idle', { activity: at('2026-11-20') }), live('dec1', 'idle', { activity: at('2026-12-01') }), live('dec2', 'idle', { activity: at('2026-12-02') })];
  const history = [past('octo', false, { at: at('2026-10-30') }), past('first', false, { at: at('2026-12-01') })];
  const range = (from: string, to: string): SearchFilters => ({ ...none, since: 'custom', from, to });
  assert.deepEqual(rangeOf(range('2026-12-01', '2026-12-01')), { from: Date.parse('2026-12-01T00:00:00Z'), to: Date.parse('2026-12-01T23:59:59.999Z') });
  assert.deepEqual(keys(filterLive(rows, range('2026-12-01', '2026-12-01'))), ['dec1'], 'that day alone');
  assert.deepEqual(keys(filterLive(rows, range('2026-12-01', ''))), ['dec1', 'dec2'], 'from that day on');
  assert.deepEqual(keys(filterLive(rows, range('', '2026-11-30'))), ['nov'], 'until that day');
  assert.deepEqual(keys(filterPast(history, range('2026-11-01', ''))), ['first']);
  assert.deepEqual(keys(filterLive(rows, range('', ''))), ['dec1', 'dec2', 'nov'], 'no dates yet: every one');
  assert.deepEqual(rangeOf({ ...none, since: 'any', from: '2026-12-01' }), { from: null, to: null }, 'dates left from a range are off with a preset');
});


test('what was typed is in the name first, then elsewhere, then only its letters, as the app has it', () => {
  // SwitcherTests.whatYouTypedIsInTheNameFirst (apps/ios) has the same case.
  const all = { 'Launch chief': 'launch', 'Cache headers in the edge function': 'launch', 'Sort the harbour list': 'chief-notes', 'Write the docs': 'launch' };
  const near = (q: string) => Object.entries(all).map(([name, project]) => closeness(q, name, `${name} ${project}`));
  assert.deepEqual(near('chief'), [2, 0, 1, 0]);
  assert.deepEqual(near('Chief LAUNCH'), [2, 0, 0, 0], 'every word, in any order and case');
  assert.deepEqual(near(' '), [2, 2, 2, 2], 'nothing typed: all alike');
  assert.ok(score('chief', 'Cache headers in the edge function') > score('chief', 'Launch chief'), 'letters alone say the opposite: hence the order');
  const found = Object.entries(all).map(([name, project]) => ({ name, ...rate('chief', name, `${name} ${project}`) })).filter((r) => r.s > 0);
  assert.deepEqual(found.sort((a, b) => b.near - a.near || b.s - a.s).map((r) => r.name), ['Launch chief', 'Sort the harbour list', 'Cache headers in the edge function']);
});
