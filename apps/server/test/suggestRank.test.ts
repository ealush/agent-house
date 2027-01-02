// "/" ranking (web/suggestRank.ts), against the menu slashCommands actually returns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slashCommands } from '../server/complete.ts';
import { rankCommands } from '../web/suggestRank.ts';

test('an exact alias outranks a name that merely contains it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-rank-'));
  const menu = await slashCommands({ id: 'grok', name: 'Grok', command: 'grok' }, dir, dir);
  const top = (q: string, extra: { name: string; description: string; source: string }[] = []) => rankCommands([...menu, ...extra], q)[0]?.label;
  assert.equal(top('t'), '/theme');
  assert.equal(top('rc'), '/remote');
  assert.equal(top('config'), '/settings');
  assert.equal(top('clear'), '/new');
  assert.equal(top('c'), '/compact');
  assert.equal(top('clear', [{ name: 'local:clear', description: 'Not the alias of new', source: 'project' }]), '/new');
  const both = rankCommands([...menu, { name: 'local:clear', description: 'Not the alias of new', source: 'project' }], 'clear').map((it) => it.label);
  assert.deepEqual(both.slice(0, 2), ['/new', '/local:clear']);
  assert.equal(rankCommands(menu, 'clear')[0]?.value, '/new ');
});

test("only a built-in's description ends in its aliases: a skill that names a command isn't one", () => {
  const list = [
    { name: 'tidy', description: 'Like the built-in (/clear)', source: 'skill' },
    { name: 'clear', description: 'Start over', source: 'built-in' },
  ];
  assert.deepEqual(rankCommands(list, 'clear').map((it) => it.label), ['/clear', '/tidy']);
  assert.deepEqual(rankCommands(list, 'c').map((it) => it.label), ['/clear', '/tidy']);
});
