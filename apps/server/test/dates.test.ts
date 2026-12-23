import test from 'node:test';
import assert from 'node:assert/strict';
import { timeFmt } from '../web/dates.ts';

const at = new Date(2026, 10, 10, 9, 5);
/** Intl puts a narrow no-break space before AM. */
const say = (locale: string, more?: Intl.DateTimeFormatOptions) => timeFmt(more, locale).format(at).replace(/\s/g, ' ');

test('a time has no leading zero before AM or PM, and keeps it on a 24-hour clock', () => {
  assert.equal(say('en-US'), '9:05 AM');
  assert.equal(say('en-GB'), '09:05');
  assert.equal(say('he-IL'), '09:05');
});

test('a time with its day is written the same way', () => {
  assert.equal(say('en-US', { month: 'short', day: 'numeric' }), 'Nov 10, 9:05 AM');
  assert.match(say('en-GB', { month: 'short', day: 'numeric' }), /09:05$/);
});
