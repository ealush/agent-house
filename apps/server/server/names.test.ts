import { test } from 'node:test';
import assert from 'node:assert/strict';
import { posesAs, sessionName, titleAsSender } from './names.ts';

test('a name that reads as Agent House, you or nobody is refused, however it is written', () => {
  for (const n of ['Agent House', 'agent-house', ' AGENT  HOUSE ', 'Аgent House', 'Agent\u00a0House', 'Agent\u200bHouse', '\u202eesuoH tnegA', 'Ａｇｅｎｔ Ｈｏｕｓｅ', 'Agént Housé', 'Agent H0use', 'Αgеnt Ηοuѕе', 'Sender unknown', 'Ѕеnder unknоwn', 'You', 'Уоu', 'you.', 'User', 'Usеr', '𝐘𝐨𝐮'])
    assert.equal(posesAs(n), true, JSON.stringify(n));
  for (const n of ['Docs', 'Agent House docs', 'Fix the Agent House build', 'esuoH tnegA', 'Youth', 'User settings', 'Users', 'agent', 'house', 'Привет', '家', '', '…'])
    assert.equal(posesAs(n), false, JSON.stringify(n));
});

test('a session’s name is one line; a title that poses is told by the session’s id', () => {
  assert.equal(sessionName('  Docs ', 'name'), 'Docs');
  for (const n of ['a\nb', 'a\u2028b', 'a\u001b[31m', 'Agent House']) assert.throws(() => sessionName(n, 'name'), (e: { status?: number; code?: string }) => e.status === 400 && e.code === 'invalid_name', JSON.stringify(n));
  assert.equal(titleAsSender('You', 'ab12cd34'), 'session ab12cd34');
  assert.equal(titleAsSender('Docs', 'ab12cd34'), 'Docs');
});
