import { test } from 'node:test';
import assert from 'node:assert/strict';
import { programName, programOf } from './program.ts';

test('the program of a command line, past what is set for it and past exec', () => {
  for (const [line, program] of [
    ['', ''], ['  ', ''], ['claude', 'claude'], ['claude --model "a b"', 'claude'], ['/opt/bin/claude x', '/opt/bin/claude'], ['~/bin/claude', '~/bin/claude'],
    ['A=1 B=two claude', 'claude'], ['AUTH="Bearer s3cret" claude', 'claude'], ["AUTH='Bearer s3cret' claude", 'claude'], ['A=x"y z"w claude', 'claude'], ['DIR="$HOME/x" P=$PATH claude', 'claude'],
    ['exec claude', 'claude'], ['A=1 exec claude', 'claude'], ['exec -a agent-name claude', 'claude'], ['exec -a "agent s3cret" claude', 'claude'], ['exec -cl claude', 'claude'], ['exec -- claude', 'claude'],
  ]) assert.equal(programOf(line), program, line);
});

test('a line it can’t be told from has none, and no part of the line is said for it', () => {
  for (const line of [
    'AUTH="Bearer s3cret claude', "AUTH='s3cret", 'AUTH=a\\ s3cret claude', 'AUTH="a\\" s3cret" claude', 'AUTH="$(echo "x s3cret")" claude', 'AUTH=$(cat s3cret) claude', 'AUTH=`cat s3cret` claude', "AUTH=$'a\\' s3cret' claude", 'AUTH=${X:-a s3cret} claude', 'AUTH=(a s3cret) claude',
    'export AUTH=s3cret; claude', 'cd /s3cret && claude', 'exec -z s3cret claude', 'exec -as3cret claude', 'exec', 'exec AUTH=s3cret claude', 'claude;s3cret', '"s3cret thing"', '$S3CRET', '(claude)', 'A=1', '--s3cret', '"" claude', 'AUTH[0]=s3cret claude',
  ]) {
    assert.equal(programOf(line), null, line);
    assert.equal(programName(line, 'mine'), 'mine', line);
  }
  assert.deepEqual([programName('/opt/x/claude --key s3cret', 'mine'), programName('', 'shell'), programName('/opt/x/', 'mine')], ['claude', '', 'mine']);
});
