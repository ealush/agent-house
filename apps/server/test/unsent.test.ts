// Every text box on the page holds a reload once you've written in it (web/unsent.ts), without being
// told to. The few that needn't say so in the page's source, and are all here: a box that keeps its
// words itself (`kept`: where, and by when), or one that only looks for things (`search`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const web = fileURLToPath(new URL('../web', import.meta.url));
const EXEMPT: Record<string, string[]> = {
  'Composer.tsx': ['kept'], // the host, 700 ms after typing stops, and before any reload (useDraftSync.ts)
  'Ended.tsx': ['kept'], // the same
  'NoteText.tsx': ['kept'], // this device, as the page goes at the latest (useNotes.ts, notes.ts)
  'ChatHistory.tsx': ['search'],
  'CommandPalette.tsx': ['search', 'search'],
  'Git.tsx': ['search'], // the branch list's filter; the commit message counts
  'Inbox.tsx': ['search'],
  'PanePicker.tsx': ['search'],
  'SearchResults.tsx': ['search', 'search'], // from and to
  'Switcher.tsx': ['search'],
  'review/Compose.tsx': ['search'],
};

test('only these text boxes let the page load again over what stands in them', () => {
  const found: Record<string, string[]> = {};
  for (const f of readdirSync(web, { recursive: true, encoding: 'utf8' })) {
    if (!f.endsWith('.tsx')) continue;
    const marks = [...readFileSync(join(web, f), 'utf8').matchAll(/\bdata-unsent=(?:"([^"]*)"|\{)/g)].map((m) => m[1] ?? 'computed');
    if (marks.length) found[f] = marks;
  }
  assert.deepEqual(found, EXEMPT);
  // Named in unsent.ts itself: a terminal's hidden box, a note's title, the search's hidden box.
  assert.match(readFileSync(join(web, 'unsent.ts'), 'utf8'), /NOTHING_TO_LOSE = '\[data-unsent\], \.xterm, \.note-title, \.search-proxy';/);
});
