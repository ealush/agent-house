import type { Overview } from './auth.ts';

export type Removal = {
  title: string;
  body: string;
  /** Asked beside it: those that may be another passkey's. */
  also: string | null;
  /** Whether this device is signed out with it: `also` when only if that's ticked. */
  here: 'yes' | 'also' | 'no';
};

const those = (n: number) => (n === 1 ? '1 sign-in' : `${n} sign-ins`);

/** What removing a passkey ends, said before you do it: how many sign-ins, whether this device's own, and those ah can't tell apart. */
export function passkeyRemoval(o: Pick<Overview, 'passkeys' | 'sessions'>, id: string): Removal {
  const label = o.passkeys.find((p) => p.id === id)?.label ?? 'passkey';
  const title = `Remove passkey “${label}”?`;
  // A host from before `madeWith` ends none of them.
  if (!o.sessions.some((s) => s.madeWith)) return { title, body: 'It can no longer be used to sign in. Devices signed in with it stay signed in: sign them out under Signed-in devices.', also: null, here: 'no' };
  const made = o.sessions.filter((s) => s.madeWith?.includes(id));
  const sure = made.filter((s) => s.madeWith!.length === 1);
  const unsure = made.filter((s) => s.madeWith!.length > 1);
  const here = sure.some((s) => s.current) ? 'yes' : unsure.some((s) => s.current) ? 'also' : 'no';
  const says = ['It can no longer be used to sign in.'];
  if (!made.length) says.push('No device is signed in with it.');
  else if (here === 'yes') says.push(sure.length === 1 ? 'This device is signed in with it, and is signed out.' : `${those(sure.length)} made with it end now, this device’s too.`);
  else if (sure.length) says.push(`${those(sure.length)} made with it ${sure.length === 1 ? 'ends' : 'end'} now.`);
  if (here === 'yes') says.push('To come back you need another passkey, the master password or a setup code.');
  if (!unsure.length) return { title, body: says.join(' '), also: null, here };
  const whose = unsure.length === 1 ? 'was made with it or with another passkey of that name' : 'were made with it or with another passkey of that name';
  says.push(`ah can’t tell whether ${those(unsure.length)}${here === 'also' ? (unsure.length === 1 ? ' (this device’s)' : ' (this device’s among them)') : ''} ${whose}.`);
  return { title, body: says.join(' '), also: unsure.length === 1 ? 'Sign that one out too' : `Sign those ${unsure.length} out too`, here };
}
