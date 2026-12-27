import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { primaryButton, registerConfirm } from '../web/confirm.ts';

// A tiny DOM stand-in: just what primaryButton reads.
type Node = { parent: Node | null; tag: string; attrs: Set<string>; disabled?: boolean; cls?: string };
function el(tag: string, parent: Node | null, attrs: string[] = [], extra: Partial<Node> = {}): any {
  const n: any = { parent, tag, attrs: new Set(attrs), ...extra };
  n.isConnected = true;
  n.getClientRects = () => [1];
  n.closest = (sel: string) => {
    for (let c: any = n; c; c = c.parent) {
      if (sel === '.xterm' && c.cls === 'xterm') return c;
      if (sel === '[data-confirm]' && c.attrs.has('data-confirm')) return c;
      if (sel === '[hidden], .hidden' && (c.attrs.has('hidden') || c.cls === 'hidden')) return c;
    }
    return null;
  };
  n.contains = (o: any) => {
    for (let c = o; c; c = c.parent) if (c === n) return true;
    return false;
  };
  return n;
}

test('⌘↵ presses the confirm button of the context the keyboard is in', () => {
  const body = el('body', null);
  const screen = el('section', body, ['data-confirm']);
  const field = el('input', screen);
  const start = el('button', screen);
  const elsewhere = el('textarea', body);
  const term = el('textarea', el('div', body, [], { cls: 'xterm' }));
  const off = registerConfirm(start);
  const doc: any = { body, documentElement: el('html', null), querySelectorAll: () => [] };
  assert.equal(primaryButton(field, doc), start, 'from a field in the screen');
  assert.equal(primaryButton(body, doc), start, 'with nothing focused');
  assert.equal(primaryButton(elsewhere, doc), null, 'not from a field outside it');
  assert.equal(primaryButton(term, doc), null, 'a terminal keeps the key');
  start.disabled = true;
  assert.equal(primaryButton(field, doc), null, 'a disabled button is skipped');
  start.disabled = false;
  const dialog = el('dialog', body);
  const ok = el('button', dialog);
  const offOk = registerConfirm(ok);
  const withDialog: any = { ...doc, querySelectorAll: () => [dialog] };
  assert.equal(primaryButton(field, withDialog), ok, 'an open dialog is the context');
  offOk();
  off();
  assert.equal(primaryButton(field, doc), null, 'unmounted buttons are gone');
});

const pages = readdirSync(new URL('../web/', import.meta.url), { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.tsx') && !f.startsWith('dist/'))
  .map((f) => [f, readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8')] as const);

test('a button that shows ⌘↵ stands where those keys reach it: a dialog, or a page marked data-confirm', () => {
  const buttons = pages.filter(([, s]) => /<ConfirmButton\b/.test(s));
  assert.ok(buttons.length > 10, 'the pages were read');
  assert.deepEqual(buttons.filter(([, s]) => !/useAhDialog\(|<AhDialog\b|\bdata-confirm\b/.test(s)).map(([f]) => f), []);
});

test('a title names keys only where its own page listens for them', () => {
  // Each with the place that answers.
  const heard: Record<string, string> = {
    'AskPanel.tsx': 'its form takes Ctrl or ⌘ with Return',
    'DraftEditor.tsx': 'its field takes them',
    'Composer.tsx': 'its field takes Return',
  };
  const named = pages.filter(([, s]) => /\btitle=(\{[^\n]*|"[^"\n]*)(returnKey\(\)|↵|Ctrl\+Enter|Cmd\+Enter)/.test(s)).map(([f]) => f);
  assert.deepEqual(named.sort(), Object.keys(heard).sort());
});
