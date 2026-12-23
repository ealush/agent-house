// A request's answers (web/styles.css "--answer-*", web/codeSpans.ts): each looks like a button on the
// card in every palette, its words read, and what an agent sets in `backticks` is code without them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrast } from '../web/statusColors.ts';
import { omarchyVars, type OmarchyPalette } from '../web/theme.ts';
import { codeSpans, cutText, uncoded } from '../web/codeSpans.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const styles = read('../web/styles.css');
const tokens = read('../web/tokens.css');
const palettes = (JSON.parse(read('../../../packages/design/palettes.json')) as { palettes: Array<OmarchyPalette & { id: string }> }).palettes;

/** A rule's own properties, by the selector it's written with. */
const rule = (selector: string) => {
  const at = styles.indexOf(`${selector} {`);
  assert.ok(at >= 0, selector);
  return Object.fromEntries([...styles.slice(at, styles.indexOf('}', at)).matchAll(/(--[\w-]+): ([^;]+);/g)].map((m) => [m[1], m[2]]));
};
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a: string, percent: number, b: string) => `#${channels(a).map((v, i) => Math.round((v * percent + channels(b)[i] * (100 - percent)) / 100).toString(16).padStart(2, '0')).join('')}`;
/** The colour a custom property comes out as: a hex, another property, or a mix of two. */
function colour(name: string, vars: Record<string, string>): string {
  const value = vars[name];
  if (/^#[\da-f]{6}$/i.test(value)) return value;
  const mixed = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, var\((--[\w-]+)\)\)$/.exec(value);
  if (mixed) return mix(colour(mixed[1], vars), Number(mixed[2]), colour(mixed[3], vars));
  const other = /^var\((--[\w-]+)[),]/.exec(value);
  assert.ok(other, `${name}: ${value}`);
  return colour(other[1], vars);
}

const CARDS = ':is(.ask-banner, .approval, .card-needs)';
const ANSWERS = ':is(.ask-banner, .approval, .card-needs, .widget-choices)';
const LIGHT = ":root[data-theme='light'] ";
const own = (mode: 'dark' | 'light') => {
  const block = (sel: string) => Object.fromEntries([...tokens.slice(tokens.indexOf(`${sel} {`), tokens.indexOf('\n}', tokens.indexOf(`${sel} {`))).matchAll(/(--[\w-]+): (#[\da-f]{6});/gi)].map((m) => [m[1], m[2]]));
  return { ...block(':root'), ...(mode === 'light' ? block(":root[data-theme='light']") : {}) };
};
const looks = [
  { id: 'dark', mode: 'dark', vars: own('dark') },
  { id: 'light', mode: 'light', vars: own('light') },
  ...palettes.map((p) => ({ id: p.id, mode: p.mode, vars: { ...own(p.mode as 'dark' | 'light'), ...omarchyVars(p) } as Record<string, string> })),
].map((l) => ({ id: l.id, vars: { ...l.vars, ...rule(CARDS), ...rule(ANSWERS), ...(l.mode === 'light' ? { ...rule(LIGHT + CARDS), ...rule(LIGHT + ANSWERS) } : {}) } as Record<string, string> }));

test('an answer stands out from its card in every palette, by its ground or its edge, and more with more contrast', () => {
  assert.equal(looks.length, 17);
  const more = /--answer-edge: ([^;]+);/.exec(styles.slice(styles.indexOf(`  :root ${ANSWERS} {`)))![1];
  for (const { id, vars } of looks) {
    const on = (name: string) => contrast(colour(name, vars), colour('--ask-ground', vars));
    assert.ok(on('--answer-edge') >= 1.5, `${id}: its edge is ${on('--answer-edge').toFixed(2)}:1`);
    const strong = contrast(colour('--answer-edge', { ...vars, '--answer-edge': more }), colour('--ask-ground', vars));
    assert.ok(strong >= 3, `${id}: with Increase Contrast its edge is ${strong.toFixed(2)}:1`);
    // Pointed at and pressed, each is a step further from where it rests.
    const [rest, hover, press] = ['--answer-ground', '--answer-hover', '--answer-press'].map((n) => colour(n, vars));
    assert.ok(contrast(press, rest) > contrast(hover, rest) && contrast(hover, rest) > 1.05, `${id}: hover ${contrast(hover, rest).toFixed(2)}, press ${contrast(press, rest).toFixed(2)}`);
  }
});

test("an answer's words read at 4.5:1 on its ground wherever they do on the page: at rest, pointed at and pressed", () => {
  for (const { id, vars } of looks)
    for (const ground of ['--answer-ground', '--answer-hover', '--answer-press'])
      for (const [name, was] of [['--text', '--text'], ['--answer-quiet', '--text-2']]) {
        const [here, page] = [contrast(colour(name, vars), colour(ground, vars)), contrast(colour(was, vars), colour('--surface', vars))];
        assert.ok(here >= Math.min(4.5, page), `${id}: ${name} on ${ground} is ${here.toFixed(2)}:1`);
      }
});

test('what an agent sets in backticks is code without its ticks, in a line or as a block', () => {
  const code = (c: string, block = false) => ({ code: c, block });
  assert.deepEqual(codeSpans('Drop `node:sqlite` for `a`?'), ['Drop ', code('node:sqlite'), ' for ', code('a'), '?']);
  assert.deepEqual(codeSpans('``a `b` c``'), [code('a `b` c')]);
  assert.deepEqual(codeSpans('Run this:\n```sh\npnpm test\npnpm build\n```\nThen go on.'), ['Run this:', code('pnpm test\npnpm build', true), 'Then go on.']);
  // A fence of more ticks holds one of three; two blocks can follow each other.
  assert.deepEqual(codeSpans('````js\n```\nhi\n````'), [code('```\nhi', true)]);
  assert.deepEqual(codeSpans('```\na\n```\n```\nb\n```'), [code('a', true), code('b', true)]);
  assert.deepEqual(codeSpans("`printf 'a  b'`"), [code("printf 'a  b'")]);
  // A tick that sets nothing off is a character like any other, and so is one whose pair is on another line.
  for (const plain of ['No code here', "a ` alone", 'one ` here\nand ` there', '``', '``name`', '```js\nno end']) assert.deepEqual(codeSpans(plain), [plain]);
  assert.deepEqual(codeSpans(''), []);
  assert.equal(uncoded('Drop `node:sqlite`?'), 'Drop node:sqlite?');
});

test('a long text is cut before a span of code, not inside it', () => {
  assert.equal(cutText('short', 10), 'short');
  assert.equal(cutText('0123456789ab', 10), '0123456789…');
  assert.equal(cutText('Run `pnpm test` now', 10), 'Run …');
  // Nothing stands before it: its ticks are put back round what's left.
  assert.equal(cutText('`pnpm test` now', 5), '`pnpm…`');
  assert.equal(cutText('```sh\npnpm test\npnpm build\n```\nnow', 10), '```sh\npnpm…\n```\n');
  assert.equal(cutText('`pnpm test` now', 10), '`pnpm test`…');
});

test('a long text full of ticks is read in no time', () => {
  for (const text of ['`'.repeat(250_000), '```js\n'.repeat(40_000), `\`\`\`\n${' '.repeat(250_000)}`, '` `` '.repeat(50_000), '`a` '.repeat(60_000), '```js\nx\n```\n'.repeat(20_000)]) {
    const from = performance.now();
    codeSpans(text);
    // It takes a few hundredths of a second; starting over at every tick took minutes.
    assert.ok(performance.now() - from < 2000, `${text.slice(0, 8)}…: ${Math.round(performance.now() - from)} ms`);
  }
});
