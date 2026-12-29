// Which files look like they hold a secret, so a move leaves them unless you tick each one. By name,
// or by what's in them. It can miss some (a kind it doesn't know, or one far down a long file, which
// is said by name: `partly`, pack.ts), and whoever shows the list says so. Pure.
import { handWritten } from './stays.ts';

export { secretIn } from './secretText.ts';

/** How much of a file is read for it: a key is a small file, or near the top of one. A longer file is said to be read only so far. */
export const SECRET_READ = 1024 * 1024;

const NAMED = /^(\.git-credentials|\.pgpass|\.htpasswd|\.dockercfg|\.boto|\.s3cfg|kubeconfig|authkey.*|.*\.kdbx?|.*\.ppk|.*\.keytab|.*\.asc|.*_rsa|.*_ed25519|.*_ecdsa)$/;
/** Names that say it's an example, or the half of a key that's public. */
const HARMLESS = /(\.(example|sample|template|dist)|\.pub)$/;

export function secretName(path: string): boolean {
  const name = (path.split('/').pop() ?? '').toLowerCase();
  return !HARMLESS.test(name) && (handWritten(path) || NAMED.test(name));
}
