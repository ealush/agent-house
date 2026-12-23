// A menu's lines stay where they stood when it opened (web/steadyMenu.ts), whatever the host says meanwhile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { steady } from '../web/steadyMenu.ts';
import type { MenuAction, MenuEntry } from '../web/AhMenu.tsx';

const act = (id: string, more: Partial<MenuAction> = {}): MenuAction => ({ id, label: id, onAction: () => {}, ...more });
const line = { separator: true } as const;
const said = (items: MenuEntry[]): string[] =>
  items.map((e) => ('separator' in e ? '—' : 'section' in e ? `${e.section}: ${said(e.items)}` : 'sub' in e ? `${e.id} > ${said(e.sub)}` : e.disabled ? `(${e.id})` : e.id));

test('a line that comes while the menu is open waits for the next opening', () => {
  const opened = [act('rename'), line, act('terminate')];
  const later = [act('rename'), act('send-to'), line, act('files'), act('terminate')];
  assert.deepEqual(said(steady(opened, later)), ['rename', '—', 'terminate']);
  assert.equal(steady(null, later), later, 'opened anew, they are all there');
  assert.equal(steady([], later), later, 'and a menu that had none takes them at once');
});

test('a line that goes stays in its place, dimmed, and is back when it is', () => {
  const opened = [act('rename'), act('fork'), act('terminate')];
  const without = steady(opened, [act('rename'), act('terminate')]);
  assert.deepEqual(said(without), ['rename', '(fork)', 'terminate']);
  assert.deepEqual(said(steady(without, opened)), ['rename', 'fork', 'terminate']);
});

test('what a line says and does stays current', () => {
  let ran = '';
  const [pin] = steady([act('pin', { label: 'Pin' })], [act('new'), act('pin', { label: 'Unpin', checked: true, onAction: () => void (ran = 'unpin') })]) as MenuAction[];
  pin.onAction();
  assert.deepEqual([pin.label, pin.checked, ran], ['Unpin', true, 'unpin']);
});

test('a line keeps its height: a second line of words neither comes nor goes', () => {
  const [one, two] = steady([act('one'), act('two', { detail: 'Reading…' })], [act('one', { detail: 'came' }), act('two')]) as MenuAction[];
  assert.equal(one.detail, undefined);
  assert.equal(two.detail, '\u00a0');
});

test('a line that moved behind another still works; a level takes what came until it is opened itself', () => {
  const codex = act('codex');
  assert.deepEqual(said(steady([codex, act('terminate')], [{ id: 'continue', label: 'Continue in', sub: [codex, act('third')] }, act('terminate')])), ['codex', 'terminate']);
  const more = (sub: MenuEntry[]): MenuEntry[] => [{ id: 'more', label: 'More', sub }];
  assert.deepEqual(said(steady(more([act('a'), act('b')]), more([act('a'), act('new'), act('b')]))), ['more > a,new,b']);
  assert.deepEqual(said(steady(more([act('a'), act('b')]), [act('a')])), ['more > a,(b)'], 'a level that went keeps its line');
});

test('a group keeps its heading and its lines', () => {
  const group = (section: string, items: MenuAction[]): MenuEntry[] => [{ section, id: 'g', items }];
  assert.deepEqual(said(steady(group('', [act('a')]), group('Spaces', [act('new'), act('a')]))), [': a']);
});
