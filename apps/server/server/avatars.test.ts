import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AVATAR_INTENTS, AVATAR_TYPES, avatarBytes, avatarPath, claimedIntent, claimedType } from './avatars.ts';

test('every type and intent this host offers has its picture, a PNG', async () => {
  for (const type of AVATAR_TYPES)
    for (const intent of AVATAR_INTENTS) {
      const bytes = await avatarBytes(`${type}-${intent}.png`);
      assert.ok(bytes && bytes.length > 100, `${type}-${intent}`);
      assert.deepEqual([...bytes!.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], `${type}-${intent} is a PNG`);
    }
});

test('a type and intent resolve to the host picture; anything else is refused or not here', async () => {
  assert.equal(avatarPath('muse', 'question'), '/api/avatars/v1/muse-question.png');
  assert.equal(avatarPath('muse'), '/api/avatars/v1/muse-idle.png');
  assert.equal(claimedType(' Muse '), 'muse');
  assert.equal(claimedIntent('PANIC'), 'panic');
  for (const bad of ['claude', '', 3, null, '../muse']) assert.throws(() => claimedType(bad), /type is one of/, String(bad));
  for (const bad of ['happy', '', 3, null]) assert.throws(() => claimedIntent(bad), /intent is one of/, String(bad));
  for (const file of ['claude-idle.png', 'muse-happy.png', '../muse-idle.png', 'muse-idle.png/extra', 'muse-idle.svg'])
    assert.equal(await avatarBytes(file), null, file);
});
