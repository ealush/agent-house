import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { activityState, apnsPayload } from './apns.ts';
import { asks, besides } from './askLine.ts';
import { beginsOn, screenLines } from './choices.ts';
import { readPermission } from './permission.ts';

// Dialogs as Claude Code draws them, and whether an alert about each may have Approve. `session` and
// `alert` are what this host sends the app: its own tests read them (AlertApproveTests.swift), so the two
// can't part. After a change here: AH_UPDATE_CONTRACT=1, then look at the difference.
const FILE = new URL('../../../packages/protocol/approve.json', import.meta.url);
type Case = { name: string; approve: boolean; project: string; screen: string[]; hook: { kind: 'command' | 'tool'; text: string; exact?: boolean }; session?: { ask: object; detail: string | null }; alert?: string };
const cases: Case[] = JSON.parse(readFileSync(FILE, 'utf8'));

function sent(c: Case) {
  // Each is drawn in a window as wide as the line Claude Code draws over it.
  const screen = screenLines(c.screen.join('\n'), Infinity, 60);
  const p = readPermission(screen.lines, c.hook, beginsOn({ id: 'claude' }, screen)!, { width: screen.width });
  const session = { ask: p.ask, detail: p.command && `$ ${p.command}` };
  const [asked, place] = [asks(session), besides(c.project)];
  return { approve: asked.whole && place.plain, session, alert: `${place.name} · ${asked.line}` };
}

test('Approve stands only beside a command the screen proves is said whole', () => {
  for (const c of cases) assert.equal(sent(c).approve, c.approve, `${c.name}: ${sent(c).alert}`);
  assert.ok(cases.some((c) => c.approve) && cases.length > 50);
});

test('what the app is given of each is what its own tests read', () => {
  if (process.env.AH_UPDATE_CONTRACT) {
    for (const c of cases) Object.assign(c, { session: sent(c).session, alert: sent(c).alert });
    writeFileSync(FILE, `${JSON.stringify(cases, null, 1)}\n`);
  }
  for (const c of cases) assert.deepEqual(JSON.parse(JSON.stringify({ session: sent(c).session, alert: sent(c).alert })), { session: c.session, alert: c.alert }, c.name);
});

test('what an alert says of the rest, without Approve', () => {
  const line = (rows: string, more: object = {}) => asks({ ask: { kind: 'command', text: `Bash command\n${rows}\nDo you want to proceed?`, cut: false }, detail: null, ...more });
  assert.deepEqual(line('  git status\n  rm -rf ./data', { detail: '$ git status\nrm -rf ./data' }), { line: 'Wants to run git status … and more', whole: false });
  assert.deepEqual(line('  pnpm test\n  --filter api', { detail: '$ pnpm test --filter api' }), { line: 'Wants to run pnpm test --filter api', whole: false }, 'broken by a narrow window: said as one, not proven');
  const long = line(`  ${'x'.repeat(200)}`).line;
  assert.deepEqual([long.length, long.at(-1)], [120, '…']);
  assert.match(line(`  ${'x'.repeat(200)}\n  ls`, { detail: `$ ${'x'.repeat(200)}\nls` }).line, /… and more$/);
  assert.equal(line('  git status && rm -rf ./data', { detail: '$ git status' }).line, 'Wants to run git status && rm -rf ./data', 'words that stop inside a row are not its end');
  assert.deepEqual(asks({ ask: { kind: 'choice', text: 'How should old names be handled?' } }), { line: 'Asks: How should old names be handled?', whole: false });
  assert.deepEqual(asks({ ask: { kind: 'screen', text: 'Sign in', gate: { kind: 'signin' } } }), { line: 'Needs you to sign in', whole: false });
  assert.deepEqual(asks({ ask: { kind: 'screen', text: 'rm -rf ./data\nAllow?', cut: false } }), { line: 'Wants your answer', whole: false });
  assert.deepEqual(asks({ ask: null }), { line: '', whole: false });
});

test("another host's word for a line is held to the same", () => {
  const says = (whole: string, detail: string | null = '$ ls', more: object = {}) => asks({ ask: { kind: 'command', text: 'Bash command\n  ls\nDo you want to proceed?', cut: false, whole, ...more }, detail }).whole;
  assert.equal(says('Wants to run ls'), true);
  assert.equal(says('The general-purpose agent wants to run ls'), true);
  assert.equal(says('Wants to run ls', '$ rm -rf ./data'), false);
  assert.equal(says('Wants to run ls', null), false);
  assert.equal(says('Only looks, wants to run ls'), false);
  assert.equal(says('Wants to run ls', '$ ls', { cut: true }), false);
  assert.equal(says('Wants to run ls', '$ ls', { cut: undefined }), false);
  assert.equal(says('Wants to run ls', '$ ls', { kind: 'tool' }), false);
  assert.equal(says(`Wants to run ${'x'.repeat(48)}`, `$ ${'x'.repeat(48)}`), false);
});

const WHOLE = { ask: { kind: 'command', text: 'Bash command\n  pnpm test\nDo you want to proceed?', cut: false, whole: 'Wants to run pnpm test' }, detail: '$ pnpm test' };

test('a Live Activity says whether its line is proven whole; installed apps, which cut it at two lines, offer no Approve', () => {
  const state = (w: object) => activityState({ status: 'waiting', limit: null, answerable: true, askId: 'p1', ...w } as any, 9);
  assert.deepEqual(state(WHOLE), { phase: 'waiting', detail: 'Wants to run pnpm test', answerable: false, whole: true, prompt: 'p1', since: 9 });
  assert.equal(state({ ...WHOLE, answerable: false }).whole, undefined, 'nothing to approve');
  assert.deepEqual(state({ ask: { ...WHOLE.ask, whole: undefined }, detail: '$ pnpm test' }), { phase: 'waiting', detail: 'Wants to run pnpm test', answerable: false, since: 9 });
});

test('a private alert says nothing of the request, so it has no Approve', () => {
  const alert = { title: 't', body: 'b', tag: 'u1', route: 'u1', host: 'box', badge: 1, answerable: true, prompt: 'p1' };
  assert.equal(apnsPayload(alert, 'waiting', 'full').aps.category, 'AH_APPROVAL');
  assert.equal(apnsPayload(alert, 'waiting', 'private').aps.category, undefined);
});
