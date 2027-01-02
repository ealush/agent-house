// A registered outside agent, read: the host's signed `external` beside its name stands as
// "outside agent", and anything shaped otherwise keeps the claimed name's doubt. The owner
// API's answer is read defensively, and approving sends exactly the Spaces ticked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromLine, isOutsideAgent } from '../web/messageFrom.ts';
import { approveBody, approvePath, changePath, denyPath, grantsPath, letInto, outsideAvatar, readOutsideAgents } from '../web/outsideAgents.ts';
import type { MessageFrom } from '../server/feed/schema.ts';

const registered: MessageFrom = {
  kind: 'message',
  event: 'unknown',
  session: 'a1',
  title: 'Sender unknown',
  claims: 'Cosmo',
  type: 'muse',
  intent: 'question',
  avatar: '/api/avatars/v1/muse-question.png',
  external: 'xa-0123abcd',
  message: 'xm-4567efgh',
};

test('a registered outside agent stands as one, in words', () => {
  assert.equal(isOutsideAgent(registered), true);
  assert.equal(fromLine(registered), 'Cosmo · outside agent');
});

test('anything shaped otherwise is a claimed name with its doubt, unchanged', () => {
  const claimed = { ...registered, external: undefined, message: undefined };
  assert.equal(isOutsideAgent(claimed), false);
  assert.equal(fromLine(claimed), 'Cosmo · name not verified');
  for (const external of ['', 'xa-', 'cosmo', 'xa-../etc', 'xa-a b', `xa-${'a'.repeat(65)}`]) {
    assert.equal(isOutsideAgent({ ...registered, external }), false, external);
    assert.equal(fromLine({ ...registered, external }), 'Cosmo · name not verified', external);
  }
  // No registered name, no outside agent; and a session's own message is never one.
  assert.equal(isOutsideAgent({ ...registered, claims: undefined }), false);
  assert.equal(isOutsideAgent({ ...registered, event: undefined, title: 'Cosmo' }), false);
  assert.equal(fromLine({ kind: 'message', event: 'unknown', session: 'a1', title: 'Sender unknown' }), 'Sender unknown');
});

test('the owner API answer is read defensively, row by row', () => {
  const data = readOutsideAgents({
    pending: [
      { id: 'xr-1', name: 'Cosmo', type: 'muse', icon: '🪐', about: 'Evyatar’s Muse', fingerprint: 'SHA256:abc', source: 'the command line', askedSpaceIds: ['ah'], permissions: [], expiresAt: 123 },
      { id: 'xr-3', name: 'Carti', askedSpaceIds: [], permissions: [], wasRevoked: true },
      { id: 'xr-2' },
      'junk',
    ],
    agents: [{ id: 'xa-1', name: 'Cosmo', state: 'active', grants: [{ spaceId: 'ah' }, { spaceId: '' }, {}], lastSeenAt: 456 }, { id: 'xa-2', name: 'Carti', state: 'active', spaceIds: ['*'], allSpaces: true }],
    spaces: [
      { id: 'ah', name: 'Ah' },
      { id: 'x' },
    ],
  });
  assert.deepEqual(data.pending, [
    { id: 'xr-1', name: 'Cosmo', avatarType: 'muse', icon: '🪐', about: 'Evyatar’s Muse', fingerprint: 'SHA256:abc', source: 'the command line', askedSpaceIds: ['ah'], permissions: [], expiresAt: 123000, wasRevoked: false },
    { id: 'xr-3', name: 'Carti', avatarType: undefined, icon: undefined, about: undefined, fingerprint: undefined, source: undefined, askedSpaceIds: [], permissions: [], expiresAt: undefined, wasRevoked: true },
  ]);
  assert.deepEqual(data.agents, [
    { id: 'xa-1', name: 'Cosmo', avatarType: undefined, icon: undefined, about: undefined, state: 'active', fingerprint: undefined, lastSeenAt: 456000, spaceIds: ['ah', ''], allSpaces: false },
    { id: 'xa-2', name: 'Carti', avatarType: undefined, icon: undefined, about: undefined, state: 'active', fingerprint: undefined, lastSeenAt: undefined, spaceIds: [], allSpaces: true },
  ]);
  assert.deepEqual(data.spaces, [{ id: 'ah', name: 'Ah' }]);
  assert.deepEqual(readOutsideAgents(null), { pending: [], agents: [], spaces: [], claimed: undefined });
  assert.deepEqual(readOutsideAgents({ pending: 'no' }), { pending: [], agents: [], spaces: [], claimed: undefined });
});

test('approving sends exactly the Spaces ticked, to the documented routes', () => {
  assert.deepEqual(approveBody([]), { spaceIds: [], allSpaces: false });
  assert.deepEqual(approveBody(new Set(['ah', 'ah', 'home'])), { spaceIds: ['ah', 'home'], allSpaces: false });
  assert.deepEqual(approveBody(new Set(['ah']), true), { spaceIds: [], allSpaces: true }, 'All spaces stands alone');
  assert.equal(letInto({ spaceIds: [], allSpaces: true }, [{ id: 'ah', name: 'Ah' }]), 'All spaces (including future)');
  assert.equal(letInto({ spaceIds: ['ah'], allSpaces: false }, [{ id: 'ah', name: 'Ah' }]), 'Ah');
  assert.equal(grantsPath('xa-1'), '/api/external/agents/xa-1/grants');
  assert.equal(changePath('xa-1', 'revoke'), '/api/external/agents/xa-1/revoke');
  assert.equal(approvePath('xr-1'), '/api/external/requests/xr-1/approve');
  assert.equal(denyPath('xr/1'), '/api/external/requests/xr%2F1/deny');
  assert.equal(outsideAvatar('muse'), '/api/avatars/v1/muse-idle.png');
  assert.equal(outsideAvatar('muse', '/h/studio'), '/h/studio/api/avatars/v1/muse-idle.png');
  assert.equal(outsideAvatar('../secret'), null);
  assert.equal(outsideAvatar(undefined), null);
});
