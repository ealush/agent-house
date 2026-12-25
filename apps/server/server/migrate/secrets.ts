// Which files look like they hold a secret, so a move leaves them unless you tick each one. By name,
// or by what's in them. It can miss some (a kind it doesn't know, or one far down a long file, which
// is said by name: `partly`, pack.ts), and whoever shows the list says so. Pure.
import { handWritten } from './stays.ts';

/** How much of a file is read for it: a key is a small file, or near the top of one. A longer file is said to be read only so far. */
export const SECRET_READ = 1024 * 1024;

const NAMED = /^(\.git-credentials|\.pgpass|\.htpasswd|\.dockercfg|\.boto|\.s3cfg|kubeconfig|authkey.*|.*\.kdbx?|.*\.ppk|.*\.keytab|.*\.asc|.*_rsa|.*_ed25519|.*_ecdsa)$/;
/** Names that say it's an example, or the half of a key that's public. */
const HARMLESS = /(\.(example|sample|template|dist)|\.pub)$/;

export function secretName(path: string): boolean {
  const name = (path.split('/').pop() ?? '').toLowerCase();
  return !HARMLESS.test(name) && (handWritten(path) || NAMED.test(name));
}

/** Tokens by the shape whoever gives them out made to be found, and private keys. */
const TOKENS = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/,
  /\bgh[pousr]_[A-Za-z0-9]{36}/,
  /\bgithub_pat_[A-Za-z0-9_]{60}/,
  /\bglpat-[A-Za-z0-9_-]{20}/,
  /\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{32}/,
  /\b[sr]k_live_[A-Za-z0-9]{20}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bAIza[A-Za-z0-9_-]{35}/,
  /\bxox[abeoprs]-[A-Za-z0-9-]{20}/,
  /\bnpm_[A-Za-z0-9]{36}/,
  /\bpypi-[A-Za-z0-9_-]{50}/,
  /\bhf_[A-Za-z0-9]{30}/,
  /\btskey-[a-z]+-[A-Za-z0-9-]{20}/,
];
export const secretIn = (text: string): boolean => TOKENS.some((t) => t.test(text));
