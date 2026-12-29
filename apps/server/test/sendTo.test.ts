// Send to…: whose summary it starts with, and what it writes in the box, as both clients do:
// packages/protocol/send-to-cases.json, which the app's SendToWordsTests.swift reads too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Subscription } from '../web/api.ts';
import { aimed, couldnt, fellBack, firstPick, fromLine, nextPick, withSummary } from '../web/sendTo.ts';
import { findSessionRefs } from '../web/mentionLinks.ts';
import { linkHints } from '../server/sessionLinks.ts';

type Cases = {
  lines: { title: string; uid: string | null; line: string }[];
  aims: { name: string; text: string; was: string; now: string; gives: string }[];
  messages: { name: string; text: string; line: string; was: string; now: string; latest: string; gives: string | null }[];
  subscriptions: Subscription[];
  first: { used: string[]; starts: string }[];
  next: { used: string[]; failed: string; asks: string | null }[];
  fell: { name: string; why: string; other: string | null; says: string }[];
};
const cases = JSON.parse(readFileSync(new URL('../../../packages/protocol/send-to-cases.json', import.meta.url), 'utf8')) as Cases;

test('the first line says which session it is from, on one line, whatever its name holds', () => {
  for (const c of cases.lines) assert.equal(fromLine(c.title, c.uid), c.line, JSON.stringify(c.title));
});

test('its link is one to the chat, which draws the name, and to the host', () => {
  for (const c of cases.lines.filter((c) => c.uid)) {
    assert.deepEqual(findSessionRefs(c.line).map((r) => r.uid), [c.uid], c.line);
    assert.ok(linkHints(c.line, (uid) => uid === c.uid, 'ah').endsWith(`with: ah conversation ${c.uid}]`), c.line);
  }
});

test('another target gets the line it understands, and one you took out stays out', () => {
  for (const c of cases.aims) assert.equal(aimed(c.text, c.was, c.now), c.gives, c.name);
});

test('another summary goes in without writing over your words', () => {
  for (const c of cases.messages) assert.equal(withSummary(c.text, c.line, c.was, c.now, c.latest), c.gives, c.name);
});

test('it starts with what you used last, and asks the next one you used when that fails', () => {
  const subs = cases.subscriptions;
  for (const c of cases.first) assert.equal(firstPick(subs, c.used), c.starts, JSON.stringify(c.used));
  assert.equal(firstPick([], ['none']), '', 'none connected');
  assert.equal(firstPick(subs.map((s) => ({ ...s, isDefault: false })), []), 'a', 'no default: the first');
  for (const c of cases.next) assert.equal(nextPick(subs, c.used, c.failed)?.id ?? null, c.asks, JSON.stringify(c));
  for (const c of cases.fell) assert.equal(c.other === null ? couldnt(c.name, c.why) : fellBack(c.name, c.why, c.other), c.says);
});
