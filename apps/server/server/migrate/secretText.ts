// Whether a text holds a key somebody could use. Pure, and without imports: the page asks it too, of a line as
// it's typed (web/SetupPage.tsx).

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
