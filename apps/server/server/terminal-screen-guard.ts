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
  { name: 'url-code', pattern: /https?:\/\/\S*[?&](?:code|token|key)=(?!(?:XXXX-XXXX|0{6,}))[^\s&]{6,}/ },
  { name: 'device-code', pattern: /(?<![0-9A-Fa-f-])(?!XXXX-XXXX(?![0-9A-Fa-f-]))[A-Z0-9]{4}-[A-Z0-9]{4}(?![0-9A-Fa-f-])/ },
  { name: 'long-hex', pattern: /\b(?!0{16,})[0-9a-f]{32,}\b/ },
];

// Made-up home roots only. A denylist of real paths would put those paths in
// the repo, which is the thing being prevented.
const HOME_OK = new Set(['me', 'u']);

// Any IPv4 that is not loopback, unspecified or a documentation range
// (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24) is a real address:
// a tailnet one (100.64/10) most of all.
function ipv4Finds(text: string): boolean {
  for (const m of text.matchAll(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g)) {
    const octets = m.slice(1).map(Number);
    if (octets.some((o) => o > 255)) continue;
    const [a, b, c] = octets;
    if (m[0] === '127.0.0.1' || m[0] === '0.0.0.0') continue;
    if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100)
      || (a === 203 && b === 0 && c === 113)) continue;
    return true;
  }
  return false;
}

function findsIn(text: string): string[] {
  const found: string[] = [];
  for (const rule of RULES) if (rule.pattern.test(text)) found.push(rule.name);
  if (ipv4Finds(text)) found.push('ipv4');
  for (const m of text.matchAll(/\/(?:home|Users)\/([A-Za-z0-9._-]+)/g)) {
    if (!HOME_OK.has(m[1])) { found.push('home-path'); break; }
  }
  for (const m of text.matchAll(/[A-Za-z]:\\Users\\([A-Za-z0-9._-]+)/g)) {
    if (!HOME_OK.has(m[1])) { found.push('home-path'); break; }
  }
  return found;
}

// A long token at 80 columns is usually broken over two rows, so the rules
// also run with the row ends joined: once as drawn (the next row's leading
// blanks kept) and once with those blanks taken off. joinRows: false reads
// the screen only as drawn, for telling a whole address (which the capture
// script rewrites) from one broken over rows (which it refuses).
export function guardFinds(text: string, { joinRows = true } = {}): string[] {
  const found = new Set(findsIn(text));
  if (joinRows) {
    const lines = text.split('\n');
    for (const joined of [lines.join(''), lines.map((l, i) => (i ? l.trimStart() : l)).join('')]) {
      for (const rule of findsIn(joined)) found.add(rule);
    }
  }
  return [...found];
}
