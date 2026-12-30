import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Win } from '../web/api.ts';
import { applyGroupOrder, besides, groupedSections, lastActive, movedSessionOrders, PINNED_SECTION, pinsFirst, RECENT_SECTION, saveGroupMove, sidebarOrder, sidebarSections, sortWindows, spokeAt, standing, startedHere, yoursAt } from '../web/sessionOrder.ts';

function win(partial: Pick<Win, 'key' | 'project' | 'host' | 'status' | 'activity'> & Partial<Win>): Win {
  return { pinned: false, order: null, createdAt: 0, uid: partial.key, ...partial } as Win;
}

const keys = (windows: Win[]) => windows.map((w) => w.key);

test('sidebar order keeps each project together in opening order', () => {
  const windows = [
    win({ key: 'ah-new', project: 'ah', host: 'local', status: 'idle', activity: 1, createdAt: 30 }),
    win({ key: 'code', project: 'code', host: 'local', status: 'waiting', activity: 99, createdAt: 20 }),
    win({ key: 'ah-old', project: 'ah', host: 'local', status: 'busy', activity: 50, createdAt: 10 }),
  ];
  // A flat sort follows opening time, so code sits between the two ah rows.
  assert.deepEqual(keys(sortWindows(windows)), ['ah-old', 'code', 'ah-new']);
  assert.deepEqual(keys(sidebarOrder(windows, false)), ['ah-old', 'ah-new', 'code']);
});

test('in the sidebar a pin stands over every project, and moves no block', () => {
  const windows = [
    win({ key: 'ah-pin', project: 'ah', host: 'local', status: 'idle', activity: 1, createdAt: 20, pinned: true }),
    win({ key: 'ah-old', project: 'ah', host: 'local', status: 'idle', activity: 2, createdAt: 10 }),
    win({ key: 'code-wait', project: 'code', host: 'local', status: 'waiting', activity: 9, createdAt: 5 }),
  ];
  assert.deepEqual(keys(sortWindows(windows)), ['ah-pin', 'code-wait', 'ah-old']);
  assert.deepEqual(keys(sidebarOrder(windows, false)), ['ah-pin', 'code-wait', 'ah-old']);
  assert.deepEqual(sidebarSections(windows, false).map((s) => s.id), [PINNED_SECTION, 'code', 'ah']);
  // Grouped in the Inbox, it's in its project's block, on top.
  assert.deepEqual(groupedSections(windows, false).map((s) => [s.id, keys(s.windows)]), [['code', ['code-wait']], ['ah', ['ah-pin', 'ah-old']]]);
});

test('pinned in the sidebar: in your order across projects, a Chief with all its workers; a project left empty goes, a Space stays, the blocks keep their places', () => {
  const one = (key: string, project: string, createdAt: number, more: Partial<Win> = {}) => win({ key, project, host: 'pins', status: 'idle', activity: 1, createdAt, ...more });
  const chief = one('chief', 'ah', 1, { pinned: true, order: 200, supervision: { role: 'chief', space: null, tags: [] } as unknown as Win['supervision'] });
  const under = { supervision: { role: 'worker', managedBy: 'chief', space: null, tags: [] } as unknown as Win['supervision'] };
  const windows = [chief, one('w-code', 'code', 3, under), one('w-ah', 'ah', 2, under), one('solo', 'solo', 4, { pinned: true, order: 100 }), one('port', 'x', 5, { pinned: true, order: 300, space: 'Harbour' }), one('code', 'code', 6), one('ah', 'ah', 7)];
  const blocks = (ws: Win[]) => sidebarSections(ws, false, [], 'project', ['Harbour']).map((s) => [s.id, keys(s.windows)]);
  assert.deepEqual(blocks(windows), [[PINNED_SECTION, ['solo', 'chief', 'w-ah', 'w-code', 'port']], ['Harbour', []], ['ah', ['ah']], ['code', ['code']]]);
  assert.deepEqual(blocks(windows.map((w) => ({ ...w, pinned: false }))).map(([id]) => id), ['Harbour', 'ah', 'code', 'solo'], 'none pinned: no such heading, and the same order');
  assert.deepEqual(sidebarSections(windows, false, [], 'recent').map((s) => s.id), [RECENT_SECTION], 'the one list has them on top as it is');
});

test('drag order stays inside the project block', () => {
  const before = [
    win({ key: 'ah-a', project: 'ah', host: 'local', status: 'idle', activity: 10, createdAt: 10, order: 100 }),
    win({ key: 'ah-b', project: 'ah', host: 'local', status: 'idle', activity: 5, createdAt: 11, order: 300 }),
    win({ key: 'code', project: 'code', host: 'local', status: 'waiting', activity: 99, createdAt: 20, order: 200 }),
  ];
  assert.deepEqual(keys(sortWindows(before)), ['ah-a', 'code', 'ah-b']);
  assert.deepEqual(keys(sidebarOrder(before, false)), ['ah-a', 'ah-b', 'code']);

  const after = before.map((w) => (w.key === 'ah-a' ? { ...w, order: 400 } : w));
  assert.deepEqual(keys(sortWindows(after)), ['code', 'ah-b', 'ah-a']);
  assert.deepEqual(keys(sidebarOrder(after, false)), ['ah-b', 'ah-a', 'code']);
});

test('status and activity never reorder sessions or projects', () => {
  const quiet = [
    win({ key: 'ah-old', project: 'ah', host: 'local', status: 'idle', activity: 1, createdAt: 10 }),
    win({ key: 'ah-new', project: 'ah', host: 'local', status: 'idle', activity: 2, createdAt: 20 }),
    win({ key: 'code', project: 'code', host: 'local', status: 'idle', activity: 3, createdAt: 30 }),
  ];
  const hot = quiet.map((w) => (w.key === 'code' ? { ...w, status: 'waiting' as const, activity: 999 } : w.key === 'ah-new' ? { ...w, status: 'busy' as const, activity: 500 } : w));
  assert.deepEqual(keys(sidebarOrder(quiet, false)), ['ah-old', 'ah-new', 'code']);
  assert.deepEqual(keys(sidebarOrder(hot, false)), ['ah-old', 'ah-new', 'code']);
});

test('multiple hosts group by host in opening order', () => {
  const windows = [
    win({ key: 'a-wait', project: 'ah', host: 'a', status: 'waiting', activity: 1, createdAt: 20 }),
    win({ key: 'b-busy', project: 'ah', host: 'b', status: 'busy', activity: 2, createdAt: 10 }),
    win({ key: 'a-idle', project: 'other', host: 'a', status: 'idle', activity: 3, createdAt: 30 }),
  ];
  assert.deepEqual(keys(sidebarOrder(windows, true)), ['b-busy', 'a-wait', 'a-idle']);
});

test('a saved block order wins, and a newly opened project appends', () => {
  const windows = [
    win({ key: 'a', project: 'ah', host: 'local', status: 'idle', activity: 1, createdAt: 10 }),
    win({ key: 'c', project: 'code', host: 'local', status: 'waiting', activity: 9, createdAt: 20 }),
    win({ key: 'e', project: 'emoji', host: 'local', status: 'busy', activity: 8, createdAt: 30 }),
  ];
  assert.deepEqual(applyGroupOrder(['ah', 'code', 'emoji'], ['emoji', 'ah']), ['emoji', 'ah', 'code']);
  assert.deepEqual(keys(sidebarOrder(windows, false, ['emoji', 'ah'])), ['e', 'a', 'c']);
});

test('dragging a block keeps closed blocks in their saved slots', () => {
  assert.deepEqual(saveGroupMove(['ah', 'code', 'emoji'], ['ah', 'hidden', 'code', 'emoji'], 'ah', 'emoji', true), ['code', 'hidden', 'emoji', 'ah']);
  assert.deepEqual(saveGroupMove(['ah', 'code'], [], 'code', 'ah', false), ['code', 'ah']);
});

test('a session that was never arranged keeps its opening place', () => {
  const windows = [
    win({ key: 'http', project: 'cwd', host: 'local', status: 'idle', activity: 80, createdAt: 21, order: 5200 }),
    win({ key: 'verify', project: 'cwd', host: 'local', status: 'idle', activity: 70, createdAt: 15 }),
    win({ key: 'rebuild', project: 'emoji', host: 'local', status: 'busy', activity: 100, createdAt: 10, order: 4400 }),
    win({ key: 'fix', project: 'ah', host: 'local', status: 'busy', activity: 100, createdAt: 40, order: 5600 }),
  ];
  const expected = ['rebuild', 'verify', 'http', 'fix'];
  assert.deepEqual(keys(sidebarOrder(windows, false)), expected);
  const hot = windows.map((w) => (w.key === 'fix' ? { ...w, status: 'waiting' as const, activity: 999 } : w));
  assert.deepEqual(keys(sidebarOrder(hot, false)), expected);
});

test('a session drag can land after the last row, and unarranged rows get stable keys', () => {
  const list = [
    win({ key: 'a', project: 'ah', host: 'local', status: 'idle', activity: 1, createdAt: 10, order: 100, uid: 'a' }),
    win({ key: 'b', project: 'ah', host: 'local', status: 'busy', activity: 9, createdAt: 20, order: 200, uid: 'b' }),
    win({ key: 'c', project: 'ah', host: 'local', status: 'waiting', activity: 8, createdAt: 30, order: 300, uid: 'c' }),
  ];
  assert.deepEqual(movedSessionOrders(list, 'a', 'c', true), [{ key: 'a', order: 400 }]);
  assert.deepEqual(movedSessionOrders(list, 'c', 'a', false), [{ key: 'c', order: 0 }]);

  const holes = list.map((w) => (w.key === 'b' ? { ...w, order: null } : w));
  assert.deepEqual(movedSessionOrders(holes, 'c', 'a', false), [
    { key: 'c', order: 100 },
    { key: 'a', order: 200 },
    { key: 'b', order: 300 },
  ]);
});

const team = (t: { w: Win; workers: Win[] }) => [t.w.key, ...keys(t.workers)];

test('pinned on top, then each Chief with its workers, then the rest: each session in one place', () => {
  const at = { project: 'ah', host: 'local', status: 'idle' as const, activity: 1 };
  const chief = (key: string, more: Partial<Win> = {}) => win({ ...at, key, uid: key, supervision: { role: 'chief' }, ...more } as Win);
  const worker = (key: string, managedBy: string, more: Partial<Win> = {}) => win({ ...at, key, uid: key, supervision: { role: 'worker', managedBy }, ...more } as Win);
  const windows = [
    win({ ...at, key: 'plain', uid: 'plain', createdAt: 90 }),
    worker('late', 'lead', { createdAt: 60 }), worker('early', 'lead', { createdAt: 50, status: 'waiting' }),
    worker('own-pin', 'lead', { createdAt: 40, pinned: true }),
    worker('orphan', 'gone', { createdAt: 80 }), worker('elsewhere', 'lead', { createdAt: 70, host: 'other' }),
    chief('lead', { createdAt: 30 }), chief('alone', { createdAt: 20 }), chief('pinned-lead', { createdAt: 35, pinned: true }), worker('its', 'pinned-lead', { createdAt: 36 }),
  ];
  const all = standing(windows);
  assert.deepEqual(all.pinned.map(team), [['pinned-lead', 'its'], ['own-pin']], 'a pinned Chief takes its workers along, a pinned worker leaves its Chief');
  assert.deepEqual(all.chiefs.map(team), [['alone'], ['lead', 'early', 'late']], 'a Chief with nobody yet is one too');
  assert.deepEqual(keys(all.rest), ['plain', 'orphan', 'elsewhere']);
  assert.deepEqual(keys(sortWindows(windows, 'yours')).sort(), keys(windows).sort(), 'nobody twice, nobody lost');
  // Dragged among those that stand where it does; a worker stands by when it was opened.
  assert.deepEqual(keys(besides(windows, windows.find((w) => w.key === 'lead')!)), ['alone', 'lead']);
  assert.deepEqual(besides(windows, windows.find((w) => w.key === 'late')!), []);
});

test('nothing a session does or says moves it: only what you do', () => {
  const said = (at: number, userAt: number) => ({ role: 'assistant' as const, text: 'x', at, userAt });
  const windows = ['a', 'b', 'c', 'd'].map((key, i) => win({ key, uid: key, project: 'ah', host: 'still', status: 'idle', activity: 1, createdAt: 10 + i, reply: said(5000_000, 1000_000 * (i + 1)) } as Win));
  const was = keys(sortWindows(windows, 'yours'));
  assert.deepEqual(was, ['d', 'c', 'b', 'a']);
  for (const [i, status] of (['busy', 'waiting', 'attention', 'idle'] as const).entries()) {
    const next = windows.map((w, n) => (n === i ? { ...w, status, activity: 9000, waitingSince: 9000, limit: 'Weekly limit', queued: 2, reply: said(9000_000, 1000_000 * (n + 1)) } : w));
    assert.deepEqual(keys(sortWindows(next, 'yours')), was, status);
  }
  // The host starts again, or a conversation is cleared: when you last wrote isn't known for a while.
  assert.deepEqual(keys(sortWindows(windows.map((w) => ({ ...w, reply: null })), 'yours')), was);
  assert.equal(spokeAt({ ...windows[3], reply: null }), 4000);
  assert.deepEqual(keys(sortWindows(windows.map((w) => (w.key === 'a' ? { ...w, reply: said(9000_000, 9500_000) } : w)), 'yours')), ['a', 'd', 'c', 'b'], 'you wrote to it');
});

test('a redraw that touched every agent at once does not decide who was latest', () => {
  // Tmux says all three printed at 9000 (their screens redrew together); their
  // conversations say when each last said something.
  const windows = [
    win({ key: 'last-night', project: 'ah', host: 'local', status: 'idle', activity: 9000, reply: { role: 'assistant', text: 'done', at: 1000_000 } }),
    win({ key: 'this-morning', project: 'ah', host: 'local', status: 'idle', activity: 9000, reply: { role: 'assistant', text: 'done', at: 8000_000 } }),
    win({ key: 'shell', project: 'ah', host: 'local', status: 'idle', activity: 5000 }),
  ];
  assert.deepEqual(keys(sortWindows(windows, 'message')), ['this-morning', 'shell', 'last-night']);
  assert.equal(lastActive(windows[1]), 8000);
  // A working session is drawing its work: its output time is its own.
  assert.equal(lastActive({ ...windows[0], status: 'busy' }), 9000);
});

test('a session that asks you something counts from when it asked, not from its last words', () => {
  // Its last words an hour ago, tools since, and a request that came just now.
  const asks = win({ key: 'asks', project: 'ah', host: 'local', status: 'waiting', activity: 9000, waitingSince: 9000, reply: { role: 'assistant', text: 'On it.', at: 5400_000 } });
  const said = win({ key: 'said', project: 'ah', host: 'local', status: 'idle', activity: 9000, reply: { role: 'assistant', text: 'Done.', at: 8000_000 } });
  assert.equal(lastActive(asks), 9000);
  assert.deepEqual(keys(sortWindows([said, asks], 'message')), ['asks', 'said']);
  // One that has waited longer than another has been quiet is under it.
  assert.deepEqual(keys(sortWindows([{ ...asks, waitingSince: 7000 }, said], 'message')), ['said', 'asks']);
  assert.equal(lastActive({ ...asks, status: 'idle' }), 5400, 'only while it waits');
  assert.equal(lastActive({ ...asks, waitingSince: undefined }), 5400, 'an older host');
});

test("One list: the sidebar has no headers, pins on top, then the one you wrote to last, as the app's", () => {
  const one = (key: string, userAt: number, more: Partial<Win> = {}) => win({ key, project: key.startsWith('code') ? 'code' : 'ah', host: 'one-list', status: 'idle', activity: 1, reply: { role: 'assistant', text: 'x', at: 9000_000, userAt: userAt * 1000 }, ...more });
  const windows = [one('ah-old', 10), one('code', 99), one('pinned', 1, { pinned: true }), one('ah-new', 50, { status: 'busy' })];
  const sections = sidebarSections(windows, false, [], 'recent');
  assert.equal(sections.length, 1);
  assert.equal(sections[0].id, RECENT_SECTION);
  assert.deepEqual(keys(sections[0].windows), ['pinned', 'code', 'ah-new', 'ah-old']);
  // And the order a step to the next session walks is the one drawn.
  assert.deepEqual(keys(sidebarOrder(windows, false, [], 'recent')), ['pinned', 'code', 'ah-new', 'ah-old']);
  // By Space is as before.
  assert.deepEqual(sidebarSections(windows, false, [], 'project').map((s) => s.id), sidebarSections(windows, false, []).map((s) => s.id));
});

test('the sidebar orders by the latest message, or by your latest message, newest first, pins on top', () => {
  const said = (role: 'user' | 'assistant', at: number, userAt?: number) => ({ role, text: 'x', at, ...(userAt ? { userAt } : {}) });
  const windows = [
    // Opened first; you wrote at 2000s, it answered at 9000s.
    win({ key: 'old-long-answer', project: 'ah', host: 'local', status: 'idle', activity: 1, createdAt: 100, reply: said('assistant', 9000_000, 2000_000) }),
    // Opened second; you wrote at 5000s and it hasn't answered.
    win({ key: 'waiting-on-it', project: 'ah', host: 'local', status: 'busy', activity: 5000, createdAt: 200, reply: said('user', 5000_000) }),
    // Opened last; it has said nothing.
    win({ key: 'quiet', project: 'ah', host: 'local', status: 'idle', activity: 3, createdAt: 300 }),
    win({ key: 'pin', project: 'ah', host: 'local', status: 'idle', activity: 2, createdAt: 50, pinned: true }),
  ];
  assert.deepEqual(keys(sortWindows(windows, 'message')), ['pin', 'old-long-answer', 'waiting-on-it', 'quiet'], 'the latest message of either side');
  // Your latest: 5000s, then 2000s, then the two nobody wrote to (opened: quiet at 300s, the pin at 50s — pins first).
  assert.deepEqual(keys(sortWindows(windows, 'yours')), ['pin', 'waiting-on-it', 'old-long-answer', 'quiet']);
  assert.deepEqual(keys(sortWindows(windows, 'manual')), ['pin', 'old-long-answer', 'waiting-on-it', 'quiet'], 'as arranged: opening order');
  assert.deepEqual(keys(sidebarOrder(windows, false, [], 'project', 'yours')), ['pin', 'waiting-on-it', 'old-long-answer', 'quiet']);
  assert.deepEqual(keys(sidebarOrder(windows, false)), keys(sidebarOrder(windows, false, [], 'project', 'manual')), 'unasked, the order is as it was');
});

test('the one list has no Space blocks and follows the same order', () => {
  const said = (at: number, userAt: number) => ({ role: 'assistant' as const, text: 'x', at, userAt });
  const windows = [
    win({ key: 'one-a', project: 'ah', space: 'AH', host: 'local', status: 'idle', activity: 1, createdAt: 1, reply: said(9000_000, 1000_000) }),
    win({ key: 'one-b', project: 'code', host: 'local', status: 'idle', activity: 1, createdAt: 2, reply: said(4000_000, 3000_000) }),
    win({ key: 'one-c', project: 'ah', space: 'AH', host: 'local', status: 'idle', activity: 1, createdAt: 3, reply: said(6000_000, 2000_000) }),
  ];
  // (As arranged there's nothing to arrange by in one list: yours.)
  for (const [order, expected] of [['message', ['one-a', 'one-c', 'one-b']], ['yours', ['one-b', 'one-c', 'one-a']], ['manual', ['one-b', 'one-c', 'one-a']]] as const) {
    const sections = sidebarSections(windows, false, [], 'recent', [], order);
    assert.deepEqual(sections.map((s) => [s.id, s.kind]), [[RECENT_SECTION, 'recent']], 'a single block, whatever Space each is in');
    assert.deepEqual(keys(sections[0].windows), [...expected], order);
  }
  // Grouped, a Space's rows follow the order too and the blocks stay as they were opened.
  const grouped = sidebarSections(windows, false, [], 'project', [], 'yours');
  assert.deepEqual(grouped.map((s) => [s.id, keys(s.windows)]), [['AH', ['one-c', 'one-a']], ['code', ['one-b']]]);
});

test('your latest message is when you last wrote; a terminal has when it was opened, and one an agent started none', () => {
  const at = { createdAt: 70, agent: 'claude' };
  assert.equal(yoursAt({ ...at, reply: { role: 'assistant', text: 'x', at: 90_000, userAt: 20_000 } }), 20);
  assert.equal(yoursAt({ ...at, reply: { role: 'user', text: 'x', at: 50_000 } }), 50);
  assert.equal(yoursAt({ ...at, reply: { role: 'assistant', text: 'x', at: 90_000 } }), 0);
  assert.equal(yoursAt({ ...at, reply: null }), 0);
  assert.equal(yoursAt({ createdAt: 70, agent: null, reply: null }), 70);
});

test('one an agent started comes in at the end, by when it was opened; one you started here, or write to, is yours', () => {
  const one = (key: string, createdAt: number, userAt?: number) => win({ key, project: 'ah', host: 'by', status: 'busy', activity: 1, agent: 'claude', createdAt, reply: { role: 'assistant', text: 'x', at: 9000_000, ...(userAt ? { userAt } : {}) } });
  const windows = [one('by-late', 90), one('by-early', 80), one('by-mine', 10, 50_000), one('by-old', 20, 30_000)];
  assert.deepEqual(keys(standing(windows).rest), ['by-mine', 'by-old', 'by-early', 'by-late']);
  startedHere('by-late');
  assert.deepEqual(keys(standing(windows).rest), ['by-late', 'by-mine', 'by-old', 'by-early']);
});

test('a Chief worker that is yours stands in the rest once, and the Chief line counts those left under it', () => {
  const chief = win({ key: 'chief', project: 'ah', host: 'local', status: 'idle', activity: 1, createdAt: 1, supervision: { role: 'chief' } as Win['supervision'] });
  const left = win({ key: 'left', project: 'ah', host: 'local', status: 'idle', activity: 2, createdAt: 2, chief: 'chief', supervision: { role: 'worker', managedBy: 'chief' } as Win['supervision'] });
  // The person's copy of a worker that is theirs: no managedBy, chief still names it.
  const mine = win({ key: 'mine', project: 'ah', host: 'local', status: 'idle', activity: 3, createdAt: 3, yours: 100, chief: 'chief', supervision: { role: 'worker' } as Win['supervision'] });
  const { chiefs, rest } = standing([chief, left, mine]);
  assert.deepEqual(keys(chiefs[0].workers), ['left'], 'only those left under the Chief');
  assert.deepEqual(keys(rest), ['mine'], 'yours stands in the rest, once, with no heading of its own');
});
