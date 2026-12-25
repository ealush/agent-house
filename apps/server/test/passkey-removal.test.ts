// What the page says before it removes a passkey (web/passkeyRemoval.ts): how many sign-ins end,
// whether this device's own does, and those that may be another passkey's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passkeyRemoval } from '../web/passkeyRemoval.ts';

const passkeys = ['a', 'b'].map((id) => ({ id, label: 'Laptop', rpID: 'x', createdAt: 0, lastUsedAt: 0 }));
const signedIn = (madeWith: string[] | undefined, current = false) => ({ id: Math.random().toString(36), label: 'x', via: 'passkey:Laptop', createdAt: 0, lastSeenAt: 0, expiresAt: 0, current, madeWith });
const say = (...sessions: ReturnType<typeof signedIn>[]) => passkeyRemoval({ passkeys, sessions }, 'a');

test('it says how many sign-ins end, and leaves out the other passkeys’', () => {
  assert.equal(say(signedIn([], true), signedIn(['b'])).body, 'It can no longer be used to sign in. No device is signed in with it.');
  assert.equal(say(signedIn([], true), signedIn(['a']), signedIn(['b'])).body, 'It can no longer be used to sign in. 1 sign-in made with it ends now.');
  assert.deepEqual(say(signedIn([], true), signedIn(['a']), signedIn(['a'])), { title: 'Remove passkey “Laptop”?', body: 'It can no longer be used to sign in. 2 sign-ins made with it end now.', also: null, here: 'no' });
});

test('this device’s own ends too, and it says how to come back', () => {
  const back = 'To come back you need another passkey, the master password or a setup code.';
  assert.deepEqual(say(signedIn(['a'], true)), { title: 'Remove passkey “Laptop”?', body: `It can no longer be used to sign in. This device is signed in with it, and is signed out. ${back}`, also: null, here: 'yes' });
  assert.equal(say(signedIn(['a'], true), signedIn(['a'])).body, `It can no longer be used to sign in. 2 sign-ins made with it end now, this device’s too. ${back}`);
});

test('those that may be another passkey’s are said, and only end when you say so', () => {
  const one = say(signedIn([], true), signedIn(['a']), signedIn(['a', 'b']));
  assert.equal(one.body, 'It can no longer be used to sign in. 1 sign-in made with it ends now. ah can’t tell whether 1 sign-in was made with it or with another passkey of that name.');
  assert.equal(one.also, 'Sign that one out too');
  assert.equal(one.here, 'no');
  const mine = say(signedIn(['a', 'b'], true), signedIn(['a', 'b']));
  assert.equal(mine.body, 'It can no longer be used to sign in. ah can’t tell whether 2 sign-ins (this device’s among them) were made with it or with another passkey of that name.');
  assert.equal(mine.also, 'Sign those 2 out too');
  assert.equal(mine.here, 'also');
});

test('a host that doesn’t end them isn’t said to', () => {
  assert.match(say(signedIn(undefined, true)).body, /stay signed in: sign them out under Signed-in devices/);
});
