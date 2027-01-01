import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProfile, newKey, profileName, saveProfile, signRegistration, type AgentProfile } from './client.ts';
import { registrationBytes, verifies } from './signing.ts';

test('an outside-agent profile keeps its key 0600 and signs the registration proof', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-agent-profile-'));
  const env = { AH_AGENT_HOME: dir };
  try {
    const p: AgentProfile = {
      profile: profileName('Cosmo!'), name: 'Cosmo', type: 'muse', icon: '', about: '', spaceIds: ['sp-1'],
      hostId: 'h-1', requestId: 'xr-1', agentId: 'xa-1', keyId: 'xk-1', state: 'pending', cursor: 0, ...newKey(),
    };
    const path = saveProfile(p, env);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.deepEqual(loadProfile('cosmo', env), p);
    const fields = { name: 'Cosmo', type: 'muse', icon: '', about: '', spaceIds: ['sp-1'] };
    assert.equal(verifies(p.publicKey, signRegistration(p, 'h-1', 'challenge', fields),
      registrationBytes('h-1', 'challenge', { ...fields, publicKey: p.publicKey })), true);
    chmodSync(path, 0o644);
    assert.throws(() => loadProfile('cosmo', env), /readable by others/);
    assert.throws(() => loadProfile('nobody', env), /register first/);
    assert.throws(() => profileName('!!!'), /not a usable profile name/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
