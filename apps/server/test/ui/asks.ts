import type { Page } from 'playwright-core';

/**
 * Bash, for a stand-in agent that asks as Claude Code does. `edge`: the line over a request, as wide as its window, which
 * is what proves that all of it is in sight (server/choices.ts `beginsOn`). `ask`: draws what your `draw` draws, again when
 * the window takes another width, until a key is in `$key` (empty for Enter).
 *
 * A stand-in waits for hours of a suite's time beside many others, so it starts no process as it waits: `nap` is the shell's own,
 * and the window's size is asked for as it changes. It ends by itself once its test is gone.
 */
export const ASKS = `[ -t 0 ] && stty -icanon -echo min 1
trap 'resized=1' WINCH
exec {still}<> <(:)
nap() { kill -0 ${process.pid} 2>/dev/null || exit; read -rt "$1" -u $still; }
wide() { stty size | cut -d' ' -f2; }
edge() { cols=$(wide); printf '─%.0s' $(seq $cols); printf '\\n'; }
ask() { draw; while true; do IFS= read -rsn1 -t 0.2 key; [ $? -le 128 ] && return; nap 0.01; [ -n "$resized" ] || continue; resized=; [ "$(wide)" = "$cols" ] || draw; done; }
`;

/**
 * A host from before a yes needed an answer's row in sight tells of a request without its rows, and offers a plain Approve:
 * the page still answers one. Its rows are taken out of what this page hears.
 */
export const olderHost = (page: Page) => page.addInitScript(() => {
  const parse = JSON.parse;
  const without = (v: any): any => {
    if (v && typeof v === 'object') {
      if (typeof v.text === 'string' && typeof v.kind === 'string' && v.options) delete v.options;
      for (const x of Object.values(v)) without(x);
    }
    return v;
  };
  JSON.parse = (text: string, revive?: any) => without(parse(text, revive));
});
