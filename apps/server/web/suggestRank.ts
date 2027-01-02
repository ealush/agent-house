// How "/" ranks a session's commands. The iPhone and the Mac app do the same
// thing in CompletionTrigger.rank (apps/ios/Sources/Models/Launch.swift).
// An alias is the trailing "(/clear)" or "(/config, /preferences, /prefs)" on a
// built-in. Typing it finds that command (`/clear` inserts `/new`).

export type RankableCommand = { name: string; description: string; source: string };

export type RankedCommand = { value: string; label: string; detail?: string };

/**
 * Exact alias, then a name that starts with the query, then a name that contains
 * it or an alias that starts with it, then a description that contains it.
 * An exact alias beats a longer name (`/t` is /theme, not /tree; `/config` is
 * /settings, not /config-agents). An alias that only starts with the query does
 * not: `/c` stays /compact, and /clear is still there. Menu order breaks ties.
 */
export function rankCommands(list: RankableCommand[], q: string): RankedCommand[] {
  const query = q.toLowerCase();
  return list
    .map((c) => ({ c, s: commandScore(c, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 400)
    .map(({ c }) => ({
      value: `/${c.name} `,
      label: `/${c.name}`,
      detail: [c.description, c.source === 'built-in' ? '' : c.source].filter(Boolean).join(' · '),
    }));
}

function commandScore(c: RankableCommand, query: string): number {
  if (!query) return 1;
  const name = c.name.toLowerCase();
  const byName = name.startsWith(query) ? 3 : name.includes(query) ? 2 : 0;
  const byText = c.description.toLowerCase().includes(query) ? 1 : 0;
  // Another's description may end in a command's name too: that's no alias of its own.
  return Math.max(byName, byText, c.source === 'built-in' ? aliasScore(c.description, query) : 0);
}

/** 4 when the query is an alias, 2 when an alias starts with it. */
function aliasScore(description: string, query: string): number {
  const found = description.match(/\(\/([^)]+)\)$/);
  if (!found) return 0;
  let prefix = 0;
  for (const alias of found[1].split(', /')) {
    const a = alias.toLowerCase();
    if (a === query) return 4;
    if (a.startsWith(query)) prefix = 2;
  }
  return prefix;
}
