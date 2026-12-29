import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Hover is the pointer's, not a finger's tap left behind (web/pointer.ts): every
// selector with :hover in it is scoped :where(:root:not([data-touch])), which adds
// no specificity. Browser scrollbars (::-webkit-scrollbar…) have no element to scope.
const SHEETS = ['web/styles.css', 'web/gui/gui.css', 'web/review/review.css', 'web/site-theme.css'];
const SCOPE = ':where(:root:not([data-touch])) ';

test('every :hover rule is scoped to a pointer, never a finger', () => {
  const bad: string[] = [];
  for (const f of SHEETS) {
    const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    css.split('\n').forEach((line, i) => {
      const sel = line.trim();
      if (!sel.includes(':hover') || !/[,{]$/.test(sel) || sel.startsWith('::')) return;
      if (!sel.startsWith(SCOPE)) bad.push(`${f}:${i + 1}  ${sel}`);
    });
  }
  assert.deepEqual(bad, [], `Scope these with ${SCOPE.trim()}`);
});

test('no rule has a transform beside a scale, translate or rotate: the build keeps only one of them', () => {
  const bad: string[] = [];
  for (const f of SHEETS) {
    const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (/(^|[;\s])(scale|translate|rotate):/.test(m[2]) && /(^|[;\s])transform:/.test(m[2])) bad.push(`${f}:${css.slice(0, m.index + m[1].trimEnd().length).split('\n').length}  ${m[1].trim()}`);
  }
  assert.deepEqual(bad, [], 'Write them as two rules, with different selectors');
});

test("a name of the sheets' own that isn't handed down, and has no value, is read with one in its place", () => {
  const all = SHEETS.map((f) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
  // @property holds for the whole page: another use of the same name loses what its parent says, and its rule with it.
  const read = (css: string) => {
    const names = [...css.matchAll(/@property (--[\w-]+) \{([^}]*)\}/g)].filter(([, , is]) => /inherits: false/.test(is) && !/initial-value/.test(is)).map(([, name]) => name);
    return names.flatMap((name) => [...css.matchAll(new RegExp(`[^;{}]*var\\(${name}\\)[^;}]*`, 'g'))].map(([line]) => line.trim()));
  };
  assert.deepEqual(read("@property --edge { syntax: '*'; inherits: false; } a { color: var(--edge); } b { color: var(--edge, red); }"), ['color: var(--edge)'], 'one would be found');
  assert.deepEqual(read(all), [], 'Give the new one a name nothing else has');
});

test('a name every page has is read without another in its place: that one could never come', () => {
  const css = ['web/tokens.css', ...SHEETS].map((f) => [f, readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))] as const);
  // What :root says whatever the theme, the screen or the settings are: outside any @media.
  const always = new Set(css.flatMap(([, s]) => [...s.matchAll(/^:root(?:,\s*[^{]*)? \{([^{}]*)\}/gm)].flatMap(([, is]) => [...is.matchAll(/(--[\w-]+):/g)].map(([, name]) => name))));
  // From before this row, and right as they are: the name says it, what stands beside it is only never used.
  const OLD = ['--accent-hover', '--accent-strong', '--brand', '--danger', '--done', '--glass-press', '--line', '--queue-muted', '--safe-bottom', '--safe-pad', '--safe-top', '--text-2', '--vh'];
  const bad = css.flatMap(([f, s]) => [...s.matchAll(/var\((--[\w-]+)\s*,/g)].filter(([, name]) => always.has(name) && !OLD.includes(name)).map((m) => `${f}:${s.slice(0, m.index).split('\n').length}  ${m[1]}`));
  assert.ok(always.size > 100, `${always.size} names`);
  assert.deepEqual(bad, [], "Give what's your own a name nothing else has");
});
