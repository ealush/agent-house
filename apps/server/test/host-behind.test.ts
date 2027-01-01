import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FEATURES } from '../server/features.ts';
import { featureSum, hostBehind } from '../web/hostBehind.ts';

test('the page says the server is older than it when that announces less, and only then', (t) => {
  const built = globalThis as { __AH_FEATURE_SUM__?: number };
  assert.equal(hostBehind({}), false, 'a page that names no sum (dev) says nothing');
  built.__AH_FEATURE_SUM__ = featureSum(FEATURES);
  t.after(() => delete built.__AH_FEATURE_SUM__);
  assert.equal(hostBehind(FEATURES), false, 'in step');
  assert.equal(hostBehind({ ...FEATURES, later: 1 }), false, 'a newer server');
  assert.equal(hostBehind(undefined), false, 'nothing heard yet');
  for (const name of Object.keys(FEATURES)) {
    const { [name]: version, ...rest } = FEATURES;
    // A host may have these off (server/features.ts): off is not older.
    const conditional = name === 'moveWork' || name === 'externalAgents';
    assert.equal(hostBehind(rest), !conditional, `without ${name}`);
    assert.equal(hostBehind({ ...rest, [name]: version - 1 }), !conditional, `an older ${name}`);
  }
});
