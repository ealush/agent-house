// The one guard over terminal-screen fixtures, shared by the test that
// checks every committed screen and the capture script that writes a new
// one. It works by pattern only: it holds no real name, host or path to
// compare against, and a failure names the rule, never the matched text.
//
// No exceptions: a code in a fixture is written made-up, same length
// (XXXX-XXXX, a run of zeros), and the rules pass exactly those shapes. An
// exception would hold for the whole file, so a live code put into that file
// later would pass with it.

export const SCREEN_KINDS = new Set([
  'question', 'menu', 'permission', 'plan', 'limit', 'gate', 'half-drawn', 'ordinary', 'transcript',
]);

const RULES: { name: string; pattern: RegExp }[] = [
  { name: 'token-shape', pattern: /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/ },
  { name: 'bearer', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/ },
  { name: 'key-assign', pattern: /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|secret)\s*[:=]\s*\S+/i },
  { name: 'email', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { name: 'tailnet-host', pattern: /\b[A-Za-z0-9-]+\.tail[0-9a-f]+\.ts\.net\b/ },
  { name: 'local-host', pattern: /\b[A-Za-z0-9-]+\.local\b/ },
  { name: 'url-code', pattern: /https?:\/\/\S*[?&](?:code|token|key)=(?![0X-]{6,}(?![A-Za-z0-9_-]))[^\s&]{6,}/ },
  { name: 'device-code', pattern: /(?<![0-9A-Fa-f-])(?!XXXX-XXXX(?![0-9A-Fa-f-]))[A-Z0-9]{4}-[A-Z0-9]{4}(?![0-9A-Fa-f-])/ },
  { name: 'long-hex', pattern: /\b(?!0+\b)[0-9a-f]{32,}\b/ },
];

// Made-up home roots only. A denylist of real paths would put those paths in
// the repo, which is the thing being prevented.
const HOME_OK = new Set(['me', 'u']);

export function guardFinds(text: string): string[] {
  const found: string[] = [];
  for (const rule of RULES) if (rule.pattern.test(text)) found.push(rule.name);
  for (const m of text.matchAll(/\/(?:home|Users)\/([A-Za-z0-9._-]+)/g)) {
    if (!HOME_OK.has(m[1])) { found.push('home-path'); break; }
  }
  for (const m of text.matchAll(/[A-Za-z]:\\Users\\([A-Za-z0-9._-]+)/g)) {
    if (!HOME_OK.has(m[1])) { found.push('home-path'); break; }
  }
  return found;
}
